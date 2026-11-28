// 战斗喊话：队友在关键时刻提示玩家怎么应对（同时也是教学）
import { IS_TOUCH } from '../core/env';
import { player, ult, hooks } from '../game/state';
import { enemies } from '../enemies/registry';
import { lockOnPlayer } from '../enemies/drone';
import { ultReadyFor } from '../heroes/abilities';
import { mates } from '../allies/mates';
import { canSee } from '../enemies/common';
import { V3 } from '../core/util';
import { campaign } from './state';
import { shout } from './dialogue';
import { net } from '../net/state';

type Who = '铁砧' | '渡鸦' | '光环' | '织机' | '火花';
const LINES: Record<string, { who: Who[]; text: string[]; cd: number }> = {
  droneLock:  { who: ['渡鸦', '铁砧'], text: ['无人机锁定你了，快找掩体！', '红色激光！躲到箱子后面！'], cd: 25 },
  shieldSeen: { who: ['铁砧', '渡鸦'], text: ['盾兵！正面打不动，绕到背后打核心！'], cd: 90 },
  lowHp:      { who: ['渡鸦', '铁砧'], text: ['火花，你撑不住了，先退到掩体后面！', '你在流血，先撤一下！'], cd: 30 },
  ultReady:   { who: ['铁砧', '渡鸦'], text: [IS_TOUCH ? '炮台充好能了，点「终极」叫它下来！' : '炮台充好能了，按 Q 叫它下来！'], cd: 60 },
  barrier:    { who: ['铁砧'], text: ['屏障展开！到我后面来！', '站我后面，打你的！'], cd: 20 },
  mark:       { who: ['渡鸦'], text: ['已标记目标，隔着墙也能看到。', '标记完成。'], cd: 35 },
  heal:       { who: ['渡鸦'], text: ['治疗信标放下了，站进绿圈。'], cd: 20 },
  anvilDown:  { who: ['渡鸦', '光环'], text: [IS_TOUCH ? '铁砧倒了！靠近点「互动」扶他起来！' : '铁砧倒了！靠近按住 E 扶他起来！'], cd: 8 },
  ravenDown:  { who: ['铁砧', '光环'], text: [IS_TOUCH ? '渡鸦倒地了！靠近点「互动」扶她一把！' : '渡鸦倒地了！按住 E 扶她一把！'], cd: 8 },
  sparkDown:  { who: ['铁砧', '渡鸦', '光环'], text: [IS_TOUCH ? '火花倒了！靠近点「互动」扶他起来！' : '火花倒了！靠近按住 E 扶他起来！'], cd: 8 },
  anvilUp:    { who: ['铁砧'], text: ['我还能打！', '这点伤不算什么。'], cd: 10 },
  ravenUp:    { who: ['渡鸦'], text: ['谢了。继续。'], cd: 10 },
  sparkUp:    { who: ['火花'], text: ['还没完呢。', '谢了，接着打。'], cd: 10 },
  playerDown: { who: ['渡鸦', '铁砧'], text: ['火花倒了！坚持住，我来了！'], cd: 5 },
  revived:    { who: ['渡鸦', '铁砧'], text: ['起来，战斗还没结束。', '没事吧？别再这么冲了。'], cd: 5 },
  rocketLock: { who: ['渡鸦', '铁砧'], text: ['火箭兵在瞄你！躲到掩体后面！', '红色瞄准线——火箭要来了，找掩体！'], cd: 22 },
  rocket:     { who: ['铁砧', '渡鸦'], text: ['火箭弹！开枪把它打下来！', '火箭来了——打爆它或者躲开！'], cd: 20 },
  rocketSeen: { who: ['渡鸦', '铁砧'], text: ['火箭兵！它背后的火箭架一打就炸。', '扛火箭筒的那个，绕后打它背包！'], cd: 90 },
  mortar:     { who: ['铁砧', '渡鸦'], text: ['炮击！离开红圈！', '迫击炮瞄准你了，快挪位置！'], cd: 18 },
  crawler:    { who: ['渡鸦', '铁砧'], text: ['爆破蛛冲过来了！趁远打掉它们！', '自爆机！别让它们贴脸！'], cd: 45 },
  medic:      { who: ['渡鸦', '铁砧'], text: ['有维修无人机在给它们回血，先打掉它！'], cd: 60 },
  phantom:    { who: ['铁砧', '渡鸦'], text: ['小心身后！', '刺客显形了，转身！'], cd: 12 },
  bossCharge: { who: ['渡鸦', '铁砧'], text: ['它要冲锋了，往侧面闪！'], cd: 14 },
  bossStomp:  { who: ['铁砧', '渡鸦'], text: ['要跺地了——跳起来！'], cd: 14 },
  bossStunned:{ who: ['渡鸦', '铁砧'], text: ['它撞墙了！绕到背后打散热口！'], cd: 10 },
  bossPhase2: { who: ['织机'], text: ['破冰者，解除安全限制。'], cd: 99 },
  bossDown:   { who: ['铁砧', '渡鸦'], text: ['大家伙倒了！'], cd: 99 },
  sovSweep:   { who: ['渡鸦', '铁砧'], text: ['扫射激光！看地上的红线——跳过去，或者躲到柱子后面！', '激光要扫过来了，跳！'], cd: 16 },
  sovShieldDown: { who: ['渡鸦', '光环'], text: ['护盾塌了！现在打核心！'], cd: 99 },
  sovPhase2:  { who: ['织机'], text: ['那么，换一种形态。'], cd: 99 },
  sovMissile: { who: ['铁砧', '渡鸦'], text: ['导弹齐射！打下来或者躲到柱子后面！', '一大串导弹——开火拦截！'], cd: 16 },
  sovKneel:   { who: ['渡鸦', '铁砧'], text: ['它跪下了！核心没有防护，全员集火！', '就是现在，打核心！'], cd: 6 },
  sovPhase3:  { who: ['光环'], text: ['平台外圈塌了！别靠近边缘！'], cd: 99 },
  sovPull:    { who: ['铁砧', '渡鸦'], text: ['引力脉冲！往中间跑！', '它在把我们往外拽——别被拉到边上！'], cd: 14 },
  sovBlast:   { who: ['铁砧', '渡鸦'], text: ['它要放全屏的那招！到我屏障后面来，或者躲柱子后面！', '充能了——找掩体！'], cd: 12 },
  sovUplink:  { who: ['光环', '渡鸦'], text: [IS_TOUCH ? '上行完成！强化轨道炮台就绪——点「终极」！' : '上行完成！强化轨道炮台就绪——按 Q！'], cd: 99 },
  sovDown:    { who: ['铁砧', '渡鸦'], text: ['核心碎了！它倒了！'], cd: 99 },
};
const last: Record<string, number> = {};
function present(who: Who) {
  if (who === '光环' || who === '织机' || who === '火花') return true;
  const id = who === '铁砧' ? 'anvil' : 'raven';
  return mates.some(m => m.active && !m.down && m.def.id === id);
}
/**
 * 和「本机玩家」有关的喊话（被锁定、残血、炮台充好了、看到盾兵…）：联网时每个客户端自己喊，服务器不喊（服务器上的本机玩家是房主）；
 * 其余的（Boss 招式、队友倒地、屏障展开…）由服务器喊，广播给所有人，客户端自己不喊（客户端也跑敌人 AI，会重复）
 */
