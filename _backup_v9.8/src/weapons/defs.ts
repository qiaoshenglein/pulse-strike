// 武器数据：全部手感参数都在这里，改数值不需要动逻辑代码
// 每个英雄用哪几把见 heroes/defs.ts 的 weapons；第三人称模型由同一份 models.json 自动生成（见 heroes/rig.ts）
export type WeaponKind = 'hitscan' | 'pellets' | 'rail' | 'beam';
export interface WeaponDef {
  id: string; name: string; short: string; model: string; kind: WeaponKind;
  auto: boolean; rpm: number; dmg: number; headMul: number; mag: number; reload: number;
  spread: number; spreadMax: number; spreadInc: number; spreadRecover: number; adsSpreadMul: number;
  kick: number;      // 视角上抬（弧度）
  vmKick: number;    // 持枪模型后坐强度
  adsFov: number; adsSpeed: number;
  tracer: number[]; tracerW: number; flashSize: number; sound: string;
  rlPos: number[]; rlRot: number[]; toMag: number[] | null; magDrop: number;   // 换弹姿态
  pellets?: number; pelletSpread?: number;                                   // 霰弹
  falloff?: [number, number, number];                                        // [满伤距离, 最低伤距离, 最低倍率]
  pump?: { dist: number; t0: number; dur: number };                          // 泵动动画
  rail?: { minDmg: number; maxDmg: number; chargeTime: number; shieldMul: number };   // 电磁狙击
  scope?: boolean;
  spin?: number;                                                             // 转管预热时间（秒）：按住扳机先转起来才开火
  beam?: { heal: number; dmg: number; lock: number; keep: number; cone: number; drain: number; revive: number };   // 光束（纽带）
}
const RL_RIFLE = { rlPos: [-0.07, 0.09, 0.06], rlRot: [22, 18, -38], toMag: [0.0045, -0.1555, 0.2195], magDrop: 0.3 };

