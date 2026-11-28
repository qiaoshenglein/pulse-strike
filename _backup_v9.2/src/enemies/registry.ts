// 敌人注册表：当前地图与敌人列表（单独成模块，避免类型文件与管理器互相引用）
import type { MapDef } from '../world/mapdef';
import type { Enemy } from './enemy';
export const mapRef: { map: MapDef | null } = { map: null };
export const enemies: Enemy[] = [];
/** 由 manager 注入的出生函数（Boss 呼叫增援时使用，避免循环引用） */
export const spawnRef: { fn: ((id: any, at: any) => Enemy) | null } = { fn: null };
/** 由 manager 注入的伤害函数（爆破蛛的连锁爆炸用） */
export const mgrRef = {
  radial: null as ((p: any, r: number, dmg: number, src: any) => void) | null,
  damage: null as ((e: Enemy, dmg: number, crit: boolean, p: any, dir: any, src: any) => boolean) | null,
};
