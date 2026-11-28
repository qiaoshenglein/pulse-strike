// 战役运行器：章节开始 → 逐步执行目标（到达 / 互动 / 多点互动 / 守点 / 骇入并坚守 / 歼灭 / Boss / 乘电梯攀升）
// → 存档点 → 倒地救援 → 失败重试 → 章节完成与解锁
import { V3, $, clamp, rand, type Vec3 } from '../core/util';
import { Sfx } from '../core/audio';
import { player, game, hooks } from '../game/state';
import { beamLink } from '../game/actors';
import { HEROES } from '../heroes/defs';
import { bodies, partyHumans, humanWithin, humanDist, leader, reviverNear, reviveRate, scaleCount, hpScale, targetable, type Actor } from '../game/actors';
import { remotes, resetRemotes, respawnRemote, type RemoteActor } from '../heroes/control/remote';
import { reviveInfo } from '../allies/mates';
import { vmScene } from '../core/render';
import { cellOf, nearestFree, NAV } from '../world/nav';
import { resetGame, enterPlay, showOverlay } from '../game/flow';
import { loadMap, currentMap } from '../game/maploader';
import { spawner, campaignSpawn, stopSpawns, spawnPending } from '../game/spawner';
import { aliveCount, spawnEnemy, resetEnemies, enemies, type Enemy } from '../enemies/manager';
import { moverByName, goTo, snapMover } from '../world/movers';
import { resetOrbs } from '../enemies/common';
import { resetTurret } from '../ultimate/turret';
import { RT, ws, resetWeapons } from '../weapons/system';
import { spawnMate, clearMates, resetMatesNear, mates, placeMatesOn, mateHold, mateDefs, type MateId } from '../allies/mates';
import { resetAbilities } from '../heroes/abilities';
import { CHAPTERS, type Chapter, type Step } from './chapters';
import { campaign, DIFF, saveProgress, campaignApi, progressHooks } from './state';
import { say, updateDialogue, clearDialogue, dialogueBusy } from './dialogue';
import { callout, updateCallouts, resetCallouts } from './callouts';
import { cine, playCutscene, skipCutscene } from './cutscene';
import { makeProp, setPropState, animateProps, showZone, showPillar, animateZone, propsView, type Prop } from './props';
import { banner, feed, refreshHud } from '../ui/hud';
import type { EnemyId } from '../world/mapdef';
import { net, netHooks } from '../net/state';

const R = {
  ch: null as Chapter | null, idx: 0, i: 0, started: false, t: 0, hold: 0, defT: 0, phase: 'interact' as 'interact' | 'defend',
  multiDone: [] as boolean[], props: new Map<string, Prop>(), boss: null as Enemy | null, doneT: -1, ending: false, endT: 0,
  // 乘电梯：飞行敌人队列、出怪计时、半程台词是否已播；地图原来的无人机飞行高度（攀升时跟着平台抬高，结束后还原）
  liftQ: [] as EnemyId[], liftT: 0, liftMid: false, air0: null as [number, number] | null,
};
/** 发给当前地图的战役事件（地图不认识就忽略） */
const mapEvent = (name: string) => { currentMap.def?.event?.(name); netHooks.mapEvent?.(name); };   // 联网服务器：同时转发给客户端
/** 还原无人机飞行高度、显示缆绳货舱、队友不再固定在平台上 */
function endLift() {
  const map = currentMap.def; if (map && R.air0) { map.airAlt[0] = R.air0[0]; map.airAlt[1] = R.air0[1]; }
  mateHold.mover = null; mapEvent('pods:show');
}
/** HUD 读取的目标信息 */
export const objInfo = {
  title: '', text: '', prog: -1, progText: '', pos: null as Vec3 | null, label: '', outside: false,
  use: null as null | { verb: string; p: number }, type: '', r: 0,
};
const key = (p: [number, number]) => p[0] + ',' + p[1];
const v3 = (p: [number, number]) => new V3(p[0], 0, p[1]);
// 多人：目标点判定面向所有能动的真人（到达 = 任何一个人到了；互动 = 任何一个人按住；守点 = 圈里有人）
const pd = (p: [number, number]) => humanDist({ x: p[0], z: p[1] });
const USE_R = 2.4;
/** 有没有能动的真人站在 p 旁边 r 米内、按着互动键 */
const usingAt = (p: { x: number; z: number }, r = USE_R) => { for (const a of bodies()) if (targetable(a) && a.use && Math.hypot(a.pos.x - p.x, a.pos.z - p.z) < r) return true; return false; };
/** 本机玩家在不在 p 旁边（决定 HUD 要不要显示互动提示） */
const meNear = (p: { x: number; z: number }, r = USE_R) => !player.downed && !player.spectating && Math.hypot(player.pos.x - p.x, player.pos.z - p.z) < r;
const xz = (p: [number, number]) => ({ x: p[0], z: p[1] });

