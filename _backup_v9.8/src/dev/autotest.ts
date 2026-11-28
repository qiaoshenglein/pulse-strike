// 自动测试员：在真实游戏里自动打战役，用的就是游戏本身的代码（物理、AI、任务运行器、流式加载都不替换）
//   读任务目标 → 寻路过去（需要上高处时走预设的楼梯路线）→ 交战 → 按住互动键 → 倒地等救 / 失败读档重试 → 下一章
//   统计：每章 / 每步的游戏时长、读档、倒地、承伤、击杀、命中率、卡住次数、协助（超时后的传送或清怪）、流式加载耗时、运行错误
//
// 启动方式
//   浏览器：地址后面加 ?autotest=4（多章用逗号：?autotest=1,2,3,4），可选参数：
//     &speed=8       加速倍数（每帧最多跑几步模拟，默认 6；1 = 正常速度，适合在旁边看）
//     &mode=human    human：有反应时间、转身速度上限和瞄准误差（默认）；ideal：瞬间瞄准，用来测「理论最快」
//     &diff=normal   难度：easy / normal / hard
//     &render=0      不渲染画面（只每 30 帧画一次），无头测试更快
//     &mute=0        保留声音（默认静音）
//     &dialogue=1    正常播放台词（默认跳过台词）
//     &hero=anvil    用哪个英雄：spark（默认）/ anvil / raven（不受章节限制；没选的英雄由 AI 补位）
//   控制台：__pulse.autotest({ chapters: [4], speed: 8, hero: 'anvil' })
//   命令行：npm run autotest -- --chapters 4（tools/autotest.mjs：启动开发服务器 + 无头 Edge / Chrome，跑完写报告）
// 注意：测试会临时解锁全部章节、改难度，结束后还原；运行期间别切到别的标签页（浏览器会暂停后台页面的动画帧）
import { V3, clamp, wrapAngle, type Vec3 } from '../core/util';
import { Sfx } from '../core/audio';
import { sim, realNow } from '../core/simclock';
import { player, game, input, hooks } from '../game/state';
import { currentMap } from '../game/maploader';
import { returnToMenu, resumeGame } from '../game/flow';
import { stopSpawns } from '../game/spawner';
import { lock } from '../ui/input';
import { ws, W, startReload } from '../weapons/system';
import { enemies, damageEnemy, type Enemy } from '../enemies/manager';
import { canSee, liveShells } from '../enemies/common';
import { lockOnPlayer } from '../enemies/drone';
import { canUseUlt, useUlt, useMobility, tacticalDown, tacticalUp, abil } from '../heroes/abilities';
import { selected } from '../game/flow';
import { HEROES, type HeroId } from '../heroes/defs';
import { loadout, RT, switchTo } from '../weapons/system';
import { findPath } from '../world/nav';
import { mates } from '../allies/mates';
import { mirror, stopMirror, remotes, remoteStats, resetRemoteStats } from '../heroes/control/remote';
import { partySize, actors } from '../game/actors';
import { beam } from '../weapons/beam';
import { startChapter, retryFromCheckpoint, runnerState as R, objInfo } from '../campaign/runner';
import { CHAPTERS } from '../campaign/chapters';
import { campaign, saveProgress, type Difficulty } from '../campaign/state';
import { skipLine, dialogueBusy } from '../campaign/dialogue';
import { cine, skipCutscene } from '../campaign/cutscene';

export interface AutotestOpts {
  chapters: number[]; speed: number; mode: 'human' | 'ideal'; difficulty: Difficulty;
  render: boolean; mute: boolean; skipDialogue: boolean;
  maxMinutes: number;    // 每章游戏时间上限（分钟），超时记为 timeout
  stepTimeout: number;   // 同一步超过这么多游戏秒：协助一次（传送到目标 / 清掉剩余敌人），并记下来
  maxRetries: number;    // 每章最多读档次数，超过记为 fail
  hero: HeroId;          // 测试用的英雄
  mirror: boolean;       // 打开镜像分身（M4：测 2 人缩放、倒地 / 扶起 / 观战规则）
}
const DEF: AutotestOpts = { chapters: [1, 2, 3, 4, 5], speed: 6, mode: 'human', difficulty: 'normal', render: true, mute: true, skipDialogue: true, maxMinutes: 60, stepTimeout: 300, maxRetries: 8, hero: 'spark', mirror: false };

export function parseParams(q: URLSearchParams): Partial<AutotestOpts> {
  const o: Partial<AutotestOpts> = {};
  const ch = q.get('autotest'); if (ch) o.chapters = ch.split(',').map(Number).filter(n => n >= 1);
  if (q.has('speed')) o.speed = clamp(Number(q.get('speed')) || 6, 1, 40);
  if (q.get('mode') === 'ideal' || q.get('mode') === 'human') o.mode = q.get('mode') as AutotestOpts['mode'];
  const d = q.get('diff'); if (d === 'easy' || d === 'normal' || d === 'hard') o.difficulty = d;
  if (q.get('render') === '0') o.render = false;
  if (q.get('mute') === '0') o.mute = false;
  if (q.get('dialogue') === '1') o.skipDialogue = false;
  if (q.has('maxMinutes')) o.maxMinutes = Number(q.get('maxMinutes')) || DEF.maxMinutes;
  const h = q.get('hero') as HeroId | null; if (h && HEROES[h]) o.hero = h;
  if (q.get('mirror') === '1') o.mirror = true;
  return o;
}

// ---------- 报告 ----------
interface StepRec { n: number; text: string; type: string; sec: number; retries: number; downs: number; dmg: number; kills: number; stuck: number; assists: string[] }
interface ChapterRec {
  n: number; title: string; result: 'win' | 'fail' | 'timeout' | 'error' | 'running'; gameSec: number; realSec: number;
  retries: number; downs: number; dmgTaken: number; kills: number; acc: number; stuck: number; assists: number;
  steps: StepRec[]; stream: null | { maxLoadMs: number; maxFrameMs: number; loads: number; unloads: number }; notes: string[];
}
export interface Report {
  started: string; finished: string; opts: AutotestOpts; chapters: ChapterRec[]; errors: string[];
  frame: { realMsP50: number; realMsP95: number; stepsPerFrame: number; gameSpeed: number };
  ok: boolean; done: boolean; markdown: string;
}
const A = { running: false, opts: DEF, report: null as Report | null, ch: null as ChapterRec | null, stepRec: null as StepRec | null, frameMs: [] as number[], stepsSum: 0, frames: 0, gameSec0: 0, realSec0: 0 };
(window as any).__autotest = { get done() { return !!A.report?.done; }, get report() { return A.report; }, status, stop: () => stop() };

