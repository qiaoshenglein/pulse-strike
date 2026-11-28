// 爆破蛛：成群出现的小型自爆机。始终知道目标在哪里，以 7m/s 冲过来；进入 2.4m 后停下「嘀嘀嘀」0.7 秒再引爆
// 被击毁时也会爆炸：会波及附近的其他敌人（连锁），但离你太近时打爆它你也会被炸到
import { V3, clamp, rand, damp, wrapAngle, type Vec3 } from '../core/util';
import { Sfx } from '../core/audio';
import { findPath, lineFree } from '../world/nav';
import { player, camFx, allyList, game } from '../game/state';
import { panOf, volOf } from '../game/player';
import { liveActors, chestOf, isHuman } from '../game/actors';
import { explosion, emit } from '../fx/effects';
import { groundMove, canSee } from './common';
import { enemies, mgrRef } from './registry';
import type { Enemy, EnemyType } from './enemy';

const ARM_T = 0.7, BLAST_R = 3.6;
const _v = new V3(), _c = new V3(), _p = new V3(), _goal = new V3();
const LEGS = ['legFL', 'legFR', 'legBL', 'legBR'];

function target(e: Enemy): Vec3 {
  // 最近的角色（真人优先：AI 队友的距离按 ×1.35 算）；都打不了时冲向本机玩家原地
  let best: Vec3 = player.pos, bd = 1e9;
  for (const a of liveActors()) { const d = a.pos.distanceTo(e.pos) * (isHuman(a) ? 1 : 1.35); if (d < bd) { bd = d; best = a.pos; } }
  if (bd === 1e9) for (const a of allyList()) { const g = a.ground || a.pos, d = g.distanceTo(e.pos); if (d < bd) { bd = d; best = g; } }   // 没人可打：去炸炮台
  return best;
}
/** 爆炸：伤害玩家与队友（被掩体挡住则无效）；chain=true 时也伤害其他敌人 */
function blast(e: Enemy, chain: boolean) {
  _p.set(e.pos.x, e.pos.y + 0.5, e.pos.z);
  explosion(_p); Sfx.play('boom', panOf(e.pos), volOf(e.pos));
  const pd = Math.hypot(player.pos.x - e.pos.x, player.pos.z - e.pos.z);
  camFx.shake = Math.max(camFx.shake, clamp(0.6 - pd * 0.04, 0, 0.6));
  const dmg = chain ? 24 : 34;   // 被打爆时威力较小
  const dmgMul = e.type.dmgMul ?? 1;
  if (game.mode === 'play') for (const a of liveActors()) {
    const d = Math.hypot(a.pos.x - e.pos.x, a.pos.z - e.pos.z);
    if (d < BLAST_R && canSee(_p, chestOf(a, _c))) a.hurt(dmg * dmgMul * (1 - 0.55 * d / BLAST_R), e.pos);
  }
  for (const a of allyList()) { const g = a.ground || a.pos, d = Math.hypot(g.x - e.pos.x, g.z - e.pos.z); if (d < BLAST_R) a.hurt(dmg * dmgMul * (1 - 0.55 * d / BLAST_R), e.pos); }
  if (chain) mgrRef.radial?.(_p, BLAST_R, 70 * dmgMul, 'player');
}

