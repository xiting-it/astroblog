import * as THREE from 'three';
import { ATLAS_BASE_HEIGHT, ATLAS_BASE_WIDTH } from './atlas';
import { DISK_FRAGMENT_SHADER, DISK_VERTEX_SHADER } from './shaders';

/**
 * Fullscreen ray-marched gravitational-lensing accretion disk composed purely of formula ink.
 */
export function createAccretionDisk(
  lowPower: boolean,
  timeUniform: { value: number },
  atlasTexture: THREE.CanvasTexture,
): THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial> {
  const image = atlasTexture.image as { width?: number; height?: number } | undefined;
  const material = new THREE.ShaderMaterial({
    vertexShader: DISK_VERTEX_SHADER,
    fragmentShader: DISK_FRAGMENT_SHADER,
    defines: {
      TRACE_STEPS: lowPower ? 112 : 144,
      ATLAS_W: Number(image?.width || ATLAS_BASE_WIDTH).toFixed(1),
      ATLAS_H: Number(image?.height || ATLAS_BASE_HEIGHT).toFixed(1),
    },
    uniforms: {
      uEye: { value: new THREE.Vector3() },
      uRight: { value: new THREE.Vector3() },
      uUp: { value: new THREE.Vector3() },
      uForward: { value: new THREE.Vector3() },
      uAspect: { value: 1 },
      uTanFov: { value: 0.5 },
      uTime: timeUniform,
      uAtlas: { value: atlasTexture },
      uPulse: { value: 0 },
      uPointer: { value: new THREE.Vector2() },
      uPointerActive: { value: 0 },
      uClickPointer: { value: new THREE.Vector2() },
      uClickAge: { value: 100 },
      uInteraction: { value: 1 },
      uPixelHeight: { value: 1080 },
      uPortalCharge: { value: 0 },
      uPortalDive: { value: 0 },
    },
    transparent: true,
    depthTest: false,
    depthWrite: false,
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
  });

  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  mesh.frustumCulled = false;
  mesh.renderOrder = -1;
  return mesh;
}
