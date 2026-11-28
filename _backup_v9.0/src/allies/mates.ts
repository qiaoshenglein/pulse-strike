// 队友（棱镜小队）：铁砧（重装 · 能量屏障）与渡鸦（狙击 · 标记 / 治疗信标 / 救援）
// 共同规则：不会死亡，只会倒地（30 秒后自行起身，或玩家靠近按住 E 1.5 秒扶起）；没有友军伤害；伤害约为玩家的 40%
import * as THREE from 'three';
import { V3, clamp, damp, rand, wrapAngle, spring, stepSpring, type Vec3 } from '../core/util';
import { scene } from '../core/render';
import { IS_TOUCH } from '../core/env';
import { Sfx } from '../core/audio';
import { buildRigGeos, model, outlineMat } from '../models/parts';
import { player, game, input, allies, barriers, hooks, type Ally, type Barrier } from '../game/state';
import { panOf, volOf } from '../game/player';
import { findPath, lineFree, cellOf, nearestFree, NAV } from '../world/nav';
import { moveBody, floorAt, rayWorld } from '../world/physics';
import { rideMover, moverFloor, type Mover } from '../world/movers';
import { enemies, raycastEnemies, damageEnemy, type RayHit, type Enemy } from '../enemies/manager';
import { canSee, barrierFx } from '../enemies/common';
import { tracer, sparks, emit, burst } from '../fx/effects';

export type MateId = 'anvil' | 'raven';
interface MateDef {
  id: MateId; name: string; model: string; kit?: string; hp: number; color: string;
  colors: Record<string, number>; muzzle: number[]; offset: [number, number];
  range: number; dmg: number; burst: number; gap: number; cd: number; hit: number; tracer: number[]; sound: string; vol: number;
}
const DEFS: Record<MateId, MateDef> = {
  anvil: { id: 'anvil', name: '铁砧', model: 'shield', kit: 'anvilKit', hp: 420, color: '#5aa0ff',
    colors: { paint: 0x3f6fae, accent: 0xf2b51b, dark: 0x2a3039, metal: 0xa2abb6 }, muzzle: [0.744, 1.15, 0.773], offset: [-2.2, 1.6],
    range: 32, dmg: 7, burst: 5, gap: 0.1, cd: 1.15, hit: 0.62, tracer: [1, 3.5, 6], sound: 'rifle', vol: 0.45 },
  raven: { id: 'raven', name: '渡鸦', model: 'raven', hp: 260, color: '#4ee6c8',
    colors: { paint: 0xe8edf2, accent: 0x22b39a, dark: 0x262c35, metal: 0xa2abb6 }, muzzle: [0.62, 1.15, 1.43], offset: [2.6, -3.4],
    range: 58, dmg: 34, burst: 1, gap: 0.1, cd: 1.7, hit: 0.85, tracer: [1.5, 5, 6], sound: 'rail', vol: 0.32 },
};
const HIER: Record<string, string> = { base: '', torso: '', head: 'torso', armL: 'torso', armR: 'torso' };

const _v = new V3(), _v2 = new V3(), _d = new V3(), _goal = new V3(), _eye = new V3(), _mz = new V3();
const hits: RayHit[] = [];
const std = (o: any) => new THREE.MeshStandardMaterial(o);

