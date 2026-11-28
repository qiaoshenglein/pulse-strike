// 侦察无人机：高空巡航 → 发现目标后绕圈机动 → 激光锁定 1.1 秒（可见红线 + 升调预警）→ 精准一击
// 锁定期间躲到掩体后（视线中断 0.35 秒）即可取消锁定
import * as THREE from 'three';
import { V3, rand, damp, clamp, stepSpring, type Vec3 } from '../core/util';
import { scene, camera } from '../core/render';
import { radialTex } from '../world/textures';
import { Sfx } from '../core/audio';
import { rayWorld } from '../world/physics';
import { colliders } from '../world/level';
import { player, game, allyList } from '../game/state';
import { panOf, volOf } from '../game/player';
import { liveActors, nearestHumanPos } from '../game/actors';
import { emit, sparks, tracer } from '../fx/effects';
import { pickTarget, turnToward, hitBarrier } from './common';
import { mapRef } from './registry';
import type { Enemy, EnemyType } from './enemy';

const LOCK_TIME = 1.1, BEAM_DMG = 14;
const _eye = new V3(), _d = new V3(), _v = new V3(), _v2 = new V3(), _lens = new V3();
const laserGeo = new THREE.BoxGeometry(1, 1, 1); laserGeo.translate(0, 0, 0.5);
let _lensTex: THREE.Texture | null = null;
const lensTex = () => (_lensTex ||= radialTex([[0, 'rgba(255,255,255,1)'], [0.25, 'rgba(255,120,90,0.8)'], [1, 'rgba(255,0,0,0)']], 64));
/** 是否有无人机 / 火箭机兵正在锁定玩家（HUD 警示与喊话用）；kind 是锁定进度最高的那个敌人类型 */
export function lockOnPlayer(out: { active: boolean; from: THREE.Vector3; k: number; kind?: string }, enemies: Enemy[]) {
  out.active = false; out.k = 0;
  for (const e of enemies) if (e.alive && (e.type.id === 'drone' || e.type.id === 'rocket') && e.ai.lockT >= 0 && e.ai.tgt && e.ai.tgt.actor === (player as any)) { const k = e.ai.lockT / (e.ai.lockDur || LOCK_TIME); if (k > out.k) { out.active = true; out.k = k; out.from.copy(e.pos); out.kind = e.type.id; } }
  return out;
}

function lensWorld(e: Enemy, out: Vec3) { e.g.updateMatrixWorld(true); return e.parts.body.localToWorld(out.set(0, 0, 0.31)); }
function wander(e: Enemy) {
  const map = mapRef.map!, bx = map.bounds.x - 3, bz = map.bounds.z - 3, cx = map.bounds.cx ?? 0, cz = map.bounds.cz ?? 0;
  const hp = nearestHumanPos(e.pos);
  if (map.hunt) e.ai.wp = new V3(clamp(hp.x + (rand() * 2 - 1) * 20, cx - bx, cx + bx), 0, clamp(hp.z + (rand() * 2 - 1) * 20, cz - bz, cz + bz));
  else e.ai.wp = new V3(cx + (rand() * 2 - 1) * bx, 0, cz + (rand() * 2 - 1) * bz);
}
/** 球体与 AABB 碰撞体的推出（防止飞进建筑） */
export function pushOut(p: Vec3, r: number) {
  for (const c of colliders) {
    const cx = clamp(p.x, c.min.x, c.max.x), cy = clamp(p.y, c.min.y, c.max.y), cz = clamp(p.z, c.min.z, c.max.z);
    const dx = p.x - cx, dy = p.y - cy, dz = p.z - cz, d2 = dx * dx + dy * dy + dz * dz;
    if (d2 < r * r) {
      if (d2 > 1e-8) { const d = Math.sqrt(d2), k = (r - d) / d; p.x += dx * k; p.y += dy * k; p.z += dz * k; }
      else p.y = c.max.y + r;
    }
  }
}

