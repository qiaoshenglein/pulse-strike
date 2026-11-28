// 相位刺客：隐身绕到玩家身后，显形（0.55 秒，有尖啸声和红光）后冲刺斩击，打完后显形 2.5 秒撤退，再次隐身
// 应对：留意空气中的扭曲闪光和脚步声；显形瞬间转身开火；被击中会被迫显形 1.8 秒
// 隐身期间队友和炮台不会瞄准它（渡鸦的标记例外：被标记后隐身也能看到）
import { V3, rand, smooth, type Vec3 } from '../core/util';
import { Sfx } from '../core/audio';
import { findPath, lineFree } from '../world/nav';
import { player, allyList, hooks } from '../game/state';
import { panOf, volOf, hurtPlayer, knockback } from '../game/player';
import { emit } from '../fx/effects';
import { groundMove, turnToward } from './common';
import { enemies } from './registry';
import { animateHumanoid } from './guard';
import type { Enemy, EnemyType } from './enemy';

const REVEAL = 0.55, LUNGE = 0.55, RECOVER = 2.5, FADE = 0.6;
const _v = new V3(), _goal = new V3(), _c = new V3();

function setAlpha(e: Enemy, a: number) {
  const solid = a >= 0.999;
  for (const k in e.mats) { const m = e.mats[k]; if (!m || !('opacity' in m)) continue; m.opacity = k === 'glow' || k === 'visor' ? Math.max(a, 0.18) : a; m.depthWrite = solid || a > 0.5; }
  for (const h of e.hulls) h.visible = a > 0.6;
  if ((e.ai.shadow ?? true) !== solid) { e.ai.shadow = solid; e.g.traverse((o: any) => { if (o.isMesh && o.material !== e.outline && o.material !== e.mats.glow && o.material !== e.mats.visor) o.castShadow = solid; }); }
  e.hidden = a < 0.35;
}
function prey(): { pos: Vec3; yaw: number; isPlayer: boolean } {
  if (!player.downed && player.hp > 0) return { pos: player.pos, yaw: player.yaw, isPlayer: true };
  const a = allyList().find(x => x.kind === 'ally');
  return a ? { pos: a.ground || a.pos, yaw: 0, isPlayer: false } : { pos: player.pos, yaw: player.yaw, isPlayer: true };
}