/** 按难度增减编队人数 */
function scale(r: EnemyId[]) {
  const k = DIFF[campaign.difficulty].count;
  const d = k < 1 ? r.filter((_, i) => i % 5 !== 4) : k > 1 ? [...r, ...r.slice(0, Math.ceil(r.length * (k - 1)))] : r;
  return scaleCount(d);   // 多人：数量 ×(1 + 0.35×(人数−1))
}
function mateSpot(id: MateId, at: Vec3, yaw: number) {
  const off = mateDefs[id].offset;
  const fx = -Math.sin(yaw), fz = -Math.cos(yaw), rx = Math.cos(yaw), rz = -Math.sin(yaw);
  return new V3(at.x + rx * off[0] + fx * off[1], 0, at.z + rz * off[0] + fz * off[1]);
}
/**
 * 本章的 AI 队友：剧情里的队友去掉玩家自己选的那个英雄；玩家没选火花时，火花由 AI 补位
 * （单人默认火花时与原来完全一样）
 */
function teamFor(ids: MateId[]): MateId[] {
  const taken = new Set(partyHumans().map(a => a.hero));   // 真人（本机 + 远端）已经用了的英雄，不再由 AI 控制
  const out = ids.filter(id => !taken.has(id));
  if (!taken.has('spark') && !out.includes('spark')) out.unshift('spark');
  return out;
}

// ---------- 章节开始 ----------
export function startChapter(idx: number) {
  const ch = CHAPTERS[idx]; if (!ch) return;
  R.ch = ch; R.idx = idx;
  campaign.active = true; campaign.chapter = idx; spawner.campaign = true;
  Sfx.init();
  if (currentMap.id !== ch.map) loadMap(ch.map);
  resetGame();
  R.air0 = [currentMap.def!.airAlt[0], currentMap.def!.airAlt[1]];
  mapEvent('campaign:start');   // 例如：关上天穹地图的两道闸门
  game.dmgMul = DIFF[campaign.difficulty].dmg;
  clearMates(); clearDialogue(); resetCallouts();
  // 任务道具：本章所有互动点先摆出来（同一张地图上重开本章时，先移走上一次的道具）
  for (const p of R.props.values()) p.g.removeFromParent();
  R.props.clear();
  for (const st of ch.steps) {
    const o = st.obj;
    if (o.type === 'interact') R.props.set(key(o.at), makeProp(o.kind, o.at[0], o.at[1], player.yaw));
    if (o.type === 'hack') R.props.set(key(o.at), makeProp('terminal', o.at[0], o.at[1], 0));
    if (o.type === 'multi') for (const p of o.points) R.props.set(key(p), makeProp(o.kind, p[0], p[1], 0));
  }
  for (const id of teamFor(ch.mates)) spawnMate(id, mateSpot(id, player.pos, player.yaw), player.yaw);
  campaign.revives = DIFF[campaign.difficulty].revives; campaign.deaths = 0; campaign.t0 = performance.now();
  R.ending = false; R.endT = 0;
  document.body.classList.add('campaign');
  enterStep(0, false);
  enterPlay();
  banner(`${ch.sub} · ${ch.title}`, ch.brief);
}

/**
 * 联网客户端：只把这一章「摆出来」—— 地图、玩家、任务道具；不跑任务、不生成敌人（任务状态、台词、过场都来自服务器，见文件末尾）。
 * AI 队友也不在这里生成：服务器的快照里有谁就显示谁
 */
export function startChapterNet(idx: number) {
  const ch = CHAPTERS[idx]; if (!ch) return;
  R.ch = ch; R.idx = idx;
  campaign.active = true; campaign.chapter = idx; spawner.campaign = true;
  Sfx.init();
  if (currentMap.id !== ch.map) loadMap(ch.map);
  resetGame();
  R.air0 = [currentMap.def!.airAlt[0], currentMap.def!.airAlt[1]];
  currentMap.def?.event?.('campaign:start');
  game.dmgMul = DIFF[campaign.difficulty].dmg;
  clearMates(); clearDialogue(); resetCallouts();
  for (const p of R.props.values()) p.g.removeFromParent();
  R.props.clear();
  for (const st of ch.steps) {
    const o = st.obj;
    if (o.type === 'interact') R.props.set(key(o.at), makeProp(o.kind, o.at[0], o.at[1], player.yaw));
    if (o.type === 'hack') R.props.set(key(o.at), makeProp('terminal', o.at[0], o.at[1], 0));
    if (o.type === 'multi') for (const p of o.points) R.props.set(key(p), makeProp(o.kind, p[0], p[1], 0));
  }
  campaign.t0 = performance.now(); R.ending = false; R.endT = 0; R.started = false;
  objInfo.title = `${ch.sub} · ${ch.title}`; objInfo.text = ''; objInfo.pos = null; objInfo.prog = -1; objInfo.progText = ''; objInfo.use = null;
  document.body.classList.add('campaign');
  enterPlay();
  banner(`${ch.sub} · ${ch.title}`, ch.brief);
}

