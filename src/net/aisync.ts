// 敌人 AI 状态同步（M5b，设计稿 §3 方案 B）：客户端也跑同样的敌人 AI，但只用来出画面；
// 服务器把每个敌人 e.ai 里的状态（状态名、计时器、开关、目标、坐标）发过来，客户端覆盖自己的那份 —— 预警、蓄力、开火节奏、朝向都跟服务器一致
// 规则：
//   数字 / 布尔 / 字符串 / null 原样发（数字保留 2 位小数）；三维向量发 {$v:[x,y,z]}；目标（enemies/common.ts 的 Target）发 {$t:[角色键, 类型, 瞄准点, 地面点, 距离]}
//   普通对象（例如盾兵的 sh）往下展开一层；数组、three.js 对象、函数不发（寻路路径客户端自己算，反正位置以服务器为准）
//   lastSeen 是服务器时钟的时间戳，对客户端没有意义，不发
// 省流量：非数字字段变了就发；数字字段每 4 个快照（每秒 5 次）才检查一次，变化超过 0.05 才发
// 关键帧：每个敌人每 20 个快照（每秒 1 次，按编号错开）把所有字段完整发一遍 —— 客户端本地 AI 跑偏了（比如它自己判断看不见目标、换了状态，
//   而服务器那边一直没变所以不会再发）最多 1 秒就被拉回来
import * as THREE from 'three';
import { V3 } from '../core/util';
import { allies } from '../game/state';
import type { Actor } from '../game/actors';
import { rd } from './proto';

const SKIP = new Set(['lastSeen', 'path', 'hud']);
const isPlain = (v: object) => { const p = Object.getPrototypeOf(v); return p === Object.prototype || p === null; };
const isTarget = (v: any) => v && v.aim instanceof THREE.Vector3 && v.ground instanceof THREE.Vector3 && typeof v.kind === 'string';

function enc(v: unknown, actorKey: (a: Actor) => string, depth: number): unknown {
  if (v === null || v === undefined) return null;
  switch (typeof v) {
    case 'number': return Number.isFinite(v) ? rd(v) : (v > 0 ? 1e9 : -1e9);
    case 'boolean': case 'string': return v;
    case 'object': {
      if (v instanceof THREE.Vector3) return { $v: [rd(v.x), rd(v.y), rd(v.z)] };
      if (isTarget(v)) { const t = v as any; return { $t: [t.actor ? actorKey(t.actor) : '', t.kind, rd(t.aim.x), rd(t.aim.y), rd(t.aim.z), rd(t.ground.x), rd(t.ground.y), rd(t.ground.z), rd(t.dist)] }; }
      if (Array.isArray(v) || !isPlain(v as object) || depth >= 1) return undefined;
      const o: Record<string, unknown> = {};
      for (const k in v as Record<string, unknown>) { const x = enc((v as any)[k], actorKey, depth + 1); if (x !== undefined) o[k] = x; }
      return o;
    }
    default: return undefined;
  }
}

/** 服务器：每个客户端各记一份「上次发给他的值」，只发变化的部分 */
export class AiEncoder {
  private last = new Map<number, Record<string, unknown>>();
  /** 返回这个敌人这次要发的字段；没有变化返回 0 */
  diff(nid: number, ai: Record<string, unknown>, actorKey: (a: Actor) => string, numeric: boolean, full = false): Record<string, unknown> | 0 {
    let L = this.last.get(nid); if (!L) { L = {}; this.last.set(nid, L); full = true; }
    if (full) numeric = true;
    let out: Record<string, unknown> | null = null;
    for (const k in ai) {
      if (SKIP.has(k)) continue;
      const v = enc(ai[k], actorKey, 0); if (v === undefined) continue;
      const prev = L[k];
      if (typeof v === 'number') {
        if (!numeric) continue;
        if (!full && typeof prev === 'number' && Math.abs(prev - v) < 0.05) continue;
      } else {
        const s = JSON.stringify(v);
        if (!full && L['§' + k] === s) continue;
        L['§' + k] = s;
      }
      L[k] = v; (out ||= {})[k] = v;
    }
    return out || 0;
  }
  /** 敌人死了：忘掉它（编号不会再用） */
  forget(nid: number) { this.last.delete(nid); }
  /** 只保留还活着的敌人的记录 */
  retain(alive: Set<number>) { for (const k of this.last.keys()) if (!alive.has(k)) this.last.delete(k); }
  clear() { this.last.clear(); }
}

/** 客户端：把服务器发来的字段写进本地的 e.ai（向量就地复制，目标按角色键找到本地的角色） */
export function applyAi(ai: Record<string, any>, d: Record<string, unknown>, findActor: (key: string) => Actor | null) {
  for (const k in d) ai[k] = dec(ai[k], d[k], findActor);
}
function dec(cur: any, v: any, findActor: (key: string) => Actor | null): any {
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v.$v)) { const [x, y, z] = v.$v; if (cur instanceof THREE.Vector3) return cur.set(x, y, z); return new V3(x, y, z); }
  if (Array.isArray(v.$t)) {
    const [key, kind, ax, ay, az, gx, gy, gz, dist] = v.$t;
    const actor = key ? findActor(key) : null;
    if (kind !== 'turret' && !actor) return null;   // 目标角色在本地找不到（刚离开）：当作没有目标
    const t = cur && isTarget(cur) ? cur : { kind, aim: new V3(), ground: new V3(), dist: 0 };
    t.kind = kind; t.aim.set(ax, ay, az); t.ground.set(gx, gy, gz); t.dist = dist;
    t.actor = actor || undefined; t.ally = kind === 'turret' ? (allies.turret || undefined) : undefined;
    return t;
  }
  const o = cur && typeof cur === 'object' && isPlain(cur) ? cur : {};
  for (const k in v) o[k] = dec(o[k], v[k], findActor);
  return o;
}