// ---------- 高处路线：目标比玩家高 2.5m 以上时，先寻路到楼梯脚，再沿这些点直走上去（已在离线物理模拟里验证过） ----------
type Route = { top: number; foot: [number, number]; pts: [number, number][] };
const L3_WEST: Route = { top: 18, foot: [108, -380], pts: [[114.6, -380], [122, -380], [124, -372], [132, -358], [150, -353.5], [150, -360.8], [150, -364], [138, -372], [133, -380], [139.5, -380], [146, -380], [150, -382]] };
const L3_EAST: Route = { top: 18, foot: [192, -380], pts: [[185.4, -380], [178, -380], [176, -392], [150, -406.5], [150, -399.2], [150, -396], [163, -386], [167.4, -380], [160.5, -380], [152, -380]] };
const CLIMBS: Record<string, Route[]> = { skyline: [L3_WEST, L3_EAST], skywayCD: [L3_WEST, L3_EAST] };

// ---------- 机器人状态 ----------
const S = {
  path: [] as Vec3[], pathT: 0, pathGoal: new V3(1e9, 0, 0),
  lastP: new V3(), moveT: 0, stuckN: 0, sideT: 0, side: 1,
  tgt: null as Enemy | null, thinkT: 0, react: 0, noiseT: 0, nx: 0, ny: 0, fireT: 0, pauseT: 0,
  strafe: 1, strafeT: 0, retreatT: 0, jumpCd: 0,
  climb: null as null | { r: Route; i: number; maxY: number },
  zone: null as null | { c: Vec3; r: number },
  downWas: false, stompHandled: null as unknown, shieldT: 0, healT: 0,   // 已经跳过的那一次跺地（破冰者每次跺地会换一个新的 A.hit 集合，用它区分）
};
const _eye = new V3(), _a = new V3(), _w = new V3(), _t = new V3(), _lock = { active: false, from: new V3(), k: 0, kind: '' as string | undefined };
const human = () => A.opts.mode === 'human';
const hyp = (a: { x: number; z: number }, b: { x: number; z: number }) => Math.hypot(a.x - b.x, a.z - b.z);
/** 英雄技能（简单规则）：火花 EMP 扔向 3 个以上聚在一起的敌人；铁砧被锁定或承伤时举盾，残血时开穹顶；渡鸦残血放信标 */
function heroSkills(threat: Enemy | null, dt: number) {
  const id = abil.hero.id;
  const near = (r: number) => { let n = 0; for (const e of enemies) if (e.alive && e.pos.distanceTo(player.pos) < r) n++; return n; };
  if (id === 'spark' && threat && abil.tacCd <= 0 && threat.pos.distanceTo(player.pos) < 20) {
    let n = 0; for (const e of enemies) if (e.alive && e.pos.distanceTo(threat.pos) < 5) n++;
    if (n >= 3 || threat.type.id === 'shield') { tacticalDown(); tacticalUp(); }
  }
  if (id === 'anvil') {
    const hurt = performance.now() - player.lastHurt < 1200, locked = lockOnPlayer(_lock, enemies).active;
    if ((hurt || locked) && abil.energy > 250 && !abil.tacHeld && near(25) > 0) { tacticalDown(); S.shieldT = 1.2; }
    if (abil.tacHeld) { S.shieldT -= dt; if (S.shieldT <= 0 || abil.energy < 120) tacticalUp(); }
    if (player.hp < player.maxHp * 0.35 && near(20) >= 2 && canUseUlt()) useUlt();
  }
  if (id === 'raven' && abil.tacCd <= 0 && player.hp < player.maxHp * 0.5) { tacticalDown(); tacticalUp(); }
  if (id === 'egret') egretSkills(dt);
  void useMobility;
}
/** 白鹭：队友血量低于 75% 或倒地 → 切纽带、转身对准、按住开火（盖过 combat 的瞄准）；否则用针刺打
 *  给正在挨打的队友放纳米无人机；自己残血用推进背包脱离；15 米内有人倒地或 2 人以上残血 → 复苏 */
function egretSkills(dt: number) {
  const slotOf = (id: string) => loadout.slots.findIndex(i => RT[i].def.id === id);
  eye();
  let need: { a: any; k: number } | null = null;
  for (const a of actors) {
    if (a === (player as any) || !a.active || a.spectating) continue;
    const d = Math.hypot(a.pos.x - player.pos.x, a.pos.z - player.pos.z); if (d > 17) continue;
    const k = a.downed ? -1 : a.hp / a.maxHp; if (k >= 0.75) continue;   // AI 队友很耐打（只受 55% 伤害），阈值放宽到 75% 才测得到光束
    _t.set(a.pos.x, a.pos.y + (a.downed ? 0.55 : 1.15), a.pos.z); if (!canSee(_eye, _t)) continue;
    if (!need || k < need.k) need = { a, k };
  }
  S.healT = need ? 0.6 : Math.max(0, (S.healT || 0) - dt);   // 0.6 秒滞后：别来回切枪
  const want = S.healT > 0 ? 'tether' : 'needler', si = slotOf(want);
  if (si >= 0 && loadout.slots[si] !== ws.cur && ws.switchT < 0) switchTo(si);
  if (need) {
    const a = need.a; _t.set(a.pos.x, a.pos.y + (a.downed ? 0.55 : 1.15), a.pos.z);
    const dx = _t.x - _eye.x, dy = _t.y - _eye.y, dz = _t.z - _eye.z, hd = Math.hypot(dx, dz);
    player.yaw = Math.atan2(-dx, -dz); player.pitch = clamp(Math.atan2(dy, hd), -1.4, 1.4);
    ws.firing = W().def.kind === 'beam';
    if (abil.tacCd <= 0 && !a.downed && performance.now() - a.lastHurt < 1500) { tacticalDown(); tacticalUp(); }
  } else if (W().def.kind === 'beam') ws.firing = false;
  if (player.hp < player.maxHp * 0.35 && abil.mobCd <= 0 && performance.now() - player.lastHurt < 800) useMobility();
  if (canUseUlt()) {
    let down = 0, low = 0;
    for (const a of actors) if (a.active && !a.spectating && Math.hypot(a.pos.x - player.pos.x, a.pos.z - player.pos.z) < 14) { if (a.downed) down++; else if (a.hp < a.maxHp * 0.4) low++; }
    if (down > 0 || low >= 2) useUlt();
  }
}
function resetBot() {
  Object.assign(S, { path: [], pathT: 0, moveT: 0, stuckN: 0, sideT: 0, tgt: null, thinkT: 0, react: 0, fireT: 0, pauseT: 0, retreatT: 0, jumpCd: 0, climb: null, zone: null, downWas: false, stompHandled: null });
  S.pathGoal.set(1e9, 0, 0); S.lastP.copy(player.pos);
  release();
}
function release() { input.moveX = input.moveY = 0; input.use = false; input.jumpReq = false; ws.firing = false; ws.ads = false; }

