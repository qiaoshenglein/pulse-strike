// 过场镜头：游戏内镜头（预设机位之间平滑移动）+ 上下黑边 + 字幕；空格 / 回车 / 点击跳过
// 播放期间：游戏模拟暂停（敌人仍然更新动画，Boss 的 update 会检查 game.cine，不出招），持枪模型和 HUD 隐藏，只留字幕框
// 每个镜头可以带一个地图事件（shot.event），镜头开始时触发；跳过时剩下的事件会一次性触发，保证场景状态一致
import { V3, smooth } from '../core/util';
import { camera, sky, vmScene, BASE_FOV } from '../core/render';
import { game } from '../game/state';
import { ws } from '../weapons/system';
import { currentMap } from '../game/maploader';
import { updateDialogue, skipLine } from './dialogue';

export interface Shot {
  from: number[]; to?: number[];          // 机位起点 / 终点（世界坐标）
  look: number[]; lookTo?: number[];      // 注视点起点 / 终点
  dur: number; fov?: number;              // 时长（秒）、视场角（默认 55）
  event?: string;                         // 镜头开始时发给地图的事件（例如 'tether:break'）
}
export const cine = { active: false, shots: [] as Shot[], i: 0, t: 0, onEnd: null as null | (() => void) };
/**
 * 联网（M5d）：服务器开始 / 结束过场时广播（onPlay / onEnd）；
 * 客户端按跳过键时 onSkipKey 返回 true 表示「交给服务器决定」（房主跳过对所有人生效，其他人要所有人都按了才跳）
 */
export const cineNet = {
  onPlay: null as null | ((shots: Shot[]) => void),
  onEnd: null as null | (() => void),
  onSkipKey: null as null | (() => boolean),
};
const _a = new V3(), _b = new V3(), _p = new V3(), _l = new V3();
const fire = (i: number) => { const ev = cine.shots[i]?.event; if (ev) currentMap.def?.event?.(ev); };

export function playCutscene(shots: Shot[], onEnd?: () => void) {
  if (!shots.length) { onEnd?.(); return; }
  Object.assign(cine, { active: true, shots, i: 0, t: 0, onEnd: onEnd || null });
  game.cine = true; document.body.classList.add('cine');
  vmScene.visible = false; ws.firing = false; ws.ads = false;
  fire(0);
  cineNet.onPlay?.(shots);
}
/** 跳过：触发剩下镜头的事件，然后结束 */
export function skipCutscene() {
  if (!cine.active) return;
  for (let i = cine.i + 1; i < cine.shots.length; i++) fire(i);
  end();
}
function end() {
  cine.active = false; game.cine = false; document.body.classList.remove('cine');
  vmScene.visible = true; camera.fov = BASE_FOV; camera.updateProjectionMatrix();
  const f = cine.onEnd; cine.onEnd = null; f?.();
  cineNet.onEnd?.();
}
export function updateCutscene(dt: number) {
  if (!cine.active) return;
  updateDialogue(dt);
  const s = cine.shots[cine.i]; cine.t += dt;
  const k = smooth(Math.min(1, cine.t / s.dur));
  _p.lerpVectors(_a.fromArray(s.from), _b.fromArray(s.to || s.from), k);
  _l.lerpVectors(_a.fromArray(s.look), _b.fromArray(s.lookTo || s.look), k);
  camera.position.copy(_p); camera.lookAt(_l);
  const fov = s.fov ?? 55; if (camera.fov !== fov) { camera.fov = fov; camera.updateProjectionMatrix(); }
  sky.position.copy(camera.position);
  if (cine.t >= s.dur) { cine.i++; cine.t = 0; if (cine.i >= cine.shots.length) end(); else fire(cine.i); }
}
// 跳过：空格 / 回车（先跳过当前台词，再结束过场）；点击 / 触摸黑边区域
addEventListener('keydown', (e) => {
  if (!cine.active || game.mode !== 'play') return;
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;   // 在聊天框里打字（空格 / 回车）不算跳过
  if (e.code === 'Space' || e.code === 'Enter') { e.preventDefault(); skipByUser(); }
}, true);
/** 玩家按了跳过：先跳过当前台词，再结束过场（联网客户端：交给服务器） */
function skipByUser() { skipLine(); if (cineNet.onSkipKey?.()) return; skipCutscene(); }
function bindTap() {
  const el = document.getElementById('cine'); if (!el) return;
  const tap = (e: Event) => { if (!cine.active) return; e.preventDefault(); skipByUser(); };
  el.addEventListener('click', tap); el.addEventListener('touchstart', tap, { passive: false });
}
if (document.readyState === 'loading') addEventListener('DOMContentLoaded', bindTap); else bindTap();
