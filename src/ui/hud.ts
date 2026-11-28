// HUD：血量 / 弹药 / 武器栏 / 终极技能充能环 / 炮台状态 / 准星与命中标记 / 狙击镜 / 击杀信息
import { $, clamp, DEG } from '../core/util';
import { camera } from '../core/render';
import { player, game, ult, hooks } from '../game/state';
import { RT, W, ws, loadout, curSlot } from '../weapons/system';
import { vm } from '../weapons/vmstate';
import { turret } from '../ultimate/turret';
import { abil, abilityHud, ultReadyFor } from '../heroes/abilities';
import { rayWorld } from '../world/physics';
import { spawner } from '../game/spawner';
import { lockOnPlayer } from '../enemies/drone';
import { enemies } from '../enemies/registry';
import { V3, wrapAngle } from '../core/util';
import { mapRef } from '../enemies/registry';
import { IS_TOUCH } from '../core/env';
import { beamInfo } from '../weapons/beam';

const SEGS = 8;   // 血条固定 8 格：每格 = 最大生命 / 8（铁砧 40、火花 25、渡鸦 21）
let segs: HTMLElement[] = [];
const xh = () => $('xh');
// ---------- 指南针 + 残敌方位提示（大地图用）----------
const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
let compassEls: HTMLElement[] = [], pingEls: HTMLElement[] = [];
const _pp = new V3(), _pc = new V3();
function updateCompass() {
  const big = !!mapRef.map?.hunt; $('compass').style.display = big ? 'block' : 'none'; if (!big) return;
  const heading = -player.yaw;   // 0 = 朝北（-Z），顺时针为正
  compassEls.forEach((el, k) => {
    const rel = wrapAngle(k * Math.PI / 4 - heading);
    if (Math.abs(rel) > 1.25) { el.style.opacity = '0'; return; }
    el.style.opacity = String(1 - Math.abs(rel) / 1.25 * 0.6); el.style.left = (50 + rel / 1.25 * 50) + '%';
  });
}
function updatePings() {
  const map = mapRef.map; let n = 0;
  const alive = enemies.filter(e => e.alive);
  const show = !!map?.hunt && spawner.queue.length === 0 && spawner.breakT <= 0 && alive.length > 0 && alive.length <= 3;
  if (show) for (const e of alive) {
    if (n >= pingEls.length) break;
    const el = pingEls[n++]; e.aimPoint(_pp); _pp.y += e.type.flying ? 0.6 : 1.0;
    _pc.copy(_pp).applyMatrix4(camera.matrixWorldInverse);
    _pp.project(camera);
    const onScreen = _pc.z < 0 && Math.abs(_pp.x) < 0.92 && Math.abs(_pp.y) < 0.88;
    let x: number, y: number, rot = 0;
    if (onScreen) { x = (_pp.x * 0.5 + 0.5) * 100; y = (0.5 - _pp.y * 0.5) * 100; }
    else {
      // 屏幕外：按相机空间方向贴到屏幕边缘，箭头指向敌人
      const ux = _pc.x, uy = _pc.z < 0 ? _pc.y : -Math.abs(_pc.z) - Math.abs(_pc.y);   // 在身后：箭头贴到屏幕下沿
      const ang = Math.atan2(ux, uy);
      const sx = Math.sin(ang), sy = Math.cos(ang), k = Math.min(0.44 / Math.max(Math.abs(sx), 1e-3), 0.4 / Math.max(Math.abs(sy), 1e-3));
      x = 50 + sx * k * 100; y = 50 - sy * k * 100; rot = ang;
    }
    el.style.display = 'block'; el.style.left = x + '%'; el.style.top = y + '%';
    el.classList.toggle('edge', !onScreen); el.style.setProperty('--r', rot + 'rad');
    el.dataset.d = Math.round(e.pos.distanceTo(player.pos)) + 'm';
  }
  for (let i = n; i < pingEls.length; i++) pingEls[i].style.display = 'none';
}
export function initHud() {
  $('compass').innerHTML = COMPASS.map(c => `<b class="${c.length === 1 ? 'm' : ''}">${c}</b>`).join('') + '<i></i>';
  compassEls = [...$('compass').querySelectorAll<HTMLElement>('b')];
  $('pings').innerHTML = '<i></i>'.repeat(6); pingEls = [...$('pings').querySelectorAll<HTMLElement>('i')];
  const hpBar = $('hpBar'); hpBar.innerHTML = '<b><u></u></b>'.repeat(SEGS);
  segs = [...hpBar.querySelectorAll<HTMLElement>('u')];
  rebuildHud();
  hooks.refreshHud = refreshHud; hooks.hitMarker = hitMarker; hooks.feed = feed; hooks.wave = banner;
  hooks.waveCleared = (n) => { banner(`第 ${n} 波 已清除`, '准备迎接下一波'); feed(`<em style="color:#9dff6a">✔ 第 ${n} 波清除</em>`); };
}
/** 换英雄后重建武器栏、技能图标与终极技能名 */
export function rebuildHud() {
  $('wslots').innerHTML = loadout.slots.map((ri, i) => `<div class="ws" data-i="${i}"><b>${i + 1}</b>${RT[ri].def.short}</div>`).join('');
  const h = abil.hero, kM = IS_TOUCH ? '' : 'Shift', kT = IS_TOUCH ? '' : 'F';
  $('abMob').innerHTML = `<b>${kM}</b><i></i><span>${h.mobility.name}</span><em></em>`;
  $('abTac').innerHTML = `<b>${kT}</b><i></i><span>${h.tactical.name}</span><em></em><u></u>`;
  $('ultName').textContent = h.ult.name; $('heroTag').textContent = `${h.name} · ${h.role}`; $('heroTag').style.color = h.color;
  $('bMob').textContent = h.mobility.name; $('bTac').textContent = h.tactical.name;
  lastUlt = -1; wasReady = false; lastAb = '';
  refreshHud();
}
export function refreshHud() {
  $('hpNum').innerHTML = `${Math.ceil(player.hp)}<small>/ ${player.maxHp}</small>`;
  const seg = player.maxHp / SEGS;
  segs.forEach((u, i) => u.style.transform = `scaleX(${clamp((player.hp - i * seg) / seg, 0, 1)})`);
  $('hp').classList.toggle('low', player.hp <= player.maxHp * 0.3);
  $('wName').textContent = W().def.name;
  $('objN').textContent = String(game.total - game.kills);
  const waves = mapRef.map ? mapRef.map.waves.length : 1;
  $('objW').textContent = waves > 1 ? `第 ${spawner.wave + 1}/${waves} 波 · ` : '';
  document.querySelectorAll<HTMLElement>('#wslots .ws').forEach(el => el.classList.toggle('on', Number(el.dataset.i) === curSlot()));
}
export function hitMarker(crit: boolean, kill: boolean) {
  const h = $('hm'); h.classList.toggle('head', crit); h.classList.remove('show'); void h.offsetWidth; h.classList.add('show');
  if (kill) { const k = $('killx'); k.classList.remove('show'); void k.offsetWidth; k.classList.add('show'); }
}
export function feed(html: string) {
  const f = document.createElement('div'); f.innerHTML = html; $('feed').prepend(f); setTimeout(() => f.remove(), 3300);
}
export function clearFeed() { $('feed').innerHTML = ''; $('banner').classList.remove('show'); }
/** 屏幕上方的大字横幅（波次开始、波次清除、倒计时） */
let bannerT: any = 0;
export function banner(title: string, sub: string) {
  const b = $('banner'); $('bannerT').textContent = title; $('bannerS').textContent = sub;
  b.classList.remove('show'); void b.offsetWidth; b.classList.add('show');
  clearTimeout(bannerT); bannerT = setTimeout(() => b.classList.remove('show'), 2400);
  refreshHud();
}

