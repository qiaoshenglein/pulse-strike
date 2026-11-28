// 联网测试机器人（M5c）：在地图上走动；看见敌人就转过去开枪（左右横移），隔一段时间放技能，充能满了放终极；
// 有队友倒地就跑过去按住 E 扶；白鹭看到受伤的队友就切纽带去治。
// 只设置键盘输入、视角、开火键（和真人一样走预测 + 发指令 + 报告命中），用来测同步：npm run nettest 会开几个这样的浏览器页面
import { V3, wrapAngle, rand, clamp, type Vec3 } from '../core/util';
import { player, input, game } from '../game/state';
import { sim } from '../core/simclock';
import { findPath, cellOf, nearestFree, NAV } from '../world/nav';
import { enemies, type Enemy } from '../enemies/manager';
import { canSee } from '../enemies/common';
import { actors, chestOf, targetable, type Actor } from '../game/actors';
import { ws, W, switchTo, loadout, RT } from '../weapons/system';
import { abil, useMobility, tacticalDown, tacticalUp, useUlt, canUseUlt } from '../heroes/abilities';
import { net } from './state';
import { remotes } from '../heroes/control/remote';

const B = {
  on: false, path: [] as Vec3[], goalT: 0, idleT: 0, jumpT: 3, stuckT: 0, last: new V3(), legs: 0, jumps: 0,
  target: null as Enemy | null, pvpTarget: null as Actor | null, thinkT: 0, strafe: 1, strafeT: 1.5, mobT: 4 + rand() * 4, tacT: 3 + rand() * 3, shieldT: 0, ultT: 2,
  heal: null as Actor | null, rescue: null as Actor | null,
  casts: { mob: 0, tac: 0, ult: 0 } as Record<string, number>, aimErr: 0,
};
export const botStats = () => ({ legs: B.legs, jumps: B.jumps, shots: game.shots, casts: { ...B.casts }, target: !!B.target || !!B.pvpTarget });

const _eye = new V3(), _v = new V3(), _to = new V3();
const eye = () => _eye.set(player.pos.x, player.pos.y + player.eye, player.pos.z);
const isMe = (a: Actor) => a === (player as unknown as Actor);

function pickGoal(near?: Vec3) {
  for (let k = 0; k < 12; k++) {
    let gx: number, gz: number;
    if (near) { gx = near.x; gz = near.z; }
    else { const a = rand() * Math.PI * 2, r = 6 + rand() * 19; gx = player.pos.x + Math.cos(a) * r; gz = player.pos.z + Math.sin(a) * r; }
    const c = nearestFree(...(cellOf(gx, gz) as [number, number]));
    const goal = new V3(c[0] - NAV.ox + 0.5, player.pos.y, c[1] - NAV.oz + 0.5);
    const p = findPath(player.pos, goal, 8000);
    if (p.length || near) { B.path = p; B.goalT = near ? 4 : 20; if (!near) B.legs++; return; }
  }
  B.path = []; B.idleT = 1;
}
function pickEnemy(): Enemy | null {
  eye(); let best: Enemy | null = null, bd = 40;
  for (const e of enemies) {
    if (!e.alive || e.hidden) continue;
    e.aimPoint(_v); const d = _v.distanceTo(_eye);
    if (d < bd && canSee(_eye, _v)) { bd = d; best = e; }
  }
  return best;
}
/** PVP：在其他真人玩家里找一个最近的、看得见的当目标（remotes[] 只装着"别的玩家"，不含自己） */
function pickPvpTarget(): Actor | null {
  eye(); let best: Actor | null = null, bd = 60;
  for (const a of remotes) {
    if (!targetable(a)) continue;
    chestOf(a, _v); const d = _v.distanceTo(_eye);
    if (d < bd && canSee(_eye, _v)) { bd = d; best = a; }
  }
  return best;
}
/** 目标的瞄准点：敌人用 aimPoint（躬干中心），真人用 chestOf（统一的胸口高度） */
function hasAimPoint(t: Enemy | Actor): t is Enemy { return typeof (t as Enemy).aimPoint === 'function'; }
function aimPointOf(t: Enemy | Actor, out: Vec3): Vec3 { return hasAimPoint(t) ? t.aimPoint(out) : chestOf(t as Actor, out); }
/** 视角平滑转向 p（带一点瞄准误差）；返回和目标方向的夹角 */
function aimAt(p: Vec3, dt: number) {
  _to.copy(p).sub(eye());
  const want = Math.atan2(-_to.x, -_to.z), pitch = Math.atan2(_to.y, Math.hypot(_to.x, _to.z));
  player.yaw = wrapAngle(player.yaw + wrapAngle(want + B.aimErr - player.yaw) * Math.min(1, dt * 10));
  player.pitch = clamp(player.pitch + (pitch - player.pitch) * Math.min(1, dt * 10), -1.4, 1.4);
  return Math.abs(wrapAngle(want - player.yaw)) + Math.abs(pitch - player.pitch);
}
const teammates = () => actors.filter(a => !isMe(a) && a.active && !a.spectating);
function walkPath(dt: number) {
  const k = input.keys;
  while (B.path.length && Math.hypot(B.path[0].x - player.pos.x, B.path[0].z - player.pos.z) < 0.7) B.path.shift();
  const wp = B.path[0]; if (!wp) return false;
  const want = Math.atan2(-(wp.x - player.pos.x), -(wp.z - player.pos.z));   // 玩家约定：yaw = 0 朝 -Z
  player.yaw = wrapAngle(player.yaw + wrapAngle(want - player.yaw) * Math.min(1, dt * 8)); player.pitch *= 0.9;
  k.KeyW = true;
  return true;
}
function release() { const k = input.keys; k.KeyW = k.KeyA = k.KeyS = k.KeyD = k.KeyE = false; ws.firing = false; }

