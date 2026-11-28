// 队友（棱镜小队）AI：火花（突击 · EMP）/ 铁砧（重装 · 能量屏障）/ 渡鸦（狙击 · 标记 / 治疗信标 / 救援）
// 玩家选了哪个英雄，那个英雄就不再由 AI 控制；玩家没选火花时火花由 AI 补位（见 campaign/runner.ts 的 teamFor）
// 共同规则：不会死亡，只会倒地（30 秒后自行起身，或任何真人靠近按住 E 1.5 秒扶起）；没有友军伤害；伤害约为玩家的 40%
// M4：队友也在 actors[] 里（kind = 'ai'），敌人选目标、受伤走同一套；跟随的是「领队」（本机玩家，倒地 / 观战时换成别的真人）
// 外观：heroes/avatar.ts（统一骨架 + 刚性蒙皮 + 程序化动画），这里只负责决定位置、朝向、开火和技能
import { V3, clamp, damp, rand, wrapAngle, type Vec3 } from '../core/util';
import { Sfx } from '../core/audio';
import { player, game, hooks } from '../game/state';
import { addActor, removeActor, nextActorId, leader, reviverNear, reviveRate, partyHumans, absorb, beamLink, type Actor } from '../game/actors';
import { panOf, volOf } from '../game/player';
import { findPath, lineFree, cellOf, nearestFree, NAV } from '../world/nav';
import { moveBody, floorAt, rayWorld } from '../world/physics';
import { rideMover, moverFloor, type Mover } from '../world/movers';
import { enemies, raycastEnemies, damageEnemy, type RayHit, type Enemy } from '../enemies/manager';
import { canSee } from '../enemies/common';
import { tracer, sparks, emit, burst } from '../fx/effects';
import { HeroAvatar } from '../heroes/avatar';
import { HEROES, type HeroId } from '../heroes/defs';
import { deployBarrier, dropBarrier, barrierActive, barrierRef, dropBeacon, throwGrenade, gearHooks } from '../heroes/gear';
import { applyEmp } from '../heroes/abilities';
import { net } from '../net/state';

/** AI 能控制的英雄（没有 AI 白鹭） */
export type MateId = Exclude<HeroId, 'egret'>;
interface MateDef {
  id: MateId; name: string; hp: number; color: string; weapon: string; offset: [number, number];
  range: number; dmg: number; burst: number; gap: number; cd: number; hit: number; tracer: number[]; tracerW: number; sound: string; vol: number;
}
// AI 队友的数值沿用 v9（比玩家操控时更耐打：AI 只会倒地不会死）；玩家操控时的数值见 heroes/defs.ts
const DEFS: Record<MateId, MateDef> = {
  spark: { id: 'spark', name: '火花', hp: 300, color: HEROES.spark.color, weapon: 'rifle', offset: [-2.6, -2.4],
    range: 42, dmg: 9, burst: 4, gap: 0.09, cd: 0.95, hit: 0.72, tracer: [0.6, 4.5, 6], tracerW: 0.022, sound: 'rifle', vol: 0.4 },
  anvil: { id: 'anvil', name: '铁砧', hp: 420, color: HEROES.anvil.color, weapon: 'minigun', offset: [-2.2, 1.6],   // 第三人称：碎石机腰间端着
    range: 32, dmg: 7, burst: 5, gap: 0.1, cd: 1.15, hit: 0.62, tracer: [1, 3.5, 6], tracerW: 0.02, sound: 'minigun', vol: 0.45 },
  raven: { id: 'raven', name: '渡鸦', hp: 260, color: HEROES.raven.color, weapon: 'railgun', offset: [2.6, -3.4],
    range: 58, dmg: 34, burst: 1, gap: 0.1, cd: 1.7, hit: 0.85, tracer: [1.5, 5, 6], tracerW: 0.035, sound: 'rail', vol: 0.32 },
};

const _v = new V3(), _v2 = new V3(), _d = new V3(), _goal = new V3(), _eye = new V3(), _mz = new V3();
const hits: RayHit[] = [];

