// 对话：无线电字幕框（左下角）。剧情台词排队播放；战斗喊话较短，剧情播放时只在队列不长时插入
import { $ } from '../core/util';
import { Sfx } from '../core/audio';

export interface Line { who: string; text: string }
export const SPEAKERS: Record<string, { color: string; tag: string; init: string }> = {
  光环: { color: '#ff9c1a', tag: '联合体指挥', init: '环' },
  铁砧: { color: '#5aa0ff', tag: '棱镜 · 重装', init: '砧' },
  渡鸦: { color: '#4ee6c8', tag: '棱镜 · 狙击', init: '鸦' },
  织机: { color: '#ff4a3d', tag: '赫利俄斯核心', init: '织' },
  火花: { color: '#ffffff', tag: '棱镜 · 突击（你）', init: '火' },
};
const queue: { l: Line; urgent: boolean }[] = [];
let cur: { l: Line; t: number; dur: number } | null = null;
let shown = 0;

export function say(lines: Line | Line[]) { for (const l of Array.isArray(lines) ? lines : [lines]) queue.push({ l, urgent: false }); }
/** 战斗喊话：剧情在播时，队列太长就丢弃（避免喊话过时） */
export function shout(l: Line) {
  if (queue.length >= 2) return false;
  if (cur && !queue.length && cur.t < cur.dur - 0.8 && cur.l.who !== l.who && !(cur as any).urgent) queue.unshift({ l, urgent: true });
  else queue.push({ l, urgent: true });
  return true;
}
export const dialogueBusy = () => !!cur || queue.length > 0;
/** 联网（M5d）：服务器每开始显示一句台词就广播（onShow）；客户端按跳过键时通知服务器（onSkip：房主的跳过对所有人生效） */
export const dialogueNet = {
  onShow: null as null | ((l: Line, urgent: boolean) => void),
  onSkip: null as null | (() => void),
};
/** 联网客户端：服务器开始显示一句台词 —— 立刻换上（本地正在显示的那句收掉） */
export function showNetLine(l: Line, urgent: boolean) { queue.unshift({ l, urgent }); if (cur) { cur = null; } }
export function clearDialogue() { queue.length = 0; cur = null; $('radio').classList.remove('on'); }
/** 跳过当前台词（按回车或点击字幕框） */
export function skipLine() { if (cur) cur.t = cur.dur; dialogueNet.onSkip?.(); }

export function updateDialogue(dt: number) {
  if (!cur && queue.length) {
    const q = queue.shift()!; const sp = SPEAKERS[q.l.who] || SPEAKERS['光环'];
    cur = { l: q.l, t: 0, dur: Math.max(2.2, 1.0 + q.l.text.length * 0.11) }; (cur as any).urgent = q.urgent; shown = 0;
    dialogueNet.onShow?.(q.l, q.urgent);
    const r = $('radio'); r.classList.add('on'); r.classList.toggle('enemy', q.l.who === '织机');
    r.style.setProperty('--c', sp.color);
    $('radioFace').textContent = sp.init; $('radioName').textContent = q.l.who; $('radioTag').textContent = sp.tag; $('radioText').textContent = '';
    Sfx.play(q.l.who === '织机' ? 'charge' : 'hit', 0, 0.35);
  }
  if (!cur) return;
  cur.t += dt;
  const n = Math.min(cur.l.text.length, Math.floor(cur.t * 38));   // 打字机效果
  if (n !== shown) { shown = n; $('radioText').textContent = cur.l.text.slice(0, n); }
  if (cur.t >= cur.dur) { cur = null; if (!queue.length) $('radio').classList.remove('on'); }
}
