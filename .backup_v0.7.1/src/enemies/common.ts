// 敌人共用工具：视线、目标选择（玩家或轨道炮台）、地面移动、敌方能量弹
import * as THREE from 'three';
import { V3, damp, rand, type Vec3 } from '../core/util';
import { scene } from '../core/render';
import { rayWorld, moveBody, floorAt } from '../world/physics';
import { player, game, allyList, barriers, camFx, hooks, type Ally } from '../game/state';
import { hurtPlayer, playerChest, panOf, volOf } from '../game/player';
import { emit, sparks, explosion } from '../fx/effects';
import { Sfx } from '../core/audio';
import type { Enemy } from './enemy';

const _d = new V3();
export function canSee(from: Vec3, to: Vec3) {
  _d.copy(to).sub(from); const dist = _d.length(); if (dist < 1e-3) return true;
  _d.divideScalar(dist); return rayWorld(from, _d, dist).t >= dist - 0.1;
}

export interface Target { kind: 'player' | 'turret' | 'ally'; aim: Vec3; ground: Vec3; dist: number; ally?: Ally }
/** 在视野内选最近的目标；coneDot>-1 时只看前方扇区（巡逻状态） */
export function pickTarget(e: Enemy, eye: Vec3, maxDist: number, coneDot = -1): Target | null {
  let best: Target | null = null;
  const consider = (kind: Target['kind'], aim: Vec3, ground: Vec3, ally?: Ally) => {
    let dist = eye.distanceTo(aim); if (dist > maxDist) return;
    if (coneDot > -1 && dist > 5) { _d.copy(aim).sub(eye).normalize(); if (Math.sin(e.yaw) * _d.x + Math.cos(e.yaw) * _d.z < coneDot) return; }
    if (!canSee(eye, aim)) return;
    if (kind === 'ally') dist *= 1.35;   // 稍微偏向玩家：玩家始终是主要威胁，队友是次要目标
    if (!best || dist < best.dist) best = { kind, aim: aim.clone(), ground: ground.clone(), dist, ally };
  };
  if (game.mode === 'play' && player.hp > 0 && !player.downed) consider('player', playerChest(new V3()), player.pos);
  for (const a of allyList()) consider(a.kind, a.pos, a.ground || new V3(a.pos.x, 0, a.pos.z), a);
  return best;
}

/** 地面单位移动：机兵之间的分离力 + 平滑转向 + AABB 碰撞 + 贴地 */
export function groundMove(e: Enemy, desired: Vec3, speed: number, others: Enemy[], dt: number) {
  for (const o of others) if (o !== e && o.alive && !o.type.flying) {
    const dx = e.pos.x - o.pos.x, dz = e.pos.z - o.pos.z, d2 = dx * dx + dz * dz;
    if (d2 < 2.2 && d2 > 1e-4) { desired.x += dx / d2 * 0.8; desired.z += dz / d2 * 0.8; }
  }
  if (desired.lengthSq() > 1e-4) desired.normalize().multiplyScalar(speed);
  e.vel.x = damp(e.vel.x, desired.x, 5, dt); e.vel.z = damp(e.vel.z, desired.z, 5, dt); e.vel.y = 0;
  const st = { onGround: true, landV: 0 }; const y0 = e.pos.y; e.pos.y = 0;
  moveBody(e.pos, e.vel, dt, 0.45, 2.1, st);
  e.pos.y = damp(y0, floorAt(e.pos.x, e.pos.z, 0.3), 8, dt);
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
  for (const o of orbs) {
    if (o.life <= 0) continue; o.life -= dt;
    _a.copy(o.m.position); o.m.position.addScaledVector(o.v, dt);
    const p = o.m.position;
    if (rand() < 0.6) emit(p, _hp.set(0, 0, 0), 0.12, 0.12, 0, [3, 0.9, 0.3]);
    // 命中玩家：点到胶囊轴线的距离
    const segY = Math.min(Math.max(p.y, player.pos.y + 0.35), player.pos.y + 1.55);
    if (game.mode === 'play' && Math.hypot(p.x - player.pos.x, p.y - segY, p.z - player.pos.z) < player.r + 0.12) {
      hurtPlayer(o.dmg, _a); o.life = 0; o.m.visible = false; sparks(p, _dir.copy(o.v).normalize().negate(), [6, 2, 0.6], 6, 3); continue;
    }
    let hitA = false;
    for (const t of allyList()) if (p.distanceTo(t.pos) < t.radius) { t.hurt(o.dmg, _a); hitA = true; break; }
    if (hitA) { o.life = 0; o.m.visible = false; sparks(p, _dir.copy(o.v).normalize().negate(), [6, 2, 0.6], 6, 3); continue; }
    _dir.copy(o.v).normalize(); const seg = _a.distanceTo(p);
    const tb = hitBarrier(_a, _dir, seg);
    if (tb >= 0) { const bp = _hp.copy(_a).addScaledVector(_dir, tb); sparks(bp, _dir.clone().negate(), [1, 4, 5], 6, 3); barrierHit(bp); o.life = 0; o.m.visible = false; continue; }
    const r = rayWorld(_a, _dir, seg);
    if (r.t < seg - 1e-3 || o.life <= 0) { if (r.n) sparks(_hp.copy(_a).addScaledVector(_dir, r.t), r.n, [6, 2, 0.6], 8, 3); o.life = 0; o.m.visible = false; }
  }
}
export function resetOrbs() { for (const o of orbs) { o.life = 0; o.m.visible = false; } for (const s of shells) killShell(s); }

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
  if (pd < r && game.mode === 'play' && canSee(_sp, playerChest(_sc))) hurtPlayer(dmg * (1 - 0.6 * pd / r), p);
  for (const a of allyList()) { const g = a.ground || a.pos, d = Math.hypot(g.x - p.x, g.z - p.z); if (d < r && canSee(_sp, a.pos)) a.hurt(dmg * (1 - 0.6 * d / r) * (a.kind === 'turret' ? 1.5 : 1), p); }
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
    if (seg > 1e-4 && t > s.T * 0.5) { _dir.divideScalar(seg); const r = rayWorld(_a, _dir, seg); if (r.t < seg) { s.m.position.copy(_a).addScaledVector(_dir, r.t); hit = true; } }
    if (hit || t >= s.T) { blastAt(s.m.position, s.r, s.dmg); killShell(s); }
  }
}

/** 射线与能量屏障求交：返回沿射线的距离，没挡住返回 -1 */
const _bq = new V3();
export function hitBarrier(o: Vec3, d: Vec3, maxT: number) {
  let best = -1;
  for (const b of barriers) {
    if (!b.on) continue;
    const den = d.dot(b.n); if (Math.abs(den) < 1e-5) continue;
    const t = _bq.copy(b.c).sub(o).dot(b.n) / den; if (t < 0 || t > maxT) continue;
    _bq.copy(o).addScaledVector(d, t).sub(b.c);
    if (Math.abs(_bq.dot(b.r)) <= b.hw && Math.abs(_bq.y) <= b.hh && (best < 0 || t < best)) best = t;
  }
  return best;
}
/** 屏障被击中时的回调（由队友模块设置，用来播放涟漪） */
export const barrierFx = { hit: (_p: Vec3) => {} };
const barrierHit = (p: Vec3) => barrierFx.hit(p);
