import * as THREE from 'three';
import {
  NEBULA_FRAGMENT_SHADER,
  NEBULA_VERTEX_SHADER,
  STARS_FRAGMENT_SHADER,
  STARS_VERTEX_SHADER,
} from './shaders';

export interface StarfieldBackdropHandle {
  group: THREE.Group;
  stars: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
  nebula: THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial>;
  update(camera: THREE.PerspectiveCamera, theta: number, elevation: number, dt: number): void;
}

/**
 * Seeded deep-space starfield (65k desktop / 24k compact) + 3D procedural nebula sphere
 * with smooth quaternion parallax following camera rotation.
 */
export function createStarfieldBackdrop(
  lowPower: boolean,
  timeUniform: { value: number },
  pixelRatio: number,
): StarfieldBackdropHandle {
  const group = new THREE.Group();

  let seed = 90125;
  const nextRand = (): number => {
    seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
    return (seed >>> 0) / 4294967296;
  };

  const positions: number[] = [];
  const colors: number[] = [];
  const sizes: number[] = [];
  const seeds: number[] = [];

  const starCount = lowPower ? 24000 : 65000;
  for (let i = 0; i < starCount; i++) {
    const phi = nextRand() * Math.PI * 2;
    const sinLat =
      i % 3 === 0 ? (nextRand() - 0.5) * 0.42 + 0.22 * Math.sin(phi * 1.7) : nextRand() * 2 - 1;
    const radius = 100 + nextRand() * 85;
    const cosLat = Math.sqrt(1 - sinLat * sinLat);
    positions.push(Math.cos(phi) * cosLat * radius, sinLat * radius, Math.sin(phi) * cosLat * radius);

    const tone = nextRand();
    const isHero = tone > 0.996;
    const color = new THREE.Color(
      isHero && i % 3 === 0 ? '#b2d5f3' : tone > 0.91 ? '#edd9b8' : '#a8b0ba',
    );
    color.multiplyScalar(isHero ? 3.2 : 0.3 + tone * 0.8);
    colors.push(color.r, color.g, color.b);
    sizes.push(isHero ? 5 + nextRand() * 2 : 0.65 + tone ** 3 * 1.5);
    seeds.push(nextRand());
  }

  const starsGeometry = new THREE.BufferGeometry();
  starsGeometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  starsGeometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  starsGeometry.setAttribute('aSize', new THREE.Float32BufferAttribute(sizes, 1));
  starsGeometry.setAttribute('aSeed', new THREE.Float32BufferAttribute(seeds, 1));

  const stars = new THREE.Points(
    starsGeometry,
    new THREE.ShaderMaterial({
      uniforms: {
        uTime: timeUniform,
        uPixelRatio: { value: pixelRatio },
        uAspect: { value: 1 },
        uHoleScreen: { value: new THREE.Vector2(0, 0) },
        uHoleRadiusNdc: { value: 0.12 },
        uPortalCharge: { value: 0 },
        uPortalDive: { value: 0 },
        uPointer: { value: new THREE.Vector2(5, 5) },
        uPointerActive: { value: 0 },
      },
      vertexColors: true,
      vertexShader: STARS_VERTEX_SHADER,
      fragmentShader: STARS_FRAGMENT_SHADER,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      depthTest: false,
    }),
  );
  stars.renderOrder = -3;
  stars.frustumCulled = false;
  group.add(stars);

  const nebula = new THREE.Mesh(
    new THREE.SphereGeometry(205, 32, 16),
    new THREE.ShaderMaterial({
      vertexShader: NEBULA_VERTEX_SHADER,
      fragmentShader: NEBULA_FRAGMENT_SHADER,
      side: THREE.BackSide,
      depthWrite: false,
      depthTest: false,
      transparent: true,
      blending: THREE.AdditiveBlending,
    }),
  );
  nebula.renderOrder = -4;
  nebula.frustumCulled = false;
  group.add(nebula);

  const baseQuat = new THREE.Quaternion();
  const smoothedQuat = new THREE.Quaternion();
  const targetQuat = new THREE.Quaternion();
  const tempQuat = new THREE.Quaternion();
  const euler = new THREE.Euler(0, 0, 0, 'YXZ');
  let initialized = false;

  return {
    group,
    stars,
    nebula,
    update(camera, theta, elevation, dt) {
      if (!initialized) {
        baseQuat.copy(camera.quaternion);
        smoothedQuat.copy(baseQuat);
        initialized = true;
      }
      euler.set((elevation - 0.18) * 0.12, (theta + 0.55) * 0.2, 0);
      tempQuat.setFromEuler(euler);
      targetQuat.copy(baseQuat).multiply(tempQuat);
      smoothedQuat.slerp(targetQuat, 1 - Math.exp(-dt * 2.5));
      group.quaternion.copy(camera.quaternion).multiply(tempQuat.copy(smoothedQuat).invert());
      group.position.copy(camera.position).multiplyScalar(0.97);
    },
  };
}
