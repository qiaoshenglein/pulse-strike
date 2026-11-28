// 医疗包：靠近即回复 75 点，12 秒后刷新
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { V3, rand } from '../core/util';
import { levelRoot } from '../world/level';
import { Sfx } from '../core/audio';
import { M } from '../world/materials';
import { emit } from '../fx/effects';
import { hooks } from './state';
import { bodies } from './actors';
import { panOf, volOf } from './player';

interface Pickup { g: THREE.Group; icon: THREE.Group; rim: THREE.Mesh; active: boolean; timer: number; pos: THREE.Vector3; hidden?: boolean }
const pickups: Pickup[] = [];
export function initPickups(list: number[][]) {
  pickups.length = 0;   // 旧网格随 levelRoot 一起被卸载
  for (const [x, z] of list) {
    const g = new THREE.Group(); g.position.set(x, 0, z);
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.7, 0.8, 0.12, 24), M.darkMetal); base.position.y = 0.06; base.receiveShadow = true; g.add(base);
    const rim = new THREE.Mesh(new THREE.TorusGeometry(0.62, 0.035, 6, 32), M.heal); rim.rotation.x = Math.PI / 2; rim.position.y = 0.13; g.add(rim);
    const icon = new THREE.Group(); icon.position.y = 0.9;
    icon.add(new THREE.Mesh(new RoundedBoxGeometry(0.5, 0.16, 0.16, 2, 0.04), M.heal), new THREE.Mesh(new RoundedBoxGeometry(0.16, 0.5, 0.16, 2, 0.04), M.heal));
    g.add(icon); levelRoot.add(g);
    pickups.push({ g, icon, rim, active: true, timer: 0, pos: new V3(x, 0, z) });
  }
}
/** 分区流式加载：只显示 / 只能拾取 test(x, z) 为真的医疗包（未加载分区里的隐藏） */
export function setPickupFilter(test: (x: number, z: number) => boolean) {
  for (const p of pickups) { p.hidden = !test(p.pos.x, p.pos.z); p.g.visible = !p.hidden; }
}
export function resetPickups() { for (const p of pickups) { p.active = true; p.icon.visible = true; p.rim.visible = true; } }
const _v = new V3(), _v2 = new V3();
export function updatePickups(dt: number) {
  for (const p of pickups) {
    if (p.hidden) continue;
    p.icon.rotation.y += dt * 1.6; p.icon.position.y = 0.9 + Math.sin(performance.now() * 0.003) * 0.08;
    if (!p.active) { p.timer -= dt; if (p.timer <= 0) { p.active = true; p.icon.visible = true; p.rim.visible = true; } continue; }
    // 谁碰到谁吃（本机玩家 / 远端角色，满血的不吃）
    const who = bodies().find(a => !a.downed && a.hp > 0 && a.hp < a.maxHp && p.pos.distanceTo(_v.set(a.pos.x, 0, a.pos.z)) < 1.2);
    if (who) {
      who.hp = Math.min(who.maxHp, who.hp + 75); p.active = false; p.timer = 12; p.icon.visible = false; p.rim.visible = false;
      for (let k = 0; k < 24; k++) emit(_v2.set(p.pos.x + (rand() - .5), 0.3 + rand() * 1.4, p.pos.z + (rand() - .5)), _v.set(0, 1.5 + rand() * 2, 0), 0.8, 0.12, 0, [2, 6, 1.2], 0, 1);
      Sfx.play('heal', panOf(p.pos), volOf(p.pos)); hooks.refreshHud();
    }
  }
}