// ---------- 队友本体 ----------
export class Mate implements Actor {
  def: MateDef; av: HeroAvatar;
  id = nextActorId(); kind = 'ai' as const; name: string; hero: MateId; color: string;
  r = 0.42; h = 1.8; eye = 1.6; onGround = true; aggro: number; lastHurt = -1e9;
  spectating = false; use = false; reviveP = 0; rescueP = 0; countScale = false; tempArmor = 0; tempArmorT = 0;
  get downed() { return this.down; } get maxHp() { return this.def.hp; }
  /** 正在去救的真人（倒地中）；救人进度写在对方的 rescueP 里 */
  rescuing: Actor | null = null;
  pos = new V3(); vel = new V3(); yaw = 0; hp = 0; active = false; down = false; downT = 0; revive = 0;
  path: Vec3[] = []; pathT = 0; pathGoal = new V3(); target: Enemy | null = null; targetVis = false; thinkT = 0;
  fireT = 1; burstLeft = 0; burstT = 0; abilityT = 4; markT = 3; healT = 0; stuckT = 0; lastPos = new V3();
  aimP = 0; shots = 0; act = ''; actT = 0;
  constructor(id: MateId) {
    const def = this.def = DEFS[id];
    this.name = def.name; this.hero = id; this.color = def.color;
    this.aggro = id === 'anvil' ? 1 : 1.35;   // 敌人稍微偏向真人（距离 ×1.35）；铁砧例外：敌人优先打他
    this.av = new HeroAvatar(id, def.color);
  }
  spawn(at: Vec3, yaw: number) {
    const c = nearestFree(...(cellOf(at.x, at.z) as [number, number]));
    this.pos.set(c[0] - NAV.ox + 0.5, 0, c[1] - NAV.oz + 0.5); this.pos.y = floorAt(this.pos.x, this.pos.z, 0.3);
    this.vel.set(0, 0, 0); this.yaw = yaw; this.hp = this.def.hp; this.active = true; this.down = false; this.downT = 0; this.revive = 0;
    this.path = []; this.target = null; this.fireT = 1; this.burstLeft = 0; this.abilityT = 4; this.markT = 3; this.healT = 0; this.act = ''; this.rescuing = null;
    this.av.pose.pos.copy(this.pos); this.av.pose.yaw = yaw; this.av.pose.act = ''; this.av.show(true); this.av.snap();
    addActor(this);
  }
  remove() { this.active = false; this.av.show(false); removeActor(this); }
  hurt(dmg: number, _from?: Vec3) {
    if (!this.active || this.down) return;
    if (net.role === 'client') { this.av.hit(); return; }   // 联网客户端：队友的生命以服务器为准
    const d = absorb(this, dmg * game.dmgMul * 0.55); this.av.hit(); this.lastHurt = performance.now(); if (d <= 0) return;
    this.hp -= d;
    if (this.hp <= 0) this.goDown();
  }
  /** 击退：队友的移动由 AI 每帧重算，这里只把人推开一点 */
  knock(dir: Vec3, force: number, _up: number) { if (!this.down && net.role !== 'client') { this.pos.x += dir.x * force * 0.05; this.pos.z += dir.z * force * 0.05; } }
  head(out: Vec3) { return this.av.headWorld(out); }
  goDown() {
    this.down = true; this.downT = 30; this.hp = 0; this.revive = 0; this.target = null; this.burstLeft = 0; this.rescuing = null;
    burst(_v.copy(this.pos).setY(this.pos.y + 1), 20, [0.6, 3, 4], 3, 0.2, 0.6);
    if (this.def.id === 'anvil') dropBarrier('ai');
    hooks.callout(this.def.id + 'Down');
  }
  standUp(frac: number) {
    this.down = false; this.hp = this.def.hp * frac; this.revive = 0;
    burst(_v.copy(this.pos).setY(this.pos.y + 1), 24, [1, 4, 1.2], 3, 0.18, 0.6); Sfx.play('heal', panOf(this.pos), volOf(this.pos) * 0.7);
    hooks.callout(this.def.id + 'Up');
  }
  muzzle(out: Vec3) { return this.av.muzzleWorld(out); }
  setAct(a: string) { this.act = a; this.actT = 0; }
}

