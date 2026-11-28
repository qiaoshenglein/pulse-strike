// 敌人共用工具：视线、目标选择（玩家或轨道炮台）、地面移动、敌方能量弹
import * as THREE from 'three';
import { V3, clamp, damp, rand, type Vec3 } from '../core/util';
import { scene } from '../core/render';
import { rayWorld, moveBody, floorAt } from '../world/physics';
import { player, game, allyList, barriers, domes, shieldHit, camFx, hooks, type Ally } from '../game/state';
import { panOf, volOf } from '../game/player';
import { liveActors, chestOf, hitsCapsule, isHuman, type Actor } from '../game/actors';
import { emit, sparks, explosion } from '../fx/effects';
import { Sfx } from '../core/audio';
import { mgrRef } from './registry';
import { rideMover, moverFloor } from '../world/movers';
import type { Enemy } from './enemy';

const _d = new V3();
export function canSee(from: Vec3, to: Vec3) {
  _d.copy(to).sub(from); const dist = _d.length(); if (dist < 1e-3) return true;
  _d.divideScalar(dist); return rayWorld(from, _d, dist).t >= dist - 0.1;
}
/** from → to 之间有没有屏障或穹顶（爆炸、全屏技能的遮挡判断用） */
export function shielded(from: Vec3, to: Vec3) {
  _d.copy(to).sub(from); const dist = _d.length(); if (dist < 1e-3) return false;
  _d.divideScalar(dist); return hitBarrier(from, _d, dist) >= 0;
}

/** kind：'player' = 真人（本机或远端），'ally' = AI 队友，'turret' = 轨道炮台；actor：被瞄准的角色（炮台没有） */
export interface Target { kind: 'player' | 'turret' | 'ally'; aim: Vec3; ground: Vec3; dist: number; ally?: Ally; actor?: Actor }
/** 在视野内选最近的目标；coneDot>-1 时只看前方扇区（巡逻状态） */
export function pickTarget(e: Enemy, eye: Vec3, maxDist: number, coneDot = -1): Target | null {
  let best: Target | null = null;
  const consider = (kind: Target['kind'], aim: Vec3, ground: Vec3, aggro: number, ally?: Ally, actor?: Actor) => {
    let dist = eye.distanceTo(aim); if (dist > maxDist) return;
    if (coneDot > -1 && dist > 5) { _d.copy(aim).sub(eye).normalize(); if (Math.sin(e.yaw) * _d.x + Math.cos(e.yaw) * _d.z < coneDot) return; }
    if (!canSee(eye, aim)) return;
    dist *= aggro;   // 真人 ×1（铁砧 ×0.8：敌人优先打他）；AI 队友 ×1.35（稍微偏向真人），AI 铁砧 ×1
    if (!best || dist < best.dist) best = { kind, aim: aim.clone(), ground: ground.clone(), dist, ally, actor };
  };
  if (game.mode === 'play') for (const a of liveActors()) consider(isHuman(a) ? 'player' : 'ally', chestOf(a, new V3()), a.pos, a.aggro, undefined, a);
  for (const t of allyList()) consider(t.kind, t.pos, t.ground || new V3(t.pos.x, 0, t.pos.z), t.aggro ?? 1, t);   // 炮台：不加权（和原来一样）
  return best;
}

/** 地面单位移动：机兵之间的分离力 + 平滑转向 + AABB 碰撞 + 贴地 */
export function groundMove(e: Enemy, desired: Vec3, speed: number, others: Enemy[], dt: number) {
  rideMover(e.pos);   // 站在移动平台上：先跟着平台走
  for (const o of others) if (o !== e && o.alive && !o.type.flying) {
    const dx = e.pos.x - o.pos.x, dz = e.pos.z - o.pos.z, d2 = dx * dx + dz * dz;
    if (d2 < 2.2 && d2 > 1e-4) { desired.x += dx / d2 * 0.8; desired.z += dz / d2 * 0.8; }
  }
  if (desired.lengthSq() > 1e-4) desired.normalize().multiplyScalar(speed);
  e.vel.x = damp(e.vel.x, desired.x, 5, dt); e.vel.z = damp(e.vel.z, desired.z, 5, dt); e.vel.y = 0;
  const st = { onGround: true, landV: 0 }; const y0 = e.pos.y; e.pos.y = 0;
  moveBody(e.pos, e.vel, dt, 0.45, 2.1, st);
  const mf = moverFloor(e.pos.x, e.pos.z, 0.3, y0);
  e.pos.y = mf >= 0 ? mf : damp(y0, floorAt(e.pos.x, e.pos.z, 0.3), 8, dt);
}
export function turnToward(e: Enemy, yaw: number, rate: number, dt: number) {
  let dy = yaw - e.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy)); e.yaw += dy * Math.min(1, dt * rate);
}

