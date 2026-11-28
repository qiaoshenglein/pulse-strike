// 音效：Web Audio 实时合成（无外部素材；首次触摸/点击时解锁，兼容 iOS Safari）
import { clamp } from './util';

type Ctx = AudioContext;
export const Sfx = {
  ctx: null as Ctx | null,
  master: null as any, comp: null as any, noise: null as AudioBuffer | null,
  init() {
    if (this.ctx) { this.ctx.resume(); return; }
    const AC = (window as any).AudioContext || (window as any).webkitAudioContext; if (!AC) return;
    const c: Ctx = this.ctx = new AC();
    this.comp = c.createDynamicsCompressor(); this.comp.threshold.value = -16; this.comp.ratio.value = 5;
    this.master = c.createGain(); this.master.gain.value = 0.75; this.master.connect(this.comp); this.comp.connect(c.destination);
    const len = c.sampleRate; const b = c.createBuffer(1, len, c.sampleRate); const d = b.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1; this.noise = b;
    const s = c.createBufferSource(); s.buffer = c.createBuffer(1, 1, 22050); s.connect(c.destination); s.start(0);   // iOS 解锁
    // 环境风声
    const w = c.createBufferSource(); w.buffer = b; w.loop = true; const wf = c.createBiquadFilter(); wf.type = 'lowpass'; wf.frequency.value = 380;
    const wg = c.createGain(); wg.gain.value = 0.035; w.connect(wf).connect(wg).connect(this.master); w.start();
    c.resume();
  },
  out(pan = 0, vol = 1) {
    const c = this.ctx!; let n = this.master;
    if (pan !== 0 && c.createStereoPanner) { const p = c.createStereoPanner(); p.pan.value = clamp(pan, -1, 1); p.connect(n); n = p; }
    if (vol !== 1) { const g = c.createGain(); g.gain.value = vol; g.connect(n); n = g; }
    return n;
  },
  nz(t: number, dur: number, f: number, type: BiquadFilterType, vol: number, dest: AudioNode, q = 0.8, rate = 1) {
    const c = this.ctx!, s = c.createBufferSource(); s.buffer = this.noise; s.playbackRate.value = rate;
    const fl = c.createBiquadFilter(); fl.type = type; fl.frequency.value = f; fl.Q.value = q;
    const g = c.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + 0.003); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    s.connect(fl).connect(g).connect(dest); s.start(t, Math.random() * 0.5); s.stop(t + dur + 0.05);
  },
  tn(t: number, type: OscillatorType, f0: number, f1: number, dur: number, vol: number, dest: AudioNode, att = 0.003) {
    const c = this.ctx!, o = c.createOscillator(); o.type = type; o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(Math.max(f1, 1), t + dur);
    const g = c.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + att); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(dest); o.start(t); o.stop(t + dur + 0.05);
  },
  play(name: string, pan = 0, vol = 1) {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const t = this.ctx.currentTime, o = this.out(pan, vol);
    switch (name) {
      // ---- 武器 ----
      case 'rifle': this.nz(t, 0.09, 2600, 'bandpass', 0.45, o); this.nz(t, 0.16, 500, 'lowpass', 0.6, o); this.tn(t, 'square', 1500, 240, 0.07, 0.1, o); this.tn(t, 'sine', 170, 45, 0.13, 0.75, o); break;
      case 'pistol': this.nz(t, 0.3, 900, 'lowpass', 0.9, o); this.tn(t, 'sine', 120, 32, 0.32, 1.0, o); this.tn(t, 'sawtooth', 900, 110, 0.13, 0.14, o); this.nz(t + 0.02, 0.55, 320, 'bandpass', 0.22, o); break;
      case 'shotgun': this.nz(t, 0.38, 700, 'lowpass', 1.0, o); this.tn(t, 'sine', 95, 30, 0.36, 1.0, o); this.nz(t, 0.12, 1800, 'bandpass', 0.55, o); this.tn(t, 'square', 640, 120, 0.1, 0.12, o); this.nz(t + 0.03, 0.6, 260, 'bandpass', 0.25, o); break;
      case 'pump': this.nz(t, 0.05, 1400, 'bandpass', 0.32, o, 2); this.nz(t + 0.13, 0.06, 900, 'bandpass', 0.34, o, 2); this.tn(t + 0.13, 'triangle', 420, 300, 0.06, 0.1, o); break;
      case 'rail': this.tn(t, 'sawtooth', 2400, 300, 0.25, 0.22, o); this.nz(t, 0.15, 4200, 'highpass', 0.5, o); this.tn(t, 'sine', 160, 38, 0.45, 0.95, o); this.nz(t, 0.55, 420, 'lowpass', 0.45, o); this.tn(t + 0.02, 'sine', 3300, 3000, 0.45, 0.06, o); break;
      // v9.3 新武器 / 技能
      case 'minigun': this.nz(t, 0.06, 1900, 'bandpass', 0.32, o); this.tn(t, 'square', 900, 200, 0.045, 0.06, o); this.tn(t, 'sine', 140, 50, 0.08, 0.5, o); break;
      case 'smg': this.nz(t, 0.06, 3200, 'bandpass', 0.36, o); this.nz(t, 0.1, 700, 'lowpass', 0.4, o); this.tn(t, 'square', 1900, 380, 0.05, 0.07, o); break;
      case 'needle': this.tn(t, 'sine', 2600, 900, 0.09, 0.22, o); this.nz(t, 0.05, 5200, 'highpass', 0.3, o); this.tn(t, 'triangle', 420, 160, 0.1, 0.25, o); break;
      case 'beam': this.tn(t, 'sine', 740, 760, 0.13, 0.05, o, 0.02); this.tn(t, 'sine', 1110, 1130, 0.13, 0.03, o, 0.02); break;
      case 'beamDmg': this.tn(t, 'sawtooth', 300, 320, 0.13, 0.035, o, 0.02); this.tn(t, 'sine', 600, 620, 0.13, 0.04, o, 0.02); break;
      case 'jet': this.nz(t, 0.5, 600, 'lowpass', 0.6, o, 0.8); this.nz(t, 0.35, 2400, 'bandpass', 0.25, o); this.tn(t, 'sawtooth', 120, 260, 0.4, 0.12, o); break;
      case 'nano': this.tn(t, 'sine', 1200, 2200, 0.18, 0.14, o, 0.01); this.tn(t + 0.08, 'triangle', 1800, 2600, 0.16, 0.1, o); break;
      case 'resurrect': [523, 784, 1046, 1568].forEach((f, i) => this.tn(t + i * 0.07, 'sine', f, f * 1.01, 0.6, 0.18, o, 0.02)); this.nz(t, 0.9, 900, 'lowpass', 0.3, o, 0.6); break;
      case 'railReady': this.tn(t, 'sine', 1800, 1800, 0.08, 0.12, o); this.tn(t + 0.07, 'sine', 2400, 2400, 0.1, 0.1, o); break;
      case 'empty': this.nz(t, 0.03, 3000, 'highpass', 0.2, o); break;
      case 'magOut': this.nz(t, 0.05, 1800, 'bandpass', 0.35, o, 2); this.tn(t, 'triangle', 600, 300, 0.08, 0.12, o); break;
      case 'magIn': this.nz(t, 0.04, 2400, 'bandpass', 0.45, o, 2); this.tn(t + 0.05, 'sine', 900, 1800, 0.12, 0.1, o); break;
      case 'swap': this.nz(t, 0.06, 1500, 'bandpass', 0.25, o, 2); this.nz(t + 0.12, 0.05, 2200, 'bandpass', 0.25, o, 2); break;
      // ---- 命中反馈 ----
      case 'hit': this.tn(t, 'sine', 2100, 1900, 0.06, 0.22, o); break;
      case 'head': this.tn(t, 'sine', 2600, 2500, 0.09, 0.3, o); this.tn(t + 0.04, 'sine', 3400, 3300, 0.1, 0.18, o); break;
      case 'kill': this.tn(t, 'triangle', 880, 880, 0.12, 0.3, o); this.tn(t + 0.08, 'triangle', 1320, 1320, 0.2, 0.28, o); break;
      case 'shieldHit': this.tn(t, 'triangle', 520, 430, 0.08, 0.14, o); this.nz(t, 0.05, 2600, 'bandpass', 0.16, o, 3); break;
      case 'shieldBreak': this.nz(t, 0.5, 1500, 'bandpass', 0.6, o, 1); this.tn(t, 'sawtooth', 800, 80, 0.5, 0.3, o); this.nz(t, 0.35, 5000, 'highpass', 0.32, o); break;
      // ---- 敌人 ----
      case 'eshot': this.tn(t, 'sawtooth', 700, 160, 0.16, 0.18, o); this.nz(t, 0.12, 1200, 'bandpass', 0.2, o); break;
      case 'alert': this.tn(t, 'square', 700, 700, 0.07, 0.08, o); this.tn(t + 0.09, 'square', 1050, 1050, 0.09, 0.08, o); break;
      case 'charge': this.tn(t, 'sine', 300, 1200, 0.3, 0.08, o, 0.05); break;
      case 'boom': this.nz(t, 0.9, 600, 'lowpass', 1.0, o); this.tn(t, 'sine', 90, 30, 0.7, 0.9, o); this.nz(t, 0.3, 3000, 'bandpass', 0.3, o); break;
      case 'slamCharge': this.tn(t, 'sawtooth', 110, 260, 0.6, 0.16, o, 0.06); this.nz(t, 0.6, 400, 'lowpass', 0.2, o); break;
      case 'slam': this.nz(t, 0.7, 320, 'lowpass', 1.0, o); this.tn(t, 'sine', 70, 24, 0.55, 1.0, o); this.nz(t, 0.2, 2400, 'bandpass', 0.3, o); break;
      case 'lock': this.tn(t, 'sine', 900, 2000, 1.05, 0.09, o, 0.12); this.tn(t, 'square', 450, 1000, 1.05, 0.025, o, 0.12); break;
      case 'rocket': this.nz(t, 0.55, 900, 'bandpass', 0.7, o, 1.2, 0.8); this.tn(t, 'sawtooth', 240, 55, 0.45, 0.2, o); this.nz(t, 0.18, 2800, 'highpass', 0.35, o); this.tn(t, 'sine', 110, 40, 0.3, 0.6, o); break;
      case 'liftStart': this.nz(t, 0.25, 300, 'lowpass', 0.6, o); this.tn(t, 'sawtooth', 55, 90, 0.9, 0.08, o, 0.15); this.tn(t + 0.05, 'sine', 120, 165, 0.9, 0.12, o, 0.2); break;
      case 'liftStop': this.nz(t, 0.2, 260, 'lowpass', 0.6, o); this.tn(t + 0.08, 'sine', 1320, 1320, 0.5, 0.1, o); this.tn(t + 0.08, 'sine', 1980, 1980, 0.35, 0.05, o); break;
      case 'liftBeep': this.tn(t, 'square', 880, 880, 0.07, 0.05, o); break;
      case 'zap': this.tn(t, 'square', 2300, 380, 0.13, 0.2, o); this.nz(t, 0.09, 3200, 'bandpass', 0.28, o); break;
      case 'droneDown': this.tn(t, 'sine', 900, 110, 0.9, 0.2, o); break;
      // ---- 终极技能：轨道炮台 ----
      case 'ultReady': [660, 880, 1320].forEach((f, i) => this.tn(t + i * 0.09, 'triangle', f, f, 0.22, 0.18, o)); break;
      case 'turretDrop': this.nz(t, 0.75, 700, 'bandpass', 0.5, o, 0.6, 0.6); this.tn(t, 'sawtooth', 220, 1400, 0.7, 0.1, o, 0.3); this.nz(t + 0.68, 0.9, 500, 'lowpass', 1.0, o); this.tn(t + 0.68, 'sine', 80, 28, 0.7, 0.9, o); break;
      case 'turretShot': this.tn(t, 'square', 1700, 900, 0.05, 0.07, o); this.nz(t, 0.04, 3600, 'bandpass', 0.12, o); break;
      case 'turretPulse': this.tn(t, 'sawtooth', 620, 110, 0.32, 0.24, o); this.nz(t, 0.3, 900, 'lowpass', 0.55, o); break;
      case 'turretEnd': this.tn(t, 'sine', 800, 100, 0.6, 0.25, o); this.nz(t + 0.5, 0.4, 900, 'lowpass', 0.4, o); break;
      // ---- 玩家 ----
      case 'hurt': this.tn(t, 'sine', 160, 60, 0.18, 0.5, o); this.nz(t, 0.12, 700, 'lowpass', 0.4, o); break;
      case 'heal': this.tn(t, 'sine', 600, 1200, 0.35, 0.2, o, 0.02); this.tn(t + 0.1, 'sine', 900, 1800, 0.35, 0.15, o, 0.02); break;
      case 'step': this.nz(t, 0.06, 500 + Math.random() * 200, 'lowpass', 0.14, o); break;
      case 'land': this.nz(t, 0.1, 400, 'lowpass', 0.35, o); break;
      case 'win': [523, 659, 784, 1046].forEach((f, i) => this.tn(t + i * 0.12, 'triangle', f, f, 0.35, 0.25, o)); break;
      case 'lose': [392, 330, 262].forEach((f, i) => this.tn(t + i * 0.18, 'triangle', f, f * 0.98, 0.45, 0.25, o)); break;
    }
  },
};
