// 流程：开始 / 暂停 / 继续 / 结束结算 / 重开
import { $ } from '../core/util';
import { IS_TOUCH } from '../core/env';
import { Sfx } from '../core/audio';
import { game, ult, input, hooks, addUlt, buffs, type DamageSource } from './state';
import { resetPlayer } from './player';
import { resetSpawner, spawner } from './spawner';
import { resetPickups } from './pickups';
import { RT, ws, resetWeapons } from '../weapons/system';
import { resetVm } from '../weapons/vmstate';
import { resetEnemies } from '../enemies/manager';
import { resetOrbs } from '../enemies/common';
import { mapRef } from '../enemies/registry';
import { resetTurret } from '../ultimate/turret';
import { resetMovers } from '../world/movers';
import { refreshHud, clearFeed, feed, rebuildHud } from '../ui/hud';
import { MAPS } from '../world/maps';
import { loadMap, currentMap } from './maploader';
import { lockPointer, lock } from '../ui/input';
import { campaign, campaignApi, DIFF, saveProgress, type Difficulty } from '../campaign/state';
import { CHAPTERS, UPCOMING } from '../campaign/chapters';
import { HEROES, HERO_IDS, heroesForChapter, type HeroId } from '../heroes/defs';
import { applyHero } from '../heroes/abilities';
import { resetRemotes } from '../heroes/control/remote';
import { vmScene } from '../core/render';
import { weaponDef } from '../weapons/defs';
import { net } from '../net/state';

const show = (id: string, on: boolean) => $(id).classList.toggle('on', on);
/** 显示结算/失败面板；variant 决定按钮组合 */
export function showOverlay(id: string, variant: 'skirmish' | 'fail' | 'win' | 'last') {
  const vis: Record<string, string[]> = { skirmish: ['againBtn', 'menuBtn'], fail: ['retryBtn', 'menuBtn'], win: ['nextBtn', 'menuBtn'], last: ['menuBtn'] };
  for (const b of ['againBtn', 'menuBtn', 'retryBtn', 'nextBtn']) $(b).style.display = vis[variant].includes(b) ? '' : 'none';
  $('menuBtn').textContent = variant === 'skirmish' ? '换地图' : '返回菜单';
  show(id, true);
}
/** 进入游玩状态：隐藏菜单、锁定鼠标、全屏 */
export function enterPlay() {
  game.mode = 'play'; document.body.classList.add('playing');
  show('menu', false); show('pause', false); show('over', false);
  if (IS_TOUCH) { document.documentElement.requestFullscreen?.().catch(() => {}); (screen.orientation as any)?.lock?.('landscape').catch(() => {}); }
  else lockPointer();
}

