// 地图加载：卸载旧地图 → 构建新地图 → 导航栅格 → 自动巡逻点/出生点 → 医疗包 → 出怪 → 氛围
import { V3 } from '../core/util';
import { applyAtmosphere } from '../core/render';
import { clearLevel, levelStats } from '../world/level';
import { buildNav, autoPoints } from '../world/nav';
import { MAPS } from '../world/maps';
import type { MapDef } from '../world/mapdef';
import { initPickups } from './pickups';
import { initSpawner } from './spawner';
import { resetEnemies } from '../enemies/manager';
import { resetOrbs } from '../enemies/common';
import { resetTurret } from '../ultimate/turret';
import { clearDecals } from '../fx/effects';
import { clearMovers } from '../world/movers';

export const currentMap = { id: '', def: null as MapDef | null, buildMs: 0 };
const STORE_KEY = 'pulse-strike-map';
export function savedMapId() { try { return localStorage.getItem(STORE_KEY) || 'plaza'; } catch { return 'plaza'; } }

export function loadMap(id: string): MapDef {
  if (currentMap.id === id && currentMap.def) return currentMap.def;
  const t0 = performance.now();
  resetEnemies(); resetTurret(); resetOrbs(); clearDecals();
  clearMovers(); clearLevel();
  const info = MAPS.find(m => m.id === id) || MAPS[0];
  const def = info.build();
  buildNav(def.bounds.x, def.bounds.z, def.bounds.cz ?? 0, def.bounds.cx ?? 0);
  // 没有手工摆放的点位时，从导航栅格自动生成
  if (!def.waypoints.length) def.waypoints = autoPoints(7, 1, 3);
  if (!def.groundSpawns.length) def.groundSpawns = autoPoints(9, 2, 4);
  if (!def.airSpawns.length) {
    const mid = (def.airAlt[0] + def.airAlt[1]) / 2;
    def.airSpawns = def.groundSpawns.filter((_, i) => i % 2 === 0).map(p => new V3(p.x, mid, p.z));
  }
  initPickups(def.pickups);
  initSpawner(def);
  applyAtmosphere(def.atmosphere);
  currentMap.id = info.id; currentMap.def = def; currentMap.buildMs = Math.round(performance.now() - t0);
  try { localStorage.setItem(STORE_KEY, info.id); } catch { /* 沙盒或隐私模式下不可用 */ }
  const st = levelStats();
  console.info(`[map] ${info.name}: ${currentMap.buildMs}ms, ${st.meshes} meshes, ${st.tris} tris, ${st.colliders} colliders, ${def.waypoints.length} waypoints, ${def.groundSpawns.length} spawns`);
  return def;
}
