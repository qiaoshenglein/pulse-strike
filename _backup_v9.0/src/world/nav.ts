// 导航：1m 栅格 + A* 寻路（地面敌人用）
// - 栅格按碰撞体"光栅化"生成（比逐格遍历碰撞体快得多，大地图 2.5 万格也只要几毫秒）
// - A* 用二叉堆 + 复用缓冲区；找不到路时走到离目标最近的可达格
// - 路径做拉直（视线可达就跳过中间点），敌人走得更自然
import { V3, clamp, type Vec3 } from '../core/util';
import { colliders } from './level';
import { STEP } from './physics';

const INFLATE = 0.55;   // 障碍外扩（> 敌人半径 0.45）
export const NAV = { sx: 48, sz: 48, ox: 24, oz: 24, grid: new Uint8Array(48 * 48) };
let G = new Float32Array(0), came = new Int32Array(0), seen = new Uint32Array(0), closed = new Uint32Array(0), sid = 0;

/** 根据当前碰撞体生成导航栅格（地图建好后调用）；范围为 [cx - bx, cx + bx] × [cz - bz, cz + bz] */
export function buildNav(bx: number, bz: number, cz = 0, cx = 0) {
  NAV.ox = Math.ceil(bx) - Math.round(cx); NAV.oz = Math.ceil(bz) - Math.round(cz); NAV.sx = Math.ceil(bx) * 2; NAV.sz = Math.ceil(bz) * 2;
  const n = NAV.sx * NAV.sz;
  if (NAV.grid.length === n && G.length === n) NAV.grid.fill(0);   // 同尺寸重建（流式加载每次换区都会重建）：复用缓冲区
  else { NAV.grid = new Uint8Array(n); G = new Float32Array(n); came = new Int32Array(n); seen = new Uint32Array(n); closed = new Uint32Array(n); sid = 0; }
  for (const c of colliders) {
    if (c.dyn || c.max.y <= STEP || c.min.y >= 2.0) continue;   // 移动平台不写进静态栅格   // 可跨上的矮台阶、头顶的平台不挡路
    // 格子中心 x = gx - ox + 0.5，需满足 c.min.x - R < x < c.max.x + R
    const gx0 = Math.max(0, Math.floor(c.min.x - INFLATE + NAV.ox - 0.5) + 1), gx1 = Math.min(NAV.sx - 1, Math.ceil(c.max.x + INFLATE + NAV.ox - 0.5) - 1);
    const gz0 = Math.max(0, Math.floor(c.min.z - INFLATE + NAV.oz - 0.5) + 1), gz1 = Math.min(NAV.sz - 1, Math.ceil(c.max.z + INFLATE + NAV.oz - 0.5) - 1);
    for (let gz = gz0; gz <= gz1; gz++) for (let gx = gx0; gx <= gx1; gx++) NAV.grid[gz * NAV.sx + gx] = 1;
  }
  regDirty = true;
  // 地图边缘一圈不可走
  for (let gx = 0; gx < NAV.sx; gx++) { NAV.grid[gx] = 1; NAV.grid[(NAV.sz - 1) * NAV.sx + gx] = 1; }
  for (let gz = 0; gz < NAV.sz; gz++) { NAV.grid[gz * NAV.sx] = 1; NAV.grid[gz * NAV.sx + NAV.sx - 1] = 1; }
}
// ---- 连通区域：每次重建栅格后按需标记一次（4 邻接），用来判断两点之间是否走得通 ----
let regDirty = true, reg = new Int32Array(0), regQ = new Int32Array(0);
function labelRegions() {
  const n = NAV.sx * NAV.sz; if (reg.length !== n) { reg = new Int32Array(n); regQ = new Int32Array(n); }
  reg.fill(-1); let id = 0;
  for (let s = 0; s < n; s++) {
    if (NAV.grid[s] || reg[s] >= 0) continue;
    let h = 0, t = 0; regQ[t++] = s; reg[s] = id;
    while (h < t) {
      const i = regQ[h++], gx = i % NAV.sx, gz = (i / NAV.sx) | 0;
      if (gx > 0 && !NAV.grid[i - 1] && reg[i - 1] < 0) { reg[i - 1] = id; regQ[t++] = i - 1; }
      if (gx < NAV.sx - 1 && !NAV.grid[i + 1] && reg[i + 1] < 0) { reg[i + 1] = id; regQ[t++] = i + 1; }
      if (gz > 0 && !NAV.grid[i - NAV.sx] && reg[i - NAV.sx] < 0) { reg[i - NAV.sx] = id; regQ[t++] = i - NAV.sx; }
      if (gz < NAV.sz - 1 && !NAV.grid[i + NAV.sx] && reg[i + NAV.sx] < 0) { reg[i + NAV.sx] = id; regQ[t++] = i + NAV.sx; }
    }
    id++;
  }
  regDirty = false;
}
/** (x, z) 所在的连通区域编号（站在障碍里时取最近的可走格）；两点编号相同就说明地面单位走得过去 */
export function regionOf(x: number, z: number) {
  if (regDirty) labelRegions();
  const c = cellOf(x, z), f = nearestFree(c[0], c[1]);
  return reg[f[1] * NAV.sx + f[0]];
}
export const cellOf = (x: number, z: number) => [clamp(Math.floor(x + NAV.ox), 0, NAV.sx - 1), clamp(Math.floor(z + NAV.oz), 0, NAV.sz - 1)];
export const free = (gx: number, gz: number) => gx >= 0 && gz >= 0 && gx < NAV.sx && gz < NAV.sz && !NAV.grid[gz * NAV.sx + gx];
export function nearestFree(gx: number, gz: number) {
  if (free(gx, gz)) return [gx, gz];
  for (let r = 1; r < 10; r++) for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) if ((Math.abs(dx) === r || Math.abs(dz) === r) && free(gx + dx, gz + dz)) return [gx + dx, gz + dz];
  return [gx, gz];
}
const cellPos = (i: number) => new V3((i % NAV.sx) - NAV.ox + 0.5, 0, Math.floor(i / NAV.sx) - NAV.oz + 0.5);
/** 两点之间是否全程可走（每 0.4m 采样一次） */
export function lineFree(ax: number, az: number, bx: number, bz: number) {
  const L = Math.hypot(bx - ax, bz - az), n = Math.ceil(L / 0.4);
  for (let i = 1; i < n; i++) { const t = i / n, c = cellOf(ax + (bx - ax) * t, az + (bz - az) * t); if (!free(c[0], c[1])) return false; }
  return true;
}

