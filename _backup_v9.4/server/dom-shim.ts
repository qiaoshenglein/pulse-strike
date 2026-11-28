// 服务器上的「假浏览器」：只够游戏模块导入和运行时不报错，不做任何显示
// 游戏代码里碰 DOM 的地方几乎都是 HUD / 菜单（$('xx').style…、classList、textContent），服务器上这些写进假元素就丢掉
// 少数会被游戏逻辑读回来的值（例如任务失败时写进 #overSub 的文字，自动测试员靠它判断失败）会被保留：同一个 id 永远是同一个假元素
// 必须在任何游戏模块之前导入（server/boot.ts 第一行）
/* eslint-disable @typescript-eslint/no-explicit-any */
const G = globalThis as any;
const NOOP = () => undefined;
/** 没定义过的属性：返回空函数（调用不报错）；then 必须是 undefined，否则 await 一个假元素会永远卡住 */
const SKIP = new Set<string | symbol>(['then', 'toJSON', Symbol.toPrimitive, Symbol.iterator, Symbol.asyncIterator]);
function lenient<T extends object>(target: T): T {
  return new Proxy(target, {
    get(t: any, k) { if (k in t) return t[k]; if (SKIP.has(k) || typeof k === 'symbol') return undefined; return NOOP; },
    set(t: any, k, v) { t[k] = v; return true; },
  });
}

function makeStyle() {
  const s: any = {};
  s.setProperty = (k: string, v: string) => { s[k] = v; };
  s.removeProperty = (k: string) => { delete s[k]; };
  s.getPropertyValue = (k: string) => s[k] ?? '';
  return s;
}
function makeClassList() {
  const set = new Set<string>();
  return {
    add: (...c: string[]) => c.forEach(x => set.add(x)), remove: (...c: string[]) => c.forEach(x => set.delete(x)),
    toggle: (c: string, force?: boolean) => { const on = force === undefined ? !set.has(c) : !!force; if (on) set.add(c); else set.delete(c); return on; },
    contains: (c: string) => set.has(c), get length() { return set.size; }, toString: () => [...set].join(' '),
  };
}
/** 2D 画布上下文：所有绘图调用都是空操作；createImageData / getImageData 返回真正的像素数组（程序化贴图会往里写） */
function make2d(canvas: any) {
  const img = (w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(Math.max(0, w * h * 4)) });
  return lenient({
    canvas, fillStyle: '#000', strokeStyle: '#000', lineWidth: 1, font: '10px sans-serif', textAlign: 'start', textBaseline: 'alphabetic', globalAlpha: 1, globalCompositeOperation: 'source-over',
    createImageData: (w: any, h?: number) => typeof w === 'object' ? img(w.width, w.height) : img(w, h!),
    getImageData: (_x: number, _y: number, w: number, h: number) => img(w, h),
    createLinearGradient: () => ({ addColorStop: NOOP }), createRadialGradient: () => ({ addColorStop: NOOP }), createConicGradient: () => ({ addColorStop: NOOP }),
    createPattern: () => ({}), measureText: (s: string) => ({ width: String(s).length * 6 }),
    getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
  });
}

