// PVP:对其他玩家的射线检测。只在 net.pvp 为 true 时被调用(weapons/system.ts 接入处可见),
// 单机 / 合作联机时这个文件的函数不会被执行到。
import { V3, clamp, type Vec3 } from '../core/util';
import { remotes, type RemoteActor } from '../heroes/control/remote';
import { targetable } from './actors';
import { HEROES } from '../heroes/defs';
import { net } from '../net/state';
import { pvpTeamOf } from '../net/proto';

const _ab = new V3(), _r = new V3(), _p = new V3(), _cr = new V3(), _A = new V3(), _B = new V3();
/**
 * 射线 [0,maxT](起点 o,单位方向 d)与胶囊中轴线段 A→B 的最近距离。
 * 标准的两线段最近点算法(Ericson《Real-Time Collision Detection》ClosestPtSegmentSegment),
 * 这里把"线段1"换成了射线——它的方向向量 d 本身就是单位长度,所以它的参数可以直接当成"沿射线走的距离"
 * 使用,因此要把这个参数的裁剪范围从算法原本的 [0,1] 换成 [0,maxT];胶囊轴这一侧(线段2)的参数仍然是
 * 标准的 [0,1]。两段的裁剪范围不一样是这里和教科书写法唯一的差别,公式本身一个符号都不能错。
 * 返回命中点在射线上的参数 t(也就是沿射线的实际距离)、两点间的距离,以及命中点在 A→B 上的比例 s
 * (s 接近 1 代表打在角色头部附近)。
 */
function raySegDist(o: Vec3, d: Vec3, maxT: number, A: Vec3, B: Vec3) {
  _ab.subVectors(B, A);                        // d2(胶囊轴方向,非单位向量,长度就是胶囊轴长)
  const e = Math.max(1e-9, _ab.lengthSq());    // Dot(d2,d2)
  _r.subVectors(o, A);                         // r = p1 - p2 = o - A
  const f = _ab.dot(_r);                       // Dot(d2, r)
  const c = d.dot(_r);                         // Dot(d1, r);d1=d 是单位向量,Dot(d1,d1)=1
  const b = d.dot(_ab);                        // Dot(d1, d2)
  const denom = e - b * b;                     // a*e - b*b,a=1
  let t: number, s: number;
  t = denom > 1e-9 ? clamp((b * f - c * e) / denom, 0, maxT) : 0;
  s = (b * t + f) / e;
  if (s < 0) { s = 0; t = clamp(-c, 0, maxT); }          // a=1,所以 -c/a = -c
  else if (s > 1) { s = 1; t = clamp(b - c, 0, maxT); }  // (b*1-c)/a = b-c
  _p.copy(A).addScaledVector(_ab, s);          // 胶囊轴上的最近点
  _cr.copy(o).addScaledVector(d, t);           // 射线上的最近点
  return { dist: _cr.distanceTo(_p), t, s };
}

export interface PvpHit { slot: number; dist: number; head: boolean; actor: RemoteActor }
/**
 * 对所有其他玩家做射线检测,返回最近的一个命中(没有命中返回 null)。
 * remotes[] 本身就只装着"别的玩家"的代理对象(本机玩家是 player 单例,不在这个数组里),
 * 所以不需要专门排除自己。
 * 胶囊体要按对方英雄的 build.size 缩放(和 game/actors.ts 的 hitsCapsule 用同一个比例),否则铁砧/渡鸦
 * 这类比基准身形更高大的英雄,视觉上的上半身会探出固定高度的胶囊体,瞄着看到的身体打却判定不到。
 */
export function raycastPvpActors(o: Vec3, d: Vec3, maxT: number): PvpHit | null {
  let best: PvpHit | null = null;
  const myTeam = pvpTeamOf(net.mySlot);
  for (const a of remotes) {
    if (!targetable(a) || pvpTeamOf(a.slot) === myTeam) continue;   // 队友不算目标（服务器端也会按这个规则校验，这里只是不让准星白白晃过去）
    const k = HEROES[a.hero]?.build?.size ?? 1;
    _A.set(a.pos.x, a.pos.y + 0.35 * k, a.pos.z); _B.set(a.pos.x, a.pos.y + 1.55 * k, a.pos.z);
    const { dist, t, s } = raySegDist(o, d, maxT, _A, _B);
    if (dist <= a.r * k + 0.05 && (!best || t < best.dist)) best = { slot: a.slot, dist: t, head: s > 0.82, actor: a };
  }
  return best;
}
