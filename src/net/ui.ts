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
import { DEFAULT_PORT, MAX_CAMPAIGN_PLAYERS, MAX_PVP_PLAYERS, PVP_TEAM_SIZE, type LobbyInfo } from './proto';
import { nc, netStats, connect, disconnect, lobbySet, lobbyMove, lobbyAddBot, lobbyKick, requestStart, isHost, remoteViews, resetNetStats, enemyViews, netSkip, tickOverlay, scoreboardRows } from './client';
import { cine } from '../campaign/cutscene';
import { netHooks } from './state';
import { runnerState as R, objInfo } from '../campaign/runner';
import { startBot, stopBot, botStats } from './bot';
import { lock, lockPointer, inputHooks } from '../ui/input';
import { IS_TOUCH } from '../core/env';
import { account, loggedIn, onAccountChange, serverWsUrl, apiBase } from './account';
import { menu, showScreen } from '../ui/menu';
import { mountLobbyChat, chat } from './chat';

const KEY = 'pulse-net-ui';
const q = new URLSearchParams(location.search);
const auto = {
  on: q.has('net'), create: q.get('create') === '1', join: q.get('join') || '', expect: Number(q.get('expect') || 0), bot: q.get('bot') === '1',
  campaign: q.get('campaign') === '1',   // 联网战役测试：机器人用单机自动测试员的「做任务」逻辑（读目标、寻路、交战、按互动、扶人）
  pvp: q.get('pvp') === '1',   // PVP 对战测试：房主自动把大厅切到 PVP 模式（见 tick() 里的大厅自动化）
  chapter: Math.max(1, Number(q.get('chapter') || 1)) - 1, diff: (q.get('diff') || '') as Difficulty | '', hero: (q.get('hero') || '') as HeroId | '', started: false,
};
let saved: { url?: string; name?: string } = {};
try { saved = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { /* 忽略 */ }

let panel: HTMLDivElement, lobbyEl: HTMLDivElement, msgEl: HTMLDivElement, formEl: HTMLDivElement, hud: HTMLDivElement;
let scoreboardEl: HTMLDivElement, pauseInfoEl: HTMLDivElement, scoreboardHeld = false;
let active = false;
/** 战绩板内容（Tab 悬浮层、暂停面板共用这一份渲染）：没联机时返回空字符串 */
function scoreboardHtml(): string {
  const rows = scoreboardRows(); if (!rows.length) return '';
  const pvp = net.pvp;
  const cell = (html: string, grow = 1) => `<div style="flex:${grow};padding:2px 10px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${html}</div>`;
  const head = `<div style="display:flex;font-size:12px;opacity:.6;letter-spacing:1px;border-bottom:1px solid rgba(255,255,255,.18);padding-bottom:5px;margin-bottom:4px">`
    + cell('玩家', 2) + cell('英雄') + cell('生命') + (pvp ? cell('击杀') + cell('死亡') : '') + `</div>`;
  const body = rows.map(r => `<div style="display:flex;align-items:center;padding:3px 0;${r.me ? 'background:rgba(88,243,255,.12)' : ''}">`
    + cell(`${r.host ? '★ ' : ''}${esc(r.name)}${r.conn ? '' : ' <span style="color:#ff8a7a">(断线)</span>'}`, 2)
    + cell(`<span style="color:${HEROES[r.hero].color}">${HEROES[r.hero].name}</span>`)
    + cell(`${Math.max(0, Math.ceil(r.hp))}/${r.maxHp || 0}`)
    + (pvp ? cell(String(r.kills)) + cell(String(r.deaths)) : '')
    + `</div>`).join('');
  return `<div style="font:15px/1.5 Rajdhani,'Microsoft YaHei',sans-serif;color:#cfe8ff;min-width:300px"><div style="font-size:13px;letter-spacing:2px;opacity:.75;margin-bottom:6px">${pvp ? '战绩 · PVP' : '战绩'}</div>${head}${body}</div>`;
}

export function initNetUi() {
  panel = document.createElement('div'); panel.id = 'netPanel';
  panel.innerHTML = `
    <div id="netForm" class="netForm">
      <span>服务器</span><input id="netUrl" spellcheck="false">
      <span>昵称</span><input id="netName" maxlength="12">
      <span>房间号</span><input id="netRoom" maxlength="4" placeholder="加入朋友的房间时填" style="width:180px" inputmode="numeric">
      <div class="netBtns"><button class="btn" id="netCreate">创建房间</button><button class="btn ghost" id="netJoin">加入</button></div>
    </div>
    <div id="netLobby"></div>
    <div id="lobbyChatSlot" style="display:none"></div>
    <div id="netMsg" style="min-height:20px;margin:8px 0;color:#ffb02a"></div>
    <div class="netNote" id="netNote"></div>`;
  $('netSlot').appendChild(panel);
  formEl = $('netForm') as HTMLDivElement; lobbyEl = $('netLobby') as HTMLDivElement; msgEl = $('netMsg') as HTMLDivElement;
  ($('netUrl') as HTMLInputElement).value = saved.url || serverWsUrl();
  ($('netName') as HTMLInputElement).value = q.get('name') || saved.name || '玩家' + Math.floor(Math.random() * 900 + 100);
  $('netCreate').addEventListener('click', (e) => { e.stopPropagation(); go(true); });
  $('netJoin').addEventListener('click', (e) => { e.stopPropagation(); go(false); });
  lobbyEl.addEventListener('click', onLobbyClick);
  for (const id of ['netUrl', 'netName', 'netRoom']) $(id).addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') go(id !== 'netRoom' ? !($('netRoom') as HTMLInputElement).value.trim() : false); });   // 输入框里打字不要触发游戏按键
  // 服务器地址改了：账号也跟着换服务器（账号存在联网服务器上）
  $('netUrl').addEventListener('change', () => { const v = ($('netUrl') as HTMLInputElement).value.trim(); try { const s = JSON.parse(localStorage.getItem(KEY) || '{}'); s.url = v; localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* 忽略 */ } });
  menu.onShow.net = () => { active = true; syncForm(); render(); };
  menu.onHide.net = () => { active = false; };
  onAccountChange(() => { if (!loggedIn() && !nc.ws) { /* 退出登录：昵称恢复可改 */ } syncForm(); });
  hud = document.createElement('div'); hud.id = 'netHud';
  hud.style.cssText = 'position:fixed;right:10px;top:46px;z-index:40;padding:4px 10px;background:rgba(8,14,24,.6);color:#cfe8ff;font:12px/1.5 Rajdhani,"Microsoft YaHei",sans-serif;border-left:2px solid #58f3ff;pointer-events:none;display:none;white-space:pre';
  document.body.appendChild(hud);
  // 战绩板（v9.11）：按住 Tab 悬浮显示；在线模式暂停时直接嵌进暂停面板里，不用额外弹一层
  scoreboardEl = document.createElement('div'); scoreboardEl.id = 'scoreboard';
  scoreboardEl.style.cssText = 'position:fixed;top:70px;left:50%;transform:translateX(-50%);z-index:36;padding:12px 18px;background:rgba(8,14,24,.85);border:1px solid rgba(88,243,255,.35);display:none;pointer-events:none';
  document.body.appendChild(scoreboardEl);
  pauseInfoEl = document.createElement('div'); pauseInfoEl.id = 'pauseNetInfo'; pauseInfoEl.style.cssText = 'margin-top:16px;text-align:left';
  document.querySelector('#pause .panel')?.appendChild(pauseInfoEl);
  inputHooks.scoreboard = (show) => {
    scoreboardHeld = show && net.role === 'client' && game.mode === 'play';
    scoreboardEl.style.display = scoreboardHeld ? 'block' : 'none';
    if (scoreboardHeld) scoreboardEl.innerHTML = scoreboardHtml();
  };

  // 开局消息是异步到的（不在点击里），浏览器不让那时锁鼠标：进游戏后点一下画面再锁
  document.addEventListener('mousedown', () => { if (net.role === 'client' && game.mode === 'play' && !document.pointerLockElement && !IS_TOUCH && !auto.on) { lock.noLock = false; lockPointer(); } }, true);
  nc.onChange = render;
  setInterval(tick, 250);
  (window as any).__net = {
    nc, stats: () => statsSnapshot(), resetStats: resetNetStats, connect, disconnect, startBot, stopBot,
    // 联网自动测试：模拟掉线（直接断开连接，不发「离开」）/ 用同一个令牌重连
    drop: () => { auto.join = nc.lastRoom || nc.lobby?.room || ''; auto.create = false; nc.ws?.close(); },
    rejoin: () => { if (!auto.join) auto.join = nc.lastRoom; go(false); },
    // 聊天（v9.10）：发一条 / 读本机收到的聊天
    chat: (s: string) => chat.send?.(s), chatLog: () => chat.msgs.map(m => ({ sys: !!m.sys, name: m.name, text: m.text, slot: m.slot })),
  };
  if (auto.on) { openTab(); if (q.get('render') === '0') { sim.render = false; sim.renderEvery = 0; } if (auto.create || auto.join) setTimeout(() => go(auto.create), 300); }
}

function openTab() { if (menu.screen !== 'net') showScreen('net'); else render(); }
/** 登录了：昵称固定成账号名；游客：昵称可以改，名字旁边会标「游客」 */
function syncForm() {
  const n = $('netName') as HTMLInputElement;
  if (loggedIn()) { n.value = account.name; n.readOnly = true; n.title = '登录后联机用账号名'; }
  else { n.readOnly = false; n.title = ''; if (n.value === account.name && !n.value) n.value = saved.name || ''; }
  const note = $('netNote');
  note.innerHTML = `${loggedIn() ? `以账号 <b>${esc(account.name)}</b> 联机（战绩会记到账号上）` : `<b>游客</b>联机：名字后面会标「游客」，战绩不记录。登录后联机：右上角「游客」→ 登录 / 注册`}${account.allowGuestsOnline || loggedIn() ? '' : '<br><span style="color:#ffb02a">这台服务器要求登录后才能联机</span>'}<br>`
    + `2–4 人一起打战役（章节解锁按房主的进度）。房主可以跳过台词和过场；其他人按回车只跳过自己屏幕上的字幕。<br>自己测试：在项目目录运行 <b>npm run server</b>（默认端口 ${DEFAULT_PORT}）`;
}

function go(create: boolean) {
  const url = ($('netUrl') as HTMLInputElement).value.trim(), name = ($('netName') as HTMLInputElement).value.trim() || '玩家';
  const room = create ? '' : (auto.join || ($('netRoom') as HTMLInputElement).value.trim());
  if (!create && !/^\d{4}$/.test(room)) { msgEl.textContent = '房间号是 4 位数字'; return; }
  try { const s = JSON.parse(localStorage.getItem(KEY) || '{}'); s.url = url; if (!loggedIn()) s.name = name; localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* 忽略 */ }
  if (!loggedIn() && !account.allowGuestsOnline) { msgEl.textContent = '这台服务器要求登录后才能联机：点右上角「游客」登录'; return; }
  let token = '';
  try { const t = JSON.parse(sessionStorage.getItem('pulse-net-token') || '{}'); if (t.room === room) token = t.token; } catch { /* 忽略 */ }
  const unlocked = auto.on && auto.create ? CHAPTERS.length : campaign.unlocked;
  connect(url, { name, create, room: room || undefined, token: token || undefined, hero: auto.hero || undefined, unlocked });
}

const esc = (s: string) => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
/** 一个座位里的迷你英雄选择条：谁能点由调用方决定（自己的位置 / 房主在改机器人） */
function miniHeroPicker(targetSlot: number, cur: HeroId, avail: HeroId[], taken: Set<HeroId>, pvp: boolean): string {
  return `<span class="seg" style="gap:3px;margin-top:4px">` + HERO_IDS.map(id => {
    const ok = avail.includes(id) && (pvp || id === cur || !taken.has(id));
    return `<button data-act="hero" data-slot="${targetSlot}" data-v="${id}" class="${id === cur ? 'on' : ''}${ok ? '' : ' lock'}" ${ok ? '' : 'disabled'}
      style="padding:2px 8px;font-size:11px" title="${!avail.includes(id) ? '这一章还没登场' : !ok ? '已被队友选了' : HEROES[id].role}">${HEROES[id].name}</button>`;
  }).join('') + `</span>`;
}
/** 一个座位格子：空位（可以把自己挪过来 / 房主加机器人）或者有人（真人 / 机器人，房主能管理机器人和踢真人） */
function slotBox(slot: number, L: LobbyInfo, host: boolean, pvp: boolean, avail: HeroId[]): string {
  const p = L.players.find(x => x.slot === slot);
  const mine = slot === nc.slot;
  const box = (inner: string, accent = 'rgba(255,255,255,.18)') =>
    `<div style="min-width:168px;flex:1;padding:8px 10px;background:rgba(255,255,255,.05);border-left:3px solid ${accent}">${inner}</div>`;
  if (!p) {
    return box(`<span style="opacity:.5">空位 ${slot + 1}</span><div style="display:flex;gap:4px;margin-top:5px">`
      + `<button data-act="moveto" data-slot="${slot}" class="btn ghost" style="padding:3px 10px;font-size:12px">我来这位</button>`
      + (host ? `<button data-act="addbot" data-slot="${slot}" class="btn ghost" style="padding:3px 10px;font-size:12px">+ 机器人</button>` : '')
      + `</div>`);
  }
  const taken = new Set(L.players.filter(x => x.slot !== slot).map(x => x.hero));
  const nameLine = `${p.host ? '★ ' : ''}${esc(p.name)}`
    + (p.bot ? ' <span class="tag">机器人</span>' : ` <span class="tag${p.guest ? '' : ' user'}">${p.guest ? '游客' : '账号'}</span>`)
    + (!p.bot && !p.conn ? ' <em style="color:#ff8a7a">（断线 · AI 代打）</em>' : '');
  const canEditHero = mine || (host && p.bot);
  const heroLine = canEditHero ? miniHeroPicker(slot, p.hero, avail, taken, pvp)
    : `<div style="margin-top:4px"><b style="color:${HEROES[p.hero].color}">${HEROES[p.hero].name}</b></div>`;
  let actions = '';
  if (host && p.bot) actions = `<button data-act="kick" data-slot="${slot}" class="btn ghost" style="padding:2px 8px;font-size:11px">移除机器人</button>`;
  else if (host && !mine) actions = `<button data-act="kick" data-slot="${slot}" class="btn ghost" style="padding:2px 8px;font-size:11px">踢出</button>`;
  return box(`<div>${nameLine}</div>${heroLine}${actions ? `<div style="margin-top:5px">${actions}</div>` : ''}`, mine ? 'var(--cy)' : 'rgba(255,255,255,.18)');
}
function render() {
  if (!panel) return;
  const L = nc.lobby, inRoom = (nc.status === 'lobby' || nc.status === 'game') && L;
  formEl.style.display = inRoom ? 'none' : 'grid';
  msgEl.textContent = nc.status === 'connecting' ? '连接中…' : nc.err;
  const cs = $('lobbyChatSlot'); cs.style.display = inRoom ? '' : 'none';
  if (!inRoom) { lobbyEl.innerHTML = ''; return; }
  mountLobbyChat(cs);   // 聊天框在大厅信息下面（单独一块，大厅刷新时不会清掉打了一半的字）
  const host = isHost();
  const pvp = !!L!.pvp;   // PVP：英雄不按章节解锁（全池可选，允许重复），不显示章节/难度
  const avail = pvp ? HERO_IDS : heroesForChapter(L!.chapter);
  const maxSlots = pvp ? MAX_PVP_PLAYERS : MAX_CAMPAIGN_PLAYERS;
  const chapBtns = CHAPTERS.map((c, i) => `<button data-act="chap" data-v="${i}" class="${i === L!.chapter ? 'on' : ''}" ${host && i < L!.maxChapter ? '' : 'disabled'} title="${esc(c.brief)}">${i + 1} ${c.title}</button>`).join('');
  const diffBtns = (Object.keys(DIFF) as Difficulty[]).map(d => `<button data-act="diff" data-v="${d}" class="${d === L!.diff ? 'on' : ''}" ${host ? '' : 'disabled'}>${DIFF[d].label}</button>`).join('');
  const modeBtns = `<button data-act="mode" data-v="0" class="${!pvp ? 'on' : ''}" ${host ? '' : 'disabled'}>合作战役</button><button data-act="mode" data-v="1" class="${pvp ? 'on' : ''}" ${host ? '' : 'disabled'}>PVP 对战</button>`;
  const slotsHtml = pvp
    ? `<div style="display:flex;gap:16px;flex-wrap:wrap">
        <div style="flex:1;min-width:360px"><div style="font-size:12px;letter-spacing:2px;opacity:.65;margin-bottom:5px">A 队 · 座位 1~${PVP_TEAM_SIZE}</div>
          <div style="display:flex;flex-wrap:wrap;gap:6px">${Array.from({ length: PVP_TEAM_SIZE }, (_, i) => slotBox(i, L!, host, pvp, avail)).join('')}</div></div>
        <div style="flex:1;min-width:360px"><div style="font-size:12px;letter-spacing:2px;opacity:.65;margin-bottom:5px">B 队 · 座位 ${PVP_TEAM_SIZE + 1}~${MAX_PVP_PLAYERS}</div>
          <div style="display:flex;flex-wrap:wrap;gap:6px">${Array.from({ length: PVP_TEAM_SIZE }, (_, i) => slotBox(PVP_TEAM_SIZE + i, L!, host, pvp, avail)).join('')}</div></div>
      </div>`
    : `<div style="display:flex;flex-wrap:wrap;gap:6px">${Array.from({ length: MAX_CAMPAIGN_PLAYERS }, (_, i) => slotBox(i, L!, host, pvp, avail)).join('')}</div>`;
  lobbyEl.innerHTML = `
    <div class="lobbyHead">房间 <b>${L!.room}</b> <span style="font-size:13px;opacity:.7">把房间号告诉朋友 · ${L!.players.length}/${maxSlots} 人</span></div>
    <div class="row"><span class="lbl">模式</span><span class="seg">${modeBtns}</span></div>
    <div class="row top"><span class="lbl">位置</span><div>${slotsHtml}</div></div>
    ${pvp ? '<div class="row" style="opacity:.75">零点竞技场 · 两队各 6 人 · 20 杀或 8 分钟封顶 · 打同队没有伤害</div>' : `
    <div class="row"><span class="lbl">章节</span><span class="seg">${chapBtns}</span></div>
    <div class="row"><span class="lbl">难度</span><span class="seg" id="netDiff">${diffBtns}</span></div>`}
    ${L!.state === 'game' ? '<div style="margin:8px 0;color:#9dff6a">游戏进行中…</div>' : host ? '<button class="btn" data-act="start">开始</button>' : '<div style="margin:8px 0;opacity:.8">等房主开始</div>'}
    <button class="btn ghost" data-act="leave">离开房间</button>`;
}
function onLobbyClick(e: MouseEvent) {
  const b = (e.target as HTMLElement).closest<HTMLElement>('[data-act]'); if (!b) return;
  e.stopPropagation();
  const v = b.dataset.v || '', slot = b.dataset.slot !== undefined ? Number(b.dataset.slot) : undefined;
  switch (b.dataset.act) {
    case 'hero': lobbySet({ hero: v as HeroId, slot }); break;
    case 'chap': lobbySet({ chapter: Number(v) }); break;
    case 'diff': lobbySet({ diff: v as Difficulty }); break;
    case 'mode': lobbySet({ pvp: v === '1' }); break;
    case 'moveto': if (slot !== undefined) lobbyMove(nc.slot, slot); break;
    case 'addbot': if (slot !== undefined) lobbyAddBot(slot); break;
    case 'kick': if (slot !== undefined) lobbyKick(slot); break;
    case 'start': requestStart(); break;
    case 'leave': disconnect(); break;
  }
}

let wasGame = false, campBot = false, botApi: { netBot(on: boolean): void } | null = null;
function tick() {
  // 自动测试：房主等到人齐了自动开始；所有人开局后开始乱走
  const L = nc.lobby;
  if (auto.on && L && nc.status === 'lobby' && isHost() && !auto.started) {
    if (auto.pvp && !L.pvp) lobbySet({ pvp: true });
    else if (!auto.pvp && L.chapter !== auto.chapter && auto.chapter < L.maxChapter) lobbySet({ chapter: auto.chapter });
    else if (!auto.pvp && auto.diff && L.diff !== auto.diff) lobbySet({ diff: auto.diff });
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
    hud.textContent = `联机 · 房间 ${L?.room || '—'} · ${n} 人 · 延迟 ${Math.round(S.rtt)}ms${age > 1500 ? ' · ⚠ 服务器没有响应' : ''}${!document.pointerLockElement && !IS_TOUCH && !auto.on && game.mode === 'play' ? ' · 点一下画面锁定鼠标' : ''}${IS_TOUCH ? '' : ' · T 聊天'}\n`
      + (L?.players.map(p => `${p.slot === nc.slot ? '▸ ' : '  '}${p.name}（${HEROES[p.hero].name}）${p.conn ? '' : ' 断线'}`).join('\n') || '');
  } else hud.style.display = 'none';
  // 战绩板：按住 Tab 悬浮刷新；在线模式暂停时不冻结画面，顺手把战绩嵌进暂停面板里显示
  if (net.role === 'client' && game.mode !== 'menu') {
    if (game.mode === 'pause') pauseInfoEl.innerHTML = scoreboardHtml();
    else { pauseInfoEl.innerHTML = ''; if (scoreboardHeld) scoreboardEl.innerHTML = scoreboardHtml(); }
  } else { pauseInfoEl.innerHTML = ''; if (scoreboardHeld) { scoreboardHeld = false; scoreboardEl.style.display = 'none'; } }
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
