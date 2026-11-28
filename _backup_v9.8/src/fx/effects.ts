// 特效：粒子（单次绘制）、曳光对象池、弹孔贴花（实例化渲染）
import * as THREE from 'three';
import { V3, rand, lerp } from '../core/util';
import { scene } from '../core/render';
import { IS_TOUCH } from '../core/env';
import { radialTex } from '../world/textures';

export const PMAX = IS_TOUCH ? 400 : 800;
export const pPos = new Float32Array(PMAX * 3), pCol = new Float32Array(PMAX * 4), pSize = new Float32Array(PMAX);
export const pVel = new Float32Array(PMAX * 3), pLife = new Float32Array(PMAX), pMax = new Float32Array(PMAX), pS0 = new Float32Array(PMAX), pS1 = new Float32Array(PMAX), pBase = new Float32Array(PMAX * 3), pGrav = new Float32Array(PMAX), pDrag = new Float32Array(PMAX);
export const pGeo = new THREE.BufferGeometry();
pGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3).setUsage(THREE.DynamicDrawUsage));
pGeo.setAttribute('aColor', new THREE.BufferAttribute(pCol, 4).setUsage(THREE.DynamicDrawUsage));
pGeo.setAttribute('aSize', new THREE.BufferAttribute(pSize, 1).setUsage(THREE.DynamicDrawUsage));
export const pMat = new THREE.ShaderMaterial({
  uniforms: { uScale: { value: 500 } }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  vertexShader: `attribute float aSize; attribute vec4 aColor; uniform float uScale; varying vec4 vC;
    void main(){ vC = aColor; vec4 mv = modelViewMatrix * vec4(position,1.0); gl_PointSize = aSize * uScale / max(-mv.z, 0.1); gl_Position = projectionMatrix * mv; }`,
  fragmentShader: `varying vec4 vC; void main(){ vec2 d = gl_PointCoord - 0.5; float r = dot(d,d)*4.0; if (r > 1.0) discard; float a = exp(-r*3.0)*(1.0-r)*vC.a; gl_FragColor = vec4(vC.rgb*a, a); }`
});
export const points = new THREE.Points(pGeo, pMat); points.frustumCulled = false; scene.add(points);
let pIdx = 0;
export function emit(pos, vel, life, s0, s1, col, grav = 0, drag = 0) {
  const i = pIdx; pIdx = (pIdx + 1) % PMAX;
  pPos[i * 3] = pos.x; pPos[i * 3 + 1] = pos.y; pPos[i * 3 + 2] = pos.z;
  pVel[i * 3] = vel.x; pVel[i * 3 + 1] = vel.y; pVel[i * 3 + 2] = vel.z;
  pLife[i] = life; pMax[i] = life; pS0[i] = s0; pS1[i] = s1; pGrav[i] = grav; pDrag[i] = drag;
  pBase[i * 3] = col[0]; pBase[i * 3 + 1] = col[1]; pBase[i * 3 + 2] = col[2];
}
const _v = new V3(), _v2 = new V3();
export function sparks(p, nIn, col, count = 10, speed = 6) {
  const n = nIn.clone();
  for (let k = 0; k < count; k++) {
    _v.set(rand() - 0.5, rand() - 0.5, rand() - 0.5).normalize().multiplyScalar(0.6).add(n).normalize().multiplyScalar(speed * (0.4 + rand()));
    emit(p, _v, 0.25 + rand() * 0.3, 0.035, 0.0, col, 14, 1.5);
  }
  emit(p, _v.set(0, 0, 0), 0.09, 0.35, 0.1, [col[0] * 0.6, col[1] * 0.6, col[2] * 0.6]);
}
export function explosion(p) {
  for (let k = 0; k < 26; k++) { _v.set(rand() - 0.5, rand() * 0.8, rand() - 0.5).normalize().multiplyScalar(2 + rand() * 4); emit(p, _v, 0.45 + rand() * 0.4, 0.9 + rand() * 0.6, 0.1, [6, 2.2, 0.6], -1, 3); }
  for (let k = 0; k < 40; k++) { _v.set(rand() - 0.5, rand() - 0.2, rand() - 0.5).normalize().multiplyScalar(8 + rand() * 10); emit(p, _v, 0.5 + rand() * 0.6, 0.06, 0.0, [8, 4, 1.2], 16, 1); }
  emit(p, _v.set(0, 0, 0), 0.18, 4.5, 2, [5, 3, 1.5]);
}
export function updateParticles(dt) {
  for (let i = 0; i < PMAX; i++) {
    if (pLife[i] <= 0) { pSize[i] = 0; continue; }
    pLife[i] -= dt; const t = 1 - Math.max(pLife[i], 0) / pMax[i];
    const dr = Math.exp(-pDrag[i] * dt);
    pVel[i * 3] *= dr; pVel[i * 3 + 1] = pVel[i * 3 + 1] * dr - pGrav[i] * dt; pVel[i * 3 + 2] *= dr;
    pPos[i * 3] += pVel[i * 3] * dt; pPos[i * 3 + 1] += pVel[i * 3 + 1] * dt; pPos[i * 3 + 2] += pVel[i * 3 + 2] * dt;
    if (pPos[i * 3 + 1] < 0.02 && pVel[i * 3 + 1] < 0) { pPos[i * 3 + 1] = 0.02; pVel[i * 3 + 1] *= -0.35; }
    pSize[i] = lerp(pS0[i], pS1[i], t);
    const a = 1 - t * t;
    pCol[i * 4] = pBase[i * 3]; pCol[i * 4 + 1] = pBase[i * 3 + 1]; pCol[i * 4 + 2] = pBase[i * 3 + 2]; pCol[i * 4 + 3] = a;
  }
  pGeo.attributes.position.needsUpdate = true; pGeo.attributes.aColor.needsUpdate = true; pGeo.attributes.aSize.needsUpdate = true;
}
// 曳光（对象池）
export const tracerGeo = new THREE.BoxGeometry(1, 1, 1); tracerGeo.translate(0, 0, 0.5);
export const tracers = Array.from({ length: 24 }, () => {
  const m = new THREE.Mesh(tracerGeo, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
  m.visible = false; m.frustumCulled = false; scene.add(m); return { m, life: 0, max: 0.07 };
});
let tracerIdx = 0;
export function tracer(a, b, col, width = 0.022, life = 0.07) {
  const t = tracers[tracerIdx]; tracerIdx = (tracerIdx + 1) % tracers.length; t.max = life;
  const len = a.distanceTo(b); t.m.position.copy(a); t.m.lookAt(b); t.m.scale.set(width, width, len);
  t.m.material.color.setRGB(col[0], col[1], col[2]); t.m.material.opacity = 1; t.m.visible = true; t.life = t.max;
}
// 弹孔贴花
export const holeMat = new THREE.MeshBasicMaterial({ map: radialTex([[0, 'rgba(10,12,16,0.95)'], [0.35, 'rgba(30,40,50,0.8)'], [0.55, 'rgba(60,200,230,0.35)'], [1, 'rgba(0,0,0,0)']], 64), transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4 });
export const holeGeo = new THREE.PlaneGeometry(0.16, 0.16);
export const DECALS = 80;
export const decalMesh = new THREE.InstancedMesh(holeGeo, holeMat, DECALS);   // 所有弹孔共用一次绘制
decalMesh.frustumCulled = false; decalMesh.renderOrder = 1; scene.add(decalMesh);
export const _dObj = new THREE.Object3D();
_dObj.scale.setScalar(0); _dObj.updateMatrix();
for (let i = 0; i < DECALS; i++) decalMesh.setMatrixAt(i, _dObj.matrix);
let decalIdx = 0;
/** 换地图时清掉所有弹孔 */
export function clearDecals() { for (let i = 0; i < DECALS; i++) decalMesh.setMatrixAt(i, _dObj0.matrix); decalMesh.instanceMatrix.needsUpdate = true; decalIdx = 0; }
const _dObj0 = new THREE.Object3D(); _dObj0.scale.setScalar(0); _dObj0.updateMatrix();
export function decal(p, n) {
  _dObj.position.copy(p).addScaledVector(n, 0.01); _dObj.lookAt(_v.copy(_dObj.position).add(n));
  _dObj.rotateZ(rand() * 6.28); _dObj.scale.setScalar(0.7 + rand() * 0.6); _dObj.updateMatrix();
  decalMesh.setMatrixAt(decalIdx, _dObj.matrix); decalIdx = (decalIdx + 1) % DECALS;
  decalMesh.instanceMatrix.needsUpdate = true;
}
export function updateTracers(dt: number) {
  for (const t of tracers) {
    if (t.life <= 0) continue;
    t.life -= dt; t.m.material.opacity = Math.max(0, t.life / t.max);
    if (t.life <= 0) t.m.visible = false;
  }
}
/** 球形冲击波粒子（炮台落地、盾牌碎裂等） */
export function burst(p, count: number, col: number[], speed: number, size: number, life = 0.6, grav = 0) {
  for (let k = 0; k < count; k++) {
    _v.set(rand() - 0.5, rand() - 0.5, rand() - 0.5).normalize().multiplyScalar(speed * (0.5 + rand() * 0.5));
    emit(p, _v, life * (0.6 + rand() * 0.6), size, 0, col, grav, 2);
  }
}