export const mates: Mate[] = [];
/** 战役攀升段：队友固定站在这个平台上（不寻路、不瞬移，只在平台范围内移动） */
export const mateHold = { mover: null as Mover | null };
/** 把所有队友放到平台上（平台中心两侧各 2.2m，第三个在后面） */
export function placeMatesOn(m: Mover) {
  mateHold.mover = m;
  const OFF = [[-2.2, 1.6], [2.2, -1.6], [0, 2.6]];
  mates.forEach((mt, i) => { if (!mt.active) return; const o = OFF[i % 3]; mt.pos.set(m.pos.x + o[0], m.c.max.y, m.pos.z + o[1]); mt.vel.set(0, 0, 0); mt.path = []; });
}
/** 平台范围内的坐标（留 0.6m 边距）*/
function holdClamp(m: Mate) {
  const h = mateHold.mover; if (!h) return;
  m.pos.x = clamp(m.pos.x, h.c.min.x + 0.6, h.c.max.x - 0.6); m.pos.z = clamp(m.pos.z, h.c.min.z + 0.6, h.c.max.z - 0.6); m.pos.y = h.c.max.y;
}
const pool: Partial<Record<MateId, Mate>> = {};
export function getMate(id: MateId) { return (pool[id] ||= new Mate(id)); }
export function spawnMate(id: MateId, at: Vec3, yaw = player.yaw) { const m = getMate(id); if (!mates.includes(m)) mates.push(m); m.spawn(at, yaw); return m; }
export function clearMates() { mateHold.mover = null; for (const m of mates) m.remove(); mates.length = 0; dropBarrier('ai'); }
/** 检查点重开：队友回到玩家身边、满血 */
export function resetMatesNear(at: Vec3, yaw: number) { mateHold.mover = null; for (const m of mates) { const off = rot(m.def.offset, yaw); m.spawn(_v.set(at.x + off.x, 0, at.z + off.z), yaw); } }
const rot = (o: [number, number], yaw: number) => {
  const fx = -Math.sin(yaw), fz = -Math.cos(yaw), rx = Math.cos(yaw), rz = -Math.sin(yaw);
  return _v2.set(rx * o[0] + fx * o[1], 0, rz * o[0] + fz * o[1]);
};

/** 本机玩家正在扶起谁（AI 队友或其他真人；HUD 提示用），由这里和 campaign/runner.ts 写入 */
export const reviveInfo = { target: null as Actor | null, p: 0 };
/** AI 队友救援本机玩家的进度（0~1，就是 player.rescueP），HUD 读取 */
export const rescue = { p: 0, by: null as Mate | null };
// 治疗信标给队友回血（信标本身在 heroes/gear.ts）
gearHooks.healAllies = (at: Vec3, r: number, amount: number) => { for (const m of mates) if (m.active && !m.down && m.pos.distanceTo(at) < r) m.hp = Math.min(m.def.hp, m.hp + amount); };

function pickTarget(m: Mate) {
  _eye.set(m.pos.x, m.pos.y + 1.6, m.pos.z);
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
    if (e.stunT > 0) s *= 0.7;                                            // 被 EMP 瘫痪的：趁机打
    if (e === m.target) s *= 0.85;                                         // 目标粘性，避免来回切换
    if (s < bs) { bs = s; best = e; }
  }
  return best;
}
function shoot(m: Mate) {
  const e = m.target; if (!e || !e.alive) return;
  const mz = m.muzzle(_mz).clone();
  const sniper = m.def.id === 'raven';
  const head = sniper && rand() < 0.3;
  if (head) e.headPoint(_v); else e.aimPoint(_v);
  const dist = mz.distanceTo(_v);
  const hit = rand() < clamp(m.def.hit - dist * (sniper ? 0.003 : 0.008), 0.15, 0.95);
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
  tracer(mz, endP, m.def.tracer, m.def.tracerW, sniper ? 0.18 : 0.06);
  emit(mz, _v.copy(_d).multiplyScalar(2), 0.08, sniper ? 0.25 : 0.12, 0, [1, 4, 5]);
  m.shots++;
  Sfx.play(m.def.sound, panOf(m.pos), volOf(m.pos) * m.def.vol);
}
/** AI 火花：往目标扔 EMP（大约 0.8 秒后落到目标脚下） */
function throwEmpAt(m: Mate, at: Vec3) {
  const t = HEROES.spark.tactical, from = m.muzzle(_mz).clone(), T = 0.8;
  const v = new V3((at.x - from.x) / T, (at.y - from.y) / T + 0.5 * 18 * T, (at.z - from.z) / T);
  throwGrenade(from, v, t.fuse, (p) => applyEmp(p, t.radius, t.stun, t.shieldOff, t.dmg, 'ally'));
}

