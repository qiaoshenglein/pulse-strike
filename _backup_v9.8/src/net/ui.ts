// 联机界面（M5b）：主菜单的「联机」页（服务器地址、创建 / 加入房间、大厅）+ 游戏中右上角的联机状态栏
// 地址栏参数（联网自动测试用）：?net=1&server=ws://…/ws&name=…&hero=…&create=1&chapter=1&diff=normal&join=1234&expect=2&bot=1&render=0
import { $ } from '../core/util';
import { game, player, ult } from '../game/state';
import { abil } from '../heroes/abilities';
import { campaign, DIFF, type Difficulty } from '../campaign/state';
import { CHAPTERS } from '../campaign/chapters';
import { HEROES, HERO_IDS, heroesForChapter, type HeroId } from '../heroes/defs';
import { sim } from '../core/simclock';
import { net } from './state';
import { DEFAULT_PORT, MAX_PLAYERS } from './proto';
import { nc, netStats, connect, disconnect, lobbySet, requestStart, isHost, remoteViews, resetNetStats, enemyViews, netSkip, tickOverlay } from './client';
import { cine } from '../campaign/cutscene';
import { netHooks } from './state';
import { runnerState as R, objInfo } from '../campaign/runner';
import { startBot, stopBot, botStats } from './bot';
import { lock, lockPointer } from '../ui/input';
import { IS_TOUCH } from '../core/env';

