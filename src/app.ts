// 游戏本体（v9.9 从 main.ts 拆出来）：初始化系统 → 构建地图 → 预编译着色器 → 主循环。main.ts 负责加载页和下载这个文件
import { $, DEG } from './core/util';
import { IS_TOUCH, settings } from './core/env';
import { renderer, camera, vmCam, scene, vmScene, applyQuality, dynRes, renderFrame, updateShadowFocus, updateSky } from './core/render';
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
import { stepFrame } from './game/loop';
import { initNetUi } from './net/ui';
import { initMenu } from './ui/menu';
import { initAccount } from './net/account';
import { initChat } from './net/chat';
import { MAPS } from './world/maps';
import * as THREE from 'three';

document.body.classList.toggle('touch', IS_TOUCH);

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
let last = performance.now(), skipped = 0;
function frame(now: number) {
  requestAnimationFrame(frame);
  const r0 = realNow();
  const dt = Math.min((now - last) / 1000, 1 / 20); last = now;
  // 模拟（与服务器共用：game/loop.ts）。正常速度每帧一步；自动测试加速（sim.speed > 1）时在时间预算内多跑几步
  const steps = stepFrame(dt, r0);
  const map = currentMap.def!;
  updateLocalAvatar(dt); updateRemoteAvatars(dt);   // 第三人称：本机玩家的影子（过场里是完整模型）、远端角色
  if (!cine.active && (game.mode === 'play' || game.mode === 'pause')) vmScene.visible = !player.spectating;   // 观战：不显示持枪画面
  updateMusic(musicLevel(dt), game.mode === 'pause'); updateParticles(dt); map.animate(dt, now); updateSky(now * 0.001);
  updateShadowFocus(game.mode === 'menu' ? map.menuCam.center : player.pos);
  if (game.mode === 'play' || game.mode === 'pause') { updateViewmodel(dt); updateHud(dt); updateCampaignHud(); }
  pMat.uniforms.uScale.value = renderer.domElement.height / (2 * Math.tan(camera.fov * DEG / 2));
  if (sim.render || (sim.renderEvery > 0 && ++skipped % sim.renderEvery === 0)) { renderFrame(dt); dynRes(dt); }
  sim.onFrame?.(realNow() - r0, steps);
}

// =====================================================================
// 启动（v9.9）：分阶段进行，每一段之间让浏览器画一帧，加载页的进度条才走得动；
// 全部准备好（地图建好、着色器编译完、第一帧画出来）之后才淡出加载页、显示主菜单
// =====================================================================
type Progress = (p: number, text: string) => void;
const nextFrame = () => new Promise<void>(r => requestAnimationFrame(() => r()));
const wait = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
/** 把场景里所有物体（包括还没出场的敌人对象池、没拿在手上的枪）的着色器先编译好，免得第一次出现时卡一下 */
async function precompile(root: THREE.Object3D, cam: THREE.Camera) {
  const hidden: THREE.Object3D[] = [];
  root.traverse(o => { if (!o.visible) { hidden.push(o); o.visible = true; } });
  try { const r = renderer as any; if (r.compileAsync) await r.compileAsync(root, cam); else renderer.compile(root, cam); }
  catch (e) { console.warn('[boot] 预编译着色器失败（不影响游戏）', e); }
  finally { for (const o of hidden) o.visible = false; }
}
export async function start(progress: Progress) {
  progress(0.34, '初始化渲染器');
  await nextFrame();
  const initial = savedMapId();
  loadProgress();
  initHud(); initInput(); initFlow(initial); initCampaignHud();
  initMenu();    // 主菜单：首页 + 战役 / 遭遇战 / 联机 / 设置
  initNetUi();   // 「联机」页（M5）
  initAccount(); // 账号：游客 / 登录、战绩、进度云同步（v9.9）
  initChat();    // 联机文字聊天（v9.10）
  progress(0.42, '准备界面');
  await nextFrame();
  applyQuality(settings.quality);
  const mapId = selected.mode === 'campaign' ? CHAPTERS[selected.chapter].map : selected.id;
  progress(0.5, `构建地图 · ${MAPS.find(m => m.id === mapId)?.name ?? mapId}`);
  await nextFrame(); await nextFrame();
  loadMap(mapId);
  progress(0.78, '编译着色器');
  await nextFrame();
  await precompile(scene, camera);
  await precompile(vmScene, vmCam);
  progress(0.9, '预热画面');
  await nextFrame();
  // 字体：最多等 1.5 秒（国内访问 Google Fonts 可能很慢；等不到就用系统字体，之后加载好了会自动换上）
  try { await Promise.race([document.fonts.ready, wait(1500)]); } catch { /* 忽略 */ }
  requestAnimationFrame(frame);
  // 等两帧真正画出来（后处理的着色器在第一次渲染时才编译），再淡出加载页
  await nextFrame(); await nextFrame(); await nextFrame();
  progress(1, '准备就绪');
  (globalThis as any).__boot?.done();
  $('menu').classList.add('enter');
  setTimeout(() => $('menu').classList.remove('enter'), 900);
  // 自动测试员（按需加载，不进主包）：地址栏 ?autotest=4
  if (new URLSearchParams(location.search).has('autotest')) setTimeout(() => import('./dev/autotest').then(m => m.run(m.parseParams(new URLSearchParams(location.search)))), 600);
}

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