// ---------- 敌方能量弹（对象池，单网格材质共享）----------
const orbGeo = new THREE.SphereGeometry(0.085, 10, 8), orbMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(9, 2.6, 0.9), fog: false });
const orbs = Array.from({ length: 48 }, () => { const m = new THREE.Mesh(orbGeo, orbMat); m.visible = false; scene.add(m); return { m, v: new V3(), life: 0, dmg: 8 }; });
let orbIdx = 0;
export function fireOrb(from: Vec3, aim: Vec3, speed: number, dmg: number, inacc: number) {
  const o = orbs[orbIdx]; orbIdx = (orbIdx + 1) % orbs.length;
  const a = aim.clone(); a.x += (rand() - .5) * inacc; a.y += (rand() - .5) * inacc * 0.6; a.z += (rand() - .5) * inacc;
  o.v.copy(a).sub(from).normalize().multiplyScalar(speed); o.m.position.copy(from); o.m.visible = true; o.life = 2.5; o.dmg = dmg;
  for (let k = 0; k < 5; k++) emit(from, _d.copy(o.v).multiplyScalar(0.05 + rand() * 0.05), 0.15, 0.2, 0, [6, 2, 0.6]);
}
const _a = new V3(), _dir = new V3(), _hp = new V3();
export function updateOrbs(dt: number) {
  updateShells(dt);
  updateRockets(dt);
  for (const o of orbs) {
    if (o.life <= 0) continue; o.life -= dt;
    _a.copy(o.m.position); o.m.position.addScaledVector(o.v, dt);
    const p = o.m.position;
    if (rand() < 0.6) emit(p, _hp.set(0, 0, 0), 0.12, 0.12, 0, [3, 0.9, 0.3]);
    // 命中角色（真人 / 队友）：点到胶囊轴线的距离
    let hitA = false;
    if (game.mode === 'play') for (const a of liveActors()) if (hitsCapsule(a, p, 0.12)) { a.hurt(o.dmg, _a); hitA = true; break; }
    if (hitA) { o.life = 0; o.m.visible = false; sparks(p, _dir.copy(o.v).normalize().negate(), [6, 2, 0.6], 6, 3); continue; }
    for (const t of allyList()) if (p.distanceTo(t.pos) < t.radius) { t.hurt(o.dmg, _a); hitA = true; break; }
    if (hitA) { o.life = 0; o.m.visible = false; sparks(p, _dir.copy(o.v).normalize().negate(), [6, 2, 0.6], 6, 3); continue; }
    _dir.copy(o.v).normalize(); const seg = _a.distanceTo(p);
    const tb = hitBarrier(_a, _dir, seg);
    if (tb >= 0) { const bp = _hp.copy(_a).addScaledVector(_dir, tb); sparks(bp, _dir.clone().negate(), [1, 4, 5], 6, 3); barrierHit(bp, o.dmg); o.life = 0; o.m.visible = false; continue; }
    const r = rayWorld(_a, _dir, seg);
    if (r.t < seg - 1e-3 || o.life <= 0) { if (r.n) sparks(_hp.copy(_a).addScaledVector(_dir, r.t), r.n, [6, 2, 0.6], 8, 3); o.life = 0; o.m.visible = false; }
  }
}
export function resetOrbs() { for (const o of orbs) { o.life = 0; o.m.visible = false; } for (const s of shells) killShell(s); for (const s of rockets) killRocket(s); }