// ---------- 每步模拟之前调用 ----------
interface Goal { p: Vec3; r: number; hunt?: Enemy; keep?: number }
function step(dt: number) {
  if (!A.running || game.mode !== 'play' || !campaign.active || !R.ch) { release(); return; }
  if (A.opts.skipDialogue && dialogueBusy()) skipLine();
  if (player.downed || player.spectating) { if (!S.downWas && A.ch) { A.ch.downs++; if (A.stepRec) A.stepRec.downs++; } S.downWas = true; release(); return; }
  S.downWas = false;
  const threat = combat(dt);
  const goal = pickGoal(threat);
  move(dt, goal, threat);
  // 互动：任务目标给出了互动提示就按住；附近有倒地的队友也按住（mates.ts 自己判断距离）
  input.use = !!objInfo.use || reviving;
  // 终极技能：Boss 在场，或者 35m 内有 3 个以上敌人（白鹭的复苏另有规则，见 egretSkills）
  if (canUseUlt() && abil.hero.id !== 'egret') {
    let n = 0, boss = false; for (const e of enemies) if (e.alive) { if (e.type.boss) boss = true; if (e.pos.distanceTo(player.pos) < 35) n++; }
    if (boss || n >= 3) useUlt();
  }
  heroSkills(threat, dt);
  // 没目标时补满弹匣
  const w = W(); if (!S.tgt && ws.reloadT < 0 && w.ammo < w.def.mag * 0.4) startReload();
}

// ---------- 交战：选目标、转身、开火 ----------
let reviving = false;
function eye() { return _eye.set(player.pos.x, player.pos.y + player.eye, player.pos.z); }
function pickEnemy(): Enemy | null {
  eye(); lockOnPlayer(_lock, enemies);
  let best: Enemy | null = null, bs = 1e9;
  for (const e of enemies) {
    if (!e.alive || e.hidden) continue;
    e.aimPoint(_a); const d = _a.distanceTo(_eye); if (d > 75) continue;
    if (!canSee(_eye, _a)) continue;
    let s = d;
    if (e.type.id === 'crawler' && d < 14) s *= 0.3;                                       // 冲过来的爆破蛛最优先
    if ((e.type.id === 'drone' || e.type.id === 'rocket') && e.ai.lockT >= 0 && e.ai.tgt?.actor === (player as any)) s *= 0.4;   // 正在锁定自己的
    if (e.type.id === 'pylon') s *= 0.6;                                                    // 第 5 章：先拆护盾发生塔
    if (e.type.boss && e.ai.shield) s *= 6;                                                 // Boss 开着护盾：打它没用
    if (e.type.id === 'medic') s *= 0.7;
    if (e === S.tgt) s *= 0.85;                                                             // 目标粘性
    if (s < bs) { bs = s; best = e; }
  }
  return best;
}
function combat(dt: number): Enemy | null {
  S.thinkT -= dt;
  if (S.thinkT <= 0) { S.thinkT = 0.12; const t = pickEnemy(); if (t !== S.tgt) { S.tgt = t; S.react = human() ? 0.22 + Math.random() * 0.25 : 0; } }
  const e = S.tgt;
  if (!e || !e.alive || e.hidden) { S.tgt = null; ws.firing = false; return null; }
  eye();
  if (!human() && !e.type.flying && !e.type.boss) e.headPoint(_a); else e.aimPoint(_a);
  const dx = _a.x - _eye.x, dy = _a.y - _eye.y, dz = _a.z - _eye.z, hd = Math.hypot(dx, dz), dist = Math.hypot(hd, dy);
  let yaw = Math.atan2(-dx, -dz), pitch = Math.atan2(dy, hd);
  if (human()) {
    S.noiseT -= dt; if (S.noiseT <= 0) { S.noiseT = 0.3; const sg = 0.008 + dist * 0.0004; S.nx = (Math.random() - 0.5) * 2 * sg; S.ny = (Math.random() - 0.5) * 2 * sg; }
    yaw += S.nx; pitch += S.ny;
    const maxTurn = 7 * dt, k = 1 - Math.exp(-14 * dt);   // 转身速度上限 7 rad/s，再加一点平滑
    player.yaw += clamp(wrapAngle(yaw - player.yaw) * k * 2.2, -maxTurn, maxTurn);
    player.pitch += clamp((pitch - player.pitch) * k * 2.2, -maxTurn, maxTurn);
  } else { player.yaw = yaw; player.pitch = pitch; }
  player.pitch = clamp(player.pitch, -1.5, 1.5);
  const err = Math.hypot(wrapAngle(yaw - player.yaw) * Math.cos(pitch), pitch - player.pitch);
  const tol = Math.atan2(e.type.flying ? 0.45 : e.type.boss ? 1.2 : 0.34, dist) + 0.01;
  S.react -= dt;
  // 人类模式：连射 0.55 秒停 0.18 秒（让扩散回落）
  let fire = S.react <= 0 && err < tol * 1.5 && ws.reloadT < 0 && ws.switchT < 0;
  if (human()) {
    if (S.pauseT > 0) { S.pauseT -= dt; fire = false; }
    else if (fire) { S.fireT += dt; if (S.fireT > 0.55) { S.fireT = 0; S.pauseT = 0.18; } }
  }
  // 半自动武器（手炮、针刺）：射击间隔到了就松一下扳机，下一步再按（否则一直按着只会打一发）
  if (fire && !W().def.auto && ws.triggerHeld && ws.cd <= 0) fire = false;
  ws.firing = fire;
  return e;
}

