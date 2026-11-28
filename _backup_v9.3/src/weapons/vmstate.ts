// 持枪动画的可变状态（单独成模块，避免武器系统与持枪动画互相引用）
export const vm = {
  roll: 0, rollV: 0, heat: 0, sx: 0, sy: 0, bobT: 0, bobAmt: 0,
  recoil: 0, recoilV: 0, recoilR: 0, recoilRV: 0,
  ads: 0, land: 0, landV: 0, flashT: 0, raise: 1, strafe: 0, t: 0,
  scoped: false,
};
export function resetVm() { Object.assign(vm, { recoil: 0, recoilV: 0, recoilR: 0, recoilRV: 0, roll: 0, rollV: 0, heat: 0, ads: 0, raise: 1, scoped: false }); }
