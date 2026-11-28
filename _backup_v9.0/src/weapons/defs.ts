// 武器数据：4 把武器的全部手感参数都在这里，改数值不需要动逻辑代码
export type WeaponKind = 'hitscan' | 'pellets' | 'rail';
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
];
