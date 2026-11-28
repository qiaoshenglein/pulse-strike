// 服务器版 ui/hud.ts：没有 HUD。击杀信息 / 横幅 / 命中标记记成事件（以后发给客户端显示）
import { hooks } from '../../src/game/state';
import { netEvents } from '../../src/net/events';
export function initHud() {
  hooks.feed = feed; hooks.wave = banner; hooks.hitMarker = hitMarker;
  hooks.waveCleared = (n: number) => { banner(`第 ${n} 波 已清除`, '准备迎接下一波'); };
}
export function rebuildHud() { /* 空 */ }
export function refreshHud() { /* 空 */ }
export function hitMarker(crit: boolean, kill: boolean) { netEvents.push('hitMarker', { crit, kill }); }
export function feed(html: string) { netEvents.push('feed', html); }
export function clearFeed() { /* 空 */ }
export function banner(title: string, sub: string) { netEvents.push('banner', { title, sub }); }
export function updateHud(_dt: number) { /* 空 */ }