function enterStep(i: number, retry: boolean) {
  const ch = R.ch!, st = ch.steps[i];
  Object.assign(R, { i, started: false, t: 0, hold: 0, defT: 0, phase: 'interact', boss: null, doneT: -1 });
  if (st.cp) {
    const L = leader();   // 本机玩家在观战时，存档点记在还能动的真人那里
    campaign.cp = { step: i, pos: L.pos.clone(), yaw: L.yaw }; campaign.revives = DIFF[campaign.difficulty].revives;
    if (i > 0 && !retry) { feed('<em style="color:#9dff6a">✔ 已存档</em>'); respawnSpectators(L); }
  }
  if (st.join) for (const id of st.join) if (!partyHumans().some(a => a.hero === id) && !mates.some(m => m.active && m.def.id === id)) { spawnMate(id, mateSpot(id, player.pos, player.yaw), player.yaw); feed(`<em style="color:${mateDefs[id].color}">＋ ${mateDefs[id].name}</em> 加入小队`); }
  if (st.say && !retry) say(st.say);
  if (st.cine && !retry) playCutscene(st.cine);   // 过场镜头（读档时不重播）
  const o = st.obj;
  if (o.type === 'multi') { R.multiDone = o.points.map(() => false); for (const p of o.points) setPropState(R.props.get(key(p))!, 'idle'); }
  if (o.type === 'interact' || o.type === 'hack') setPropState(R.props.get(key(o.at))!, 'idle');
  if (o.type === 'lift') {   // 读档也会走到这里：电梯回到起点站，飞行高度还原
    const L = moverByName(o.mover); if (L) snapMover(L, 0);
    endLift(); R.liftQ = []; R.liftT = 0; R.liftMid = false;
  }
  if (!st.waitSay || retry) startObjective();
}
function startObjective() {
  const st = R.ch!.steps[R.i], o = st.obj; R.started = true; R.t = 0;
  if (o.type === 'defend') campaignSpawn(scale(o.roster), o.max, v3(o.at), true, 2);
  if (o.type === 'kill') campaignSpawn(scale(o.roster), o.max, o.at ? v3(o.at) : null, false, 2);
  if (o.type === 'boss') {
    // 多阶段 Boss：下一个阶段的步骤沿用场上那只；读档进入某个阶段时，新生成一只并直接跳到这个阶段
    let e = enemies.find(x => x.alive && x.type.id === o.id) || null;
    if (!e) {
      e = spawnEnemy(o.id, v3(o.at)); e.hp = e.maxHp = e.type.hp * DIFF[campaign.difficulty].boss * hpScale(); e.yaw = o.yaw ?? 0;
      if (o.phase && o.phase > 1) e.type.setPhase?.(e, o.phase);
      Sfx.play('slam', 0, 1);
    }
    R.boss = e;
  }
  if (st.spawn) campaignSpawn(scale(st.spawn.roster), st.spawn.max, st.spawn.at ? v3(st.spawn.at) : ('at' in o ? v3((o as any).at) : (o.type === 'multi' ? v3(o.points[0]) : null)), false, 1);
}
function completeStep() {
  const ch = R.ch!, st = ch.steps[R.i];
  stopSpawns();
  if (st.event) mapEvent(st.event);
  if (st.done) say(st.done);
  showZone(null); showPillar(null);
  Sfx.play('ultReady', 0, 0.6);
  if (R.i + 1 < ch.steps.length) enterStep(R.i + 1, false);
  else { R.ending = true; R.endT = 0; say(ch.outro); objInfo.text = '任务完成'; if (ch.outroCine) playCutscene(ch.outroCine); }
}

