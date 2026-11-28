// 地图定义接口：每张地图实现同一接口即可接入（选图菜单、出怪、导航、氛围都从这里读取）
import type { Vec3 } from '../core/util';
import type { Atmosphere } from '../core/render';

export type EnemyId = 'guard' | 'shield' | 'drone' | 'icebreaker' | 'mortar' | 'crawler' | 'medic' | 'phantom' | 'rocket' | 'sovereign' | 'pylon' | 'brute' | 'swarm' | 'sentry';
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
  /** 每帧最先调用（在电梯、玩家、敌人移动之前）：分区流式地图在这里换区，玩家被传送进未加载的分区时不会先被挡块推出去 */
  preUpdate?(dt: number): void;
  /** 同步加载 (x, z) 所在的分区（战役读档时，在摆放玩家与队友之前调用） */
  ensureLoaded?(x: number, z: number): void;
  /** 战役事件（例如 'campaign:start'、'open:AB'）：地图自己决定怎么响应，不认识的事件忽略 */
  event?(name: string): void;
  /** Boss 场地信息（第 5 章零点平台）：平台半径、坍塌后的半径、上行信标、护盾发生塔与掩体柱的位置 */
  arena?: { r: number; rIn: number; collapsed: boolean; beacon: Vec3; pylons: Vec3[]; covers: Vec3[] };
}
export interface MapInfo { id: string; name: string; desc: string; size: string; time: string; build(): MapDef }
