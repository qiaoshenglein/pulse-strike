// 移动平台 / 电梯：平台的 AABB 碰撞体每帧随平台移动，站在上面的玩家、敌人、队友会被带着走
// 模式：
//   call   电梯：玩家站上去 0.7 秒后出发；在别的站点旁边（同一高度）等 0.6 秒会把它叫过来；到站后要先走下去才能再次乘坐
//   loop   往返穿梭：每站停 wait 秒
//   script 由任务脚本控制（goTo）——第 4 章货运电梯用
// 碰撞：上升时从脚下兜住玩家（跳起时也不会穿过去）；下降压到玩家 / 横向撞到玩家时把玩家水平推出
// 限制：敌人与队友仍按「地面单位」移动，只会被平台带着走（跟着升降），不会和平台上的栏杆发生碰撞
import * as THREE from 'three';
import { V3, smooth, type Vec3 } from '../core/util';
import { colliders, levelRoot, boxGeo, type Collider } from './level';
import { M, std } from './materials';
import { STEP } from './physics';
import { Sfx } from '../core/audio';
import { game } from '../game/state';
import { bodies, type Body } from '../game/actors';
import { panOf, volOf } from '../game/player';

export type MoverMode = 'call' | 'loop' | 'script';
export interface Mover {
  name: string; mode: MoverMode;
  w: number; d: number; th: number;     // 平台尺寸：x 宽、z 深、厚度（碰撞体从顶面向下 th）
  stops: Vec3[];                         // 站点：平台顶面中心
  home: number;                          // 开局所在站
  pos: Vec3; delta: Vec3; vel: Vec3;     // 顶面中心、本帧位移、速度
  c: Collider; g: THREE.Group; lamp: THREE.MeshStandardMaterial;
  at: number; dir: number;               // 停靠站（移动中为 -1）、多站点往返方向
  from: number; to: number; t: number; T: number; p0: Vec3;   // 出发点（中途改道时从当前位置出发）
  speed: number; wait: number; waitT: number;
  boardT: number; callT: number; beepT: number; needLeave: boolean;
  riding: boolean;                       // 玩家本帧是否站在上面
}
export const movers: Mover[] = [];

