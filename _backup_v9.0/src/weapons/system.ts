// 武器运行时：开火（单发命中 / 霰弹 / 电磁穿透）、扩散、换弹、切枪、泵动、蓄力
import { V3, lerp, rand, clamp, type Vec3 } from '../core/util';
import { camera, vmCam, vmScene, muzzleLight, vmFlash } from '../core/render';
import { Sfx } from '../core/audio';
import { player, game, camFx, hooks } from '../game/state';
import { buildWeaponModel, model, type WeaponModel } from '../models/parts';
import { WEAPONS, type WeaponDef } from './defs';
import { rayWorld } from '../world/physics';
import { sparks, decal, tracer, emit } from '../fx/effects';
import { raycastEnemies, damageEnemy, type RayHit } from '../enemies/manager';
import { rayRockets, rocketHit, shootDownRocket } from '../enemies/common';
import { vm } from './vmstate';

export interface WeaponRT { def: WeaponDef; model: WeaponModel; ammo: number }
export const RT: WeaponRT[] = WEAPONS.map(def => {
  const m = buildWeaponModel(model(def.model)); m.root.visible = false; vmScene.add(m.root);
  return { def, model: m, ammo: def.mag };
});
/** 武器状态（所有可变状态都放在对象里，方便跨模块读写） */
export const ws = {
  cur: 0, next: -1, cd: 0, spread: 0, reloadT: -1, switchT: -1,
  firing: false, triggerHeld: false, ads: false,
  magOutPlayed: false, magInPlayed: false, pumpT: -1, pumpPlayed: false,
  charge: 0, chargeReadyPlayed: false,
};
export const W = () => RT[ws.cur];

export function resetWeapons() {
  for (const w of RT) { w.ammo = w.def.mag; w.model.root.visible = false; w.model.lhand.position.set(0, 0, 0); w.model.lhand.rotation.set(0, 0, 0); w.model.pump.position.set(0, 0, 0); }
  Object.assign(ws, { cur: 0, next: -1, cd: 0, spread: 0, reloadT: -1, switchT: -1, firing: false, triggerHeld: false, ads: false, pumpT: -1, charge: 0 });
  RT[0].model.root.visible = true;
}
export function startReload() {
  const w = W(); if (ws.reloadT >= 0 || ws.switchT >= 0 || w.ammo === w.def.mag) return;
  ws.reloadT = 0; ws.magOutPlayed = ws.magInPlayed = false; ws.pumpT = -1; ws.charge = 0;
}
export function switchTo(i: number) {
  if (i === ws.cur || i < 0 || i >= RT.length || ws.switchT >= 0 || game.mode !== 'play') return;
  ws.next = i; ws.switchT = 0; ws.reloadT = -1; ws.pumpT = -1; ws.charge = 0; Sfx.play('swap');
  const m = W().model; m.lhand.position.set(0, 0, 0); m.lhand.rotation.set(0, 0, 0); m.mag.position.set(0, 0, 0); m.mag.rotation.set(0, 0, 0); m.pump.position.set(0, 0, 0);
}
export const cycleWeapon = (dir: number) => switchTo((ws.cur + dir + RT.length) % RT.length);

const _dir = new V3(), _base = new V3(), _org = new V3(), _right = new V3(), _up = new V3(), _hit = new V3(), _muz = new V3(), _n = new V3();
/** 枪口在世界空间的位置：持枪层与世界层用不同相机，先投影到屏幕再反投影到世界相机前方 */
export function muzzleWorld(out: Vec3) {
  const m = W().model; m.inner.updateWorldMatrix(true, false);
  const mz = m.spec.muzzle!; _muz.set(mz[0], mz[1], mz[2]); m.inner.localToWorld(_muz); _muz.project(vmCam);
  return out.set(_muz.x, _muz.y, 0.5).unproject(camera).sub(camera.position).normalize().multiplyScalar(0.9).add(camera.position);
}