// ---------- 能量屏障（铁砧）----------
function hexTex() {
  const s = 128, c = document.createElement('canvas'); c.width = c.height = s; const g = c.getContext('2d')!;
  g.strokeStyle = 'rgba(255,255,255,0.9)'; g.lineWidth = 2;
  const R = 12, hx = R * Math.sqrt(3);
  for (let row = -1; row < 8; row++) for (let col = -1; col < 6; col++) {
    const cx = col * hx + (row % 2 ? hx / 2 : 0), cy = row * R * 1.5;
    g.beginPath(); for (let k = 0; k < 6; k++) { const a = Math.PI / 6 + k * Math.PI / 3; g.lineTo(cx + Math.cos(a) * R, cy + Math.sin(a) * R); } g.closePath(); g.stroke();
  }
  const gr = g.createLinearGradient(0, 0, 0, s); gr.addColorStop(0, 'rgba(255,255,255,0.25)'); gr.addColorStop(0.5, 'rgba(255,255,255,0.08)'); gr.addColorStop(1, 'rgba(255,255,255,0.3)');
  g.fillStyle = gr; g.fillRect(0, 0, s, s);
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(2, 1.4); return t;
}
interface BarrierVis { b: Barrier; mesh: THREE.Mesh; frame: THREE.LineSegments; t: number; dur: number; flash: number }
let barrierVis: BarrierVis | null = null;
function makeBarrier(): BarrierVis {
  const mat = new THREE.MeshBasicMaterial({ map: hexTex(), color: new THREE.Color(0.5, 2.2, 3.2), transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(3.4, 2.3), mat); mesh.renderOrder = 4; mesh.visible = false; scene.add(mesh);
  const line = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.PlaneGeometry(3.4, 2.3)), new THREE.LineBasicMaterial({ color: new THREE.Color(0.8, 3.2, 4.5), transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false }));
  mesh.add(line);
  const b: Barrier = { c: new V3(), n: new V3(0, 0, 1), r: new V3(1, 0, 0), hw: 1.7, hh: 1.15, on: false };
  barriers.push(b);
  return { b, mesh, frame: line, t: 0, dur: 7, flash: 0 };
}
barrierFx.hit = (_p: Vec3) => { if (barrierVis) barrierVis.flash = 1; };
function deployBarrier(at: Vec3, facing: Vec3) {
  barrierVis ||= makeBarrier();
  const B = barrierVis, n = _d.copy(facing).setY(0).normalize();
  B.b.n.copy(n); B.b.r.set(n.z, 0, -n.x); B.b.c.set(at.x, floorAt(at.x, at.z) + B.b.hh + 0.05, at.z);
  B.b.on = true; B.t = 0; B.mesh.visible = true;
  B.mesh.position.copy(B.b.c); B.mesh.lookAt(_v.copy(B.b.c).add(n));
  burst(B.b.c, 30, [0.8, 3.5, 4.5], 4, 0.15, 0.5);
  Sfx.play('shieldHit', panOf(at), volOf(at));
}
function updateBarrier(dt: number, owner: Mate | null) {
  const B = barrierVis; if (!B || !B.b.on) return;
  B.t += dt; B.flash = Math.max(0, B.flash - dt * 6);
  const fade = Math.min(1, B.t / 0.2) * Math.min(1, (B.dur - B.t) / 0.4);
  const warn = B.dur - B.t < 1.5 ? 0.7 + 0.3 * Math.sin(B.t * 28) : 1;   // 最后 1.5 秒闪烁：提示屏障即将消失
  (B.mesh.material as THREE.MeshBasicMaterial).opacity = 0.32 * fade * warn + B.flash * 0.35;
  (B.frame.material as THREE.LineBasicMaterial).opacity = 0.9 * fade;
  (B.mesh.material as THREE.MeshBasicMaterial).map!.offset.y = B.t * 0.15;
  if (B.t >= B.dur || !owner || owner.down || !owner.active) { B.b.on = false; B.mesh.visible = false; }
}
export const barrierActive = () => !!barrierVis && barrierVis.b.on;