export const DRONE: EnemyType = {
  id: 'drone', name: '侦察无人机', model: 'drone', hp: 90, flying: true,
  colors: { paint: 0xeeeae2, accent: 0xd8382f, dark: 0x2c3038, metal: 0xa0a8b2 }, glow: 0xff5a2a, visor: 0xff3020, outline: 0xc4161c,
  hierarchy: { body: '', ring: 'body' },
  hits: [{ g: 'body', c: [0, 0, 0], r: 0.38 }, { g: 'body', c: [0, 0, 0.28], r: 0.13, head: true }],
  build(e) {
    const laser = new THREE.Mesh(laserGeo, new THREE.MeshBasicMaterial({ color: new THREE.Color(6, 0.4, 0.3), transparent: true, opacity: 0.6, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
    laser.visible = false; laser.frustumCulled = false; scene.add(laser); (e as any).laser = laser;
    const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: lensTex(), color: new THREE.Color(5, 0.6, 0.4), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, fog: false }));
    glow.visible = false; scene.add(glow); (e as any).glow = glow;
  },
  spawn(e) {
    const [a0, a1] = mapRef.map!.airAlt;
    Object.assign(e.ai, { state: 'patrol', see: false, lostT: 0, tgt: null, think: rand() * 0.2, react: 0, alt: a0 + 1.4 + rand() * (a1 - a0 - 2.6),
      orbit: rand() * 6.28, orbitDir: rand() < 0.5 ? 1 : -1, orbitR: 10 + rand() * 4, fireCd: 1.5 + rand(), lockT: -1, lockLost: 0, lockPt: new V3() });
    wander(e); e.yaw = rand() * 6.28;
  },
  update(e, dt) {
    const A = e.ai, laser = (e as any).laser as THREE.Mesh;
    // 感知
    A.think -= dt;
    if (A.think <= 0) {
      A.think = 0.15; lensWorld(e, _eye);
      const t = pickTarget(e, _eye, 38, A.state === 'patrol' ? 0.2 : -1);
      if (t) { if (!A.see && A.state === 'patrol') { A.react = 0.4; Sfx.play('alert', panOf(e.pos), volOf(e.pos)); } A.see = true; A.lostT = 0; A.tgt = t; A.state = 'engage'; A.lastSeen = performance.now(); }
      else A.see = false;
    }
    const goal = _v; let speed = 4.2;
    if (A.state === 'patrol') {
      goal.set(A.wp.x, A.alt, A.wp.z);
      if (Math.hypot(e.pos.x - A.wp.x, e.pos.z - A.wp.z) < 2) wander(e);
    } else {
      if (!A.see) { A.lostT += dt; if (A.lostT > 3) { A.state = 'patrol'; A.lockT = -1; wander(e); } }
      const c = A.tgt ? A.tgt.ground : nearestHumanPos(e.pos);
      A.orbit += dt * 0.32 * A.orbitDir; if (rand() < dt * 0.15) A.orbitDir *= -1;
      goal.set(c.x + Math.cos(A.orbit) * A.orbitR, A.alt + Math.sin(e.bob * 0.7) * 0.6, c.z + Math.sin(A.orbit) * A.orbitR);
      speed = A.lockT >= 0 ? 1.6 : 5;   // 锁定时减速，给玩家反应机会
      // 激光锁定
      A.react -= dt; A.fireCd -= dt;
      if (A.lockT < 0 && A.fireCd <= 0 && A.react <= 0 && A.see && A.tgt && A.tgt.dist < 32) { A.lockT = 0; A.lockLost = 0; A.lockPt.copy(A.tgt.aim); A.lockPt.y -= 1.0; Sfx.play('lock', panOf(e.pos), volOf(e.pos)); }
    }
    // 运动：朝目标点加速，带推出与边界限制
    _d.copy(goal).sub(e.pos); const dl = _d.length(); if (dl > 0.01) _d.multiplyScalar(Math.min(1, dl / 3) * speed / dl);
    e.vel.x = damp(e.vel.x, _d.x, 2.2, dt); e.vel.y = damp(e.vel.y, _d.y, 2.2, dt); e.vel.z = damp(e.vel.z, _d.z, 2.2, dt);
    e.pos.addScaledVector(e.vel, dt);
    const map = mapRef.map!, cx = map.bounds.cx ?? 0, cz = map.bounds.cz ?? 0; e.pos.x = clamp(e.pos.x, cx - map.bounds.x, cx + map.bounds.x); e.pos.z = clamp(e.pos.z, cz - map.bounds.z, cz + map.bounds.z); e.pos.y = clamp(e.pos.y, map.airAlt[0], map.airAlt[1]);
    pushOut(e.pos, 0.55);
    // 朝向：锁定/交战时看向目标，否则看向飞行方向
    const look = A.state !== 'patrol' && A.tgt ? Math.atan2(A.tgt.aim.x - e.pos.x, A.tgt.aim.z - e.pos.z) : Math.atan2(e.vel.x, e.vel.z);
    turnToward(e, look, 4, dt);
    // 锁定过程
    if (A.lockT >= 0) {
      A.lockT += dt;
      // 激光从目标脚下往上爬到胸口：被锁定的玩家能看到它在逼近
      if (A.see && A.tgt) { _v2.copy(A.tgt.aim); _v2.y -= 1.0 * (1 - Math.min(1, A.lockT / (LOCK_TIME * 0.8))); A.lockPt.lerp(_v2, 1 - Math.exp(-6 * dt)); } else A.lockLost += dt;
      lensWorld(e, _lens);
      _d.copy(A.lockPt).sub(_lens); const L = _d.length(); _d.divideScalar(L);
      const wt = rayWorld(_lens, _d, L + 30).t, len = Math.min(wt, L + 30);
      laser.visible = true; laser.position.copy(_lens); laser.lookAt(_v2.copy(_lens).add(_d));
      const k = A.lockT / LOCK_TIME, camD = _lens.distanceTo(camera.position);
      const wdt = Math.max(0.008 + k * 0.02 + (k > 0.85 ? 0.02 * Math.sin(A.lockT * 80) : 0), camD * 0.0016);   // 远处也至少约 1.5 像素宽
      const glow = (e as any).glow as THREE.Sprite; glow.visible = true; glow.position.copy(_lens); glow.scale.setScalar(0.4 + k * 1.4 + camD * 0.012);
      laser.scale.set(wdt, wdt, len); (laser.material as THREE.MeshBasicMaterial).opacity = 0.35 + k * 0.6;
      if (A.lockLost > 0.35) { A.lockT = -1; A.fireCd = 1.2; laser.visible = false; ((e as any).glow as THREE.Sprite).visible = false; }
      else if (A.lockT >= LOCK_TIME) { beam(e, _lens, _d, wt); A.lockT = -1; A.fireCd = 2.2 + rand() * 1.2; laser.visible = false; ((e as any).glow as THREE.Sprite).visible = false; }
    } else { laser.visible = false; ((e as any).glow as THREE.Sprite).visible = false; }
    // 动画：倾斜、光环旋转、推进火焰、受击晃动
    const S = e.springs; stepSpring(S.flX, 160, 10, dt); stepSpring(S.flZ, 160, 10, dt);
    _v2.copy(e.vel).applyAxisAngle(new V3(0, 1, 0), -e.yaw);
    e.bob += dt * 2;
    e.g.position.set(e.pos.x, e.pos.y + Math.sin(e.bob * 1.7) * 0.08, e.pos.z);
    e.g.rotation.set(clamp(_v2.z * 0.06, -0.35, 0.35) + S.flX.x, e.yaw, clamp(-_v2.x * 0.08, -0.4, 0.4) + S.flZ.x);
    e.parts.ring.rotation.y += dt * (A.lockT >= 0 ? 12 : 3);
    e.mats.visor.emissiveIntensity = A.lockT >= 0 ? 6 + A.lockT * 14 : (A.state === 'patrol' ? 3 : 6);
    e.mats.glow.emissiveIntensity = 3 + e.flash * 6;
    if (rand() < dt * 24) for (const sx of [-0.36, 0.36]) emit(e.parts.body.localToWorld(_v2.set(sx, -0.13, 0)), _v.set((rand() - .5) * .3, -1.8 - rand(), (rand() - .5) * .3), 0.25, 0.1, 0.01, [3, 1.1, 0.4]);
  },
  onHit(e) { if (e.ai.state === 'patrol') { e.ai.state = 'engage'; e.ai.react = 0.2; } },
  onKill(e) { ((e as any).laser as THREE.Mesh).visible = false; ((e as any).glow as THREE.Sprite).visible = false; Sfx.play('droneDown', panOf(e.pos), volOf(e.pos)); },
};