// ---------- 每帧 ----------
export function updateCampaign(dt: number) {
  if (!campaign.active || game.mode !== 'play' || !R.ch) return;
  const now = performance.now();
  updateDialogue(dt); updateCallouts(dt); animateProps([...R.props.values()], dt, now);
  updateDowned(dt); markRevivers();
  if (game.mode !== 'play') return;
  objInfo.use = null; objInfo.outside = false; objInfo.prog = -1; objInfo.progText = ''; objInfo.title = `${R.ch.sub} · ${R.ch.title}`;
  if (R.ending) { R.endT += dt; objInfo.pos = null; showPillar(null); if ((!dialogueBusy() && R.endT > 2) || R.endT > 25) victory(); return; }
  const st = R.ch.steps[R.i], o = st.obj;
  objInfo.text = st.text; objInfo.type = o.type; objInfo.r = 0;
  if (!R.started) { R.t += dt; objInfo.pos = null; if (!dialogueBusy() || R.t > 14) startObjective(); return; }
  R.t += dt;
  switch (o.type) {
    case 'reach': {
      objInfo.pos = v3(o.at); objInfo.label = st.text; showPillar(objInfo.pos);
      if (pd(o.at) < (o.r ?? 4)) completeStep();
      break;
    }
    case 'interact': {
      objInfo.pos = v3(o.at); objInfo.label = o.verb; showPillar(objInfo.pos);
      const prop = R.props.get(key(o.at))!;
      if (pd(o.at) < USE_R) {
        if (usingAt(xz(o.at))) { R.hold += dt; setPropState(prop, 'active'); } else R.hold = Math.max(0, R.hold - dt * 0.5);
        if (meNear(xz(o.at))) objInfo.use = { verb: o.verb, p: R.hold / o.hold };
      }
      objInfo.prog = R.hold / o.hold;
      if (R.hold >= o.hold) { setPropState(prop, 'done'); burstAt(o.at); completeStep(); }
      break;
    }
    case 'multi': {
      const left = o.points.map((p, k) => ({ p, k })).filter(x => !R.multiDone[x.k]);
      const near = left.sort((a, b) => pd(a.p) - pd(b.p))[0];
      objInfo.text = `${st.text}（${o.points.length - left.length}/${o.points.length}）`;
      objInfo.pos = v3(near.p); objInfo.label = o.verb; showPillar(objInfo.pos);
      if (pd(near.p) < USE_R) {
        if (usingAt(xz(near.p))) { R.hold += dt; setPropState(R.props.get(key(near.p))!, 'active'); } else R.hold = Math.max(0, R.hold - dt * 0.5);
        if (meNear(xz(near.p))) objInfo.use = { verb: o.verb, p: R.hold / o.hold };
        if (R.hold >= o.hold) {
          R.multiDone[near.k] = true; R.hold = 0; setPropState(R.props.get(key(near.p))!, 'done'); burstAt(near.p);
          feed(`✔ ${o.verb} ${o.points.length - left.length + 1}/${o.points.length}`);
          if (R.multiDone.every(Boolean)) completeStep();
        }
      }
      break;
    }
    case 'defend': case 'hack': {
      const center = v3(o.at); objInfo.r = o.r;
      if (o.type === 'hack' && R.phase === 'interact') {
        objInfo.pos = center; objInfo.label = o.verb; showPillar(center);
        if (pd(o.at) < USE_R) {
          if (usingAt(xz(o.at))) R.hold += dt; else R.hold = Math.max(0, R.hold - dt * 0.5);
          if (meNear(xz(o.at))) objInfo.use = { verb: o.verb, p: R.hold / o.hold };
        }
        if (R.hold >= o.hold) {
          R.phase = 'defend'; setPropState(R.props.get(key(o.at))!, 'active'); showPillar(null);
          campaignSpawn(scale(o.roster), o.max, center, true, 2);
          feed('骇入中……守住终端'); Sfx.play('lock', 0, 0.6);
        }
        break;
      }
      showZone(center, o.r);
      const inside = humanWithin(xz(o.at), o.r);   // 圈里有任何一个能动的真人就算
      if (inside) R.defT += dt;
      animateZone(now, inside);
      objInfo.pos = center; objInfo.label = o.type === 'hack' ? '守住终端' : '守住区域';
      objInfo.outside = !inside; objInfo.prog = R.defT / o.time;
      objInfo.progText = `${o.type === 'hack' ? '骇入进度' : '坚守'} ${Math.floor(R.defT)}/${o.time} 秒${inside ? '' : '（已暂停）'}`;
      if (R.defT >= o.time) { if (o.type === 'hack') setPropState(R.props.get(key(o.at))!, 'done'); completeStep(); }
      break;
    }
    case 'kill': {
      objInfo.pos = null; showPillar(null);
      const n = aliveCount() + spawner.queue.length;
      objInfo.progText = `剩余敌人 ${n}`;
      if (!spawnPending() && aliveCount() === 0 && R.t > 1) completeStep();
      break;
    }
    case 'lift': {
      const L = moverByName(o.mover);
      if (!L) { objInfo.pos = null; objInfo.text = st.text + '（当前地图没有这台电梯）'; break; }
      const y0 = L.stops[0].y, y1 = L.stops[L.stops.length - 1].y, top = L.c.max.y;
      const deck = (a: { pos: Vec3 }) => Math.abs(a.pos.y - top) < 0.35 && a.pos.x > L.c.min.x && a.pos.x < L.c.max.x && a.pos.z > L.c.min.z && a.pos.z < L.c.max.z;
      const onDeck = deck(player);
      if (R.phase === 'interact') {
        // 登上平台 → 在平台上按住互动键启动
        objInfo.pos = new V3(L.pos.x, top, L.pos.z); objInfo.label = onDeck ? o.verb : '登上货运电梯'; showPillar(onDeck ? null : objInfo.pos);
        // 任何一个站在平台上的真人按住互动键都能启动
        const starter = bodies().some(a => targetable(a) && a.use && deck(a));
        if (bodies().some(a => targetable(a) && deck(a))) {
          if (starter) R.hold += dt; else R.hold = Math.max(0, R.hold - dt * 0.5);
          if (onDeck && !player.downed) objInfo.use = { verb: o.verb, p: R.hold / o.hold };
        }
        objInfo.prog = R.hold / o.hold;
        if (R.hold >= o.hold) {
          R.phase = 'defend'; showPillar(null);
          // 启动时不在平台上的真人传送上来（免得有人被落下）
          let n = 0; for (const a of bodies()) if (!deck(a)) { a.pos.set(L.pos.x + (n % 2 ? 1.6 : -1.6), top, L.pos.z + (n > 1 ? 1.6 : -1.6)); a.vel.set(0, 0, 0); n++; }
          placeMatesOn(L); goTo(L, L.stops.length - 1); mapEvent('pods:hide');
          R.liftQ = scale(o.roster); R.liftT = 3; R.liftMid = false;
          feed('<em style="color:#58f3ff">▲ 货运电梯启动</em>'); Sfx.play('ultReady', 0, 0.8);
        }
        break;
      }
      // 攀升中
      const y = L.pos.y, k = clamp((y - y0) / (y1 - y0), 0, 1);
      objInfo.pos = null; objInfo.prog = k; objInfo.progText = `攀升高度 ${Math.round(y)} / ${Math.round(y1)} m`;
      // 无人机的飞行高度带跟着平台一起往上走（已经在飞的也一起抬高）
      const map = currentMap.def!; map.airAlt[0] = top + 3; map.airAlt[1] = top + 14;
      for (const e of enemies) if (e.alive && e.type.flying && typeof e.ai.alt === 'number') e.ai.alt += L.delta.y;
      // 玩家留在平台上：平台四周相当于有护栏；万一掉下去（或被击退出去），放回平台中央
      for (const a of bodies()) {
        if (a.pos.y > top - 3) { a.pos.x = clamp(a.pos.x, L.c.min.x + 0.4, L.c.max.x - 0.4); a.pos.z = clamp(a.pos.z, L.c.min.z + 0.4, L.c.max.z - 0.4); }
        else { a.pos.set(L.pos.x, top, L.pos.z); a.vel.set(0, 0, 0); }
      }
      // 飞行敌人：从平台四周 26~34m 处、比平台高 6~11m 的地方出现
      let flying = 0; for (const e of enemies) if (e.alive && e.type.flying) flying++;
      R.liftT -= dt;
      if (R.liftQ.length && R.liftT <= 0 && flying < o.max) {
        const id = R.liftQ.shift()!, a = rand() * Math.PI * 2, r = 26 + rand() * 8;
        spawnEnemy(id, new V3(L.pos.x + Math.cos(a) * r, top + 6 + rand() * 5, L.pos.z + Math.sin(a) * r)); R.liftT = 3.2 + rand() * 1.6;
      }
      if (!R.liftMid && k > 0.5) { R.liftMid = true; if (o.mid) say(o.mid); }
      if (L.at === L.stops.length - 1) completeStep();
      break;
    }
    case 'boss': {
      objInfo.pos = null; showPillar(null);
      // Boss 自己提供的任务信息（例如「摧毁护盾发生塔（剩余 3）」「守住轨道上行信标」）
      const h = R.boss && R.boss.alive ? R.boss.ai.hud : null;
      if (h) {
        objInfo.text = h.text; objInfo.pos = h.pos; objInfo.label = h.label; objInfo.r = h.r || 0;
        if (h.prog >= 0) objInfo.prog = h.prog; if (h.progText) objInfo.progText = h.progText;
        if (h.pos) showPillar(h.pos);
      }
      // 阶段步骤：Boss 进入下一阶段就算完成（存档点在下一步）
      if (o.until && R.boss && R.boss.alive && (R.boss.ai.phase ?? 1) >= o.until) { completeStep(); break; }
      if (R.boss && !R.boss.alive) { if (R.doneT < 0) R.doneT = 0; R.doneT += dt; if (R.doneT > 2.5) { if (aliveCount() === 0 || R.doneT > 8) completeStep(); } }
      break;
    }
  }
}
function burstAt(_p: [number, number]) { Sfx.play('magIn', 0, 0.8); }