// ---------- 治疗信标（渡鸦）----------
interface Beacon { g: THREE.Group; pos: Vec3; t: number; dur: number; on: boolean; ring: THREE.Mesh; beam: THREE.Mesh }
let beacon: Beacon | null = null;
function makeBeacon(): Beacon {
  const g = new THREE.Group(); g.visible = false; scene.add(g);
  const gm = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.2, 4.5, 1.6), transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
  const rm = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.35, 2.2, 0.5), transparent: true, opacity: 0.8, depthWrite: false, side: THREE.DoubleSide });   // 普通混合：浅色地面上仍是绿色（加法会洗成白色）
  const ring = new THREE.Mesh(new THREE.RingGeometry(3.9, 4.2, 48), rm); ring.rotation.x = -Math.PI / 2; ring.position.y = 0.05; g.add(ring);
  const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.35, 3, 12, 1, true), gm.clone()); beam.position.y = 1.5; g.add(beam);
  const core = new THREE.Mesh(new THREE.OctahedronGeometry(0.22, 0), new THREE.MeshStandardMaterial({ color: 0x103010, emissive: 0x9dff6a, emissiveIntensity: 3 })); core.position.y = 0.4; g.add(core);
  return { g, pos: new V3(), t: 0, dur: 6, on: false, ring, beam };
}
function dropBeacon(at: Vec3) {
  beacon ||= makeBeacon();
  beacon.pos.set(at.x, floorAt(at.x, at.z), at.z); beacon.g.position.copy(beacon.pos); beacon.t = 0; beacon.on = true; beacon.g.visible = true;
  Sfx.play('heal', panOf(at), volOf(at) * 0.8);
}
function updateBeacon(dt: number) {
  const B = beacon; if (!B || !B.on) return;
  B.t += dt; const k = 1 - B.t / B.dur;
  (B.ring.material as THREE.MeshBasicMaterial).opacity = 0.35 + 0.35 * Math.sin(B.t * 6) * 0.5 + 0.2 * k;
  B.beam.scale.set(1, 0.6 + k * 0.4, 1); B.g.children[2].rotation.y += dt * 2;
  // 信标落在玩家脚下：镜头处在加法光柱内/旁边时整屏被绿光糊满 → 离中心 1m 内完全隐藏，4m 处恢复
  const bd = Math.hypot(player.pos.x - B.pos.x, player.pos.z - B.pos.z);
  (B.beam.material as THREE.MeshBasicMaterial).opacity = 0.8 * clamp((bd - 1) / 3, 0, 1);
  if (rand() < dt * 20) emit(_v.set(B.pos.x + (rand() - .5) * 6, B.pos.y + 0.2, B.pos.z + (rand() - .5) * 6), _v2.set(0, 1.2 + rand(), 0), 0.9, 0.1, 0, [1, 4, 1.2], 0, 1);
  if (!player.downed && Math.hypot(player.pos.x - B.pos.x, player.pos.z - B.pos.z) < 4.2 && player.hp > 0) { player.hp = Math.min(player.maxHp, player.hp + 32 * dt); hooks.refreshHud(); }
  for (const m of mates) if (m.active && !m.down && m.pos.distanceTo(B.pos) < 4.2) m.hp = Math.min(m.def.hp, m.hp + 32 * dt);
  if (B.t >= B.dur) { B.on = false; B.g.visible = false; }
}