function step(dt: number) {
  if (game.mode !== 'play') return;
  const k = input.keys; release();
  if (player.downed || player.spectating) { if (abil.tacHeld) tacticalUp(); return; }
  B.thinkT -= dt;
  if (B.thinkT <= 0) {
    B.thinkT = 0.3; B.aimErr = (rand() - 0.5) * 0.03;
    if (net.pvp) {
      // PVP：目标是其他真人玩家（没有 AI 敌人，enemies[] 恒为空）
      if (!B.pvpTarget || !targetable(B.pvpTarget)) B.pvpTarget = pickPvpTarget();
      else { chestOf(B.pvpTarget, _v); if (!canSee(eye(), _v)) B.pvpTarget = pickPvpTarget(); }
    } else {
      if (!B.target || !B.target.alive) B.target = pickEnemy();
      else { B.target.aimPoint(_v); if (!canSee(eye(), _v)) B.target = pickEnemy(); }
    }
    // 扶人：12 米内倒地的真人队友（PVP 里没有"队友"概念，跳过，否则会跑去扶对手）
    B.rescue = net.pvp ? null : (teammates().find(a => a.kind !== 'ai' && a.downed && a.pos.distanceTo(player.pos) < 25) || null);
    // 白鹭治人：16 米内、看得见、生命不到 85% 的队友（PVP 跳过，不治疗对手）
    B.heal = null;
    if (!net.pvp && abil.hero.id === 'egret') { let low = 0.85; for (const a of teammates()) { const f = a.downed ? 0 : a.hp / Math.max(1, a.maxHp); if (f < low && a.pos.distanceTo(player.pos) < 16 && canSee(eye(), chestOf(a, _v))) { low = f; B.heal = a; } } }
  }
  // ---- 技能 ----
  B.mobT -= dt; B.tacT -= dt; B.ultT -= dt; if (B.shieldT > 0) { B.shieldT -= dt; if (B.shieldT <= 0) tacticalUp(); }
  const id = abil.hero.id;
  const tg: Enemy | Actor | null = net.pvp ? B.pvpTarget : (B.target && B.target.alive ? B.target : null);
  const tgDist = tg ? aimPointOf(tg, _v).distanceTo(eye()) : 1e9;
  if (B.mobT <= 0) {
    const want = id === 'anvil' ? !!tg && tgDist < 9 : true;   // 铁砧：敌人在 9 米内才盾冲；渡鸦的钩索打不到墙会失败，过一会儿再试
    if (want && useMobility()) { B.casts.mob++; B.mobT = 9 + rand() * 4; } else B.mobT = 1.5;
  }
  if (B.tacT <= 0) {
    let ok = false;
    if (id === 'spark') { if (tg && tgDist < 22) { aimAt(aimPointOf(tg, _v), 1); ok = tacticalDown(); } }
    else if (id === 'anvil') { if (tg) { ok = tacticalDown(); if (ok) B.shieldT = 2.5; } }
    else if (id === 'egret') { if (!net.pvp) { const t = teammates().find(a => a.pos.distanceTo(player.pos) < 25); if (t) aimAt(chestOf(t, _v), 1); } ok = tacticalDown(); }
    else ok = tacticalDown();   // 渡鸦：治疗信标
    if (ok) { B.casts.tac++; B.tacT = id === 'anvil' ? 8 : 16 + rand() * 4; } else B.tacT = 2;
  }
  if (B.ultT <= 0) {
    B.ultT = 1;
    const want = id === 'egret' ? !net.pvp : !!tg;   // 白鹭的"复苏"在 PVP 里没有倒地队友可用，不白放
    if (want && canUseUlt()) { if (id === 'spark' && tg) aimAt(aimPointOf(tg, _v), 1); if (useUlt()) { B.casts.ult++; B.ultT = 6; } }
  }
  // ---- 扶人优先 ----
  if (B.rescue && B.rescue.downed) {
    const d = Math.hypot(B.rescue.pos.x - player.pos.x, B.rescue.pos.z - player.pos.z);
    if (d < 1.8) { k.KeyE = true; return; }
    if (!B.path.length || B.goalT <= 0) pickGoal(B.rescue.pos); B.goalT -= dt;
    walkPath(dt); return;
  }
  // ---- 白鹭：纽带治人 ----
  const tetherSlot = loadout.slots.findIndex(i => RT[i].def.kind === 'beam');
  if (id === 'egret' && tetherSlot >= 0) {
    if (B.heal) {
      if (W().def.kind !== 'beam') switchTo(tetherSlot);
      aimAt(chestOf(B.heal, _v), dt); ws.firing = W().def.kind === 'beam';
      if (B.heal.pos.distanceTo(player.pos) > 12) k.KeyW = true;
      return;
    }
    if (W().def.kind === 'beam' && ws.switchT < 0) switchTo(tetherSlot === 0 ? 1 : 0);
  }
  // ---- 打目标（敌人或 PVP 里的对手）：转过去开枪，左右横移，太远靠近、太近后退 ----
  if (tg) {
    const off = aimAt(aimPointOf(tg, _v), dt);
    const def = W().def;
    const aligned = off < 0.12;
    ws.firing = aligned && !abil.tacHeld && (def.auto || !ws.triggerHeld);
    B.strafeT -= dt; if (B.strafeT <= 0) { B.strafeT = 1.2 + rand() * 1.5; B.strafe *= -1; }
    if (B.strafe > 0) k.KeyD = true; else k.KeyA = true;
    if (tgDist > 20) k.KeyW = true; else if (tgDist < 6) k.KeyS = true;
    return;
  }
  // ---- 没事做：在地图上乱走 ----
  if (B.idleT > 0) { B.idleT -= dt; return; }
  B.goalT -= dt;
  if (!B.path.length || B.goalT <= 0) { if (rand() < 0.15) { B.idleT = 0.6 + rand(); B.path = []; return; } pickGoal(); return; }
  walkPath(dt);
  B.jumpT -= dt; if (B.jumpT <= 0) { B.jumpT = 3 + rand() * 5; input.jumpReq = true; B.jumps++; }
  // 卡住：2 秒挪不到 0.4 米就换个目标
  B.stuckT += dt; if (B.stuckT > 2) { if (player.pos.distanceTo(B.last) < 0.4) B.path = []; B.last.copy(player.pos); B.stuckT = 0; }
}
export function startBot() { if (B.on) return; B.on = true; sim.before = step; console.info('[net] 测试机器人开始：走动、开枪、放技能'); }
export function stopBot() { if (!B.on) return; B.on = false; if (sim.before === step) sim.before = null; release(); if (abil.tacHeld) tacticalUp(); }
