// 文字聊天（v9.10）：每个联机房间一个频道，大厅里和对局中都能用
//   大厅：联机页房间信息下面的聊天框（消息列表 + 输入框）
//   对局中：左侧的聊天框。按 T 打开输入（触屏：右上角的「聊天」按钮），回车发送，Esc 取消；
//     没打开时，新消息显示 8 秒后淡出；打开时显示最近的消息
// 服务器负责：长度（100 字）、发言速度、屏蔽词、禁言；系统消息（谁进来了、掉线、被踢、管理员公告）也在这里显示
import { $ } from '../core/util';
import { IS_TOUCH } from '../core/env';
import { game, input } from '../game/state';
import { ws } from '../weapons/system';
import { HEROES, SLOT_COLORS, type HeroId } from '../heroes/defs';
import { lock, lockPointer, inputHooks } from '../ui/input';
import { net } from './state';
import { CHAT_MAX, type ChatMsg } from './proto';

const KEEP = 100, FADE_MS = 8000;
export const chat = {
  msgs: [] as ChatMsg[],
  open: false,
  mySlot: -1,
  room: '',
  /** 发消息：由 client.ts 设置（连着服务器时才有） */
  send: null as null | ((text: string) => void),
  inRoom: () => false,
};
const esc = (s: string) => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
const time = (t: number) => new Date(t).toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit' });
function line(m: ChatMsg) {
  if (m.sys) return `<div class="cm sys" data-t="${m.t}"><i>${esc(m.text)}</i></div>`;
  const col = SLOT_COLORS[(m.slot >= 0 ? m.slot : 0) % SLOT_COLORS.length], me = m.slot === chat.mySlot;
  const hero = m.hero && HEROES[m.hero as HeroId] ? `<em style="color:${HEROES[m.hero as HeroId].color}">${HEROES[m.hero as HeroId].name}</em>` : '';
  return `<div class="cm${me ? ' me' : ''}" data-t="${m.t}"><span class="ct">${time(m.t)}</span><b style="color:${col}">${esc(m.name)}</b>${m.guest ? '<u>游客</u>' : ''}${hero}<span class="cx">${esc(m.text)}</span></div>`;
}

// ---------- 收消息（client.ts 调用） ----------
export function chatReceive(m: ChatMsg) {
  if (m.id && chat.msgs.some(x => x.id === m.id)) return;   // 重连后补发的历史：去重
  chat.msgs.push(m); if (chat.msgs.length > KEEP) chat.msgs.splice(0, chat.msgs.length - KEEP);
  appendLine(m);
}
export function chatHistory(l: ChatMsg[]) { for (const m of l) if (!chat.msgs.some(x => x.id === m.id)) chat.msgs.push(m); chat.msgs.sort((a, b) => a.t - b.t); renderAll(); }
export function chatReset() { chat.msgs.length = 0; chat.mySlot = -1; chat.room = ''; closeGameChat(false); renderAll(); }
/** 本地提示（不经过服务器），比如没连上 */
export function chatLocal(text: string) { chatReceive({ id: 0, t: Date.now(), slot: -1, name: '系统', guest: false, text, sys: true }); }

// ---------- 大厅里的聊天框 ----------
let lobbyList: HTMLElement | null = null, lobbyInput: HTMLInputElement | null = null;
/** 联机页每次重画大厅时调用：把聊天框放到 host 里（聊天框本身只创建一次，重画不会清掉输入框里打了一半的字） */
export function mountLobbyChat(host: HTMLElement) {
  let box = document.getElementById('lobbyChat');
  if (!box) {
    box = document.createElement('div'); box.id = 'lobbyChat';
    box.innerHTML = `<div class="clist" id="lobbyChatList"></div><div class="cin"><input id="lobbyChatIn" maxlength="${CHAT_MAX}" placeholder="说点什么…（回车发送）" autocomplete="off"><button class="btn ghost" id="lobbyChatBtn">发送</button></div>`;
    lobbyList = box.querySelector('#lobbyChatList'); lobbyInput = box.querySelector('#lobbyChatIn');
    const go = () => { const v = lobbyInput!.value.trim(); if (!v) return; if (!chat.send) { chatLocal('还没连上服务器'); return; } chat.send(v); lobbyInput!.value = ''; };
    lobbyInput!.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); go(); } });
    box.querySelector('#lobbyChatBtn')!.addEventListener('click', (e) => { e.stopPropagation(); go(); lobbyInput!.focus(); });
    renderLobby();
  }
  if (box.parentElement !== host) host.appendChild(box);
}
function renderLobby() { if (!lobbyList) return; lobbyList.innerHTML = chat.msgs.map(line).join('') || '<div class="cm sys ph"><i>房间里还没有人说话，打个招呼吧</i></div>'; lobbyList.scrollTop = lobbyList.scrollHeight; }