class FakeEl {
  tagName: string; nodeName: string; id = ''; className = '';
  style = makeStyle(); classList = makeClassList(); dataset: Record<string, string> = {};
  children: any[] = []; childNodes: any[] = this.children; parentNode: any = null; parentElement: any = null;
  textContent = ''; innerHTML = ''; innerText = ''; value = ''; title = ''; hidden = false;
  width = 300; height = 150; clientWidth = 1280; clientHeight = 720; offsetWidth = 0; offsetHeight = 0; scrollTop = 0;
  private _attrs: Record<string, string> = {}; private _ctx: any = null; private _first: any = null;
  constructor(tag = 'div') { this.tagName = tag.toUpperCase(); this.nodeName = this.tagName; if (this.tagName === 'CANVAS') { this.width = 1280; this.height = 720; } }
  getContext(type: string) { return type === '2d' ? (this._ctx ||= make2d(this)) : null; }
  appendChild(c: any) { this.children.push(c); if (c && typeof c === 'object') { c.parentNode = this; c.parentElement = this; } return c; }
  append(...cs: any[]) { cs.forEach(c => this.appendChild(c)); }
  prepend(c: any) { this.children.unshift(c); if (c && typeof c === 'object') c.parentNode = this; return c; }
  insertBefore(c: any) { return this.prepend(c); }
  removeChild(c: any) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); return c; }
  remove() { this.parentNode?.removeChild?.(this); this.parentNode = null; }
  replaceChildren(...cs: any[]) { this.children.length = 0; cs.forEach(c => this.appendChild(c)); }
  get firstElementChild() { return this.children[0] ?? (this._first ||= el('div')); }
  get firstChild() { return this.children[0] ?? null; }
  get lastElementChild() { return this.children[this.children.length - 1] ?? null; }
  get isConnected() { return true; }
  querySelector(_s: string) { return el('div'); }
  querySelectorAll(_s: string) { return [] as any[]; }
  getElementsByTagName() { return [] as any[]; }
  closest() { return null; }
  contains() { return false; }
  setAttribute(k: string, v: string) { this._attrs[k] = String(v); }
  getAttribute(k: string) { return this._attrs[k] ?? null; }
  hasAttribute(k: string) { return k in this._attrs; }
  removeAttribute(k: string) { delete this._attrs[k]; }
  addEventListener() { /* 空 */ } removeEventListener() { /* 空 */ } dispatchEvent() { return true; }
  getBoundingClientRect() { return { x: 0, y: 0, left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
  focus() { /* 空 */ } blur() { /* 空 */ } click() { /* 空 */ }
  requestPointerLock() { return Promise.resolve(); } requestFullscreen() { return Promise.resolve(); }
  toDataURL() { return 'data:,'; }
}
const el = (tag = 'div') => lenient(new FakeEl(tag)) as any;

const byId = new Map<string, any>();
const body = el('body'), html = el('html'), head = el('head');
const document: any = lenient({
  body, documentElement: html, head, readyState: 'complete', visibilityState: 'visible', hidden: false,
  pointerLockElement: null, fullscreenElement: null, activeElement: body, title: 'PULSE STRIKE (server)',
  getElementById: (id: string) => { let e = byId.get(id); if (!e) { e = el('div'); e.id = id; byId.set(id, e); } return e; },
  createElement: (tag: string) => el(tag), createElementNS: (_ns: string, tag: string) => el(tag),
  createTextNode: (s: string) => ({ textContent: s }), createDocumentFragment: () => el('fragment'),
  querySelector: (_s: string) => el('div'), querySelectorAll: (_s: string) => [] as any[], getElementsByTagName: () => [] as any[],
  addEventListener: NOOP, removeEventListener: NOOP, dispatchEvent: () => true,
  exitPointerLock: NOOP, exitFullscreen: () => Promise.resolve(), hasFocus: () => true,
});

function memStorage() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.has(k) ? m.get(k)! : null, setItem: (k: string, v: string) => { m.set(k, String(v)); }, removeItem: (k: string) => { m.delete(k); }, clear: () => m.clear(), key: (i: number) => [...m.keys()][i] ?? null, get length() { return m.size; } };
}
const def = (k: string, v: unknown) => { try { Object.defineProperty(G, k, { value: v, configurable: true, writable: true }); } catch { /* 只读的就算了 */ } };

def('window', G);
def('document', document);
def('localStorage', memStorage());
def('sessionStorage', memStorage());
def('innerWidth', 1280); def('innerHeight', 720); def('devicePixelRatio', 1);
def('addEventListener', NOOP); def('removeEventListener', NOOP);
if (typeof G.dispatchEvent !== 'function') def('dispatchEvent', () => true);
def('matchMedia', () => ({ matches: false, media: '', addEventListener: NOOP, removeEventListener: NOOP, addListener: NOOP, removeListener: NOOP }));
// 动画帧：不按真实时间触发，由服务器主循环每跑完一帧调用 flushFrame()（自动测试员每帧检查一次，和浏览器里一样）
const rafQueue: { id: number; cb: (t: number) => void }[] = []; let rafId = 0;
def('requestAnimationFrame', (cb: (t: number) => void) => { rafQueue.push({ id: ++rafId, cb }); return rafId; });
def('cancelAnimationFrame', (id: number) => { const i = rafQueue.findIndex(r => r.id === id); if (i >= 0) rafQueue.splice(i, 1); });
/** 执行这一帧排队的动画帧回调 */
export function flushFrame() { const q = rafQueue.splice(0); for (const r of q) r.cb(performance.now()); return q.length; }
def('getComputedStyle', () => ({ getPropertyValue: () => '' }));
def('screen', { width: 1280, height: 720, orientation: { lock: () => Promise.reject(new Error('server')), type: 'landscape-primary' } });
def('location', { href: 'http://server/', search: '', hash: '', host: 'server', hostname: 'server', origin: 'http://server', pathname: '/', protocol: 'http:', reload: NOOP });
def('history', { pushState: NOOP, replaceState: NOOP });
def('Image', class { width = 0; height = 0; src = ''; onload: any = null; addEventListener() { /* 空 */ } });
def('HTMLElement', FakeEl); def('HTMLCanvasElement', FakeEl); def('HTMLImageElement', FakeEl);
if (!G.navigator) def('navigator', { userAgent: 'node', maxTouchPoints: 0, language: 'zh-CN', languages: ['zh-CN'] });
export const shim = { document, byId };