function updateMate(m: Mate, dt: number, now: number) {
  if (m.act) { m.actT += dt; if (m.actT > 0.6) m.act = ''; }
  const P = m.av.pose, L = leader();
  // ---- 倒地：任何真人靠近按住互动键 1.5 秒扶起（铁砧 ×1.5）；30 秒后自己起来 ----
  if (m.down) {
    holdClamp(m);   // 攀升中倒地：跟着平台走
    m.downT -= dt;
    const rv = reviverNear(m.pos, 2.4);
    if (beamLink.target === m) { m.revive += dt * 1.5 / HEROES.egret.passive.time; if (m.revive >= 1.5) m.standUp(0.6); }   // 白鹭的光束：2 秒扶起
    else if (rv) { m.revive += dt * reviveRate(rv); if (rv === (player as unknown as Actor)) { reviveInfo.target = m; reviveInfo.p = m.revive / 1.5; } if (m.revive >= 1.5) m.standUp(0.6); }
    else m.revive = Math.max(0, m.revive - dt * 2);
    if (m.down && m.downT <= 0) m.standUp(0.4);
    P.pos.copy(m.pos); P.vel.set(0, 0, 0); P.act = m.down ? 'downed' : ''; P.pitch = -0.1;
    m.av.update(dt);
    return;
  }
  // ---- 选目标 ----
  m.thinkT -= dt;
  if (m.thinkT <= 0) {
    m.thinkT = 0.22; m.target = pickTarget(m); m.targetVis = !!m.target;
  }
  const tg = m.target && m.target.alive ? m.target : null;
  // ---- 站位（围绕领队）----
  const isAnvil = m.def.id === 'anvil', lp = L.pos;
  if (tg) {
    tg.aimPoint(_v); _d.set(_v.x - lp.x, 0, _v.z - lp.z).normalize();
    const px = -_d.z, pz = _d.x, side = isAnvil ? -1 : 1;
    if (isAnvil) _goal.set(lp.x + _d.x * 2.6 + px * 1.3 * side, 0, lp.z + _d.z * 2.6 + pz * 1.3 * side);
    else if (m.def.id === 'spark') _goal.set(lp.x + _d.x * 1.2 - px * 3.2, 0, lp.z + _d.z * 1.2 - pz * 3.2);
    else _goal.set(lp.x - _d.x * 3.5 + px * 2.8, 0, lp.z - _d.z * 3.5 + pz * 2.8);
  } else { const o = rot(m.def.offset, L.yaw); _goal.set(lp.x + o.x, 0, lp.z + o.z); }
  const bar = barrierRef();
  if (isAnvil && bar && barrierActive('ai')) _goal.set(bar.c.x - bar.n.x * 0.9, 0, bar.c.z - bar.n.z * 0.9);
  const rt = m.rescuing && m.rescuing.downed ? m.rescuing : null;   // 去救倒地的真人
  if (rt) _goal.set(rt.pos.x, 0, rt.pos.z);
  const held = !!mateHold.mover;
  if (!held) { const gc = cellOf(_goal.x, _goal.z), fc = nearestFree(gc[0], gc[1]); _goal.set(fc[0] - NAV.ox + 0.5, 0, fc[1] - NAV.oz + 0.5); }
  // ---- 追不上就瞬移（离领队 40m 以上）----
  const pd = Math.hypot(lp.x - m.pos.x, lp.z - m.pos.z);
  if (pd > 40 && !held && !rt) { const o = rot(m.def.offset, L.yaw); m.spawn(_v.set(lp.x + o.x * 1.5, 0, lp.z + o.z * 1.5 + 0.01), L.yaw); m.hp = Math.max(m.hp, m.def.hp * 0.5); return; }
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
  // 给真人让路（救人时不让）
  if (!rt) for (const h of partyHumans()) {
    if (h.spectating) continue;
    const dxp = m.pos.x - h.pos.x, dzp = m.pos.z - h.pos.z, d2p = dxp * dxp + dzp * dzp;
    if (d2p < 2.0 && d2p > 1e-4) { want.x += dxp / d2p * 2; want.z += dzp / d2p * 2; }
  }
  for (const o of mates) if (o !== m && o.active) { const dx = m.pos.x - o.pos.x, dz = m.pos.z - o.pos.z, dd = dx * dx + dz * dz; if (dd < 1.6 && dd > 1e-4) { want.x += dx / dd; want.z += dz / dd; } }
  const speed = (pd > 12 ? 7 : 5.2) * (rt ? 1.3 : 1);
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
  // ---- 朝向（模型约定：yaw = 0 朝 +Z）----
  let face = m.yaw;
  if (tg) { tg.aimPoint(_v); face = Math.atan2(_v.x - m.pos.x, _v.z - m.pos.z); }
  else if (Math.hypot(m.vel.x, m.vel.z) > 0.6) face = Math.atan2(m.vel.x, m.vel.z);
  m.yaw = wrapAngle(m.yaw + wrapAngle(face - m.yaw) * Math.min(1, dt * 8));
  // ---- 开火 ----
  if (tg && m.targetVis) {
    if (m.burstLeft > 0) { m.burstT -= dt; if (m.burstT <= 0) { shoot(m); m.burstLeft--; m.burstT = m.def.gap; } }
    else { m.fireT -= dt; if (m.fireT <= 0) { m.burstLeft = m.def.burst; m.burstT = 0; m.fireT = m.def.cd * (0.85 + rand() * 0.3); } }
  }
  // ---- 技能 ----
  m.abilityT -= dt;
  if (isAnvil) {
    const recentlyHurt = now - L.lastHurt < 2500;
    if (m.abilityT <= 0 && tg && pd < 9 && recentlyHurt) {
      tg.aimPoint(_v); _d.set(_v.x - m.pos.x, 0, _v.z - m.pos.z).normalize();
      deployBarrier(_v2.set(m.pos.x + _d.x * 1.8, 0, m.pos.z + _d.z * 1.8), _d); m.abilityT = 16; m.setAct('shield'); hooks.callout('barrier');
    }
    if (barrierActive('ai') && !m.act) m.setAct('shield');
  } else if (m.def.id === 'raven') {
    m.markT -= dt;
    if (m.markT <= 0) {
      m.markT = 10; let n = 0; _eye.set(m.pos.x, m.pos.y + 1.6, m.pos.z);
      for (const e of enemies) if (e.alive && !e.hidden && e.aimPoint(_v).distanceTo(_eye) < 50 && canSee(_eye, _v)) { e.markedUntil = Math.max(e.markedUntil, now + 6500); n++; }
      if (n >= 2) hooks.callout('mark');
    }
    // 治疗信标：给 30 米内血量最低（< 45%）的真人放
    m.healT -= dt;
    if (m.healT <= 0) {
      let low: Actor | null = null, lk = 0.45;
      for (const h of partyHumans()) if (!h.downed && !h.spectating && h.hp > 0 && h.hp / h.maxHp < lk && h.pos.distanceTo(m.pos) < 30) { lk = h.hp / h.maxHp; low = h; }
      if (low) { dropBeacon(low.pos); m.healT = 22; m.setAct('throw'); hooks.callout('heal'); }
    }
  } else if (tg && m.targetVis && m.abilityT <= 0) {
    // 火花：目标周围 5 米内有 3 个以上机兵（或者是盾兵）就扔 EMP
    tg.aimPoint(_v); let n = 0;
    for (const e of enemies) if (e.alive && !e.type.boss && e.pos.distanceTo(tg.pos) < 5) n++;
    if ((n >= 3 || tg.type.id === 'shield') && m.pos.distanceTo(tg.pos) < 24) { throwEmpAt(m, _v2.set(tg.pos.x, tg.pos.y, tg.pos.z)); m.abilityT = 18; m.setAct('throw'); }
    else m.abilityT = 1.5;
  }
  // 救援倒地的真人：走到身边后 2.2 秒扶起（进度写在对方的 rescueP）
  const rescuingNow = !!rt && Math.hypot(rt.pos.x - m.pos.x, rt.pos.z - m.pos.z) < 1.8;
  if (rescuingNow) { rt!.rescueP += dt / 2.2; rescued.add(rt!); if (rt === (player as unknown as Actor)) rescue.by = m; }
  // ---- 姿态 → 第三人称模型 ----
  let pitch = 0;
  if (tg) { tg.aimPoint(_v); pitch = Math.atan2(_v.y - (m.pos.y + 1.45), Math.max(1, Math.hypot(_v.x - m.pos.x, _v.z - m.pos.z))); }
  m.aimP = damp(m.aimP, tg ? clamp(pitch, -0.9, 0.9) : -0.15, 8, dt);
  P.pos.copy(m.pos); P.vel.copy(m.vel); P.yaw = m.yaw; P.pitch = m.aimP; P.onGround = true; P.landV = 0;
  P.weapon = m.def.weapon; P.shot = m.shots; P.reload = -1; P.swap = -1; P.ads = 0;
  P.act = rescuingNow ? 'revive' : m.act; P.actT = m.actT / 0.55; P.low = tg ? 0 : 0.4;
  m.av.update(dt);
}

