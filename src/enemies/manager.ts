// 敌人管理：对象池、出生、每帧更新、命中判定（判定球随骨骼动画移动 + 护盾）、伤害、击毁解体
import { V3, clamp, rand, type Vec3 } from '../core/util';
import { scene } from '../core/render';
import { Sfx } from '../core/audio';
import { player, game, hooks, addUlt, buffs, type DamageSource } from '../game/state';
import { panOf, volOf } from '../game/player';
import { emit, sparks, explosion } from '../fx/effects';
import { raySphere } from '../world/physics';
import type { EnemyId } from '../world/mapdef';
import { Enemy, type EnemyType } from './enemy';
import { GUARD } from './guard';
import { SHIELD } from './shield';
import { DRONE } from './drone';
import { ICEBREAKER } from './icebreaker';
import { spawnRef, mgrRef } from './registry';
import { MORTAR } from './mortar';
import { CRAWLER } from './crawler';
import { MEDIC } from './medic';
import { PHANTOM } from './phantom';
import { ROCKET } from './rocket';
import { SOVEREIGN, PYLON } from './sovereign';
import { BRUTE } from './brute';
import { SWARM } from './swarm';
import { SENTRY } from './sentry';
import { enemies, enemyNet, killInfo } from './registry';
import { net } from '../net/state';
export { enemies };

export const TYPES: Record<EnemyId, EnemyType> = { guard: GUARD, shield: SHIELD, drone: DRONE, icebreaker: ICEBREAKER, mortar: MORTAR, crawler: CRAWLER, medic: MEDIC, phantom: PHANTOM, rocket: ROCKET, sovereign: SOVEREIGN, pylon: PYLON, brute: BRUTE, swarm: SWARM, sentry: SENTRY };

// 联网客户端：Boss 呼叫增援之类的本地生成不算数（敌人只按服务器快照生成）
spawnRef.fn = (id, at) => (net.role === 'client' && !net.applying ? null as any : spawnEnemy(id, at));
export function spawnEnemy(id: EnemyId, at: Vec3) {
  let e = enemies.find(x => x.type.id === id && !x.alive && !x.dying);
  if (!e) { e = new Enemy(TYPES[id]); enemies.push(e); }
  e.spawn(at);
  hooks.intel(id);
  for (let k = 0; k < 20; k++) emit(new V3(at.x, at.y + (e.type.flying ? 0 : 1) + rand() * 1.4, at.z), new V3(rand() - 0.5, rand() * 2, rand() - 0.5), 0.6, 0.25, 0, [4, 1.4, 0.6], -2, 1);
  return e;
}
/** 预先创建对象池，避免战斗中首次出生时卡顿 */
export function warmPool(counts: Partial<Record<EnemyId, number>>) {
  for (const id in counts) for (let i = enemies.filter(e => e.type.id === id).length; i < (counts as any)[id]; i++) enemies.push(new Enemy(TYPES[id as EnemyId]));
}
export const aliveCount = () => { let n = 0; for (const e of enemies) if (e.alive) n++; return n; };
export function resetEnemies() {
  for (const e of enemies) { e.alive = false; e.dying = 0; e.g.visible = false; e.reassemble(); e.type.onKill?.(e); }
}