export const PHANTOM: EnemyType = {
  id: 'phantom', name: '相位刺客', model: 'phantom', hp: 150,
  colors: { paint: 0x3a3e48, accent: 0xc21d4e, dark: 0x17191e, metal: 0x8a909a }, glow: 0xff2a6a, visor: 0xff2a6a, outline: 0xc4161c,
  hierarchy: { base: '', torso: '', head: 'torso', armL: 'torso', armR: 'torso' },
  hits: [
    { g: 'head', c: [0, 1.8, 0.01], r: 0.25, head: true },
    { g: 'torso', c: [0, 1.30, -0.03], r: 0.42 }, { g: 'base', c: [0, 0.66, 0], r: 0.30 },
    { g: 'torso', c: [0.5, 1.5, 0], r: 0.19 }, { g: 'torso', c: [-0.5, 1.5, 0], r: 0.19 },
    { g: 'armR', c: [0.61, 1.04, 0.22], r: 0.15 }, { g: 'armL', c: [-0.6, 1.04, 0.16], r: 0.15 },
  ],
  build(e) {
    for (const k in e.mats) { const m = e.mats[k]; if (m && 'transparent' in m) { m.transparent = true; m.needsUpdate = true; } }
  },
  spawn(e) {
    Object.assign(e.ai, { state: 'stalk', t: 0, path: [], repath: 0, alpha: 0, exposeT: 0, hit: false, stalkT: 2.5, stepT: 0, shadow: true, dir: new V3(), called: false });
    e.yaw = rand() * 6.28; setAlpha(e, 0.06);
  },
  update(e, dt) {
    const A = e.ai, now = performance.now();
    A.t += dt; A.lastSeen = now;
    const pr = prey(), dx = pr.pos.x - e.pos.x, dz = pr.pos.z - e.pos.z, dist = Math.hypot(dx, dz);
    const desired = _v.set(0, 0, 0); let speed = 0, face = Math.atan2(dx, dz), tgtAim: Vec3 | null = null;
    A.exposeT = Math.max(0, A.exposeT - dt);
    switch (A.state) {
      case 'stalk': case 'fade': {
        if (A.state === 'fade' && A.t > FADE) { A.state = 'stalk'; A.t = 0; }
        A.stalkT += dt;
        // 绕到身后：目标身后 3.5m
        const fx = -Math.sin(pr.yaw), fz = -Math.cos(pr.yaw);
        if (pr.isPlayer && dist > 6) _goal.set(pr.pos.x - fx * 3.5, 0, pr.pos.z - fz * 3.5); else _goal.set(pr.pos.x, 0, pr.pos.z);
        if (lineFree(e.pos.x, e.pos.z, _goal.x, _goal.z)) { desired.set(_goal.x - e.pos.x, 0, _goal.z - e.pos.z); A.path = []; }
        else {
          A.repath -= dt; if (A.repath <= 0 || !A.path.length) { A.repath = 0.7; A.path = findPath(e.pos, _goal); }
          while (A.path.length && Math.hypot(A.path[0].x - e.pos.x, A.path[0].z - e.pos.z) < 0.7) A.path.shift();
          if (A.path.length) desired.set(A.path[0].x - e.pos.x, 0, A.path[0].z - e.pos.z);
        }
        speed = 6; face = Math.atan2(desired.x, desired.z);
        // 被玩家正面盯住（6m 内）也会提前显形
        let spotted = false;
        if (pr.isPlayer && dist < 6) { const d = (fx * -dx + fz * -dz) / Math.max(dist, 0.01); spotted = d > 0.93; }
        const behind = pr.isPlayer ? (fx * -dx + fz * -dz) / Math.max(dist, 0.01) < 0.2 : true;
        // 重新隐身后至少潜行 4 秒才会再次出手
        if (A.state === 'stalk' && A.stalkT > 4 && dist < 5 && Math.abs(pr.pos.y - e.pos.y) < 1.5 && (behind || spotted || A.stalkT > 22)) {
          A.state = 'reveal'; A.t = 0; Sfx.play('slamCharge', panOf(e.pos), Math.min(1, volOf(e.pos) * 1.4)); hooks.callout('phantom');
        }
        // 隐身中的「破绽」：空气扭曲微光与轻微脚步声
        if (rand() < dt * 6) emit(_c.set(e.pos.x + (rand() - .5) * 0.6, e.pos.y + 0.6 + rand() * 1.3, e.pos.z + (rand() - .5) * 0.6), _goal.set(0, 0.3, 0), 0.35, 0.05, 0, [1.4, 0.4, 0.9], 0, 1);
        A.stepT -= dt; if (A.stepT <= 0 && dist < 14) { A.stepT = 0.42; Sfx.play('step', panOf(e.pos), volOf(e.pos) * 0.45); }
        break;
      }
      case 'reveal': {
        face = Math.atan2(dx, dz); tgtAim = _c.set(pr.pos.x, pr.pos.y + 1.2, pr.pos.z);
        if (rand() < dt * 40) emit(_goal.set(e.pos.x + (rand() - .5), e.pos.y + rand() * 2, e.pos.z + (rand() - .5)), _c.set(0, 0.5, 0), 0.4, 0.1, 0, [5, 0.6, 2], 0, 1);
        if (A.t >= REVEAL) { A.state = 'lunge'; A.t = 0; A.hit = false; A.dir.set(dx, 0, dz).normalize(); }
        break;
      }
      case 'lunge': {
        tgtAim = _c.set(pr.pos.x, pr.pos.y + 1.2, pr.pos.z);
        A.dir.lerp(_goal.set(dx, 0, dz).normalize(), Math.min(1, dt * 4)).normalize();
        desired.copy(A.dir); speed = 13; face = Math.atan2(A.dir.x, A.dir.z);
        if (!A.hit && dist < 1.9) {
          A.hit = true;
          if (pr.isPlayer) { hurtPlayer(32, e.pos); knockback(_goal.set(dx, 0, dz).normalize(), 6, 3); }
          else for (const a of allyList()) if (a.kind === 'ally' && (a.ground || a.pos).distanceTo(e.pos) < 2.4) a.hurt(32, e.pos);
          Sfx.play('slam', panOf(e.pos), volOf(e.pos) * 0.8);
        }
        if (A.t >= LUNGE || A.hit && A.t > 0.25) { A.state = 'recover'; A.t = 0; }
        break;
      }
      case 'recover': {
        tgtAim = _c.set(pr.pos.x, pr.pos.y + 1.2, pr.pos.z);
        desired.set(-dx, 0, -dz).normalize(); desired.x += -desired.z * 0.6; desired.z += desired.x * 0.6; speed = 4.2;
        if (A.t >= RECOVER && A.exposeT <= 0) { A.state = 'fade'; A.t = 0; A.stalkT = 0; Sfx.play('charge', panOf(e.pos), volOf(e.pos) * 0.5); }
        break;
      }
    }
    // 被击中而显形：撤退
    if (A.exposeT > 0 && (A.state === 'stalk' || A.state === 'fade')) { A.state = 'recover'; A.t = Math.max(0, RECOVER - 1.8); }
    groundMove(e, desired, speed, enemies, dt);
    turnToward(e, face, 10, dt);
    // 透明度：隐身 0.06，显形 1
    let target = 0.06;
    if (A.state === 'reveal') target = smooth(A.t / REVEAL);
    else if (A.state === 'lunge' || A.state === 'recover') target = 1;
    else if (A.state === 'fade') target = 1 - smooth(A.t / FADE) * 0.94;
    if (A.exposeT > 0) target = 1;
    A.alpha += (target - A.alpha) * Math.min(1, dt * 14);
    setAlpha(e, A.alpha);
    animateHumanoid(e, dt, tgtAim, A.state === 'reveal' ? A.t / REVEAL : 0);
    // 斩击动作：显形时举刃，冲刺时挥下
    const P = e.parts;
    if (A.state === 'reveal') { const k = smooth(A.t / REVEAL); P.armR.rotation.x = -1.5 * k; P.armL.rotation.x = -0.8 * k; P.torso.rotation.y -= 0.4 * k; }
    else if (A.state === 'lunge') { const k = smooth(Math.min(1, A.t / 0.25)); P.armR.rotation.x = -1.5 + 2.2 * k; P.armL.rotation.x = -0.8 + 1.2 * k; P.torso.rotation.y += -0.4 + 0.9 * k; e.g.rotation.x = 0.25; }
    const hot = A.state === 'reveal' || A.state === 'lunge';
    e.mats.visor.emissiveIntensity = hot ? 14 : 5;
    e.mats.glow.emissiveIntensity = (hot ? 9 : 3.5) + e.flash * 6;
  },
  onHit(e) { e.ai.exposeT = 1.8; },
  onKill(e) { setAlpha(e, 1); },
};