const rescued = new Set<Actor>();
/** 给每个倒地（没在观战）的真人派一个离他最近的、空闲的 AI 队友去救 */
function assignRescuers() {
  for (const m of mates) if (m.rescuing && (!m.rescuing.downed || m.down)) m.rescuing = null;
  for (const h of partyHumans()) {
    if (!h.downed || mates.some(m => m.rescuing === h)) continue;
    let best: Mate | null = null, bd = 1e9;
    for (const m of mates) if (m.active && !m.down && !m.rescuing) { const d = m.pos.distanceTo(h.pos); if (d < bd) { bd = d; best = m; } }
    if (best) best.rescuing = h;
  }
}
export function updateMates(dt: number) {
  const now = performance.now();
  reviveInfo.target = null; reviveInfo.p = 0; rescue.by = null; rescued.clear();
  assignRescuers();
  for (const m of mates) if (m.active) updateMate(m, dt, now);
  // 没人在救的真人：救援进度慢慢回落
  for (const h of partyHumans()) if (h.downed && !rescued.has(h)) h.rescueP = Math.max(0, h.rescueP - dt * 0.5);
  rescue.p = player.rescueP;
  // 屏障的主人（AI 铁砧）倒地或不在场：屏障收起
  if (barrierActive('ai') && !mates.some(m => m.active && !m.down && m.def.id === 'anvil')) dropBarrier('ai');
}
/** 过场镜头期间：队友只更新模型（摆好姿势），不做 AI */
export function poseMates(dt: number) { for (const m of mates) if (m.active) { m.av.pose.vel.set(0, 0, 0); m.av.update(dt); } }
export const mateDefs = DEFS;
// Boss 全屏技能前：AI 铁砧在 at 处展开屏障（不受技能冷却限制；铁砧倒地或不在场时返回 false——玩家自己是铁砧时要自己举盾或开穹顶）
hooks.barrierAt = (at: Vec3, facing: Vec3) => {
  const a = mates.find(m => m.active && !m.down && m.def.id === 'anvil'); if (!a) return false;
  deployBarrier(at, facing); a.abilityT = Math.max(a.abilityT, 10); a.setAct('shield'); hooks.callout('barrier'); return true;
};
