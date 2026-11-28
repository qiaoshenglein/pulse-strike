// 迫击机兵：远距离压制。保持 14~30m 距离，靠近就后撤；每 3~4.5 秒朝目标（预判位置）发射一枚抛物线炮弹
// 炮弹落点有红圈预警（约 1.3~2.3 秒），躲在掩体后不安全——红圈出现就该挪位置。背部弹药架是弱点（×2）
import { V3, clamp, rand, type Vec3 } from '../core/util';
import { Sfx } from '../core/audio';
import { findPath } from '../world/nav';
import { floorAt } from '../world/physics';
import { nearestHumanPos } from '../game/actors';
import { panOf, volOf } from '../game/player';
import { emit } from '../fx/effects';
import { groundMove, turnToward, fireShell } from './common';
import { enemies } from './registry';
import { pickPatrol, followPath, animateHumanoid, perceive } from './guard';
import type { Enemy, EnemyType } from './enemy';

const _to = new V3(), _mz = new V3(), _v = new V3(), _at = new V3();
const MUZ = new V3(0.3, 2.215, 0.34);

export const MORTAR: EnemyType = {
  id: 'mortar', name: '迫击机兵', model: 'mortar', hp: 180,
  colors: { paint: 0xb9a774, accent: 0xd8382f, dark: 0x2c3038, metal: 0xa0a8b2 }, glow: 0xff5a2a, visor: 0xff4a2a, outline: 0xc4161c,
  hierarchy: { base: '', torso: '', head: 'torso', armL: 'torso', armR: 'torso' },
  hits: [
    { g: 'head', c: [0, 1.8, 0.01], r: 0.25, head: true },
    { g: 'torso', c: [0, 1.30, -0.03], r: 0.42 }, { g: 'base', c: [0, 0.66, 0], r: 0.30 },
    { g: 'torso', c: [0.5, 1.5, 0], r: 0.19 }, { g: 'torso', c: [-0.5, 1.5, 0], r: 0.19 },
    { g: 'armR', c: [0.62, 1.15, 0.38], r: 0.17 }, { g: 'armL', c: [-0.6, 1.04, 0.16], r: 0.15 },
    { g: 'torso', c: [0, 1.34, -0.4], r: 0.25, crit: 2 },          // 背部弹药架（弱点）
    { g: 'torso', c: [0.3, 1.95, 0.12], r: 0.17 },                 // 炮管
  ],
  spawn(e) {
    Object.assign(e.ai, { state: 'patrol', path: [], repath: 0, see: false, lostT: 0, lastKnown: new V3(), tgt: null, react: 0, think: rand() * 0.2,
      fireCd: 2 + rand() * 1.5, tele: 0, strafe: rand() < 0.5 ? 1 : -1, strafeT: 1, chaseT: 0 });
    e.yaw = rand() * 6.28; pickPatrol(e);
  },
  update(e, dt) {
    const A = e.ai; perceive(e, dt, 44);
    const now = performance.now();
    const tp = A.see && A.tgt ? A.tgt.ground : A.lastKnown;
    const toP = _to.set(tp.x - e.pos.x, 0, tp.z - e.pos.z), dist = toP.length();
    const desired = new V3(); let speed = 0, faceYaw = e.yaw;
    const recent = now - (A.lastSeen || 0) < 3500;   // 3.5 秒内见过目标：继续朝最后位置炮击
    if (A.state === 'patrol') { speed = 1.9; if (!A.path.length) pickPatrol(e); faceYaw = followPath(e, desired); }
    else if (A.state === 'attack') {
      faceYaw = Math.atan2(toP.x, toP.z);
      if (!A.see) { A.lostT += dt; if (A.lostT > 3.5) { A.state = 'chase'; A.path = findPath(e.pos, A.lastKnown); A.chaseT = 0; } }
      A.strafeT -= dt; if (A.strafeT <= 0) { A.strafeT = 1.6 + rand() * 1.8; A.strafe *= -1; }
      const n = toP.clone().normalize();
      desired.set(-n.z * A.strafe * 0.6, 0, n.x * A.strafe * 0.6);
      if (dist < 14) desired.addScaledVector(n, -1.4); else if (dist > 30) desired.addScaledVector(n, 1);
      speed = dist < 14 ? 2.8 : 1.8;
      A.react -= dt;
      if (A.tele > 0) {
        A.tele -= dt;
        if (rand() < dt * 30) emit(mz(e), _v.set((rand() - .5) * .3, 0.8, (rand() - .5) * .3), 0.3, 0.12, 0, [4, 1.4, 0.4]);
        if (A.tele <= 0) launch(e, dist);
      } else if (A.react <= 0 && (A.see || recent) && dist > 7 && dist < 46) {
        A.fireCd -= dt;
        if (A.fireCd <= 0) { A.tele = 0.85; A.fireCd = 3 + rand() * 1.5; Sfx.play('slamCharge', panOf(e.pos), volOf(e.pos) * 0.7); }
      }
    } else if (A.state === 'chase') {
      speed = 2.6; A.chaseT += dt;
      if (A.path.length) faceYaw = followPath(e, desired); else if (A.chaseT > 5) { A.state = 'patrol'; pickPatrol(e); }
      A.repath -= dt; if (A.repath <= 0) { A.repath = 1.5; A.path = findPath(e.pos, A.lastKnown); }
    }
    groundMove(e, desired, speed, enemies, dt);
    turnToward(e, faceYaw, 5, dt);
    const tele = A.tele > 0 ? 1 - A.tele / 0.85 : 0;
    animateHumanoid(e, dt, A.state !== 'patrol' ? (A.tgt ? A.tgt.aim : null) : null, tele * 0.6);
    // 蓄力时身体下蹲后仰、炮口变亮
    e.parts.torso.rotation.x -= tele * 0.12;
    e.mats.visor.emissiveIntensity = A.tele > 0 ? 12 : (A.state === 'patrol' ? 3 : 5);
    e.mats.glow.emissiveIntensity = 3 + tele * 12 + e.flash * 6;
    e.mats.core.emissiveIntensity = 3.5 + Math.sin(e.bob * 2) * 1 + e.flash * 4;
  },
  onHit(e) { if (e.ai.state === 'patrol') { e.ai.state = 'attack'; e.ai.lastKnown.copy(nearestHumanPos(e.pos)); e.ai.react = 0.3; } },
};
function mz(e: Enemy) { e.g.updateMatrixWorld(true); return e.parts.torso.localToWorld(_mz.copy(MUZ).sub(e.pivots.torso)); }
function launch(e: Enemy, dist: number) {
  const A = e.ai, t = A.tgt;
  const T = clamp(0.95 + dist * 0.035, 1.3, 2.3);
  const base: Vec3 = A.see && t ? t.ground : A.lastKnown;
  _at.copy(base);
  // 预判：只对玩家，按飞行时间的 55% 提前量
  if (A.see && t && t.kind === 'player' && t.actor) { _at.x += t.actor.vel.x * T * 0.55; _at.z += t.actor.vel.z * T * 0.55; }
  _at.x += (rand() - .5) * 1.6; _at.z += (rand() - .5) * 1.6;
  _at.y = floorAt(_at.x, _at.z, 3);
  const from = mz(e).clone();
  fireShell(from, _at, T, 4.2, 42);
  e.springs.kick.v += 6; e.springs.flX.v -= 3;
  for (let k = 0; k < 12; k++) emit(from, _v.set((rand() - .5) * 2, 1 + rand() * 2, (rand() - .5) * 2), 0.9, 0.4, 0.9, [0.6, 0.55, 0.5], -0.4, 1.4);
  Sfx.play('slam', panOf(e.pos), volOf(e.pos) * 0.55);
}
