// 分区流式加载：一张大地图拆成若干分区，只保留「玩家所在区 + 相邻区」的几何、碰撞体和电梯，其余分区卸载，换成远景替身
//
// 规则
// - 当前区：玩家（菜单里是菜单镜头的中心）所在的分区；离开当前区 3m 以上才算换区（防止在边界上来回切）
// - 需要的分区 = 当前区 + 相邻区：缺的马上排队加载；不再需要的分区先保留 keepAlive 秒，过后才卸载（在边界附近来回走不会反复加载）
// - 加载是一个分帧任务：第 1 帧运行分区的建模函数（几何放进材质桶、碰撞体立即生效），之后每帧在 budgetMs 内合并几组材质，
//   最后运行 extras（电梯、动态物体），把这期间新挂到 levelRoot 下的所有物体收进分区自己的 Group
// - 卸载是一帧完成：移除碰撞体与电梯、释放网格；分区矩形换成一个 40m 高的隐形挡块（导航、出生点、无人机都会避开）
// - 每次加载 / 卸载后：重建导航栅格，重新生成巡逻点和出生点，把还留在被卸载分区里的敌人挪到玩家附近，只显示已加载分区里的医疗包
// - 玩家突然出现在未加载的分区（重开一局、调试传送）：立刻同步加载，不分帧
import * as THREE from 'three';
import { V3, rand, type Vec3 } from '../core/util';
import { colliders, levelRoot, level, finalizeSteps, disposeTree, addCollider, LV, type Collider } from './level';
import { movers, removeMover, type Mover } from './movers';
import { buildNav, autoPoints } from './nav';
import { player, game } from '../game/state';
import { bodies } from '../game/actors';
import { enemies } from '../enemies/registry';
import { setPickupFilter } from '../game/pickups';
import type { MapDef } from './mapdef';
import { realNow } from '../core/simclock';   // 每帧预算与耗时统计用真实时间（自动测试加速时 performance.now 是虚拟时间）

export interface ZoneDef {
  id: string; name: string;
  rect: [number, number, number, number];             // 分区矩形 [x0, z0, x1, z1]（判断玩家所在区、卸载后的挡块、接地阴影范围）
  neighbors: string[];
  build(): any;                                       // 合并前的建模（box / pushGeo / addCollider …）；返回值会传给 extras
  extras?(ctx: any): ((dt: number, now: number) => void) | void;   // 合并后：电梯、需要单独动画的物体
  proxy?: THREE.Object3D;                             // 远景替身：分区没加载时显示
}
type State = 'unloaded' | 'loading' | 'loaded';
interface ZoneRT {
  def: ZoneDef; state: State; pending: 'load' | 'unload' | null;
  group: THREE.Group | null; meshes: THREE.Mesh[]; movers: Mover[]; anim: ((dt: number, now: number) => void) | null;
  blocker: Collider | null; idleT: number; ms: number; frames: number;
}
export interface StreamOpts { chunk?: number; budgetMs?: number; keepAlive?: number; hysteresis?: number; log?: boolean }

