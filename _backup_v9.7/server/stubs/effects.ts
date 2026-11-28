// 服务器版 fx/effects.ts：没有粒子、曳光、弹孔；每次调用记成一个特效事件。导出的名字和真文件一一对应
import * as THREE from 'three';
import { netEvents } from '../../src/net/events';
const v = (p: any) => p ? [Math.round(p.x * 100) / 100, Math.round(p.y * 100) / 100, Math.round(p.z * 100) / 100] : null;
export const PMAX = 1;
export const pPos = new Float32Array(3), pVel = new Float32Array(3), pCol = new Float32Array(4), pSize = new Float32Array(1), pLife = new Float32Array(1), pMax = new Float32Array(1), pS0 = new Float32Array(1), pS1 = new Float32Array(1), pBase = new Float32Array(3), pGrav = new Float32Array(1), pDrag = new Float32Array(1);
export const pGeo = new THREE.BufferGeometry();
export const pMat = { uniforms: { uScale: { value: 500 } } } as any;
export const points = new THREE.Object3D();
export function emit(_pos: any, _vel: any, _life: number, _s0: number, _s1: number, _col: number[], _grav = 0, _drag = 0) { netEvents.push('emit'); }
export function sparks(p: any, _n: any, _col: number[], _count = 10, _speed = 6) { netEvents.push('sparks', v(p)); }
export function explosion(p: any) { netEvents.push('explosion', v(p)); }
export function burst(p: any, ..._rest: any[]) { netEvents.push('burst', v(p)); }
export function updateParticles(_dt: number) { /* 空 */ }
export const tracerGeo = new THREE.BufferGeometry();
export const tracers: any[] = [];
export function tracer(a: any, b: any, _col: number[], _width = 0.022, _life = 0.07) { netEvents.push('tracer', [v(a), v(b)]); }
export const holeMat = null as any, holeGeo = null as any;
export const DECALS = 0;
export const decalMesh = new THREE.Object3D();
export const _dObj = new THREE.Object3D();
export function clearDecals() { /* 空 */ }
export function decal(p: any, _n: any) { netEvents.push('decal', v(p)); }
export function updateTracers(_dt: number) { /* 空 */ }