// ---------- 迫击炮弹：抛物线飞行，落点地面显示红圈（内圈随落地时间收拢）；掩体可以挡住爆炸 ----------
const G = 18;
const shellGeo = new THREE.SphereGeometry(0.16, 10, 8), shellMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(7, 2.6, 0.8), fog: false });
const ringGeo = new THREE.RingGeometry(0.93, 1, 56); ringGeo.rotateX(-Math.PI / 2);
const discGeo = new THREE.CircleGeometry(1, 56); discGeo.rotateX(-Math.PI / 2);
const warnMat = () => new THREE.MeshBasicMaterial({ color: new THREE.Color(4, 0.45, 0.25), transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false });
interface Shell { m: THREE.Mesh; ring: THREE.Mesh; disc: THREE.Mesh; v: Vec3; p0: Vec3; t: number; T: number; at: Vec3; r: number; dmg: number; live: boolean }
const shells: Shell[] = Array.from({ length: 10 }, () => {
  const m = new THREE.Mesh(shellGeo, shellMat), ring = new THREE.Mesh(ringGeo, warnMat()), disc = new THREE.Mesh(discGeo, warnMat());
  (disc.material as THREE.MeshBasicMaterial).opacity = 0.25; ring.renderOrder = disc.renderOrder = 3;
  for (const o of [m, ring, disc]) { o.visible = false; scene.add(o); }
  return { m, ring, disc, v: new V3(), p0: new V3(), t: 0, T: 1, at: new V3(), r: 4, dmg: 40, live: false };
});
/** 正在飞行的迫击炮弹：落点、半径、剩余时间（自动测试员躲炮用） */
export function liveShells() { return shells.filter(s => s.live).map(s => ({ at: s.at, r: s.r, left: s.T - s.t })); }
function killShell(s: Shell) { s.live = false; s.m.visible = s.ring.visible = s.disc.visible = false; }
/** 发射一枚迫击炮弹：flightT 秒后落在 at；落点红圈立刻出现 */
export function fireShell(from: Vec3, at: Vec3, flightT: number, radius: number, dmg: number) {
  const s = shells.find(x => !x.live); if (!s) return;
  s.live = true; s.t = 0; s.T = flightT; s.r = radius; s.dmg = dmg; s.p0.copy(from); s.at.copy(at);
  s.v.set((at.x - from.x) / flightT, (at.y - from.y + 0.5 * G * flightT * flightT) / flightT, (at.z - from.z) / flightT);
  s.m.position.copy(from); s.m.visible = true;
  s.ring.position.set(at.x, at.y + 0.07, at.z); s.ring.scale.setScalar(radius); s.ring.visible = true;
  s.disc.position.set(at.x, at.y + 0.06, at.z); s.disc.visible = true;
  if (Math.hypot(at.x - player.pos.x, at.z - player.pos.z) < radius + 1.5) hooks.callout('mortar');
}
const _sp = new V3(), _sc = new V3();
function blastAt(p: Vec3, r: number, dmg: number) {
  explosion(p); Sfx.play('boom', panOf(p), volOf(p));
  _sp.copy(p); _sp.y += 0.4;
  const pd = Math.hypot(player.pos.x - p.x, player.pos.z - p.z);
  camFx.shake = Math.max(camFx.shake, clamp01(0.7 - pd * 0.035));
  if (game.mode === 'play') for (const a of liveActors()) {
    const d = Math.hypot(a.pos.x - p.x, a.pos.z - p.z);
    if (d < r && canSee(_sp, chestOf(a, _sc)) && !shielded(_sp, _sc)) a.hurt(dmg * (1 - 0.6 * d / r), p);
  }
  for (const a of allyList()) { const g = a.ground || a.pos, d = Math.hypot(g.x - p.x, g.z - p.z); if (d < r && canSee(_sp, a.pos) && !shielded(_sp, a.pos)) a.hurt(dmg * (1 - 0.6 * d / r) * (a.kind === 'turret' ? 1.5 : 1), p); }
}
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
function updateShells(dt: number) {
  const now = performance.now();
  for (const s of shells) {
    if (!s.live) continue;
    s.t += dt; _a.copy(s.m.position);
    const t = s.t; s.m.position.set(s.p0.x + s.v.x * t, s.p0.y + s.v.y * t - 0.5 * G * t * t, s.p0.z + s.v.z * t);
    if (rand() < 0.9) emit(s.m.position, _hp.set((rand() - .5) * .3, 0.3, (rand() - .5) * .3), 0.7, 0.28, 0.6, [0.55, 0.5, 0.48], -0.3, 1);
    const k = Math.min(1, t / s.T);
    s.disc.scale.setScalar(s.r * k);
    (s.ring.material as THREE.MeshBasicMaterial).opacity = 0.55 + 0.4 * Math.abs(Math.sin(now * (0.008 + k * 0.02)));
    // 下落阶段检测撞到掩体/地面
    _dir.copy(s.m.position).sub(_a); const seg = _dir.length();
    let hit = false;
    if (seg > 1e-4 && t > s.T * 0.5) {
      _dir.divideScalar(seg);
      const tb = hitBarrier(_a, _dir, seg);   // 穹顶 / 屏障：在护罩表面炸开，里面的人不受伤
      if (tb >= 0) { s.m.position.copy(_a).addScaledVector(_dir, Math.max(0, tb - 0.05)); barrierHit(s.m.position, s.dmg); hit = true; }
      else { const r = rayWorld(_a, _dir, seg); if (r.t < seg) { s.m.position.copy(_a).addScaledVector(_dir, r.t); hit = true; } }
    }
    if (hit || t >= s.T) { blastAt(s.m.position, s.r, s.dmg); killShell(s); }
  }
}

