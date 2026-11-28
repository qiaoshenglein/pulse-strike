// 地图通用装饰：云层、降雪粒子、远山、文字标牌、动态物体注册
import * as THREE from 'three';
import { V3, rand, mat4, DEG } from '../../core/util';
import { camera, renderer } from '../../core/render';
import { IS_TOUCH } from '../../core/env';
import { cloudTex } from '../textures';
import { textTex } from '../materials2';
import { levelRoot, pushGeo } from '../level';

/** 云：大尺寸精灵，缓慢漂移；tint 给云上色（黄昏偏橙、夜晚偏蓝） */
export function addClouds(count: number, tint = 0xffffff, opacity = 0.9, yMin = 70, yMax = 130) {
  const ct = cloudTex(); const list: THREE.Sprite[] = [];
  for (let i = 0; i < count; i++) {
    const sm = new THREE.SpriteMaterial({ map: ct, color: tint, transparent: true, depthWrite: false, fog: false, opacity: opacity * (0.85 + rand() * 0.15) }); sm.userData.disposable = true;
    const s = new THREE.Sprite(sm);
    const a = rand() * Math.PI * 2, r = 220 + rand() * 180;
    s.position.set(Math.cos(a) * r, yMin + rand() * (yMax - yMin), Math.sin(a) * r); const sc = 90 + rand() * 90; s.scale.set(sc, sc / 2, 1);
    levelRoot.add(s); list.push(s);
  }
  return (dt: number) => { for (const c of list) { c.position.x += dt * 1.5; if (c.position.x > 420) c.position.x = -420; } };
}

/** 远山：一圈低多边形锥体 */
export function farMountains(n: number, r0: number, r1: number, mat, hMin = 40, hMax = 85, rMin = 60, rMax = 110, seedOff = 0.3) {
  for (let i = 0; i < n; i++) {
    const a = i / n * Math.PI * 2 + seedOff, r = r0 + rand() * (r1 - r0), h = hMin + rand() * (hMax - hMin);
    pushGeo(new THREE.ConeGeometry(rMin + rand() * (rMax - rMin), h, 7), mat, mat4([Math.cos(a) * r, h / 2 - 4, Math.sin(a) * r], [0, rand() * 90, 0]));
  }
}

/** 文字标牌（独立网格，不进合并桶） */
export function sign(text: string, x: number, y: number, z: number, w: number, h: number, yawDeg = 0, fg = '#ffffff', bg = 'rgba(0,0,0,0)', emissive = false) {
  const tex = textTex(text, fg, bg, 512, Math.round(512 * h / w), `bold ${Math.round(512 * h / w * 0.72)}px Rajdhani, "Microsoft YaHei", sans-serif`);
  const mat = emissive ? new THREE.MeshBasicMaterial({ map: tex, transparent: true, color: new THREE.Color(1.6, 1.6, 1.6) })
                       : new THREE.MeshStandardMaterial({ map: tex, transparent: true, roughness: 0.7 });
  mat.userData.disposable = true; mat.userData.disposeMap = true;   // 标牌的材质与文字贴图都是独占的：卸载时一起释放
  const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
  m.position.set(x, y, z); m.rotation.y = yawDeg * DEG; levelRoot.add(m);
  return m;
}

/** 降雪：一个跟随相机循环的粒子盒（单次绘制，顶点着色器里完成下落与回绕） */
export function snowfall(count = IS_TOUCH ? 1200 : 2600, box = 46, color = 0xffffff) {
  const pos = new Float32Array(count * 3), spd = new Float32Array(count);
  for (let i = 0; i < count; i++) { pos[i * 3] = rand() * box; pos[i * 3 + 1] = rand() * box * 0.5; pos[i * 3 + 2] = rand() * box; spd[i] = 0.6 + rand() * 0.9; }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('aSpeed', new THREE.BufferAttribute(spd, 1));
  const mat = new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uCam: { value: new V3() }, uBox: { value: new V3(box, box * 0.5, box) }, uScale: { value: 500 }, uColor: { value: new THREE.Color(color) } },
    transparent: true, depthWrite: false,
    vertexShader: `attribute float aSpeed; uniform float uTime, uScale; uniform vec3 uCam, uBox; varying float vA;
      void main(){
        vec3 p = position;
        p.y -= uTime * aSpeed * 1.6;
        p.x += uTime * 0.9 + sin(uTime * 0.8 + position.y * 0.7) * 0.5;
        p.z += cos(uTime * 0.6 + position.x * 0.5) * 0.4;
        vec3 rel = mod(p - uCam + uBox * 0.5, uBox) - uBox * 0.5;
        vec3 wp = uCam + rel;
        vec4 mv = viewMatrix * vec4(wp, 1.0);
        vA = 1.0 - smoothstep(uBox.x * 0.32, uBox.x * 0.5, length(rel.xz));
        gl_PointSize = (0.05 + aSpeed * 0.03) * uScale / max(-mv.z, 0.2);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `uniform vec3 uColor; varying float vA;
      void main(){ vec2 d = gl_PointCoord - 0.5; float r = dot(d, d) * 4.0; if (r > 1.0) discard; gl_FragColor = vec4(uColor, (1.0 - r) * 0.85 * vA); }`,
  });
  const pts = new THREE.Points(g, mat); pts.frustumCulled = false; pts.renderOrder = 5; levelRoot.add(pts);
  return (now: number) => {
    mat.uniforms.uTime.value = now * 0.001; mat.uniforms.uCam.value.copy(camera.position);
    mat.uniforms.uScale.value = renderer.domElement.height / (2 * Math.tan(camera.fov * DEG / 2));
  };
}
