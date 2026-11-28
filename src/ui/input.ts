// 输入：桌面（Pointer Lock + 键鼠）与触屏（虚拟摇杆 + 滑屏视角 + 按钮）
import { $, clamp, DEG } from '../core/util';
import { IS_TOUCH } from '../core/env';
import { renderer, camera, BASE_FOV } from '../core/render';
import { Sfx } from '../core/audio';
import { player, game, input, hooks } from '../game/state';
import { ws, startReload, switchTo, cycleWeapon } from '../weapons/system';
import { useMobility, tacticalDown, tacticalUp, useUlt } from '../heroes/abilities';
import { skipLine } from '../campaign/dialogue';
import { cycleSpectate } from '../game/camera';

const SENS = 0.0022, TOUCH_SENS = 0.0058;
export const lock = { noLock: false, everLocked: false };
/** 联机聊天（v9.10，net/chat.ts 设置）：聊天框开着时，鼠标解锁（按了 Esc）只是关掉聊天框，不暂停 */
export const inputHooks = { chatOpen: () => false, closeChat: () => {}, scoreboard: (_show: boolean) => {} };
/** 开镜变焦时按视场角缩放灵敏度，放大后准星移动幅度保持一致 */
const zoomK = () => Math.tan(camera.fov * DEG / 2) / Math.tan(BASE_FOV * DEG / 2);
function look(dx: number, dy: number, s: number) {
  const k = s * zoomK();
  player.yaw -= dx * k; player.pitch = clamp(player.pitch - dy * k, -1.52, 1.52); input.lookDX += dx; input.lookDY += dy;
}
export function lockPointer() {
  try { const p: any = renderer.domElement.requestPointerLock(); if (p && p.catch) p.catch(() => { if (!lock.everLocked) lock.noLock = true; }); }
  catch (err) { lock.noLock = true; }
}

export function initInput() {
  addEventListener('keydown', (e) => {
    const rep = input.keys[e.code];
    input.keys[e.code] = true;
    if (game.mode !== 'play') return;
    if (e.code === 'KeyR') startReload();
    if (e.code.startsWith('Digit')) { const n = Number(e.code.slice(5)) - 1; if (n >= 0 && n < 4) switchTo(n); }
    if (e.code === 'KeyQ') useUlt();
    if ((e.code === 'ShiftLeft' || e.code === 'ShiftRight') && !rep) useMobility();
    if (e.code === 'KeyF' && !rep) tacticalDown();
    if (e.code === 'Enter') skipLine();
    if (e.code === 'KeyP') hooks.pause();
    if (e.code === 'Escape') { e.preventDefault(); if (inputHooks.chatOpen()) inputHooks.closeChat(); else hooks.pause(); }
    if (e.code === 'Tab' && !rep) { e.preventDefault(); inputHooks.scoreboard(true); }
    if (e.code === 'Space') { e.preventDefault(); if (player.spectating && !rep) cycleSpectate(); }
  });
  addEventListener('keyup', (e) => { input.keys[e.code] = false; if (e.code === 'KeyF') tacticalUp(); if (e.code === 'Tab') inputHooks.scoreboard(false); });
  addEventListener('blur', () => { for (const k in input.keys) input.keys[k] = false; tacticalUp(); inputHooks.scoreboard(false); });
  addEventListener('mousemove', (e) => { if (game.mode === 'play' && !IS_TOUCH && (document.pointerLockElement || lock.noLock)) look(e.movementX || 0, e.movementY || 0, SENS); });
  renderer.domElement.addEventListener('mousedown', (e) => {
    if (game.mode !== 'play' || IS_TOUCH) return;
    if (!document.pointerLockElement && !lock.noLock) { lockPointer(); return; }
    if (inputHooks.chatOpen()) return;                     // 聊天框开着：点击不开枪
    if (player.spectating) { cycleSpectate(); return; }   // 观战：点击切换跟随的队友
    if (player.downed) return;
    if (e.button === 0) { ws.firing = true; ws.triggerHeld = false; } if (e.button === 2) ws.ads = true;
  });
  addEventListener('mouseup', (e) => { if (e.button === 0) ws.firing = false; if (e.button === 2) ws.ads = false; });
  addEventListener('contextmenu', (e) => e.preventDefault());
  let wheelT = 0;
  addEventListener('wheel', (e) => { const now = performance.now(); if (game.mode === 'play' && Math.abs(e.deltaY) > 10 && now - wheelT > 180) { wheelT = now; cycleWeapon(e.deltaY > 0 ? 1 : -1); } }, { passive: true });
  document.addEventListener('pointerlockchange', () => { if (document.pointerLockElement) lock.everLocked = true; if (!document.pointerLockElement && game.mode === 'play' && !IS_TOUCH && !lock.noLock) { if (inputHooks.chatOpen()) inputHooks.closeChat(); else hooks.pause(); } });
  document.addEventListener('pointerlockerror', () => { if (!lock.everLocked) lock.noLock = true; else if (game.mode === 'play') hooks.pause(); });
  initTouch();
}

