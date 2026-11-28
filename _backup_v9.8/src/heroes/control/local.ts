// 本机玩家的第三人称模型：自己的身体不渲染，只投影子（低头能看到自己的影子）；过场镜头里切成完整模型
// 同时把本机玩家的状态写成 PoseState —— 镜像分身（control/remote.ts）和以后的联网快照都从这里取
import { player, game } from '../../game/state';
import { W, ws } from '../../weapons/system';
import { vm } from '../../weapons/vmstate';
import { abil } from '../abilities';
import { reviveInfo } from '../../allies/mates';
import { HeroAvatar } from '../avatar';
import { makePose, type PoseState } from '../anim';
import { SLOT_COLORS, type HeroId } from '../defs';

/** 本机玩家当前的姿态（每帧更新） */
export const localPose: PoseState = makePose();
export function buildLocalPose(out: PoseState = localPose) {
  const def = W().def;
  out.pos.copy(player.pos); out.vel.copy(player.vel);
  out.yaw = player.yaw + Math.PI; out.pitch = player.pitch;   // 玩家视角朝 -Z，模型朝 +Z
  out.onGround = player.onGround; out.landV = player.landV;
  out.weapon = def.model; out.ads = vm.ads;
  out.reload = ws.reloadT >= 0 ? Math.min(1, ws.reloadT / def.reload) : -1;
  out.swap = ws.switchT >= 0 ? ws.switchT / 0.5 : -1;
  out.shot = ws.shotN;
  out.act = player.downed ? 'downed' : reviveInfo.target ? 'revive' : abil.act;
  out.actT = abil.act === 'throw' ? abil.actT / 0.55 : abil.actT;
  out.low = game.cine ? 0.8 : 0;
  return out;
}

const avatars = new Map<HeroId, HeroAvatar>();
let avatar: HeroAvatar | null = null;
/** 每帧调用：本机玩家的影子 / 过场里的完整模型 */
export function updateLocalAvatar(dt: number) {
  const show = (game.mode === 'play' || game.mode === 'pause') && !player.spectating;   // 观战：身体不在场
  if (!show) { avatar?.show(false); return; }
  if (!avatar || avatar.hero !== player.hero) {
    avatar?.show(false);
    avatar = avatars.get(player.hero) || new HeroAvatar(player.hero, SLOT_COLORS[0]); avatars.set(player.hero, avatar);
    buildLocalPose(avatar.pose); avatar.snap();
  }
  const a = avatar!;
  buildLocalPose(a.pose);
  a.setMode(game.cine ? 'full' : 'shadow');
  if (game.mode === 'play') a.update(dt);
}
export const localAvatar = () => avatar;