const KEY = 'pulse-net-ui';
const q = new URLSearchParams(location.search);
const auto = {
  on: q.has('net'), create: q.get('create') === '1', join: q.get('join') || '', expect: Number(q.get('expect') || 0), bot: q.get('bot') === '1',
  campaign: q.get('campaign') === '1',   // 联网战役测试：机器人用单机自动测试员的「做任务」逻辑（读目标、寻路、交战、按互动、扶人）
  chapter: Math.max(1, Number(q.get('chapter') || 1)) - 1, diff: (q.get('diff') || '') as Difficulty | '', hero: (q.get('hero') || '') as HeroId | '', started: false,
};
function defaultUrl() {
  if (q.get('server')) return q.get('server')!;
  // 页面由游戏服务器提供时（M5e 部署后）：同一个地址；开发服务器（5173）或本地文件：本机 8080 端口
  const devPort = ['5173', '5198', '5199'].includes(location.port) || location.protocol === 'file:';   // 端口为空（80 / 443，nginx 后面）时用同一个地址
  const host = location.hostname || '127.0.0.1';
  return devPort ? `ws://${host}:${DEFAULT_PORT}/ws` : `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
}
let saved: { url?: string; name?: string } = {};
try { saved = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { /* 忽略 */ }

let tab: HTMLButtonElement, panel: HTMLDivElement, lobbyEl: HTMLDivElement, msgEl: HTMLDivElement, formEl: HTMLDivElement, hud: HTMLDivElement;
let active = false;

export function initNetUi() {
  const modes = document.querySelector('#menu .modes'); if (!modes) return;
  tab = document.createElement('button'); tab.className = 'modeTab'; tab.dataset.mode = 'net'; tab.textContent = '联机';
  modes.appendChild(tab);
  tab.addEventListener('click', (e) => { e.stopPropagation(); openTab(); });
  // 点「战役」「遭遇战」：关掉联机页（菜单本身由 game/flow.ts 处理）
  modes.querySelectorAll<HTMLElement>('.modeTab').forEach(t => { if (t !== tab) t.addEventListener('click', () => closeTab()); });

  panel = document.createElement('div'); panel.id = 'netPanel'; panel.style.display = 'none';
  panel.innerHTML = `
    <div id="netForm" class="qsel" style="display:grid;grid-template-columns:auto 1fr;gap:6px 10px;align-items:center;text-align:left;max-width:560px;margin:8px auto">
      <span>服务器</span><input id="netUrl" style="padding:5px 8px;font:inherit">
      <span>昵称</span><input id="netName" maxlength="12" style="padding:5px 8px;font:inherit">
      <span>房间号</span><span><input id="netRoom" maxlength="4" placeholder="加入时填" style="width:90px;padding:5px 8px;font:inherit">
        <button class="btn" id="netCreate" style="margin:0 6px;padding:6px 16px">创建房间</button><button class="btn ghost" id="netJoin" style="margin:0;padding:6px 16px">加入</button></span>
    </div>
    <div id="netLobby"></div>
    <div id="netMsg" style="min-height:20px;margin:6px;color:#ffb02a"></div>
    <div style="opacity:.6;font-size:12px">联机：2–4 人一起打战役（章节解锁按房主的进度）。房主可以跳过台词和过场；其他人按回车只跳过自己屏幕上的字幕。<br>服务器：在项目目录运行 <b>npm run server</b>（默认端口 ${DEFAULT_PORT}）</div>`;
  const anchor = document.getElementById('startBtn'); anchor?.parentElement?.insertBefore(panel, anchor);
  formEl = $('netForm') as HTMLDivElement; lobbyEl = $('netLobby') as HTMLDivElement; msgEl = $('netMsg') as HTMLDivElement;
  ($('netUrl') as HTMLInputElement).value = saved.url || defaultUrl();
  ($('netName') as HTMLInputElement).value = q.get('name') || saved.name || '玩家' + Math.floor(Math.random() * 900 + 100);
  $('netCreate').addEventListener('click', (e) => { e.stopPropagation(); go(true); });
  $('netJoin').addEventListener('click', (e) => { e.stopPropagation(); go(false); });
  lobbyEl.addEventListener('click', onLobbyClick);
  for (const id of ['netUrl', 'netName', 'netRoom']) $(id).addEventListener('keydown', (e) => e.stopPropagation());   // 输入框里打字不要触发游戏按键

  hud = document.createElement('div'); hud.id = 'netHud';
  hud.style.cssText = 'position:fixed;right:10px;top:46px;z-index:40;padding:4px 10px;background:rgba(8,14,24,.6);color:#cfe8ff;font:12px/1.5 Rajdhani,"Microsoft YaHei",sans-serif;border-left:2px solid #58f3ff;pointer-events:none;display:none;white-space:pre';
  document.body.appendChild(hud);

  // 开局消息是异步到的（不在点击里），浏览器不让那时锁鼠标：进游戏后点一下画面再锁
  document.addEventListener('mousedown', () => { if (net.role === 'client' && game.mode === 'play' && !document.pointerLockElement && !IS_TOUCH && !auto.on) { lock.noLock = false; lockPointer(); } }, true);
  nc.onChange = render;
  setInterval(tick, 250);
  (window as any).__net = {
    nc, stats: () => statsSnapshot(), resetStats: resetNetStats, connect, disconnect, startBot, stopBot,
    // 联网自动测试：模拟掉线（直接断开连接，不发「离开」）/ 用同一个令牌重连
    drop: () => { auto.join = nc.lastRoom || nc.lobby?.room || ''; auto.create = false; nc.ws?.close(); },
    rejoin: () => { if (!auto.join) auto.join = nc.lastRoom; go(false); },
  };
  if (auto.on) { openTab(); if (q.get('render') === '0') { sim.render = false; sim.renderEvery = 0; } if (auto.create || auto.join) setTimeout(() => go(auto.create), 300); }
}

function openTab() {
  active = true;
  document.querySelectorAll<HTMLElement>('#menu .modeTab').forEach(t => t.classList.toggle('on', t === tab));
  for (const id of ['campPanel', 'skirPanel', 'startBtn']) { const el = document.getElementById(id); if (el) el.style.display = 'none'; }
  const hs = document.querySelector<HTMLElement>('#menu .qsel.hero'); if (hs) hs.style.display = 'none';
  panel.style.display = ''; render();
}
function closeTab() {
  active = false; panel.style.display = 'none';
  const sb = document.getElementById('startBtn'); if (sb) sb.style.display = '';
  const hs = document.querySelector<HTMLElement>('#menu .qsel.hero'); if (hs) hs.style.display = '';
}

function go(create: boolean) {
  const url = ($('netUrl') as HTMLInputElement).value.trim(), name = ($('netName') as HTMLInputElement).value.trim() || '玩家';
  const room = create ? '' : (auto.join || ($('netRoom') as HTMLInputElement).value.trim());
  if (!create && !/^\d{4}$/.test(room)) { msgEl.textContent = '房间号是 4 位数字'; return; }
  try { localStorage.setItem(KEY, JSON.stringify({ url, name })); } catch { /* 忽略 */ }
  let token = '';
  try { const t = JSON.parse(sessionStorage.getItem('pulse-net-token') || '{}'); if (t.room === room) token = t.token; } catch { /* 忽略 */ }
  const unlocked = auto.on && auto.create ? CHAPTERS.length : campaign.unlocked;
  connect(url, { name, create, room: room || undefined, token: token || undefined, hero: auto.hero || undefined, unlocked });
}

function render() {
  if (!panel) return;
  const L = nc.lobby, inRoom = (nc.status === 'lobby' || nc.status === 'game') && L;
  formEl.style.display = inRoom ? 'none' : 'grid';
  msgEl.textContent = nc.status === 'connecting' ? '连接中…' : nc.err;
  if (!inRoom) { lobbyEl.innerHTML = ''; return; }
  const me = L!.players.find(p => p.slot === nc.slot), host = isHost();
  const taken = new Set(L!.players.filter(p => p.slot !== nc.slot).map(p => p.hero));
  const avail = heroesForChapter(L!.chapter);
  const rows = L!.players.map(p => `<div style="padding:3px 0;${p.slot === nc.slot ? 'color:#58f3ff' : ''}">${p.host ? '★ ' : ''}${esc(p.name)} · <b style="color:${HEROES[p.hero].color}">${HEROES[p.hero].name}</b>${p.conn ? '' : ' <em style="color:#ff8a7a">（断线）</em>'}</div>`).join('');
  const heroBtns = HERO_IDS.map(id => {
    const ok = avail.includes(id) && !taken.has(id);
    return `<button data-act="hero" data-v="${id}" class="${me?.hero === id ? 'on' : ''}${ok ? '' : ' lock'}" ${ok ? '' : 'disabled'} title="${!avail.includes(id) ? '这一章还没登场' : taken.has(id) ? '已被队友选了' : HEROES[id].role}">${HEROES[id].name}</button>`;
  }).join('');
  const chapBtns = CHAPTERS.map((c, i) => `<button data-act="chap" data-v="${i}" class="${i === L!.chapter ? 'on' : ''}" ${host && i < L!.maxChapter ? '' : 'disabled'}>${i + 1}. ${c.title}</button>`).join('');
  const diffBtns = (Object.keys(DIFF) as Difficulty[]).map(d => `<button data-act="diff" data-v="${d}" class="${d === L!.diff ? 'on' : ''}" ${host ? '' : 'disabled'}>${DIFF[d].label}</button>`).join('');
  lobbyEl.innerHTML = `
    <div style="font-size:20px;letter-spacing:3px;margin:6px 0">房间 <b style="color:#58f3ff">${L!.room}</b> <span style="font-size:13px;opacity:.7">把房间号告诉朋友 · ${L!.players.length}/${MAX_PLAYERS} 人</span></div>
    <div style="margin:6px auto;max-width:420px;text-align:left">${rows}</div>
    <div class="qsel hero">我的英雄 <span>${heroBtns}</span></div>
    <div class="qsel">章节 <span>${chapBtns}</span></div>
    <div class="qsel diff">难度 <span>${diffBtns}</span></div>
    ${L!.state === 'game' ? '<div style="margin:8px;color:#9dff6a">游戏进行中…</div>' : host ? '<button class="btn" data-act="start">开始</button>' : '<div style="margin:8px;opacity:.8">等房主开始</div>'}
    <button class="btn ghost" data-act="leave">离开房间</button>`;
}
const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
function onLobbyClick(e: MouseEvent) {
  const b = (e.target as HTMLElement).closest<HTMLElement>('[data-act]'); if (!b) return;
  e.stopPropagation();
  const v = b.dataset.v || '';
  switch (b.dataset.act) {
    case 'hero': lobbySet({ hero: v as HeroId }); break;
    case 'chap': lobbySet({ chapter: Number(v) }); break;
    case 'diff': lobbySet({ diff: v as Difficulty }); break;
    case 'start': requestStart(); break;
    case 'leave': disconnect(); break;
  }
}

let wasGame = false, campBot = false, botApi: { netBot(on: boolean): void } | null = null;
function tick() {
  // 自动测试：房主等到人齐了自动开始；所有人开局后开始乱走
  const L = nc.lobby;
  if (auto.on && L && nc.status === 'lobby' && isHost() && !auto.started) {
    if (L.chapter !== auto.chapter && auto.chapter < L.maxChapter) lobbySet({ chapter: auto.chapter });
    else if (auto.diff && L.diff !== auto.diff) lobbySet({ diff: auto.diff });
    else if (L.players.filter(p => p.conn).length >= Math.max(1, auto.expect)) { auto.started = true; requestStart(); }
  }
  if (auto.bot && net.role === 'client' && game.mode === 'play') {
    if (auto.campaign) { if (!campBot) { campBot = true; import('../dev/autotest').then(m => { m.netBot(true); netHooks.onRetry = m.netBotReset; botApi = m; }); } }
    else startBot();
  }
  if (auto.bot && net.role === 'client' && cine.active) netSkip();   // 机器人：过场一开始就跳过
  tickOverlay();
  // 游戏中回到了主菜单（暂停菜单里点「返回菜单」）：离开房间；断线回到菜单：打开联机页显示原因
  const inGame = net.role === 'client' && game.mode !== 'menu';
  if (wasGame && !inGame) { if (net.role === 'client') disconnect(); openTab(); }
  wasGame = inGame;
  if (net.role !== 'client') { stopBot(); if (campBot) { campBot = false; botApi?.netBot(false); } }
  // 状态栏
  if (net.role === 'client' && game.mode !== 'menu') {
    const S = netStats, n = L?.players.length || 1;
    const age = S.lastSnap ? performance.now() - S.lastSnap : 0;
    hud.style.display = '';
    hud.textContent = `联机 · 房间 ${L?.room || '—'} · ${n} 人 · 延迟 ${Math.round(S.rtt)}ms${age > 1500 ? ' · ⚠ 服务器没有响应' : ''}${!document.pointerLockElement && !IS_TOUCH && !auto.on && game.mode === 'play' ? ' · 点一下画面锁定鼠标' : ''}\n`
      + (L?.players.map(p => `${p.slot === nc.slot ? '▸ ' : '  '}${p.name}（${HEROES[p.hero].name}）${p.conn ? '' : ' 断线'}`).join('\n') || '');
  } else hud.style.display = 'none';
}

function statsSnapshot() {
  const S = netStats, secs = Math.max(0.001, (performance.now() - S.t0) / 1000);
  return {
    status: nc.status, role: net.role, slot: nc.slot, room: nc.lobby?.room || '', mode: game.mode, serverMode: nc.serverMode,
    rtt: Math.round(S.rtt), rttAvg: Math.round(S.rttAvg), rttMax: Math.round(S.rttMax),
    secs: Math.round(secs), snaps: S.snaps, snapRate: Math.round(S.snaps / secs * 10) / 10, snapGapMax: Math.round(S.snapGapMax),
    kbIn: Math.round(S.bytesIn / 1024), kbOut: Math.round(S.bytesOut / 1024), kbpsIn: Math.round(S.bytesIn / 1024 / secs * 10) / 10, kbpsOut: Math.round(S.bytesOut / 1024 / secs * 10) / 10,
    corr: S.corr, corrMax: Math.round(S.corrMax * 100) / 100, corrAvg: S.corr ? Math.round(S.corrSum / S.corr * 100) / 100 : 0, replayed: S.replayed, seq: nc.seq,
    stallMax: Math.round(S.stallMax), stalls: S.stalls,
    hitsSent: S.hitsSent, kills: S.kills, hurts: S.hurts, hurtDmg: Math.round(S.hurtDmg), casts: S.casts, downs: S.downs, hero: abil.hero.id, hp: Math.round(player.hp), ult: Math.round(ult.charge), downed: player.downed, spectating: player.spectating,
    srvEnemies: S.srvEnemies, localEnemies: S.localEnemies, mismatchPct: S.samples ? Math.round(S.mismatch / S.samples * 1000) / 10 : 0,
    pos: [Math.round(playerPos()[0] * 100) / 100, Math.round(playerPos()[1] * 100) / 100, Math.round(playerPos()[2] * 100) / 100],
    views: remoteViews(), enemies: enemyViews(), bot: botStats(),
    wins: S.wins, retries: S.retries, skips: S.skips, chapter: R.ch ? R.idx + 1 : 0, step: R.ch ? R.i + 1 : 0, objText: objInfo.text,
  };
}
const playerPos = () => [player.pos.x, player.pos.y, player.pos.z];