export function createStream(def: MapDef, zoneDefs: ZoneDef[], opts: StreamOpts = {}) {
  const chunk = opts.chunk ?? 80, budget = opts.budgetMs ?? 4, keepAlive = opts.keepAlive ?? 6, hyst = opts.hysteresis ?? 3;
  const Z: Record<string, ZoneRT> = {};
  for (const d of zoneDefs) Z[d.id] = { def: d, state: 'unloaded', pending: null, group: null, meshes: [], movers: [], anim: null, blocker: null, idleT: 0, ms: 0, frames: 0 };
  const list = zoneDefs.map(d => Z[d.id]);
  const inRect = (r: number[], x: number, z: number, m = 0) => x >= r[0] - m && x <= r[2] + m && z >= r[1] - m && z <= r[3] + m;
  const zoneAt = (x: number, z: number) => list.find(zr => inRect(zr.def.rect, x, z)) || null;
  let current: ZoneRT | null = null;
  const queue: { kind: 'load' | 'unload'; z: ZoneRT }[] = [];
  let active: Generator<void, void, unknown> | null = null;
  let dirty = false, pickupsDirty = true;
  const stat = { loads: 0, unloads: 0, lastMs: 0, maxFrameMs: 0 };

  // ---------- 挡块：未加载的分区整块封住 ----------
  const block = (zr: ZoneRT) => {
    if (zr.blocker) return;
    const r = zr.def.rect; addCollider(r[0], 0, r[1], r[2], 40, r[3]);
    zr.blocker = colliders[colliders.length - 1]; zr.blocker.zone = '#' + zr.def.id;
  };
  const unblock = (zr: ZoneRT) => { if (!zr.blocker) return; const i = colliders.indexOf(zr.blocker); if (i >= 0) colliders.splice(i, 1); zr.blocker = null; };

  // ---------- 加载（分帧）----------
  function* loadJob(zr: ZoneRT): Generator<void, void, unknown> {
    zr.state = 'loading'; zr.frames = 0;
    let t = realNow(), ms = 0;
    const lap = () => { const n = realNow(); ms += n - t; stat.maxFrameMs = Math.max(stat.maxFrameMs, n - t); zr.frames++; };
    unblock(zr);   // 先拆挡块，再记录碰撞体数量（拆挡块会让数组变短，顺序反了会漏标第一个新碰撞体）
    // 只收集「建模」和「extras」这两个同步阶段里新挂到 levelRoot 下的物体，再加上合并出来的网格。
    // 分帧期间别处新加的东西（战役道具、目标光柱……）不会被误收进分区，也就不会被卸载
    const c0 = colliders.length, m0 = movers.length, me0 = level.meshes.length, ao0 = level.aoMesh, k0 = levelRoot.children.length;
    const r = zr.def.rect; LV.aoRect = [r[0] - 2, r[1] - 2, r[2] + 2, r[3] + 2];
    const ctx = zr.def.build();
    const built = levelRoot.children.slice(k0);
    for (let i = c0; i < colliders.length; i++) colliders[i].zone = zr.def.id;
    LV.aoRect = null;
    lap(); yield; t = realNow();
    const fin = finalizeSteps(chunk);
    for (;;) { if (fin.next().done) break; lap(); yield; t = realNow(); }
    const c1 = colliders.length, k1 = levelRoot.children.length;
    const anim = zr.def.extras?.(ctx); zr.anim = typeof anim === 'function' ? anim : null;
    const extra = levelRoot.children.slice(k1);
    for (let i = c1; i < colliders.length; i++) colliders[i].zone = zr.def.id;
    zr.movers = movers.slice(m0); zr.meshes = level.meshes.slice(me0);
    const g = new THREE.Group(); g.name = 'zone:' + zr.def.id;
    const own = [...built, ...zr.meshes, ...(level.aoMesh && level.aoMesh !== ao0 ? [level.aoMesh] : []), ...extra];
    for (const o of own) g.add(o);
    levelRoot.add(g); zr.group = g;
    if (zr.def.proxy) zr.def.proxy.visible = false;
    zr.state = 'loaded'; if (zr.pending === 'load') zr.pending = null; zr.idleT = 0;   // 加载途中又被要求卸载：保留那个请求
    lap(); zr.ms = Math.round(ms); stat.loads++; stat.lastMs = zr.ms;
    dirty = true;
    if (opts.log !== false) console.info(`[stream] 载入 ${zr.def.name}：${zr.ms}ms，分 ${zr.frames} 帧，网格 ${zr.meshes.length}，碰撞体 ${colliders.filter(c => c.zone === zr.def.id).length}`);
  }
  // ---------- 卸载（一帧）----------
  function* unloadJob(zr: ZoneRT): Generator<void, void, unknown> {
    if (zr.state !== 'loaded') { if (zr.pending === 'unload') zr.pending = null; return; }
    const id = zr.def.id;
    for (const m of zr.movers) removeMover(m);
    for (let i = colliders.length - 1; i >= 0; i--) if (colliders[i].zone === id) colliders.splice(i, 1);
    if (zr.group) { zr.group.removeFromParent(); disposeTree(zr.group); }
    const gone = new Set(zr.meshes); level.meshes = level.meshes.filter(m => !gone.has(m));
    zr.group = null; zr.meshes = []; zr.movers = []; zr.anim = null;
    block(zr);
    if (zr.def.proxy) zr.def.proxy.visible = true;
    zr.state = 'unloaded'; if (zr.pending === 'unload') zr.pending = null; stat.unloads++;
    dirty = true;
    if (opts.log !== false) console.info(`[stream] 卸载 ${zr.def.name}`);
    relocateFrom(zr);
  }
  function enqueue(kind: 'load' | 'unload', zr: ZoneRT) {
    if (zr.pending === kind) return;
    if (kind === 'load' && zr.state !== 'unloaded' && !zr.pending) return;
    if (kind === 'unload' && zr.state === 'unloaded' && !zr.pending) return;
    zr.pending = kind; queue.push({ kind, z: zr });
  }
  /** 在 budgetMs 内推进任务；budget = Infinity 时全部做完 */
  function pump(ms: number) {
    const t0 = realNow();
    do {
      if (!active) {
        const j = queue.shift(); if (!j) break;
        if (j.z.pending !== j.kind) continue;   // 已被后来的相反请求取代
        if (j.kind === 'load' && j.z.state !== 'unloaded') { j.z.pending = null; continue; }   // 已经加载了（取消了一次卸载）
        active = j.kind === 'load' ? loadJob(j.z) : unloadJob(j.z);
      }
      if (active.next().done) active = null;
    } while (realNow() - t0 < ms);
    if (dirty && !active) refresh();
  }

  // ---------- 加载 / 卸载之后：导航、点位、医疗包 ----------
  function refresh() {
    dirty = false;
    const b = def.bounds;
    buildNav(b.x, b.z, b.cz ?? 0, b.cx ?? 0);
    const wp = autoPoints(7, 1, 3), gs = autoPoints(9, 2, 4), mid = (def.airAlt[0] + def.airAlt[1]) / 2;
    def.waypoints.length = 0; def.waypoints.push(...wp);
    def.groundSpawns.length = 0; def.groundSpawns.push(...gs);
    def.airSpawns.length = 0; def.airSpawns.push(...gs.filter((_, i) => i % 2 === 0).map(p => new V3(p.x, mid, p.z)));
    pickupsDirty = true;
  }
  const loadedAt = (x: number, z: number) => { const zr = zoneAt(x, z); return !zr || zr.state === 'loaded'; };
  /** 被卸载分区里还活着的敌人：挪到玩家附近（已加载分区里）的出生点 */
  function relocateFrom(zr: ZoneRT) {
    const victims = enemies.filter(e => e.alive && inRect(zr.def.rect, e.pos.x, e.pos.z, 1));
    if (!victims.length) return;
    refresh();
    for (const e of victims) {
      const pts = e.type.flying ? def.airSpawns : def.groundSpawns;
      const hs = bodies(), H: { pos: Vec3 }[] = hs.length ? hs : [player];   // 挪到某个真人附近（离所有真人都超过 24m）
      const near = pts.filter(p => H.some(h => Math.hypot(p.x - h.pos.x, p.z - h.pos.z) < 70) && H.every(h => Math.hypot(p.x - h.pos.x, p.z - h.pos.z) > 24));
      const pool = near.length ? near : pts; if (!pool.length) continue;
      const p = pool[Math.floor(rand() * pool.length)];
      e.pos.copy(p); e.vel.set(0, 0, 0); e.spawnT = 0.6; if (e.ai.path) e.ai.path = []; e.ai.lastSeen = performance.now();
    }
  }

  // ---------- 换区 ----------
  function want(cur: ZoneRT) { const s = new Set<ZoneRT>([cur]); for (const n of cur.def.neighbors) if (Z[n]) s.add(Z[n]); return s; }
  /** 需要加载的分区：本机玩家所在区（带滞后）+ 其他真人所在区，各自加上相邻区 */
  function wantAll() {
    const s = current ? want(current) : new Set<ZoneRT>();
    if (game.mode === 'play' || game.mode === 'pause') for (const a of bodies()) {
      if (a === (player as unknown)) continue;
      const z = zoneAt(a.pos.x, a.pos.z); if (z) for (const q of want(z)) s.add(q);
    }
    return s;
  }
  function retarget(x: number, z: number) {
    if (current && inRect(current.def.rect, x, z, hyst)) return;
    const zr = zoneAt(x, z); if (zr) current = zr;
  }
  /** 同步切换到 (x, z) 所在区：先做完手头的任务，卸载不需要的、加载需要的（重开一局、传送时用） */
  function flush(x: number, z: number) {
    pump(Infinity);
    current = null; retarget(x, z); if (!current) return;
    const w = wantAll();
    for (const zr of list) { if (w.has(zr)) enqueue('load', zr); else enqueue('unload', zr); zr.idleT = 0; }
    pump(Infinity);
  }
  /** 建图时调用：所有分区先封住，再同步加载起点所在区和相邻区（这时还不建导航：地图加载器随后会建） */
  function init(x: number, z: number) {
    for (const zr of list) { block(zr); if (zr.def.proxy) zr.def.proxy.visible = true; }
    retarget(x, z); if (!current) return;
    for (const zr of want(current)) enqueue('load', zr);
    pump(Infinity); dirty = false;
  }
  /** 每帧调用 */
  function update(dt: number, now: number) {
    const fx = game.mode === 'menu' ? def.menuCam.center.x : player.pos.x, fz = game.mode === 'menu' ? def.menuCam.center.z : player.pos.z;
    const here = zoneAt(fx, fz);
    if (here && here.state !== 'loaded') flush(fx, fz);   // 玩家在未加载的分区里：不等分帧，立刻加载
    else if (game.mode === 'play') for (const a of bodies()) { const z = zoneAt(a.pos.x, a.pos.z); if (z && z.state !== 'loaded') { flush(fx, fz); break; } }   // 其他真人也一样
    retarget(fx, fz);
    if (current) {
      const w = wantAll();
      for (const zr of list) {
        if (w.has(zr)) { zr.idleT = 0; if (zr.state === 'unloaded' || zr.pending === 'unload') enqueue('load', zr); }
        else if (zr.state !== 'unloaded' || zr.pending === 'load') { zr.idleT += dt; if (zr.idleT > keepAlive) enqueue('unload', zr); }
      }
    }
    pump(budget);
    if (pickupsDirty) { pickupsDirty = false; setPickupFilter(loadedAt); }
    for (const zr of list) if (zr.state === 'loaded' && zr.anim) zr.anim(dt, now);
  }
  /** 调试：各分区状态 */
  function stats() {
    const out: Record<string, any> = {};
    for (const zr of list) {
      let tris = 0; for (const m of zr.meshes) { const g = m.geometry; tris += (g.index ? g.index.count : g.attributes.position.count) / 3; }
      out[zr.def.id] = { name: zr.def.name, state: zr.state, current: zr === current, meshes: zr.meshes.length, tris: Math.round(tris), colliders: colliders.filter(c => c.zone === zr.def.id).length, loadMs: zr.ms, frames: zr.frames };
    }
    return { zones: out, totalColliders: colliders.length, queue: queue.length, busy: !!active, ...stat };
  }
  /** 场景里的静态碰撞体变了（例如战役打开一道闸门）：下一帧重建导航与点位 */
  function invalidate() { dirty = true; }
  return { zones: Z, init, update, flush, stats, invalidate, get current() { return current?.def.id ?? null; }, loadedAt };
}
export type Stream = ReturnType<typeof createStream>;
