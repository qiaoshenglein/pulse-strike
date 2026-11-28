// 守卫机兵：巡逻 → 发现目标 → 保持中距离横移 → 蓄力三连发；躯干/头部追踪目标、臂炮后坐、受击晃动
import { V3, clamp, damp, rand, stepSpring, type Vec3 } from '../core/util';
import { Sfx } from '../core/audio';
import { findPath } from '../world/nav';
import { nearestHumanPos } from '../game/actors';
import { panOf, volOf } from '../game/player';
import { emit } from '../fx/effects';
import { pickTarget, groundMove, turnToward, fireOrb } from './common';
import { mapRef, enemies } from './registry';
import type { Enemy, EnemyType } from './enemy';

const _eye = new V3(), _to = new V3(), _mz = new V3(), _v = new V3(), _v2 = new V3();
export const GUARD_COLORS = { paint: 0xece8df, accent: 0xd8382f, dark: 0x2c3038, metal: 0xa0a8b2 };

export function pickPatrol(e: Enemy) {
  const map = mapRef.map!, wp = map.waypoints;
  if (map.hunt && wp.length > 6) {
    // 大地图：在离玩家最近的几个巡逻点里随机挑一个（敌人会逐渐向玩家靠拢，但不会直接锁定位置）
    const hp = nearestHumanPos(e.pos);
    const near = wp.map(p => ({ p, d: Math.hypot(p.x - hp.x, p.z - hp.z) })).filter(o => o.d > 5).sort((a, b) => a.d - b.d).slice(0, 6);
    e.ai.target = near[Math.floor(rand() * near.length)].p;
  } else e.ai.target = wp[Math.floor(rand() * wp.length)];
  e.ai.path = findPath(e.pos, e.ai.target);
}
export function followPath(e: Enemy, desired: Vec3) {
  const wp = e.ai.path[0];
  if (wp) { desired.set(wp.x - e.pos.x, 0, wp.z - e.pos.z); if (desired.length() < 0.6) e.ai.path.shift(); return Math.atan2(desired.x, desired.z); }
  return e.yaw;
}
/** 守卫与盾兵共用：躯干/头/手臂的程序动画 */
export function animateHumanoid(e: Enemy, dt: number, tgt: Vec3 | null, tele: number) {
  const A = e.ai, P = e.parts;
  let relYaw = 0, pitchTo = 0, dist = 10;
  if (tgt) {
    _to.set(tgt.x - e.pos.x, 0, tgt.z - e.pos.z); dist = _to.length();
    relYaw = Math.atan2(Math.sin(Math.atan2(_to.x, _to.z) - e.yaw), Math.cos(Math.atan2(_to.x, _to.z) - e.yaw));
    pitchTo = -Math.atan2(tgt.y - (e.pos.y + 1.3), Math.max(dist, 0.5));
  }
  const engaged = !!tgt;
  A.tYaw = damp(A.tYaw || 0, engaged ? clamp(relYaw, -1.2, 1.2) * 0.65 : 0, 6, dt);
  A.hYaw = damp(A.hYaw || 0, engaged ? clamp(relYaw - A.tYaw, -0.6, 0.6) : Math.sin(e.bob * 0.45) * 0.55, 8, dt);
  A.hPitch = damp(A.hPitch || 0, engaged ? clamp(pitchTo, -0.5, 0.5) : 0.08, 8, dt);
  A.armP = damp(A.armP || 0, engaged ? clamp(pitchTo, -0.6, 0.6) - 0.05 : 0.35, 7, dt);
  const S = e.springs;
  stepSpring(S.kick, 300, 22, dt); stepSpring(S.flX, 180, 12, dt); stepSpring(S.flZ, 180, 12, dt);
  P.torso.rotation.set(S.flX.x - tele * 0.08, A.tYaw, S.flZ.x + Math.sin(e.bob) * 0.03);
  P.head.rotation.set(A.hPitch + S.flX.x * 0.6, A.hYaw, -S.flZ.x * 0.5);
  P.armR.rotation.set(A.armP - S.kick.x * 0.9 - tele * 0.06, 0, 0);
  P.armR.position.z = P.armR.userData.home.z - S.kick.x * 0.1;
  P.base.rotation.y += dt * (1.5 + Math.hypot(e.vel.x, e.vel.z) * 0.8);   // 底座尾翼随推进旋转
  e.bob += dt * 2.4;
  e.g.position.set(e.pos.x, e.pos.y + Math.sin(e.bob) * 0.06 + 0.05, e.pos.z);
  e.g.rotation.set(clamp(e.vel.dot(_v.set(Math.sin(e.yaw), 0, Math.cos(e.yaw))) * 0.04, -0.2, 0.2), e.yaw, 0);
  if (rand() < dt * 30) emit(_v2.set(e.g.position.x, e.g.position.y + 0.32, e.g.position.z), _v.set((rand() - .5) * .4, -1.5 - rand(), (rand() - .5) * .4), 0.3, 0.16, 0.02, [3, 1.1, 0.4]);
  return dist;
}
/** 从右臂炮口发射 */
export function armMuzzle(e: Enemy, out: Vec3) {
  e.g.updateMatrixWorld(true);
  const mz = (e.type.id === 'shield' ? MUZZLE_SH : MUZZLE_G);
  return e.parts.armR.localToWorld(out.copy(mz).sub(e.pivots.armR));
}
const MUZZLE_G = new V3(0.62, 1.15, 0.69), MUZZLE_SH = new V3(0.744, 1.15, 0.773);

