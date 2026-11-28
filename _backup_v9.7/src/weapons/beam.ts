// 纽带（白鹭）光束：按住开火时每步调用
//   1. 锁定：准星附近（锥角 cone）、lock 米内、视线内的队友（AI 队友和远端角色都算；倒地的也能连）
//   2. 保持：已连着的人只要还在视线内、keep 米内就一直连着（不用一直对准）
//   3. 治疗：每秒 heal，治疗量 1:1 给终极充能；连着倒地的人：passive.time 秒扶起（mates.ts / campaign/runner.ts 读 beamLink）
//   4. 没有队友可连、准星对着敌人：伤害光束，每秒 dmg（按 0.1 秒一跳结算）
import * as THREE from 'three';
import { V3, clamp, rand, type Vec3 } from '../core/util';
import { camera, scene } from '../core/render';
import { Sfx } from '../core/audio';
import { player, game, hooks, addUlt } from '../game/state';
import { actors, beamLink, chestOf, type Actor } from '../game/actors';
import { rayWorld } from '../world/physics';
import { canSee } from '../enemies/common';
import { raycastEnemies, damageEnemy, type RayHit } from '../enemies/manager';
import { emit } from '../fx/effects';
import type { WeaponDef } from './defs';

const _o = new V3(), _d = new V3(), _to = new V3(), _c = new V3(), _p = new V3();
const hits: RayHit[] = [];

// ---------- 外观：两层（内芯 + 外晕）的圆柱，绿 = 治疗，淡金 = 伤害（友方不用红色）----------
const HEAL_CORE = new THREE.Color(1.2, 5, 2.6), HEAL_GLOW = new THREE.Color(0.4, 2.2, 1.1);
const DMG_CORE = new THREE.Color(4.5, 4, 1.4), DMG_GLOW = new THREE.Color(1.8, 1.5, 0.4);
const geo = new THREE.CylinderGeometry(1, 1, 1, 10, 1, true); geo.translate(0, 0.5, 0); geo.rotateX(Math.PI / 2);   // 沿 +Z，长度 1
const mk = (c: THREE.Color, o: number) => new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: c.clone(), transparent: true, opacity: o, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
const core = mk(HEAL_CORE, 0.9), glow = mk(HEAL_GLOW, 0.35);
core.visible = glow.visible = false; core.renderOrder = glow.renderOrder = 5; core.frustumCulled = glow.frustumCulled = false;
scene.add(core, glow);
function drawBeam(from: Vec3, to: Vec3, heal: boolean, t: number) {
  _d.copy(to).sub(from); const L = _d.length(); if (L < 0.05) { core.visible = glow.visible = false; return; }
  for (const m of [core, glow]) { m.position.copy(from); m.lookAt(to); m.visible = true; }
  const wob = 1 + Math.sin(t * 40) * 0.15;
  core.scale.set(0.012 * wob, 0.012 * wob, L); glow.scale.set(0.045 * wob, 0.045 * wob, L);
  (core.material as THREE.MeshBasicMaterial).color.copy(heal ? HEAL_CORE : DMG_CORE);
  (glow.material as THREE.MeshBasicMaterial).color.copy(heal ? HEAL_GLOW : DMG_GLOW);
  if (rand() < 0.7) { _p.copy(from).lerp(to, rand()); emit(_p, _c.set((rand() - .5) * 0.4, 0.3 + rand() * 0.4, (rand() - .5) * 0.4), 0.35, 0.05, 0, heal ? [1, 4, 2] : [4, 3.4, 1], 0, 1); }
}

export const beam = { target: null as Actor | null, enemy: false, enemyRef: null as import('../enemies/enemy').Enemy | null, tick: 0, sfx: 0, t: 0, drain: 0, healed: 0 };
/** HUD 用：现在连着谁 / 在干什么 */
export const beamInfo = () => beam.target ? { name: beam.target.name, heal: true, down: beam.target.downed } : beam.enemy ? { name: '', heal: false, down: false } : null;