const _c = new V3(), _v = new V3();
export function updateEnemies(dt: number) {
  for (const e of enemies) {
    if (e.dying) { updateWreck(e, dt); continue; }
    if (!e.alive) continue;
    enemyNet.pre?.(e);   // 联网客户端：位置 / 朝向先设成服务器快照的插值
    e.spawnT = Math.max(0, e.spawnT - dt);
    e.flash = Math.max(0, e.flash - dt * 7); e.mats.paint.emissiveIntensity = e.flash * 1.2;
    e.outline.uniforms.uW.value = clamp(e.pos.distanceTo(player.pos) * 0.0032, 0.012, 0.075);   // 描边约 1.5 像素宽
    // EMP 瘫痪：AI 停转，机身抖动，面罩闪烁
    if (e.stunT > 0) {
      e.stunT -= dt;
      e.g.position.set(e.pos.x + (rand() - 0.5) * 0.04, e.pos.y + (e.type.flying ? -0.3 * Math.min(1, e.stunT) : 0), e.pos.z + (rand() - 0.5) * 0.04);
      e.mats.visor.emissiveIntensity = rand() < 0.3 ? 6 : 0.3; e.mats.glow.emissiveIntensity = 0.4;
      if (rand() < dt * 12) emit(_c.set(e.pos.x + (rand() - .5), e.pos.y + (e.type.flying ? 0 : 1 + rand()), e.pos.z + (rand() - .5)), _v.set(0, 0.5, 0), 0.25, 0.08, 0, [1.5, 4, 6]);
      enemyNet.post?.(e);
      e.g.updateMatrixWorld(true);
      continue;
    }
    e.type.update(e, dt);
    enemyNet.post?.(e);   // 联网客户端：AI 这一步的移动不算数，拉回服务器的位置（动画保留）
    e.g.scale.setScalar((e.type.scale ?? 1) * (e.spawnT > 0 ? Math.max(0, 1 - e.spawnT * 1.2) : 1));
    e.g.updateMatrixWorld(true);
  }
}

export interface RayHit { e: Enemy; t: number; shield: boolean; head: boolean; mul: number }
const pool: RayHit[] = Array.from({ length: 32 }, () => ({ e: null as any, t: 0, shield: false, head: false, mul: 1 }));
/** 射线对所有敌人求交，结果按距离排序写入 out；每个敌人只保留最近的命中（护盾或判定球） */
export function raycastEnemies(o: Vec3, d: Vec3, maxT: number, out: RayHit[]) {
  out.length = 0; let n = 0;
  for (const e of enemies) {
    if (!e.alive) continue;
    // 粗筛：敌人中心到射线的距离
    e.aimPoint(_c); const tc = _v.copy(_c).sub(o).dot(d);
    const cr = e.type.cullR ?? 3;
    if (tc < -cr || tc > maxT + cr) continue;
    if (_v.copy(o).addScaledVector(d, tc).distanceTo(_c) > cr) continue;
    let best = maxT, head = false, mul = 1, shield = false;
    if (e.type.rayShield) { const ts = e.type.rayShield(e, o, d, best); if (ts > 0 && ts < best) { best = ts; shield = true; } }
    for (const h of e.hits) {
      e.parts[h.g].localToWorld(_c.copy(h.local));
      const t = raySphere(o, d, _c, h.r * e.g.scale.x);
      if (t > 0 && t < best) { best = t; shield = false; head = !!h.head; mul = h.head ? 2 : (h.crit || 1); }
    }
    if (best < maxT && n < pool.length) { const r = pool[n++]; r.e = e; r.t = best; r.shield = shield; r.head = head; r.mul = mul; out.push(r); }
  }
  out.sort((a, b) => a.t - b.t);
  return out;
}

/** 造成伤害；返回是否击毁 */
export function damageEnemy(e: Enemy, dmg: number, crit: boolean, p: Vec3, dir: Vec3, source: DamageSource) {
  if (!e.alive) return false;
  if (net.role === 'client') { e.flash = 1; return false; }   // 联网客户端：只闪一下，扣血和击毁以服务器为准（M5c 起把命中报告给服务器）
  if (crit && source !== 'self' && performance.now() < buffs.weakUntil) dmg *= buffs.weakMul;   // 解析：全队打弱点加成
  e.hp -= dmg; e.flash = 1; e.lastHitDir.copy(dir); e.ai.lastSeen = performance.now();
  if (source === 'player') { addUlt(dmg); game.dmgDealt += dmg; }
  // 受击晃动：命中方向转到敌人局部坐标
  _v.copy(dir).applyAxisAngle(new V3(0, 1, 0), -e.yaw);
  const imp = (crit ? 7 : 4) * Math.min(dmg / 20, 2.5);
  e.springs.flX.v += _v.z * imp; e.springs.flZ.v -= _v.x * imp;
  sparks(p, _v.copy(dir).negate(), crit ? [8, 2, 1] : [6, 4, 2], crit ? 14 : 8, 4);
  e.type.onHit?.(e, dmg, crit, dir, p);
  if (e.hp <= 0) { killEnemy(e, crit, source); return true; }
  return false;
}