// ---------- 队友本体 ----------
export class Mate {
  def: MateDef; g = new THREE.Group(); parts: Record<string, THREE.Group> = {}; mats: Record<string, any> = {};
  outline: THREE.ShaderMaterial; pivots: Record<string, THREE.Vector3>;
  pos = new V3(); vel = new V3(); yaw = 0; hp = 0; active = false; down = false; downT = 0; revive = 0; flash = 0; bob = rand() * 6;
  path: Vec3[] = []; pathT = 0; pathGoal = new V3(); target: Enemy | null = null; targetVis = false; thinkT = 0;
  fireT = 1; burstLeft = 0; burstT = 0; abilityT = 4; markT = 3; healT = 0; stuckT = 0; lastPos = new V3();
  sp = { kick: spring(), flX: spring(), flZ: spring() }; tYaw = 0; hYaw = 0; aimP = 0;
  ally: Ally;
  constructor(id: MateId) {
    const def = this.def = DEFS[id];
    const base = model(def.model), kit = def.kit ? ((model(def.kit) as any).extra as typeof base.parts) : null;   // 铁砧 = 盾兵模型 + 屏障背包/双天线（与敌方盾兵拉开剪影）
    const rig = buildRigGeos(kit ? { ...base, parts: base.parts.concat(kit) } : base, 1, IS_TOUCH ? def.colors : null);
    this.pivots = rig.pivots;
    const C = def.colors;
    this.mats.paint = new THREE.MeshPhysicalMaterial({ color: C.paint, roughness: 0.38, metalness: 0.05, clearcoat: 0.4, emissive: 0xffffff, emissiveIntensity: 0 });
    this.mats.accent = std({ color: C.accent, roughness: 0.45 });
    this.mats.dark = std({ color: C.dark, metalness: 0.55, roughness: 0.42 });
    this.mats.metal = std({ color: C.metal, metalness: 0.9, roughness: 0.3 });
    this.mats.glow = std({ color: 0x04202a, emissive: 0x58f3ff, emissiveIntensity: 3 });
    this.mats.visor = std({ color: 0x04202a, emissive: 0x58f3ff, emissiveIntensity: 4 });
    this.mats.core = std({ color: 0x04202a, emissive: 0x58f3ff, emissiveIntensity: 3.5 });
    if (IS_TOUCH) { const s = std({ vertexColors: true, metalness: 0.3, roughness: 0.42, emissive: 0xffffff, emissiveIntensity: 0 }); this.mats.solid = this.mats.paint = this.mats.dark = this.mats.accent = this.mats.metal = s; }
    this.outline = outlineMat(0x3fd8ff);
    for (const gk in rig.geos) {
      const grp = new THREE.Group(); this.parts[gk] = grp;
      for (const mk in rig.geos[gk]) { const m = new THREE.Mesh(rig.geos[gk][mk], this.mats[mk]); m.castShadow = mk !== 'glow' && mk !== 'visor'; grp.add(m); }
      const hull = new THREE.Mesh(rig.hull[gk], this.outline); hull.renderOrder = -1; grp.add(hull);
    }
    for (const gk in this.parts) {
      const pk = HIER[gk] ?? ''; const parent = pk ? this.parts[pk] : this.g; parent.add(this.parts[gk]);
      const pv = rig.pivots[gk] || new V3(), ppv = pk ? (rig.pivots[pk] || new V3()) : new V3();
      this.parts[gk].position.copy(pv).sub(ppv); this.parts[gk].rotation.order = 'YXZ'; this.parts[gk].userData.home = this.parts[gk].position.clone();
    }
    this.g.rotation.order = 'YXZ'; this.g.visible = false; scene.add(this.g);
    const self = this;
    this.ally = { pos: new V3(), ground: this.pos, alive: false, radius: 0.6, kind: 'ally', name: def.name,
      hurt(dmg: number, from?: Vec3) { self.hurt(dmg, from); } };
  }
  spawn(at: Vec3, yaw: number) {
    const c = nearestFree(...(cellOf(at.x, at.z) as [number, number]));
    this.pos.set(c[0] - NAV.ox + 0.5, 0, c[1] - NAV.oz + 0.5); this.pos.y = floorAt(this.pos.x, this.pos.z, 0.3);
    this.vel.set(0, 0, 0); this.yaw = yaw; this.hp = this.def.hp; this.active = true; this.down = false; this.downT = 0; this.revive = 0;
    this.path = []; this.target = null; this.fireT = 1; this.burstLeft = 0; this.abilityT = 4; this.markT = 3; this.healT = 0;
    this.g.visible = true; this.ally.alive = true; this.g.rotation.set(0, yaw, 0);
    for (const k in this.parts) { this.parts[k].rotation.set(0, 0, 0); this.parts[k].position.copy(this.parts[k].userData.home); }
    if (!allies.team.includes(this.ally)) allies.team.push(this.ally);
  }
  remove() { this.active = false; this.g.visible = false; this.ally.alive = false; const i = allies.team.indexOf(this.ally); if (i >= 0) allies.team.splice(i, 1); }
  hurt(dmg: number, from?: Vec3) {
    if (!this.active || this.down) return;
    this.hp -= dmg * game.dmgMul * 0.55; this.flash = 1;
    if (from) { _v.copy(this.pos).sub(from).setY(0).normalize().applyAxisAngle(new V3(0, 1, 0), -this.yaw); this.sp.flX.v += _v.z * 3; this.sp.flZ.v -= _v.x * 3; }
    if (this.hp <= 0) this.goDown();
  }
  goDown() {
    this.down = true; this.downT = 30; this.hp = 0; this.ally.alive = false; this.revive = 0; this.target = null; this.burstLeft = 0;
    burst(_v.copy(this.pos).setY(this.pos.y + 1), 20, [0.6, 3, 4], 3, 0.2, 0.6);
    hooks.callout(this.def.id === 'anvil' ? 'anvilDown' : 'ravenDown');
  }
  standUp(frac: number) {
    this.down = false; this.hp = this.def.hp * frac; this.ally.alive = true; this.revive = 0;
    burst(_v.copy(this.pos).setY(this.pos.y + 1), 24, [1, 4, 1.2], 3, 0.18, 0.6); Sfx.play('heal', panOf(this.pos), volOf(this.pos) * 0.7);
    hooks.callout(this.def.id === 'anvil' ? 'anvilUp' : 'ravenUp');
  }
  muzzle(out: Vec3) { this.g.updateMatrixWorld(true); const m = this.def.muzzle; return this.parts.armR.localToWorld(out.set(m[0], m[1], m[2]).sub(this.pivots.armR)); }
}

