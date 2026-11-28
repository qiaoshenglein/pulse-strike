// 场景材质（PBR）
import * as THREE from 'three';
import { TX, genWindow, genStripes } from './textures';

export const std = (o) => new THREE.MeshStandardMaterial(o);
export const NS = (s) => new THREE.Vector2(s, s);
export const M = {
  floor:   std({ map: TX.floor.map, normalMap: TX.floor.normal, normalScale: NS(0.9), roughness: 0.86 }),
  plasterA:std({ map: TX.plaster.map, normalMap: TX.plaster.normal, normalScale: NS(0.6), color: 0xfff1dc, roughness: 0.9 }),
  plasterB:std({ map: TX.plaster.map, normalMap: TX.plaster.normal, normalScale: NS(0.6), color: 0xf6c7a6, roughness: 0.9 }),
  plasterC:std({ map: TX.plaster.map, normalMap: TX.plaster.normal, normalScale: NS(0.6), color: 0xc6e2da, roughness: 0.9 }),
  stone:   std({ map: TX.blocks.map, normalMap: TX.blocks.normal, normalScale: NS(0.8), color: 0xf2eadc, roughness: 0.8 }),
  roof:    std({ map: TX.roof.map, normalMap: TX.roof.normal, normalScale: NS(1.0), roughness: 0.7 }),
  crate:   std({ map: TX.panel.map, normalMap: TX.panel.normal, normalScale: NS(0.9), color: 0x5d7388, metalness: 0.55, roughness: 0.42 }),
  orange:  std({ map: TX.panel.map, normalMap: TX.panel.normal, normalScale: NS(0.9), color: 0xff8a2a, metalness: 0.3, roughness: 0.45 }),
  darkMetal: std({ color: 0x2c333d, metalness: 0.7, roughness: 0.38 }),
  wood:    std({ color: 0x8a5a3a, roughness: 0.75 }),
  shutter: std({ color: 0x2f8f8a, roughness: 0.65 }),
  glass:   std({ map: genWindow(128), color: 0xffffff, metalness: 0.35, roughness: 0.12, envMapIntensity: 1.4 }),
  glowCy:  std({ color: 0x0a2a30, emissive: 0x58f3ff, emissiveIntensity: 3.2 }),
  glowOr:  std({ color: 0x301808, emissive: 0xffa040, emissiveIntensity: 2.6 }),
  lamp:    std({ color: 0xfff3d6, emissive: 0xffd99a, emissiveIntensity: 2.4 }),
  leaf:    std({ color: 0x6fb64c, roughness: 0.85, flatShading: true }),
  leaf2:   std({ color: 0x4f9a43, roughness: 0.85, flatShading: true }),
  trunk:   std({ color: 0x7a5236, roughness: 0.9 }),
  fabR:    std({ map: genStripes([235, 76, 60], [250, 245, 235]), roughness: 0.85, side: THREE.DoubleSide }),
  fabT:    std({ map: genStripes([40, 170, 170], [250, 245, 235]), roughness: 0.85, side: THREE.DoubleSide }),
  fabY:    std({ map: genStripes([250, 190, 50], [250, 245, 235]), roughness: 0.85, side: THREE.DoubleSide }),
  banner:  std({ color: 0xff8a1f, roughness: 0.8, side: THREE.DoubleSide }),
  heal:    std({ color: 0x103010, emissive: 0x9dff6a, emissiveIntensity: 3.0 }),
  far:     std({ color: 0x8fa9c0, roughness: 1, flatShading: true }),
};