// ---------- 当前该去哪 ----------
function pickGoal(threat: Enemy | null): Goal | null {
  reviving = false; S.zone = null;
  const ch = R.ch!; if (R.ending || !R.started) return null;
  // 附近有倒地的队友、身边 12m 内没有看得见的敌人：先去扶起来
  if (!threat || threat.pos.distanceTo(player.pos) > 12) {
    for (const m of [...mates.filter(x => x.active && x.down), ...remotes.filter(x => x.active && x.downed)]) if (hyp(m.pos, player.pos) < 25) { reviving = hyp(m.pos, player.pos) < 2.2; return { p: m.pos, r: 1.4 }; }
  }
  const o = ch.steps[R.i].obj;
  switch (o.type) {
    case 'reach': return objInfo.pos ? { p: objInfo.pos, r: 1.0 } : null;
    case 'interact': case 'multi': return objInfo.pos ? { p: objInfo.pos, r: 1.3 } : null;
    case 'hack': if (R.phase === 'interact') return objInfo.pos ? { p: objInfo.pos, r: 1.3 } : null; return zoneGoal(o.at, o.r);
    case 'defend': return zoneGoal(o.at, o.r);
    case 'kill': return huntGoal(false);
    case 'boss': {
      const b = enemies.find(x => x.alive && x.type.boss);
      if (b && b.ai.st === 'blastWind') { const c = coverSpot(b); if (c) return { p: c, r: 0.5 }; }   // 全屏充能：躲到柱子后面
      const h = b?.ai?.hud;
      if (h && h.r && h.pos) return zoneGoal([h.pos.x, h.pos.z], h.r);                                // 守信标
      return huntGoal(true);
    }
    case 'lift': return R.phase === 'interact' && objInfo.pos ? { p: objInfo.pos, r: 1.0 } : null;
  }
  return null;
}
function zoneGoal(at: [number, number], r: number): Goal | null {
  const c = new V3(at[0], 0, at[1]); S.zone = { c, r };
  return hyp(c, player.pos) > r * 0.5 ? { p: c, r: r * 0.35 } : null;
}
/** 全屏充能时的掩体位置：每根柱子背对 Boss 的一侧 2m 处，取离自己最近、而且在平台范围内的 */
function coverSpot(b: Enemy): Vec3 | null {
  const ar = currentMap.def?.arena; if (!ar) return null;
  const lim = (ar.collapsed ? ar.rIn : ar.r) - 1.2;
  let best: Vec3 | null = null, bd = 1e9;
  for (const c of ar.covers) {
    _t.set(c.x - b.pos.x, 0, c.z - b.pos.z).normalize();
    const p = new V3(c.x + _t.x * 2.2, 0, c.z + _t.z * 2.2); if (Math.hypot(p.x, p.z) > lim) continue;
    const d = hyp(p, player.pos); if (d < bd) { bd = d; best = p; }
  }
  return best;
}
function huntGoal(boss: boolean): Goal | null {
  // 护盾发生塔还在：先拆最近的一座
  let pyl: Enemy | null = null, pd = 1e9;
  for (const e of enemies) if (e.alive && e.type.id === 'pylon') { const d = hyp(e.pos, player.pos); if (d < pd) { pd = d; pyl = e; } }
  if (pyl) return { p: pyl.pos, r: 12, hunt: pyl, keep: 5 };
  let best: Enemy | null = null, bd = 1e9;
  for (const e of enemies) if (e.alive && (!e.hidden || boss)) { const d = hyp(e.pos, player.pos) * (e.type.boss ? 0.5 : 1); if (d < bd) { bd = d; best = e; } }
  if (!best) return null;
  return { p: best.pos, r: best.type.boss ? 14 : 10, hunt: best, keep: best.type.boss ? 11 : 6 };
}

