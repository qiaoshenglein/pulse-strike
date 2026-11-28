// 服务器版 core/audio.ts：不出声，每次播放记成一个音效事件（以后发给附近的客户端播放）
import { netEvents } from '../../src/net/events';
export const Sfx = {
  ctx: null as any, master: null as any, comp: null as any, noise: null as any,
  init() { /* 服务器没有声音 */ },
  out() { return null as any; }, nz() { /* 空 */ }, tn() { /* 空 */ },
  play(name: string, pan = 0, vol = 1) { netEvents.push('sfx', { name, pan, vol }); },
};
