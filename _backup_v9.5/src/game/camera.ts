// 相机：菜单环绕镜头 / 第一人称（后坐、震动、步伐、横移侧倾、开镜变焦）/ 观战（第三人称跟随一个还能动的队友）
import { V3, damp, rand, lerp } from '../core/util';
import { camera, BASE_FOV, sky, muzzleLight } from '../core/render';
import { player, game, camFx } from './state';
import { W } from '../weapons/system';
import { currentMap } from './maploader';
import { vm } from '../weapons/vmstate';
import { actors, targetable, isHuman, type Actor } from './actors';
import { rayWorld } from '../world/physics';

let menuT = 0;
const _v = new V3(), _h = new V3(), _d = new V3();
/** 观战跟随的目标（真人优先）；点击 / 空格切换下一个 */
export const spect = { target: null as Actor | null };
function spectCandidates() { const c = actors.filter(a => a !== (player as unknown as Actor) && targetable(a)); return [...c.filter(isHuman), ...c.filter(a => !isHuman(a))]; }
export function cycleSpectate() {
  const c = spectCandidates(); if (!c.length) { spect.target = null; return; }
  const i = spect.target ? c.indexOf(spect.target) : -1; spect.target = c[(i + 1) % c.length];
}
function spectateCam(dt: number) {
  if (!spect.target || !targetable(spect.target)) { spect.target = null; cycleSpectate(); }
  const t = spect.target;
  if (camera.fov !== BASE_FOV) { camera.fov = BASE_FOV; camera.updateProjectionMatrix(); }
  if (!t) { camera.position.set(player.pos.x, player.pos.y + 6, player.pos.z + 6); camera.lookAt(player.pos); sky.position.copy(camera.position); return; }
  // 跟在目标身后 3.4m、头顶 1.9m 处，视角方向用鼠标（player.yaw / pitch）自己转；撞墙时拉近
  _h.set(t.pos.x, t.pos.y + 1.7, t.pos.z);
  const pitch = Math.max(-0.9, Math.min(0.6, player.pitch));
  _d.set(Math.sin(player.yaw) * Math.cos(pitch), -Math.sin(pitch) + 0.15, Math.cos(player.yaw) * Math.cos(pitch)).normalize();
  const r = rayWorld(_h, _d, 3.4), dist = Math.max(0.6, Math.min(3.4, r.t - 0.25));
  _v.copy(_h).addScaledVector(_d, dist);
  camera.position.lerp(_v, 1 - Math.exp(-12 * dt));
  camera.lookAt(_h);
  sky.position.copy(camera.position);
}
export function updateCamera(dt: number) {
  if (game.mode === 'menu') {
    menuT += dt * 0.06;
    const mc = currentMap.def!.menuCam;
    camera.position.set(mc.center.x + Math.sin(menuT) * mc.radius, mc.height + Math.sin(menuT * 0.7) * 1.2, mc.center.z + Math.cos(menuT) * mc.radius);
    camera.lookAt(mc.center); if (camera.fov !== 62) { camera.fov = 62; camera.updateProjectionMatrix(); }
    sky.position.copy(camera.position); return;
  }
  if (player.spectating) { spectateCam(dt); return; }
  camFx.kickV += (-200 * camFx.kick - 22 * camFx.kickV) * dt; camFx.kick += camFx.kickV * dt;
  camFx.shake = Math.max(0, camFx.shake - dt * 2.2);
  const sx = (rand() - .5) * camFx.shake * 0.02, sy = (rand() - .5) * camFx.shake * 0.02;
  const bob = Math.sin(vm.bobT * 2) * 0.025 * vm.bobAmt * (1 - vm.ads);
  camFx.down = damp(camFx.down || 0, player.downed ? 1 : 0, 6, dt);   // 倒地：视角降低、歪斜
  camera.position.set(player.pos.x, player.pos.y + player.eye - camFx.down * 1.1 + bob, player.pos.z);
  camera.rotation.set(player.pitch + camFx.kick * 0.5 + sy, player.yaw + sx, -vm.strafe * 0.012 + sx + camFx.down * 0.35);
  const targetFov = lerp(BASE_FOV, W().def.adsFov, vm.ads);
  if (Math.abs(camera.fov - targetFov) > 0.01) { camera.fov = targetFov; camera.updateProjectionMatrix(); }
  muzzleLight.position.copy(camera.position).addScaledVector(camera.getWorldDirection(_v), 1.2);
  muzzleLight.intensity = damp(muzzleLight.intensity, 0, 25, dt);
  sky.position.copy(camera.position);
}