/** 锁定结束：沿激光方向的瞬时光束，路径上有掩体则落空 */
function beam(e: Enemy, from: Vec3, dir: Vec3, wallT: number) {
  const tb = hitBarrier(from, dir, wallT); if (tb >= 0) wallT = tb;   // 屏障挡住激光
  const end = _v.copy(from).addScaledVector(dir, Math.min(wallT, 60));
  let hitSomething = false;
  // 角色（真人 / 队友）：光束到胸口的最近距离；打中最近的那个
  if (game.mode === 'play') {
    let bestT = wallT, hit: any = null; const pc = new V3();
    for (const a of liveActors()) {
      pc.set(a.pos.x, a.pos.y + 1.0, a.pos.z); const tp = _v2.copy(pc).sub(from).dot(dir);
      if (tp > 0 && tp < bestT && pc.distanceTo(new V3().copy(from).addScaledVector(dir, tp)) < 0.55) { bestT = tp; hit = a; }
    }
    if (hit) { hit.hurt(BEAM_DMG, e.pos); hitSomething = true; end.copy(from).addScaledVector(dir, bestT); }
  }
  if (!hitSomething) for (const t of allyList()) {
    const tt = _v2.copy(t.pos).sub(from).dot(dir);
    if (tt > 0 && tt < wallT && t.pos.distanceTo(new V3().copy(from).addScaledVector(dir, tt)) < t.radius + 0.2) { t.hurt(BEAM_DMG, from); hitSomething = true; end.copy(from).addScaledVector(dir, tt); break; }
  }
  tracer(from, end, [8, 0.8, 0.5], 0.045, 0.14);
  tracer(from, end, [3, 0.3, 0.2], 0.12, 0.08);
  if (!hitSomething && wallT < 60) sparks(end, _v2.copy(dir).negate(), [8, 1.5, 0.6], 10, 4);
  e.springs.flX.v -= 4;
  Sfx.play('zap', panOf(e.pos), volOf(e.pos));
}
