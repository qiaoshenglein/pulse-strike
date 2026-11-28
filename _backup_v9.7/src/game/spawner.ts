// 出怪：按波次推进。每波按编队顺序出场，同时在场不超过 maxActive；清空一波后休息 breakTime 秒进入下一波
// 大地图：出生点选在离玩家 spawnDist 范围内、且尽量不在玩家视线里的位置
import { V3, rand, type Vec3 } from '../core/util';
import { player, game, hooks } from './state';
import type { MapDef, EnemyId } from '../world/mapdef';
import { spawnEnemy, aliveCount, warmPool, enemies } from '../enemies/manager';
import { burst } from '../fx/effects';
import { canSee } from '../enemies/common';
import { mapRef } from '../enemies/registry';
import { regionOf } from '../world/nav';
import { bodies, scaleCount, countScale } from './actors';

export const spawner = { wave: 0, queue: [] as EnemyId[], timer: 0, breakT: 0, waveTotal: 0, waveKills0: 0,
  // 战役模式：由任务脚本投放敌人（不走地图波次）
  campaign: false, max: 4, center: null as Vec3 | null, loop: [] as EnemyId[], loopWait: 6 };

export function initSpawner(map: MapDef) {
  mapRef.map = map;
  const count: Partial<Record<EnemyId, number>> = {};
  for (const w of map.waves) {
    const c: Partial<Record<EnemyId, number>> = {};
    for (const id of w.roster) c[id] = (c[id] || 0) + 1;
    for (const id in c) count[id as EnemyId] = Math.max(count[id as EnemyId] || 0, Math.min(c[id as EnemyId]!, w.maxActive));
  }
  warmPool(count);
}
const _eye = new V3(), _p = new V3();
export function pickSpawn(id: EnemyId) {
  const map = mapRef.map!;
  const list = id === 'drone' ? map.airSpawns : map.groundSpawns;
  const [d0, d1] = map.spawnDist;
  // 多人：距离按离出生点最近的那个真人算（所有真人都要在 d0 以外）
  const b = bodies(), hs: { pos: Vec3 }[] = b.length ? b : [player];
  const dist = (s: Vec3) => { let d = 1e9; for (const h of hs) d = Math.min(d, Math.hypot(s.x - h.pos.x, s.z - h.pos.z)); return d; };
  let cand = list.filter(s => { const d = dist(s); return d >= d0 && d <= d1; });
  // 战役：围绕任务点投放（离任务点 8~36m、离玩家至少 14m）
  const c = spawner.center;
  if (c) { const near = list.filter(s => { const dc = Math.hypot(s.x - c.x, s.z - c.z); return dc >= 8 && dc <= 36 && dist(s) >= 14; }); if (near.length) cand = near; }
  // 地面单位：只用和玩家连通的出生点（关着的闸门、被封住的分区后面刷出来的敌人走不过来）
  if (id !== 'drone' && id !== 'medic' && cand.length) {
    const regs = new Set(hs.map(h => regionOf(h.pos.x, h.pos.z)));
    const ok = cand.filter(s => regs.has(regionOf(s.x, s.z))); if (ok.length) cand = ok;
  }
  if (map.hunt && cand.length) {   // 尽量刷在所有真人都看不见的地方
    const hidden = cand.filter(s => hs.every(h => !canSee(_eye.set(h.pos.x, h.pos.y + 1.62, h.pos.z), _p.set(s.x, s.y + 1.2, s.z))));
    if (hidden.length) cand = hidden;
  }
  if (!cand.length) cand = list.filter(s => dist(s) >= d0 * 0.7);
  if (!cand.length) cand = list;
  return cand[Math.floor(rand() * cand.length)];
}
function startWave(i: number) {
  const map = mapRef.map!, w = map.waves[i];
  spawner.wave = i; spawner.queue = scaleCount([...w.roster]); spawner.waveTotal = spawner.queue.length; spawner.waveKills0 = game.kills;
  spawner.timer = 0.8;
  // 开波先上 2~3 个
  const first = Math.min(i === 0 ? 3 : 2, w.maxActive, spawner.queue.length);
  for (let k = 0; k < first; k++) { const id = spawner.queue.shift()!; spawnEnemy(id, pickSpawn(id)); }
  if (map.waves.length > 1) {
    const cnt: Record<string, number> = {}; for (const id of w.roster) cnt[id] = (cnt[id] || 0) + 1;
    const names: Record<string, string> = { guard: '守卫', shield: '盾兵', drone: '无人机', mortar: '迫击兵', crawler: '爆破蛛', medic: '维修机', phantom: '刺客', rocket: '火箭兵' };
    hooks.wave(`第 ${i + 1} 波`, Object.entries(cnt).map(([k, v]) => `${names[k]} ×${v}`).join(' · '));
  }
}
export function resetSpawner() {
  const map = mapRef.map!;
  if (spawner.campaign) { spawner.queue = []; spawner.loop = []; spawner.center = null; game.total = 0; spawner.breakT = 0; return; }
  game.total = map.waves.reduce((s, w) => s + scaleCount(w.roster).length, 0);   // 多人：每波数量 ×(1 + 0.35×(人数−1))
  spawner.breakT = 0;
  // 开局：出生点按离玩家远近排序，第一波的前几个从远处出
  startWave(0);
}
/** 防卡死：大地图上 35 秒没有交战的敌人（可能卡在角落）挪到玩家附近的出生点 */
let relocateT = 0;
function relocateIdle() {
  relocateT -= 1; if (relocateT > 0) return; relocateT = 60;
  const now = performance.now();
  for (const e of enemies) {
    if (!e.alive || e.type.boss || now - (e.ai.lastSeen || now) < 35000) continue;
    const p = pickSpawn(e.type.id);
    burst(e.pos.clone().setY(e.pos.y + 1), 16, [4, 1.4, 0.6], 3, 0.25, 0.5);
    e.pos.copy(p); e.vel.set(0, 0, 0); e.spawnT = 0.6; e.ai.lastSeen = now;
    if (e.ai.path) e.ai.path = [];
  }
}
/** 战役：投放一组敌人；loop=true 时打完一轮自动补充（守点用），直到 stopSpawns() */
export function campaignSpawn(roster: EnemyId[], max: number, center: Vec3 | null, loop = false, firstNow = 0) {
  spawner.queue.push(...roster); spawner.max = Math.round(max * countScale());   // 多人：同时在场的上限也按人数放大 spawner.center = center ? center.clone() : null; spawner.loop = loop ? [...roster] : [];
  spawner.timer = 0.6;
  for (let k = 0; k < firstNow && spawner.queue.length; k++) { const id = spawner.queue.shift()!; spawnEnemy(id, pickSpawn(id)); }
}
export function stopSpawns() { spawner.queue = []; spawner.loop = []; }
export const spawnPending = () => spawner.queue.length > 0;
export function updateSpawner(dt: number) {
  const map = mapRef.map!;
  if (map.hunt || spawner.campaign) relocateIdle();
  if (spawner.campaign) {
    if (!spawner.queue.length && spawner.loop.length) {
      // 守点循环：上一轮基本清完（剩 ≤1）后，等 6 秒再补下一轮
      if (aliveCount() > 1) return;
      spawner.loopWait = (spawner.loopWait ?? 6) - dt; if (spawner.loopWait > 0) return;
      spawner.loopWait = 6; spawner.queue = [...spawner.loop];
    }
    if (!spawner.queue.length) return;
    if (aliveCount() >= spawner.max) { spawner.timer = Math.max(spawner.timer, 1.2); return; }
    spawner.timer -= dt;
    if (spawner.timer <= 0) { const id = spawner.queue.shift()!; spawnEnemy(id, pickSpawn(id)); spawner.timer = 1.4 + rand() * 0.8; }
    return;
  }
  if (spawner.breakT > 0) {
    const before = Math.ceil(spawner.breakT); spawner.breakT -= dt;
    if (Math.ceil(spawner.breakT) !== before && spawner.breakT > 0) hooks.wave(`下一波 ${Math.ceil(spawner.breakT)}`, '补充弹药 · 回复生命');
    if (spawner.breakT <= 0) startWave(spawner.wave + 1);
    return;
  }
  if (!spawner.queue.length) {
    if (aliveCount() === 0 && spawner.wave < map.waves.length - 1) { spawner.breakT = map.breakTime; hooks.waveCleared(spawner.wave + 1); }
    return;
  }
  const max = Math.round(map.waves[spawner.wave].maxActive * countScale());
  if (aliveCount() >= max) { spawner.timer = Math.max(spawner.timer, 1.4); return; }
  spawner.timer -= dt;
  if (spawner.timer <= 0) { const id = spawner.queue.shift()!; spawnEnemy(id, pickSpawn(id)); spawner.timer = 1.6 + rand() * 0.8; }
}
export const remaining = () => game.total - game.kills;