export interface MoverOpts { name?: string; w: number; d: number; th?: number; stops: number[][]; mode?: MoverMode; speed?: number; wait?: number; home?: number; deck?: THREE.Material }
/** 创建移动平台（在地图 build() 里、finalizeLevel 之后调用：平台网格不参与静态合并） */
export function addMover(o: MoverOpts): Mover {
  const th = o.th ?? 0.35, stops = o.stops.map(s => new V3(s[0], s[1], s[2])), home = o.home ?? 0;
  const g = new THREE.Group();
  const lamp = std({ color: 0x0c2010, emissive: 0x5dff8a, emissiveIntensity: 2.6 });
  const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number, shadow = true) => {
    const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = shadow; m.receiveShadow = true; g.add(m); return m;
  };
  const { w, d } = o;
  add(boxGeo(w, 0.2, d, 1.4), o.deck || M.crate, 0, -0.1, 0);                          // 甲板
  add(new THREE.BoxGeometry(w - 0.3, th - 0.2, d - 0.3), M.darkMetal, 0, -0.2 - (th - 0.2) / 2, 0);   // 底部框架
  for (const sx of [-1, 1]) add(new THREE.BoxGeometry(0.14, 0.02, d - 0.12), M.orange, sx * (w / 2 - 0.1), 0.01, 0, false);   // 警示边
  for (const sz of [-1, 1]) add(new THREE.BoxGeometry(w + 0.04, 0.05, 0.04), lamp, 0, -0.1, sz * d / 2, false);   // 状态灯带
  for (const sx of [-1, 1]) add(new THREE.BoxGeometry(0.04, 0.05, d + 0.04), lamp, sx * w / 2, -0.1, 0, false);
  levelRoot.add(g);
  const c: Collider = { min: new V3(), max: new V3(), dyn: true }; colliders.push(c);
  const m: Mover = {
    name: o.name || 'lift', mode: o.mode || 'call', w, d, th, stops, home,
    pos: stops[home].clone(), delta: new V3(), vel: new V3(), c, g, lamp,
    at: home, dir: 1, from: home, to: home, t: 0, T: 1, p0: stops[home].clone(), speed: o.speed ?? 2.4, wait: o.wait ?? 2.5, waitT: o.wait ?? 2.5,
    boardT: 0, callT: 0, beepT: 0, needLeave: false, riding: false,
  };
  setCollider(m); g.position.copy(m.pos);
  movers.push(m);
  return m;
}
function setCollider(m: Mover) {
  m.c.min.set(m.pos.x - m.w / 2, m.pos.y - m.th, m.pos.z - m.d / 2);
  m.c.max.set(m.pos.x + m.w / 2, m.pos.y, m.pos.z + m.d / 2);
}
/** 地图卸载时调用（网格随 levelRoot 一起释放，碰撞体随 colliders 清空） */
export function clearMovers() { for (const m of movers) m.lamp.dispose(); movers.length = 0; }
/** 移除单个平台（分区卸载时用）：网格由调用方随所在分区一起释放 */
export function removeMover(m: Mover) {
  const i = movers.indexOf(m); if (i >= 0) movers.splice(i, 1);
  const j = colliders.indexOf(m.c); if (j >= 0) colliders.splice(j, 1);
  m.g.removeFromParent(); m.lamp.dispose();
}
/** 新开一局：所有平台回到起始站 */
export function resetMovers() {
  for (const m of movers) {
    m.pos.copy(m.stops[m.home]); m.at = m.home; m.dir = 1; m.delta.set(0, 0, 0); m.vel.set(0, 0, 0);
    m.waitT = m.wait; m.boardT = m.callT = 0; m.needLeave = false; m.riding = false;
    setCollider(m); m.g.position.copy(m.pos);
  }
}
/** 立刻把平台放到第 i 站（读档时用：不播放行驶过程） */
export function snapMover(m: Mover, i: number) {
  m.pos.copy(m.stops[i]); m.at = i; m.delta.set(0, 0, 0); m.vel.set(0, 0, 0); m.boardT = m.callT = 0; m.needLeave = false;
  setCollider(m); m.g.position.copy(m.pos);
}
/** 找名字对应的平台（分区重新加载后对象会换，所以每次都按名字找） */
export const moverByName = (name: string) => movers.find(m => m.name === name) || null;
/** 任务脚本：让平台开往第 i 站（script 模式用；其他模式也可以强制调用） */
export function goTo(m: Mover, i: number) { if (i !== m.at && i >= 0 && i < m.stops.length) depart(m, i); }

const inXZ = (m: Mover, p: Vec3, r: number) => p.x + r > m.c.min.x && p.x - r < m.c.max.x && p.z + r > m.c.min.z && p.z - r < m.c.max.z;
function nextStop(m: Mover) {
  if (m.at + m.dir < 0 || m.at + m.dir >= m.stops.length) m.dir = -m.dir;
  return m.at + m.dir;
}
function depart(m: Mover, to: number) {
  m.from = m.at < 0 ? m.to : m.at; m.to = to; m.at = -1; m.t = 0; m.p0.copy(m.pos);
  const dist = m.p0.distanceTo(m.stops[to]);
  if (dist < 1e-3) { m.at = to; return; }
  m.T = Math.max(1, dist / m.speed * 1.5);   // smoothstep 的峰值速度 = 1.5 × 平均速度 → 峰值约等于 speed
  m.boardT = m.callT = 0;
  Sfx.play('liftStart', panOf(m.pos), volOf(m.pos));
}
function arrive(m: Mover) {
  m.at = m.to; m.waitT = m.wait; m.boardT = m.callT = 0;
  m.needLeave = m.riding;   // 到站时玩家还站在上面：要先走下去，才会再次出发（避免站着不动又被拉回去）
  Sfx.play('liftStop', panOf(m.pos), volOf(m.pos));
}
/** 有没有真人在第 i 站旁边等电梯（同一高度、离站点 3m 以内、站在地上） */
function waitingAt(m: Mover, i: number) {
  const s = m.stops[i];
  for (const a of bodies()) if (a.onGround && Math.abs(a.pos.y - s.y) < 1.0 && Math.abs(a.pos.x - s.x) < m.w / 2 + 3 && Math.abs(a.pos.z - s.z) < m.d / 2 + 3) return true;
  return false;
}
/** 真人是否站在平台顶面上（prevTop：平台本帧移动前的顶面高度） */
const standsOn = (m: Mover, a: Body, prevTop: number) => a.onGround && Math.abs(a.pos.y - prevTop) < 0.08 && inXZ(m, a.pos, a.r);
const _riders: Body[] = [];

