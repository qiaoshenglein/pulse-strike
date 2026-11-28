// 联网事件（M5）：服务器上没有声音、粒子、HUD，这些调用被记成事件，以后发给客户端去播放 / 显示
// M5a 只统计数量（selftest 报告里列出来，证明事件确实被收集了）；M5b 起 on = true 时会把事件本身留下来广播
export interface NetEvent { t: number; type: string; a?: unknown }
export const netEvents = {
  on: false,                              // true：保留事件内容（联网广播用）
  list: [] as NetEvent[],
  counts: {} as Record<string, number>,   // 每种事件的累计数量
  push(type: string, a?: unknown) {
    this.counts[type] = (this.counts[type] || 0) + 1;
    if (this.on) this.list.push({ t: performance.now(), type, a });
  },
  /** 取走这一批事件（广播后清空） */
  drain() { const l = this.list; this.list = []; return l; },
  reset() { this.list = []; this.counts = {}; },
};
