// 渲染：渲染器 / 世界相机与持枪相机 / 天空 / 环境光照 / 灯光 / 后处理 / 画质与动态分辨率
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { FXAAPass } from 'three/addons/postprocessing/FXAAPass.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { $, V3 } from './util';
import { IS_TOUCH, QUALITY, settings, type QualityName } from './env';
import { game, hooks } from '../game/state';
import MODELS from '../data/models.json';

const report = (msg: string) => (window as any).__report?.(msg);

function createRenderer() {
  try { return new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance', stencil: false }); }
  catch (err) { (globalThis as any).__boot?.fail('无法创建 WebGL 2 上下文：请更新浏览器或开启硬件加速'); throw err; }
}
export const renderer = createRenderer();
// 着色器编译失败：显示错误，并自动切到低画质（关闭 Bloom）重试一次
let shaderErrors = 0;
renderer.debug.onShaderError = (gl, program, vs, fs) => {
  shaderErrors++;
  const log = (gl.getShaderInfoLog(fs) || '') + (gl.getShaderInfoLog(vs) || '') + (gl.getProgramInfoLog(program) || '');
  console.error('Shader error', log);
  report('着色器编译失败：' + log.slice(0, 220));
  if (shaderErrors === 1 && settings.quality !== 'low') setTimeout(() => applyQuality('low'), 0);
};
renderer.domElement.addEventListener('webglcontextlost', (e) => {
  e.preventDefault(); report('WebGL 上下文丢失（显存不足或驱动重置），请降低画质后刷新');
  if (game.mode === 'play') hooks.pause();
});
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.NeutralToneMapping;   // 比 ACES 更少压暗白漆、更少让橙/青发灰
renderer.toneMappingExposure = 1.05;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.setClearColor(0xcfe6ff);
renderer.info.autoReset = false;   // 后处理一帧会调用多次 render，手动清零才能统计整帧绘制调用
$('app').appendChild(renderer.domElement);
export const MAX_ANISO = renderer.capabilities.getMaxAnisotropy();

export const BASE_FOV = 72;
export const camera = new THREE.PerspectiveCamera(BASE_FOV, innerWidth / innerHeight, 0.05, 700);
camera.rotation.order = 'YXZ';
export const vmCam = new THREE.PerspectiveCamera(MODELS.vmFov, innerWidth / innerHeight, 0.01, 10);   // 持枪视图独立相机
export const scene = new THREE.Scene();
export const vmScene = new THREE.Scene();
scene.fog = new THREE.Fog(0xcfe3f7, 70, 340);

// ---------- 天空（渐变 + 太阳 + 可选星空与极光）----------
export const SUN_DIR = new V3(-0.5, 0.72, 0.42).normalize();
export const skyMat = new THREE.ShaderMaterial({
  side: THREE.BackSide, depthWrite: false, fog: false,
  uniforms: {
    sunDir: { value: SUN_DIR }, top: { value: new THREE.Color(0x2c78d4) }, hor: { value: new THREE.Color(0xd3e8fb) }, bot: { value: new THREE.Color(0xe6d9c4) },
    sunCol: { value: new THREE.Color(1.0, 0.86, 0.62) }, uAurora: { value: 0 }, uStars: { value: 0 }, uTime: { value: 0 },
  },
  vertexShader: `varying vec3 vDir; void main(){ vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
  fragmentShader: `uniform vec3 sunDir, top, hor, bot, sunCol; uniform float uAurora, uStars, uTime; varying vec3 vDir;
    float hash3(vec3 p){ p = fract(p * 0.3183099 + vec3(0.1, 0.2, 0.3)); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
    void main(){ vec3 d = normalize(vDir); float h = d.y;
      vec3 c = h > 0.0 ? mix(hor, top, pow(clamp(h, 0.0, 1.0), 0.5)) : mix(hor, bot, clamp(-h * 5.0, 0.0, 1.0));
      float s = max(dot(d, sunDir), 0.0);
      c += sunCol * (pow(s, 900.0) * 30.0 + pow(s, 10.0) * 0.28 + pow(s, 3.0) * 0.1);
      if (uStars > 0.0 && h > 0.0) {
        float st = hash3(floor(d * 420.0));
        float tw = 0.55 + 0.45 * sin(uTime * 2.7 + st * 61.0);
        c += vec3(0.85, 0.9, 1.0) * step(0.9972, st) * tw * uStars * smoothstep(0.02, 0.3, h);
      }
      if (uAurora > 0.0 && h > 0.04) {
        vec2 p = d.xz / (h + 0.22);
        float band = 0.0;
        for (int i = 0; i < 3; i++) {
          float fi = float(i);
          float w = sin(p.x * (0.9 + fi * 0.45) + uTime * (0.07 + fi * 0.03) + fi * 2.1) * 0.55 + sin(p.x * 2.3 - uTime * 0.11 + fi * 1.7) * 0.22;
          float y = p.y + w - 0.6 + fi * 0.5;
          band += exp(-y * y * 9.0) * (0.55 + 0.45 * sin(p.x * 7.0 + uTime * 0.6 + fi * 3.0));
        }
        float fade = smoothstep(0.04, 0.3, h) * (1.0 - smoothstep(0.7, 0.98, h));
        vec3 ac = mix(vec3(0.12, 1.0, 0.55), vec3(0.55, 0.35, 1.0), clamp(h * 1.5, 0.0, 1.0));
        c += ac * band * fade * uAurora * 0.55;
      }
      gl_FragColor = vec4(c, 1.0);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }`,
});
export const sky = new THREE.Mesh(new THREE.SphereGeometry(600, 40, 20), skyMat);
sky.frustumCulled = false; sky.renderOrder = -10;
scene.add(sky);

// ---------- 环境光照（IBL）：由当前天空生成；持枪层用 RoomEnvironment 做棚拍式反射 ----------
let envTex: THREE.Texture | null = null;
const envGround = new THREE.Mesh(new THREE.CircleGeometry(300, 32), new THREE.MeshBasicMaterial({ color: 0x9a8668 }));
envGround.rotation.x = -Math.PI / 2; envGround.position.y = -4;
function rebuildEnvironment(groundColor: number) {
  const pm = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();
  envScene.add(new THREE.Mesh(new THREE.SphereGeometry(600, 32, 16), skyMat));
  (envGround.material as THREE.MeshBasicMaterial).color.setHex(groundColor); envScene.add(envGround);
  const t = pm.fromScene(envScene, 0.03, 0.1, 1000).texture;
  if (envTex) envTex.dispose(); envTex = t; scene.environment = t;
  if (!vmScene.environment) vmScene.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture;
  vmScene.environmentIntensity = 0.6;
  pm.dispose();
}

// ---------- 灯光 ----------
export const hemi = new THREE.HemisphereLight(0xcfe4ff, 0x8a7458, 0.55); scene.add(hemi);
export const sun = new THREE.DirectionalLight(0xfff0dc, 3.1);
sun.position.copy(SUN_DIR).multiplyScalar(90);
sun.castShadow = true;
Object.assign(sun.shadow.camera, { left: -36, right: 36, top: 36, bottom: -36, near: 1, far: 320 });
sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.035;
scene.add(sun); scene.add(sun.target);
export const muzzleLight = new THREE.PointLight(0x7ff6ff, 0, 9, 2); scene.add(muzzleLight);

export const vmSun = new THREE.DirectionalLight(0xfff0dc, 2.6); vmScene.add(vmSun);
export const VM_KEY = new V3(-0.4, 0.9, 0.5).normalize();   // 固定在相机空间的主光方向（背对太阳也不会全黑）
vmSun.target.position.set(0.08, -0.1, -0.45); vmScene.add(vmSun.target);
vmSun.castShadow = true;
Object.assign(vmSun.shadow.camera, { left: -0.6, right: 0.6, top: 0.6, bottom: -0.6, near: 0.01, far: 3 });
vmSun.shadow.mapSize.set(1024, 1024); vmSun.shadow.bias = -0.0002; vmSun.shadow.normalBias = 0.002;
const vmRim = new THREE.DirectionalLight(0x9cc8ff, 1.1); vmRim.position.set(0.8, 0.2, -0.6); vmScene.add(vmRim);
vmScene.add(new THREE.HemisphereLight(0xd6e8ff, 0x6b5a46, 0.45));
export const vmFlash = new THREE.PointLight(0x7ff6ff, 0, 1.2, 2); vmScene.add(vmFlash);

// ---------- 地图氛围 ----------
export interface Atmosphere {
  skyTop: number; skyHor: number; skyBot: number; sunDir: number[]; sunColor: number; sunInt: number; sunGlow: number[];
  hemiSky: number; hemiGround: number; hemiInt: number; envGround: number; envInt: number;
  fog: number; fogNear: number; fogFar: number; exposure: number; bloom: number;
  aurora: number; stars: number;
  shadowSize: number; shadowFollow: boolean;   // 阴影范围（半边长）；大地图阴影跟随玩家
}
export const atmo = { cur: null as Atmosphere | null };
export function applyAtmosphere(a: Atmosphere) {
  atmo.cur = a;
  const U = skyMat.uniforms;
  U.top.value.setHex(a.skyTop); U.hor.value.setHex(a.skyHor); U.bot.value.setHex(a.skyBot);
  U.sunCol.value.setRGB(a.sunGlow[0], a.sunGlow[1], a.sunGlow[2]); U.uAurora.value = a.aurora; U.uStars.value = a.stars;
  SUN_DIR.set(a.sunDir[0], a.sunDir[1], a.sunDir[2]).normalize();
  sun.color.setHex(a.sunColor); sun.intensity = a.sunInt;
  vmSun.color.setHex(a.sunColor).lerp(new THREE.Color(0xffffff), 0.55);
  hemi.color.setHex(a.hemiSky); hemi.groundColor.setHex(a.hemiGround); hemi.intensity = a.hemiInt;
  const fog = scene.fog as THREE.Fog; fog.color.setHex(a.fog); fog.near = a.fogNear; fog.far = IS_TOUCH ? a.fogFar * 0.85 : a.fogFar;
  renderer.setClearColor(a.fog); renderer.toneMappingExposure = a.exposure;
  const S = a.shadowSize, cam = sun.shadow.camera;
  cam.left = -S; cam.right = S; cam.top = S; cam.bottom = -S; cam.near = 1; cam.far = 320; cam.updateProjectionMatrix();
  sun.shadow.normalBias = 0.035 * S / 36;
  rebuildEnvironment(a.envGround); scene.environmentIntensity = a.envInt;
  updateShadowFocus(new V3(0, 0, 0), true);
  if (post.composer) buildComposer();
}
/** 阴影相机对准焦点（按阴影贴图像素对齐，减少移动时的阴影闪烁） */
const _sf = new V3();
export function updateShadowFocus(focus: THREE.Vector3, force = false) {
  const a = atmo.cur; if (!a || (!a.shadowFollow && !force)) return;
  const texel = (a.shadowSize * 2) / sun.shadow.mapSize.x;
  if (a.shadowFollow) _sf.set(Math.round(focus.x / texel) * texel, 0, Math.round(focus.z / texel) * texel); else _sf.set(0, 0, 0);
  sun.target.position.copy(_sf); sun.position.copy(_sf).addScaledVector(SUN_DIR, 150);
}
export function updateSky(timeSec: number) { skyMat.uniforms.uTime.value = timeSec; }

// ---------- 后处理（MSAA + Bloom + 色调映射）----------
export const post = { composer: null as any as EffectComposer, bloom: null as UnrealBloomPass | null, pr: 1, prMin: 0.5, prMax: 1 };
export function buildComposer() {
  const q = QUALITY[settings.quality];
  if (post.composer) { post.composer.renderTarget1.dispose(); post.composer.renderTarget2.dispose(); }
  const rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: q.msaa });
  const composer = new EffectComposer(renderer, rt);
  composer.setPixelRatio(post.pr); composer.setSize(innerWidth, innerHeight);
  composer.addPass(new RenderPass(scene, camera));
  const vp = new RenderPass(vmScene, vmCam); vp.clear = false; vp.clearDepth = true; composer.addPass(vp);   // 持枪层：清深度后叠加，永不穿模
  post.bloom = null;
  if (q.bloom) { post.bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), atmo.cur ? atmo.cur.bloom : 0.42, 0.38, 1.5); composer.addPass(post.bloom); }
  composer.addPass(new OutputPass());
  if (!q.msaa) composer.addPass(new FXAAPass());   // 低画质无 MSAA 时用 FXAA 抑制细零件闪烁
  post.composer = composer;
}
export function applyQuality(name: QualityName) {
  settings.quality = name; const q = QUALITY[name];
  post.pr = Math.min(devicePixelRatio, q.pr); post.prMax = Math.min(devicePixelRatio, q.prMax); post.prMin = Math.max(0.5, q.pr * 0.6);
  renderer.setPixelRatio(post.pr);
  sun.shadow.mapSize.set(q.shadow, q.shadow);
  if (sun.shadow.map) { sun.shadow.map.dispose(); (sun.shadow as any).map = null; }
  vmSun.castShadow = name !== 'low';   // 低画质关闭持枪层阴影
  buildComposer();
  document.querySelectorAll<HTMLElement>('[data-q]').forEach(b => b.classList.toggle('on', b.dataset.q === name));
}
export function setPR(v: number) { post.pr = v; renderer.setPixelRatio(v); post.composer.setPixelRatio(v); }
export function onResize() {
  renderer.setSize(innerWidth, innerHeight);
  camera.aspect = vmCam.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); vmCam.updateProjectionMatrix();
  post.composer.setSize(innerWidth, innerHeight);
}
addEventListener('resize', onResize);

// 动态分辨率：持续掉帧就降渲染倍率，余量充足再逐步回升
export const perf = { acc: 0, n: 0, t: 0, fps: 60 };
export function dynRes(dt: number) {
  perf.acc += dt; perf.n++; perf.t += dt;
  if (perf.t < 1) return;
  perf.fps = perf.n / perf.acc; perf.acc = 0; perf.n = 0; perf.t = 0;
  const low = IS_TOUCH ? 38 : 52, high = IS_TOUCH ? 55 : 58;
  if (perf.fps < low && post.pr > post.prMin) setPR(Math.max(post.prMin, post.pr - 0.15));
  else if (perf.fps > high && post.pr < post.prMax) setPR(Math.min(post.prMax, post.pr + 0.05));
  $('stats').textContent = `${Math.round(perf.fps)} FPS · ${post.pr.toFixed(2)}x · 画质 ${QUALITY[settings.quality].label} · ${renderer.info.render.calls} DC`;
}
export function renderFrame(dt: number) { renderer.info.reset(); post.composer.render(dt); }
