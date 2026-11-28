// 终极 Boss：织机·主宰（第 5 章，零点平台）+ 护盾发生塔
// 阶段（血条上有 70% / 35% 两条分隔线；每个阶段开始都有存档点）
//   一 · 天穹壁垒（100–70%）：悬浮在平台中央，四座护盾发生塔给它供能（塔在，本体就打不动）
//        招式：扫射激光（地面红线预警 → 光束贴地扫过 120°：跳过去或躲到柱子后）、能量弹连射、召唤无人机
//   二 · 织网（70–35%）：落地变成三足形态。三个发光关节是弱点：打碎一个，Boss 跪地 5 秒，核心受到双倍伤害；平时核心只受 35%
//        招式：跺地冲击波（跳）、追踪导弹齐射（可以击落）、投放盾兵、扫射激光
//   三 · 零点（35–0%）：平台外圈坍塌，装甲环剥落，核心再次被过载护盾罩住
//        守住轨道上行信标 30 秒（离开信标时暂停）→ 护盾永久消失、终极技能充满并强化（伤害 ×2.5、持续 ×1.5）→ 打穿核心
//        招式：引力脉冲（把人往外圈拉，要往中间跑；被拉到边缘会持续掉血）、全屏充能（3 秒后爆发：躲到柱子或铁砧的屏障后面）
//        上行完成 75 秒后进入狂暴：出招间隔缩短
import * as THREE from 'three';
import { V3, clamp, damp, rand, wrapAngle, smooth, type Vec3 } from '../core/util';
import { scene } from '../core/render';
import { Sfx } from '../core/audio';
import { player, game, camFx, hooks, allyList, ult, ultBoost } from '../game/state';
import { panOf, volOf, pushBody } from '../game/player';
import { liveActors, nearestLive, bodies, chestOf, isHuman, humanWithin, countScale, type Actor } from '../game/actors';
import { rayWorld, moveBody } from '../world/physics';
import { explosion, burst, emit, sparks } from '../fx/effects';
import { fireOrb, fireRocket, hitBarrier } from './common';
import { spawnRef, mapRef, mgrRef, enemies, bossMapEvent } from './registry';
import { netHooks } from '../net/state';
import { showZone, animateZone } from '../campaign/props';
import type { Enemy, EnemyType } from './enemy';

const P1 = 0.7, P2 = 0.35, SHIELD_R = 7.2, BEAM_R = 32, BEAM_Y = 0.8, UPLINK = 30, ENRAGE = 75;
const LEGS: [string, number][] = [['legA', 30], ['legB', 150], ['legC', 270]];
const TAN: Record<string, Vec3> = {}, KNEE: Record<string, Vec3> = {};
for (const [g, th] of LEGS) { const a = th * Math.PI / 180; TAN[g] = new V3(-Math.sin(a), 0, Math.cos(a)); KNEE[g] = new V3(Math.cos(a) * 6.6, 8.6, Math.sin(a) * 6.6); }
const PHASE_NAME = ['', '天穹壁垒', '织网', '零点'];
const _v = new V3(), _v2 = new V3(), _d = new V3(), _c = new V3(), _q = new THREE.Quaternion();

const tint = (r: number, g: number, b: number, add = false, op = 0) => new THREE.MeshBasicMaterial({
  color: new THREE.Color(r, g, b), transparent: true, opacity: op, depthWrite: false, side: THREE.DoubleSide, fog: false,
  blending: add ? THREE.AdditiveBlending : THREE.NormalBlending,
});
interface Vis { shield: THREE.Mesh; line: THREE.Mesh; beam: THREE.Mesh; ring: THREE.Mesh; wave: THREE.Mesh; pull: THREE.Mesh; orb: THREE.Mesh; knees: THREE.Mesh[] }
const vis = (e: Enemy) => (e as any).vis as Vis;
function hideTele(e: Enemy) { const V = vis(e); V.line.visible = V.beam.visible = V.ring.visible = V.wave.visible = V.pull.visible = V.orb.visible = false; document.body.classList.remove('sovblast'); }
/** 核心中心（世界坐标） */
const coreWorld = (e: Enemy, out: Vec3) => { e.parts.core.updateWorldMatrix(true, false); return e.parts.core.localToWorld(out.set(0, 0, 0)); };
const arena = () => mapRef.map?.arena;
function arenaSpot(rMin: number, rMax: number, out: Vec3) {
  const a = rand() * Math.PI * 2, r = rMin + rand() * (rMax - rMin); return out.set(Math.cos(a) * r, 0, Math.sin(a) * r);
}
const alive = (id: string) => { let n = 0; for (const x of enemies) if (x.alive && x.type.id === id) n++; return n; };
/** 从 from 到 to 的直线是否被场景或铁砧的屏障挡住 */
function blocked(from: Vec3, to: Vec3) {
  _d.copy(to).sub(from); const L = _d.length(); if (L < 1e-3) return false; _d.divideScalar(L);
  if (hitBarrier(from, _d, L) >= 0) return true;
  return rayWorld(from, _d, L).t < L - 0.4;
}
function setHud(A: any, text: string, extra: any = {}) { A.hud = { text, prog: -1, progText: '', pos: null, label: '', r: 0, ...extra }; }
function breakJoint(e: Enemy, k: number) {
  const A = e.ai, g = LEGS[k][0];
  A.broken[k] = true; const kn = vis(e).knees[k]; if (kn) kn.visible = false;
  const kw = e.parts[g].localToWorld(_v.copy(KNEE[g]).sub(e.pivots[g]));
  explosion(kw.clone()); burst(kw, 40, [6, 3, 0.8], 7, 0.3, 0.7, 4); Sfx.play('boom', panOf(kw), 1);
  camFx.shake = Math.max(camFx.shake, 0.5);
  hooks.feed(`<em style="color:#ffb02a">✦ 关节 ${A.broken.filter(Boolean).length}/3 已击碎</em>`);
  hideTele(e); A.st = 'kneel'; A.t = 0; hooks.callout('sovKneel');
}