// ---------- 火箭弹（火箭机兵）：直射、较慢、发射后 0.8 秒内轻微追踪玩家；近炸引信；可以被子弹击落（空中引爆会炸伤附近敌人） ----------
const RK_HIT_R = 0.45;   // 子弹击落判定半径（比模型大，方便打中）
const rkBodyGeo = new THREE.CylinderGeometry(0.075, 0.075, 0.42, 10); rkBodyGeo.rotateX(Math.PI / 2);
const rkNoseGeo = new THREE.ConeGeometry(0.075, 0.16, 10); rkNoseGeo.rotateX(Math.PI / 2); rkNoseGeo.translate(0, 0, 0.29);
const rkFinGeoA = new THREE.BoxGeometry(0.3, 0.02, 0.1); rkFinGeoA.translate(0, 0, -0.17);
const rkFinGeoB = new THREE.BoxGeometry(0.02, 0.3, 0.1); rkFinGeoB.translate(0, 0, -0.17);
const rkFlameGeo = new THREE.SphereGeometry(0.11, 8, 6); rkFlameGeo.translate(0, 0, -0.5);
const rkBodyMat = new THREE.MeshStandardMaterial({ color: 0xd8382f, roughness: 0.4, metalness: 0.2, emissive: 0x401008 });
const rkNoseMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(6, 1.2, 0.5), fog: false });
const rkFlameMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(9, 4, 1.2), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false });
interface Rocket { g: THREE.Group; flame: THREE.Mesh; v: Vec3; speed: number; life: number; dmg: number; r: number; homeT: number; homing: number; live: boolean }
const rockets: Rocket[] = Array.from({ length: 8 }, () => {
  const g = new THREE.Group();
  g.add(new THREE.Mesh(rkBodyGeo, rkBodyMat), new THREE.Mesh(rkNoseGeo, rkNoseMat), new THREE.Mesh(rkFinGeoA, rkBodyMat), new THREE.Mesh(rkFinGeoB, rkBodyMat));
  const flame = new THREE.Mesh(rkFlameGeo, rkFlameMat); g.add(flame);
  g.visible = false; scene.add(g);
  return { g, flame, v: new V3(), speed: 17, life: 0, dmg: 38, r: 3.2, homeT: 0, homing: 0, live: false };
});
function killRocket(s: Rocket) { s.live = false; s.g.visible = false; }
const _rq = new V3(), _rv = new V3();
/** 发射一枚火箭弹：朝 aim 直线飞行；homing > 0 时在前 0.8 秒内以最多 homing rad/s 的速度转向玩家 */
export function fireRocket(from: Vec3, aim: Vec3, speed: number, dmg: number, radius: number, homing = 0) {
  const s = rockets.find(x => !x.live); if (!s) return;
  s.live = true; s.life = 4; s.speed = speed; s.dmg = dmg; s.r = radius; s.homeT = 0.8; s.homing = homing;
  s.v.copy(aim).sub(from).normalize().multiplyScalar(speed);
  s.g.position.copy(from); s.g.lookAt(_rq.copy(from).add(s.v)); s.g.visible = true;
}
function detonateRocket(s: Rocket, p: Vec3, byPlayer: boolean) {
  killRocket(s);
  blastAt(p, s.r, s.dmg);
  if (byPlayer) {   // 被玩家击落：空中引爆，炸伤附近的敌人（伤害算玩家的，会给终极充能）
    mgrRef.radial?.(p, s.r + 0.8, 80, 'player');
    hooks.feed('<em style="color:#ffb02a">✦ 击落火箭弹</em>');
  }
}
/** 射线与飞行中的火箭弹求交：返回最近的距离（没打中返回 -1），被打中的火箭下标写入 rocketHit.i */
export const rocketHit = { i: -1 };
export function rayRockets(o: Vec3, d: Vec3, maxT: number) {
  let best = -1; rocketHit.i = -1;
  for (let i = 0; i < rockets.length; i++) {
    const s = rockets[i]; if (!s.live) continue;
    const tc = _rq.copy(s.g.position).sub(o).dot(d); if (tc < 0 || tc > maxT) continue;
    const d2 = _rq.copy(o).addScaledVector(d, tc).distanceToSquared(s.g.position);
    if (d2 > RK_HIT_R * RK_HIT_R) continue;
    const t = Math.max(0, tc - Math.sqrt(RK_HIT_R * RK_HIT_R - d2));
    if (best < 0 || t < best) { best = t; rocketHit.i = i; }
  }
  return best;
}
/** 第 i 枚火箭弹现在的位置（联网客户端报告击落时用） */
export function rocketPos(i: number) { const s = rockets[i]; return s && s.live ? s.g.position.clone() : null; }
/** 联网服务器：客户端报告在 p 附近击落了一枚火箭弹 —— 找 r 米内最近的一枚引爆；返回是否找到 */
export function shootDownRocketNear(p: Vec3, r: number) {
  let best = -1, bd = r;
  for (let i = 0; i < rockets.length; i++) { const s = rockets[i]; if (!s.live) continue; const d = s.g.position.distanceTo(p); if (d < bd) { bd = d; best = i; } }
  if (best < 0) return false;
  shootDownRocket(best); return true;
}
/** 击落第 i 枚火箭弹（由武器系统调用） */
export function shootDownRocket(i: number) { const s = rockets[i]; if (s && s.live) detonateRocket(s, s.g.position.clone(), true); }
function updateRockets(dt: number) {
  for (const s of rockets) {
    if (!s.live) continue;
    s.life -= dt;
    const p = s.g.position;
    // 轻微追踪：只在发射后 0.8 秒内、追前方（夹角 < 53°）最正对着的那个真人
    if (s.homeT > 0) {
      s.homeT -= dt;
      if (s.homing > 0 && game.mode === 'play') {
        _dir.copy(s.v).normalize(); let best = 0.6, found = false;
        for (const a of liveActors()) {
          if (!isHuman(a)) continue;
          chestOf(a, _rv).sub(p).normalize(); const dot = _dir.dot(_rv);
          if (dot > best) { best = dot; _rq.copy(_rv); found = true; }
        }
        if (found) { const ang = Math.acos(Math.min(1, best)); if (ang > 1e-4) { _dir.lerp(_rq, Math.min(1, s.homing * dt / ang)).normalize(); s.v.copy(_dir).multiplyScalar(s.speed); } }
      }
    }
    _a.copy(p); p.addScaledVector(s.v, dt);
    s.g.lookAt(_rq.copy(p).add(s.v));
    s.flame.scale.set(1, 1, 1.6 + rand() * 1.2);
    _dir.copy(s.v).normalize();
    // 尾焰火星 + 烟迹
    emit(_rq.copy(p).addScaledVector(_dir, -0.5), _rv.copy(_dir).multiplyScalar(-2).add(_hp.set((rand() - .5) * .6, (rand() - .5) * .6, (rand() - .5) * .6)), 0.12, 0.22, 0.05, [7, 2.6, 0.7]);
    if (rand() < 0.85) emit(_rq.copy(p).addScaledVector(_dir, -0.55), _rv.set((rand() - .5) * .4, 0.25, (rand() - .5) * .4), 1.1, 0.22, 0.75, [0.5, 0.47, 0.45], -0.25, 1);
    const seg = _a.distanceTo(p);
    // 近炸引信：真人 / 队友（胶囊体）/ 炮台
    let hitA = false;
    if (game.mode === 'play') for (const a of liveActors()) if (hitsCapsule(a, p, 0.45)) { hitA = true; break; }
    for (const t of allyList()) if (p.distanceTo(t.pos) < t.radius + 0.25) { hitA = true; break; }
    if (hitA) { detonateRocket(s, p, false); continue; }
    // 铁砧的能量屏障：在屏障上炸开，伤害被屏障吸收
    const tb = hitBarrier(_a, _dir, seg);
    if (tb >= 0) {
      const bp = _rq.copy(_a).addScaledVector(_dir, tb);
      killRocket(s); explosion(bp); barrierHit(bp, s.dmg); Sfx.play('boom', panOf(bp), volOf(bp));
      camFx.shake = Math.max(camFx.shake, clamp01(0.5 - Math.hypot(player.pos.x - bp.x, player.pos.z - bp.z) * 0.03));
      continue;
    }
    // 撞到场景：在撞击点稍微靠回来一点的位置爆炸（避免视线检测被墙面本身挡住）
    const r = rayWorld(_a, _dir, seg);
    if (r.t < seg - 1e-3) { detonateRocket(s, _rq.copy(_a).addScaledVector(_dir, Math.max(0, r.t - 0.2)), false); continue; }
    if (s.life <= 0) detonateRocket(s, p, false);
  }
}