export const CRAWLER: EnemyType = {
  id: 'crawler', name: '爆破蛛', model: 'crawler', hp: 50, aimY: 0.45, cullR: 1.6,
  colors: { paint: 0xe8e2d4, accent: 0xd8382f, dark: 0x262a31, metal: 0xa0a8b2 }, glow: 0xff5a2a, visor: 0xff3020, outline: 0xc4161c,
  hierarchy: { body: '', legFL: 'body', legFR: 'body', legBL: 'body', legBR: 'body' },
  hits: [{ g: 'body', c: [0, 0.44, 0.02], r: 0.42 }, { g: 'body', c: [0, 0.62, -0.06], r: 0.21, head: true }],
  build(e) {
    // 核心使用红色（覆盖默认的橙色）
    e.mats.core.emissive.setHex(0xff3a1a);
  },
  spawn(e) {
    Object.assign(e.ai, { path: [], repath: rand() * 0.5, armT: -1, phase: rand() * 6, beepT: 0, selfDet: false, strafe: rand() < 0.5 ? 1 : -1 });
    e.yaw = rand() * 6.28;
  },
  update(e, dt) {
    const A = e.ai, now = performance.now();
    const tp = target(e), dx = tp.x - e.pos.x, dz = tp.z - e.pos.z, dist = Math.hypot(dx, dz);
    const desired = _v.set(0, 0, 0); let speed = 0;
    if (dist < 40) A.lastSeen = now;
    if (A.armT < 0) {
      if (lineFree(e.pos.x, e.pos.z, tp.x, tp.z)) { desired.set(dx, 0, dz); A.path = []; }
      else {
        A.repath -= dt;
        if (A.repath <= 0 || !A.path.length) { A.repath = 0.6; A.path = findPath(e.pos, _goal.copy(tp)); }
        while (A.path.length && Math.hypot(A.path[0].x - e.pos.x, A.path[0].z - e.pos.z) < 0.7) A.path.shift();
        if (A.path.length) desired.set(A.path[0].x - e.pos.x, 0, A.path[0].z - e.pos.z);
      }
      // 远处时左右蛇行，更难瞄准
      if (dist > 6 && desired.lengthSq() > 1e-4) { desired.normalize(); const w = Math.sin(now * 0.004 + A.phase) * 0.45 * A.strafe; desired.x += -desired.z * w; desired.z += desired.x * w; }
      speed = 6.3 * (e.type.speedMul ?? 1);
      if (dist < 2.4 && Math.abs(tp.y - e.pos.y) < 2) { A.armT = 0; Sfx.play('lock', panOf(e.pos), volOf(e.pos)); }
    } else {
      A.armT += dt;
      if (A.armT >= ARM_T) { A.selfDet = true; mgrRef.damage?.(e, 9999, false, e.pos, _c.set(0, 1, 0), 'self'); return; }
    }
    groundMove(e, desired, speed, enemies, dt);
    const fy = Math.atan2(e.vel.x, e.vel.z);
    if (Math.hypot(e.vel.x, e.vel.z) > 0.5) e.yaw += wrapAngle(fy - e.yaw) * Math.min(1, dt * 10);
    // 嘀嘀声：越近越快
    A.beepT -= dt;
    const beepGap = A.armT >= 0 ? 0.12 : clamp(dist / 18, 0.25, 1.2);
    if (A.beepT <= 0 && dist < 22) { A.beepT = beepGap; Sfx.play('hit', panOf(e.pos), volOf(e.pos) * 0.35); }
    // ---- 动画 ----
    const v = Math.hypot(e.vel.x, e.vel.z);
    A.phase += dt * (4 + v * 2.2);
    const arming = A.armT >= 0 ? A.armT / ARM_T : 0;
    LEGS.forEach((k, i) => {
      const P = e.parts[k], ph = A.phase + (i === 0 || i === 3 ? 0 : Math.PI);
      const side = i % 2 ? 1 : -1;
      P.rotation.set(Math.sin(ph) * 0.45 * Math.min(1, v / 3), 0, side * (Math.max(0, Math.cos(ph)) * 0.25 * Math.min(1, v / 3) + arming * 0.35));
    });
    const body = e.parts.body;
    body.position.y = body.userData.home.y + Math.abs(Math.sin(A.phase * 2)) * 0.04 - arming * 0.12 + (arming > 0 ? Math.sin(now * 0.08) * 0.02 : 0);
    e.g.position.set(e.pos.x, e.pos.y, e.pos.z);
    e.g.rotation.set(damp(e.g.rotation.x, clamp(v * 0.03, 0, 0.2), 8, dt), e.yaw, 0);
    const flash = arming > 0 ? (Math.sin(now * 0.06) > 0 ? 14 : 2) : 3 + (Math.sin(now * 0.001 * (30 / Math.max(3, dist))) > 0 ? 4 : 0);
    e.mats.core.emissiveIntensity = flash + e.flash * 6;
    e.mats.visor.emissiveIntensity = arming > 0 ? 10 : 4;
    if (v > 3 && rand() < dt * 10) emit(_p.set(e.pos.x, e.pos.y + 0.05, e.pos.z), _c.set((rand() - .5), 0.6, (rand() - .5)), 0.4, 0.2, 0.6, [0.6, 0.55, 0.5], 0, 1);
  },
  onKill(e) {
    if (!e.dying) return;   // 重置关卡时也会调用 onKill：此时不爆炸
    blast(e, !e.ai.selfDet);
  },
};
