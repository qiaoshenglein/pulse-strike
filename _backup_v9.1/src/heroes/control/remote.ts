// 远端角色：收到的姿态快照放进缓冲区，按「现在 − 延迟」插值显示（联网时远端玩家就用它，M5 接网络）
// 镜像模式：__pulse.mirror() 生成一个延迟 150ms 复读你操作的第三人称分身 —— 等于一个本地模拟的远端玩家，不联网就能测动画和插值
//   快照按 20 次 / 秒取样（和计划的联网频率一样），所以看到的插值效果就是联网时的效果
import { V3, wrapAngle, lerp, type Vec3 } from '../../core/util';
import { player, game } from '../../game/state';
import { HeroAvatar } from '../avatar';
import { makePose, copyPose, type PoseState } from '../anim';
import { SLOT_COLORS, type HeroId } from '../defs';
import { buildLocalPose } from './local';

interface Snap { t: number; p: PoseState }
export class RemoteControl {
  avatar: HeroAvatar; buf: Snap[] = []; delay: number;
  constructor(hero: HeroId, slot = 1, delayMs = 100) { this.avatar = new HeroAvatar(hero, SLOT_COLORS[slot % SLOT_COLORS.length]); this.delay = delayMs; }
  /** 收到一个快照（t：发送方时间，毫秒） */
  push(t: number, p: PoseState) {
    const s = this.buf.length >= 40 ? this.buf.shift()! : { t: 0, p: makePose() };
    s.t = t; copyPose(s.p, p); this.buf.push(s);
  }
  /** 按 now − delay 插值：位置 / 速度 / 朝向 / 俯仰 / 开镜连续插值，其余状态取较早的那个快照 */
  update(now: number, dt: number) {
    const B = this.buf; if (!B.length) return;
    const tt = now - this.delay;
    while (B.length > 2 && B[1].t <= tt) B.shift();
    const a = B[0], b = B[1] || B[0], P = this.avatar.pose;
    const k = b.t > a.t ? Math.min(1, Math.max(0, (tt - a.t) / (b.t - a.t))) : 1;
    copyPose(P, a.p);
    P.pos.lerpVectors(a.p.pos, b.p.pos, k); P.vel.lerpVectors(a.p.vel, b.p.vel, k);
    P.yaw = a.p.yaw + wrapAngle(b.p.yaw - a.p.yaw) * k; P.pitch = lerp(a.p.pitch, b.p.pitch, k); P.ads = lerp(a.p.ads, b.p.ads, k);
    if (a.p.reload >= 0 && b.p.reload >= 0) P.reload = lerp(a.p.reload, b.p.reload, k);
    P.shot = b.p.shot; P.landV = k > 0.5 ? b.p.landV : a.p.landV;
    this.avatar.update(dt);
  }
  show(on: boolean) { this.avatar.show(on); if (!on) this.buf.length = 0; }
}

// ---------- 镜像模式 ----------
const mir = { on: false, rc: null as RemoteControl | null, off: new V3(), lastT: 0, rate: 50, tmp: makePose(), hero: '' as HeroId | '' };
/**
 * 打开 / 关闭镜像分身。参数：{ delay: 150（毫秒）, dx: 2.5, dz: 0（相对你开启时的朝向：右 / 前，米）, hero: 默认当前英雄 }
 * 例：__pulse.mirror() 开；再调一次关；__pulse.mirror({ dz: 4 }) 让分身站在你前方 4 米
 */
export function mirror(opts: { delay?: number; dx?: number; dz?: number; hero?: HeroId; off?: boolean } = {}) {
  if (mir.on && (opts.off || (opts.dx === undefined && opts.dz === undefined && !opts.hero && opts.delay === undefined))) { stopMirror(); return 'mirror off'; }
  const hero = opts.hero || player.hero;
  if (!mir.rc || mir.hero !== hero) { mir.rc?.show(false); mir.rc = new RemoteControl(hero, 1); mir.hero = hero; }
  mir.rc.delay = opts.delay ?? 150;
  const dx = opts.dx ?? 2.5, dz = opts.dz ?? 0;
  const fx = -Math.sin(player.yaw), fz = -Math.cos(player.yaw), rx = Math.cos(player.yaw), rz = -Math.sin(player.yaw);
  mir.off.set(rx * dx + fx * dz, 0, rz * dx + fz * dz);
  mir.on = true; mir.lastT = 0; mir.rc.buf.length = 0; mir.rc.show(true);
  return `mirror on：${hero}，延迟 ${mir.rc.delay}ms，偏移 (${dx}, ${dz})`;
}
export function stopMirror() { mir.on = false; mir.rc?.show(false); }
export function updateMirror(dt: number) {
  if (!mir.on || !mir.rc) return;
  if (game.mode !== 'play' && game.mode !== 'pause') { mir.rc.show(false); return; }
  mir.rc.show(true);
  const now = performance.now();
  if (now - mir.lastT >= mir.rate) {   // 20 次 / 秒取样
    mir.lastT = now;
    const p = buildLocalPose(mir.tmp); p.pos.add(mir.off);
    mir.rc.push(now, p);
  }
  if (game.mode === 'play') mir.rc.update(now, dt);
}
export const mirrorState = mir;
