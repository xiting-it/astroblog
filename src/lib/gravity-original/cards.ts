import * as THREE from 'three';
import { CARDS_FRAGMENT_SHADER, CARDS_VERTEX_SHADER } from './shaders';

export interface FormulaCardsHandle {
  mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  atlas: THREE.CanvasTexture;
}

/**
 * Instanced billboarded formula fragments spiraling along the 7 primary lanes into the black hole.
 */
export function createFormulaCards(
  instanceCount: number,
  timeUniform: { value: number },
  atlasTexture: THREE.CanvasTexture,
): FormulaCardsHandle {
  const basePlane = new THREE.PlaneGeometry(1, 1, 8, 1);
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.index = basePlane.index;
  geometry.attributes = basePlane.attributes;
  geometry.instanceCount = instanceCount;
  geometry.setAttribute(
    'aSeed',
    new THREE.InstancedBufferAttribute(
      Float32Array.from({ length: instanceCount }, (_, index) => index),
      1,
    ),
  );

  const material = new THREE.ShaderMaterial({
    vertexShader: CARDS_VERTEX_SHADER,
    fragmentShader: CARDS_FRAGMENT_SHADER,
    defines: {
      DURATION: (28).toFixed(1),
      FORMULA_COUNT: (48).toFixed(1),
      ATLAS_COLS: (4).toFixed(1),
      ATLAS_ROWS: (12).toFixed(1),
    },
    uniforms: {
      uTime: timeUniform,
      uHole: { value: new THREE.Vector3() },
      uRight: { value: new THREE.Vector3(1, 0, 0) },
      uUp: { value: new THREE.Vector3(0, 1, 0) },
      uAtlas: { value: atlasTexture },
      uPointer: { value: new THREE.Vector2(5, 5) },
      uClickPointer: { value: new THREE.Vector2() },
      uPointerActive: { value: 0 },
      uPulse: { value: 0 },
      uPixelHeight: { value: 1080 },
      uTanFov: { value: 0.4245 },
      uPortalCharge: { value: 0 },
      uPortalDive: { value: 0 },
    },
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
    forceSinglePass: true,
  });

  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;

  return { mesh, atlas: atlasTexture };
}
