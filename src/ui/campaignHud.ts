// 战役 HUD：目标面板、目标方位标记、互动提示、小队面板、队友头顶名牌、渡鸦的透视标记、Boss 血条、倒地提示
import { $, V3, clamp, type Vec3 } from '../core/util';
import { IS_TOUCH } from '../core/env';
import { camera } from '../core/render';
import { player, hooks } from '../game/state';
import { enemies } from '../enemies/registry';
import { mates, reviveInfo, rescue } from '../allies/mates';
import { actors, isHuman, type Actor } from '../game/actors';
import { spect } from '../game/camera';
import { objInfo } from '../campaign/runner';
import { campaign } from '../campaign/state';

const _p = new V3(), _c = new V3();
/** 世界坐标 → 屏幕百分比；在屏幕外时贴边并返回朝向角 */
function project(w: Vec3, margin = 0.9) {
  _c.copy(w).applyMatrix4(camera.matrixWorldInverse);
  _p.copy(w).project(camera);
  const on = _c.z < 0 && Math.abs(_p.x) < margin && Math.abs(_p.y) < margin;
  if (on) return { on, x: (_p.x * 0.5 + 0.5) * 100, y: (0.5 - _p.y * 0.5) * 100, ang: 0 };
  const ux = _c.x, uy = _c.z < 0 ? _c.y : -Math.abs(_c.z) - Math.abs(_c.y);
  const ang = Math.atan2(ux, uy), sx = Math.sin(ang), sy = Math.cos(ang);
  const k = Math.min(0.45 / Math.max(Math.abs(sx), 1e-3), 0.42 / Math.max(Math.abs(sy), 1e-3));
  return { on, x: 50 + sx * k * 100, y: 50 - sy * k * 100, ang };
}
// ---------- 敌人情报：每种敌人第一次出现时，右上角显示 6 秒应对提示（战役与遭遇战都有） ----------
const INTEL: Record<string, [string, string]> = {
  shield: ['重甲盾兵', '正面护盾很厚，绕到背后打发光核心（×2.5）；护盾被打碎后 5 秒内无法再生'],
  drone: ['侦察无人机', '红色激光锁定 1.1 秒后开火——躲到掩体后面就能取消锁定'],
  mortar: ['迫击机兵', '炮弹会落在地面红圈里，掩体挡不住头顶的炮弹：看到红圈就离开。背部弹药架是弱点（×2）'],
  crawler: ['爆破蛛', '成群冲锋并自爆。趁远处击毁；被打爆时会炸伤周围的敌人，但离你太近时也会伤到你'],
  medic: ['维修无人机', '躲在同伴身后用黄绿色光束回血、给护盾充能。看到光束就先把它打下来'],
  phantom: ['相位刺客', '隐身绕到你身后再显形斩击。留意空气中的粉色闪光和脚步声；击中它会迫使它显形'],
  rocket: ['火箭机兵', '红色瞄准线锁定 1.2 秒后发射火箭：躲到掩体后可取消锁定。飞行中的火箭弹可以击落，空中引爆还会炸伤附近敌人。背部火箭架是弱点（×2）'],
  sovereign: ['织机·主宰', '三个阶段：先拆四座护盾发生塔 → 打碎三个发光关节让它跪地、趁机集火核心 → 外圈坍塌后守住上行信标 30 秒，再用强化轨道炮台打穿核心'],
  pylon: ['护盾发生塔', '给织机·主宰的护盾供能。塔还在，本体就打不动——先把四座都拆掉（顶部的晶体 ×1.5）'],
  icebreaker: ['破冰者', '红色预警：圆圈要跳、长条要侧闪。撞墙后会眩晕，绕到背后打散热口（×3）'],
  brute: ['重装猎兵', '守卫机兵的强化型号，装甲更厚、行动更慢，但一拳打出的火力比普通守卫猛得多——拉开距离消耗，别和它正面对枪'],
  swarm: ['蜂群尖兵', '爆破蜂的缩小量产版，单体更脆但跑得更快、经常成群出现。优先用范围武器扫，别挨个点杀，免得被围住'],
  sentry: ['哨戒塔', '固定岗位的静止炮塔，不会追你，但转向锁定后火力持续且精准。找掩体绕到侧后方，别在它的开阔射界里站桩'],
};
const seenIntel = new Set<string>();
let intelT = 0, intelQ: string[] = [];
hooks.intel = (id: string) => { if (!INTEL[id] || seenIntel.has(id)) return; seenIntel.add(id); intelQ.push(id); };
function updateIntel(dt: number) {
  const el = document.getElementById('intel'); if (!el) return;
  if (intelT > 0) { intelT -= dt; if (intelT <= 0) el.classList.remove('on'); return; }
  const id = intelQ.shift(); if (!id) return;
  const [name, tip] = INTEL[id];
  el.querySelector<HTMLElement>('b')!.textContent = name; el.querySelector<HTMLElement>('span')!.textContent = tip;
  el.classList.add('on'); intelT = 6.5;
}
/** 倒地信息：left = 剩余秒数（AI：自行起身；真人：进入观战），p = 被扶起的进度 0~1 */
function downInfo(a: Actor) { return isHuman(a) ? { left: 30 - a.downT, p: Math.max(a.reviveP, a.rescueP) } : { left: a.downT, p: ((a as any).revive ?? 0) / 1.5 }; }
let markEls: HTMLElement[] = [], tagEls: HTMLElement[] = [];
export function initCampaignHud() {
  $('marks').innerHTML = '<i></i>'.repeat(12); markEls = [...$('marks').querySelectorAll<HTMLElement>('i')];
  $('mtags').innerHTML = '<div><b><i></i><span></span></b><u><s></s></u><em></em><q></q><a></a></div>'.repeat(6); tagEls = [...$('mtags').querySelectorAll<HTMLElement>('div')];
  $('useKey').textContent = IS_TOUCH ? '按住「互动」' : '按住 E';
}
let lastText = '', lastTeam = '', lastWarn = '', lastBoss: unknown = null;
let lastHudT = 0;
export function updateCampaignHud() {
  const now = performance.now();
  const dt = Math.min(0.1, (now - (lastHudT || now)) / 1000); lastHudT = now;
  updateIntel(dt);
  if (!campaign.active) return;
  // ---- 目标面板 ----
  const t = objInfo.title + '|' + objInfo.text;
  if (t !== lastText) { lastText = t; $('objTitle').textContent = objInfo.title; $('objText').textContent = objInfo.text; $('objPanel').classList.remove('flash'); void $('objPanel').offsetWidth; $('objPanel').classList.add('flash'); }
  $('objProg').style.display = objInfo.progText ? '' : 'none';
  if (objInfo.progText) { $('objProgT').textContent = objInfo.progText; ($('objProgB').firstElementChild as HTMLElement).style.width = (clamp(objInfo.prog, 0, 1) * 100) + '%'; }
  $('objPanel').classList.toggle('warn', objInfo.outside);
  // ---- 目标方位标记 ----
  const om = $('objMark');
  if (objInfo.pos) {
    _p.set(objInfo.pos.x, objInfo.pos.y + 1.6, objInfo.pos.z);
    const pr = project(_p);
    om.style.display = 'block'; om.style.left = pr.x + '%'; om.style.top = pr.y + '%';
    om.classList.toggle('edge', !pr.on); om.style.setProperty('--r', pr.ang + 'rad');
    $('objMarkD').textContent = Math.round(Math.hypot(player.pos.x - objInfo.pos.x, player.pos.z - objInfo.pos.z)) + 'm';
    $('objMarkL').textContent = pr.on ? objInfo.label : '';
  } else om.style.display = 'none';
  const team = actors.filter(a => a !== (player as unknown as Actor) && a.active);   // 队友（AI）+ 其他真人
  // ---- 互动提示（目标互动 / 扶起队友）----
  let use: { verb: string; p: number } | null = objInfo.use;
  if (reviveInfo.target) use = { verb: `扶起${reviveInfo.target.name}`, p: reviveInfo.p };
  else for (const a of team) if (a.downed && Math.hypot(player.pos.x - a.pos.x, player.pos.z - a.pos.z) < 2.4) { use = { verb: `扶起${a.name}`, p: downInfo(a).p }; break; }
  const up = $('usePrompt'); up.style.display = use && !player.downed ? 'flex' : 'none';
  document.body.classList.toggle('canuse', !!use && !player.downed);
  if (use) { $('useVerb').textContent = use.verb; $('useRing').style.setProperty('--p', String(Math.round(clamp(use.p, 0, 1) * 100))); }
  // ---- 小队面板：AI 队友 + 其他真人 ----
  const sig = team.map(a => `${a.id}:${a.spectating ? 's' : a.downed ? 'd' : Math.ceil(a.hp / a.maxHp * 20)}`).join(',');
  if (sig !== lastTeam) {
    lastTeam = sig;
    $('team').innerHTML = team.map(a => `<div class="tm${a.downed || a.spectating ? ' down' : ''}" style="--c:${a.color || '#4ee6c8'}"><b>${a.name}</b><u><s style="width:${a.downed || a.spectating ? 0 : Math.round(a.hp / a.maxHp * 100)}%"></s></u>${a.spectating ? '<em>阵亡</em>' : a.downed ? '<em>倒地</em>' : ''}</div>`).join('');
  }
  // ---- 队友头顶名牌：名字 + 英雄图标 + 血条；倒地时显示扶起进度环；在屏幕外时贴边显示方向 ----
  let ti = 0;
  for (const a of team) {
    const el = tagEls[ti]; if (!el) break;
    if (a.spectating) continue;
    ti++;
    (a.head ? a.head(_p) : _p.set(a.pos.x, a.pos.y + 2.05, a.pos.z)); _p.y += 0.35;
    const pr = project(_p, 0.96), d = a.pos.distanceTo(player.pos);
    if (pr.on && d > 45 && !a.downed) { el.style.display = 'none'; continue; }
    el.style.display = 'block'; el.style.left = pr.x + '%'; el.style.top = pr.y + '%'; el.style.setProperty('--c', a.color || '#4ee6c8');
    el.classList.toggle('edge', !pr.on); el.style.setProperty('--r', pr.ang + 'rad');
    el.querySelector<HTMLElement>('span')!.textContent = pr.on ? a.name : a.name + ' ' + Math.round(d) + 'm';
    el.querySelector<HTMLElement>('s')!.style.width = (a.downed ? 0 : a.hp / a.maxHp * 100) + '%';
    const di = downInfo(a);
    el.querySelector<HTMLElement>('em')!.textContent = a.downed ? (isHuman(a) ? `倒地 ${Math.ceil(di.left)}s · 扶我` : `倒地 ${Math.ceil(di.left)}s`) : (a.tempArmor ?? 0) > 0 ? `+${Math.ceil(a.tempArmor!)} 护甲` : '';
    el.classList.toggle('armor', !a.downed && (a.tempArmor ?? 0) > 0);
    // 进度环：有人在扶时显示扶起进度，否则显示剩余时间（AI：自行起身；真人：进入观战）
    el.querySelector<HTMLElement>('q')!.style.setProperty('--p', String(Math.round(a.downed ? (di.p > 0 ? di.p : 1 - di.left / 30) * 100 : 0)));
    el.classList.toggle('down', a.downed);
  }
  for (let i = ti; i < tagEls.length; i++) tagEls[i].style.display = 'none';
  // ---- 透视标记（渡鸦）----
  let n = 0;
  for (const e of enemies) {
    if (!e.alive || e.markedUntil < now || n >= markEls.length) continue;
    e.aimPoint(_p); _p.y += e.type.flying ? 0.55 : (e.type.aimY ?? 1.25) * 0.75;
    const pr = project(_p, 0.97); if (!pr.on) continue;
    const el = markEls[n++]; el.style.display = 'block'; el.style.left = pr.x + '%'; el.style.top = pr.y + '%';
    el.style.opacity = String(Math.min(1, (e.markedUntil - now) / 800));
  }
  for (let i = n; i < markEls.length; i++) markEls[i].style.display = 'none';
  // ---- Boss 血条 ----
  const boss = enemies.find(e => e.alive && e.type.boss);
  const bb = $('bossBar'); bb.style.display = boss ? 'block' : 'none';
  if (boss) {
    // 换了一个 Boss：按它的阶段画血条分隔线（默认 50%）
    if (boss !== lastBoss) { lastBoss = boss; $('bossHp').innerHTML = '<u></u>' + (boss.type.phases || [0.5]).map(f => `<i style="left:${f * 100}%"></i>`).join(''); }
    $('bossName').textContent = boss.type.title ? boss.type.title(boss) : boss.type.name; ($('bossHp').firstElementChild as HTMLElement).style.width = (boss.hp / boss.maxHp * 100) + '%';
    bb.classList.toggle('p2', boss.type.phases ? boss.hp < boss.maxHp * boss.type.phases[boss.type.phases.length - 1] : boss.hp < boss.maxHp * 0.5);
    // 招式预警：与地面红圈/红条同时出现（字符串都是常量，不产生每帧分配）
    const bs = boss.ai.state, w = boss.type.warn ? boss.type.warn(boss) : bs === 'chargeWind' ? '⚠ 冲锋 · 向侧面闪避' : bs === 'stompWind' ? '⚠ 跺地 · 跳起躲避' : bs === 'cannonWind' ? '⚠ 炮击 · 找掩体' : '';
    if (w !== lastWarn) { lastWarn = w; $('bossWarn').textContent = w; $('bossWarn').classList.toggle('on', !!w); }
  }
  // ---- 倒地 ----
  const multi = actors.some(a => a !== (player as unknown as Actor) && isHuman(a) && a.active);
  if (player.downed) {
    const left = (multi ? 30 : 20) - player.downT, p = Math.max(rescue.p, player.reviveP);
    $('downT').textContent = rescue.by ? `${rescue.by.def.name}正在救你……` : player.reviveP > 0 ? '队友正在扶你……' : `等待队友救援 · ${Math.max(0, Math.ceil(left))}s${multi ? '（超时进入观战）' : ''}`;
    ($('downB').firstElementChild as HTMLElement).style.width = (p * 100) + '%';
  } else if (player.spectating) {
    $('downT').textContent = `观战中${spect.target ? ' · ' + spect.target.name : ''} · 到下一个存档点复活 · ${IS_TOUCH ? '点「跳跃」' : '点击 / 空格'}切换视角`;
    ($('downB').firstElementChild as HTMLElement).style.width = '0%';
  }
}
