// 火箭机兵：中远距离（11~28m）压制。发现目标后几乎站定，肩扛发射筒射出红色瞄准激光 1.2 秒，然后发射一枚较慢（17m/s）、轻微追踪的火箭弹
// 应对：① 锁定时躲到掩体后（视线中断累计 0.4 秒即取消锁定）② 飞行中的火箭弹可以被击落，空中引爆还会炸伤附近敌人 ③ 绕后打背部火箭架（×2）
import * as THREE from 'three';
import { V3, clamp, damp, rand, type Vec3 } from '../core/util';
import { scene, camera } from '../core/render';
import { Sfx } from '../core/audio';
import { findPath } from '../world/nav';
import { rayWorld } from '../world/physics';
import { player, hooks } from '../game/state';
import { nearestHumanPos } from '../game/actors';
import { panOf, volOf } from '../game/player';
import { emit } from '../fx/effects';
import { groundMove, turnToward, fireRocket } from './common';
import { enemies } from './registry';
import { pickPatrol, followPath, animateHumanoid, perceive } from './guard';
import type { Enemy, EnemyType } from './enemy';

export const ROCKET_LOCK = 1.2;
const SPEED = 17, DMG = 38, RADIUS = 3.2, HOMING = 0.15;   // 追踪：最多 0.15 rad/s，只在发射后 0.8 秒内（横移仍然能躲开大部分）
const MUZ = new V3(0.5, 1.78, 0.68), REAR = new V3(0.5, 1.78, -0.66);
const _to = new V3(), _v = new V3(), _v2 = new V3(), _mz = new V3(), _rr = new V3(), _d = new V3(), _aim = new V3();
const laserGeo = new THREE.BoxGeometry(1, 1, 1); laserGeo.translate(0, 0, 0.5);

/** 发射筒上一点（模型坐标）→ 世界坐标 */
function podPoint(e: Enemy, local: Vec3, out: Vec3) { e.g.updateMatrixWorld(true); return e.parts.pod.localToWorld(out.copy(local).sub(e.pivots.pod)); }