/** 联网客户端：服务器说这个敌人没了 —— 播放解体，但不计击杀、不发击杀信息（M5c 起由服务器的事件决定） */
export function killEnemyNet(e: Enemy) { if (e.alive) killEnemy(e, false, 'self', true); }
function killEnemy(e: Enemy, crit: boolean, source: DamageSource, quiet = false) {
  e.alive = false; e.dying = 0.0001;
  if (!quiet) { game.kills++; if (source === 'turret') game.turretKills++; if (source === 'ally') game.allyKills++; }
  e.aimPoint(_c); const c = _c.clone(); explosion(c);
  // 解体：把各部件从层级中取出放到世界空间，各给一个外抛速度和自旋
  e.g.updateMatrixWorld(true);
  for (const k in e.parts) {
    const part = e.parts[k]; scene.attach(part);
    const w = e.wreck[k]; part.getWorldPosition(_v); _v.sub(c); _v.y = Math.max(_v.y, 0.2);
    w.v.copy(_v).normalize().multiplyScalar(k === 'base' ? 1.5 : 4 + rand() * 3); w.v.y += k === 'head' ? 6.5 : k === 'base' ? 1 : 3.5;
    if (e.type.flying) w.v.y -= 3;
    w.v.addScaledVector(e.lastHitDir, 2.5);
    w.w.set((rand() - .5) * 10, (rand() - .5) * 10, (rand() - .5) * 10);
  }
  e.mats.visor.emissiveIntensity = 0; e.mats.glow.emissiveIntensity = 0.3; e.mats.core.emissiveIntensity = 0; e.mats.paint.emissiveIntensity = 0;
  for (const h of e.hulls) h.visible = false;
  e.type.onKill?.(e);
  Sfx.play('boom', panOf(e.pos), volOf(e.pos));
  if (quiet) return;
  if (net.role !== 'client') setTimeout(() => Sfx.play('kill'), 60);   // 联网客户端：击杀音效等服务器的击杀事件
  killInfo.nid = e.nid;
  hooks.onEnemyKilled(e.type.name, crit, source);
}
/** 非战斗状态（结算画面等）只更新残骸 */
export function updateWrecks(dt: number) { for (const e of enemies) if (e.dying) updateWreck(e, dt); }
function updateWreck(e: Enemy, dt: number) {
  e.dying += dt;
  for (const k in e.parts) {
    const part = e.parts[k], w = e.wreck[k];
    w.v.y -= 18 * dt; part.position.addScaledVector(w.v, dt);
    part.rotation.x += w.w.x * dt; part.rotation.y += w.w.y * dt; part.rotation.z += w.w.z * dt;
    if (part.position.y < 0.15) { part.position.y = 0.15; w.v.y *= -0.3; w.v.x *= 0.6; w.v.z *= 0.6; w.w.multiplyScalar(0.6); }
    if (e.dying > 2.6) part.scale.setScalar(Math.max(0.001, 1 - (e.dying - 2.6) * 2.5));
    if (e.dying < 1.6 && rand() < dt * 14) emit(part.position, _v.set((rand() - .5) * .5, 1 + rand(), (rand() - .5) * .5), 0.9, 0.35, 0.9, [0.5, 0.45, 0.42], -0.5, 1.2);   // 冒烟
  }
  if (e.dying > 3.0) { e.dying = 0; e.g.visible = false; for (const k in e.parts) e.parts[k].visible = false; }
}
/** 范围伤害（炮台落地冲击、重型脉冲） */
export function radialDamage(p: Vec3, radius: number, dmg: number, source: DamageSource) {
  for (const e of enemies) {
    if (!e.alive) continue;
    e.aimPoint(_c); const d = _c.distanceTo(p);
    if (d < radius) damageEnemy(e, dmg * (1 - 0.5 * d / radius), false, _c, _v.copy(_c).sub(p).normalize(), source);
  }
}
export type { Enemy };
mgrRef.radial = radialDamage; mgrRef.damage = damageEnemy;