// ---------- 倒地与救援 ----------
// 只有一个真人（单人战役）：规则和原来一样 —— 有救援次数（简单 3 / 普通 2 / 困难 0）且有队友站着才倒地，20 秒内被 AI 扶起，否则失败
// 两个以上真人：倒地后 30 秒内可以被任何人扶起（真人按住互动键 1.5 秒，铁砧 ×1.5；或 AI 队友过来 2.2 秒）；
//   超时进入观战，到下一个存档点复活；困难难度不能被扶，倒地直接观战；全部真人都倒地 / 观战 → 任务失败（从存档点继续）
const solo = () => partyHumans().length <= 1;
hooks.actorDown = (a: Actor) => {
  if (!campaign.active) return false;
  if (solo()) {
    if (a !== (player as unknown as Actor)) return false;
    const can = campaign.revives > 0 && mates.some(m => m.active && !m.down);
    if (!can) return false;
    player.downed = true; player.downT = 0; player.hp = 0; player.rescueP = 0; player.reviveP = 0; ws.firing = false; ws.ads = false;
    document.body.classList.add('downed'); callout('playerDown');
    return true;
  }
  a.hp = 0; a.reviveP = 0; a.rescueP = 0; a.downT = 0;
  if (DIFF[campaign.difficulty].revives === 0) spectate(a);
  else {
    a.downed = true;
    if (a === (player as unknown as Actor)) { ws.firing = false; ws.ads = false; document.body.classList.add('downed'); callout('playerDown'); }
    else feed(`<em style="color:#ff8a7a">${a.name}</em> 倒下了 · 靠近按住 E 扶起`);
  }
  checkWipe();
  return true;
};
/** 进入观战：身体离场（敌人不再打他），本机玩家切到第三人称跟随队友 */
function spectate(a: Actor) {
  a.downed = false; a.spectating = true; a.hp = 0; a.reviveP = 0; a.rescueP = 0;
  if (a === (player as unknown as Actor)) {
    ws.firing = false; ws.ads = false; document.body.classList.remove('downed'); document.body.classList.add('spectating');
    feed('<em style="color:#ff8a7a">你已阵亡</em> · 观战中，到下一个存档点复活');
  } else { (a as RemoteActor).spectate?.(); feed(`<em style="color:#ff8a7a">${a.name}</em> 阵亡 · 下一个存档点复活`); }
}
function standUp(a: Actor, frac: number) {
  a.downed = false; a.hp = a.maxHp * frac; a.reviveP = 0; a.rescueP = 0; a.lastHurt = performance.now();
  if (a === (player as unknown as Actor)) { document.body.classList.remove('downed'); callout('revived'); refreshHud(); Sfx.play('heal', 0, 1); }
  else (a as RemoteActor).standUp?.(frac);
}
/** 存档点：观战中的真人在 at（还能动的真人）身边复活、满血 */
function respawnSpectators(at: Actor) {
  for (const a of partyHumans()) {
    if (!a.spectating) continue;
    if (a === (player as unknown as Actor)) {
      player.spectating = false; player.hp = player.maxHp; player.lastHurt = -1e9; player.vel.set(0, 0, 0);
      const c = nearestFree(...(cellOf(at.pos.x - Math.cos(at.yaw) * 1.5, at.pos.z + Math.sin(at.yaw) * 1.5) as [number, number]));   // 复活在他左手边的可走格子上
      player.pos.set(c[0] - NAV.ox + 0.5, at.pos.y, c[1] - NAV.oz + 0.5); player.yaw = at.yaw; player.pitch = 0;
      document.body.classList.remove('spectating'); vmScene.visible = true; resetWeapons(); refreshHud();
      feed('<em style="color:#9dff6a">✔ 你已复活</em>');
    } else { respawnRemote(a as RemoteActor, at.pos, at.yaw); feed(`<em style="color:#9dff6a">✔ ${a.name}</em> 复活`); }
  }
}
function checkWipe() { if (!solo() && partyHumans().every(a => a.downed || a.spectating)) fail(); }
function updateDowned(dt: number) {
  if (solo()) {
    if (!player.downed) return;
    player.downT += dt;
    if (player.rescueP >= 1) { standUp(player as unknown as Actor, 0.5); campaign.revives--; return; }
    if (player.downT > 20 || !mates.some(m => m.active && !m.down)) fail();
    return;
  }
  for (const a of partyHumans()) {
    if (!a.downed) continue;
    a.downT += dt;
    // 真人扶人：站在旁边按住互动键
    const rv = reviverNear(a.pos, 2.4, a);
    if (beamLink.target === a) a.reviveP += dt / HEROES.egret.passive.time;   // 白鹭的光束：2 秒扶起
    else if (rv) { a.reviveP += dt / 1.5 * reviveRate(rv); if (rv === (player as unknown as Actor)) { reviveInfo.target = a; reviveInfo.p = a.reviveP; } }
    else a.reviveP = Math.max(0, a.reviveP - dt * 1.3);
    if (a.reviveP >= 1 || a.rescueP >= 1) { standUp(a, 0.5); if (a !== (player as unknown as Actor)) feed(`<em style="color:#9dff6a">✔ ${a.name}</em> 被扶起`); continue; }
    if (a.downT > 30) spectate(a);
  }
  checkWipe();
}
/** 正在被扶起的远端角色显示单膝跪的扶人动作 */
function markRevivers() {
  for (const r of remotes) {
    const near = (q: { pos: Vec3 }) => Math.hypot(q.pos.x - r.pos.x, q.pos.z - r.pos.z) < 2.4;
    r.reviving = !!r.use && (partyHumans().some(a => a !== (r as unknown as Actor) && a.downed && near(a)) || mates.some(m => m.active && m.down && near(m)));
  }
}

