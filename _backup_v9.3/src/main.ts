// 入口：选图 → 构建地图 → 初始化系统 → 主循环
import './style.css';
import { $, DEG } from './core/util';
import { IS_TOUCH, settings } from './core/env';
import { renderer, camera, scene, vmScene, applyQuality, dynRes, renderFrame, updateShadowFocus, updateSky } from './core/render';
import { pMat, updateParticles, updateTracers } from './fx/effects';
import { NAV, findPath } from './world/nav';
import { colliders, levelStats } from './world/level';
import { rayWorld } from './world/physics';
import { player, game, ult, addUlt, input, hooks } from './game/state';
import { updatePlayer, updateRegen } from './game/player';
import { updateCamera } from './game/camera';
import { updatePickups } from './game/pickups';
import { updateSpawner, spawner } from './game/spawner';
import { loadMap, currentMap, savedMapId } from './game/maploader';
import { initFlow, startGame, pauseGame, resumeGame, returnToMenu, selectMap, selected } from './game/flow';
import { RT, W, ws, updateWeapon, switchTo } from './weapons/system';
import { updateViewmodel } from './weapons/viewmodel';
import { vm } from './weapons/vmstate';
import { enemies, updateEnemies, updateWrecks } from './enemies/manager';
import { updateOrbs } from './enemies/common';
import { movers, updateMovers, goTo } from './world/movers';
import { turret, updateTurret, activateUlt } from './ultimate/turret';
import { initHud, updateHud, rebuildHud } from './ui/hud';
import { initInput } from './ui/input';
import { spawnEnemy, damageEnemy } from './enemies/manager';
import { initCampaignHud, updateCampaignHud } from './ui/campaignHud';
import { updateCampaign, runnerState, objInfo, startChapter, retryFromCheckpoint } from './campaign/runner';
import { campaign, loadProgress } from './campaign/state';
import { CHAPTERS } from './campaign/chapters';
import { mates, updateMates, spawnMate, clearMates, poseMates } from './allies/mates';
import './campaign/callouts';
import type { QualityName } from './core/env';
import { sim, realNow } from './core/simclock';
import { cine, updateCutscene } from './campaign/cutscene';
import { updateMusic } from './core/music';
import { abil, applyHero, updateAbilities, useMobility, tacticalDown, tacticalUp, useUlt } from './heroes/abilities';
import { HEROES } from './heroes/defs';
import { updateLocalAvatar, localAvatar } from './heroes/control/local';
import { mirror, mirrorState, updateRemotes, updateRemoteAvatars, remotes } from './heroes/control/remote';
import { actors, partySize, updateActorBuffs } from './game/actors';
import { HeroAvatar } from './heroes/avatar';

document.body.classList.toggle('touch', IS_TOUCH);
if (IS_TOUCH) { $('keysDesk').style.display = 'none'; $('keysTouch').style.display = 'block'; }

const initial = savedMapId();
loadProgress();
initHud(); initInput(); initFlow(initial); initCampaignHud();
document.querySelectorAll<HTMLElement>('.qsel button').forEach(b => b.addEventListener('click', (e) => { e.stopPropagation(); applyQuality(b.dataset.q as QualityName); }));
applyQuality(settings.quality);
loadMap(selected.mode === 'campaign' ? CHAPTERS[selected.chapter].map : selected.id);

