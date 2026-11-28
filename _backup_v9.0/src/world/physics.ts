// 碰撞与射线检测：轴对齐包围盒（AABB）世界 + 角色分轴碰撞（含自动上台阶）
import { V3 } from '../core/util';
import { colliders } from './level';

export function rayAABB(o, d, mn, mx, tmax) {   // 返回 {t, axis, sign} 或 null
  let t0 = 0, t1 = tmax, axis = -1, sgn = 0;
  for (let a = 0; a < 3; a++) {
    const oa = a === 0 ? o.x : a === 1 ? o.y : o.z, da = a === 0 ? d.x : a === 1 ? d.y : d.z;
    const lo = a === 0 ? mn.x : a === 1 ? mn.y : mn.z, hi = a === 0 ? mx.x : a === 1 ? mx.y : mx.z;
    if (Math.abs(da) < 1e-9) { if (oa < lo || oa > hi) return null; continue; }
    let ta = (lo - oa) / da, tb = (hi - oa) / da, s = -1;
    if (ta > tb) { const tmp = ta; ta = tb; tb = tmp; s = 1; }
    if (ta > t0) { t0 = ta; axis = a; sgn = s; }
    if (tb < t1) t1 = tb;
    if (t0 > t1) return null;
  }
  return axis < 0 ? null : { t: t0, axis, sgn };
}
export function rayWorld(o, d, maxT) {
  let best = maxT, n: number[] | null = null;
  for (const c of colliders) {
    const r = rayAABB(o, d, c.min, c.max, best);
    if (r && r.t < best) { best = r.t; n = [0, 0, 0]; n[r.axis] = r.sgn; }
  }
  if (d.y < -1e-6) { const t = -o.y / d.y; if (t > 0 && t < best) { best = t; n = [0, 1, 0]; } }
  return { t: best, n: n ? new V3(n[0], n[1], n[2]) : null };
}
export function raySphere(o, d, c, r) {
  const ox = o.x - c.x, oy = o.y - c.y, oz = o.z - c.z;
  const b = ox * d.x + oy * d.y + oz * d.z, cc = ox * ox + oy * oy + oz * oz - r * r, h = b * b - cc;
  if (h < 0) return -1; const t = -b - Math.sqrt(h); return t > 0 ? t : -1;
}
export const STEP = 0.55;
export function floorAt(x, z, r = 0) {   // 可站立的低矮表面高度
  let y = 0;
  for (const c of colliders) if (c.max.y <= STEP && x > c.min.x - r && x < c.max.x + r && z > c.min.z - r && z < c.max.z + r) y = Math.max(y, c.max.y);
  return y;
}
// 角色与 AABB 的分轴碰撞（含自动上台阶）
export function moveBody(pos, vel, dt, r, h, state) {
  const prevY = pos.y;
  for (const axis of ['x', 'z']) {
    pos[axis] += vel[axis] * dt;
    for (const c of colliders) {
      if (pos.y >= c.max.y - 0.001 || pos.y + h <= c.min.y) continue;
      if (pos.x + r <= c.min.x || pos.x - r >= c.max.x || pos.z + r <= c.min.z || pos.z - r >= c.max.z) continue;
      if (state.onGround && c.max.y - pos.y <= STEP && c.max.y - pos.y > 0) { pos.y = c.max.y; continue; }   // 上台阶
      if (axis === 'x') pos.x = vel.x > 0 ? c.min.x - r : vel.x < 0 ? c.max.x + r : (pos.x < (c.min.x + c.max.x) / 2 ? c.min.x - r : c.max.x + r);
      else pos.z = vel.z > 0 ? c.min.z - r : vel.z < 0 ? c.max.z + r : (pos.z < (c.min.z + c.max.z) / 2 ? c.min.z - r : c.max.z + r);
      vel[axis] = 0;
    }
  }
  const baseY = pos.y;   // 水平移动后的高度（上台阶后会高于 prevY）：落地吸附用它判断，否则低帧率下刚踩上台阶就会滑下去
  pos.y += vel.y * dt;
  state.onGround = false;
  if (pos.y <= 0) { pos.y = 0; if (vel.y < 0) { state.landV = vel.y; vel.y = 0; } state.onGround = true; }
  for (const c of colliders) {
    if (pos.x + r <= c.min.x || pos.x - r >= c.max.x || pos.z + r <= c.min.z || pos.z - r >= c.max.z) continue;
    if (vel.y <= 0 && Math.max(prevY, baseY) >= c.max.y - 0.06 && pos.y < c.max.y) { pos.y = c.max.y; state.landV = vel.y; vel.y = 0; state.onGround = true; }
    else if (vel.y > 0 && pos.y + h > c.min.y && prevY + h <= c.min.y + 0.01) { pos.y = c.min.y - h; vel.y = 0; }
  }
  // 站在边缘以外时检测脚下是否仍有支撑
  if (!state.onGround) {
    for (const c of colliders) if (Math.abs(pos.y - c.max.y) < 0.02 && pos.x + r > c.min.x && pos.x - r < c.max.x && pos.z + r > c.min.z && pos.z - r < c.max.z) state.onGround = true;
  }
}
