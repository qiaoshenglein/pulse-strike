// 无画面的游戏主机：和 main.ts 做同样的初始化，但不碰 HUD 输入、画面、配乐；每帧只跑模拟
// 每帧：stepFrame（与浏览器共用的模拟代码）→ 地图动画（有的地图会在这里移动机关）→ 持枪状态（换弹 / 切枪计时在这里推进）
import { flushFrame } from './dom-shim';
import { loadProgress } from '../src/campaign/state';
import { initFlow, selected } from '../src/game/flow';
import { loadMap, currentMap } from '../src/game/maploader';
import { CHAPTERS } from '../src/campaign/chapters';
import { initHud } from '../src/ui/hud';
import '../src/campaign/callouts';
import { stepFrame } from '../src/game/loop';
import { updateViewmodel } from '../src/weapons/viewmodel';
import { game } from '../src/game/state';
import { sim, realNow } from '../src/core/simclock';

export function initHeadless() {
  loadProgress();
  initHud();   // 服务器版：只把击杀信息 / 横幅接到事件上
  initFlow('plaza');
  loadMap(selected.mode === 'campaign' ? CHAPTERS[selected.chapter].map : selected.id);
}

/** 一帧：模拟 + 地图动画 + 持枪状态；然后执行这一帧排队的动画帧回调（自动测试员在这里检查一次进度） */
export function frame(dt: number) {
  const r0 = realNow();
  const steps = stepFrame(dt, r0);
  currentMap.def?.animate(dt, performance.now());
  if (game.mode === 'play' || game.mode === 'pause') updateViewmodel(dt);
  sim.onFrame?.(realNow() - r0, steps);
  flushFrame();
  return steps;
}
