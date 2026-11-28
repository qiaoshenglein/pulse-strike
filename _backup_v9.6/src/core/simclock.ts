// 模拟时钟：自动测试员用来加速游戏（一帧里跑多步模拟）
// install() 之后 performance.now() 返回虚拟时间，每跑一步模拟推进 dt；游戏里所有用 performance.now() 计时的逻辑
// （回血延迟、AI 冷却、标记时长、任务计时……）都跟着虚拟时间走，所以加速后的结果和正常速度一致。
// 需要真实时间的地方（流式加载的每帧预算、耗时统计、加速的时间预算）用 realNow()。
const nativeNow = performance.now.bind(performance);
/** 真实时间（毫秒），不受虚拟时钟影响 */
export const realNow = () => nativeNow();
export const sim = {
  speed: 1,          // 每帧最多跑几步模拟（1 = 正常速度）
  budgetMs: 14,      // 每帧用于模拟的真实时间上限（毫秒）：到了就不再加步，保证页面还能响应
  render: true,      // false：不渲染画面（无头测试更快）；仍然每 30 帧渲染一次，便于观察
  renderEvery: 30,  // render = false 时每隔几帧渲染一次（0 = 完全不渲染：联网测试机器人用，免得软件渲染抢光 CPU）
  before: null as ((dt: number) => void) | null,   // 每步模拟之前调用（自动测试员在这里设置输入与瞄准）
  onFrame: null as ((realMs: number, steps: number) => void) | null,   // 每帧结束时调用（统计真实帧时间）
  installed: false, t: 0,
  install() {
    if (this.installed) return;
    this.t = nativeNow(); this.installed = true;
    Object.defineProperty(performance, 'now', { value: () => sim.t, configurable: true, writable: true });
  },
  uninstall() {
    if (!this.installed) return;
    delete (performance as any).now;   // 恢复原型上的 performance.now
    this.installed = false; this.speed = 1; this.render = true; this.before = null; this.onFrame = null;
  },
  /** 推进虚拟时间（没有 install 时什么也不做） */
  tick(dt: number) { if (this.installed) this.t += dt * 1000; },
};
