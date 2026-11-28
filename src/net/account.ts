// 玩家账号（v9.9）：不登录就是游客（和以前一样，进度只存在这个浏览器里）；登录后——
//   固定昵称（联机时用账号名）、战绩（打通的章节、击毁、游戏时长、联机局数）、战役进度同步到服务器（换电脑登录也在）
// 账号存在联网服务器上（server/accounts.ts）。服务器地址和「联机」页用的是同一个（ws://主机:端口/ws → http://主机:端口）
// 管理员可以在后台（/admin）封禁账号、重置密码；被封禁的账号不能登录、不能联机
import { $ } from '../core/util';
import { IS_TOUCH } from '../core/env';
import { game } from '../game/state';
import { campaign, saveProgress, progressHooks, type Difficulty } from '../campaign/state';
import { CHAPTERS } from '../campaign/chapters';
import { DEFAULT_PORT } from './proto';
import { menuApi } from '../game/flow';

const KEY = 'pulse-account', UI_KEY = 'pulse-net-ui';
export interface Me { id: string; name: string; created: number; stats: { cleared: number[]; wins: number; kills: number; playSecs: number; onlineGames: number }; progress: { unlocked: number; difficulty: string } | null }
export const account = {
  token: '', name: '', id: '', me: null as Me | null,
  online: null as null | boolean,   // 账号服务器连得上吗（null = 还不知道）
  notice: '', allowRegister: true, allowGuestsOnline: true,
  listeners: [] as (() => void)[],
};
const changed = () => { renderChip(); for (const f of account.listeners) f(); };
export const onAccountChange = (f: () => void) => { account.listeners.push(f); };
export const loggedIn = () => !!account.token && !!account.name;

// ---------- 服务器地址 ----------
/** 联机页默认的服务器地址：页面由游戏服务器提供时就是同一个地址；开发服务器 / 本地文件：本机 8080 端口 */
export function defaultWsUrl() {
  const q = new URLSearchParams(location.search);
  if (q.get('server')) return q.get('server')!;
  const devPort = ['5173', '5198', '5199'].includes(location.port) || location.protocol === 'file:';   // 端口为空（80 / 443，nginx 后面）时用同一个地址
  const host = location.hostname || '127.0.0.1';
  return devPort ? `ws://${host}:${DEFAULT_PORT}/ws` : `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
}
export function serverWsUrl() { try { const s = JSON.parse(localStorage.getItem(UI_KEY) || '{}'); if (s.url) return String(s.url); } catch { /* 忽略 */ } return defaultWsUrl(); }
export function setServerWsUrl(url: string) { try { const s = JSON.parse(localStorage.getItem(UI_KEY) || '{}'); s.url = url; localStorage.setItem(UI_KEY, JSON.stringify(s)); } catch { /* 忽略 */ } }
/** ws://主机:端口/ws → http://主机:端口 */
export function apiBase() {
  try { const u = new URL(serverWsUrl()); return `${u.protocol === 'wss:' ? 'https:' : 'http:'}//${u.host}`; } catch { return `http://127.0.0.1:${DEFAULT_PORT}`; }
}
const hostLabel = () => { try { return new URL(apiBase()).host; } catch { return apiBase(); } };

// ---------- 请求 ----------
async function api<T = any>(path: string, opt: { method?: string; body?: unknown; auth?: boolean } = {}): Promise<T> {
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 7000);
  try {
    const headers: Record<string, string> = {};
    if (opt.body !== undefined) headers['content-type'] = 'application/json';
    if (opt.auth !== false && account.token) headers.authorization = 'Bearer ' + account.token;
    const r = await fetch(apiBase() + path, { method: opt.method || (opt.body !== undefined ? 'POST' : 'GET'), headers, body: opt.body !== undefined ? JSON.stringify(opt.body) : undefined, signal: ctl.signal });
    let d: any = null; try { d = await r.json(); } catch { /* 没有内容 */ }
    account.online = true;
    if (!r.ok) { const e = new Error(d?.error || `服务器返回 ${r.status}`); (e as any).status = r.status; throw e; }
    return d as T;
  } catch (e: any) {
    if (e?.name === 'AbortError' || e instanceof TypeError) { account.online = false; throw new Error(`连不上账号服务器（${hostLabel()}）：服务器开着吗？地址对吗？`); }
    throw e;
  } finally { clearTimeout(timer); }
}
function saveLocal() { try { localStorage.setItem(KEY, JSON.stringify({ token: account.token, name: account.name, id: account.id })); } catch { /* 忽略 */ } }
function clearLogin() { account.token = ''; account.name = ''; account.id = ''; account.me = null; saveLocal(); }