// ---------- 移动 ----------
function pathDir(target: Vec3, dt: number, out: Vec3) {
  S.pathT -= dt;
  if (S.pathT <= 0 || !S.path.length || S.pathGoal.distanceTo(target) > 2) { S.path = findPath(player.pos, target); S.pathT = 1; S.pathGoal.copy(target); }
  while (S.path.length && hyp(S.path[0], player.pos) < 0.7) S.path.shift();
  const wp = S.path[0] || target;
  return out.set(wp.x - player.pos.x, 0, wp.z - player.pos.z);
}
/** 高处目标：走预设路线。返回 false 表示这张地图没有合适的路线（按平地处理） */
function climbDir(goal: Vec3, dt: number, out: Vec3) {
  const routes = CLIMBS[currentMap.id]; if (!routes) return false;
  if (!S.climb || Math.abs(S.climb.r.top - goal.y) > 2) {
    const cand = routes.filter(r => Math.abs(r.top - goal.y) < 2).sort((a, b) => Math.hypot(a.foot[0] - player.pos.x, a.foot[1] - player.pos.z) - Math.hypot(b.foot[0] - player.pos.x, b.foot[1] - player.pos.z));
    if (!cand.length) return false;
    S.climb = { r: cand[0], i: -1, maxY: player.pos.y };
  }
  const C = S.climb;
  C.maxY = Math.max(C.maxY, player.pos.y);
  if (C.i >= 0 && player.pos.y < C.maxY - 2.5) { C.i = -1; C.maxY = player.pos.y; }   // 掉下去了：从楼梯脚重来
  if (C.i < 0) {
    const f = _t.set(C.r.foot[0], 0, C.r.foot[1]);
    if (hyp(f, player.pos) < 1.2) C.i = 0; else { pathDir(f, dt, out); return true; }
  }
  while (C.i < C.r.pts.length && Math.hypot(C.r.pts[C.i][0] - player.pos.x, C.r.pts[C.i][1] - player.pos.z) < 0.5) C.i++;
  if (C.i >= C.r.pts.length) out.set(goal.x - player.pos.x, 0, goal.z - player.pos.z);
  else out.set(C.r.pts[C.i][0] - player.pos.x, 0, C.r.pts[C.i][1] - player.pos.z);
  return true;
}
function move(dt: number, goal: Goal | null, threat: Enemy | null) {
  const want = _w.set(0, 0, 0);
  let intent = false;
  S.retreatT -= dt; S.jumpCd -= dt;
  const holding = !!objInfo.use;   // 正在按住互动：站着别动
  // 血量低：背对威胁退 3 秒（等回血）
  if (human() && threat && player.hp < player.maxHp * 0.3 && !holding && S.retreatT < -4) S.retreatT = 3;
  if (S.retreatT > 0 && threat) { want.set(player.pos.x - threat.pos.x, 0, player.pos.z - threat.pos.z).normalize(); intent = true; }
  else if (goal && !holding) {
    const elevated = goal.p.y > player.pos.y + (S.climb ? 0.4 : 2.5);   // 已经在爬了：一直爬到顶（否则最后一段楼梯上会以为到了同一层，转身下楼）
    if (elevated && climbDir(goal.p, dt, want)) { if (want.lengthSq() > 0.04) { want.normalize(); intent = true; } }
    else {
      if (!elevated) S.climb = null;
      const d = hyp(goal.p, player.pos);
      // 人在高处、目标也在这一层：直接走过去（导航栅格只认地面，按它走会从平台边上走下去）
      const sameHigh = player.pos.y > 1.5 && Math.abs(goal.p.y - player.pos.y) < 2.5;
      if (sameHigh && !goal.hunt) { if (d > goal.r) { want.set(goal.p.x - player.pos.x, 0, goal.p.z - player.pos.z).normalize(); intent = true; } }
      else if (goal.hunt) {
        // 追敌：看得见就保持距离并横移，看不见才寻路靠近
        const seen = threat === goal.hunt;
        if (!seen || d > goal.r) { pathDir(goal.p, dt, want); if (want.lengthSq() > 0.01) want.normalize(); intent = true; }
        else if (d < (goal.keep || 6)) { want.set(player.pos.x - goal.p.x, 0, player.pos.z - goal.p.z).normalize(); intent = true; }
      } else if (d > goal.r) { pathDir(goal.p, dt, want); if (want.lengthSq() > 0.01) want.normalize(); intent = true; }
    }
  } else S.climb = null;
  // 交战中横移（人类模式；不在爬楼梯、不在按互动键时）
  if (threat && human() && !holding && !S.climb) {
    S.strafeT -= dt; if (S.strafeT <= 0) { S.strafeT = 0.8 + Math.random() * 1.4; S.strafe = Math.random() < 0.5 ? -1 : 1; }
    _t.set(threat.pos.x - player.pos.x, 0, threat.pos.z - player.pos.z).normalize();
    want.x += -_t.z * S.strafe * 0.6; want.z += _t.x * S.strafe * 0.6;
  }
  // 守点：别跑出圈
  if (S.zone) { const d = hyp(S.zone.c, player.pos); if (d > S.zone.r * 0.75) { _t.set(S.zone.c.x - player.pos.x, 0, S.zone.c.z - player.pos.z).normalize(); want.addScaledVector(_t, 2); } }
  // ---- 第 5 章：扫射激光快扫到自己时起跳；引力脉冲时往中间跑 ----
  for (const e of enemies) if (e.alive && e.type.id === 'sovereign') {
    const Ai = e.ai;
    if (Ai.st === 'sweep' && Ai.angV && player.onGround && S.jumpCd <= 0) {
      const d = wrapAngle(Math.atan2(player.pos.z - e.pos.z, player.pos.x - e.pos.x) - Ai.ang);
      const tc = Math.abs(d / Ai.angV);   // 光束扫到自己还要多久：起跳后 0.18–0.52 秒脚在光束上方，所以提前 0.2–0.3 秒起跳
      if (d * Ai.angV > 0 && tc > 0.2 && tc < 0.3 && (!human() || Math.random() < 0.85)) { input.jumpReq = true; S.jumpCd = 0.6; }
    }
    if (Ai.st === 'pull') { _t.set(e.pos.x - player.pos.x, 0, e.pos.z - player.pos.z).normalize(); want.addScaledVector(_t, 1.5); }
  }
  // ---- 躲避 ----
  for (const s of liveShells()) { const d = hyp(s.at, player.pos); if (d < s.r + 1) { _t.set(player.pos.x - s.at.x, 0, player.pos.z - s.at.z); if (_t.lengthSq() < 1e-4) _t.set(1, 0, 0); want.addScaledVector(_t.normalize(), 2.5); } }
  for (const e of enemies) {
    if (!e.alive) continue;
    const d = hyp(e.pos, player.pos);
    if (e.type.id === 'crawler' && d < 6) { _t.set(player.pos.x - e.pos.x, 0, player.pos.z - e.pos.z).normalize(); want.addScaledVector(_t, 1.2); }
    if (e.type.boss) {
      const Ai = e.ai;
      if (Ai.state === 'chargeWind' && Ai.dir) {   // 冲锋预警：沿垂直于冲锋方向闪开
        const sx = -Ai.dir.z, sz = Ai.dir.x, side = (player.pos.x - e.pos.x) * sx + (player.pos.z - e.pos.z) * sz >= 0 ? 1 : -1;
        want.x += sx * side * 2.5; want.z += sz * side * 2.5;
      }
      if (Ai.state === 'stomp' && typeof Ai.waveR === 'number' && Math.abs(Ai.waveR - d) < 1.8 && S.stompHandled !== Ai.hit) {   // 冲击波到脚下：起跳
        S.stompHandled = Ai.hit; if (!human() || Math.random() < 0.8) input.jumpReq = true;
      }
    }
  }
  // ---- 卡住：1.5 秒没挪动 0.5m 就跳，连续三次就横向绕一下并重新寻路 ----
  S.moveT += dt;
  if (S.moveT > 1.5) {
    if (intent && hyp(S.lastP, player.pos) < 0.5) {
      S.stuckN++; if (S.jumpCd <= 0) { input.jumpReq = true; S.jumpCd = 1; }
      if (S.stuckN >= 3) { S.path = []; S.pathT = 0; S.sideT = 1.2; S.side = Math.random() < 0.5 ? -1 : 1; S.stuckN = 0; if (A.ch) A.ch.stuck++; if (A.stepRec) A.stepRec.stuck++; }
    } else S.stuckN = 0;
    S.lastP.copy(player.pos); S.moveT = 0;
  }
  if (S.sideT > 0) { S.sideT -= dt; _t.copy(want).normalize(); want.x += -_t.z * S.side * 1.5; want.z += _t.x * S.side * 1.5; }
  // ---- 世界方向 → 摇杆输入（相对朝向）----
  const l = Math.hypot(want.x, want.z);
  if (l < 0.05) { input.moveX = input.moveY = 0; }
  else {
    want.x /= l; want.z /= l;
    const fx = -Math.sin(player.yaw), fz = -Math.cos(player.yaw), rx = Math.cos(player.yaw), rz = -Math.sin(player.yaw);
    input.moveY = want.x * fx + want.z * fz; input.moveX = want.x * rx + want.z * rz;
    if (!threat) {   // 没有目标时看着前进方向
      const yaw = Math.atan2(-want.x, -want.z);
      player.yaw += clamp(wrapAngle(yaw - player.yaw), -6 * dt, 6 * dt);
      player.pitch += (0 - player.pitch) * Math.min(1, dt * 4);
    }
  }
}