const PERSONAL = new Set(['droneLock', 'rocketLock', 'lowHp', 'ultReady', 'shieldSeen', 'rocketSeen', 'crawler', 'playerDown', 'revived', 'mortar', 'rocket']);
export function callout(key: string) {
  if (!campaign.active) return;
  if (net.role === 'server' && PERSONAL.has(key)) return;
  if (net.role === 'client' && !PERSONAL.has(key)) return;
  const L = LINES[key]; if (!L) return;
  const now = performance.now() / 1000;
  if (now - (last[key] ?? -1e9) < L.cd) return;
  const who = L.who.find(present); if (!who) return;
  if (shout({ who, text: L.text[Math.floor(Math.random() * L.text.length)] })) last[key] = now;
}
export function resetCallouts() { for (const k in last) delete last[k]; }

// ---------- 由状态触发的喊话（每 0.3 秒检查一次）----------
let t = 0, ultWas = false;
const lockInfo = { active: false, from: new V3(), k: 0, kind: '' as string | undefined };
const _eye = new V3(), _p = new V3();
export function updateCallouts(dt: number) {
  t -= dt; if (t > 0) return; t = 0.3;
  if (lockOnPlayer(lockInfo, enemies).active && lockInfo.k > 0.25) callout(lockInfo.kind === 'rocket' ? 'rocketLock' : 'droneLock');
  if (!player.downed && player.hp > 0 && player.hp < player.maxHp * 0.3) callout('lowHp');
  const ready = player.hero === 'spark' && ult.charge >= ult.cost && ultReadyFor();   // 台词说的是轨道炮台：只对火花喊
  if (ready && !ultWas) callout('ultReady'); ultWas = ready;
  _eye.set(player.pos.x, player.pos.y + player.eye, player.pos.z);
  for (const e of enemies) if (e.alive && e.type.id === 'shield' && e.pos.distanceTo(player.pos) < 30 && canSee(_eye, e.aimPoint(_p))) { callout('shieldSeen'); break; }
  for (const e of enemies) if (e.alive && e.type.id === 'rocket' && e.pos.distanceTo(player.pos) < 36 && canSee(_eye, e.aimPoint(_p))) { callout('rocketSeen'); break; }
  for (const e of enemies) if (e.alive && e.type.id === 'crawler' && e.pos.distanceTo(player.pos) < 22) { callout('crawler'); break; }
}
hooks.callout = callout;
