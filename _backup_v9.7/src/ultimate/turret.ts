// 终极技能：轨道炮台
// 充能满后按 Q（触屏：终极按钮）→ 轨道光束定位 → 炮台从天而降（落地冲击 60 伤害）→ 浮空 12 秒自动索敌
// 双联速射炮每秒 9 发（每发 8）+ 每 2.5 秒一发重型脉冲（40 + 范围 22）；炮台有 450 生命，敌人会优先攻击离它们更近的炮台
import * as THREE from 'three';
import { V3, damp, rand, clamp, smooth, type Vec3 } from '../core/util';
import { scene, camera } from '../core/render';
import { Sfx } from '../core/audio';
import { rayWorld, floorAt } from '../world/physics';
import { player, game, ult, allies, camFx, hooks } from '../game/state';
import { panOf, volOf } from '../game/player';
import { buildRigGeos, model, makeVmMat, outlineMat } from '../models/parts';
import { flashTex } from '../world/textures';
import { emit, burst, explosion, tracer, sparks } from '../fx/effects';
import { enemies, raycastEnemies, damageEnemy, radialDamage, type RayHit, type Enemy } from '../enemies/manager';
import { ultBoost } from '../game/state';
import { canSee } from '../enemies/common';
import { net } from '../net/state';

const DUR = 12, MAX_HP = 450, HOVER = 2.2, RANGE = 34;
export const turret = {
  state: 'idle' as 'idle' | 'drop' | 'active' | 'expire', t: 0, hp: MAX_HP, maxHp: MAX_HP, dur: DUR,
  pos: new V3(), ground: new V3(), yaw: 0, pitch: 0, fireCd: 0, pulseCd: 1.2, barrel: 0, think: 0, flash: 0,
  target: null as Enemy | null, recoil: 0, flashT: 0, ringT: 0,
};
const TURRET_COLORS: Record<string, string> = { paint: '#eef1f4', accent: '#ff7a1a', dark: '#2a3039', metal: '#a2abb6' };