// ---------- 触屏 ----------
function initTouch() {
  const touches = { joy: null as number | null, look: null as number | null, lookX: 0, lookY: 0, jx: 0, jy: 0, fire: null as number | null };
  const joyEl = $('joy'), joyK = $('joyK');
  const tStart = (e: TouchEvent, kind: 'joy' | 'look' | 'fire') => {
    e.preventDefault(); Sfx.init();
    for (const t of e.changedTouches) {
      if (kind === 'joy' && touches.joy === null) { touches.joy = t.identifier; touches.jx = t.clientX; touches.jy = t.clientY; joyEl.style.display = 'block'; joyEl.style.left = t.clientX + 'px'; joyEl.style.top = t.clientY + 'px'; }
      else if (kind === 'look' && touches.look === null) { touches.look = t.identifier; touches.lookX = t.clientX; touches.lookY = t.clientY; }
      else if (kind === 'fire') { ws.firing = true; ws.triggerHeld = false; (e.currentTarget as HTMLElement).classList.add('act'); if (touches.look === null) { touches.look = t.identifier; touches.lookX = t.clientX; touches.lookY = t.clientY; touches.fire = t.identifier; } }
    }
  };
  const tMove = (e: TouchEvent) => {
    e.preventDefault();
    for (const t of e.changedTouches) {
      if (t.identifier === touches.joy) {
        let dx = t.clientX - touches.jx, dy = t.clientY - touches.jy; const l = Math.hypot(dx, dy), R = 55;
        if (l > R) { dx *= R / l; dy *= R / l; }
        joyK.style.transform = `translate(${dx}px,${dy}px)`; input.moveX = dx / R; input.moveY = -dy / R;
      } else if (t.identifier === touches.look) {
        look(t.clientX - touches.lookX, t.clientY - touches.lookY, TOUCH_SENS); touches.lookX = t.clientX; touches.lookY = t.clientY;
      }
    }
  };
  const tEnd = (e: TouchEvent) => {
    for (const t of e.changedTouches) {
      if (t.identifier === touches.joy) { touches.joy = null; input.moveX = input.moveY = 0; joyEl.style.display = 'none'; joyK.style.transform = ''; }
      if (t.identifier === touches.look) touches.look = null;
      if (t.identifier === touches.fire) touches.fire = null;
    }
    const ct = e.currentTarget as HTMLElement;
    if (ct.classList && ct.classList.contains('tb') && ct.id.startsWith('bFire')) {
      const still = [...e.touches].some(t => t.target === $('bFire') || t.target === $('bFire2'));
      if (!still) { ws.firing = false; $('bFire').classList.remove('act'); $('bFire2').classList.remove('act'); }
    }
  };
  const tOpt = { passive: false };
  $('joyZone').addEventListener('touchstart', (e) => tStart(e, 'joy'), tOpt);
  $('lookZone').addEventListener('touchstart', (e) => tStart(e, 'look'), tOpt);
  for (const id of ['bFire', 'bFire2']) $(id).addEventListener('touchstart', (e) => tStart(e, 'fire'), tOpt);
  for (const el of [$('joyZone'), $('lookZone'), $('bFire'), $('bFire2')]) { el.addEventListener('touchmove', tMove, tOpt); el.addEventListener('touchend', tEnd, tOpt); el.addEventListener('touchcancel', tEnd, tOpt); }
  const tapBtn = (id: string, fn: () => void) => $(id).addEventListener('touchstart', (e) => { e.preventDefault(); e.stopPropagation(); fn(); $(id).classList.add('act'); setTimeout(() => $(id).classList.remove('act'), 150); }, tOpt);
  tapBtn('bJump', () => { if (player.spectating) cycleSpectate(); else input.jumpReq = true; });
  tapBtn('bReload', () => startReload());
  tapBtn('bSwap', () => cycleWeapon(1));
  tapBtn('bAds', () => { ws.ads = !ws.ads; });
  tapBtn('bUlt', () => useUlt());
  tapBtn('bMob', () => useMobility());
  tapBtn('bPause', () => hooks.pause());
  // 「战术」按钮：按下触发；铁砧的屏障要按住
  const bt = $('bTac');
  bt.addEventListener('touchstart', (e) => { e.preventDefault(); e.stopPropagation(); tacticalDown(); bt.classList.add('act'); }, tOpt);
  const upTac = (e: Event) => { e.preventDefault(); tacticalUp(); bt.classList.remove('act'); };
  bt.addEventListener('touchend', upTac, tOpt); bt.addEventListener('touchcancel', upTac, tOpt);
  // 「互动」按钮：按住生效（骇入、拆除、扶起队友）
  const bu = $('bUse');
  bu.addEventListener('touchstart', (e) => { e.preventDefault(); e.stopPropagation(); input.use = true; bu.classList.add('act'); }, tOpt);
  const upUse = (e: Event) => { e.preventDefault(); input.use = false; bu.classList.remove('act'); };
  bu.addEventListener('touchend', upUse, tOpt); bu.addEventListener('touchcancel', upUse, tOpt);
}
