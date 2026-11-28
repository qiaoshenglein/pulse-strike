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
import { initHud, updateHud } from './ui/hud';
import { initInput } from './ui/input';
import { spawnEnemy, damageEnemy } from './enemies/manager';
import { initCampaignHud, updateCampaignHud } from './ui/campaignHud';
import { updateCampaign, runnerState, objInfo, startChapter, retryFromCheckpoint } from './campaign/runner';
import { campaign, loadProgress } from './campaign/state';
import { CHAPTERS } from './campaign/chapters';
import { mates, updateMates, spawnMate, clearMates } from './allies/mates';
import './campaign/callouts';
import type { QualityName } from './core/env';

document.body.classList.toggle('touch', IS_TOUCH);
if (IS_TOUCH) { $('keysDesk').style.display = 'none'; $('keysTouch').style.display = 'block'; }

const initial = savedMapId();
loadProgress();
initHud(); initInput(); initFlow(initial); initCampaignHud();
document.querySelectorAll<HTMLElement>('.qsel button').forEach(b => b.addEventListener('click', (e) => { e.stopPropagation(); applyQuality(b.dataset.q as QualityName); }));
applyQuality(settings.quality);
loadMap(selected.mode === 'campaign' ? CHAPTERS[selected.chapter].map : selected.id);

let last = performance.now();
function frame(now: number) {
  requestAnimationFrame(frame);
  const dt = Math.min((now - last) / 1000, 1 / 20); last = now;
  const map = currentMap.def!;
  if (game.mode === 'play') {
    addUlt(ult.passive * dt);
    map.preUpdate?.(dt);   // 分区流式加载：先换区，再让任何东西移动
    updateMovers(dt);   // 最先更新：玩家 / 敌人 / 队友移动时用的是平台本帧的位置
    updatePlayer(dt, ws.ads); updateWeapon(dt); updateEnemies(dt); updateOrbs(dt); updateTurret(dt);
    if (campaign.active) { updateMates(dt); updateCampaign(dt); }
    updateSpawner(dt); updatePickups(dt); updateRegen(dt);
  } else updateWrecks(dt);
  updateTracers(dt); updateCamera(dt); updateParticles(dt); map.animate(dt, now); updateSky(now * 0.001);
  updateShadowFocus(game.mode === 'menu' ? map.menuCam.center : player.pos);
  if (game.mode === 'play' || game.mode === 'pause') { updateViewmodel(dt); updateHud(dt); updateCampaignHud(); }
  pMat.uniforms.uScale.value = renderer.domElement.height / (2 * Math.tan(camera.fov * DEG / 2));
  renderFrame(dt);
  dynRes(dt);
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
  get map() { return currentMap.def; },
};
(window as any).__pulse = debug;