// ---------- 测试流程 ----------
const frameWait = () => new Promise<void>(r => requestAnimationFrame(() => r()));
const sleepReal = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const gameSec = () => performance.now() / 1000;   // 虚拟时钟
function openStep(i: number) {
  const ch = R.ch!, st = ch.steps[i];
  let rec = A.ch!.steps.find(s => s.n === i + 1);
  if (!rec) { rec = { n: i + 1, text: st.text, type: st.obj.type, sec: 0, retries: 0, downs: 0, dmg: 0, kills: 0, stuck: 0, assists: [] }; A.ch!.steps.push(rec); }
  A.stepRec = rec;
}
/** 同一步超时：传送到目标，或者清掉剩余敌人 */
function assist() {
  const rec = A.stepRec!, o = R.ch!.steps[R.i].obj;
  if (o.type === 'kill' || o.type === 'boss') {
    stopSpawns(); let n = 0;
    for (const e of enemies) if (e.alive) { damageEnemy(e, 1e6, false, e.pos, new V3(0, 0, 1), 'self'); n++; }
    rec.assists.push(`清掉剩余 ${n} 个敌人（${Math.round(player.pos.x)}, ${Math.round(player.pos.z)}）`);
  } else {
    const p = objInfo.pos ?? (o.type === 'defend' || o.type === 'hack' ? new V3(o.at[0], 0, o.at[1]) : null);
    if (p) { rec.assists.push(`从 (${Math.round(player.pos.x)}, ${Math.round(player.pos.y)}, ${Math.round(player.pos.z)}) 传送到目标 (${Math.round(p.x)}, ${Math.round(p.y)}, ${Math.round(p.z)})`); player.pos.set(p.x, p.y + 0.05, p.z + 0.6); player.vel.set(0, 0, 0); }
    else rec.assists.push('超时（没有目标位置，无法协助）');
  }
  A.ch!.assists++; resetBot();
}
async function playChapter(n: number) {
  const idx = n - 1, ch = CHAPTERS[idx];
  const rec: ChapterRec = { n, title: ch ? ch.title : '?', result: 'running', gameSec: 0, realSec: 0, retries: 0, downs: 0, dmgTaken: 0, kills: 0, acc: 0, stuck: 0, assists: 0, steps: [], stream: null, notes: [] };
  A.report!.chapters.push(rec); A.ch = rec;
  if (!ch) { rec.result = 'error'; rec.notes.push(`没有第 ${n} 章`); return; }
  if (A.opts.mirror) { mirror({ dx: 2.5 }); resetRemoteStats(); }   // 先打开分身再开章：本章的 AI 补位和敌人缩放都按 2 人算
  startChapter(idx); resetBot();
  // 渡鸦：测试员不会开镜蓄力，主武器换成鸦羽冲锋枪；白鹭：平时拿针刺
  const smg = loadout.slots.findIndex(i => RT[i].def.kind !== 'rail'); if (abil.hero.id === 'raven' && smg > 0) switchTo(smg);
  const ndl = loadout.slots.findIndex(i => RT[i].def.id === 'needler'); if (abil.hero.id === 'egret' && ndl > 0) switchTo(ndl);
  const g0 = gameSec(), r0 = realNow();
  let cur = -1, stepT0 = g0, stepDmg0 = 0, stepKill0 = 0;
  const closeStep = () => { if (A.stepRec) { A.stepRec.sec += gameSec() - stepT0; A.stepRec.dmg += game.dmgTaken - stepDmg0; A.stepRec.kills += game.kills - stepKill0; } };
  for (;;) {
    await frameWait();
    if (!A.running) { rec.result = 'error'; rec.notes.push('测试被中止'); break; }
    if (game.mode === 'pause') resumeGame();
    if (cine.active && A.opts.skipDialogue) skipCutscene();   // 跳过过场镜头
    if (R.ch && R.i !== cur) { closeStep(); cur = R.i; openStep(cur); stepT0 = gameSec(); stepDmg0 = game.dmgTaken; stepKill0 = game.kills; }
    if (game.mode === 'over') {
      const failed = document.getElementById('overSub')?.textContent === 'MISSION FAILED';
      if (!failed) { closeStep(); rec.result = 'win'; break; }
      rec.retries++; if (A.stepRec) A.stepRec.retries++;
      if (rec.retries > A.opts.maxRetries) { closeStep(); rec.result = 'fail'; rec.notes.push(`读档 ${rec.retries - 1} 次仍未通过「${A.stepRec?.text}」`); break; }
      closeStep(); await sleepReal(200); retryFromCheckpoint(); resetBot();
      cur = -1; continue;
    }
    if (gameSec() - g0 > A.opts.maxMinutes * 60) { closeStep(); rec.result = 'timeout'; rec.notes.push(`超过 ${A.opts.maxMinutes} 分钟游戏时间，停在「${A.stepRec?.text}」`); break; }
    if (game.mode === 'play' && R.started && !R.ending && gameSec() - stepT0 > A.opts.stepTimeout * (1 + (A.stepRec?.assists.length || 0))) assist();
  }
  rec.gameSec = Math.round(gameSec() - g0); rec.realSec = Math.round((realNow() - r0) / 1000);
  rec.dmgTaken = Math.round(game.dmgTaken); rec.kills = game.kills; rec.acc = game.shots ? Math.round(game.hits / game.shots * 100) : 0;
  for (const s of rec.steps) { s.sec = Math.round(s.sec); s.dmg = Math.round(s.dmg); }
  const st = (currentMap.def as any)?.stream?.stats?.();
  if (st) rec.stream = { maxLoadMs: Math.max(0, ...Object.values(st.zones).map((z: any) => z.loadMs || 0)), maxFrameMs: Math.round(st.maxFrameMs * 10) / 10, loads: st.loads, unloads: st.unloads };
  if (A.opts.hero === 'egret') { rec.notes.push(`白鹭：纽带治疗共 ${Math.round(beam.healed)} 点`); beam.healed = 0; }
  if (A.opts.mirror) rec.notes.push(`镜像分身（计入缩放人数 ${partySize()}）：被打中 ${remoteStats.hits} 次、承伤 ${Math.round(remoteStats.dmg)}，倒地 ${remoteStats.downs}，被扶起 ${remoteStats.revives}，阵亡观战 ${remoteStats.deaths}`);
  console.info(`[autotest] 第 ${n} 章 ${rec.title}：${rec.result}，游戏时间 ${fmt(rec.gameSec)}，读档 ${rec.retries}，倒地 ${rec.downs}，协助 ${rec.assists}`);
}
export async function run(o: Partial<AutotestOpts> = {}) {
  if (A.running) return A.report;
  const opts: AutotestOpts = { ...DEF, ...o }; A.opts = opts;
  const report: Report = { started: new Date().toLocaleString(), finished: '', opts, chapters: [], errors: [], frame: { realMsP50: 0, realMsP95: 0, stepsPerFrame: 0, gameSpeed: 0 }, ok: false, done: false, markdown: '' };
  A.report = report; A.running = true; A.frameMs = []; A.stepsSum = 0; A.frames = 0;
  // ---- 环境 ----
  const save = { unlocked: campaign.unlocked, difficulty: campaign.difficulty, pause: hooks.pause, noLock: lock.noLock, rep: (window as any).__report, gain: Sfx.master ? Sfx.master.gain.value : 1 };
  campaign.unlocked = CHAPTERS.length; campaign.difficulty = opts.difficulty;
  const heroSave = { hero: selected.hero, force: selected.force }; selected.hero = opts.hero; selected.force = true;
  lock.noLock = true; hooks.pause = () => {};   // 不锁鼠标、不因为失去焦点而暂停
  if (opts.mute && Sfx.master) Sfx.master.gain.value = 0;
  const onErr = (e: ErrorEvent) => report.errors.push(String(e.message || e));
  addEventListener('error', onErr);
  (window as any).__report = (m: string) => { report.errors.push(String(m)); save.rep?.(m); };
  sim.install(); sim.speed = opts.speed; sim.render = opts.render; sim.before = step;
  sim.onFrame = (ms, steps) => { A.frames++; A.stepsSum += steps; if (A.frameMs.length < 20000) A.frameMs.push(ms); };
  const realT0 = realNow(), gameT0 = gameSec();
  panel();
  console.info(`[autotest] 开始：第 ${opts.chapters.join(', ')} 章，${opts.mode === 'human' ? '类人' : '理想'}模式，难度 ${opts.difficulty}，加速 ×${opts.speed}，英雄 ${HEROES[opts.hero].name}${opts.mirror ? '，镜像分身' : ''}`);
  try { for (const n of opts.chapters) { if (!A.running) break; await playChapter(n); } }
  catch (err: any) { report.errors.push('测试员异常：' + (err?.stack || err)); if (A.ch && A.ch.result === 'running') A.ch.result = 'error'; }
  // ---- 收尾：还原环境 ----
  const fr = A.frameMs.slice().sort((a, b) => a - b), q = (k: number) => fr.length ? Math.round(fr[Math.min(fr.length - 1, Math.floor(fr.length * k))] * 10) / 10 : 0;
  const realSec = (realNow() - realT0) / 1000;
  report.frame = { realMsP50: q(0.5), realMsP95: q(0.95), stepsPerFrame: A.frames ? Math.round(A.stepsSum / A.frames * 10) / 10 : 0, gameSpeed: realSec > 0 ? Math.round((gameSec() - gameT0) / realSec * 10) / 10 : 0 };
  A.running = false; sim.uninstall(); release(); if (opts.mirror) stopMirror();
  removeEventListener('error', onErr); (window as any).__report = save.rep;
  hooks.pause = save.pause; lock.noLock = save.noLock; if (Sfx.master) Sfx.master.gain.value = save.gain;
  campaign.unlocked = save.unlocked; campaign.difficulty = save.difficulty; saveProgress();
  selected.hero = heroSave.hero; selected.force = heroSave.force;
  if (game.mode !== 'menu') returnToMenu();
  report.finished = new Date().toLocaleString();
  report.ok = report.chapters.every(c => c.result === 'win') && !report.errors.length;
  report.markdown = toMarkdown(report); report.done = true;
  console.info(report.markdown);
  panel();
  return report;
}
export function stop() { A.running = false; }
/**
 * 联网测试机器人（M5d）：只借用「每一步做什么」（step：读任务目标、寻路、交战、按互动、扶人、放技能），不跑章节循环 ——
 * 联网时开章、读档、换章、协助都由服务器负责。任务目标（runnerState / objInfo）由服务器的快照同步过来
 */
