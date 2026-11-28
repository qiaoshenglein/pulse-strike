// 哨戒塔:固定岗位的静止炮塔(不移动),发现目标后转向锁定、持续点射;生命值高、命中面大,逼玩家找掩体而不是正面莽
// 复用现有的 turret 模型(与玩家终极技能轨道炮台同一份几何),作为敌对版本接入 Enemy 系统
import { V3, clamp, damp, rand, wrapAngle, type Vec3 } from '../core/util';
import { Sfx } from '../core/audio';
import { panOf, volOf } from '../game/player';
import { pickTarget, fireOrb } from './common';
import type { Enemy, EnemyType } from './enemy';

const _eye = new V3(), _mz = new V3();
const REST_Y = 0.6;   // 模型自身原点在底座中部,贴地需要往上抬这么多(与 ultimate/turret.ts 落地后的停驻高度一致)

export const SENTRY: EnemyType = {
  id: 'sentry', name: '哨戒塔', model: 'turret', hp: 480, aimY: 1.5, cullR: 1.2, moveR: 0.9,
  colors: { paint: 0xcfd3d8, accent: 0x8a93a0, dark: 0x2a2e35, metal: 0x9aa3ad }, glow: 0xff5a2a, visor: 0xff4a2a, outline: 0xc4161c,
  hierarchy: { body: '', ring: 'body', head: 'body' },
  hits: [
    { g: 'head', c: [0, 0.3, 0.2], r: 0.3, head: true },
    { g: 'body', c: [0, 0, 0], r: 0.45 },
    { g: 'body', c: [0, -0.3, 0], r: 0.3 },
  ],
  spawn(e) {
    Object.assign(e.ai, { state: 'idle', tgt: null, think: rand() * 0.2, fireCd: 0.6 + rand(), burst: 0, burstT: 0, tele: 0 });
    e.yaw = rand() * 6.28;
  },
  update(e, dt) {
    const A = e.ai;
    A.think -= dt;
    if (A.think <= 0) {
      A.think = 0.15;
      _eye.set(e.pos.x, e.pos.y + REST_Y + 0.3, e.pos.z);
      const t = pickTarget(e, _eye, 30, A.state === 'idle' ? 0.2 : -1);
      if (t) { if (A.state === 'idle') Sfx.play('alert', panOf(e.pos), volOf(e.pos)); A.state = 'active'; A.tgt = t; A.lastSeen = performance.now(); }
      else { A.state = 'idle'; A.tgt = null; }
    }
    const faceYaw = A.tgt ? Math.atan2(A.tgt.aim.x - e.pos.x, A.tgt.aim.z - e.pos.z) : e.yaw + dt * 0.3;
    e.yaw += clamp(wrapAngle(faceYaw - e.yaw), -2.2 * dt, 2.2 * dt);
    if (A.tgt) {
      if (A.burst > 0) { A.burstT -= dt; if (A.burstT <= 0) { shoot(e); A.burst--; A.burstT = 0.16; } }
      else if (A.tele > 0) { A.tele -= dt; if (A.tele <= 0) { A.burst = 4; A.burstT = 0; } }
      else { A.fireCd -= dt; if (A.fireCd <= 0) { A.tele = 0.5; A.fireCd = (1.8 + rand() * 0.8) * (e.type.fireMul ?? 1); Sfx.play('charge', panOf(e.pos), volOf(e.pos) * 0.7); } }
    }
    e.g.position.set(e.pos.x, e.pos.y + REST_Y, e.pos.z);
    e.g.rotation.set(0, e.yaw, 0);
    e.parts.ring.rotation.y += dt * (A.tgt ? 2.4 : 0.6);
    const telegraphing = A.tele > 0 || A.burst > 0;
    e.mats.visor.emissiveIntensity = telegraphing ? 14 : (A.state === 'idle' ? 3 : 5);
    e.mats.glow.emissiveIntensity = 3 + e.flash * 6;
  },
  onHit(e) { if (e.ai.state === 'idle') { e.ai.state = 'active'; e.ai.lastSeen = performance.now(); } },
};

function shoot(e: Enemy) {
  const t = e.ai.tgt; if (!t) return;
  e.g.updateMatrixWorld(true);
  const mz = e.parts.head.localToWorld(_mz.set(0.19, 0.28, 0.61).sub(e.pivots.head));
  fireOrb(mz, t.aim, 28, 11 * (e.type.dmgMul ?? 1), 0.35);
  Sfx.play('eshot', panOf(e.pos), volOf(e.pos));
}