export const WEAPONS: WeaponDef[] = [
  { id: 'rifle', name: 'PR-7 脉冲步枪', short: 'PR-7', model: 'rifle', kind: 'hitscan',
    auto: true, rpm: 660, dmg: 20, headMul: 2, mag: 30, reload: 1.55,
    spread: 0.004, spreadMax: 0.032, spreadInc: 0.0032, spreadRecover: 0.06, adsSpreadMul: 0.35,
    kick: 0.0095, vmKick: 1, adsFov: 52, adsSpeed: 12, tracer: [0.6, 4.5, 6], tracerW: 0.022, flashSize: 0.15, sound: 'rifle', ...RL_RIFLE },
  { id: 'pistol', name: 'HC-2 手炮', short: 'HC-2', model: 'pistol', kind: 'hitscan',
    auto: false, rpm: 210, dmg: 62, headMul: 2, mag: 8, reload: 1.25,
    spread: 0.0025, spreadMax: 0.03, spreadInc: 0.014, spreadRecover: 0.05, adsSpreadMul: 0.35,
    kick: 0.03, vmKick: 2.2, adsFov: 60, adsSpeed: 12, tracer: [6, 3, 0.8], tracerW: 0.035, flashSize: 0.22, sound: 'pistol',
    rlPos: [-0.03, 0.05, 0.03], rlRot: [26, 10, -28], toMag: null, magDrop: 0.24 },
  { id: 'shotgun', name: 'SG-9 散射炮', short: 'SG-9', model: 'shotgun', kind: 'pellets',
    auto: true, rpm: 72, dmg: 12, headMul: 1.5, mag: 6, reload: 1.9,
    spread: 0, spreadMax: 0, spreadInc: 0, spreadRecover: 1, adsSpreadMul: 0.75,
    pellets: 9, pelletSpread: 0.058, falloff: [8, 22, 0.3], pump: { dist: 0.075, t0: 0.16, dur: 0.38 },
    kick: 0.045, vmKick: 2.6, adsFov: 62, adsSpeed: 12, tracer: [6, 3.2, 1], tracerW: 0.012, flashSize: 0.3, sound: 'shotgun', ...RL_RIFLE },
  { id: 'railgun', name: 'RX-1 电磁狙击枪', short: 'RX-1', model: 'railgun', kind: 'rail',
    auto: false, rpm: 55, dmg: 70, headMul: 2, mag: 5, reload: 2.1,
    spread: 0.03, spreadMax: 0.03, spreadInc: 0, spreadRecover: 1, adsSpreadMul: 0,
    rail: { minDmg: 70, maxDmg: 140, chargeTime: 1.1, shieldMul: 2 }, scope: true,
    kick: 0.06, vmKick: 3, adsFov: 24, adsSpeed: 9, tracer: [3, 6, 8], tracerW: 0.05, flashSize: 0.2, sound: 'rail', ...RL_RIFLE },
  // ---- 铁砧 ----
  { id: 'minigun', name: '「碎石机」转管机炮', short: '碎石机', model: 'minigun', kind: 'hitscan',
    auto: true, rpm: 960, dmg: 11, headMul: 1.6, mag: 100, reload: 2.6, spin: 0.4,
    spread: 0.009, spreadMax: 0.03, spreadInc: 0.0012, spreadRecover: 0.05, adsSpreadMul: 0.6,
    kick: 0.0045, vmKick: 0.6, adsFov: 62, adsSpeed: 8, tracer: [1, 3.5, 6], tracerW: 0.02, flashSize: 0.17, sound: 'minigun',
    rlPos: [-0.05, 0.06, 0.04], rlRot: [16, 14, -26], toMag: [0.0045, -0.125, 0.23], magDrop: 0.3 },
  // ---- 渡鸦 ----
  { id: 'crow', name: '「鸦羽」冲锋枪', short: '鸦羽', model: 'crow', kind: 'hitscan',
    auto: true, rpm: 840, dmg: 13, headMul: 1.8, mag: 36, reload: 1.45,
    spread: 0.007, spreadMax: 0.036, spreadInc: 0.0035, spreadRecover: 0.07, adsSpreadMul: 0.45,
    kick: 0.008, vmKick: 0.9, adsFov: 62, adsSpeed: 13, tracer: [1.5, 5, 6], tracerW: 0.018, flashSize: 0.14, sound: 'smg',
    rlPos: [-0.07, 0.09, 0.06], rlRot: [22, 18, -38], toMag: [0.0045, -0.14, 0.15], magDrop: 0.3 },
  // ---- 白鹭 ----
  // 纽带：按住开火锁定准星附近 18m 内的队友（视线内一直连着，超过 22m 断开）每秒治疗 40；对着敌人变成伤害光束每秒 12
  // 治疗量 1:1 给终极充能；光束能扶起倒地的队友（2 秒）。弹匣 = 凝胶罐：光束连着时每秒消耗 6，换罐 1.6 秒
  { id: 'tether', name: '「纽带」医疗光束', short: '纽带', model: 'tether', kind: 'beam',
    auto: true, rpm: 600, dmg: 12, headMul: 1, mag: 100, reload: 1.6,
    spread: 0, spreadMax: 0, spreadInc: 0, spreadRecover: 1, adsSpreadMul: 1,
    beam: { heal: 40, dmg: 12, lock: 18, keep: 22, cone: 0.16, drain: 6, revive: 2 },
    kick: 0, vmKick: 0, adsFov: 64, adsSpeed: 12, tracer: [1.2, 4.5, 2.2], tracerW: 0.03, flashSize: 0.1, sound: 'beam',
    rlPos: [-0.07, 0.09, 0.06], rlRot: [22, 18, -38], toMag: [0.0045, -0.13, 0.2], magDrop: 0.28 },
  // 针刺：半自动针枪，打不伤队友（游戏里没有友军伤害）
  { id: 'needler', name: '「针刺」针枪', short: '针刺', model: 'needler', kind: 'hitscan',
    auto: false, rpm: 300, dmg: 28, headMul: 2, mag: 20, reload: 1.4,
    spread: 0.003, spreadMax: 0.022, spreadInc: 0.006, spreadRecover: 0.06, adsSpreadMul: 0.4,
    kick: 0.016, vmKick: 1.2, adsFov: 60, adsSpeed: 13, tracer: [1.2, 4.5, 2.2], tracerW: 0.016, flashSize: 0.12, sound: 'needle',
    rlPos: [-0.03, 0.05, 0.03], rlRot: [26, 10, -28], toMag: null, magDrop: 0.24 },
];
export const weaponDef = (id: string) => WEAPONS.find(w => w.id === id)!;