/** 守卫与盾兵共用的感知：每 0.15s 选一次目标 */
export function perceive(e: Enemy, dt: number, maxDist = 32) {
  const A = e.ai; A.think -= dt;
  if (A.think > 0) return;
  A.think = 0.15;
  _eye.set(e.pos.x, e.pos.y + 1.8, e.pos.z);
  const t = pickTarget(e, _eye, maxDist, A.state === 'patrol' ? 0.35 : -1);
  if (t) {
    if (!A.see && A.state === 'patrol') { A.react = 0.55; Sfx.play('alert', panOf(e.pos), volOf(e.pos)); }
    A.see = true; A.lostT = 0; A.tgt = t; A.lastKnown.copy(t.ground); A.lastSeen = performance.now();
    if (A.state === 'patrol') A.state = 'attack';
  } else A.see = false;
}

export const GUARD: EnemyType = {
  id: 'guard', name: '守卫机兵', model: 'bot', hp: 200,
  colors: GUARD_COLORS, glow: 0xff5a2a, visor: 0xff4a2a, outline: 0xc4161c,
  hierarchy: { base: '', torso: '', head: 'torso', armL: 'torso', armR: 'torso' },
  hits: [
    { g: 'head', c: [0, 1.8, 0.01], r: 0.25, head: true },
    { g: 'torso', c: [0, 1.30, -0.03], r: 0.42 }, { g: 'base', c: [0, 0.66, 0], r: 0.30 },
    { g: 'torso', c: [0.5, 1.5, 0], r: 0.19 }, { g: 'torso', c: [-0.5, 1.5, 0], r: 0.19 },
    { g: 'armR', c: [0.62, 1.15, 0.38], r: 0.17 }, { g: 'armL', c: [-0.6, 1.04, 0.16], r: 0.15 },
  ],
  spawn(e) {
    Object.assign(e.ai, { state: 'patrol', path: [], repath: 0, see: false, lostT: 0, lastKnown: new V3(), tgt: null,
      fireCd: 1 + rand(), tele: 0, burst: 0, burstT: 0, strafe: rand() < 0.5 ? 1 : -1, strafeT: 1, react: 0, think: rand() * 0.2, chaseT: 0 });
    e.yaw = rand() * 6.28; pickPatrol(e);
  },
  update(e, dt) {
    const A = e.ai; perceive(e, dt);
    const tp = A.see && A.tgt ? A.tgt.ground : A.lastKnown;
    const toP = _to.set(tp.x - e.pos.x, 0, tp.z - e.pos.z), dist = toP.length();
    const desired = new V3(); let speed = 0, faceYaw = e.yaw;
    if (A.state === 'patrol') {
      speed = 2.1 * (e.type.speedMul ?? 1); if (!A.path.length) pickPatrol(e); faceYaw = followPath(e, desired);
    } else if (A.state === 'attack') {
      faceYaw = Math.atan2(toP.x, toP.z);
      if (!A.see) { A.lostT += dt; if (A.lostT > 0.9) { A.state = 'chase'; A.path = findPath(e.pos, A.lastKnown); A.chaseT = 0; } }
      A.strafeT -= dt; if (A.strafeT <= 0) { A.strafeT = 1.2 + rand() * 1.6; A.strafe *= -1; }
      const n = toP.clone().normalize();
      desired.set(-n.z * A.strafe, 0, n.x * A.strafe);
      if (dist > 15) desired.addScaledVector(n, 1.2); else if (dist < 7) desired.addScaledVector(n, -1);
      speed = 2.6 * (e.type.speedMul ?? 1);
      // 开火节奏：冷却 -> 蓄力（面罩变亮）-> 三连发
      A.react -= dt;
      if (A.react <= 0 && A.see && dist < 26) {
        if (A.burst > 0) { A.burstT -= dt; if (A.burstT <= 0) { shoot(e, dist); A.burst--; A.burstT = 0.13; } }
        else if (A.tele > 0) { A.tele -= dt; if (A.tele <= 0) { A.burst = 3; A.burstT = 0; } }
        else { A.fireCd -= dt; if (A.fireCd <= 0) { A.tele = 0.45; A.fireCd = (1.6 + rand() * 1.0) * (e.type.fireMul ?? 1); Sfx.play('charge', panOf(e.pos), volOf(e.pos) * 0.8); } }
      }
    } else if (A.state === 'chase') {
      speed = 3.7 * (e.type.speedMul ?? 1); A.chaseT += dt;
      if (A.path.length) faceYaw = followPath(e, desired); else if (A.chaseT > 4) { A.state = 'patrol'; pickPatrol(e); }
      A.repath -= dt; if (A.repath <= 0) { A.repath = 1.2; A.path = findPath(e.pos, A.lastKnown); }
    }
    groundMove(e, desired, speed, enemies, dt);
    turnToward(e, faceYaw, 7, dt);
    const tele = A.tele > 0 ? 1 - A.tele / 0.45 : 0;
    animateHumanoid(e, dt, A.state !== 'patrol' ? (A.tgt ? A.tgt.aim : null) : null, tele);
    e.mats.visor.emissiveIntensity = A.tele > 0 || A.burst > 0 ? 14 : (A.state === 'patrol' ? 3 : 5);
    e.mats.glow.emissiveIntensity = 3 + Math.sin(e.bob * 3) * 0.8 + e.flash * 6;
  },
  onHit(e) { if (e.ai.state === 'patrol') { e.ai.state = 'attack'; e.ai.lastKnown.copy(nearestHumanPos(e.pos)); e.ai.react = Math.min(e.ai.react, 0.1); } },
};

function shoot(e: Enemy, dist: number) {
  const t = e.ai.tgt; if (!t) return;
  const mz = armMuzzle(e, _mz);
  const aim = t.aim.clone();
  if (t.kind === 'player' && t.actor) aim.addScaledVector(t.actor.vel, dist / 26 * 0.55);   // 预判真人移动
  fireOrb(mz, aim, 26, 8 * (e.type.dmgMul ?? 1), 0.45 + dist * 0.06);
  e.springs.kick.v += 9;
  Sfx.play('eshot', panOf(e.pos), volOf(e.pos));
}
