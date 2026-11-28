// 快照插值：别人的角色、敌人、电梯都显示「现在 − 100 毫秒」时刻的状态，在收到的两个快照之间线性插值
// 时间用服务器时钟：客户端估计「服务器时钟 − 本地时钟」的差（clock），以后的显示时间 = 本地时间 + 差 − 100ms
import { wrapAngle } from '../core/util';
import { INTERP_MS } from './proto';

/** 服务器时钟估计：每收到一个快照更新一次（取「最早到达」的那一类，网络抖动时不会把显示时间往后推太多） */
export const clock = {
  off: 0, init: false,
  sample(serverT: number, localT: number) {
    const o = serverT - localT;
    if (!this.init) { this.off = o; this.init = true; return; }
    // 包来得比预期早（o 更大）：立刻跟上；来得晚：慢慢往回收（每次 2%）
    this.off = o > this.off ? o : this.off + (o - this.off) * 0.02;
  },
  /** 现在应该显示的服务器时刻 */
  renderT() { return performance.now() + this.off - INTERP_MS; },
  reset() { this.init = false; this.off = 0; },
};

/** 一串带时间的数值样本；angles 里列出的下标按角度插值（走最短的那边） */
export class Interp {
  t: number[] = []; v: number[][] = [];
  constructor(public n: number, public angles: number[] = []) {}
  push(t: number, vals: number[]) {
    if (this.t.length && t <= this.t[this.t.length - 1]) return;   // 乱序或重复：丢掉
    this.t.push(t); this.v.push(vals.slice(0, this.n));
    if (this.t.length > 12) { this.t.shift(); this.v.shift(); }
  }
  get empty() { return !this.t.length; }
  /** 在 rt 时刻的插值写进 out；超出最新样本时停在最新样本上（返回超出的秒数，调用方可以用速度外推） */
  get(rt: number, out: number[]): number {
    const T = this.t, V = this.v, N = T.length; if (!N) return 0;
    if (rt <= T[0]) { for (let i = 0; i < this.n; i++) out[i] = V[0][i]; return 0; }
    if (rt >= T[N - 1]) { for (let i = 0; i < this.n; i++) out[i] = V[N - 1][i]; return (rt - T[N - 1]) / 1000; }
    let j = 1; while (T[j] < rt) j++;
    const a = V[j - 1], b = V[j], k = (rt - T[j - 1]) / (T[j] - T[j - 1]);
    for (let i = 0; i < this.n; i++) out[i] = this.angles.includes(i) ? a[i] + wrapAngle(b[i] - a[i]) * k : a[i] + (b[i] - a[i]) * k;
    // 用不到的旧样本丢掉
    while (this.t.length > 3 && this.t[1] < rt - 500) { this.t.shift(); this.v.shift(); }
    return 0;
  }
  /** 外推到 rt 时刻（用最新两个样本的速度，最多往前推 maxS 秒）；rt 在样本范围内时等于插值 */
  extrap(rt: number, out: number[], maxS = 0.5): void {
    const T = this.t, V = this.v, N = T.length; if (!N) return;
    if (N < 2 || rt <= T[N - 1]) { this.get(rt, out); return; }
    const a = V[N - 2], b = V[N - 1], dtS = Math.max(1e-3, (T[N - 1] - T[N - 2]) / 1000), over = Math.min(maxS, (rt - T[N - 1]) / 1000);
    for (let i = 0; i < this.n; i++) out[i] = b[i] + (b[i] - a[i]) / dtS * over;
  }
  clear() { this.t.length = 0; this.v.length = 0; }
}