// ---------- 失败 / 重试 / 完成 ----------
function fail() {
  if (game.mode !== 'play') return;
  game.mode = 'over'; ws.firing = false; document.body.classList.remove('playing', 'downed', 'spectating');
  if (document.pointerLockElement) document.exitPointerLock();
  stopSpawns(); clearDialogue();
  $('overTitle').innerHTML = '任务<span>失败</span>'; $('overSub').textContent = 'MISSION FAILED';
  $('overRes').innerHTML = `${R.ch!.sub} · ${R.ch!.title}<br>当前目标：${R.ch!.steps[R.i].text}`;
  showOverlay('over', 'fail'); Sfx.play('lose');
  RT.forEach(w => w.model.root.visible = false);
}
export function retryFromCheckpoint() {
  if (!R.ch) return;
  const cp = campaign.cp;
  resetEnemies(); resetOrbs(); resetTurret(); stopSpawns(); clearDialogue();
  currentMap.def?.ensureLoaded?.(cp.pos.x, cp.pos.z);   // 分区流式地图：先把存档点所在的分区加载好，再摆玩家和队友
  player.pos.copy(cp.pos); player.vel.set(0, 0, 0); player.yaw = cp.yaw; player.pitch = 0; player.hp = player.maxHp; player.downed = false; player.lastHurt = -1e9;
  player.spectating = false; player.reviveP = 0; player.rescueP = 0; vmScene.visible = true;
  document.body.classList.remove('downed', 'spectating');
  resetWeapons(); resetAbilities(); resetMatesNear(cp.pos, cp.yaw); resetRemotes(cp.pos, cp.yaw);
  campaign.deaths++; campaign.revives = DIFF[campaign.difficulty].revives;
  R.ending = false;
  enterStep(cp.step, true);
  enterPlay();
  banner('从存档点继续', R.ch.steps[cp.step].text);
}
function victory() {
  const ch = R.ch!;
  game.mode = 'over'; ws.firing = false; document.body.classList.remove('playing');
  if (document.pointerLockElement) document.exitPointerLock();
  campaign.unlocked = Math.max(campaign.unlocked, Math.min(CHAPTERS.length, R.idx + 2)); saveProgress();
  const secs = (performance.now() - campaign.t0) / 1000, acc = game.shots ? Math.round(game.hits / game.shots * 100) : 0;
  if (net.role === 'off') progressHooks.chapterWon?.({ chapter: R.idx, secs: Math.round(secs), kills: game.kills, difficulty: campaign.difficulty });   // 单机战绩（账号）
  $('overTitle').innerHTML = `${ch.sub}<span> 完成</span>`; $('overSub').textContent = ch.title;
  const last = R.idx + 1 >= CHAPTERS.length;
  $('overRes').innerHTML = `用时 <b>${Math.floor(secs / 60)}:${String(Math.floor(secs % 60)).padStart(2, '0')}</b>　击毁 <b>${game.kills}</b>　命中率 <b>${acc}%</b><br>`
    + `队友击毁 <b>${game.allyKills}</b>　炮台击毁 <b>${game.turretKills}</b>　读档 <b>${campaign.deaths}</b> 次<br>`
    + (last ? `<span style="display:block;margin-top:10px;letter-spacing:3px;color:#58f3ff">《零点协议》· 完</span><span style="opacity:.75;font-size:13px">棱镜小队：火花 · 铁砧 · 渡鸦　联合体指挥：光环<br>感谢游玩</span>`
            : `<span style="opacity:.8">下一章：${ch.next || '—'}</span>`);
  showOverlay('over', R.idx + 1 < CHAPTERS.length ? 'win' : 'last'); Sfx.play('win');
  RT.forEach(w => w.model.root.visible = false);
}
export function leaveCampaign() {
  if (cine.active) { cine.onEnd = null; skipCutscene(); }
  if (R.ch) { endLift(); mapEvent('campaign:end'); }   // 例如：重新打开天穹地图的两道闸门
  campaign.active = false; spawner.campaign = false; stopSpawns();
  clearMates(); clearDialogue(); showZone(null); showPillar(null);
  player.downed = false; player.spectating = false; R.ch = null; R.ending = false; vmScene.visible = true;
  document.body.classList.remove('campaign', 'downed', 'spectating');
}
// 白鹭的复苏：立刻扶起一个倒地的角色（真人走 standUp；AI 队友用它自己的 standUp）
hooks.reviveActor = (a: Actor, frac: number) => {
  if (!a.downed) return;
  if (a.kind === 'ai') (a as any).standUp?.(frac);
  else standUp(a, frac);
};
campaignApi.start = startChapter;
campaignApi.retry = retryFromCheckpoint;
campaignApi.next = () => startChapter(R.idx + 1);
campaignApi.leave = leaveCampaign;
campaignApi.fail = fail;
/** 测试与调试用 */
export const runnerState = R;