// ---------- 进度同步 ----------
let pushT = 0, pulling = false;
function schedulePush() {
  if (!loggedIn() || pulling) return;
  clearTimeout(pushT);
  pushT = window.setTimeout(() => { api('/api/progress', { method: 'PUT', body: { unlocked: campaign.unlocked, difficulty: campaign.difficulty } }).catch(() => { /* 下次保存时再试 */ }); }, 800);
}
/** 登录后：服务器上的进度和本地的合并（解锁取两边大的；难度用服务器上的），再存回两边 */
async function pullProgress() {
  const d = await api<{ progress: { unlocked: number; difficulty: string } | null }>('/api/progress');
  const p = d.progress;
  pulling = true;
  try {
    if (p) {
      campaign.unlocked = Math.max(campaign.unlocked, Math.min(CHAPTERS.length, p.unlocked || 1));
      if (p.difficulty === 'easy' || p.difficulty === 'normal' || p.difficulty === 'hard') campaign.difficulty = p.difficulty as Difficulty;
    }
    saveProgress();
  } finally { pulling = false; }
  schedulePush();
  menuApi.render();
}
async function refreshMe() {
  const d = await api<{ me: Me }>('/api/me');
  account.me = d.me; account.name = d.me.name; account.id = d.me.id; saveLocal();
}

// ---------- 登录 / 注册 / 退出 ----------
const NAME_RE = /^[\p{L}\p{N}_\-·]{2,12}$/u;
export async function register(name: string, pass: string) {
  const d = await api<{ token: string; me: Me }>('/api/register', { body: { name, pass }, auth: false });
  account.token = d.token; account.me = d.me; account.name = d.me.name; account.id = d.me.id; saveLocal();
  await pullProgress().catch(() => {}); changed();
}
export async function login(name: string, pass: string) {
  const d = await api<{ token: string; me: Me }>('/api/login', { body: { name, pass }, auth: false });
  account.token = d.token; account.me = d.me; account.name = d.me.name; account.id = d.me.id; saveLocal();
  await pullProgress().catch(() => {}); changed();
}
export async function logout() {
  if (account.token) api('/api/logout', { body: {} }).catch(() => {});
  clearLogin(); changed();
}