const _o = new V3();
const LAMP_IDLE = new THREE.Color(0x5dff8a), LAMP_BOARD = new THREE.Color(0xffa040), LAMP_MOVE = new THREE.Color(0x58f3ff);
/** 每帧最先调用（在玩家 / 敌人 / 队友移动之前） */
export function updateMovers(dt: number) {
  const now = performance.now() * 0.001;
  for (const m of movers) {
    const prevTop = m.c.max.y;
    // 站在上面的真人（本机 / 远端）；平台移动时每人各自被带走
    _riders.length = 0;
    if (game.mode === 'play') for (const a of bodies()) if (standsOn(m, a, prevTop)) _riders.push(a);
    const onIt = _riders.length > 0;
    m.riding = onIt;
    _o.copy(m.pos);
    // ---- 停靠：决定是否出发 ----
    if (m.at >= 0) {
      if (m.mode === 'call') {
        if (!onIt) m.needLeave = false;
        if (onIt && !m.needLeave) {
          m.boardT += dt; m.beepT -= dt;
          if (m.beepT <= 0) { m.beepT = 0.3; Sfx.play('liftBeep', panOf(m.pos), volOf(m.pos) * 0.8); }
          if (m.boardT > 0.7) depart(m, nextStop(m));
        } else { m.boardT = 0; m.beepT = 0; }
        if (!onIt && m.at >= 0) {
          let k = -1; for (let i = 0; i < m.stops.length; i++) if (i !== m.at && waitingAt(m, i)) { k = i; break; }
          if (k >= 0) { m.callT += dt; if (m.callT > 0.6) depart(m, k); } else m.callT = 0;
        }
      } else if (m.mode === 'loop') { m.waitT -= dt; if (m.waitT <= 0) depart(m, nextStop(m)); }
    }
    // ---- 行驶 ----
    if (m.at < 0) {
      m.t += dt; const k = smooth(m.t / m.T);
      m.pos.lerpVectors(m.p0, m.stops[m.to], k);
      if (m.t >= m.T) { m.pos.copy(m.stops[m.to]); arrive(m); }
    }
    m.delta.subVectors(m.pos, _o); m.vel.copy(m.delta).divideScalar(Math.max(dt, 1e-4));
    setCollider(m); m.g.position.copy(m.pos);
    if (m.delta.lengthSq() > 1e-10 && game.mode === 'play') for (const a of bodies()) carryBody(m, a, _riders.includes(a), prevTop);
    // ---- 状态灯：绿 = 待命，橙色闪烁 = 即将出发，青色呼吸 = 行驶中 ----
    if (m.at < 0) { m.lamp.emissive.copy(LAMP_MOVE); m.lamp.emissiveIntensity = 2.4 + Math.sin(now * 9) * 0.8; }
    else if (m.boardT > 0 || m.callT > 0) { m.lamp.emissive.copy(LAMP_BOARD); m.lamp.emissiveIntensity = Math.sin(now * 22) > 0 ? 4 : 0.6; }
    else { m.lamp.emissive.copy(LAMP_IDLE); m.lamp.emissiveIntensity = 2.6; }
  }
}

