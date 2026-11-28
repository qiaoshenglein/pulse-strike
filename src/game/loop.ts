// 游戏模拟的「一步」与「一帧」：浏览器（main.ts）和服务器（server/）共用同一份代码，保证两边规则完全一致
// 这里不碰渲染：相机更新留在这里，是因为开火用的是相机的位置和朝向（不是画面效果）；曳光 / 粒子在服务器上是空函数
import { game, ult, addUlt } from './state';
import { updatePlayer, updateRegen } from './player';
import { updateCamera } from './camera';
import { updatePickups } from './pickups';
import { updateSpawner } from './spawner';
import { currentMap } from './maploader';
import { updateActorBuffs } from './actors';
import { ws, updateWeapon } from '../weapons/system';
import { updateEnemies, updateWrecks } from '../enemies/manager';
import { updateOrbs } from '../enemies/common';
import { updateMovers } from '../world/movers';
import { updateTurret } from '../ultimate/turret';
import { updateCampaign, clientCampaignStep } from '../campaign/runner';
import { campaign } from '../campaign/state';
import { updateMates, poseMates } from '../allies/mates';
import { sim, realNow } from '../core/simclock';
import { cine, updateCutscene } from '../campaign/cutscene';
import { updateAbilities } from '../heroes/abilities';
import { updateRemotes } from '../heroes/control/remote';
import { updateParticles, updateTracers } from '../fx/effects';
import { net, netHooks } from '../net/state';

/** 一步游戏模拟（只在游玩状态下调用） */
export function playStep(dt: number) {
  if (net.role === 'client') { clientStep(dt); return; }
  sim.tick(dt);
  sim.before?.(dt);   // 自动测试员：设置这一步的输入与瞄准
  const map = currentMap.def!;
  addUlt(ult.passive * dt);
  map.preUpdate?.(dt);   // 分区流式加载：先换区，再让任何东西移动
  updateMovers(dt);   // 最先更新：玩家 / 敌人 / 队友移动时用的是平台本帧的位置
  updateActorBuffs(dt);   // 临时护甲倒计时
  updateAbilities(dt);   // 英雄技能：要在玩家移动之前（冲刺 / 盾冲 / 钩索接管移动，举盾减速并禁止开火）
  updatePlayer(dt, ws.ads); updateRemotes(dt);   // 远端角色：按收到的输入指令走一步，同一套物理
  if (net.role !== 'server') updateWeapon(dt);   // 联网服务器：不模拟任何人的武器（命中由开枪的客户端报告）
  updateEnemies(dt); updateOrbs(dt); updateTurret(dt);
  if (campaign.active) { updateMates(dt); updateCampaign(dt); }
  updateSpawner(dt); updatePickups(dt); updateRegen(dt);
}

/**
 * 联网客户端的一步：只有本机玩家的移动是自己算的（预测）；电梯、别的玩家、AI 队友按服务器快照摆放；
 * 敌人、炮台跑 AI 只为了动画和预警（位置、伤害、生成、击毁都听服务器的）；本机玩家的技能本地预测；不跑任务、刷怪、医疗包
 */
function clientStep(dt: number) {
  sim.tick(dt);
  sim.before?.(dt);   // 联网测试机器人：设置这一步的输入
  currentMap.def!.preUpdate?.(dt);
  netHooks.clientPre?.(dt);
  updateActorBuffs(dt);
  updateAbilities(dt);   // 本机玩家的技能（移动预测、冷却、举盾）+ 技能物件的画面
  updatePlayer(dt, ws.ads);
  updateWeapon(dt); updateEnemies(dt); updateOrbs(dt); updateTurret(dt);   // 炮台：本地也索敌开火，只有画面
  clientCampaignStep(dt);   // 台词、自己的喊话、任务道具动画、互动提示
  netHooks.clientPost?.(dt);
}

/**
 * 一帧的模拟部分：过场镜头 / 游玩（自动测试加速时一帧里跑多步）/ 菜单与结算。返回这一帧跑了几步
 * 每步之后更新相机：开火用的是相机朝向
 */
/**
 * 在线模式下暂停时：别的玩家、敌人、电梯继续按服务器快照摆出来（屏幕不会冻结，看起来对局仍在进行），
 * 只挂起"我自己"这一侧的输入模拟和开火——毕竟联机对局是权威服务器在跑，没法真的为所有人暂停。
 */
function pausedNetStep(dt: number) {
  sim.tick(dt);
  currentMap.def!.preUpdate?.(dt);
  netHooks.clientPre?.(dt);
  updateEnemies(dt); updateOrbs(dt); updateTurret(dt);
  netHooks.clientPost?.(dt);
}

/**
 * 一帧的模拟部分：过场镜头 / 游玩（自动测试加速时一帧里跑多步）/ 菜单与结算。返回这一帧跑了几步
 * 每步之后更新相机：开火用的是相机朝向
 */
export function stepFrame(dt: number, r0 = realNow()) {
  let steps = 0;
  if (game.mode === 'play' && cine.active) {
    // 过场镜头：游戏模拟暂停，只更新镜头、字幕和敌人的姿态（Boss 在过场里不出招）
    sim.tick(dt); updateCutscene(dt); updateEnemies(dt); poseMates(dt); steps = 1;
  } else if (game.mode === 'play') {
    for (;;) {
      playStep(dt); steps++;
      if (steps >= sim.speed || game.mode !== 'play' || cine.active || realNow() - r0 > sim.budgetMs) break;
      updateCamera(dt); updateTracers(dt); updateParticles(dt);
    }
  } else if (game.mode === 'pause' && net.role === 'client') { pausedNetStep(dt); steps = 1; }
  else { sim.tick(dt); updateWrecks(dt); }
  updateTracers(dt); if (!cine.active) updateCamera(dt);
  return steps;
}
