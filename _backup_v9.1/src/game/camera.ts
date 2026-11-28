// 相机：菜单环绕镜头 / 第一人称（后坐、震动、步伐、横移侧倾、开镜变焦）
import { V3, damp, rand, lerp } from '../core/util';
import { camera, BASE_FOV, sky, muzzleLight } from '../core/render';
import { player, game, camFx } from './state';
import { W } from '../weapons/system';
import { currentMap } from './maploader';
import { vm } from '../weapons/vmstate';

let menuT = 0;
const _v = new V3();
export function updateCamera(dt: number) {
  if (game.mode === 'menu') {
    menuT += dt * 0.06;
    const mc = currentMap.def!.menuCam;
    camera.position.set(mc.center.x + Math.sin(menuT) * mc.radius, mc.height + Math.sin(menuT * 0.7) * 1.2, mc.center.z + Math.cos(menuT) * mc.radius);
    camera.lookAt(mc.center); if (camera.fov !== 62) { camera.fov = 62; camera.updateProjectionMatrix(); }
    sky.position.copy(camera.position); return;
  }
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