export function netBot(on: boolean) {
  if (!on) { if (sim.before === step) sim.before = null; A.running = false; release(); return; }
  A.opts = { ...DEF, mode: 'human', skipDialogue: true }; A.ch = null; A.stepRec = null; A.running = true;
  resetBot();
  // 渡鸦：测试员不会开镜蓄力，主武器换成鸦羽冲锋枪；白鹭：平时拿针刺
  const smg = loadout.slots.findIndex(i => RT[i].def.kind !== 'rail'); if (abil.hero.id === 'raven' && smg > 0) switchTo(smg);
  const ndl = loadout.slots.findIndex(i => RT[i].def.id === 'needler'); if (abil.hero.id === 'egret' && ndl > 0) switchTo(ndl);
  sim.before = step;
}
/** 联网测试机器人：读档 / 换章后重置寻路状态 */
export const netBotReset = () => resetBot();
function status() {
  return { running: A.running, chapter: A.ch?.n, step: R.ch ? R.i + 1 : 0, steps: R.ch?.steps.length || 0, text: R.ch?.steps[R.i]?.text, gameSec: A.ch ? Math.round(gameSec()) : 0, retries: A.ch?.retries, downs: A.ch?.downs, stuck: A.ch?.stuck, assists: A.ch?.assists, errors: A.report?.errors.length };
}

