// 服务器版 core/render.ts：没有 WebGL。场景、相机、灯光、天空都是真的 three.js 对象（游戏逻辑会读它们的位置、朝向），
// 只是永远不画出来；渲染器是假的（只有尺寸和几个空函数）。导出的名字和真文件一一对应
import * as THREE from 'three';
import { V3 } from '../../src/core/util';
import { settings, type QualityName } from '../../src/core/env';
import MODELS from '../../src/data/models.json';

const canvas = document.createElement('canvas'); canvas.width = 1280; canvas.height = 720;
export const renderer: any = {
  domElement: canvas, capabilities: { getMaxAnisotropy: () => 1, isWebGL2: true }, info: { autoReset: false, render: { calls: 0, triangles: 0 }, reset() { /* 空 */ } },
  shadowMap: { enabled: false, type: 0 }, debug: {}, toneMapping: 0, toneMappingExposure: 1,
  setSize() { /* 空 */ }, setPixelRatio() { /* 空 */ }, setClearColor() { /* 空 */ }, render() { /* 空 */ }, compile() { /* 空 */ }, dispose() { /* 空 */ },
};
export const MAX_ANISO = 1;
export const BASE_FOV = 72;
export const camera = new THREE.PerspectiveCamera(BASE_FOV, innerWidth / innerHeight, 0.05, 700);
camera.rotation.order = 'YXZ';
export const vmCam = new THREE.PerspectiveCamera((MODELS as any).vmFov, innerWidth / innerHeight, 0.01, 10);
export const scene = new THREE.Scene();
export const vmScene = new THREE.Scene();
scene.fog = new THREE.Fog(0xcfe3f7, 70, 340);
export const SUN_DIR = new V3(-0.5, 0.72, 0.42).normalize();
export const skyMat = new THREE.ShaderMaterial({
  uniforms: {
    sunDir: { value: SUN_DIR }, top: { value: new THREE.Color(0x2c78d4) }, hor: { value: new THREE.Color(0xd3e8fb) }, bot: { value: new THREE.Color(0xe6d9c4) },
    sunCol: { value: new THREE.Color(1.0, 0.86, 0.62) }, uAurora: { value: 0 }, uStars: { value: 0 }, uTime: { value: 0 },
  },
});
export const sky = new THREE.Mesh(new THREE.SphereGeometry(600, 8, 4), skyMat);
scene.add(sky);
export const hemi = new THREE.HemisphereLight(0xcfe4ff, 0x8a7458, 0.55); scene.add(hemi);
export const sun = new THREE.DirectionalLight(0xfff0dc, 3.1); scene.add(sun); scene.add(sun.target);
export const muzzleLight = new THREE.PointLight(0x7ff6ff, 0, 9, 2); scene.add(muzzleLight);
export const vmSun = new THREE.DirectionalLight(0xfff0dc, 2.6); vmScene.add(vmSun);
export const VM_KEY = new V3(-0.4, 0.9, 0.5).normalize();
vmSun.target.position.set(0.08, -0.1, -0.45); vmScene.add(vmSun.target);
export const vmFlash = new THREE.PointLight(0x7ff6ff, 0, 1.2, 2); vmScene.add(vmFlash);

export interface Atmosphere {
  skyTop: number; skyHor: number; skyBot: number; sunDir: number[]; sunColor: number; sunInt: number; sunGlow: number[];
  hemiSky: number; hemiGround: number; hemiInt: number; envGround: number; envInt: number;
  fog: number; fogNear: number; fogFar: number; exposure: number; bloom: number;
  aurora: number; stars: number; shadowSize: number; shadowFollow: boolean;
}
export const atmo = { cur: null as Atmosphere | null };
/** 只记下当前氛围、更新太阳方向（有的地图逻辑会读 SUN_DIR）；不生成环境贴图 */
export function applyAtmosphere(a: Atmosphere) { atmo.cur = a; SUN_DIR.set(a.sunDir[0], a.sunDir[1], a.sunDir[2]).normalize(); }
export function updateShadowFocus(_focus: THREE.Vector3, _force = false) { /* 服务器不画阴影 */ }
export function updateSky(timeSec: number) { skyMat.uniforms.uTime.value = timeSec; }
export const post = { composer: null as any, bloom: null as any, pr: 1, prMin: 0.5, prMax: 1 };
export function buildComposer() { /* 空 */ }
export function applyQuality(name: QualityName) { settings.quality = name; }
export function setPR(v: number) { post.pr = v; }
export function onResize() { /* 空 */ }
export const perf = { acc: 0, n: 0, t: 0, fps: 60 };
export function dynRes(_dt: number) { /* 空 */ }
export function renderFrame(_dt: number) { /* 空 */ }