const hits: RayHit[] = [];
/** 沿一条射线结算一次伤害；返回 { hit, crit, kill } */
function shootRay(o: Vec3, d: Vec3, def: WeaponDef, dmgAt: (dist: number) => number, pierce = false) {
  const wr = rayWorld(o, d, 150);
  // 飞行中的火箭弹可以被击落：比它近的敌人会先挡住子弹；电磁狙击穿透时火箭和敌人都会被打到
  const rk = rayRockets(o, d, wr.t);
  raycastEnemies(o, d, rk >= 0 && !pierce ? rk : wr.t, hits);
  const res = { hit: false, crit: false, kill: false, end: wr.t };
  if (rk >= 0 && (pierce || !hits.length)) {
    shootDownRocket(rocketHit.i); res.hit = true;
    if (!pierce) { res.end = rk; return res; }
  }
  for (const h of hits) {
    _hit.copy(o).addScaledVector(d, h.t);
    if (h.shield) {   // 打在能量盾上：盾承伤，弹道终止
      const sm = def.rail ? def.rail.shieldMul : 1;
      h.e.type.damageShield!(h.e, dmgAt(h.t) * sm, _hit);
      sparks(_hit, _n.copy(d).negate(), [6, 3, 1], 8, 4);
      res.end = h.t; res.hit = true; return res;
    }
    const crit = h.head || h.mul > 1;
    const dmg = dmgAt(h.t) * (h.head ? def.headMul : h.mul);
    const killed = damageEnemy(h.e, dmg, crit, _hit, d, 'player');
    res.hit = true; res.crit ||= crit; res.kill ||= killed;
    if (!pierce) { res.end = h.t; return res; }
  }
  // 打在场景上：火花 + 弹孔
  if (wr.n && (!res.hit || pierce)) { _hit.copy(o).addScaledVector(d, wr.t); sparks(_hit, wr.n, def.id === 'pistol' || def.id === 'shotgun' ? [6, 3, 1] : [2, 6, 8], def.kind === 'pellets' ? 3 : 9, 5); decal(_hit, wr.n); }
  return res;
}
const falloff = (def: WeaponDef, dist: number) => {
  if (!def.falloff) return 1; const [a, b, m] = def.falloff;
  return dist <= a ? 1 : dist >= b ? m : lerp(1, m, (dist - a) / (b - a));
};

function fire() {
  const w = W(), def = w.def;
  if (w.ammo <= 0) { Sfx.play('empty'); startReload(); ws.cd = 0.25; return; }
  w.ammo--; game.shots++;
  camera.updateMatrixWorld();
  ws.cd = 60 / def.rpm;
  const moving = Math.hypot(player.vel.x, player.vel.z) > 1, air = !player.onGround;
  const adsK = vm.ads;
  camera.getWorldDirection(_base); _right.set(1, 0, 0).applyQuaternion(camera.quaternion); _up.set(0, 1, 0).applyQuaternion(camera.quaternion);
  _org.copy(camera.position);
  const mz = muzzleWorld(new V3());
  let hit = false, crit = false, kill = false;

  if (def.kind === 'pellets') {
    // 霰弹：固定弹孔图案（中心 1 + 内圈 3 + 外圈 5），每颗再加少量随机，结果可预期
    const n = def.pellets!, sp = def.pelletSpread! * lerp(1, def.adsSpreadMul, adsK) * (air ? 1.3 : 1);
    const rot = rand() * Math.PI * 2;
    for (let k = 0; k < n; k++) {
      let ox = 0, oy = 0;
      if (k > 0) { const ring = k <= 3 ? 0.45 : 1.0, cnt = k <= 3 ? 3 : n - 4, idx = k <= 3 ? k - 1 : k - 4, a = rot + idx / cnt * Math.PI * 2 + (k <= 3 ? 0.5 : 0); ox = Math.cos(a) * ring; oy = Math.sin(a) * ring; }
      ox += (rand() - 0.5) * 0.18; oy += (rand() - 0.5) * 0.18;
      _dir.copy(_base).addScaledVector(_right, ox * sp).addScaledVector(_up, oy * sp).normalize();
      const r = shootRay(_org, _dir, def, (dist) => def.dmg * falloff(def, dist));
      hit ||= r.hit; crit ||= r.crit; kill ||= r.kill;
      if (k % 2 === 0) tracer(mz, _hit.copy(_org).addScaledVector(_dir, Math.min(r.end, 60)), def.tracer, def.tracerW, 0.06);
    }
    ws.pumpT = 0; ws.pumpPlayed = false;
  } else if (def.kind === 'rail') {
    // 电磁狙击：开镜蓄力决定伤害，穿透所有敌人，被能量盾挡下（对盾 ×2）
    const charge = adsK > 0.8 ? ws.charge : 0;
    const dmg = lerp(def.rail!.minDmg, def.rail!.maxDmg, charge);
    const sp = def.spread * (1 - adsK) * (moving ? 1.4 : 1) * (air ? 1.6 : 1);
    const a = rand() * Math.PI * 2, rr = sp * Math.sqrt(rand());
    _dir.copy(_base).addScaledVector(_right, Math.cos(a) * rr).addScaledVector(_up, Math.sin(a) * rr).normalize();
    const r = shootRay(_org, _dir, def, () => dmg, true);
    hit = r.hit; crit = r.crit; kill = r.kill;
    const end = _hit.copy(_org).addScaledVector(_dir, Math.min(r.end, 150)).clone();
    tracer(mz, end, [3 + charge * 3, 6, 8], 0.03 + charge * 0.05, 0.35);
    tracer(mz, end, [1, 3, 4], 0.12 + charge * 0.1, 0.18);
    // 螺旋粒子
    const len = mz.distanceTo(end), steps = Math.min(60, Math.floor(len * 2));
    for (let i = 0; i < steps; i++) {
      const t = i / steps, ang = t * len * 2.2;
      _n.copy(mz).lerp(end, t).addScaledVector(_right, Math.cos(ang) * 0.06).addScaledVector(_up, Math.sin(ang) * 0.06);
      emit(_n, _hit.set(0, 0.2, 0), 0.5 + rand() * 0.3, 0.07, 0, [0.8, 2.6, 3.4], -0.2, 1);
    }
    ws.charge = 0; ws.chargeReadyPlayed = false;
  } else {
    // 单发命中判定：扩散随移动/空中增加，开镜减少
    const sp = (def.spread + ws.spread) * (moving ? 1.5 : 1) * (air ? 2.2 : 1) * lerp(1, def.adsSpreadMul, adsK);
    ws.spread = Math.min(def.spreadMax, ws.spread + def.spreadInc);
    const a = rand() * Math.PI * 2, rr = sp * Math.sqrt(rand());
    _dir.copy(_base).addScaledVector(_right, Math.cos(a) * rr).addScaledVector(_up, Math.sin(a) * rr).normalize();
    const r = shootRay(_org, _dir, def, () => def.dmg);
    hit = r.hit; crit = r.crit; kill = r.kill;
    tracer(mz, _hit.copy(_org).addScaledVector(_dir, Math.min(r.end, 150)), def.tracer, def.tracerW);
  }
  for (let k = 0; k < 3; k++) emit(mz, _n.copy(_base).multiplyScalar(2 + rand() * 2).add(_hit.set(rand() - .5, rand() - .5, rand() - .5).multiplyScalar(0.6)), 0.12, 0.06, 0.0, [def.tracer[0] * 0.5, def.tracer[1] * 0.5, def.tracer[2] * 0.5]);
  if (hit) { game.hits++; if (crit) game.crits++; hooks.hitMarker(crit, kill); Sfx.play(crit ? 'head' : 'hit'); }

  // 后坐：视角上抬 + 枪模回弹
  player.pitch = clamp(player.pitch + def.kick * lerp(1, 0.6, adsK) * 0.55, -1.52, 1.52);
  player.yaw += (rand() - 0.5) * def.kick * 0.5;
  camFx.kickV += def.kick * 26;
  vm.recoilV += 1.0 * def.vmKick; vm.recoilRV += 10 * def.vmKick; vm.rollV += (rand() - 0.5) * 6 * def.vmKick;
  vm.heat = Math.min(1, vm.heat + (def.id === 'rifle' ? 0.12 : 0.5));
  vm.flashT = 0.045; muzzleLight.intensity = def.id === 'rifle' ? 5 : 9; vmFlash.intensity = def.id === 'rifle' ? 1.8 : 3;
  camFx.shake = Math.max(camFx.shake, def.id === 'rifle' ? 0.08 : def.id === 'pistol' ? 0.25 : 0.35);
  Sfx.play(def.sound);
  if (w.ammo === 0) setTimeout(() => { if (game.mode === 'play' && W() === w) startReload(); }, def.pump ? 600 : 250);
}