const canLink = (a: Actor) => a !== (player as unknown as Actor) && a.active && !a.spectating && (a.downed || a.hp > 0);
/** 找准星附近的队友：锥角内、lock 米内、视线内，取偏离角最小的那个 */
function acquire(def: WeaponDef, eye: Vec3, dir: Vec3) {
  const B = def.beam!; let best: Actor | null = null, bs = B.cone;
  for (const a of actors) {
    if (!canLink(a)) continue;
    chestOf(a, _to); if (a.downed) _to.y -= 0.6;
    _c.copy(_to).sub(eye); const dist = _c.length(); if (dist > B.lock || dist < 0.3) continue;
    const ang = Math.acos(clamp(_c.dot(dir) / dist, -1, 1)) - 0.5 / dist;   // 近处的人身体占的角度大：放宽一点
    if (ang < bs && canSee(eye, _to)) { bs = ang; best = a; }
  }
  return best;
}
/** 每步：active = 按着开火且能用（没在换弹 / 切枪 / 举盾）；from = 枪口世界坐标；返回这一步光束是否在工作（用来消耗凝胶） */
export function updateBeam(dt: number, active: boolean, def: WeaponDef, from: Vec3) {
  beam.t += dt;
  if (!active || !def.beam || game.mode !== 'play' || player.downed || player.spectating) { stopBeam(); return false; }
  const B = def.beam;
  _o.copy(camera.position); camera.getWorldDirection(_d);
  // 保持已连着的人；断开条件：离开视线、超出 keep 米、站起来又满血不算断（继续连着）
  let t = beam.target;
  if (t) {
    chestOf(t, _to); if (t.downed) _to.y -= 0.6;
    if (!canLink(t) || _to.distanceTo(_o) > B.keep || !canSee(_o, _to)) t = null;
  }
  if (!t) t = acquire(def, _o, _d);
  beam.target = t; beamLink.target = t; beamLink.heal = !!t;
  if (t) {
    beam.enemy = false; beam.enemyRef = null;
    chestOf(t, _to); if (t.downed) _to.y -= 0.6;
    drawBeam(from, _to, true, beam.t);
    if (!t.downed && t.hp < t.maxHp) {
      const amt = Math.min(B.heal * dt, t.maxHp - t.hp);
      t.hp += amt; addUlt(amt); beam.healed += amt;
    }
    beam.sfx -= dt; if (beam.sfx <= 0) { beam.sfx = 0.12; Sfx.play('beam', 0, 0.8); }
    return true;
  }
  // 伤害光束：准星方向 lock 米内的第一个敌人（墙后的打不到）
  const wr = rayWorld(_o, _d, B.lock);
  raycastEnemies(_o, _d, wr.t, hits);
  const h = hits[0];
  if (!h) { stopBeam(); return false; }
  beam.enemy = true; beam.enemyRef = h.e;
  _to.copy(_o).addScaledVector(_d, h.t);
  drawBeam(from, _to, false, beam.t);
  beam.tick -= dt;
  if (beam.tick <= 0) {
    beam.tick = 0.1; const dmg = B.dmg * 0.1;
    if (h.shield) h.e.type.damageShield!(h.e, dmg, _to);
    else { const crit = h.head || h.mul > 1; const kill = damageEnemy(h.e, dmg * (h.head ? def.headMul : h.mul), crit, _to, _d, 'player'); if (kill) hooks.hitMarker(crit, true); }
  }
  beam.sfx -= dt; if (beam.sfx <= 0) { beam.sfx = 0.12; Sfx.play('beamDmg', 0, 0.8); }
  return true;
}
export function stopBeam() { beam.target = null; beam.enemy = false; beam.enemyRef = null; beamLink.target = null; beamLink.heal = false; core.visible = glow.visible = false; }
/** 联网客户端：别人（远端白鹭）的光束 —— 只画出来；from = 他的枪口，to = 目标（null 收起） */
export function beamPuppet(from: Vec3 | null, to?: Vec3, heal = true) {
  if (!from || !to) { core.visible = glow.visible = false; return; }
  drawBeam(from, to, heal, performance.now() / 1000);
}