export const ROCKET: EnemyType = {
  id: 'rocket', name: '火箭机兵', model: 'rocket', hp: 170,
  colors: { paint: 0x9aa6b4, accent: 0xd8382f, dark: 0x2c3038, metal: 0xa0a8b2 }, glow: 0xff5a2a, visor: 0xff3a24, outline: 0xc4161c,
  hierarchy: { base: '', torso: '', head: 'torso', armL: 'torso', armR: 'torso', pod: 'torso' },
  hits: [
    { g: 'head', c: [0, 1.8, 0.01], r: 0.25, head: true },
    { g: 'torso', c: [0, 1.30, -0.03], r: 0.42 }, { g: 'base', c: [0, 0.66, 0], r: 0.30 },
    { g: 'torso', c: [0.5, 1.5, 0], r: 0.19 }, { g: 'torso', c: [-0.5, 1.5, 0], r: 0.19 },
    { g: 'armR', c: [0.6, 1.04, 0.16], r: 0.15 }, { g: 'armL', c: [-0.6, 1.04, 0.16], r: 0.15 },
    { g: 'pod', c: [0.5, 1.78, 0.12], r: 0.19 }, { g: 'pod', c: [0.5, 1.78, 0.5], r: 0.18 },   // 肩扛发射筒
    { g: 'torso', c: [0, 1.4, -0.43], r: 0.25, crit: 2 },                                         // 背部火箭架（弱点）
  ],
  build(e) {
    const laser = new THREE.Mesh(laserGeo, new THREE.MeshBasicMaterial({ color: new THREE.Color(6, 0.9, 0.3), transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
    laser.visible = false; laser.frustumCulled = false; scene.add(laser); (e as any).laser = laser;
  },
  spawn(e) {
    Object.assign(e.ai, { state: 'patrol', path: [], repath: 0, see: false, lostT: 0, lastKnown: new V3(), tgt: null, react: 0, think: rand() * 0.2,
      fireCd: 1.5 + rand() * 1.5, lockT: -1, lockLost: 0, lockPt: new V3(), lockDur: ROCKET_LOCK,
      strafe: rand() < 0.5 ? 1 : -1, strafeT: 1, chaseT: 0, podP: 0, podKick: 0 });
    e.yaw = rand() * 6.28; pickPatrol(e);
  },
  update(e, dt) {
    const A = e.ai, laser = (e as any).laser as THREE.Mesh;
    perceive(e, dt, 42);
    const tp = A.see && A.tgt ? A.tgt.ground : A.lastKnown;
    const toP = _to.set(tp.x - e.pos.x, 0, tp.z - e.pos.z), dist = toP.length();
    const desired = new V3(); let speed = 0, faceYaw = e.yaw;
    if (A.state === 'patrol') { speed = 2; if (!A.path.length) pickPatrol(e); faceYaw = followPath(e, desired); }
    else if (A.state === 'attack') {
      faceYaw = Math.atan2(toP.x, toP.z);
      if (!A.see && A.lockT < 0) { A.lostT += dt; if (A.lostT > 2.5) { A.state = 'chase'; A.path = findPath(e.pos, A.lastKnown); A.chaseT = 0; } }
      A.strafeT -= dt; if (A.strafeT <= 0) { A.strafeT = 1.4 + rand() * 1.6; A.strafe *= -1; }
      const n = _v.copy(toP).normalize();
      desired.set(-n.z * A.strafe * 0.7, 0, n.x * A.strafe * 0.7);
      if (dist < 11) desired.addScaledVector(n, -1.3); else if (dist > 28) desired.addScaledVector(n, 1);
      speed = A.lockT >= 0 ? 0.5 : dist < 11 ? 2.9 : 2.1;   // 锁定期间几乎站定：给玩家反击 / 绕位的机会
      A.react -= dt;
      if (A.lockT < 0 && A.react <= 0 && A.see && A.tgt && dist > 6 && dist < 42) {
        A.fireCd -= dt;
        if (A.fireCd <= 0) { A.lockT = 0; A.lockLost = 0; A.lockPt.copy(A.tgt.aim); A.lockPt.y -= 0.8; Sfx.play('lock', panOf(e.pos), volOf(e.pos) * 0.9); }
      }
    } else if (A.state === 'chase') {
      speed = 3; A.chaseT += dt;
      if (A.path.length) faceYaw = followPath(e, desired); else if (A.chaseT > 5) { A.state = 'patrol'; pickPatrol(e); }
      A.repath -= dt; if (A.repath <= 0) { A.repath = 1.5; A.path = findPath(e.pos, A.lastKnown); }
    }
    groundMove(e, desired, speed, enemies, dt);
    turnToward(e, faceYaw, A.lockT >= 0 ? 7 : 5, dt);
    const k = A.lockT >= 0 ? A.lockT / ROCKET_LOCK : 0;
    animateHumanoid(e, dt, A.state !== 'patrol' ? (A.tgt ? A.tgt.aim : null) : null, k * 0.5);
    // 发射筒俯仰：指向锁定点 / 目标；发射时上跳
    const aimAt: Vec3 | null = A.lockT >= 0 ? A.lockPt : (A.state !== 'patrol' && A.tgt ? A.tgt.aim : null);
    const podTo = aimAt ? -Math.atan2(aimAt.y - (e.pos.y + 1.78), Math.max(0.5, Math.hypot(aimAt.x - e.pos.x, aimAt.z - e.pos.z))) : 0.1;
    A.podP = damp(A.podP, clamp(podTo, -0.6, 0.5), 8, dt); A.podKick = damp(A.podKick, 0, 6, dt);
    e.parts.pod.rotation.set(A.podP - A.podKick - e.parts.torso.rotation.x, 0, 0);
    // 锁定：红色瞄准激光从筒口射向目标，逐渐变粗、最后 20% 闪烁
    if (A.lockT >= 0) {
      A.lockT += dt;
      if (A.see && A.tgt) A.lockPt.lerp(A.tgt.aim, 1 - Math.exp(-5 * dt)); else A.lockLost += dt;
      const mz = podPoint(e, MUZ, _mz);
      _d.copy(A.lockPt).sub(mz); const L = Math.max(_d.length(), 0.01); _d.divideScalar(L);
      const len = Math.min(rayWorld(mz, _d, L + 25).t, L + 25);
      const camD = mz.distanceTo(camera.position);
      const w = Math.max(0.01 + k * 0.025 + (k > 0.8 ? 0.02 * Math.sin(A.lockT * 70) : 0), camD * 0.0016);
      laser.visible = true; laser.position.copy(mz); laser.lookAt(_v2.copy(mz).add(_d)); laser.scale.set(w, w, len);
      (laser.material as THREE.MeshBasicMaterial).opacity = 0.3 + k * 0.6;
      if (rand() < dt * 25) emit(mz, _v.set((rand() - .5) * .3, 0.5, (rand() - .5) * .3), 0.25, 0.1, 0, [5, 1.2, 0.4]);
      if (A.lockLost > 0.4) { A.lockT = -1; A.fireCd = 1.4; laser.visible = false; }
      else if (A.lockT >= ROCKET_LOCK) { launch(e, mz, dist); A.lockT = -1; A.fireCd = 3.8 + rand() * 1.6; laser.visible = false; }
    } else laser.visible = false;
    e.mats.visor.emissiveIntensity = A.lockT >= 0 ? 6 + k * 12 : (A.state === 'patrol' ? 3 : 5);
    e.mats.glow.emissiveIntensity = 3 + k * 6 + e.flash * 6;
    e.mats.core.emissiveIntensity = 3.5 + Math.sin(e.bob * 2) * 1 + e.flash * 4;
  },
  onHit(e) { if (e.ai.state === 'patrol') { e.ai.state = 'attack'; e.ai.lastKnown.copy(nearestHumanPos(e.pos)); e.ai.react = 0.3; } },
  onKill(e) { ((e as any).laser as THREE.Mesh).visible = false; e.ai.lockT = -1; },
};

function launch(e: Enemy, from: Vec3, dist: number) {
  const A = e.ai, t = A.tgt;
  _aim.copy(A.lockPt);
  const atPlayer = !!(t && t.kind === 'player');
  // 预判：只对玩家，按飞行时间的 35% 提前量（追踪会补一点，横移仍然有效）
  if (A.see && atPlayer && t!.actor) { const T = dist / SPEED; _aim.x += t!.actor.vel.x * T * 0.35; _aim.z += t!.actor.vel.z * T * 0.35; }
  fireRocket(from, _aim, SPEED, DMG, RADIUS, atPlayer ? HOMING : 0);
  A.podKick = 0.35; e.springs.flX.v -= 4;
  // 筒口火焰 + 尾部后焰
  const rear = podPoint(e, REAR, _rr);
  _d.copy(from).sub(rear).normalize();
  for (let k = 0; k < 10; k++) emit(from, _v.copy(_d).multiplyScalar(2 + rand() * 3).add(_v2.set(rand() - .5, rand() - .5, rand() - .5)), 0.2, 0.3, 0.05, [7, 2.6, 0.7], 0, 3);
  for (let k = 0; k < 14; k++) emit(rear, _v.copy(_d).multiplyScalar(-(2 + rand() * 4)).add(_v2.set(rand() - .5, rand() * 0.6, rand() - .5)), 0.9, 0.35, 0.9, [0.6, 0.56, 0.52], -0.4, 1.6);
  Sfx.play('rocket', panOf(e.pos), volOf(e.pos));
  if (t?.actor === (player as any)) hooks.callout('rocket');
}