// ---------- 报告输出 ----------
const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;
const RES: Record<string, string> = { win: '✅ 通过', fail: '❌ 失败', timeout: '⏱ 超时', error: '⚠ 出错', running: '…' };
function toMarkdown(r: Report) {
  const o = r.opts, L: string[] = [];
  L.push(`# 自动测试报告`, '', `- 时间：${r.started} → ${r.finished}`, `- 设置：第 ${o.chapters.join(', ')} 章 · ${o.mode === 'human' ? '类人模式（有反应时间与瞄准误差）' : '理想模式（瞬间瞄准）'} · 难度 ${o.difficulty} · 加速 ×${o.speed}${o.render ? '' : ' · 不渲染'} · 英雄 ${HEROES[o.hero || 'spark'].name}${o.mirror ? ' · 镜像分身（2 人）' : ''}`,
    `- 实际加速：游戏时间 / 真实时间 = ×${r.frame.gameSpeed}（每帧平均 ${r.frame.stepsPerFrame} 步模拟，真实帧时间 P50 ${r.frame.realMsP50}ms / P95 ${r.frame.realMsP95}ms）`,
    `- 结论：${r.ok ? '全部通过，没有运行错误' : '有未通过的章节或运行错误（见下）'}`, '');
  L.push('| 章 | 结果 | 游戏时间 | 读档 | 倒地 | 承伤 | 击杀 | 命中率 | 卡住 | 协助 | 流式加载（最长一次 / 最重一帧） |', '|---|---|---|---|---|---|---|---|---|---|---|');
  for (const c of r.chapters) L.push(`| ${c.n} ${c.title} | ${RES[c.result]} | ${fmt(c.gameSec)} | ${c.retries} | ${c.downs} | ${c.dmgTaken} | ${c.kills} | ${c.acc}% | ${c.stuck} | ${c.assists} | ${c.stream ? `${c.stream.maxLoadMs}ms / ${c.stream.maxFrameMs}ms（载入 ${c.stream.loads} 次）` : '—'} |`);
  for (const c of r.chapters) {
    L.push('', `## 第 ${c.n} 章 ${c.title}：${RES[c.result]}`);
    for (const n of c.notes) L.push(`- ${n}`);
    L.push('', '| 步 | 目标 | 类型 | 用时 | 读档 | 倒地 | 承伤 | 击杀 | 卡住 | 协助 |', '|---|---|---|---|---|---|---|---|---|---|');
    for (const s of c.steps) L.push(`| ${s.n} | ${s.text} | ${s.type} | ${fmt(s.sec)} | ${s.retries} | ${s.downs} | ${s.dmg} | ${s.kills} | ${s.stuck} | ${s.assists.length ? s.assists.join('；') : ''} |`);
  }
  if (r.errors.length) { L.push('', '## 运行错误'); for (const e of r.errors.slice(0, 30)) L.push('- `' + e.replace(/`/g, "'").slice(0, 300) + '`'); }
  L.push('', '说明：「协助」表示同一步超过时限后测试员传送到目标或清掉了剩余敌人，通常意味着寻路卡住或敌人刷在了走不到的地方，值得检查。「卡住」是测试员原地挪不动、改道的次数。');
  return L.join('\n');
}
let panelEl: HTMLElement | null = null, panelTimer = 0;
function panel() {
  if (!panelEl) {
    panelEl = document.createElement('div');
    panelEl.style.cssText = 'position:fixed;right:12px;top:12px;z-index:9999;max-width:420px;padding:10px 14px;background:rgba(8,14,24,.86);color:#dfe8f2;font:12px/1.6 Rajdhani,"Microsoft YaHei",sans-serif;border:1px solid rgba(88,243,255,.5);border-radius:4px;pointer-events:auto;white-space:pre-wrap';
    document.body.appendChild(panelEl);
  }
  clearInterval(panelTimer);
  const draw = () => {
    const r = A.report; if (!r || !panelEl) return;
    if (!r.done) {
      const s = status();
      panelEl.textContent = `🤖 自动测试中（×${A.opts.speed}，${A.opts.mode === 'human' ? '类人' : '理想'}）\n第 ${s.chapter} 章 · 步骤 ${s.step}/${s.steps}：${s.text || '…'}\n游戏时间 ${fmt(s.gameSec)} · 读档 ${s.retries} · 倒地 ${s.downs} · 卡住 ${s.stuck} · 协助 ${s.assists} · 错误 ${s.errors}\n（控制台 __autotest.report 可以看实时数据）`;
      return;
    }
    panelEl.innerHTML = '';
    const h = document.createElement('div'); h.textContent = `🤖 自动测试完成：${r.ok ? '全部通过' : '有问题'}\n` + r.chapters.map(c => `第 ${c.n} 章 ${c.title}：${RES[c.result]} · ${fmt(c.gameSec)} · 读档 ${c.retries} · 倒地 ${c.downs} · 协助 ${c.assists}`).join('\n') + (r.errors.length ? `\n运行错误 ${r.errors.length} 条` : '');
    panelEl.appendChild(h);
    const btn = (label: string, fn: () => void) => { const b = document.createElement('button'); b.textContent = label; b.style.cssText = 'margin:8px 8px 0 0;padding:3px 10px;cursor:pointer'; b.onclick = fn; panelEl!.appendChild(b); };
    const dl = (name: string, text: string, type: string) => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click(); };
    const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
    btn('下载报告（Markdown）', () => dl(`autotest-${stamp}.md`, r.markdown, 'text/markdown'));
    btn('下载数据（JSON）', () => dl(`autotest-${stamp}.json`, JSON.stringify(r, null, 2), 'application/json'));
    btn('关闭', () => { panelEl?.remove(); panelEl = null; });
  };
  draw(); if (!A.report?.done) panelTimer = window.setInterval(draw, 500);
}