export function resetGame() {
  const map = mapRef.map!;
  // 先换英雄（决定生命、武器栏），再重置玩家与武器
  applyHero(heroForStart()); rebuildHud();
  resetPlayer(map.playerStart, map.playerYaw); vmScene.visible = true;
  Object.assign(game, { kills: 0, shots: 0, hits: 0, crits: 0, t0: performance.now(), dmgTaken: 0, dmgDealt: 0, ultsUsed: 0, turretKills: 0 });
  ult.charge = 0; buffs.weakUntil = 0; for (const k in input.keys) input.keys[k] = false; input.moveX = input.moveY = 0;
  resetWeapons(); resetVm(); resetEnemies(); resetOrbs(); resetTurret(); resetPickups(); resetMovers();
  map.reset?.();   // 分区流式地图：同步换回出生区（要在出怪之前，出生点列表才是对的）
  resetRemotes(map.playerStart, map.playerYaw);   // 远端角色（镜像分身）回到出生点旁边
  clearFeed(); resetSpawner(); refreshHud();
}
export function startGame() {
  Sfx.init();
  if (selected.mode === 'campaign') { campaignApi.start(selected.chapter); return; }
  if (campaign.active) campaignApi.leave();
  game.dmgMul = 1;
  if (currentMap.id !== selected.id) loadMap(selected.id);
  resetGame(); enterPlay();
}
export function pauseGame() {
  if (game.mode !== 'play') return; game.mode = 'pause'; ws.firing = false; ws.ads = false; show('pause', true);
  // 联机对局（合作战役 / PVP）没有「本地重新开始」这个概念——权威状态在服务器，本地重开地图/重置角色
  // 只会和服务器后续的快照打架，表现成「进入不同房间或其他模式」的错乱。联机时直接把这个按钮藏起来。
  $('restartBtn2').style.display = net.role === 'client' ? 'none' : '';
  if (document.pointerLockElement) document.exitPointerLock();
}
export function resumeGame() { game.mode = 'play'; show('pause', false); Sfx.init(); if (!IS_TOUCH && !lock.noLock) lockPointer(); }
export function endGame(win: boolean) {
  if (game.mode === 'over') return;
  if (campaign.active) { if (!win) campaignApi.fail(); return; }
  game.mode = 'over'; ws.firing = false; document.body.classList.remove('playing');
  if (document.pointerLockElement) document.exitPointerLock();
  const secs = (performance.now() - game.t0) / 1000, acc = game.shots ? Math.round(game.hits / game.shots * 100) : 0;
  $('overTitle').innerHTML = win ? '胜<span>利</span>' : '战<span>败</span>'; $('overSub').textContent = win ? 'VICTORY' : 'DEFEAT';
  $('overRes').innerHTML = `击毁 <b>${game.kills}</b> / ${game.total}　用时 <b>${Math.floor(secs / 60)}:${String(Math.floor(secs % 60)).padStart(2, '0')}</b><br>`
    + `命中率 <b>${acc}%</b>　暴击 <b>${game.crits}</b>　承受伤害 <b>${Math.round(game.dmgTaken)}</b><br>`
    + `轨道炮台 <b>${game.ultsUsed}</b> 次　炮台击杀 <b>${game.turretKills}</b>`;
  showOverlay('over', 'skirmish'); Sfx.play(win ? 'win' : 'lose');
  RT.forEach(w => w.model.root.visible = false);
}
function onEnemyKilled(name: string, crit: boolean, source: DamageSource) {
  if (source === 'player') addUlt(ult.gainPerKill);
  if (source === 'self') feed(`${name} <em style="color:#ff8a5a">自爆</em>`);
  else feed(`${source === 'turret' ? '<em style="color:#58f3ff">炮台</em>' : source === 'ally' ? '<em style="color:#4ee6c8">队友</em>' : '你'} ${crit ? '<em>✦ 暴击</em>' : '▸'} ${name}`);
  refreshHud();
  if (!spawner.campaign && game.kills >= game.total) setTimeout(() => endGame(true), 900);
}
/** 结算/暂停后回到主菜单（菜单背景显示当前地图） */
export function returnToMenu() {
  game.mode = 'menu'; ws.firing = false; ws.ads = false; document.body.classList.remove('playing');
  show('over', false); show('pause', false); show('menu', true);
  if (document.pointerLockElement) document.exitPointerLock();
  resetEnemies(); resetTurret(); resetOrbs(); RT.forEach(w => w.model.root.visible = false);
  if (campaign.active) campaignApi.leave();
  renderMenu();
}
// ---------- 选图 / 选章 ----------
export const selected = { id: 'plaza', mode: 'campaign' as 'campaign' | 'skirmish', chapter: 0, hero: 'spark' as HeroId, force: false };
export const HERO_KEY = 'pulse-strike-hero';
try { const h = localStorage.getItem(HERO_KEY) as HeroId; if (h && HEROES[h]) selected.hero = h; } catch { /* 隐私模式 */ }
/** 这一局实际用的英雄：战役里剧情还没登场的英雄不能选，退回火花（自动测试可以 force 强制指定） */
export function heroForStart(): HeroId {
  if (selected.force || selected.mode === 'skirmish') return selected.hero;
  return heroesForChapter(campaign.active ? campaign.chapter : selected.chapter).includes(selected.hero) ? selected.hero : 'spark';
}
/**
 * 菜单（v9.9）：画面由 ui/menu.ts 负责（首页大按钮 + 战役 / 遭遇战 / 联机 / 设置子页面）。
 * 这里只留一个接口：flow 需要刷新菜单时调用（服务器上没有菜单，接口是空的）
 */
export const menuApi = { render: () => {}, show: (_screen: string) => {} };
function renderMenu() { menuApi.render(); }
/** 选中地图：显示加载提示，下一帧再构建（让提示先画出来）；构建完成后菜单背景就是这张图 */
export function selectMap(id: string, sync = false) {
  if (selected.mode === 'skirmish') { selected.id = id; renderMenu(); }
  if (currentMap.id === id) return;
  const boot = (globalThis as any).__boot;
  const run = () => { loadMap(id); boot?.hide(); };
  if (sync || !boot) { run(); return; }
  boot.busy('正在构建地图…');
  setTimeout(run, 40);   // 先让遮罩画出来，再构建（构建时主线程被占住）
}
export function initFlow(initialMap: string) {
  hooks.pause = pauseGame; hooks.endGame = endGame; hooks.onEnemyKilled = onEnemyKilled;
  selected.id = MAPS.some(m => m.id === initialMap) ? initialMap : 'plaza';
  selected.chapter = Math.min(campaign.unlocked - 1, CHAPTERS.length - 1);
  renderMenu();
  $('menuBtn').addEventListener('click', returnToMenu);
  $('menuBtn2').addEventListener('click', returnToMenu);
  $('againBtn').addEventListener('click', startGame);
  $('restartBtn2').addEventListener('click', () => { if (net.role === 'client') return; if (campaign.active) campaignApi.retry(); else startGame(); });
  $('retryBtn').addEventListener('click', () => campaignApi.retry());
  $('nextBtn').addEventListener('click', () => { selected.chapter = Math.min(selected.chapter + 1, CHAPTERS.length - 1); campaignApi.next(); });
  $('resumeBtn').addEventListener('click', resumeGame);
}