function carryBody(m: Mover, b: Body, wasOn: boolean, prevTop: number) {
  const p = b.pos, r = b.r, top = m.c.max.y, bot = m.c.min.y;
  if (wasOn) { p.add(m.delta); return; }   // 站在上面：跟着平台走（落地吸附在 moveBody 里完成）
  if (!inXZ(m, p, r)) return;
  // 上升的平台从脚下兜住人（包括刚好跳起来、脚在平台顶面附近的情况）
  if (m.delta.y > 0 && p.y >= prevTop - 0.12 && p.y < top) { p.y = top; if (b.vel.y < 0) b.vel.y = 0; b.onGround = true; return; }
  // 与平台体积重叠（被下降的平台压到 / 被横向移动的平台撞到）：高差很小就踩上去，否则水平推出
  if (p.y < top - 0.001 && p.y + b.h > bot) {
    if (top - p.y <= STEP * 0.6) { p.y = top; if (b.vel.y < 0) b.vel.y = 0; b.onGround = true; return; }
    const pxl = p.x + r - m.c.min.x, pxr = m.c.max.x - (p.x - r), pzl = p.z + r - m.c.min.z, pzr = m.c.max.z - (p.z - r);
    const mn = Math.min(pxl, pxr, pzl, pzr);
    if (mn === pxl) p.x -= pxl + 0.01; else if (mn === pxr) p.x += pxr + 0.01; else if (mn === pzl) p.z -= pzl + 0.01; else p.z += pzr + 0.01;
  }
}

/** 地面 AI（敌人、队友）每帧移动前调用：如果上一帧站在某个平台上，就跟着平台移动；返回平台顶面高度，没站在平台上返回 -1 */
export function rideMover(pos: Vec3, r = 0.3): number {
  for (const m of movers) {
    if (m.delta.lengthSq() < 1e-10) continue;
    const prevTop = m.c.max.y - m.delta.y;
    const px = pos.x - m.delta.x, pz = pos.z - m.delta.z;   // 换到平台移动前的坐标系里判断
    if (Math.abs(pos.y - prevTop) > 0.12) continue;
    if (px + r <= m.c.min.x || px - r >= m.c.max.x || pz + r <= m.c.min.z || pz - r >= m.c.max.z) continue;
    pos.add(m.delta); pos.y = m.c.max.y; return m.c.max.y;
  }
  return -1;
}
/** 地面 AI：(x, z) 处是否站在某个平台的顶面上（y 是移动前的高度）；返回顶面高度或 -1 */
export function moverFloor(x: number, z: number, r: number, y: number): number {
  for (const m of movers) {
    if (Math.abs(y - m.c.max.y) > 0.15) continue;
    if (x + r > m.c.min.x && x - r < m.c.max.x && z + r > m.c.min.z && z - r < m.c.max.z) return m.c.max.y;
  }
  return -1;
}

// ---------- 联网（M5b） ----------
/** 平台的联网键：名字 + 起始站坐标（分区地图会反复创建 / 移除平台，按数组下标对不上） */
export const moverKey = (m: Mover) => `${m.name}@${Math.round(m.stops[0].x * 10)},${Math.round(m.stops[0].z * 10)}`;
/** 联网客户端：平台不自己跑，直接放到服务器给的位置；站在上面的人照样被带着走 */
export function puppetMover(m: Mover, x: number, y: number, z: number, at: number, dt: number) {
  const prevTop = m.c.max.y;
  _riders.length = 0;
  if (game.mode === 'play') for (const a of bodies()) if (standsOn(m, a, prevTop)) _riders.push(a);
  m.riding = _riders.length > 0;
  _o.copy(m.pos); m.pos.set(x, y, z); m.at = at;
  m.delta.subVectors(m.pos, _o); m.vel.copy(m.delta).divideScalar(Math.max(dt, 1e-4));
  setCollider(m); m.g.position.copy(m.pos);
  if (m.delta.lengthSq() > 1e-10 && game.mode === 'play') for (const a of bodies()) carryBody(m, a, _riders.includes(a), prevTop);
  m.lamp.emissive.copy(at < 0 ? LAMP_MOVE : LAMP_IDLE); m.lamp.emissiveIntensity = at < 0 ? 2.4 + Math.sin(performance.now() * 0.009) * 0.8 : 2.6;
}
