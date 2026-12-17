/**
 * 内页背景星空。
 *
 * 落地页有完整的黑洞场景，但进入 /home 等内页后不该变成纯黑。
 * 这里提供一个轻量版：只有星点 + 星云，没有黑洞和 ray-march，
 * 开销很小，同时保留缓慢的幕布旋转，让全站视觉连续。
 */

import * as THREE from 'three';
import { BACKDROP_STAR_COUNT_HIGH, BACKDROP_STAR_COUNT_LOW, CURTAIN_SPEED_DEG } from './constants';
import {
  ambientDustFragmentShader,
  ambientDustVertexShader,
  nebulaFragmentShader,
  nebulaVertexShader,
  starFragmentShader,
  starVertexShader,
} from './shaders';

function makeRandom(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

export interface PageBackdropOptions {
  container: HTMLElement;
}

export interface PageBackdropHandle {
  dispose: () => void;
}

export function createPageBackdrop(options: PageBackdropOptions): PageBackdropHandle {
  const { container } = options;

  const compact = window.matchMedia('(max-width: 700px)').matches;
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');

  const width = container.clientWidth || window.innerWidth;
  const height = container.clientHeight || window.innerHeight;

  const renderer = new THREE.WebGLRenderer({ antialias: false, alpha: true, powerPreference: 'low-power' });
  // 背景星幕以 DPR 1.0 + 30fps 渲染，视觉同样柔润且显著降低笔记本集显负载
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.0));
  renderer.setSize(width, height);
  renderer.setClearColor(0x000000, 0);
  renderer.domElement.setAttribute('aria-hidden', 'true');
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(60, width / height, 0.1, 1000);
  camera.position.set(0, 0, 0);

  // —— 星点 ——
  const random = makeRandom(20261022);
  const count = Math.min(compact ? BACKDROP_STAR_COUNT_LOW : BACKDROP_STAR_COUNT_HIGH, compact ? 240 : 420);

  const positions: number[] = [];
  const colors: number[] = [];
  const sizes: number[] = [];
  const seeds: number[] = [];
  const twinkles: number[] = [];

  for (let i = 0; i < count; i++) {
    // 均匀撒在球壳内表面
    const u = random() * 2 - 1;
    const theta = random() * Math.PI * 2;
    const ring = Math.sqrt(Math.max(0, 1 - u * u));
    const radius = 320 + random() * 180;

    positions.push(Math.cos(theta) * ring * radius, u * radius, Math.sin(theta) * ring * radius);

    const shade = random();
    const isHero = shade > 0.982;
    const tonePick = random();
    const color = new THREE.Color(
      isHero
        ? tonePick > 0.45
          ? '#ffe4b5'
          : '#dcebff'
        : tonePick < 0.28
          ? '#ffcf86'
          : tonePick < 0.44
            ? '#ffaa5c'
            : tonePick < 0.74
              ? '#9bc4ff'
              : tonePick < 0.90
                ? '#f4f7ff'
                : '#c8b6ff',
    );
    // 门户同源多光谱星幕：温暖星金与清透冰蓝交错，层次丰盈而不刺眼
    color.multiplyScalar(isHero ? 1.78 : 0.34 + shade * 0.56);

    colors.push(color.r, color.g, color.b);
    sizes.push(isHero ? 5.6 + random() * 2.6 : 0.85 + shade ** 2.6 * 2.0);
    seeds.push(random());
    twinkles.push(3.0 + random() * 2.6);
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setAttribute('aSize', new THREE.Float32BufferAttribute(sizes, 1));
  geometry.setAttribute('aSeed', new THREE.Float32BufferAttribute(seeds, 1));
  geometry.setAttribute('aTwinkle', new THREE.Float32BufferAttribute(twinkles, 1));

  const starMaterial = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uPixelRatio: { value: renderer.getPixelRatio() },
    },
    vertexColors: true,
    vertexShader: starVertexShader,
    fragmentShader: starFragmentShader,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    depthTest: false,
  });

  const stars = new THREE.Points(geometry, starMaterial);
  stars.frustumCulled = false;
  scene.add(stars);

  // —— 门户同源双色星云幕布（深空蓝紫与温润暖金微波背景涨落） ——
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
  const nebula = new THREE.Mesh(new THREE.SphereGeometry(460, 32, 16), nebulaMaterial);
  nebula.frustumCulled = false;
  scene.add(nebula);

  // —— 门户同源多色交互漂浮粒子（香槟金 / 琥珀 / 星光冰蓝 / 星白 / 淡紫） ——
  const dustCount = compact ? 140 : 280;
  const dustPositions: number[] = [];
  const dustColors: number[] = [];
  const dustSizes: number[] = [];
  const dustSeeds: number[] = [];
  const dustRand = makeRandom(20261217);

  for (let i = 0; i < dustCount; i++) {
    dustPositions.push(dustRand() * 2.3 - 1.15, dustRand() * 2.3 - 1.15, 0);
    const tone = dustRand();
    const isOrb = tone > 0.89;
    const c = new THREE.Color(
      tone < 0.30
        ? '#ffd68f'
        : tone < 0.45
          ? '#ff9f4d'
          : tone < 0.75
            ? '#8eb8ff'
            : tone < 0.90
              ? '#f4f7ff'
              : '#cbb8ff',
    );
    c.multiplyScalar(isOrb ? 0.78 : 0.38 + tone * 0.38);
    dustColors.push(c.r, c.g, c.b);
    dustSizes.push(isOrb ? 6.6 + dustRand() * 4.8 : 2.1 + dustRand() * 3.2);
    dustSeeds.push(dustRand());
  }

  const dustGeometry = new THREE.BufferGeometry();
  dustGeometry.setAttribute('position', new THREE.Float32BufferAttribute(dustPositions, 3));
  dustGeometry.setAttribute('color', new THREE.Float32BufferAttribute(dustColors, 3));
  dustGeometry.setAttribute('aSize', new THREE.Float32BufferAttribute(dustSizes, 1));
  dustGeometry.setAttribute('aSeed', new THREE.Float32BufferAttribute(dustSeeds, 1));

  const dustMaterial = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uPixelRatio: { value: renderer.getPixelRatio() },
      uAspect: { value: width / Math.max(1, height) },
      uPointer: { value: new THREE.Vector2(5, 5) },
      uPointerActive: { value: 0 },
      uClickPointer: { value: new THREE.Vector2(5, 5) },
      uClickAge: { value: 10 },
      uScrollOffset: { value: 0 },
    },
    vertexColors: true,
    vertexShader: ambientDustVertexShader,
    fragmentShader: ambientDustFragmentShader,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    depthTest: false,
  });

  const ambientDust = new THREE.Points(dustGeometry, dustMaterial);
  ambientDust.frustumCulled = false;
  ambientDust.renderOrder = 2;
  scene.add(ambientDust);

  let rafId = 0;
  let disposed = false;
  let elapsed = 0;
  let curtain = 0;
  let last = performance.now();
  let frameAccum = 0;
  let targetMouseX = 0;
  let targetMouseY = 0;
  let smoothMouseX = 0;
  let smoothMouseY = 0;
  let pointerActiveTarget = 0;
  let pointerActiveSmooth = 0;
  let clickAge = 10;
  let smoothScroll = window.scrollY;
  const pointerNdc = new THREE.Vector2(5, 5);
  const pointerSmooth = new THREE.Vector2(5, 5);
  const clickNdc = new THREE.Vector2(5, 5);

  function onPointerMove(event: PointerEvent) {
    if (event.pointerType === 'touch' || reduced.matches) return;
    const nx = (event.clientX / Math.max(1, window.innerWidth)) * 2 - 1;
    const ny = (event.clientY / Math.max(1, window.innerHeight)) * 2 - 1;
    targetMouseX = nx;
    targetMouseY = ny;
    pointerNdc.set(nx, -ny);
    if (pointerActiveSmooth < 0.01) {
      pointerSmooth.copy(pointerNdc);
    }
    pointerActiveTarget = 1;
  }

  function onPointerDown(event: PointerEvent) {
    if (reduced.matches) return;
    const nx = (event.clientX / Math.max(1, window.innerWidth)) * 2 - 1;
    const ny = (event.clientY / Math.max(1, window.innerHeight)) * 2 - 1;
    clickNdc.set(nx, -ny);
    clickAge = 0;
  }

  function onPointerLeave() {
    targetMouseX = 0;
    targetMouseY = 0;
    pointerActiveTarget = 0;
  }

  function render() {
    if (disposed) return;
    rafId = requestAnimationFrame(render);

    const now = performance.now();
    const rawDt = Math.min((now - last) / 1000, 0.1);
    last = now;
    // 限帧 30fps（点击涟漪前 1.2 秒内自动提至 60fps 保证波纹丝滑），大幅降低常驻 GPU 占用
    frameAccum += rawDt;
    const minInterval = clickAge < 1.2 ? 0 : 1 / 31;
    if (frameAccum < minInterval) return;
    const dt = Math.min(frameAccum, 0.08);
    frameAccum = 0;

    const speed = reduced.matches ? 0.1 : 1;
    elapsed += dt * speed;
    clickAge = Math.min(10, clickAge + dt * speed);
    curtain += dt * speed * THREE.MathUtils.degToRad(CURTAIN_SPEED_DEG * 0.78);

    const mouseLerp = 1 - Math.exp(-dt * 4.0);
    smoothMouseX += (targetMouseX - smoothMouseX) * mouseLerp;
    smoothMouseY += (targetMouseY - smoothMouseY) * mouseLerp;
    smoothScroll += (window.scrollY - smoothScroll) * (1 - Math.exp(-dt * 7.5));

    const ptrLerp = 1 - Math.exp(-dt * 12);
    pointerSmooth.lerp(pointerNdc, ptrLerp);
    pointerActiveSmooth += (pointerActiveTarget - pointerActiveSmooth) * (1 - Math.exp(-dt * 6));

    starMaterial.uniforms.uTime.value = elapsed;
    nebulaMaterial.uniforms.uTime.value = elapsed;
    dustMaterial.uniforms.uTime.value = elapsed;
    dustMaterial.uniforms.uPointer.value.copy(pointerSmooth);
    dustMaterial.uniforms.uPointerActive.value = pointerActiveSmooth;
    dustMaterial.uniforms.uClickPointer.value.copy(clickNdc);
    dustMaterial.uniforms.uClickAge.value = clickAge;
    dustMaterial.uniforms.uScrollOffset.value = smoothScroll * 0.00055;

    // 幕布缓慢自转 + 轻柔鼠标/滚动三维视差，呼应黑洞门户的深邃宇宙空间感
    const scrollPitch = smoothScroll * 0.00018;
    stars.rotation.y = curtain - smoothMouseX * 0.042;
    stars.rotation.x = Math.sin(elapsed * 0.05) * 0.032 - smoothMouseY * 0.026 + scrollPitch;
    nebula.rotation.y = curtain * 0.42 - smoothMouseX * 0.022;
    nebula.rotation.x = -smoothMouseY * 0.015 + scrollPitch * 0.5;

    renderer.render(scene, camera);
  }

  function onResize() {
    const w = container.clientWidth || window.innerWidth;
    const h = container.clientHeight || window.innerHeight;
    if (!w || !h) return;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    dustMaterial.uniforms.uAspect.value = w / h;
    renderer.setSize(w, h);
  }

  function onVisibility() {
    if (document.hidden) {
      cancelAnimationFrame(rafId);
    } else {
      last = performance.now();
      rafId = requestAnimationFrame(render);
    }
  }

  const observer = new ResizeObserver(onResize);
  observer.observe(container);
  window.addEventListener('resize', onResize);
  window.addEventListener('pointermove', onPointerMove, { passive: true });
  window.addEventListener('pointerdown', onPointerDown, { passive: true });
  document.documentElement.addEventListener('pointerleave', onPointerLeave);
  document.addEventListener('visibilitychange', onVisibility);

  rafId = requestAnimationFrame(render);

  return {
    dispose() {
      disposed = true;
      cancelAnimationFrame(rafId);
      observer.disconnect();
      window.removeEventListener('resize', onResize);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerdown', onPointerDown);
      document.documentElement.removeEventListener('pointerleave', onPointerLeave);
      document.removeEventListener('visibilitychange', onVisibility);
      geometry.dispose();
      starMaterial.dispose();
      dustGeometry.dispose();
      dustMaterial.dispose();
      nebula.geometry.dispose();
      nebulaMaterial.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
    },
  };
}