export const SOVEREIGN: EnemyType = {
  id: 'sovereign', name: '织机·主宰', model: 'sovereign', hp: 16000, boss: true, aimY: 8, cullR: 16, moveR: 3,
  colors: { paint: 0xe9edf2, accent: 0xd8382f, dark: 0x262a31, metal: 0xa0a8b2 }, glow: 0xff4a2a, visor: 0xffa040, outline: 0xc4161c,
  hierarchy: { hull: '', core: 'hull', ringA: 'hull', legA: 'hull', legB: 'hull', legC: 'hull' },
  phases: [P1, P2],
  hits: [
    { g: 'core', c: [0, 7, 0], r: 1.9, crit: 2 },
    { g: 'hull', c: [0, 9.75, 0], r: 1.7 },
    { g: 'hull', c: [2.035, 9, 1.175], r: 1.15 }, { g: 'hull', c: [0, 9, 2.35], r: 1.15 }, { g: 'hull', c: [-2.035, 9, 1.175], r: 1.15 },
    { g: 'hull', c: [-2.035, 9, -1.175], r: 1.15 }, { g: 'hull', c: [0, 9, -2.35], r: 1.15 }, { g: 'hull', c: [2.035, 9, -1.175], r: 1.15 },
    { g: 'hull', c: [0, 4.6, 0], r: 1.6 },
    { g: 'hull', c: [2.035, 5, 1.175], r: 1.0 }, { g: 'hull', c: [0, 5, 2.35], r: 1.0 }, { g: 'hull', c: [-2.035, 5, 1.175], r: 1.0 },
    { g: 'hull', c: [-2.035, 5, -1.175], r: 1.0 }, { g: 'hull', c: [0, 5, -2.35], r: 1.0 }, { g: 'hull', c: [2.035, 5, -1.175], r: 1.0 },
    { g: 'hull', c: [3, 7, 0], r: 0.5 }, { g: 'hull', c: [1.5, 7, 2.598], r: 0.5 }, { g: 'hull', c: [-1.5, 7, 2.598], r: 0.5 },
    { g: 'hull', c: [-3, 7, 0], r: 0.5 }, { g: 'hull', c: [-1.5, 7, -2.598], r: 0.5 }, { g: 'hull', c: [1.5, 7, -2.598], r: 0.5 },
    { g: 'hull', c: [0, 12.6, 0], r: 0.6 }, { g: 'hull', c: [0, 14.3, 0], r: 0.45 },
    { g: 'ringA', c: [3.897, 7, 2.25], r: 1.3 }, { g: 'ringA', c: [0, 7, 4.5], r: 1.3 }, { g: 'ringA', c: [-3.897, 7, 2.25], r: 1.3 },
    { g: 'ringA', c: [-3.897, 7, -2.25], r: 1.3 }, { g: 'ringA', c: [0, 7, -4.5], r: 1.3 }, { g: 'ringA', c: [3.897, 7, -2.25], r: 1.3 },
    { g: 'legA', c: [3.118, 6.85, 1.8], r: 0.78 }, { g: 'legA', c: [4.59, 7.85, 2.65], r: 0.82 }, { g: 'legA', c: [5.716, 8.6, 3.3], r: 0.9 },
    { g: 'legA', c: [6.074, 7.268, 3.507], r: 0.66 }, { g: 'legA', c: [6.433, 5.936, 3.714], r: 0.66 }, { g: 'legA', c: [6.791, 4.604, 3.921], r: 0.66 },
    { g: 'legA', c: [7.15, 3.272, 4.128], r: 0.66 }, { g: 'legA', c: [7.469, 2.088, 4.312], r: 0.66 }, { g: 'legA', c: [7.794, 0.4, 4.5], r: 0.72 },
    { g: 'legB', c: [-3.118, 6.85, 1.8], r: 0.78 }, { g: 'legB', c: [-4.59, 7.85, 2.65], r: 0.82 }, { g: 'legB', c: [-5.716, 8.6, 3.3], r: 0.9 },
    { g: 'legB', c: [-6.074, 7.268, 3.507], r: 0.66 }, { g: 'legB', c: [-6.433, 5.936, 3.714], r: 0.66 }, { g: 'legB', c: [-6.791, 4.604, 3.921], r: 0.66 },
    { g: 'legB', c: [-7.15, 3.272, 4.128], r: 0.66 }, { g: 'legB', c: [-7.469, 2.088, 4.312], r: 0.66 }, { g: 'legB', c: [-7.794, 0.4, 4.5], r: 0.72 },
    { g: 'legC', c: [0, 6.85, -3.6], r: 0.78 }, { g: 'legC', c: [0, 7.85, -5.3], r: 0.82 }, { g: 'legC', c: [0, 8.6, -6.6], r: 0.9 },
    { g: 'legC', c: [0, 7.268, -7.014], r: 0.66 }, { g: 'legC', c: [0, 5.936, -7.428], r: 0.66 }, { g: 'legC', c: [0, 4.604, -7.842], r: 0.66 },
    { g: 'legC', c: [0, 3.272, -8.256], r: 0.66 }, { g: 'legC', c: [0, 2.088, -8.624], r: 0.66 }, { g: 'legC', c: [0, 0.4, -9], r: 0.72 },
  ],
  build(e) {
    e.mats.core.emissive.setHex(0x58f3ff); e.mats.core.color.setHex(0x06222a);
    const shield = new THREE.Mesh(new THREE.SphereGeometry(SHIELD_R, 32, 16), tint(0.5, 2.4, 3.2, true, 0.16)); shield.renderOrder = 4; e.parts.core.add(shield);
    // 扫射激光：地面预警条（从 r 3 到 r 32，宽 1.2m）+ 贴地光束
    const lg = new THREE.PlaneGeometry(BEAM_R - 3, 1.2); lg.translate((BEAM_R + 3) / 2, 0, 0); lg.rotateX(-Math.PI / 2);
    const line = new THREE.Mesh(lg, tint(2.2, 0.1, 0.05)); line.renderOrder = 3; scene.add(line);
    const bg = new THREE.BoxGeometry(BEAM_R - 3, 0.42, 0.42); bg.translate((BEAM_R + 3) / 2, 0, 0);
    const beam = new THREE.Mesh(bg, tint(7, 1.2, 0.4, true, 0.85)); beam.frustumCulled = false; scene.add(beam);
    const rg = new THREE.RingGeometry(0.86, 1, 72); rg.rotateX(-Math.PI / 2);
    const ring = new THREE.Mesh(rg, tint(2.2, 0.1, 0.05)); scene.add(ring);
    const wave = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 0.7, 72, 1, true), tint(2.4, 0.35, 0.08)); scene.add(wave);
    const pg = new THREE.RingGeometry(0.8, 1, 72); pg.rotateX(-Math.PI / 2);
    const pull = new THREE.Mesh(pg, tint(1.6, 0.4, 3.2, true)); scene.add(pull);
    const orb = new THREE.Mesh(new THREE.SphereGeometry(2.3, 24, 16), tint(1.5, 4, 5, true)); e.parts.core.add(orb);
    // 每条腿的发光关节网格（关节击碎后隐藏）：腿部组里用 visor 材质的只有关节球
    const knees = LEGS.map(([g]) => e.parts[g].children.find(m => (m as THREE.Mesh).material === e.mats.visor) as THREE.Mesh);
    (e as any).vis = { shield, line, beam, ring, wave, pull, orb, knees } as Vis;
    hideTele(e);
  },
  spawn(e) {
    Object.assign(e.ai, {
      phase: 1, st: 'intro', t: 0, atkT: 3, hover: 4, fold: -0.45, shield: true, pylons: false, jinit: false,
      joints: [0, 0, 0], broken: [false, false, false], uplink: 0, uplinked: false, enrage: 0,
      ang: 0, angV: 0, ang0: 0, dir: 1, sweepT: 0, waveR: 0, hit: new Set(), shots: 0, shotT: 0, summonT: 12, dropT: 14, blastT: 0, edgeT: 0, edgeAcc: 0, armor: true, hud: null,
    });
    e.yaw = Math.PI;
    ultBoost.dmg = 1; ultBoost.dur = 1;
    bossMapEvent('restore');
    e.parts.ringA.visible = true; for (const k of vis(e).knees) if (k) k.visible = true;
    hideTele(e);
  },
  setPhase(e, n) {
    const A = e.ai; A.jinit = false;
    if (n >= 2) {
      for (const p of enemies) if (p.alive && p.type.id === 'pylon') { p.alive = false; p.dying = 0; p.g.visible = false; p.type.onKill?.(p); }
      Object.assign(A, { phase: 2, st: 'idle', t: 0, atkT: 2.5, hover: 0, fold: 0, shield: false, pylons: true });
      e.hp = e.maxHp * P1 * 0.999;
    }
    if (n >= 3) {
      Object.assign(A, { phase: 3, st: 'idle', t: 0, atkT: 3, shield: true, uplink: 0, uplinked: false, armor: false });
      e.hp = e.maxHp * P2 * 0.999; e.parts.ringA.visible = false;
      bossMapEvent('collapse:instant');
    }
  },
  title(e) { return `${this.name} · ${PHASE_NAME[e.ai.phase] || ''}`; },
  warn(e) {
    const s = e.ai.st;
    return s === 'sweepWind' || s === 'sweep' ? '⚠ 扫射激光 · 跳过光束或躲到柱子后' : s === 'stompWind' ? '⚠ 冲击波 · 跳起躲避'
      : s === 'missileWind' ? '⚠ 导弹齐射 · 击落或找掩体' : s === 'pullWind' || s === 'pull' ? '⚠ 引力脉冲 · 往平台中央跑'
      : s === 'blastWind' ? '⚠ 全屏充能 · 躲到柱子或屏障后' : s === 'kneel' ? '✦ 跪地 · 集火核心' : '';
  },
  update(e, dt) {
    const A = e.ai, V = vis(e), ar = arena(), now = performance.now();
    if (!A.jinit) { const J = e.maxHp * 0.07; A.joints = [J, J, J]; A.broken = [false, false, false]; A.jinit = true; for (const k of V.knees) if (k) k.visible = true; }
    A.t += dt;
    if (game.cine) { A.st = 'intro'; A.t = 0; }   // 过场镜头里只摆姿态、不出招
    // ---- 目标：玩家（倒地时打最近的队友）----
    // 目标：最近的真人（都倒了就打最近的队友）
    const tA: Actor | null = nearestLive(e.pos, true);
    const tp: Vec3 = tA ? tA.pos : player.pos, tHuman = !!tA && isHuman(tA);
    const toX = tp.x - e.pos.x, toZ = tp.z - e.pos.z, dist = Math.hypot(toX, toZ), bearing = Math.atan2(toZ, toX);
    const core = coreWorld(e, _c);
    // ---- 第一阶段：生成护盾发生塔；塔全倒 → 护盾崩溃 ----
    if (A.phase === 1 && !A.pylons) {
      A.pylons = true;
      const spots = ar?.pylons?.length ? ar.pylons : [0, 1, 2, 3].map(k => new V3(Math.cos(k * Math.PI / 2 + Math.PI / 4) * 19.5, 0, Math.sin(k * Math.PI / 2 + Math.PI / 4) * 19.5));
      for (const p of spots) spawnRef.fn?.('pylon', p);
      // 多人：护盾塔数量 ×(1 + 0.35×(人数−1))，多出来的立在两座塔中间（同一圈上）
      const extra = Math.min(spots.length, Math.round(spots.length * countScale()) - spots.length);
      for (let k = 0; k < extra; k++) {
        const a = spots[k], b = spots[(k + 1) % spots.length], r = (Math.hypot(a.x, a.z) + Math.hypot(b.x, b.z)) / 2;
        const ang = Math.atan2(a.z + b.z, a.x + b.x);
        spawnRef.fn?.('pylon', new V3(Math.cos(ang) * r, 0, Math.sin(ang) * r));
      }
    }
    if (A.phase === 1 && A.shield && alive('pylon') === 0 && A.st !== 'intro') {
      A.shield = false; hideTele(e); A.st = 'shieldBreak'; A.t = 0;
      Sfx.play('shieldBreak', 0, 1); burst(core, 80, [1.5, 4, 5], 9, 0.35, 0.8, 0); camFx.shake = Math.max(camFx.shake, 0.6);
      hooks.feed('<em style="color:#58f3ff">✦ 天穹壁垒崩溃</em>'); hooks.callout('sovShieldDown');
    }
    // ---- 阶段转换（转换期间无敌：见 onHit）----
    if (A.phase === 1 && e.hp <= e.maxHp * P1) { A.phase = 2; hideTele(e); A.st = 'transform'; A.t = 0; A.shield = false; hooks.callout('sovPhase2'); Sfx.play('slamCharge', 0, 1); }
    else if (A.phase === 2 && e.hp <= e.maxHp * P2) {
      A.phase = 3; hideTele(e); A.st = 'collapse'; A.t = 0; A.shield = true; A.uplink = 0; A.uplinked = false;
      hooks.callout('sovPhase3'); bossMapEvent('collapse'); Sfx.play('boom', 0, 1); camFx.shake = Math.max(camFx.shake, 0.9);
    }
    // ---- 第三阶段：轨道上行信标 ----
    if (A.phase === 3 && !A.uplinked && A.st !== 'collapse') {
      const b = ar?.beacon || _v2.set(0, 0, 15.5);
      const inside = humanWithin(b, 4.5);   // 任何一个能动的真人站在信标圈里就算
      if (inside) A.uplink += dt;
      showZone(b, 4.5); animateZone(now, inside);
      if (A.uplink >= UPLINK) {
        A.uplinked = true; A.shield = false; showZone(null);
        if (netHooks.fillUlt) netHooks.fillUlt('spark'); else ult.charge = ult.cost;   // 联网服务器：充满火花（真人）的终极
        ultBoost.dmg = 2.5; ultBoost.dur = 1.5;
        hooks.feed('<em style="color:#58f3ff">▲ 轨道上行完成 · 强化轨道炮台就绪</em>'); hooks.callout('sovUplink'); Sfx.play('ultReady', 0, 1);
        burst(core, 90, [1.5, 4, 5], 10, 0.4, 0.9, 0); hideTele(e); A.st = 'kneel'; A.t = 1;
      }
    }
    if (A.uplinked) A.enrage += dt;
    const fast = A.enrage > ENRAGE ? 0.6 : 1;
    // ---- HUD（任务面板由战役运行器读取 e.ai.hud）----
    if (A.phase === 1) {
      const left = alive('pylon');
      if (A.shield) {
        let best: Enemy | null = null, bd = 1e9; for (const p of enemies) if (p.alive && p.type.id === 'pylon') { const d = Math.hypot(p.pos.x - tp.x, p.pos.z - tp.z); if (d < bd) { bd = d; best = p; } }
        setHud(A, `摧毁护盾发生塔（剩余 ${left}）`, { pos: best ? best.pos : null, label: '护盾发生塔' });
      } else setHud(A, '护盾已崩溃 · 攻击核心');
    } else if (A.phase === 2) setHud(A, A.broken.every(Boolean) ? '关节全部击碎 · 攻击核心' : `打碎发光关节（剩余 ${A.broken.filter((x: boolean) => !x).length}）· 跪地时集火核心`);
    else if (!A.uplinked) {
      const b = ar?.beacon || _v2.set(0, 0, 15.5);
      setHud(A, '守住轨道上行信标', { pos: b, label: '上行信标', r: 4.5, prog: A.uplink / UPLINK, progText: `上行 ${Math.floor(A.uplink)}/${UPLINK} 秒（离开信标时暂停）` });
    } else setHud(A, A.enrage > ENRAGE ? '织机狂暴 · 立刻打穿核心！' : '用强化轨道炮台和全队火力打穿核心');
    // ---- 状态机 ----
    const idleNext = (base: number) => { hideTele(e); A.st = 'idle'; A.t = 0; A.atkT = (base + rand() * 1.2) * fast; };
    A.summonT -= dt; A.dropT -= dt; A.blastT -= dt;
    switch (A.st) {
      case 'intro': if (A.t > 2.6) idleNext(1.5); break;
      case 'shieldBreak': if (A.t > 3) idleNext(1); break;
      case 'transform': {
        if (A.t > 2.6 && !A.landed) {
          A.landed = true; Sfx.play('slam', 0, 1); burst(_v.set(e.pos.x, 0.3, e.pos.z), 70, [5, 2, 0.6], 12, 0.45, 0.7, 6); camFx.shake = Math.max(camFx.shake, 0.8);
          for (const a of liveActors()) if (Math.hypot(a.pos.x - e.pos.x, a.pos.z - e.pos.z) < 11) { a.hurt(22, e.pos); a.knock(_v.set(a.pos.x - e.pos.x, 0, a.pos.z - e.pos.z).normalize(), 9, 5); }
        }
        if (A.t > 3.4) { A.landed = false; for (let k = 0; k < 2; k++) spawnRef.fn?.('shield', arenaSpot(12, 17, _v)); A.dropT = 26; idleNext(1.5); }
        break;
      }
      case 'collapse': {
        if (A.t > 0.4 && A.armor) {
          A.armor = false; e.parts.ringA.visible = false;
          for (let k = 0; k < 6; k++) { const a = k / 6 * Math.PI * 2; setTimeout(() => explosion(new V3(e.pos.x + Math.cos(a) * 4.5, e.pos.y + A.hover + 7, e.pos.z + Math.sin(a) * 4.5)), k * 90); }
        }
        if (A.t > 3.6) idleNext(1.5);
        break;
      }
      case 'kneel': if (A.t > 5) idleNext(1); break;
      case 'idle': {
        A.atkT -= dt;
        if (A.atkT > 0) break;
        A.t = 0;
        const r = rand();
        if (A.phase === 1) {
          if (A.summonT <= 0 && alive('drone') < 3) { A.st = 'summon'; A.summonT = 22; }
          else if (r < 0.55) { A.st = 'sweepWind'; A.dir = rand() < 0.5 ? 1 : -1; A.ang0 = bearing - A.dir * 1.05; hooks.callout('sovSweep'); Sfx.play('lock', 0, 0.9); }
          else { A.st = 'volley'; A.shots = 6; A.shotT = 0.3; Sfx.play('charge', 0, 0.8); }
        } else if (A.phase === 2) {
          if (A.dropT <= 0 && alive('shield') < 2) { A.st = 'drop'; A.dropT = 26; }
          else if (dist < 15 && r < 0.45) { A.st = 'stompWind'; Sfx.play('slamCharge', 0, 1); hooks.callout('bossStomp'); }
          else if (r < 0.7) { A.st = 'missileWind'; Sfx.play('lock', 0, 1); hooks.callout('sovMissile'); }
          else if (r < 0.88) { A.st = 'sweepWind'; A.dir = rand() < 0.5 ? 1 : -1; A.ang0 = bearing - A.dir * 1.05; hooks.callout('sovSweep'); Sfx.play('lock', 0, 0.9); }
          else { A.st = 'volley'; A.shots = 7; A.shotT = 0.3; Sfx.play('charge', 0, 0.8); }
        } else {
          if (A.blastT <= 0 && r < 0.4) { A.st = 'blastWind'; A.blastT = 18; hooks.callout('sovBlast'); Sfx.play('slamCharge', 0, 1); A.barrier = false; }
          else if (r < 0.65) { A.st = 'pullWind'; hooks.callout('sovPull'); Sfx.play('charge', 0, 1); }
          else if (r < 0.82 && A.uplinked) { A.st = 'missileWind'; Sfx.play('lock', 0, 1); hooks.callout('sovMissile'); }
          else if (r < 0.92) { A.st = 'stompWind'; Sfx.play('slamCharge', 0, 1); hooks.callout('bossStomp'); }
          else { A.st = 'volley'; A.shots = 8; A.shotT = 0.3; Sfx.play('charge', 0, 0.8); }
        }
        break;
      }
      // ---------- 扫射激光 ----------
      case 'sweepWind': {
        const W = A.phase === 1 ? 1.3 : 1.0;
        V.line.visible = true; V.line.position.set(e.pos.x, 0.06, e.pos.z); V.line.rotation.set(0, -A.ang0, 0);
        (V.line.material as THREE.MeshBasicMaterial).opacity = 0.35 + 0.5 * Math.abs(Math.sin(A.t * 12));
        if (A.t >= W) { A.st = 'sweep'; A.t = 0; A.ang = A.ang0; A.sweepT = A.phase === 1 ? 2.1 : 1.7; A.hit = new Set(); Sfx.play('rail', 0, 0.9); }
        break;
      }
      case 'sweep': {
        const prev = A.ang; A.angV = A.dir * 2.1 / A.sweepT; A.ang += A.angV * dt;
        V.beam.visible = true; V.beam.position.set(e.pos.x, BEAM_Y, e.pos.z); V.beam.rotation.set(0, -A.ang, 0);
        V.line.position.set(e.pos.x, 0.06, e.pos.z); V.line.rotation.set(0, -A.ang, 0); (V.line.material as THREE.MeshBasicMaterial).opacity = 0.25;
        const cross = (x: number, z: number) => {
          const b = Math.atan2(z - e.pos.z, x - e.pos.x), d0 = wrapAngle(b - prev), d1 = wrapAngle(b - A.ang), r = Math.hypot(x - e.pos.x, z - e.pos.z);
          return r > 2.5 && r < BEAM_R && Math.abs(d0) < 1 && Math.sign(d0) !== Math.sign(d1);
        };
        _v.set(e.pos.x, BEAM_Y, e.pos.z);
        // 贴地光束：站在地上的角色被扫到（跳起来脚高过光束就躲开了）
        for (const a of liveActors()) {
          if (A.hit.has(a) || !cross(a.pos.x, a.pos.z) || a.pos.y >= BEAM_Y + 0.25 || blocked(_v, _v2.set(a.pos.x, BEAM_Y, a.pos.z))) continue;
          A.hit.add(a); a.hurt(32, e.pos); a.knock(_d.set(-Math.sin(A.ang) * A.dir, 0, Math.cos(A.ang) * A.dir), 5, 3);
        }
        for (const a of allyList()) { const g = a.ground || a.pos; if (!A.hit.has(a) && cross(g.x, g.z) && !blocked(_v, _v2.set(g.x, BEAM_Y, g.z))) { A.hit.add(a); a.hurt(32, e.pos); } }
        if (rand() < 0.7) sparks(_v2.set(e.pos.x + Math.cos(A.ang) * BEAM_R, 0.4, e.pos.z + Math.sin(A.ang) * BEAM_R), _d.set(0, 1, 0), [7, 1.5, 0.5], 4, 5);
        if (A.t >= A.sweepT) idleNext(A.phase === 1 ? 2.2 : 1.6);
        break;
      }
      // ---------- 能量弹连射 ----------
      case 'volley': {
        A.shotT -= dt;
        if (A.shotT <= 0 && A.shots > 0) {
          A.shots--; A.shotT = 0.16;
          const aim = tA ? chestOf(tA, _v2) : _v2.set(tp.x, tp.y + 1.2, tp.z);
          fireOrb(core, aim, 26, 10, 0.7); Sfx.play('eshot', 0, 0.8);
        }
        if (A.shots <= 0 && A.shotT <= 0) idleNext(1.8);
        break;
      }
      case 'summon': {
        if (A.t > 0.7 && !A.spawned) { A.spawned = true; for (const s of [-1, 1]) spawnRef.fn?.('drone', new V3(core.x + s * 6, 9, core.z + 4)); Sfx.play('alert', 0, 1); }
        if (A.t > 1.4) { A.spawned = false; idleNext(1.5); }
        break;
      }
      case 'drop': {
        if (A.t > 0.6 && !A.spawned) { A.spawned = true; for (let k = 0; k < 2; k++) spawnRef.fn?.('shield', arenaSpot(12, 17, _v)); Sfx.play('slam', 0, 0.8); }
        if (A.t > 1.4) { A.spawned = false; idleNext(1.5); }
        break;
      }
      // ---------- 跺地冲击波 ----------
      case 'stompWind': {
        const W = 1.0, k = A.t / W;
        V.ring.visible = true; V.ring.position.set(e.pos.x, 0.05, e.pos.z); V.ring.scale.setScalar(4 + k * 6);
        (V.ring.material as THREE.MeshBasicMaterial).opacity = 0.4 + 0.5 * Math.abs(Math.sin(A.t * 14));
        if (A.t >= W) {
          V.ring.visible = false; A.st = 'stomp'; A.t = 0; A.waveR = 3; A.hit = new Set();
          Sfx.play('slam', 0, 1); burst(_v.set(e.pos.x, 0.3, e.pos.z), 60, [5, 2, 0.6], 11, 0.4, 0.6, 6); camFx.shake = Math.max(camFx.shake, 0.55);
        }
        break;
      }
      case 'stomp': {
        A.waveR += dt * (A.phase === 3 ? 16 : 14);
        V.wave.visible = true; V.wave.position.set(e.pos.x, 0.35, e.pos.z); V.wave.scale.set(A.waveR, 1, A.waveR);
        (V.wave.material as THREE.MeshBasicMaterial).opacity = 0.35 + 0.5 * (1 - A.waveR / 30);
        for (const a of liveActors()) {
          if (A.hit.has(a) || a.pos.y >= 0.35 || Math.abs(Math.hypot(a.pos.x - e.pos.x, a.pos.z - e.pos.z) - A.waveR) >= 1.0) continue;
          A.hit.add(a); a.hurt(28, e.pos); a.knock(_v.set(a.pos.x - e.pos.x, 0, a.pos.z - e.pos.z).normalize(), 6, 4);
        }
        if (A.waveR >= 30) idleNext(1.5);
        break;
      }
      // ---------- 追踪导弹齐射（可以击落）----------
      case 'missileWind': {
        if (A.t >= 1.0) { A.st = 'missiles'; A.t = 0; A.shots = A.phase === 3 ? 8 : 6; A.shotT = 0; }
        break;
      }
      case 'missiles': {
        A.shotT -= dt;
        if (A.shotT <= 0 && A.shots > 0) {
          A.shots--; A.shotT = 0.2;
          const from = _v.set(core.x + (rand() - 0.5) * 2, core.y + 3.4, core.z + (rand() - 0.5) * 2);
          const aim = tA ? chestOf(tA, _v2) : _v2.set(tp.x, tp.y + 1, tp.z); aim.x += (rand() - 0.5) * 3; aim.z += (rand() - 0.5) * 3; aim.y += 1.5;
          fireRocket(from, aim, 15, 24, 3, tHuman ? 0.22 : 0); Sfx.play('rocket', 0, 0.8);
        }
        if (A.shots <= 0 && A.shotT <= 0) idleNext(2);
        break;
      }
      // ---------- 引力脉冲 ----------
      case 'pullWind': {
        const k = (A.t % 0.7) / 0.7;
        V.pull.visible = true; V.pull.position.set(e.pos.x, 0.08, e.pos.z); V.pull.scale.setScalar(24 - k * 20);
        (V.pull.material as THREE.MeshBasicMaterial).opacity = 0.6 * (1 - k);
        if (A.t >= 1.4) { A.st = 'pull'; A.t = 0; A.edge = new Map(); Sfx.play('slamCharge', 0, 0.8); }
        break;
      }
      case 'pull': {
        const k = (A.t % 0.5) / 0.5;
        V.pull.visible = true; V.pull.scale.setScalar(4 + k * 20); (V.pull.material as THREE.MeshBasicMaterial).opacity = 0.5 * (1 - k);
        // 引力脉冲：把每个真人往外拉（各自做碰撞）；被拉到边缘持续掉血（每人分开累计）
        const edgeR = (ar ? (ar.collapsed ? ar.rIn : ar.r) : 30) - 1.6;
        A.edge ||= new Map();
        for (const a of bodies()) {
          if (a.downed) continue;
          const rx = a.pos.x - e.pos.x, rz = a.pos.z - e.pos.z, r = Math.hypot(rx, rz) || 1;
          pushBody(a, rx / r * 3.6, rz / r * 3.6, dt);   // 联网时真人的推动随指令走（见 game/player.ts）
          if (r > edgeR) {
            const s = A.edge.get(a) || { acc: 0, t: 0 }; A.edge.set(a, s);
            s.acc += 22 * dt; s.t -= dt; if (s.t <= 0 && s.acc > 1) { a.hurt(s.acc, e.pos); s.acc = 0; s.t = 0.5; }
          }
        }
        if (rand() < 0.6) emit(_v.set(e.pos.x + (rand() - 0.5) * 30, 0.3, e.pos.z + (rand() - 0.5) * 30), _v2.set(0, 0.5, 0), 0.6, 0.15, 0, [1.5, 0.6, 3.5]);
        if (A.t >= 3.0) idleNext(1.8);
        break;
      }
      // ---------- 全屏充能 ----------
      case 'blastWind': {
        const k = Math.min(1, A.t / 3);
        V.orb.visible = true; V.orb.scale.setScalar(0.6 + k * 1.6); (V.orb.material as THREE.MeshBasicMaterial).opacity = 0.2 + 0.6 * k;
        document.body.classList.add('sovblast');
        if (A.t > 0.25 && !A.barrier && tA && tHuman) {   // AI 铁砧在目标真人身前、朝 Boss 展开屏障（站到屏障后面就安全）
          A.barrier = true; _d.set(e.pos.x - tp.x, 0, e.pos.z - tp.z).normalize();
          hooks.barrierAt(_v.set(tp.x + _d.x * 1.6, 0, tp.z + _d.z * 1.6), _d);
        }
        if (A.t >= 3) {
          A.st = 'blast'; A.t = 0; Sfx.play('boom', 0, 1); Sfx.play('rail', 0, 1); camFx.shake = Math.max(camFx.shake, 1);
          for (const a of liveActors()) if (!blocked(core, chestOf(a, _v))) a.hurt(isHuman(a) ? 55 : 40, core);
          for (const a of allyList()) if (!blocked(core, a.pos)) a.hurt(40, core);
          burst(core, 120, [3, 5, 6], 16, 0.5, 0.8, 0);
        }
        break;
      }
      case 'blast': {
        (V.orb.material as THREE.MeshBasicMaterial).opacity = Math.max(0, 0.8 - A.t * 2); V.orb.scale.setScalar(2.2 + A.t * 8);
        if (A.t > 0.5) idleNext(2);
        break;
      }
    }
    // ---- 姿态：悬浮高度、抬腿、朝向 ----
    const hoverT = A.phase === 1 ? (A.st === 'shieldBreak' ? 2.4 : 4) : A.st === 'kneel' ? -1.1 : 0;
    const foldT = A.phase === 1 ? -0.45 : A.st === 'kneel' ? 0.12 : 0;
    A.hover = damp(A.hover, hoverT, A.st === 'transform' ? 1.6 : 3, dt);
    A.fold = damp(A.fold, foldT, 2.5, dt);
    const bob = A.phase === 1 ? Math.sin(A.t * 1.3 + e.bob) * 0.35 : 0;
    e.bob += dt;
    LEGS.forEach(([g], k) => { const droop = A.broken[k] ? 0.22 : 0; e.parts[g].quaternion.copy(_q.setFromAxisAngle(TAN[g], A.fold + droop + Math.sin(e.bob * 0.8 + k * 2) * (A.phase === 1 ? 0.06 : 0.015))); });
    const aimYaw = Math.atan2(toX, toZ);
    e.yaw += clamp(wrapAngle(aimYaw - e.yaw), -0.5 * dt, 0.5 * dt);
    e.g.position.set(e.pos.x, e.pos.y + A.hover + bob, e.pos.z); e.g.rotation.set(0, e.yaw, 0);
    e.parts.ringA.rotation.y += dt * (A.phase === 1 ? 0.25 : 0.5);
    e.parts.core.rotation.y += dt * (A.st === 'blastWind' ? 3 : 0.7);
    // ---- 发光 ----
    const sh = A.shield && A.st !== 'transform' && A.st !== 'collapse';
    V.shield.visible = sh;
    if (sh) { const m = V.shield.material as THREE.MeshBasicMaterial; m.opacity = Math.max(0.12 + Math.sin(now * 0.004) * 0.04, m.opacity * 0.9); }
    e.mats.core.emissiveIntensity = 3 + Math.sin(now * 0.006) * 1 + (A.st === 'kneel' ? 8 : 0) + (A.st === 'blastWind' ? A.t * 5 : 0) + (A.phase === 3 ? 2 : 0) + e.flash * 4;
    e.mats.visor.emissiveIntensity = 4 + Math.sin(now * 0.009) * 1.5;
    e.mats.glow.emissiveIntensity = (A.st.endsWith('Wind') ? 10 : 3) + e.flash * 4;
    if (A.phase === 3 && rand() < dt * 20) emit(_v.set(core.x + (rand() - 0.5) * 3, core.y + (rand() - 0.5) * 3, core.z + (rand() - 0.5) * 3), _v2.set((rand() - 0.5) * 2, 1 + rand() * 2, (rand() - 0.5) * 2), 0.5, 0.15, 0, [0.6, 2.6, 3.4], -0.5, 1);
  },
  /** 部位倍率：伤害已经按命中部位乘过一次（核心 ×2），这里按阶段修正成最终倍率；转换中、护盾开着时无敌 */
  onHit(e, dmg, crit, _dir, p) {
    const A = e.ai;
    if (A.st === 'intro' || A.st === 'transform' || A.st === 'collapse' || A.shield) { e.hp = Math.min(e.maxHp, e.hp + dmg); return; }
    let f = 1;
    if (p) {
      const nearCore = crit && p.distanceTo(coreWorld(e, _c)) < 2.5;
      if (A.phase === 2) {
        let joint = -1;
        LEGS.forEach(([g], k) => { if (joint < 0 && !A.broken[k] && p.distanceTo(e.parts[g].localToWorld(_v.copy(KNEE[g]).sub(e.pivots[g]))) < 1.3) joint = k; });
        if (joint >= 0) { A.joints[joint] -= dmg; if (A.joints[joint] <= 0) breakJoint(e, joint); }
        else if (nearCore) f = A.st === 'kneel' ? 1 : A.broken.every(Boolean) ? 0.5 : 0.175;   // 跪地 ×2，关节全碎 ×1，平时 ×0.35
        else f = 0.5;
      } else if (A.phase === 3) f = nearCore ? (A.st === 'kneel' ? 1 : 0.75) : 0.6;        // 核心 ×1.5，跪地 ×2
      else f = nearCore ? 1 : 0.8;
    }
    if (f !== 1) e.hp += dmg * (1 - f);
    // 不会一口气跳过阶段：本阶段的下限之下只扣到分隔线
    if (A.phase === 1) e.hp = Math.max(e.hp, e.maxHp * P1 * 0.999);
    else if (A.phase === 2) e.hp = Math.max(e.hp, e.maxHp * P2 * 0.999);
    if (dmg > 80) e.springs.flX.v -= 1;
  },
  rayShield(e, o, d, maxT) {
    const A = e.ai; if (!A.shield || A.st === 'transform' || A.st === 'collapse') return -1;
    const c = coreWorld(e, _c);
    const ox = o.x - c.x, oy = o.y - c.y, oz = o.z - c.z, b = ox * d.x + oy * d.y + oz * d.z, cc = ox * ox + oy * oy + oz * oz - SHIELD_R * SHIELD_R;
    if (cc < 0) return -1;   // 射手在护盾里
    const h = b * b - cc; if (h < 0) return -1;
    const t = -b - Math.sqrt(h); return t > 0 && t < maxT ? t : -1;
  },
  damageShield(e, _dmg, p) {
    const m = vis(e).shield.material as THREE.MeshBasicMaterial; m.opacity = 0.42;
    sparks(p, _v.copy(p).sub(coreWorld(e, _c)).normalize(), [1.5, 4, 5], 6, 4);
    if (rand() < 0.15) Sfx.play('shieldHit', panOf(p), volOf(p) * 0.6);
  },
  onKill(e) {
    hideTele(e); showZone(null); ultBoost.dmg = 1; ultBoost.dur = 1;
    if (e.dying > 0) {   // 真正被击败（重开时 resetEnemies 也会调用 onKill，那时 dying = 0）
      const c = coreWorld(e, new V3());
      for (let k = 0; k < 9; k++) setTimeout(() => explosion(new V3(c.x + (rand() - .5) * 8, c.y - 3 + rand() * 7, c.z + (rand() - .5) * 8)), k * 160);
      camFx.shake = Math.max(camFx.shake, 1); hooks.callout('sovDown'); bossMapEvent('bossDown');
      // 织机停机：场上剩下的机兵 1.2 秒后一起停机（记作队友击毁）
      setTimeout(() => { for (const x of enemies) if (x.alive && x !== e) mgrRef.damage?.(x, 1e6, false, x.pos, new V3(0, 1, 0), 'ally'); }, 1200);
    }
  },
};