// ---------- 顶部的账号按钮 + 对话框 ----------
function renderChip() {
  const el = document.getElementById('acct'); if (!el) return;
  if (loggedIn()) el.innerHTML = `<button data-acct="me"><i class="av user">${esc(account.name.slice(0, 1))}</i><div><b>${esc(account.name)}</b><br><span>${account.online === false ? '离线 · 进度暂存本地' : '已登录 · 进度已同步'}</span></div></button>`;
  else el.innerHTML = `<button data-acct="login"><i class="av">?</i><div><b>游客</b><br><span>登录 / 注册</span></div></button>`;
  const n = document.getElementById('homeNotice'); if (n) n.textContent = account.notice ? '📢 ' + account.notice : '';
}
const esc = (s: string) => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
const fmtSecs = (s: number) => s >= 3600 ? `${Math.floor(s / 3600)} 小时 ${Math.floor(s % 3600 / 60)} 分` : `${Math.floor(s / 60)} 分钟`;
let mode: 'login' | 'register' | 'me' | 'server' = 'login', msg = '', msgOk = false, busy = false;
function openDlg(m: typeof mode) { mode = m; msg = ''; $('acctDlg').classList.add('on'); renderDlg(); if (m === 'me') refreshMe().then(renderDlg).catch((e) => { setMsg(e.message); }); }
function closeDlg() { $('acctDlg').classList.remove('on'); }
function setMsg(t: string, ok = false) { msg = t; msgOk = ok; const el = document.getElementById('acctMsg'); if (el) { el.textContent = t; el.classList.toggle('ok', ok); } }
function renderDlg() {
  const b = $('acctBody');
  const server = `<div class="hint">账号服务器：<b>${esc(hostLabel())}</b>　<button class="link" data-acct="server">修改</button></div>`;
  if (mode === 'me' && loggedIn()) {
    const s = account.me?.stats, cleared = s ? new Set(s.cleared).size : 0;
    b.innerHTML = `<h3>${esc(account.name)}</h3>
      <div class="stats">
        <div><b>${cleared}<small style="font-size:14px;opacity:.6"> / ${CHAPTERS.length}</small></b><span>打通的章节</span></div>
        <div><b>${s ? s.kills : '—'}</b><span>击毁敌人</span></div>
        <div><b>${s ? fmtSecs(s.playSecs) : '—'}</b><span>游戏时长</span></div>
        <div><b>${s ? s.onlineGames : '—'}</b><span>联机完成章节</span></div>
      </div>
      <div class="hint" style="margin-top:0">战役进度：解锁到第 ${Math.min(campaign.unlocked, CHAPTERS.length)} 章 · 难度 ${{ easy: '简单', normal: '普通', hard: '困难' }[campaign.difficulty]}（已同步到服务器，换电脑登录也在）</div>
      <button class="btn ghost go" data-acct="logout">退出登录</button>
      <div class="msg${msgOk ? ' ok' : ''}" id="acctMsg">${esc(msg)}</div>${server}`;
    return;
  }
  if (mode === 'server') {
    b.innerHTML = `<h3>账号服务器</h3>
      <label>联网服务器地址（和「联机」页一样）</label><input id="acctSrv" value="${esc(serverWsUrl())}" placeholder="ws://服务器地址:${DEFAULT_PORT}/ws">
      <button class="btn go" data-acct="saveServer">保存</button>
      <div class="msg" id="acctMsg">${esc(msg)}</div>
      <div class="hint">账号存在联网服务器上。自己电脑上测试时先运行 npm run server。</div>`;
    return;
  }
  const reg = mode === 'register';
  b.innerHTML = `<h3>${reg ? '注册账号' : '登录'}</h3>
    <div class="tabs"><button data-acct="login" class="${reg ? '' : 'on'}">登录</button><button data-acct="register" class="${reg ? 'on' : ''}"${account.allowRegister ? '' : ' disabled title="服务器关闭了注册"'}>注册</button></div>
    <label>账号名（2–12 个字，联机时显示的名字）</label><input id="acctName" maxlength="12" autocomplete="username">
    <label>密码（至少 6 位）</label><input id="acctPass" type="password" maxlength="64" autocomplete="${reg ? 'new-password' : 'current-password'}">
    ${reg ? '<label>再输一次密码</label><input id="acctPass2" type="password" maxlength="64" autocomplete="new-password">' : ''}
    <button class="btn go" data-acct="${reg ? 'doRegister' : 'doLogin'}"${busy ? ' disabled' : ''}>${busy ? '请稍候…' : reg ? '注册并登录' : '登录'}</button>
    <div class="msg${msgOk ? ' ok' : ''}" id="acctMsg">${esc(msg)}</div>
    <div class="hint">不登录就是<b>游客模式</b>：单机和联机都能玩，进度只保存在这个浏览器里。<br>登录后：固定的联机昵称、战绩记录，战役进度同步到服务器。</div>${server}`;
  setTimeout(() => (document.getElementById('acctName') as HTMLInputElement | null)?.focus(), 30);
}
async function submit(reg: boolean) {
  const name = ($('acctName') as HTMLInputElement).value.trim(), pass = ($('acctPass') as HTMLInputElement).value;
  if (!NAME_RE.test(name)) { setMsg('账号名 2–12 个字：中文、字母、数字、下划线'); return; }
  if (/游客/.test(name)) { setMsg('账号名里不能有「游客」'); return; }
  if (pass.length < 6) { setMsg('密码至少 6 位'); return; }
  if (reg && pass !== ($('acctPass2') as HTMLInputElement).value) { setMsg('两次输入的密码不一样'); return; }
  busy = true; renderDlg(); ($('acctName') as HTMLInputElement).value = name; ($('acctPass') as HTMLInputElement).value = pass;
  try { if (reg) await register(name, pass); else await login(name, pass); busy = false; mode = 'me'; msg = reg ? '注册成功，已登录' : '登录成功'; msgOk = true; renderDlg(); setTimeout(() => { if (mode === 'me') closeDlg(); }, 1200); }
  catch (e: any) { busy = false; renderDlg(); ($('acctName') as HTMLInputElement).value = name; setMsg(e.message || String(e)); }
}