// =====================================================================
// 联网（M5d）：服务器把任务状态写进快照，客户端照着显示（目标面板、方位标记、互动提示、道具、守点圈、光柱）
// 客户端不跑任务逻辑（不判定完成、不刷怪），只显示；互动提示按自己离互动点的距离算
// =====================================================================
/** 任务状态快照：章节 / 步骤 / 阶段 + 目标面板 + 道具状态 + 守点圈 / 光柱 */
export interface CampWire {
  ch: number; i: number; s: 0 | 1; en: 0 | 1; ph: 0 | 1; md: number;
  ti: string; tx: string; pr: number; pt: string; pos: number[] | null; lb: string; out: 0 | 1; ty: string; r: number;
  uv: string; up: number;   // 当前能互动的动词（没有就是空）和互动进度
  ps: string;               // 每个道具的状态：i 待命 / a 进行中 / d 完成（顺序 = R.props 的顺序，两边创建顺序一样）
  z: number[] | null; zi: 0 | 1; pl: number[] | null;
}
const r2 = (v: number) => Math.round(v * 100) / 100;
export function campaignWire(): CampWire | null {
  if (!R.ch || !campaign.active) return null;
  const st = R.ch.steps[R.i], o = st?.obj;
  let uv = '', up = 0;
  if (R.started && !R.ending && o) {
    if (o.type === 'interact' || o.type === 'multi' || ((o.type === 'hack' || o.type === 'lift') && R.phase === 'interact')) { uv = (o as any).verb || ''; up = R.hold / ((o as any).hold || 1); }
  }
  let ps = ''; for (const p of R.props.values()) ps += p.state[0];
  const O = objInfo;
  return {
    ch: R.idx, i: R.i, s: R.started ? 1 : 0, en: R.ending ? 1 : 0, ph: R.phase === 'defend' ? 1 : 0, md: R.multiDone.reduce((a, b, k) => a | (b ? 1 << k : 0), 0),
    ti: O.title, tx: O.text, pr: r2(O.prog), pt: O.progText, pos: O.pos ? [r2(O.pos.x), r2(O.pos.y), r2(O.pos.z)] : null, lb: O.label, out: O.outside ? 1 : 0, ty: O.type, r: O.r,
    uv, up: r2(up), ps, z: propsView.zone, zi: propsView.inside ? 1 : 0, pl: propsView.pillar,
  };
}
const netUse = { verb: '', p: 0, inside: false };
const _zv = new V3(), _pv = new V3();
export function applyCampaignWire(w: CampWire | undefined) {
  if (!w || !R.ch || w.ch !== R.idx) return;
  R.i = Math.min(w.i, R.ch.steps.length - 1); R.started = !!w.s; R.ending = !!w.en; R.phase = w.ph ? 'defend' : 'interact';
  const o = R.ch.steps[R.i]?.obj;
  if (o?.type === 'multi') R.multiDone = o.points.map((_, k) => !!(w.md & (1 << k)));
  objInfo.title = w.ti; objInfo.text = w.tx; objInfo.prog = w.pr; objInfo.progText = w.pt; objInfo.label = w.lb; objInfo.outside = !!w.out; objInfo.type = w.ty; objInfo.r = w.r;
  objInfo.pos = w.pos ? (objInfo.pos || new V3()).set(w.pos[0], w.pos[1], w.pos[2]) : null;
  netUse.verb = w.uv; netUse.p = w.up; netUse.inside = !!w.zi;
  let k = 0;
  for (const p of R.props.values()) { const c = w.ps[k++]; const s = c === 'a' ? 'active' : c === 'd' ? 'done' : 'idle'; if (p.state !== s) setPropState(p, s); }
  showZone(w.z ? _zv.set(w.z[0], 0, w.z[1]) : null, w.z ? w.z[2] : 6);
  showPillar(w.pl ? _pv.set(w.pl[0], w.pl[1], w.pl[2]) : null);
}
/** 联网客户端每步：台词、自己的喊话、道具动画、互动提示（自己站在互动点旁边才显示） */
export function clientCampaignStep(dt: number) {
  if (!campaign.active || !R.ch) return;
  const now = performance.now();
  updateDialogue(dt); updateCallouts(dt);
  animateProps([...R.props.values()], dt, now); animateZone(now, netUse.inside);
  objInfo.use = null;
  if (netUse.verb && objInfo.pos && !player.downed && !player.spectating && !R.ending) {
    const lift = objInfo.type === 'lift', P = objInfo.pos;
    const near = lift ? Math.abs(player.pos.y - P.y) < 0.6 && Math.hypot(player.pos.x - P.x, player.pos.z - P.z) < 3.2 : meNear(P);
    if (near) objInfo.use = { verb: netUse.verb, p: netUse.p };
  }
}