// ---------- 护盾发生塔 ----------
export const PYLON: EnemyType = {
  id: 'pylon', name: '护盾发生塔', model: 'pylon', hp: 900, aimY: 2.4, cullR: 3.5,
  colors: { paint: 0xe9edf2, accent: 0xd8382f, dark: 0x262a31, metal: 0xa0a8b2 }, glow: 0x58f3ff, visor: 0xff4a2a, outline: 0xc4161c,
  hierarchy: { base: '', top: 'base' },
  hits: [
    { g: 'base', c: [0, 0.45, 0], r: 1.25 }, { g: 'base', c: [0, 1.35, 0], r: 0.62 }, { g: 'base', c: [0, 2.45, 0], r: 0.6 },
    { g: 'base', c: [0, 3.55, 0], r: 0.62 }, { g: 'top', c: [0, 4.8, 0], r: 0.95, crit: 1.5 },
  ],
  build(e) {
    e.mats.core.emissive.setHex(0x58f3ff); e.mats.core.color.setHex(0x06222a);
    const g = new THREE.CylinderGeometry(0.12, 0.12, 1, 8, 1, true); g.translate(0, 0.5, 0); g.rotateX(Math.PI / 2);   // 沿 +Z 的单位长度光束（lookAt 对准核心后按距离拉长）
    const link = new THREE.Mesh(g, tint(0.6, 3, 4, true, 0.55)); link.visible = false; link.frustumCulled = false; scene.add(link); (e as any).link = link;
  },
  spawn(e) { e.yaw = 0; Object.assign(e.ai, { spin: rand() * 6 }); },
  update(e, dt) {
    e.g.position.copy(e.pos); e.g.rotation.set(0, e.yaw, 0);
    e.parts.top.rotation.y += dt * 1.6;
    e.mats.core.emissiveIntensity = 3.5 + Math.sin(performance.now() * 0.006 + e.ai.spin) * 1.2 + e.flash * 6;
    e.mats.glow.emissiveIntensity = 3 + e.flash * 5;
    const link = (e as any).link as THREE.Mesh, boss = enemies.find(x => x.alive && x.type.id === 'sovereign');
    if (boss && boss.ai.shield) {
      e.parts.top.updateWorldMatrix(true, false); const a = e.parts.top.localToWorld(_v.set(0, 0.2, 0)), b = coreWorld(boss, _v2);
      link.visible = true; link.position.copy(a); link.lookAt(b); link.scale.set(1, 1, Math.max(0.1, a.distanceTo(b) - SHIELD_R + 0.3));
    } else link.visible = false;
  },
  onKill(e) {
    ((e as any).link as THREE.Mesh).visible = false;
    if (e.dying > 0) { hooks.feed(`<em style="color:#58f3ff">✔ 护盾发生塔已摧毁</em>（剩余 ${alive('pylon')}）`); Sfx.play('shieldBreak', panOf(e.pos), volOf(e.pos)); }
  },
};
