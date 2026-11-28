// 联网测试机器人（M5b）：自动在地图上乱走 —— 随机挑 6~25 米外一个能走到的点，寻路过去，偶尔跳一下、停一下
// 只设置键盘输入和视角（和真人一样走预测 + 发指令），用来测同步：npm run nettest 会开两个这样的浏览器页面
import { V3, wrapAngle, rand, type Vec3 } from '../core/util';
import { player, input, game } from '../game/state';
import { sim } from '../core/simclock';
import { findPath, cellOf, nearestFree, NAV } from '../world/nav';

const B = { on: false, path: [] as Vec3[], goalT: 0, idleT: 0, jumpT: 3, stuckT: 0, last: new V3(), legs: 0, jumps: 0 };
export const botStats = () => ({ legs: B.legs, jumps: B.jumps });

function pickGoal() {
  for (let k = 0; k < 12; k++) {
    const a = rand() * Math.PI * 2, r = 6 + rand() * 19;
    const c = nearestFree(...(cellOf(player.pos.x + Math.cos(a) * r, player.pos.z + Math.sin(a) * r) as [number, number]));
    const goal = new V3(c[0] - NAV.ox + 0.5, player.pos.y, c[1] - NAV.oz + 0.5);
    const p = findPath(player.pos, goal, 8000);
    if (p.length) { B.path = p; B.goalT = 20; B.legs++; return; }
  }
  B.path = []; B.idleT = 1;
}
function step(dt: number) {
  if (game.mode !== 'play') return;
  const k = input.keys;
  k.KeyW = false;
  if (B.idleT > 0) { B.idleT -= dt; return; }
  B.goalT -= dt;
  if (!B.path.length || B.goalT <= 0) { if (rand() < 0.15) { B.idleT = 0.6 + rand(); B.path = []; return; } pickGoal(); return; }
  while (B.path.length && Math.hypot(B.path[0].x - player.pos.x, B.path[0].z - player.pos.z) < 0.7) B.path.shift();
  const wp = B.path[0]; if (!wp) return;
  const want = Math.atan2(-(wp.x - player.pos.x), -(wp.z - player.pos.z));   // 玩家约定：yaw = 0 朝 -Z
  player.yaw = wrapAngle(player.yaw + wrapAngle(want - player.yaw) * Math.min(1, dt * 8)); player.pitch = 0;
  k.KeyW = true;
  B.jumpT -= dt; if (B.jumpT <= 0) { B.jumpT = 3 + rand() * 5; input.jumpReq = true; B.jumps++; }
  // 卡住：2 秒挪不到 0.4 米就换个目标
  B.stuckT += dt; if (B.stuckT > 2) { if (player.pos.distanceTo(B.last) < 0.4) B.path = []; B.last.copy(player.pos); B.stuckT = 0; }
}
export function startBot() { if (B.on) return; B.on = true; sim.before = step; console.info('[net] 测试机器人开始乱走'); }
export function stopBot() { if (!B.on) return; B.on = false; if (sim.before === step) sim.before = null; input.keys.KeyW = false; }