/** 配乐强度：Boss 在场 → 2；正在交战（敌人看见了目标、或者 4 秒内受过伤；停火后再保持 6 秒）→ 1；否则 0；菜单与结算 → -1 */
let combatHold = 0;
function musicLevel(dt: number) {
  if (game.mode === 'menu' || game.mode === 'over') { combatHold = 0; return -1; }
  let boss = false, fight = false;
  for (const e of enemies) if (e.alive) { if (e.type.boss) boss = true; if (e.ai?.see || (e.ai?.tgt && e.ai?.state !== 'patrol')) fight = true; }
  if (performance.now() - player.lastHurt < 4000) fight = true;
  if (fight) combatHold = 6; else combatHold -= dt;
  return boss ? 2 : combatHold > 0 ? 1 : 0;
}
/** 一步游戏模拟（只在游玩状态下调用） */
function playStep(dt: number) {
  sim.tick(dt);
  sim.before?.(dt);   // 自动测试员：设置这一步的输入与瞄准
  const map = currentMap.def!;
  addUlt(ult.passive * dt);
  map.preUpdate?.(dt);   // 分区流式加载：先换区，再让任何东西移动
  updateMovers(dt);   // 最先更新：玩家 / 敌人 / 队友移动时用的是平台本帧的位置
  updateActorBuffs(dt);   // 临时护甲倒计时
  updateAbilities(dt);   // 英雄技能：要在玩家移动之前（冲刺 / 盾冲 / 钩索接管移动，举盾减速并禁止开火）
  updatePlayer(dt, ws.ads); updateRemotes(dt);   // 远端角色（镜像分身）：按收到的输入指令走一步，同一套物理
  updateWeapon(dt); updateEnemies(dt); updateOrbs(dt); updateTurret(dt);
  if (campaign.active) { updateMates(dt); updateCampaign(dt); }
  updateSpawner(dt); updatePickups(dt); updateRegen(dt);
}
let last = performance.now(), skipped = 0;
function frame(now: number) {
  requestAnimationFrame(frame);
  const r0 = realNow();
  const dt = Math.min((now - last) / 1000, 1 / 20); last = now;
  let steps = 0;
  if (game.mode === 'play' && cine.active) {
    // 过场镜头：游戏模拟暂停，只更新镜头、字幕和敌人的姿态（Boss 在过场里不出招）
    sim.tick(dt); updateCutscene(dt); updateEnemies(dt); poseMates(dt); steps = 1;
  } else if (game.mode === 'play') {
    // 正常速度：每帧一步。自动测试加速（sim.speed > 1）：在时间预算内多跑几步；中间的每一步之后更新相机（开火用的是相机朝向）
    for (;;) {
      playStep(dt); steps++;
      if (steps >= sim.speed || game.mode !== 'play' || cine.active || realNow() - r0 > sim.budgetMs) break;
      updateCamera(dt); updateTracers(dt); updateParticles(dt);
    }
  } else { sim.tick(dt); updateWrecks(dt); }
  const map = currentMap.def!;
  updateTracers(dt); if (!cine.active) updateCamera(dt);
  updateLocalAvatar(dt); updateRemoteAvatars(dt);   // 第三人称：本机玩家的影子（过场里是完整模型）、远端角色
  if (!cine.active && (game.mode === 'play' || game.mode === 'pause')) vmScene.visible = !player.spectating;   // 观战：不显示持枪画面
  updateMusic(musicLevel(dt), game.mode === 'pause'); updateParticles(dt); map.animate(dt, now); updateSky(now * 0.001);
  updateShadowFocus(game.mode === 'menu' ? map.menuCam.center : player.pos);
  if (game.mode === 'play' || game.mode === 'pause') { updateViewmodel(dt); updateHud(dt); updateCampaignHud(); }
  pMat.uniforms.uScale.value = renderer.domElement.height / (2 * Math.tan(camera.fov * DEG / 2));
  if (sim.render || ++skipped % 30 === 0) { renderFrame(dt); dynRes(dt); }
  sim.onFrame?.(realNow() - r0, steps);
}
requestAnimationFrame(frame);
$('loading').style.display = 'none';

/** 调试接口：浏览器控制台里可用 __pulse 访问（自动化测试也用它） */
export const debug = {
  startGame, pauseGame, resumeGame, returnToMenu, selectMap, loadMap, activateUlt, switchTo,
  player, game, input, ult, ws, RT, W, vm, enemies, turret, spawner, currentMap,
  spawnEnemy, damageEnemy, hooks, campaign, runnerState, objInfo, startChapter, retryFromCheckpoint, mates, spawnMate, clearMates, CHAPTERS, selected,
  movers, goTo,
  camera, scene, vmScene, renderer, rayWorld, colliders, NAV, findPath, levelStats,
  // 英雄（v9.1）：__pulse.hero('anvil') 当场换英雄；__pulse.mirror() 镜像分身；__pulse.avatar(…) 在准星前摆一个模型看
  abil, HEROES, applyHero, useMobility, tacticalDown, tacticalUp, useUlt, mirror, mirrorState, localAvatar,
  // 多角色（M4）：__pulse.actors 所有角色，__pulse.partySize() 计入缩放的人数，__pulse.remotes 远端角色
  actors, partySize, remotes,
  hero(id: keyof typeof HEROES) { selected.hero = id; applyHero(id); rebuildHud(); return `当前英雄：${HEROES[id].name}`; },
  avatar(id: keyof typeof HEROES = 'spark', act = '') {
    const a = new HeroAvatar(id); a.show(true);
    a.pose.pos.set(player.pos.x - Math.sin(player.yaw) * 3, player.pos.y, player.pos.z - Math.cos(player.yaw) * 3); a.pose.yaw = player.yaw; a.pose.act = act; a.snap(); a.update(0.016);
    return a;
  },
  get map() { return currentMap.def; },
};
(window as any).__pulse = debug;

// ---------- 自动测试员（按需加载，不进主包）：地址栏 ?autotest=4，或控制台 __pulse.autotest({ chapters: [4] }) ----------
(debug as any).autotest = (o?: any) => import('./dev/autotest').then(m => m.run(o));
if (new URLSearchParams(location.search).has('autotest')) setTimeout(() => import('./dev/autotest').then(m => m.run(m.parseParams(new URLSearchParams(location.search)))), 600);
