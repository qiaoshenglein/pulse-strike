// 动态配乐：Web Audio 实时合成（没有外部音频文件），四个声部按战况淡入淡出
//   探索：只有铺底和弦（Am – F – C – G）
//   交战：加上鼓和低音
//   Boss：再加上琶音主旋律，鼓改成每拍一下
// 音符用 AudioContext 的时间轴提前 0.2 秒排程（每帧调用一次 updateMusic），所以帧率波动不会让节奏乱掉
// M 键开关（记在本地存储里）；音量跟随音效总线，自动测试静音时一起静音
import { Sfx } from './audio';
import { hooks } from '../game/state';

const BPM = 108, STEP = 60 / BPM / 4;                    // 十六分音符
const PROG = [[57, 60, 64], [53, 57, 60], [48, 52, 55], [55, 59, 62]];   // Am F C G（MIDI 音高）
const MIX: number[][] = [[0.9, 0, 0, 0], [0.6, 0.9, 0.85, 0], [0.55, 1, 1, 0.75]];   // 每个强度下四个声部（铺底、鼓、低音、主旋律）的音量
const KEY = 'pulse-strike-music';
const mtof = (m: number) => 440 * Math.pow(2, (m - 69) / 12);

export const music = { on: true, level: -1 };
try { music.on = localStorage.getItem(KEY) !== '0'; } catch { /* 隐私模式 */ }
let bus: GainNode | null = null, layers: GainNode[] = [], nextT = 0, step = 0, mixNow = [0, 0, 0, 0];

function init() {
  const c = Sfx.ctx!; bus = c.createGain(); bus.gain.value = 0; bus.connect(Sfx.master);
  layers = [0, 1, 2, 3].map(() => { const g = c.createGain(); g.gain.value = 0; g.connect(bus!); return g; });
  nextT = c.currentTime + 0.1;
}
function tone(dest: AudioNode, type: OscillatorType, f: number, t: number, dur: number, vol: number, att = 0.005, cutoff = 0) {
  const c = Sfx.ctx!, o = c.createOscillator(), g = c.createGain();
  o.type = type; o.frequency.setValueAtTime(f, t);
  g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(vol, t + att); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  if (cutoff) { const fl = c.createBiquadFilter(); fl.type = 'lowpass'; fl.frequency.value = cutoff; o.connect(fl).connect(g); } else o.connect(g);
  g.connect(dest); o.start(t); o.stop(t + dur + 0.05);
}
function hit(dest: AudioNode, t: number, dur: number, f: number, type: BiquadFilterType, vol: number) {
  const c = Sfx.ctx!, s = c.createBufferSource(), fl = c.createBiquadFilter(), g = c.createGain();
  s.buffer = Sfx.noise; fl.type = type; fl.frequency.value = f;
  g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  s.connect(fl).connect(g).connect(dest); s.start(t, Math.random() * 0.5); s.stop(t + dur + 0.05);
}
function kick(dest: AudioNode, t: number, vol: number) {
  const c = Sfx.ctx!, o = c.createOscillator(), g = c.createGain();
  o.frequency.setValueAtTime(140, t); o.frequency.exponentialRampToValueAtTime(42, t + 0.14);
  g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.3);
  o.connect(g).connect(dest); o.start(t); o.stop(t + 0.35);
}
/** 排一个十六分音符位置上的所有音（只排当前听得见的声部） */
function schedule(t: number, i: number) {
  const bar = Math.floor(i / 16) % 4, s = i % 16, ch = PROG[bar], boss = mixNow[3] > 0.05;
  const [pad, drums, bass, lead] = layers;
  if (s === 0 && mixNow[0] > 0.02) {
    for (const m of ch) { tone(pad, 'triangle', mtof(m), t, STEP * 16 * 1.1, 0.045, 0.5); tone(pad, 'sine', mtof(m - 12), t, STEP * 16 * 1.1, 0.03, 0.8); }
  }
  if (mixNow[1] > 0.02) {
    if (s % 8 === 0 || (boss && s % 4 === 0)) kick(drums, t, 0.55);
    if (s === 4 || s === 12) hit(drums, t, 0.18, 1800, 'bandpass', 0.32);
    if (s % 2 === 1) hit(drums, t, 0.04, 7000, 'highpass', 0.12);
  }
  if (mixNow[2] > 0.02 && s % 2 === 0) tone(bass, 'sawtooth', mtof(ch[0] - 24), t, STEP * 1.8, 0.11, 0.005, 420 + (s % 4 === 0 ? 300 : 0));
  if (mixNow[3] > 0.02) { const m = ch[[0, 1, 2, 1][s % 4]] + (bar % 2 ? 24 : 12); tone(lead, 'square', mtof(m), t, STEP * 0.9, 0.035, 0.004, 2200); }
}
/** 每帧调用。level：-1 静音（菜单 / 结算），0 探索，1 交战，2 Boss；paused：暂停时压低音量 */
export function updateMusic(level: number, paused: boolean) {
  const c = Sfx.ctx; if (!c || c.state !== 'running') return;
  if (!bus) init();
  music.level = level;
  const mix = level < 0 || !music.on ? [0, 0, 0, 0] : MIX[Math.min(2, level)];
  layers.forEach((g, k) => { g.gain.setTargetAtTime(mix[k], c.currentTime, 1.4); mixNow[k] = g.gain.value; });
  bus!.gain.setTargetAtTime(!music.on || level < 0 ? 0 : paused ? 0.25 : 0.7, c.currentTime, 0.6);
  if (nextT < c.currentTime - 0.5) nextT = c.currentTime + 0.05;   // 标签页被挂起过：从现在重新开始
  while (nextT < c.currentTime + 0.2) { if (bus!.gain.value > 0.01 || level >= 0) schedule(nextT, step); nextT += STEP; step++; }
}
addEventListener('keydown', (e) => {
  if (e.code !== 'KeyM' || e.repeat) return;
  music.on = !music.on; try { localStorage.setItem(KEY, music.on ? '1' : '0'); } catch { /* 忽略 */ }
  hooks.feed(music.on ? '♪ 配乐 开' : '♪ 配乐 关');
});