// ---- 二叉堆（存格子索引，按 f 值排序；允许重复入堆，弹出时跳过已关闭的） ----
let heap: number[] = [], heapF: number[] = [];
function hpush(i: number, f: number) {
  heap.push(i); heapF.push(f); let k = heap.length - 1;
  while (k > 0) { const p = (k - 1) >> 1; if (heapF[p] <= heapF[k]) break; [heap[p], heap[k]] = [heap[k], heap[p]]; [heapF[p], heapF[k]] = [heapF[k], heapF[p]]; k = p; }
}
function hpop() {
  const top = heap[0], li = heap.pop()!, lf = heapF.pop()!;
  if (heap.length) {
    heap[0] = li; heapF[0] = lf; let k = 0;
    for (;;) {
      const l = k * 2 + 1, r = l + 1; let m = k;
      if (l < heap.length && heapF[l] < heapF[m]) m = l;
      if (r < heap.length && heapF[r] < heapF[m]) m = r;
      if (m === k) break;
      [heap[m], heap[k]] = [heap[k], heap[m]]; [heapF[m], heapF[k]] = [heapF[k], heapF[m]]; k = m;
    }
  }
  return top;
}

/** A* 寻路，返回拉直后的路径点（不含起点）；目标不可达时走到离目标最近的可达点 */
export function findPath(from: Vec3, to: Vec3, maxIter = 20000): Vec3[] {
  const S = NAV.sx, c0 = cellOf(from.x, from.z), c1 = cellOf(to.x, to.z);
  const [sx, sz] = nearestFree(c0[0], c0[1]), [tx, tz] = nearestFree(c1[0], c1[1]);
  const start = sz * S + sx, goal = tz * S + tx;
  if (start === goal) return [to.clone()];
  sid++; heap = []; heapF = [];
  const h = (i: number) => { const dx = Math.abs((i % S) - tx), dz = Math.abs(Math.floor(i / S) - tz); return Math.max(dx, dz) + 0.414 * Math.min(dx, dz); };
  seen[start] = sid; G[start] = 0; came[start] = -1; hpush(start, h(start));
  let best = start, bestH = h(start), iter = 0, found = false;
  while (heap.length && iter++ < maxIter) {
    const cur = hpop();
    if (closed[cur] === sid) continue;
    closed[cur] = sid;
    if (cur === goal) { found = true; break; }
    const hc = h(cur); if (hc < bestH) { bestH = hc; best = cur; }
    const cx = cur % S, cz = Math.floor(cur / S);
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dz) continue; const nx = cx + dx, nz = cz + dz;
      if (!free(nx, nz) || (dx && dz && (!free(cx + dx, cz) || !free(cx, cz + dz)))) continue;   // 不切角
      const ni = nz * S + nx; if (closed[ni] === sid) continue;
      const ng = G[cur] + (dx && dz ? 1.4142 : 1);
      if (seen[ni] !== sid || ng < G[ni]) { seen[ni] = sid; G[ni] = ng; came[ni] = cur; hpush(ni, ng + h(ni)); }
    }
  }
  const end = found ? goal : best;
  const cells: number[] = []; for (let c = end; c !== -1 && c !== start; c = came[c]) cells.push(c);
  cells.reverse();
  if (!cells.length) return [];
  // 拉直：从当前点出发，向前最多看 24 个点，跳到最远的视线可达点
  const pts = cells.map(cellPos);
  if (found) pts[pts.length - 1] = new V3(to.x, 0, to.z);
  const out: Vec3[] = []; let ax = from.x, az = from.z, i = -1;
  while (i < pts.length - 1) {
    let j = Math.min(pts.length - 1, i + 24);
    while (j > i + 1 && !lineFree(ax, az, pts[j].x, pts[j].z)) j--;
    out.push(pts[j]); ax = pts[j].x; az = pts[j].z; i = j;
  }
  return out;
}

/** 在栅格上按间距采样空旷点（四周 clearance 格内全部可走），用于自动生成巡逻点和出生点 */
export function autoPoints(spacing: number, clearance: number, margin = 3) {
  const out: Vec3[] = [];
  for (let gz = margin; gz < NAV.sz - margin; gz += spacing) for (let gx = margin; gx < NAV.sx - margin; gx += spacing) {
    let ok = true;
    for (let dz = -clearance; dz <= clearance && ok; dz++) for (let dx = -clearance; dx <= clearance; dx++) if (!free(gx + dx, gz + dz)) { ok = false; break; }
    if (ok) out.push(cellPos(gz * NAV.sx + gx));
  }
  return out;
}