let lastAmmo = -1, lastW = -1, lastUlt = -1, wasReady = false, lastScope = false, lockShown = false, lastAb = '';
const lockInfo = { active: false, from: camera.position.clone(), k: 0, kind: '' as string | undefined };
let lockKind = '';
const _d = camera.position.clone();
export function updateHud(dt: number) {
  const w = W(), def = w.def;
  if (w.ammo !== lastAmmo || ws.cur !== lastW) {
    lastAmmo = w.ammo; lastW = ws.cur;
    $('ammoNum').innerHTML = `<span>${w.ammo}</span><small>/ ${def.mag}</small>`;
    $('ammo').classList.toggle('low', w.ammo <= def.mag * 0.25);
    $('hint').style.opacity = w.ammo <= def.mag * 0.25 && ws.reloadT < 0 ? '1' : '0';
  }
  const rb = $('reloadBar'); rb.style.opacity = ws.reloadT >= 0 ? '1' : '0';
  if (ws.reloadT >= 0) { (rb.firstElementChild as HTMLElement).style.width = (ws.reloadT / def.reload * 100) + '%'; $('hint').style.opacity = '0'; }
  // 动态准星：间距随扩散变化；霰弹显示固定圆环
  const moving = Math.hypot(player.vel.x, player.vel.z) > 1;
  let gap: number;
  if (def.kind === 'pellets') gap = def.pelletSpread! * (1 - vm.ads * (1 - def.adsSpreadMul)) / Math.tan(camera.fov * DEG / 2) * innerHeight * 0.5;
  else gap = 6 + (def.spread + ws.spread) * (moving ? 1.5 : 1) * (player.onGround ? 1 : 2.2) * (1 - vm.ads * (1 - def.adsSpreadMul)) * 900;
  const x = xh(); x.classList.toggle('ring', def.kind === 'pellets');
  x.style.setProperty('--gap', gap.toFixed(1) + 'px');
  x.style.opacity = (def.model === 'rifle' && vm.ads > 0.6) || vm.scoped ? '0' : '1';
  // 狙击镜
  if (vm.scoped !== lastScope) { lastScope = vm.scoped; $('scope').classList.toggle('on', vm.scoped); }
  if (vm.scoped) {
    $('scopeCharge').style.setProperty('--p', (ws.charge * 100).toFixed(0));
    $('scopeCharge').classList.toggle('full', ws.charge >= 1);
    camera.getWorldDirection(_d); const r = rayWorld(camera.position, _d, 200);
    $('scopeRange').textContent = r.t < 200 ? r.t.toFixed(1) + ' m' : '---';
    $('scopeDmg').textContent = String(Math.round(def.rail!.minDmg + (def.rail!.maxDmg - def.rail!.minDmg) * ws.charge));
  }
  // 终极技能充能（持续型终极：圈里显示剩余秒数）
  const ab = abilityHud();
  const pct = ab.ultT > 0 ? 1000 + Math.ceil(ab.ultT) : Math.floor(ult.charge / ult.cost * 100);
  if (pct !== lastUlt) {
    lastUlt = pct;
    if (ab.ultT > 0) { $('ultRing').style.setProperty('--p', String(Math.round(ab.ultT / Math.max(ab.ultMax, 0.01) * 100))); $('ultPct').textContent = Math.ceil(ab.ultT) + 's'; }
    else { $('ultRing').style.setProperty('--p', String(pct)); $('ultPct').textContent = pct >= 100 ? (IS_TOUCH ? '★' : 'Q') : pct + '%'; }
  }
  const ready = ultReadyFor();
  if (ready !== wasReady) { wasReady = ready; $('ult').classList.toggle('ready', ready); document.body.classList.toggle('ultready', ready); if (ready) hooks.feed(`<em style="color:#58f3ff">终极技能就绪</em>　${IS_TOUCH ? '点「终极」' : '按 Q'}：${ab.ultName}`); }
  // 两个技能图标：冷却秒数 / 就绪发光；铁砧的屏障显示能量条
  const sig = `${ab.mob.ready ? 1 : Math.ceil(ab.mob.cd)}|${ab.tac.ready ? 1 : Math.ceil(ab.tac.cd)}|${ab.tac.on ? 1 : 0}|${ab.tac.bar !== undefined ? Math.round(ab.tac.bar * 40) : -1}`;
  if (sig !== lastAb) {
    lastAb = sig;
    for (const [id, a, bid] of [['abMob', ab.mob, 'bMob'], ['abTac', ab.tac, 'bTac']] as const) {
      const el = $(id), cdTxt = a.ready ? '' : Math.ceil(a.cd) + '';
      el.classList.toggle('ready', a.ready); el.classList.toggle('on', !!(a as any).on);
      (el.querySelector('i') as HTMLElement).style.setProperty('--p', String(a.ready ? 100 : Math.round((1 - a.cd / Math.max(a.max, 0.01)) * 100)));
      (el.querySelector('em') as HTMLElement).textContent = cdTxt;
      const u = el.querySelector('u') as HTMLElement | null; if (u) { u.style.display = (a as any).bar !== undefined ? 'block' : 'none'; u.style.setProperty('--e', String(Math.round(((a as any).bar ?? 0) * 100))); }
      const b = $(bid); b.classList.toggle('cool', !a.ready); b.dataset.cd = cdTxt;
    }
  }
  // 炮台状态
  const ts = $('tstat'); const on = turret.state === 'active' || turret.state === 'drop';
  ts.classList.toggle('on', on);
  if (on) {
    (ts.querySelector('.tt') as HTMLElement).style.width = (turret.state === 'drop' ? 100 : Math.max(0, 1 - turret.t / turret.dur) * 100) + '%';
    (ts.querySelector('.th') as HTMLElement).style.width = (turret.hp / turret.maxHp * 100) + '%';
  }
  updateCompass(); updatePings();
  // 激光锁定警示：屏幕中央上方的红色提示 + 指向无人机的方向箭头
  lockOnPlayer(lockInfo, enemies);
  const lw = $('lockWarn');
  if (lockInfo.active !== lockShown) { lockShown = lockInfo.active; lw.classList.toggle('on', lockShown); }
  if (lockShown && lockInfo.kind !== lockKind) { lockKind = lockInfo.kind || ''; lw.querySelector('b')!.textContent = lockKind === 'rocket' ? '⚠ 火箭锁定 · 找掩体或准备击落' : '⚠ 激光锁定 · 找掩体'; }
  if (lockShown) {
    const dx = lockInfo.from.x - player.pos.x, dz = lockInfo.from.z - player.pos.z, ang = Math.atan2(-dx, -dz) - player.yaw;
    ($('lockArrow') as HTMLElement).style.transform = `rotate(${-ang}rad)`;
    lw.style.setProperty('--k', lockInfo.k.toFixed(2));
  }
  // 临时护甲（纳米无人机）：血条下面的青色条 + 剩余护甲 / 秒数
  const ar = player.tempArmor || 0, abar = $('armorBar');
  if ((ar > 0) !== abar.classList.contains('on')) abar.classList.toggle('on', ar > 0);
  if (ar > 0) { (abar.firstElementChild as HTMLElement).style.setProperty('--a', String(Math.min(100, ar / 150 * 100))); (abar.lastElementChild as HTMLElement).textContent = `+${Math.ceil(ar)} · ${Math.ceil(player.tempArmorT)}s`; }
  // 纽带光束：连着谁 / 在打敌人
  const bi = beamInfo(), bel = $('beamInfo'), bt = bi ? (bi.heal ? (bi.down ? `纽带 → 扶起 ${bi.name}` : `纽带 → 治疗 ${bi.name}`) : '纽带 · 伤害光束') : '';
  if (bel.textContent !== bt) { bel.textContent = bt; bel.classList.toggle('on', !!bi); bel.classList.toggle('dmg', !!bi && !bi.heal); bel.classList.toggle('down', !!bi && bi.down); }
  const hu = $('hurt'); const o = parseFloat(hu.style.opacity || '0'); if (o > 0) hu.style.opacity = String(Math.max(0, o - dt * 1.8));
}
