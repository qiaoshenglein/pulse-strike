// 地图定义接口：每张地图实现同一接口即可接入（选图菜单、出怪、导航、氛围都从这里读取）
import type { Vec3 } from '../core/util';
import type { Atmosphere } from '../core/render';

export type EnemyId = 'guard' | 'shield' | 'drone' | 'icebreaker' | 'mortar' | 'crawler' | 'medic' | 'phantom' | 'rocket';
export interface Wave { roster: EnemyId[]; maxActive: number }
export interface MapDef {
  id: string; name: string;
  playerStart: Vec3; playerYaw: number;
  bounds: { x: number; z: number; cx?: number; cz?: number };   // 可活动范围：x ∈ [cx - x, cx + x]，z ∈ [cz - z, cz + z]（cx、cz 默认 0；狭长或偏心的地图用它让导航栅格只覆盖实际区域）
  airAlt: [number, number];              // 无人机飞行高度范围
  groundSpawns: Vec3[]; airSpawns: Vec3[]; waypoints: Vec3[];
  spawnDist: [number, number];           // 出生点与玩家的距离范围（大地图避免刷在脸上，也避免刷得太远）
  hunt: boolean;                         // 大地图：敌人巡逻点偏向玩家附近，主动搜寻
  pickups: number[][];
  waves: Wave[]; breakTime: number;      // 波次与波间休息
  atmosphere: Atmosphere;
  menuCam: { center: Vec3; radius: number; height: number };
  animate(dt: number, now: number): void;
  /** 新开一局时调用（玩家已回到出生点）：分区流式地图在这里同步换回出生区 */
  reset?(): void;
}
export interface MapInfo { id: string; name: string; desc: string; size: string; time: string; build(): MapDef }
