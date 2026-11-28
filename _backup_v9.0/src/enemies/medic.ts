// 维修无人机：没有攻击力，但会躲在同伴身后，用黄绿色光束给受伤的敌人回血（每秒 45），并给盾兵的护盾充能
// 玩家靠近时会逃开。优先击落它；光束本身就是它位置的指示
import * as THREE from 'three';
import { V3, rand, damp, clamp, type Vec3 } from '../core/util';
import { scene } from '../core/render';
import { Sfx } from '../core/audio';
import { player, hooks } from '../game/state';
import { panOf, volOf } from '../game/player';
import { emit } from '../fx/effects';
import { canSee, turnToward } from './common';
import { mapRef, enemies } from './registry';
import { pushOut } from './drone';
import type { Enemy, EnemyType } from './enemy';

const HEAL = 45, SHIELD_REGEN = 70, SHIELD_MAX = 400, RANGE = 11;
const _v = new V3(), _d = new V3(), _goal = new V3(), _em = new V3(), _tp = new V3();
const beamGeo = new THREE.BoxGeometry(1, 1, 1); beamGeo.translate(0, 0, 0.5);

function emitter(e: Enemy, out: Vec3) { e.g.updateMatrixWorld(true); return e.parts.body.localToWorld(out.set(0, -0.255, 0.1)); }
function needs(o: Enemy) {
  if (!o.alive || o.type.boss || o.type.id === 'medic' || o.type.id === 'crawler') return 0;
  let n = 1 - o.hp / o.maxHp;
  const sh = o.ai.sh; if (sh && sh.down <= 0) n += (1 - sh.hp / SHIELD_MAX) * 0.6;
  return n;
}
function pickPatient(e: Enemy) {
  let best: Enemy | null = null, bs = 0.04;
  for (const o of enemies) {
    const n = needs(o); if (n <= 0) continue;
    const d = o.pos.distanceTo(e.pos); if (d > 45) continue;
    const s = n - d * 0.004 + (o === e.ai.patient ? 0.1 : 0);
    if (s > bs) { bs = s; best = o; }
  }
  return best;
}
/** 没有伤员时跟着最近的同伴 */
function nearestBuddy(e: Enemy) {
  let best: Enemy | null = null, bd = 1e9;
  for (const o of enemies) if (o.alive && o !== e && o.type.id !== 'medic' && !o.type.flying) { const d = o.pos.distanceTo(e.pos); if (d < bd) { bd = d; best = o; } }
  return best;
}

