// 持枪画面动画：视角摆动 / 步伐晃动 / 后坐弹簧（绕握把翻转）/ 换弹（左手抓弹匣）/ 泵动 / 切枪 / 落地 / 开镜隐藏
import * as THREE from 'three';
import { V3, DEG, _Y, clamp, damp, lerp, smooth, rand } from '../core/util';
import { camera, vmFlash, vmSun, VM_KEY, SUN_DIR } from '../core/render';
import { Sfx } from '../core/audio';
import { player, input } from '../game/state';
import { W, ws } from './system';
import { vm } from './vmstate';

const _p = new V3(), _r = new V3(), _v = new V3(), _v2 = new V3(), _q = new THREE.Quaternion();

export function updateViewmodel(dt: number) {
  const w = W(), m = w.model, sp = m.spec, def = w.def; vm.t += dt;
  vm.ads = damp(vm.ads, ws.ads && ws.reloadT < 0 && ws.switchT < 0 ? 1 : 0, def.adsSpeed, dt);
  // 视角摆动（枪模滞后于视角）
  const tx = clamp(-input.lookDX * 0.00045, -0.035, 0.035), ty = clamp(input.lookDY * 0.00045, -0.03, 0.03);
  vm.sx = damp(vm.sx, tx, 9, dt); vm.sy = damp(vm.sy, ty, 9, dt);
  input.lookDX = 0; input.lookDY = 0;
  // 步伐晃动
  const spd = Math.hypot(player.vel.x, player.vel.z);
  vm.bobAmt = damp(vm.bobAmt, player.onGround ? Math.min(spd / 5.5, 1) : 0, 8, dt);
  vm.bobT += dt * (4 + spd * 1.45);
  const bobK = vm.bobAmt * (1 - 0.85 * vm.ads);
  const bx = Math.sin(vm.bobT) * 0.012 * bobK, by = -Math.abs(Math.cos(vm.bobT)) * 0.011 * bobK;
  const breathe = Math.sin(vm.t * 1.7) * 0.0018 * (1 - vm.ads);
  // 横移侧倾
  _v.copy(player.vel).applyAxisAngle(_Y, -player.yaw);
  vm.strafe = damp(vm.strafe, clamp(_v.x / 5.5, -1, 1), 7, dt);
  // 后坐弹簧（阻尼振子）：位移、上抬、侧滚三路
  vm.recoilV += (-220 * vm.recoil - 20 * vm.recoilV) * dt; vm.recoil += vm.recoilV * dt;
  vm.recoilRV += (-260 * vm.recoilR - 24 * vm.recoilRV) * dt; vm.recoilR += vm.recoilRV * dt;
  vm.rollV += (-240 * vm.roll - 22 * vm.rollV) * dt; vm.roll += vm.rollV * dt;
  vm.landV += (-160 * vm.land - 16 * vm.landV) * dt; vm.land += vm.landV * dt;
  // 换弹：整枪抬起左翻 -> 左手抓弹匣 -> 弹匣连手下拉出画面 -> 带新弹匣回来插入 -> 左手回护木
  let rl = 0, magY = 0, magZ = 0, magRX = 0, grab = 0;
  if (ws.reloadT >= 0) {
    const t = ws.reloadT / def.reload;
    rl = smooth(t / 0.16) * (1 - smooth((t - 0.82) / 0.18));
    const mo = smooth((t - 0.24) / 0.2) * (1 - smooth((t - 0.52) / 0.24));
    magY = -def.magDrop * mo; magZ = 0.05 * mo; magRX = -0.25 * mo;
    grab = smooth((t - 0.06) / 0.16) * (1 - smooth((t - 0.8) / 0.14));
    if (t > 0.3 && !ws.magOutPlayed) { ws.magOutPlayed = true; Sfx.play('magOut'); }
    if (t > 0.76 && !ws.magInPlayed) { ws.magInPlayed = true; Sfx.play('magIn'); vm.recoilRV += 4; vm.recoilV += 0.3; }
  }
  // 泵动：护木（连同左手）后拉再推回
  let pumpZ = 0;
  if (ws.pumpT >= 0 && def.pump) {
    const t = ws.pumpT - def.pump.t0;
    pumpZ = def.pump.dist * smooth(t / (def.pump.dur * 0.4)) * (1 - smooth((t - def.pump.dur * 0.5) / (def.pump.dur * 0.5)));
  }
  // 切枪（下放 -> 换模型 -> 抬起）
  let sw = 0;
  if (ws.switchT >= 0) { const t = ws.switchT / 0.5; sw = t < 0.5 ? smooth(t * 2) : 1 - smooth((t - 0.5) * 2); }
  vm.raise = damp(vm.raise, 0, 6, dt);
  const down = Math.max(sw, vm.raise);
  // 合成基础位姿
  const hip = sp.hip!, ads = sp.ads!, hr = sp.rot!, ar = sp.adsRot!;
  const k = def.scope ? smooth(clamp(vm.ads / 0.82, 0, 1)) : vm.ads, rp = def.rlPos, rr = def.rlRot;   // 狙击：镜筒在切到瞄准镜画面前对正
  _p.set(lerp(hip[0], ads[0], k), lerp(hip[1], ads[1], k), lerp(hip[2], ads[2], k));
  _p.x += vm.sx * (1 - 0.7 * k) + bx + rp[0] * rl;
  _p.y += vm.sy * (1 - 0.7 * k) + by + breathe - vm.land * 0.05 - down * 0.3 + rp[1] * rl + vm.recoil * 0.06;
  _p.z += vm.recoil * 0.45 * (1 - 0.5 * k) + rp[2] * rl;
  _r.set(lerp(hr[0], ar[0], k) * DEG, lerp(hr[1], ar[1], k) * DEG, lerp(hr[2], ar[2], k) * DEG);
  _r.x += vm.sy * 1.2 - down * 0.9 + rr[0] * DEG * rl - vm.land * 0.3 + pumpZ * 0.6;
  _r.y += vm.sx * 1.6 + rr[1] * DEG * rl;
  _r.z += -vm.sx * 1.2 - vm.strafe * 0.06 * (1 - k) + rr[2] * DEG * rl + bx * 2;
  m.root.position.copy(_p); m.root.rotation.set(_r.x, _r.y, _r.z);
  m.kick.rotation.set(vm.recoilR * 0.15 * (1 - 0.35 * k), 0, vm.roll * 0.06 * (1 - 0.5 * k));   // 绕握把支点翻转
  m.mag.position.set(0, magY, magZ); m.mag.rotation.set(magRX, 0, 0);
  m.pump.position.set(0, 0, pumpZ);
  // 转管：预热时开始转，开火时转到满速（每秒约 6 圈）
  if (def.spin) { ws.spinA = (ws.spinA + dt * ws.spin * 38) % (Math.PI * 2); m.spin.rotation.z = ws.spinA; }
  // 左手 = 弹匣变换 ∘ 抓取偏移：抓住后与弹匣刚性同步；平时跟随泵动护木
  if (def.toMag) {
    m.lhand.position.set(def.toMag[0] * grab, def.toMag[1] * grab, def.toMag[2] * grab).applyEuler(m.mag.rotation).add(m.mag.position);
    m.lhand.position.z += pumpZ * (1 - grab);
    m.lhand.rotation.copy(m.mag.rotation);
  }
  // 能量指示：随弹药量变化；电磁狙击蓄力时线圈逐渐变亮
  const ammoK = w.ammo / def.mag;
  m.mats.glow.emissiveIntensity = (ws.reloadT >= 0 ? 0.8 : 1.2 + 1.8 * ammoK) + (vm.flashT > 0 ? 1.2 : 0) + (def.rail ? ws.charge * 4 : 0) + (def.spin ? ws.spin * 2 : 0);
  // 纽带 / 针刺的薄荷绿发光件：光束工作时脉动
  if (m.mats.mglow) m.mats.mglow.emissiveIntensity = 2.2 + 1.3 * ammoK + vm.heat * (2 + Math.sin(vm.t * 30) * 1.2);
  vm.heat = Math.max(0, vm.heat - dt * (ws.firing ? 0.25 : 1.6));
  m.mats.heat.emissiveIntensity = vm.heat * 4.5 + (def.rail ? ws.charge * 5 : 0);
  // 枪口火焰：开镜时缩小
  vm.flashT -= dt;
  const fOn = vm.flashT > 0; m.flash.visible = fOn; m.side.visible = fOn;
  if (fOn) {
    const s = def.flashSize * (0.8 + rand() * 0.4) * (1 - 0.55 * k);
    m.flash.scale.set(s, s, 1); m.flash.material.rotation = rand() * 6.28;
    m.side.rotation.y = rand() * 6.28; m.side.scale.set(0.7 + rand() * 0.6, 0.7 + rand() * 0.6, 1);
  }
  // 狙击镜：完全开镜时隐藏持枪模型（由 HUD 画瞄准镜）
  vm.scoped = !!def.scope && vm.ads > 0.82;
  m.root.visible = !vm.scoped;
  m.inner.updateWorldMatrix(true, false);
  const mz = sp.muzzle!; m.inner.localToWorld(vmFlash.position.set(mz[0], mz[1], mz[2]));
  vmFlash.intensity = damp(vmFlash.intensity, 0, 30, dt);
  // 持枪层主光：固定相机空间方向，混入 30% 的真实太阳方向
  _v.copy(SUN_DIR).applyQuaternion(_q.copy(camera.quaternion).invert());
  _v2.copy(VM_KEY).multiplyScalar(0.7).addScaledVector(_v, 0.3).normalize();
  vmSun.position.copy(vmSun.target.position).addScaledVector(_v2, 1.5);
}