export const mates: Mate[] = [];
/** 战役攀升段：队友固定站在这个平台上（不寻路、不瞬移，只在平台范围内移动） */
export const mateHold = { mover: null as Mover | null };
/** 把所有队友放到平台上（平台中心两侧各 2.2m） */
export function placeMatesOn(m: Mover) {
  mateHold.mover = m;
  mates.forEach((mt, i) => { if (!mt.active) return; mt.pos.set(m.pos.x + (i === 0 ? -2.2 : 2.2), m.c.max.y, m.pos.z + (i === 0 ? 1.6 : -1.6)); mt.vel.set(0, 0, 0); mt.path = []; });
}
/** 平台范围内的坐标（留 0.6m 边距）*/
function holdClamp(m: Mate) {
  const h = mateHold.mover; if (!h) return;
  m.pos.x = clamp(m.pos.x, h.c.min.x + 0.6, h.c.max.x - 0.6); m.pos.z = clamp(m.pos.z, h.c.min.z + 0.6, h.c.max.z - 0.6); m.pos.y = h.c.max.y;
}
const pool: Partial<Record<MateId, Mate>> = {};
export function getMate(id: MateId) { return (pool[id] ||= new Mate(id)); }
export function spawnMate(id: MateId, at: Vec3, yaw = player.yaw) { const m = getMate(id); if (!mates.includes(m)) mates.push(m); m.spawn(at, yaw); return m; }
export function clearMates() { mateHold.mover = null; for (const m of mates) m.remove(); mates.length = 0; if (barrierVis) { barrierVis.b.on = false; barrierVis.mesh.visible = false; } if (beacon) { beacon.on = false; beacon.g.visible = false; } }
/** 检查点重开：队友回到玩家身边、满血 */
export function resetMatesNear(at: Vec3, yaw: number) { mateHold.mover = null; for (const m of mates) { const off = rot(m.def.offset, yaw); m.spawn(_v.set(at.x + off.x, 0, at.z + off.z), yaw); } }
const rot = (o: [number, number], yaw: number) => {
  const fx = -Math.sin(yaw), fz = -Math.cos(yaw), rx = Math.cos(yaw), rz = -Math.sin(yaw);
  return _v2.set(rx * o[0] + fx * o[1], 0, rz * o[0] + fz * o[1]);
};

/** 玩家正在扶起的队友（HUD 提示用） */
export const reviveInfo = { mate: null as Mate | null, p: 0 };
/** 渡鸦救援玩家的进度（0~1），由战役模块读取 */
export const rescue = { p: 0, by: null as Mate | null };

function pickTarget(m: Mate) {
  _eye.set(m.pos.x, m.pos.y + 1.75, m.pos.z);
  let best: Enemy | null = null, bs = 1e9;
  for (const e of enemies) {
    if (!e.alive || e.hidden) continue;
    e.aimPoint(_v); const d = _v.distanceTo(_eye); if (d > m.def.range) continue;
    if (!canSee(_eye, _v)) continue;
    let s = d;
    if (m.def.id === 'raven' && (e.type.id === 'drone' || e.type.id === 'medic')) s *= 0.5;   // 渡鸦优先打无人机和维修机
    if (e.type.id === 'crawler' && d < 14) s *= 0.4;                      // 冲过来的爆破蛛最优先
    if (m.def.id === 'anvil' && e.type.id === 'shield') s *= 0.6;         // 铁砧优先拉盾兵
    if (e.type.id === 'pylon') s *= 0.5;                                  // 第 5 章：优先拆护盾发生塔
    if (e.type.boss && e.ai?.shield) s *= 4;                              // Boss 开着护盾：打它没用
    if (e.ai && e.ai.tgt && e.ai.tgt.kind === 'player') s *= 0.8;        // 优先打正在攻击玩家的敌人
    if (e === m.target) s *= 0.85;                                         // 目标粘性，避免来回切换
    if (s < bs) { bs = s; best = e; }
  }
  return best;
}
function shoot(m: Mate) {
  const e = m.target; if (!e || !e.alive) return;
  const mz = m.muzzle(_mz).clone();
  const head = m.def.id === 'raven' && rand() < 0.3;
  if (head) e.headPoint(_v); else e.aimPoint(_v);
  const dist = mz.distanceTo(_v);
  const hit = rand() < clamp(m.def.hit - dist * (m.def.id === 'raven' ? 0.003 : 0.008), 0.15, 0.95);
  if (!hit) _v.add(_d.set(rand() - .5, rand() - .5, rand() - .5).multiplyScalar(0.6 + dist * 0.05));
  _d.copy(_v).sub(mz).normalize();
  const wr = rayWorld(mz, _d, 120);
  raycastEnemies(mz, _d, wr.t, hits);
  let end = wr.t;
  const h = hits[0];
  if (h && hit) {
    end = h.t; const p = _v2.copy(mz).addScaledVector(_d, h.t);
    if (h.shield) h.e.type.damageShield!(h.e, m.def.dmg, p);
    else damageEnemy(h.e, m.def.dmg * (h.head ? 2 : h.mul), h.head || h.mul > 1, p, _d, 'ally');
  } else if (wr.n) sparks(_v2.copy(mz).addScaledVector(_d, wr.t), wr.n, [1, 4, 5], 4, 4);
  const endP = _v2.copy(mz).addScaledVector(_d, Math.min(end, 120));
  tracer(mz, endP, m.def.tracer, m.def.id === 'raven' ? 0.035 : 0.02, m.def.id === 'raven' ? 0.18 : 0.06);
  emit(mz, _v.copy(_d).multiplyScalar(2), 0.08, m.def.id === 'raven' ? 0.25 : 0.12, 0, [1, 4, 5]);
  m.sp.kick.v += m.def.id === 'raven' ? 14 : 6;
  Sfx.play(m.def.sound, panOf(m.pos), volOf(m.pos) * m.def.vol);
}