export const MEDIC: EnemyType = {
  id: 'medic', name: '维修无人机', model: 'medic', hp: 110, flying: true,
  colors: { paint: 0xeeeae2, accent: 0xf2c21b, dark: 0x2c3038, metal: 0xa0a8b2 }, glow: 0xff5a2a, visor: 0xff3020, outline: 0xc4161c,
  hierarchy: { body: '', ring: 'body' },
  hits: [{ g: 'body', c: [0, 0, 0], r: 0.38 }, { g: 'body', c: [0, 0, 0.28], r: 0.13, head: true }],
  build(e) {
    e.mats.core.emissive.setHex(0xc8ff3a);
    const beam = new THREE.Mesh(beamGeo, new THREE.MeshBasicMaterial({ color: new THREE.Color(2.2, 4.5, 0.8), transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
    beam.visible = false; beam.frustumCulled = false; scene.add(beam); (e as any).beam = beam;
  },
  spawn(e) {
    const [a0, a1] = mapRef.map!.airAlt;
    Object.assign(e.ai, { patient: null, think: 0, alt: a0 + 0.5 + rand() * Math.min(3, a1 - a0 - 1), healing: false, hum: 0, seenCall: false });
    e.yaw = rand() * 6.28;
  },
  update(e, dt) {
    const A = e.ai, now = performance.now(), beam = (e as any).beam as THREE.Mesh;
    A.think -= dt;
    if (A.think <= 0) { A.think = 0.4; A.patient = pickPatient(e); }
    const P: Enemy | null = A.patient && A.patient.alive ? A.patient : null;
    const anchor = P || nearestBuddy(e);
    const pd = Math.hypot(player.pos.x - e.pos.x, player.pos.z - e.pos.z);
    // 目标位置：同伴身后（远离玩家的一侧）3.5m、高 3m
    if (anchor) {
      _d.set(anchor.pos.x - player.pos.x, 0, anchor.pos.z - player.pos.z); if (_d.lengthSq() < 1e-3) _d.set(1, 0, 0); _d.normalize();
      _goal.set(anchor.pos.x + _d.x * 3.5, Math.max(anchor.pos.y + 3, A.alt * 0.6), anchor.pos.z + _d.z * 3.5);
    } else { _d.set(e.pos.x - player.pos.x, 0, e.pos.z - player.pos.z).normalize(); _goal.set(player.pos.x + _d.x * 22, A.alt, player.pos.z + _d.z * 22); }
    // 玩家靠近：逃开
    if (pd < 9) { _d.set(e.pos.x - player.pos.x, 0, e.pos.z - player.pos.z).normalize(); _goal.set(e.pos.x + _d.x * 8, A.alt, e.pos.z + _d.z * 8); }
    _v.copy(_goal).sub(e.pos); const dl = _v.length(), speed = pd < 9 ? 6.5 : 4.5;
    if (dl > 0.01) _v.multiplyScalar(Math.min(1, dl / 3) * speed / dl);
    e.vel.x = damp(e.vel.x, _v.x, 2.4, dt); e.vel.y = damp(e.vel.y, _v.y, 2.4, dt); e.vel.z = damp(e.vel.z, _v.z, 2.4, dt);
    e.pos.addScaledVector(e.vel, dt);
    const map = mapRef.map!, cx = map.bounds.cx ?? 0, cz = map.bounds.cz ?? 0; e.pos.x = clamp(e.pos.x, cx - map.bounds.x, cx + map.bounds.x); e.pos.z = clamp(e.pos.z, cz - map.bounds.z, cz + map.bounds.z); e.pos.y = clamp(e.pos.y, map.airAlt[0], map.airAlt[1]);
    pushOut(e.pos, 0.55);
    // 治疗光束
    A.healing = false;
    if (P) {
      P.aimPoint(_tp); emitter(e, _em);
      const L = _em.distanceTo(_tp);
      if (L < RANGE && canSee(_em, _tp)) {
        A.healing = true; A.lastSeen = now; P.ai.lastSeen = now;
        P.hp = Math.min(P.maxHp, P.hp + HEAL * dt);
        const sh = P.ai.sh; if (sh && sh.down <= 0) sh.hp = Math.min(SHIELD_MAX, sh.hp + SHIELD_REGEN * dt);
        _d.copy(_tp).sub(_em).normalize();
        beam.visible = true; beam.position.copy(_em); beam.lookAt(_v.copy(_em).add(_d));
        const w = 0.035 + Math.sin(now * 0.02) * 0.01; beam.scale.set(w, w, L);
        if (rand() < dt * 30) emit(_v.set(_tp.x + (rand() - .5) * 0.8, _tp.y + (rand() - .5) * 0.9, _tp.z + (rand() - .5) * 0.8), _d.set(0, 1.2, 0), 0.5, 0.12, 0, [1.5, 4, 0.6], 0, 1);
      }
    }
    if (!A.healing) beam.visible = false;
    if (pd < 30) A.lastSeen = now;
    if (!A.seenCall && pd < 32) { A.seenCall = true; hooks.callout('medic'); }
    A.hum -= dt; if (A.healing && A.hum <= 0) { A.hum = 0.9; Sfx.play('heal', panOf(e.pos), volOf(e.pos) * 0.25); }
    // 朝向与动画
    const look = P ? Math.atan2(P.pos.x - e.pos.x, P.pos.z - e.pos.z) : Math.atan2(player.pos.x - e.pos.x, player.pos.z - e.pos.z);
    turnToward(e, look, 3, dt);
    e.bob += dt * 2;
    _v.copy(e.vel).applyAxisAngle(new V3(0, 1, 0), -e.yaw);
    e.g.position.set(e.pos.x, e.pos.y + Math.sin(e.bob * 1.5) * 0.1, e.pos.z);
    e.g.rotation.set(clamp(_v.z * 0.06, -0.35, 0.35) + e.springs.flX.x, e.yaw, clamp(-_v.x * 0.08, -0.4, 0.4) + e.springs.flZ.x);
    e.parts.ring.rotation.y += dt * (A.healing ? 9 : 2.5);
    e.mats.core.emissiveIntensity = A.healing ? 6 + Math.sin(now * 0.02) * 2 : 3;
    e.mats.glow.emissiveIntensity = 3 + e.flash * 6;
  },
  onKill(e) { ((e as any).beam as THREE.Mesh).visible = false; if (e.dying) Sfx.play('droneDown', panOf(e.pos), volOf(e.pos)); },
};