// ---------- 对局中的聊天框 ----------
let gameBox: HTMLElement, gameList: HTMLElement, gameInput: HTMLInputElement, touchBtn: HTMLElement;
function renderGame() {
  if (!gameList) return;
  gameList.innerHTML = chat.msgs.slice(-12).map(line).join('');
  fadeTick();
}
function appendLine(m: ChatMsg) {
  if (lobbyList) { const near = lobbyList.scrollHeight - lobbyList.scrollTop - lobbyList.clientHeight < 40; lobbyList.querySelector('.cm.ph')?.remove(); lobbyList.insertAdjacentHTML('beforeend', line(m)); while (lobbyList.children.length > KEEP) lobbyList.firstElementChild!.remove(); if (near || m.slot === chat.mySlot) lobbyList.scrollTop = lobbyList.scrollHeight; }
  if (gameList) { gameList.insertAdjacentHTML('beforeend', line(m)); while (gameList.children.length > 12) gameList.firstElementChild!.remove(); fadeTick(); }
}
function renderAll() { renderLobby(); renderGame(); }
/** 没打开时：超过 8 秒的消息淡出 */
function fadeTick() {
  if (!gameList) return;
  const now = Date.now();
  for (const el of gameList.children as unknown as HTMLElement[]) el.classList.toggle('old', !chat.open && now - Number(el.dataset.t || 0) > FADE_MS);
}
export function openGameChat() {
  if (!chat.inRoom() || net.role !== 'client' || chat.open) return;
  chat.open = true; gameBox.classList.add('open');
  // 打字时别让角色一直往前走 / 一直开火
  for (const k in input.keys) input.keys[k] = false; input.moveX = input.moveY = 0; ws.firing = false; ws.ads = false;
  gameInput.value = ''; fadeTick();
  setTimeout(() => gameInput.focus({ preventScroll: true }), 0);
}
export function closeGameChat(relock = true) {
  if (!chat.open) return;
  chat.open = false; gameBox?.classList.remove('open'); gameInput?.blur(); fadeTick();
  // 回车发送时还在按键事件里，可以重新锁鼠标；Esc 退出时浏览器已经解锁了，点一下画面再锁
  if (relock && !IS_TOUCH && game.mode === 'play' && !document.pointerLockElement && !lock.noLock) lockPointer();
}
export const chatIsOpen = () => chat.open;

export function initChat() {
  inputHooks.chatOpen = () => chat.open; inputHooks.closeChat = () => closeGameChat(false);
  gameBox = document.createElement('div'); gameBox.id = 'gameChat';
  gameBox.innerHTML = `<div class="clist" id="gameChatList"></div><div class="cin"><span>${IS_TOUCH ? '' : '<b>回车</b> 发送 · <b>Esc</b> 取消'}</span><input id="gameChatIn" maxlength="${CHAT_MAX}" placeholder="说点什么…" autocomplete="off"></div>`;
  document.getElementById('hud')!.appendChild(gameBox);
  gameList = $('gameChatList'); gameInput = $('gameChatIn') as HTMLInputElement;
  gameInput.addEventListener('keydown', (e) => {
    e.stopPropagation();   // 打字不要触发游戏按键（换弹、技能…）
    if (e.key === 'Enter') { e.preventDefault(); const v = gameInput.value.trim(); if (v && chat.send) chat.send(v); closeGameChat(); }
    else if (e.key === 'Escape') { e.preventDefault(); closeGameChat(false); }
  });
  gameInput.addEventListener('keyup', (e) => e.stopPropagation());
  // 输入框失去焦点（点了别处）：关掉
  gameInput.addEventListener('blur', () => { if (chat.open) setTimeout(() => { if (document.activeElement !== gameInput) closeGameChat(false); }, 50); });
  // T 打开（游戏中、联机时）
  addEventListener('keydown', (e) => {
    if (e.code !== 'KeyT' || e.repeat || chat.open || game.mode !== 'play' || net.role !== 'client') return;
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    e.preventDefault(); openGameChat();
  });
  // 触屏：右上角的聊天按钮
  touchBtn = document.createElement('div'); touchBtn.className = 'tb'; touchBtn.id = 'bChat'; touchBtn.textContent = '聊天';
  document.getElementById('touch')?.appendChild(touchBtn);
  touchBtn.addEventListener('touchstart', (e) => { e.preventDefault(); e.stopPropagation(); if (chat.open) closeGameChat(false); else openGameChat(); }, { passive: false });
  setInterval(() => {
    fadeTick();
    const show = net.role === 'client' && game.mode !== 'menu';
    gameBox.style.display = show ? '' : 'none';
    document.body.classList.toggle('netchat', show);
    if (chat.open && (game.mode !== 'play' || net.role !== 'client')) closeGameChat(false);
  }, 500);
}