// ---------- 模型 ----------
const rig = buildRigGeos(model('turret'), 0);
const root = new THREE.Group(); root.visible = false; scene.add(root);
const parts: Record<string, THREE.Group> = {};
const mats: Record<string, any> = {
  paint: makeVmMat({ c: TURRET_COLORS.paint, m: 0.05, r: 0.35, cc: 0.4 }), accent: makeVmMat({ c: TURRET_COLORS.accent, m: 0.1, r: 0.4 }),
  dark: makeVmMat({ c: TURRET_COLORS.dark, m: 0.4, r: 0.45 }), metal: makeVmMat({ c: TURRET_COLORS.metal, m: 0.9, r: 0.28 }),
  glow: makeVmMat({ c: '#0a2a30', m: 0, r: 0.4, e: '#58f3ff', ei: 4 }),
};
const outline = outlineMat(0x3fd8ff);
for (const gk of ['body', 'ring', 'head']) {
  const g = new THREE.Group(); parts[gk] = g;
  for (const mk in rig.geos[gk]) { const m = new THREE.Mesh(rig.geos[gk][mk], mats[mk]); m.castShadow = mk !== 'glow'; g.add(m); }
  const hull = new THREE.Mesh(rig.hull[gk], outline); hull.renderOrder = -1; g.add(hull);
  root.add(g); g.position.copy(rig.pivots[gk]); g.rotation.order = 'YXZ';
}
const MUZ = model('turret').muzzle!;
const muzL = new V3(-MUZ[0], MUZ[1], MUZ[2]).sub(rig.pivots.head), muzR = new V3(MUZ[0], MUZ[1], MUZ[2]).sub(rig.pivots.head);
// 地面标记环 + 轨道光束
const marker = new THREE.Mesh(new THREE.RingGeometry(0.9, 1.15, 48), new THREE.MeshBasicMaterial({ color: new THREE.Color(0.4, 2.6, 3.2), transparent: true, opacity: 0.7, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
marker.rotation.x = -Math.PI / 2; marker.visible = false; scene.add(marker);
const beamMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.6, 60, 20, 1, true), new THREE.MeshBasicMaterial({ color: new THREE.Color(0.6, 3, 4), transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false }));
beamMesh.visible = false; scene.add(beamMesh);
// 炮口十字光（双管共用，开火时闪一下）
const mflash = new THREE.Sprite(new THREE.SpriteMaterial({ map: flashTex(), color: new THREE.Color(1.5, 4.5, 6), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
mflash.visible = false; scene.add(mflash);

// 友方目标接口：敌人的能量弹 / 激光 / 重锤会打到它
const ally = { pos: turret.pos, alive: false, radius: 0.55, kind: 'turret' as const, hurt(dmg: number) {
  if (turret.state !== 'active') return;
  if (net.role === 'client') { turret.flash = 1; return; }   // 联网客户端：炮台生命以服务器为准
  turret.hp -= dmg; turret.flash = 1;
  if (turret.hp <= 0) { turret.hp = 0; destroy(true); }
} };

export const ultReady = () => ult.charge >= ult.cost;
export function canUlt() { return game.mode === 'play' && ultReady() && turret.state === 'idle' && player.hp > 0; }

const _d = new V3(), _v = new V3(), _v2 = new V3(), _o = new V3();
/** 准星前方 2~7 米处找落点（避开墙体），找不到就落在身前；eye / dir = 瞄准起点和方向，body = 施放者脚下 */
export function findTurretSpot(out: Vec3, eye: Vec3, dir: Vec3, body: Vec3) {
  _d.copy(dir); _d.y = Math.min(_d.y, -0.15); _d.normalize();
  const r = rayWorld(eye, _d, 9);
  const dist = clamp(r.t - 1.2, 2, 7);
  out.copy(eye).addScaledVector(_d, dist); out.y = 0;
  const flat = _v.set(out.x - body.x, 0, out.z - body.z);
  const fr = rayWorld(_o.set(body.x, 1, body.z), flat.normalize(), dist + 0.8);
  if (fr.t < dist + 0.8) out.set(body.x, 0, body.z).addScaledVector(flat, Math.max(1.2, fr.t - 0.8));
  out.y = floorAt(out.x, out.z, 0.4);
  return out;
}
const _eyeT = new V3(), _dirT = new V3();
/** 本机玩家按 Q（旧接口，调试用）：检查充能，落点按相机找 */
export function activateUlt() {
  if (!canUlt()) return false;
  camera.getWorldDirection(_dirT); _eyeT.copy(camera.position);
  activateUltAt(findTurretSpot(new V3(), _eyeT, _dirT, player.pos), player.yaw + Math.PI);
  ult.charge = 0; game.ultsUsed++;
  return true;
}
/** 在 ground 处投放炮台（充能由调用方扣）；联网服务器收到火花的施放事件时也调用它 */
export function activateUltAt(ground: Vec3, yaw: number) {
  turret.ground.copy(ground);
  turret.pos.copy(turret.ground); turret.pos.y += 40;
  Object.assign(turret, { state: 'drop', t: 0, hp: MAX_HP, fireCd: 0.4, pulseCd: 1.2, target: null, yaw, pitch: 0, think: 0, flash: 0 });
  root.visible = true; root.scale.setScalar(1); marker.visible = true; beamMesh.visible = true;
  marker.position.set(turret.ground.x, turret.ground.y + 0.03, turret.ground.z);
  beamMesh.position.set(turret.ground.x, turret.ground.y + 30, turret.ground.z);
  Sfx.play('turretDrop');
  hooks.feed('<em style="color:#58f3ff">▲ 轨道炮台</em> 部署');
}
const STATE_CODE = { idle: 0, drop: 1, active: 2, expire: 3 } as const;
/** 联网服务器：炮台状态（快照用） */
export function turretWire() { return turret.state === 'idle' ? null : [STATE_CODE[turret.state], Math.round(turret.ground.x * 100) / 100, Math.round(turret.ground.y * 100) / 100, Math.round(turret.ground.z * 100) / 100, Math.round(turret.t * 100) / 100, Math.round(turret.yaw * 1000) / 1000, Math.round(turret.hp)]; }
/**
 * 联网客户端：按服务器的快照摆炮台。服务器投放了 → 本地也投放（之后本地自己索敌开火，只有画面，伤害以服务器为准）；
 * 服务器收起了 → 本地收起；生命以服务器为准
 */
export function turretPuppet(w: number[] | null | undefined) {
  if (!w) { if (turret.state === 'drop' || turret.state === 'active') destroy(false); return; }
  const [st, gx, gy, gz, t, yaw, hp] = w;
  if (turret.state === 'idle' && (st === 1 || st === 2)) {
    activateUltAt(_v2.set(gx, gy, gz), yaw);
    if (st === 2) { turret.t = 0.7; }   // 服务器已经落地：本地快进到落地那一刻（下一步进入 active）
    else turret.t = Math.min(0.69, t);
  }
  if (st === 3 && (turret.state === 'drop' || turret.state === 'active')) destroy(turret.hp <= 0);
  turret.hp = hp;
}
export function destroy(killed: boolean) {
  if (turret.state === 'idle') return;
  turret.state = 'expire'; turret.t = 0; ally.alive = false; allies.turret = null;
  if (killed) { explosion(turret.pos.clone()); Sfx.play('boom', panOf(turret.pos), volOf(turret.pos)); hooks.feed('轨道炮台 <em>已被摧毁</em>'); }
  else Sfx.play('turretEnd', panOf(turret.pos), volOf(turret.pos));
}
export function resetTurret() {
  turret.state = 'idle'; turret.ringT = 0; mflash.visible = false; marker.scale.setScalar(1); ally.alive = false; allies.turret = null; root.visible = false; marker.visible = false; beamMesh.visible = false;
}

const hits: RayHit[] = [];
function pickEnemy() {
  let best: Enemy | null = null, bd = RANGE;
  for (const e of enemies) {
    if (!e.alive || e.hidden) continue;
    e.aimPoint(_v); const d = _v.distanceTo(turret.pos);
    if (d < bd && canSee(turret.pos, _v)) { bd = d; best = e; }
  }
  return best;
}
function shoot(heavy: boolean) {
  const e = turret.target!; turret.barrel ^= 1;
  root.updateMatrixWorld(true);
  const mz = parts.head.localToWorld(_o.copy(turret.barrel ? muzR : muzL));
  e.aimPoint(_v); if (e.type.flying) _v.addScaledVector(e.vel, 0.08);
  _d.copy(_v).sub(mz).normalize();
  if (!heavy) { _d.x += (rand() - .5) * 0.02; _d.y += (rand() - .5) * 0.02; _d.z += (rand() - .5) * 0.02; _d.normalize(); }
  const wr = rayWorld(mz, _d, 60);
  raycastEnemies(mz, _d, wr.t, hits);
  let end = wr.t;
  const h = hits[0];
  if (h) {
    end = h.t; const p = _v2.copy(mz).addScaledVector(_d, h.t);
    if (h.shield) h.e.type.damageShield!(h.e, heavy ? 60 : 9, p);
    else damageEnemy(h.e, (heavy ? 40 : 8) * ultBoost.dmg * (h.head ? 1.5 : h.mul), h.mul > 1 || h.head, p, _d, 'turret');
  } else if (wr.n) sparks(_v2.copy(mz).addScaledVector(_d, wr.t), wr.n, [1, 4, 5], 5, 4);
  const endP = _v2.copy(mz).addScaledVector(_d, Math.min(end, 60)).clone();
  if (heavy) {
    tracer(mz, endP, [2, 6, 8], 0.09, 0.25); tracer(mz, endP, [0.6, 2, 2.6], 0.25, 0.15);
    radialDamage(endP, 2.6, 22 * ultBoost.dmg, 'turret'); burst(endP, 30, [1.5, 5, 6], 5, 0.25, 0.5);
    Sfx.play('turretPulse', panOf(turret.pos), volOf(turret.pos));
  } else {
    tracer(mz, endP, [1, 5, 6.5], 0.045, 0.06);
    Sfx.play('turretShot', panOf(turret.pos), volOf(turret.pos) * 0.7);
  }
  for (let k = 0; k < 3; k++) emit(mz, _v.copy(_d).multiplyScalar(2 + rand() * 2), 0.1, heavy ? 0.2 : 0.08, 0, [1, 4, 5]);
  // 后坐 + 炮口火光
  turret.recoil = heavy ? 0.07 : 0.035; turret.flashT = heavy ? 0.08 : 0.05;
  mflash.position.copy(mz); const fs = heavy ? 0.6 : 0.36; mflash.scale.set(fs, fs, 1); mflash.material.rotation = rand() * 6.28; mflash.visible = true;
}

export function updateTurret(dt: number) {
  if (turret.state === 'idle') return;
  turret.t += dt;
  const now = performance.now() * 0.001;
  if (turret.state === 'drop') {
    // 轨道光束 0.7 秒：炮台加速坠落
    const k = Math.min(1, turret.t / 0.7);
    turret.pos.set(turret.ground.x, turret.ground.y + 0.6 + 40 * (1 - smooth(k)) * (1 - k), turret.ground.z);   // 先砸到离地 0.6m
    (beamMesh.material as THREE.MeshBasicMaterial).opacity = 0.65 * Math.sin(k * Math.PI) + 0.15;
    beamMesh.scale.set(1 - k * 0.6, 1, 1 - k * 0.6);
    (marker.material as THREE.MeshBasicMaterial).opacity = 0.4 + 0.5 * Math.sin(now * 20);
    if (turret.t >= 0.7) {
      turret.state = 'active'; turret.t = 0; beamMesh.visible = false; turret.ringT = 0.4;
      ally.alive = true; allies.turret = ally;
      burst(turret.ground.clone().setY(turret.ground.y + 0.3), 60, [1, 4.5, 5.5], 9, 0.35, 0.7, 4);
      explosion(turret.ground.clone().setY(turret.ground.y + 0.5));
      radialDamage(turret.ground, 3.5, 60, 'turret');
      const pd = player.pos.distanceTo(turret.ground); camFx.shake = Math.max(camFx.shake, clamp(0.9 - pd * 0.06, 0, 0.8));
    }
  } else if (turret.state === 'active') {
    // 触地后 0.35 秒升到悬停高度，同时从压扁状态弹回
    const up = smooth(turret.t / 0.35);
    turret.pos.set(turret.ground.x, turret.ground.y + 0.6 + (HOVER - 0.6) * up + Math.sin(now * 2) * 0.08 * up, turret.ground.z);
    root.scale.set(1.15 - 0.15 * up, 0.8 + 0.2 * up, 1.15 - 0.15 * up);
    turret.think -= dt;
    if (turret.think <= 0) { turret.think = 0.2; if (!turret.target || !turret.target.alive) turret.target = pickEnemy(); else { turret.target.aimPoint(_v); if (!canSee(turret.pos, _v)) turret.target = pickEnemy(); } }
    const tg = turret.target;
    if (tg && tg.alive) {
      tg.aimPoint(_v); _d.copy(_v).sub(turret.pos);
      const yaw = Math.atan2(_d.x, _d.z), pitch = -Math.atan2(_d.y - 0.3, Math.hypot(_d.x, _d.z));
      let dy = yaw - turret.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
      turret.yaw += dy * Math.min(1, dt * 10); turret.pitch = damp(turret.pitch, pitch, 10, dt);
      const aligned = Math.abs(dy) < 0.12;
      turret.fireCd -= dt; turret.pulseCd -= dt;
      if (aligned && turret.pulseCd <= 0) { turret.pulseCd = 2.5; shoot(true); }
      else if (aligned && turret.fireCd <= 0) { turret.fireCd = 1 / 9; shoot(false); }
    } else { turret.yaw += dt * 0.8; turret.pitch = damp(turret.pitch, 0, 3, dt); }
    if (turret.t >= DUR * ultBoost.dur) destroy(false);
  } else if (turret.state === 'expire') {
    const k = Math.min(1, turret.t / 0.6);
    root.scale.setScalar(Math.max(0.001, 1 - k)); turret.pos.y -= dt * 1.5;
    if (rand() < 0.6) emit(turret.pos, _v.set((rand() - .5) * 2, rand() * 2, (rand() - .5) * 2), 0.5, 0.15, 0, [1, 4, 5]);
    if (k >= 1) { resetTurret(); return; }
  }
  // 姿态与动画
  root.position.copy(turret.pos);
  parts.body.rotation.set(0, turret.yaw * 0.3, 0);
  parts.head.rotation.set(turret.pitch, turret.yaw, 0);
  turret.recoil = damp(turret.recoil, 0, 18, dt);
  parts.head.position.copy(rig.pivots.head).add(_v.set(-Math.sin(turret.yaw) * Math.cos(turret.pitch), Math.sin(turret.pitch), -Math.cos(turret.yaw) * Math.cos(turret.pitch)).multiplyScalar(turret.recoil));
  turret.flashT -= dt; if (turret.flashT <= 0) mflash.visible = false;
  // 落地冲击波：地面标记环 0.4 秒内放大 3.5 倍并淡出，之后恢复为常亮标记
  if (turret.ringT > 0) { turret.ringT -= dt; const q = 1 - Math.max(0, turret.ringT) / 0.4; marker.scale.setScalar(1 + 2.5 * q); (marker.material as THREE.MeshBasicMaterial).opacity = 0.9 * (1 - q); if (turret.ringT <= 0) marker.scale.setScalar(1); }
  parts.ring.rotation.set(Math.sin(now * 1.3) * 0.15, now * 2.5, Math.cos(now * 1.1) * 0.12);
  turret.flash = Math.max(0, turret.flash - dt * 6);
  mats.glow.emissiveIntensity = 4 + Math.sin(now * 6) * 0.8 + turret.flash * 6 + (turret.fireCd > 0.05 ? 1.5 : 0);
  mats.paint.emissive?.setRGB(turret.flash * 0.8, turret.flash * 0.2, turret.flash * 0.1);
  if (turret.state === 'active' && turret.ringT <= 0) (marker.material as THREE.MeshBasicMaterial).opacity = 0.35 + 0.15 * Math.sin(now * 4);
  if (turret.state !== 'drop' && rand() < dt * 30) emit(_v.set(turret.pos.x, turret.pos.y - 0.45, turret.pos.z), _v2.set((rand() - .5) * .3, -2 - rand(), (rand() - .5) * .3), 0.3, 0.14, 0.02, [0.8, 3.2, 4]);
  if (turret.state === 'expire') marker.visible = false;
}