export function updateWeapon(dt: number) {
  const w = W(), def = w.def;
  ws.cd -= dt; ws.spread = Math.max(0, ws.spread - dt * def.spreadRecover);
  if (ws.pumpT >= 0 && def.pump) {
    ws.pumpT += dt;
    if (!ws.pumpPlayed && ws.pumpT > def.pump.t0) { ws.pumpPlayed = true; Sfx.play('pump'); }
    if (ws.pumpT > def.pump.t0 + def.pump.dur) ws.pumpT = -1;
  }
  // 电磁狙击：开镜时蓄力
  if (def.rail) {
    if (ws.ads && vm.ads > 0.8 && ws.reloadT < 0 && ws.switchT < 0) {
      ws.charge = Math.min(1, ws.charge + dt / def.rail.chargeTime);
      if (ws.charge >= 1 && !ws.chargeReadyPlayed) { ws.chargeReadyPlayed = true; Sfx.play('railReady'); }
    } else { ws.charge = Math.max(0, ws.charge - dt * 2); ws.chargeReadyPlayed = false; }
  }
  if (ws.switchT >= 0) {
    const before = ws.switchT; ws.switchT += dt;
    if (before < 0.25 && ws.switchT >= 0.25) { RT[ws.cur].model.root.visible = false; ws.cur = ws.next; RT[ws.cur].model.root.visible = true; hooks.refreshHud(); }
    if (ws.switchT >= 0.5) ws.switchT = -1;
    return;
  }
  if (ws.reloadT >= 0) {
    ws.reloadT += dt;
    if (ws.reloadT >= def.reload) { ws.reloadT = -1; w.ammo = def.mag; }
    return;
  }
  if (player.downed) { ws.firing = false; ws.ads = false; }
  if (ws.firing && ws.cd <= 0 && (def.auto || !ws.triggerHeld)) { fire(); ws.triggerHeld = true; }
  if (!ws.firing) ws.triggerHeld = false;
}