function updateMate(m: Mate, dt: number, now: number) {
  m.flash = Math.max(0, m.flash - dt * 6); m.mats.paint.emissiveIntensity = m.flash * 0.8;
  m.ally.pos.set(m.pos.x, m.pos.y + 1.2, m.pos.z);
  // ---- 倒地 ----
  if (m.down) {
    holdClamp(m);   // 攀升中倒地：跟着平台走
    m.downT -= dt;
    const pd = Math.hypot(player.pos.x - m.pos.x, player.pos.z - m.pos.z);
    if (pd < 2.4 && !player.downed && (input.keys.KeyE || input.use)) { m.revive += dt; reviveInfo.mate = m; reviveInfo.p = m.revive / 1.5; if (m.revive >= 1.5) m.standUp(0.6); }
    else m.revive = Math.max(0, m.revive - dt * 2);
    if (m.down && m.downT <= 0) m.standUp(0.4);
    // 倒地姿态：后仰、下沉，光变暗
    m.g.position.set(m.pos.x, m.pos.y - 0.55, m.pos.z); m.g.rotation.set(-0.9, m.yaw, 0.15);
    m.mats.visor.emissiveIntensity = 0.8 + Math.sin(now * 0.006) * 0.6; m.mats.glow.emissiveIntensity = 0.5;
    return;
  }
  m.mats.visor.emissiveIntensity = 4; m.mats.glow.emissiveIntensity = 3;
  // ---- 选目标 ----
  m.thinkT -= dt;
  if (m.thinkT <= 0) {
    m.thinkT = 0.22; m.target = pickTarget(m); m.targetVis = !!m.target;
  }
  const tg = m.target && m.target.alive ? m.target : null;
  // ---- 站位 ----
  const isAnvil = m.def.id === 'anvil';
  if (tg) {
    tg.aimPoint(_v); _d.set(_v.x - player.pos.x, 0, _v.z - player.pos.z).normalize();
    const px = -_d.z, pz = _d.x, side = isAnvil ? -1 : 1;
    if (isAnvil) _goal.set(player.pos.x + _d.x * 2.6 + px * 1.3 * side, 0, player.pos.z + _d.z * 2.6 + pz * 1.3 * side);
    else _goal.set(player.pos.x - _d.x * 3.5 + px * 2.8, 0, player.pos.z - _d.z * 3.5 + pz * 2.8);
  } else { const o = rot(m.def.offset, player.yaw); _goal.set(player.pos.x + o.x, 0, player.pos.z + o.z); }
  if (isAnvil && barrierActive()) { const b = barrierVis!.b; _goal.set(b.c.x - b.n.x * 0.9, 0, b.c.z - b.n.z * 0.9); }
  if (player.downed && m === rescuer) _goal.set(player.pos.x, 0, player.pos.z);
  const held = !!mateHold.mover;
  if (!held) { const gc = cellOf(_goal.x, _goal.z), fc = nearestFree(gc[0], gc[1]); _goal.set(fc[0] - NAV.ox + 0.5, 0, fc[1] - NAV.oz + 0.5); }
  // ---- 追不上就瞬移（离玩家 40m 以上，且不在玩家视线里）----
  const pd = Math.hypot(player.pos.x - m.pos.x, player.pos.z - m.pos.z);
  if (pd > 40 && !held) { const o = rot(m.def.offset, player.yaw); m.spawn(_v.set(player.pos.x + o.x * 1.5, 0, player.pos.z + o.z * 1.5 + 0.01), player.yaw); m.hp = Math.max(m.hp, m.def.hp * 0.5); return; }
  // ---- 移动：直线可走就直走，否则寻路 ----
  const gd = Math.hypot(_goal.x - m.pos.x, _goal.z - m.pos.z);
  const want = _d.set(0, 0, 0);
  if (gd > 1.2) {
    if (held) want.set(_goal.x - m.pos.x, 0, _goal.z - m.pos.z);   // 平台上：直接走（目标点会被限制在平台范围内）
    else if (lineFree(m.pos.x, m.pos.z, _goal.x, _goal.z)) { want.set(_goal.x - m.pos.x, 0, _goal.z - m.pos.z); m.path = []; }
    else {
      m.pathT -= dt;
      if (m.pathT <= 0 || !m.path.length || m.pathGoal.distanceTo(_goal) > 3) { m.pathT = 0.8; m.path = findPath(m.pos, _goal, 6000); m.pathGoal.copy(_goal); }
      while (m.path.length && Math.hypot(m.path[0].x - m.pos.x, m.path[0].z - m.pos.z) < 0.7) m.path.shift();
      if (m.path.length) want.set(m.path[0].x - m.pos.x, 0, m.path[0].z - m.pos.z);
    }
  }
  // 给玩家让路
  const dxp = m.pos.x - player.pos.x, dzp = m.pos.z - player.pos.z, d2p = dxp * dxp + dzp * dzp;
  if (d2p < 2.0 && d2p > 1e-4) { want.x += dxp / d2p * 2; want.z += dzp / d2p * 2; }
  for (const o of mates) if (o !== m && o.active) { const dx = m.pos.x - o.pos.x, dz = m.pos.z - o.pos.z, dd = dx * dx + dz * dz; if (dd < 1.6 && dd > 1e-4) { want.x += dx / dd; want.z += dz / dd; } }
  const speed = (pd > 12 ? 7 : 5.2) * (player.downed && m === rescuer ? 1.3 : 1);
  if (want.lengthSq() > 1e-4) want.normalize().multiplyScalar(speed * Math.min(1, gd / 1.5 + 0.3));
  m.vel.x = damp(m.vel.x, want.x, 6, dt); m.vel.z = damp(m.vel.z, want.z, 6, dt); m.vel.y = 0;
  if (held) { m.pos.x += m.vel.x * dt; m.pos.z += m.vel.z * dt; holdClamp(m); }   // 平台上没有别的障碍：不做碰撞，限制在平台内
  else {
    rideMover(m.pos);   // 站在移动平台上：跟着平台走
    const y0 = m.pos.y; const st = { onGround: true, landV: 0 }; m.pos.y = 0;
    moveBody(m.pos, m.vel, dt, 0.42, 2.1, st);
    const mf = moverFloor(m.pos.x, m.pos.z, 0.3, y0);
    m.pos.y = mf >= 0 ? mf : damp(y0, floorAt(m.pos.x, m.pos.z, 0.3), 8, dt);
  }
  // 卡住兜底：3 秒没动且离目标点较远，重新寻路
  m.stuckT += dt; if (m.stuckT > 3) { if (m.pos.distanceTo(m.lastPos) < 0.5 && gd > 3) { m.path = []; m.pathT = 0; } m.lastPos.copy(m.pos); m.stuckT = 0; }
  // ---- 朝向 ----
  let face = m.yaw;
  if (tg) { tg.aimPoint(_v); face = Math.atan2(_v.x - m.pos.x, _v.z - m.pos.z); }
  else if (Math.hypot(m.vel.x, m.vel.z) > 0.6) face = Math.atan2(m.vel.x, m.vel.z);
  m.yaw += wrapAngle(face - m.yaw) * Math.min(1, dt * 8);
  // ---- 开火 ----
  if (tg && m.targetVis) {
    if (m.burstLeft > 0) { m.burstT -= dt; if (m.burstT <= 0) { shoot(m); m.burstLeft--; m.burstT = m.def.gap; } }
    else { m.fireT -= dt; if (m.fireT <= 0) { m.burstLeft = m.def.burst; m.burstT = 0; m.fireT = m.def.cd * (0.85 + rand() * 0.3); } }
  }
  // ---- 技能 ----
  m.abilityT -= dt;
  if (isAnvil) {
    const recentlyHurt = now - player.lastHurt < 2500;
    if (m.abilityT <= 0 && tg && pd < 9 && recentlyHurt) {
      tg.aimPoint(_v); _d.set(_v.x - m.pos.x, 0, _v.z - m.pos.z).normalize();
      deployBarrier(_v2.set(m.pos.x + _d.x * 1.8, 0, m.pos.z + _d.z * 1.8), _d); m.abilityT = 16; hooks.callout('barrier');
    }
  } else {
    m.markT -= dt;
    if (m.markT <= 0) {
      m.markT = 10; let n = 0; _eye.set(m.pos.x, m.pos.y + 1.75, m.pos.z);
      for (const e of enemies) if (e.alive && !e.hidden && e.aimPoint(_v).distanceTo(_eye) < 50 && canSee(_eye, _v)) { e.markedUntil = now + 6500; n++; }
      if (n >= 2) hooks.callout('mark');
    }
    m.healT -= dt;
    if (m.healT <= 0 && !player.downed && player.hp > 0 && player.hp < player.maxHp * 0.45 && pd < 30) { dropBeacon(player.pos); m.healT = 22; hooks.callout('heal'); }
  }
  // 救援倒地的玩家（离得最近的队友过来，靠近后 2.2 秒扶起）
  if (player.downed && m === rescuer && pd < 1.8) { rescue.p += dt / 2.2; rescue.by = m; }
  // ---- 动画 ----
  stepSpring(m.sp.kick, 300, 22, dt); stepSpring(m.sp.flX, 180, 12, dt); stepSpring(m.sp.flZ, 180, 12, dt);
  let rel = 0, pitch = 0.3;
  if (tg) { tg.aimPoint(_v); rel = wrapAngle(Math.atan2(_v.x - m.pos.x, _v.z - m.pos.z) - m.yaw); pitch = -Math.atan2(_v.y - (m.pos.y + 1.3), Math.max(1, Math.hypot(_v.x - m.pos.x, _v.z - m.pos.z))); }
  m.tYaw = damp(m.tYaw, clamp(rel, -1, 1) * 0.6, 8, dt); m.hYaw = damp(m.hYaw, tg ? clamp(rel - m.tYaw, -0.5, 0.5) : Math.sin(now * 0.0007 + m.bob) * 0.35, 6, dt);
  m.aimP = damp(m.aimP, tg ? clamp(pitch, -0.6, 0.6) : 0.35, 8, dt);
  const P = m.parts, spd = Math.hypot(m.vel.x, m.vel.z);
  m.bob += dt * (2.4 + spd * 0.6);
  P.torso.rotation.set(m.sp.flX.x + spd * 0.025, m.tYaw, m.sp.flZ.x + Math.sin(m.bob) * 0.03);
  P.head.rotation.set(m.aimP * 0.6, m.hYaw, 0);
  P.armR.rotation.set(m.aimP - m.sp.kick.x * 0.6, 0, 0);
  if (P.armL) P.armL.rotation.set(0.15 + Math.sin(m.bob * 0.9) * 0.06, 0, 0);
  P.base.rotation.y += dt * (1.5 + spd * 0.8);
  m.g.position.set(m.pos.x, m.pos.y + Math.sin(m.bob) * 0.05 + 0.05, m.pos.z);
  m.g.rotation.set(clamp(spd * 0.03, 0, 0.18), m.yaw, 0);
  m.outline.uniforms.uW.value = clamp(m.pos.distanceTo(player.pos) * 0.0032, 0.012, 0.075);
}

let rescuer: Mate | null = null;
export function updateMates(dt: number) {
  const now = performance.now();
  reviveInfo.mate = null; reviveInfo.p = 0; rescue.by = null;
  rescuer = null; let bd = 1e9;
  if (player.downed) for (const m of mates) if (m.active && !m.down) { const d = m.pos.distanceTo(player.pos); if (d < bd) { bd = d; rescuer = m; } }
  for (const m of mates) if (m.active) updateMate(m, dt, now);
  if (!rescue.by) rescue.p = Math.max(0, rescue.p - dt * 0.5);
  updateBarrier(dt, mates.find(m => m.def.id === 'anvil') || null);
  updateBeacon(dt);
}
export const mateDefs = DEFS;
// Boss 全屏技能前：铁砧在玩家身前展开屏障（不受技能冷却限制；铁砧倒地或不在场时返回 false）
hooks.barrierAt = (at: Vec3, facing: Vec3) => {
  const a = mates.find(m => m.active && !m.down && m.def.id === 'anvil'); if (!a) return false;
  deployBarrier(at, facing); a.abilityT = Math.max(a.abilityT, 10); hooks.callout('barrier'); return true;
};