/** 射线与能量屏障 / 穹顶求交：返回沿射线的距离，没挡住返回 -1；挡住它的是哪个穹顶写进 shieldHit.dome（-1 = 屏障） */
const _bq = new V3();
export function hitBarrier(o: Vec3, d: Vec3, maxT: number) {
  let best = -1; shieldHit.dome = -1;
  for (const b of barriers) {
    if (!b.on) continue;
    const den = d.dot(b.n); if (Math.abs(den) < 1e-5) continue;
    const t = _bq.copy(b.c).sub(o).dot(b.n) / den; if (t < 0 || t > maxT) continue;
    _bq.copy(o).addScaledVector(d, t).sub(b.c);
    if (Math.abs(_bq.dot(b.r)) <= b.hw && Math.abs(_bq.y) <= b.hh && (best < 0 || t < best)) best = t;
  }
  // 穹顶：射线穿过球面（从外往里，或从里往外）
  for (let i = 0; i < domes.length; i++) {
    const s = domes[i]; if (!s.on) continue;
    const ox = o.x - s.c.x, oy = o.y - s.c.y, oz = o.z - s.c.z;
    const b = ox * d.x + oy * d.y + oz * d.z, c = ox * ox + oy * oy + oz * oz - s.r * s.r, h = b * b - c;
    if (h < 0) continue;
    const sq = Math.sqrt(h), t = c > 0 ? -b - sq : -b + sq;   // 起点在外面：进入点；在里面：离开点
    if (t < 0 || t > maxT) continue;
    if (best < 0 || t < best) { best = t; shieldHit.dome = i; }
  }
  return best;
}
/** 屏障 / 穹顶被击中时的回调（heroes/gear.ts 设置：播放涟漪、举盾时扣能量）；调用前刚执行过 hitBarrier，shieldHit.dome 指明是哪个 */
export const barrierFx = { hit: (_p: Vec3, _dmg: number) => {} };
const barrierHit = (p: Vec3, dmg = 10) => barrierFx.hit(p, dmg);
