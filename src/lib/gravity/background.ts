/**
 * 背景元素：星云尘埃球、星点粒子、以及飞向视界的实例化公式卡片。
 */

import * as THREE from 'three';
import {
  CARD_COUNT_HIGH,
  CARD_COUNT_LOW,
  CARD_DURATION,
  HOLE_RADIUS,
  STAR_COUNT_HIGH,
  STAR_COUNT_LOW,
  TWINKLE_MAX,
  TWINKLE_MIN,
} from './constants';
import {
  cardFragmentShader,
  cardVertexShader,
  nebulaFragmentShader,
  nebulaVertexShader,
  starFragmentShader,
  starVertexShader,
} from './shaders';

/** 确定性随机，保证每次刷新星空一样 */
function makeRandom(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

/**
 * 星云尘埃 + 星点。
 *
 * 星点刻意稀疏：密集星点会盖住公式盘面，也失去宇宙的呼吸感。
 * 每颗星有独立的 3~5 秒闪烁周期。
 */
export function createStarfield(compact: boolean, pixelRatio: number) {
  const group = new THREE.Group();
  const random = makeRandom(90125);
  const count = compact ? STAR_COUNT_LOW : STAR_COUNT_HIGH;

  const positions: number[] = [];
  const colors: number[] = [];
  const sizes: number[] = [];
  const seeds: number[] = [];
  const twinkles: number[] = [];

  for (let i = 0; i < count; i++) {
    const angle = random() * Math.PI * 2;
    // 大部分星压在银道面附近，形成盘状分布，而不是均匀铺满球壳
    const height = i % 4 === 0 ? (random() - 0.5) * 0.38 + 0.2 * Math.sin(angle * 1.7) : random() * 2 - 1;
    const radius = 100 + random() * 90;
    const ring = Math.sqrt(Math.max(0, 1 - height * height));

    positions.push(Math.cos(angle) * ring * radius, height * radius, Math.sin(angle) * ring * radius);

    const shade = random();
    const isHero = shade > 0.975;
    const color = new THREE.Color(isHero && i % 3 === 0 ? '#c4dcf5' : shade > 0.9 ? '#f0e0c4' : '#c0c8d4');
    // 稀疏星点靠单点亮度而不是数量堆出「亮」，同时保证暗星也能看见
    color.multiplyScalar(isHero ? 3.0 : 0.95 + shade * 1.5);

    colors.push(color.r, color.g, color.b);
    sizes.push(isHero ? 5.5 + random() * 2 : 1.1 + shade ** 3 * 2.0);
    seeds.push(random());
    twinkles.push(TWINKLE_MIN + random() * (TWINKLE_MAX - TWINKLE_MIN));
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setAttribute('aSize', new THREE.Float32BufferAttribute(sizes, 1));
  geometry.setAttribute('aSeed', new THREE.Float32BufferAttribute(seeds, 1));
  geometry.setAttribute('aTwinkle', new THREE.Float32BufferAttribute(twinkles, 1));

  const material = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uPixelRatio: { value: pixelRatio },
    },
    vertexColors: true,
    vertexShader: starVertexShader,
    fragmentShader: starFragmentShader,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    depthTest: false,
  });

  const points = new THREE.Points(geometry, material);
  points.renderOrder = -3;
  points.frustumCulled = false;
  group.add(points);

  // 星云尘埃
  const nebulaGeometry = new THREE.SphereGeometry(205, 32, 16);
  const nebulaMaterial = new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 } },
    vertexShader: nebulaVertexShader,
    fragmentShader: nebulaFragmentShader,
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: false,
    transparent: true,
    blending: THREE.AdditiveBlending,
  });
  const nebula = new THREE.Mesh(nebulaGeometry, nebulaMaterial);
  nebula.renderOrder = -4;
  nebula.frustumCulled = false;
  group.add(nebula);

  return {
    group,
    material,
    nebulaMaterial,
    /**
     * 幕布整体缓慢自转。
     *
     * 以相机为圆心绕「屏幕底边中点方向」的轴旋转，观感是整片星空
     * 像延时摄影一样缓缓扫过，而不是跟随鼠标晃。
     * 角速度由 CURTAIN_SPEED_DEG 控制，默认 1.4°/s。
     */
    update(camera: THREE.Camera, elapsed: number, curtainAngle: number) {
      material.uniforms.uTime.value = elapsed;
      nebulaMaterial.uniforms.uTime.value = elapsed;

      group.quaternion.copy(camera.quaternion);
      // 再叠一层绕屏幕法线方向的缓慢自转，形成幕布转动
      group.rotateZ(curtainAngle);
      // 极轻的俯仰漂移，让星带不至于死板地横着
      group.rotateX(Math.sin(elapsed * 0.05) * 0.02);
      group.position.copy(camera.position).multiplyScalar(0.97);
    },
  };
}

/**
 * 飞向视界的公式卡片。
 *
 * 用 InstancedBufferGeometry + 顶点着色器算位置，CPU 每帧零开销。
 */
export function createFormulaCards(compact: boolean, atlas: THREE.Texture | null) {
  const count = compact ? CARD_COUNT_LOW : CARD_COUNT_HIGH;

  const base = new THREE.PlaneGeometry(1, 1, 8, 1);
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.index = base.index;
  geometry.attributes = base.attributes;
  geometry.instanceCount = count;
  geometry.setAttribute(
    'aSeed',
    new THREE.InstancedBufferAttribute(Float32Array.from({ length: count }, (_, i) => i), 1)
  );

  const material = new THREE.ShaderMaterial({
    vertexShader: cardVertexShader,
    fragmentShader: cardFragmentShader,
    defines: {
      DURATION: CARD_DURATION.toFixed(1),
      FORMULA_COUNT: '96.0',
      ATLAS_COLS: '8.0',
      ATLAS_ROWS: '12.0',
      HOLE_RADIUS: HOLE_RADIUS.toFixed(3),
    },
    uniforms: {
      uTime: { value: 0 },
      uHole: { value: new THREE.Vector3() },
      uRight: { value: new THREE.Vector3(1, 0, 0) },
      uUp: { value: new THREE.Vector3(0, 1, 0) },
      uAtlas: { value: atlas },
      uPointer: { value: new THREE.Vector2(5, 5) },
      uClickPointer: { value: new THREE.Vector2() },
      uPointerActive: { value: 0 },
      uPulse: { value: 0 },
      uPixelHeight: { value: 1080 },
      uTanFov: { value: 0.4245 },
      uAspect: { value: 1 },
    },
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
    forceSinglePass: true,
  });

  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;

  return { mesh, material, geometry };
}
