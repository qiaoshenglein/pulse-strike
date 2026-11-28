// 敌人注册表：当前地图与敌人列表（单独成模块，避免类型文件与管理器互相引用）
import type { MapDef } from '../world/mapdef';
import type { Enemy } from './enemy';
import { net, netHooks } from '../net/state';
export const mapRef: { map: MapDef | null } = { map: null };
export const enemies: Enemy[] = [];
/** 由 manager 注入的出生函数（Boss 呼叫增援时使用，避免循环引用） */
export const spawnRef: { fn: ((id: any, at: any) => Enemy) | null } = { fn: null };
/** 由 manager 注入的伤害函数（爆破蛛的连锁爆炸用） */
export const mgrRef = {
  radial: null as ((p: any, r: number, dmg: number, src: any) => void) | null,
  damage: null as ((e: Enemy, dmg: number, crit: boolean, p: any, dir: any, src: any) => boolean) | null,
};

/** 联网（M5b）：敌人编号（服务器每次生成 +1，客户端用它对上服务器的敌人） */
export const enemyIds = { next: 1 };
/** 联网客户端：每个敌人 AI 更新前后调用（更新前把位置设成服务器快照的插值；更新后再拉回来，只保留动画） */
export const enemyNet = {
  pre: null as ((e: Enemy) => void) | null,
  post: null as ((e: Enemy) => void) | null,
};

/** 刚被击毁的敌人的联网编号（服务器在击杀回调里读，发击杀事件用） */
export const killInfo = { nid: 0 };
/**
 * Boss 触发的地图事件（平台坍塌、复原、Boss 倒下）：联网服务器上触发时转发给客户端；
 * 客户端自己的 Boss AI 只出画面，不触发（否则会和服务器转发来的重复）
 */
export function bossMapEvent(name: string) {
  if (net.role === 'client') return;
  mapRef.map?.event?.(name); netHooks.mapEvent?.(name);
}