export function initAccount() {
  try { const s = JSON.parse(localStorage.getItem(KEY) || '{}'); account.token = s.token || ''; account.name = s.name || ''; account.id = s.id || ''; } catch { /* 忽略 */ }
  progressHooks.saved = schedulePush;
  progressHooks.chapterWon = (r) => { if (loggedIn()) api('/api/result', { body: r }).catch(() => {}); };
  (globalThis as any).__account = account;
  const dlg = $('acctDlg');
  dlg.addEventListener('keydown', (e) => {
    e.stopPropagation();   // 输入框里打字不要触发游戏按键
    if (e.key === 'Escape') closeDlg();
    if (e.key === 'Enter' && (mode === 'login' || mode === 'register')) submit(mode === 'register');
  });
  dlg.addEventListener('click', (e) => {
    if (e.target === dlg) { closeDlg(); return; }
    const t = (e.target as HTMLElement).closest<HTMLElement>('button'); if (!t) return;
    e.stopPropagation();
    if ('close' in t.dataset) { closeDlg(); return; }
    const a = t.dataset.acct;
    if (a === 'login' || a === 'register') { mode = a; msg = ''; renderDlg(); }
    else if (a === 'doLogin') submit(false);
    else if (a === 'doRegister') submit(true);
    else if (a === 'logout') { logout(); closeDlg(); }
    else if (a === 'server') { mode = 'server'; msg = ''; renderDlg(); }
    else if (a === 'saveServer') { const v = ($('acctSrv') as HTMLInputElement).value.trim(); if (!/^wss?:\/\//.test(v)) { setMsg('地址要以 ws:// 或 wss:// 开头'); return; } setServerWsUrl(v); account.online = null; mode = loggedIn() ? 'me' : 'login'; renderDlg(); fetchNotice(); for (const f of account.listeners) f(); }
  });
  $('acct').addEventListener('click', (e) => {
    const t = (e.target as HTMLElement).closest<HTMLElement>('button'); if (!t || game.mode !== 'menu') return;
    e.stopPropagation(); openDlg(loggedIn() ? 'me' : 'login');
  });
  renderChip();
  // 已经登录过：后台刷新一下（令牌过期 / 被封禁时退回游客）；顺便拉进度
  if (account.token) refreshMe().then(() => pullProgress()).then(changed).catch((e) => { if (e.status === 401 || e.status === 403) { clearLogin(); changed(); if (e.status === 403) { openDlg('login'); setMsg(e.message); } } else changed(); });
  fetchNotice();
  void IS_TOUCH;
}
/** 服务器公告、能不能注册、游客能不能联机（首页显示公告） */
function fetchNotice() {
  api<{ notice: string; allowRegister: boolean; allowGuestsOnline: boolean }>('/api/info', { auth: false })
    .then(d => { account.notice = d.notice || ''; account.allowRegister = d.allowRegister !== false; account.allowGuestsOnline = d.allowGuestsOnline !== false; changed(); })
    .catch(() => { account.notice = ''; renderChip(); });
}
