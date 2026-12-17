import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { createAtlasTexture } from './atlas';
import { createStarfieldBackdrop } from './backdrop';
import { createFormulaCards } from './cards';
import { computeScrollProgress, evaluateCameraPose } from './curves';
import { createAccretionDisk } from './disk';
import { createDiskParticles } from './diskParticles';
import {
  PORTAL_WARP_FRAGMENT_SHADER,
  PORTAL_WARP_VERTEX_SHADER,
  SHEET_FRAGMENT_SHADER,
  SHEET_VERTEX_SHADER,
} from './shaders';
import { createDynamicSheet, type DynamicSheetHandle } from './sheets';

export interface GravitySceneOptions {
  /** Compact low-power mode (e.g., embedded mini-widget with adaptive quality fallback). */
  miniTool?: boolean;
  /** Optional predicate indicating whether the host viewport is rotated 90 degrees. */
  rotated?: () => boolean;
  /** Live portal spring charge in [0, 1] after scrolling past the bottom. */
  getPortalCharge?: () => number;
  /** Live portal dive transition progress in [0, 1] during the final collapse into /home. */
  getPortalDive?: () => number;
}

/**
 * Mounts the real-time Three.js Gravity Journey black hole universe into `container`.
 * Returns an idempotent `dispose()` callback that tears down all listeners, GPU buffers,
 * textures, post-processing passes, and the WebGL context.
 */
export function createGravityScene(
  container: HTMLElement,
  onReady: () => void,
  onFallback: () => void,
  options: GravitySceneOptions = {},
): () => void {
  const isMiniTool = !!options.miniTool;
  let qualityLevel = 0; // 0 = medium/full, 1 = low (miniTool adaptive downgrade)
  let slowWindows = 0;
  let frameSampleCount = 0;
  let frameSampleMs = 0;
  let contextLost = false;

  const computeMiniPixelRatio = (): number =>
    Math.min(
      window.devicePixelRatio || 1,
      qualityLevel ? 1 : 1.5,
      Math.sqrt((qualityLevel ? 6e5 : 1e6) / Math.max(1, container.clientWidth * container.clientHeight)),
      (qualityLevel ? 1024 : 2048) / Math.max(1, container.clientWidth, container.clientHeight),
    );

  const isCompact = window.matchMedia('(max-width: 700px)').matches;
  const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  let prefersReducedMotion = reducedMotionQuery.matches;

  let disposed = false;
  let rafId = 0;
  let elapsedTime = 0;
  let lastFrameTime = performance.now();
  let smoothedProgress = computeScrollProgress(
    window.scrollY,
    document.documentElement.scrollHeight,
    window.innerHeight,
  );
  let targetProgress = smoothedProgress;
  let pixelRatio = isMiniTool
    ? computeMiniPixelRatio()
    : Math.min(window.devicePixelRatio || 1, isCompact ? 1.25 : 1.5);
  let isPortrait = container.clientWidth / container.clientHeight < 0.8;
  let isVisible = !document.hidden;
  let frameCount = 0;
  let lastClickTime = -100;

  const renderer = new THREE.WebGLRenderer({
    antialias: false,
    powerPreference: 'high-performance',
    alpha: false,
  });
  renderer.setClearColor(0x000000);
  renderer.setPixelRatio(pixelRatio);
  renderer.setSize(container.clientWidth, container.clientHeight);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1;
  renderer.debug.onShaderError = () => onFallback();
  renderer.domElement.setAttribute('aria-label', '实时三维引力宇宙。滚动前进，向上返回。');
  renderer.domElement.setAttribute('role', 'img');
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const fieldGroup = new THREE.Group();
  const fieldTilt = new THREE.Quaternion().setFromAxisAngle(
    new THREE.Vector3(Math.cos(1.08), 0, -Math.sin(1.08)),
    -0.47,
  );
  const invFieldTilt = fieldTilt.clone().invert();
  const fieldUp = new THREE.Vector3(0, 1, 0).applyQuaternion(fieldTilt);
  fieldGroup.quaternion.copy(fieldTilt);
  scene.add(fieldGroup);

  const camera = new THREE.PerspectiveCamera(
    isPortrait ? 65 : 46,
    container.clientWidth / container.clientHeight,
    0.08,
    220,
  );

  const composer = new EffectComposer(renderer);
  const renderPass = new RenderPass(scene, camera);
  const bloomPass = new UnrealBloomPass(
    new THREE.Vector2(container.clientWidth, container.clientHeight),
    0.44,
    0.36,
    0.90,
  );
  const portalWarpPass = new ShaderPass({
    uniforms: {
      tDiffuse: { value: null },
      uCenter: { value: new THREE.Vector2(0.5, 0.5) },
      uAspect: { value: camera.aspect },
      uCharge: { value: 0 },
      uDive: { value: 0 },
      uPulse: { value: 0 },
    },
    vertexShader: PORTAL_WARP_VERTEX_SHADER,
    fragmentShader: PORTAL_WARP_FRAGMENT_SHADER,
  });
  portalWarpPass.enabled = false;
  const outputPass = new OutputPass();
  composer.addPass(renderPass);
  composer.addPass(bloomPass);
  composer.addPass(portalWarpPass);
  composer.addPass(outputPass);

  const timeUniform = { value: 0 };
  let atlasTexture = createAtlasTexture(isMiniTool ? 2048 : undefined);
  atlasTexture.anisotropy = renderer.capabilities.getMaxAnisotropy();

  const backdrop = createStarfieldBackdrop(isMiniTool || isCompact, timeUniform, pixelRatio);
  scene.add(backdrop.group);

  // Depth-only black hole occluder sphere (radius 1.94)
  const holeOccluder = new THREE.Mesh(
    new THREE.SphereGeometry(1.94, isMiniTool ? 32 : isCompact ? 48 : 80, isMiniTool ? 24 : 48),
    new THREE.MeshBasicMaterial({ colorWrite: false }),
  );
  fieldGroup.add(holeOccluder);

  const diskMesh = createAccretionDisk(isMiniTool || isCompact, timeUniform, atlasTexture);
  scene.add(diskMesh);

  const diskParticles = createDiskParticles(isMiniTool || isCompact, timeUniform, pixelRatio);
  fieldGroup.add(diskParticles.points);

  const formulaCards = createFormulaCards(isMiniTool || isCompact ? 96 : 168, timeUniform, atlasTexture);
  fieldGroup.add(formulaCards.mesh);

  const sheetMeshes: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>[] = [];
  const sheetControllers: DynamicSheetHandle[] = [];

  // Cohesive celestial silver-blue & starlight-pearl palette harmonizing with the GPT-Astra star-arm galaxy.
  const ribbonPalettes: readonly [string, string][] = [
    ['#6c86ab', '#cde1ff'], // 0: slate sapphire -> starlight silver
    ['#647ea3', '#c2dafc'], // 1: deep ice-slate -> pale blue
    ['#7895bc', '#d8e8ff'], // 2: cool platinum -> ice pearl
    ['#8baad4', '#eef5ff'], // 3: hero lead ribbon — luminous silver-blue
    ['#6982a8', '#c6dcfa'], // 4: midnight slate -> soft frost
    ['#7490b8', '#d2e4ff'], // 5: satin steel-blue -> pearl white
    ['#6e89b0', '#cce0ff'], // 6: celestial slate -> pale star-white
    ['#88a9d6', '#edf5ff'], // 7: left corridor arch — starlight silver -> diamond white
    ['#85a6d4', '#edf5ff'], // 8: right corridor arch — starlight silver -> diamond white
  ];

  for (let i = 0; i < 9; i++) {
    const controller = createDynamicSheet(i, isCompact, isMiniTool);
    sheetControllers.push(controller);
    const [baseHex, accentHex] = ribbonPalettes[i];
    const color = new THREE.Color(baseHex);
    const accentColor = new THREE.Color(accentHex);
    const mesh = new THREE.Mesh(
      controller.geometry,
      new THREE.ShaderMaterial({
        uniforms: {
          uTime: timeUniform,
          uAtlas: { value: atlasTexture },
          uColor: { value: color },
          uAccentColor: { value: accentColor },
          uHole: { value: new THREE.Vector3() },
          uRepeat: {
            value: new THREE.Vector2(
              i >= 7 ? 1 / 6 : i === 3 ? 1 / 10 : 1 / 12,
              i >= 7 ? 1 / 4.5 : i === 3 ? 1 / 7.5 : 1 / 9,
            ),
          },
          uAtlasOffset: { value: new THREE.Vector2(i * 0.173, ((i * 5) % 12) / 12) },
          uFlow: { value: i >= 7 ? -0.058 : 0.052 + (i % 3) * 0.008 },
          uVisibility: { value: i >= 7 ? 0 : 1 },
          uPointer: { value: new THREE.Vector2() },
          uClickPointer: { value: new THREE.Vector2() },
          uPointerActive: { value: 0 },
          uClickAge: { value: 100 },
          uAspect: { value: camera.aspect },
          uInteraction: { value: 1 },
          uHover: { value: new THREE.Vector3(1000, 1000, 1000) },
          uHoverStrength: { value: 0 },
          uPulse: { value: 1 },
          uPortalCharge: { value: 0 },
          uPortalDive: { value: 0 },
        },
        vertexShader: SHEET_VERTEX_SHADER,
        fragmentShader: SHEET_FRAGMENT_SHADER,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
        forceSinglePass: true,
      }),
    );
    mesh.frustumCulled = false;
    sheetMeshes.push(mesh);
    fieldGroup.add(mesh);
  }

  // Pointer, mouse camera orbit & core dragging state
  const pointerNdc = new THREE.Vector2();
  const prevPointerNdc = new THREE.Vector2();
  const pointerVelSmoothed = new THREE.Vector2();
  const smoothedPointer = new THREE.Vector2();
  const clickOrigin = new THREE.Vector2();
  const dragPointerNdc = new THREE.Vector2();

  // Interactive mouse camera orbit state (free 360° drag orbit + responsive hover parallax)
  let orbitPointerId: number | null = null;
  let orbitDragMoved = false;
  const orbitDragStart = new THREE.Vector2();
  let orbitStartYaw = 0;
  let orbitStartPitch = 0;
  let orbitYawTarget = 0;
  let orbitPitchTarget = 0;
  let orbitYawSmoothed = 0;
  let orbitPitchSmoothed = 0;
  const cameraOffsetVec = new THREE.Vector3();
  const orbitPitchAxis = new THREE.Vector3();
  const orbitQuat = new THREE.Quaternion();
  renderer.domElement.style.cursor = 'grab';
  const toNdc = (clientX: number, clientY: number, out: THREE.Vector2) => {
    if (options.rotated?.()) {
      out.set((clientY / window.innerHeight) * 2 - 1, (clientX / window.innerWidth) * 2 - 1);
    } else {
      out.set((clientX / window.innerWidth) * 2 - 1, 1 - (clientY / window.innerHeight) * 2);
    }
  };

  const holeOffsetTarget = new THREE.Vector2();
  const dragStartNdc = new THREE.Vector2();
  const dragStartOffset = new THREE.Vector2();
  const holeOffsetSmoothed = new THREE.Vector2();
  const tempProjected = new THREE.Vector3();
  const holeViewPos = new THREE.Vector3();
  const cameraUpWorld = new THREE.Vector3();
  const holeWorldPos = new THREE.Vector3();
  const holeLocalPos = new THREE.Vector3();

  const dragHandle = container.querySelector<HTMLElement>('[data-gravity-drag-handle]');
  let activePointerId: number | null = null;
  let dragMoved = false;
  let suppressClickUntil = 0;
  let offscreenSourceCount = 0;

  const raycaster = new THREE.Raycaster();
  const localRay = new THREE.Ray();
  const diskPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const planeHit = new THREE.Vector3();
  const invFieldMatrix = new THREE.Matrix4();

  const camRightWorld = new THREE.Vector3();
  const lookTarget = new THREE.Vector3();
  const camRightLocal = new THREE.Vector3();
  const camUpLocal = new THREE.Vector3();
  const rolledUp = new THREE.Vector3();
  const viewDir = new THREE.Vector3();

  let pointerActive = false;
  let pointerMoved = false;
  let hoveredSheet = -1;
  let lastHoverPulseTime = -10;

  const onScroll = () => {
    targetProgress = computeScrollProgress(
      window.scrollY,
      document.documentElement.scrollHeight,
      window.innerHeight,
    );
    container.dataset.exploring = targetProgress > 0.005 ? 'true' : 'false';
  };

  const onCanvasPointerDown = (event: PointerEvent) => {
    if (!event.isPrimary || event.button !== 0 || activePointerId !== null || orbitPointerId !== null) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('a, button:not([data-gravity-drag-handle])')) return;
    if (target?.closest('[data-gravity-drag-handle]') && event.shiftKey) return;
    orbitPointerId = event.pointerId;
    orbitDragMoved = false;
    orbitDragStart.set(event.clientX, event.clientY);
    orbitStartYaw = orbitYawTarget;
    orbitStartPitch = orbitPitchTarget;
    renderer.domElement.style.cursor = 'grabbing';
  };

  const onCanvasPointerRelease = (event?: PointerEvent) => {
    if (orbitPointerId === null || (event && event.pointerId !== orbitPointerId)) return;
    orbitPointerId = null;
    if (orbitDragMoved && event?.type === 'pointerup') {
      suppressClickUntil = performance.now() + 320;
    }
    renderer.domElement.style.cursor = 'grab';
  };

  const onCanvasDoubleClick = (event: MouseEvent) => {
    const target = event.target as HTMLElement | null;
    if (target?.closest('a')) return;
    orbitYawTarget = 0;
    orbitPitchTarget = 0;
  };

  const onPointerMove = (event: PointerEvent) => {
    if (activePointerId === event.pointerId) {
      toNdc(event.clientX, event.clientY, dragPointerNdc);
      const dx = dragPointerNdc.x - dragStartNdc.x;
      const dy = dragPointerNdc.y - dragStartNdc.y;
      if (Math.hypot((dx * container.clientWidth) / 2, (dy * container.clientHeight) / 2) > 4) {
        dragMoved = true;
      }
      if (dragMoved) {
        holeOffsetTarget.set(
          THREE.MathUtils.clamp(dragStartOffset.x + dx, -0.7, 0.7),
          THREE.MathUtils.clamp(dragStartOffset.y + dy, -0.7, 0.7),
        );
      }
      return;
    }

    if (orbitPointerId === event.pointerId) {
      const dxPx = event.clientX - orbitDragStart.x;
      const dyPx = event.clientY - orbitDragStart.y;
      if (Math.hypot(dxPx, dyPx) > 4) {
        orbitDragMoved = true;
      }
      if (orbitDragMoved) {
        const yawSensitivity = (Math.PI * 1.45) / Math.max(400, container.clientWidth);
        const pitchSensitivity = (Math.PI * 0.95) / Math.max(360, container.clientHeight);
        orbitYawTarget = orbitStartYaw - dxPx * yawSensitivity;
        orbitPitchTarget = THREE.MathUtils.clamp(orbitStartPitch + dyPx * pitchSensitivity, -0.92, 1.02);
      }
      toNdc(event.clientX, event.clientY, pointerNdc);
      pointerActive = true;
      pointerMoved = true;
      return;
    }

    if (event.pointerType !== 'touch') {
      toNdc(event.clientX, event.clientY, pointerNdc);
      pointerActive = true;
      pointerMoved = true;
    }
  };

  const onPointerLeave = () => {
    pointerNdc.set(0, 0);
    pointerActive = false;
    hoveredSheet = -1;
  };

  const onHandlePointerDown = (event: PointerEvent) => {
    // Allow left-drag anywhere on screen to orbit camera; hold Shift + drag on core to translate black hole offset.
    if (!event.shiftKey) return;
    if (!event.isPrimary || event.button !== 0 || activePointerId !== null) return;
    event.stopPropagation();
    activePointerId = event.pointerId;
    dragMoved = false;
    suppressClickUntil = 0;
    toNdc(event.clientX, event.clientY, dragStartNdc);
    dragStartOffset.copy(holeOffsetTarget);
    pointerActive = false;
    dragHandle?.setPointerCapture(event.pointerId);
    if (dragHandle) dragHandle.dataset.dragging = 'true';
  };

  const onHandlePointerRelease = (event?: PointerEvent) => {
    if (activePointerId === null || (event && event.pointerId !== activePointerId)) return;
    const pointerId = activePointerId;
    activePointerId = null;
    suppressClickUntil = dragMoved && event?.type === 'pointerup' ? performance.now() + 500 : 0;
    if (dragHandle?.hasPointerCapture(pointerId)) {
      dragHandle.releasePointerCapture(pointerId);
    }
    if (dragHandle) dragHandle.dataset.dragging = 'false';
  };

  const onHandleKeyDown = (event: KeyboardEvent) => {
    const stepMap: Record<string, [number, number]> = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, 1],
      ArrowDown: [0, -1],
    };
    const dir = stepMap[event.key];
    if (!dir) return;
    event.preventDefault();
    const step = event.shiftKey ? 0.1 : 0.035;
    const dx = options.rotated?.() ? -dir[1] : dir[0];
    const dy = options.rotated?.() ? dir[0] : dir[1];
    holeOffsetTarget.set(
      THREE.MathUtils.clamp(holeOffsetTarget.x + dx * step, -0.7, 0.7),
      THREE.MathUtils.clamp(holeOffsetTarget.y + dy * step, -0.7, 0.7),
    );
  };

  const onWindowBlur = () => {
    onHandlePointerRelease();
    onCanvasPointerRelease();
    onPointerLeave();
  };

  const onWindowClick = (event: MouseEvent) => {
    if (performance.now() < suppressClickUntil) {
      suppressClickUntil = 0;
      return;
    }
    lastClickTime = elapsedTime;
    toNdc(event.clientX, event.clientY, pointerNdc);
    clickOrigin.copy(pointerNdc);
  };

  const onReducedMotionChange = () => {
    prefersReducedMotion = reducedMotionQuery.matches;
  };

  const onVisibilityChange = () => {
    isVisible = !document.hidden;
    lastFrameTime = performance.now();
    cancelAnimationFrame(rafId);
    if (isVisible && !disposed && !contextLost) {
      rafId = requestAnimationFrame(renderLoop);
    }
  };

  const onContextLost = (event: Event) => {
    event.preventDefault();
    contextLost = true;
    cancelAnimationFrame(rafId);
    onFallback();
  };

  const onContextRestored = () => {
    contextLost = true;
    cancelAnimationFrame(rafId);
    onFallback();
  };

  const onResize = () => {
    onHandlePointerRelease();
    onPointerLeave();
    const width = container.clientWidth;
    const height = container.clientHeight;
    if (!width || !height) return;
    isPortrait = width / height < 0.8;
    camera.fov = isPortrait ? 65 : 46;
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    if (isMiniTool) {
      pixelRatio = computeMiniPixelRatio();
      renderer.setPixelRatio(pixelRatio);
      composer.setPixelRatio(pixelRatio);
    }
    renderer.setSize(width, height);
    composer.setSize(width, height);
    onScroll();
  };

  const resizeObserver = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(onResize) : null;
  resizeObserver?.observe(container);
  window.addEventListener('resize', onResize);
  window.addEventListener('scroll', onScroll, { passive: true });
  container.addEventListener('pointerdown', onCanvasPointerDown);
  window.addEventListener('pointerup', onCanvasPointerRelease);
  window.addEventListener('pointercancel', onCanvasPointerRelease);
  container.addEventListener('dblclick', onCanvasDoubleClick);
  window.addEventListener('pointermove', onPointerMove, { passive: true });
  window.addEventListener('click', onWindowClick);
  dragHandle?.addEventListener('pointerdown', onHandlePointerDown);
  dragHandle?.addEventListener('pointerup', onHandlePointerRelease);
  dragHandle?.addEventListener('pointercancel', onHandlePointerRelease);
  dragHandle?.addEventListener('lostpointercapture', onHandlePointerRelease);
  dragHandle?.addEventListener('keydown', onHandleKeyDown);
  document.documentElement.addEventListener('pointerleave', onPointerLeave);
  window.addEventListener('blur', onWindowBlur);
  document.addEventListener('visibilitychange', onVisibilityChange);
  if (reducedMotionQuery.addEventListener) {
    reducedMotionQuery.addEventListener('change', onReducedMotionChange);
  } else {
    reducedMotionQuery.addListener(onReducedMotionChange);
  }
  renderer.domElement.addEventListener('webglcontextlost', onContextLost);
  renderer.domElement.addEventListener('webglcontextrestored', onContextRestored);

  function renderLoop(now: number) {
    if (disposed || !isVisible || contextLost) return;
    rafId = requestAnimationFrame(renderLoop);
    if (isMiniTool && now - lastFrameTime < 32) return;

    const rawDt = (now - lastFrameTime) / 1000;
    const clampedDt = Math.min(rawDt, 0.15);
    lastFrameTime = now;
    if (!isVisible) return;

    const rawCharge = options.getPortalCharge ? options.getPortalCharge() : 0;
    const rawDive = options.getPortalDive ? options.getPortalDive() : 0;
    const portalCharge = prefersReducedMotion ? 0 : THREE.MathUtils.clamp(rawCharge, 0, 1);
    const portalDive = prefersReducedMotion ? 0 : THREE.MathUtils.clamp(rawDive, 0, 1);

    const timeStep = Math.min(rawDt, 1);
    const motionScale = prefersReducedMotion ? 0.13 : 1;
    elapsedTime += timeStep * motionScale;

    const clickAge = (elapsedTime - lastClickTime) / motionScale;
    const pulse = Math.exp(-clickAge * 1.6) * (prefersReducedMotion ? 0.15 : 1);
    timeUniform.value += timeStep * motionScale * (1 + pulse * 3 + portalCharge * 1.4 + portalDive * 3.2);

    const smoothFactor = 1 - Math.exp(-Math.min(rawDt, 0.5) * 13);
    smoothedProgress += (targetProgress - smoothedProgress) * smoothFactor;
    if (Math.abs(targetProgress - smoothedProgress) < 1e-5) {
      smoothedProgress = targetProgress;
    }

    if (activePointerId === null) {
      smoothedPointer.lerp(pointerNdc, 1 - Math.exp(-clampedDt * 8));
    }

    // Track smoothed mouse velocity for fluid particle wake dispersion.
    const velDx = (pointerNdc.x - prevPointerNdc.x) / Math.max(0.008, clampedDt);
    const velDy = (pointerNdc.y - prevPointerNdc.y) / Math.max(0.008, clampedDt);
    prevPointerNdc.copy(pointerNdc);
    const velLerp = 1 - Math.exp(-clampedDt * 12);
    pointerVelSmoothed.set(
      THREE.MathUtils.lerp(pointerVelSmoothed.x, pointerActive ? THREE.MathUtils.clamp(velDx * 0.08, -1.2, 1.2) : 0, velLerp),
      THREE.MathUtils.lerp(pointerVelSmoothed.y, pointerActive ? THREE.MathUtils.clamp(velDy * 0.08, -1.2, 1.2) : 0, velLerp),
    );

    const orbitDamp = 1 - Math.exp(-clampedDt * 9);
    orbitYawSmoothed = THREE.MathUtils.lerp(orbitYawSmoothed, orbitYawTarget, orbitDamp);
    orbitPitchSmoothed = THREE.MathUtils.lerp(orbitPitchSmoothed, orbitPitchTarget, orbitDamp);

    const baseFov = isPortrait ? 65 : 46;
    const targetFov = baseFov + portalCharge * 7 + portalDive * 26;
    if (Math.abs(camera.fov - targetFov) > 0.02) {
      camera.fov = targetFov;
      camera.updateProjectionMatrix();
    }

    const pose = evaluateCameraPose(smoothedProgress, isPortrait);
    camera.position.fromArray(pose.position).applyQuaternion(fieldTilt);
    lookTarget.fromArray(pose.target).applyQuaternion(fieldTilt);

    const poleRollBlend = Math.exp(-(((smoothedProgress - 0.65) / 0.1) ** 4));
    camera.up.set(0, 1, 0).lerp(fieldUp, poleRollBlend).normalize();
    viewDir.copy(lookTarget).sub(camera.position).normalize();
    rolledUp.copy(fieldUp).applyAxisAngle(viewDir, 0.43);
    camera.up.lerp(rolledUp, THREE.MathUtils.smoothstep(smoothedProgress, 0.73, 0.9)).normalize();
    camera.lookAt(lookTarget);

    // Interactive mouse camera control:
    // 1) Expressive hover spherical orbit (±22° yaw, ±14° pitch) simply by moving the cursor
    // 2) Full 360° free drag orbit (orbitYawSmoothed, orbitPitchSmoothed) with buttery inertia
    const mouseYaw = prefersReducedMotion ? 0 : -smoothedPointer.x * 0.38;
    const mousePitch = prefersReducedMotion ? 0 : smoothedPointer.y * 0.24;
    const totalYaw = orbitYawSmoothed + mouseYaw;
    const totalPitch = THREE.MathUtils.clamp(orbitPitchSmoothed + mousePitch, -1.05, 1.15);

    if (Math.abs(totalYaw) > 1e-4 || Math.abs(totalPitch) > 1e-4) {
      cameraOffsetVec.copy(camera.position).sub(lookTarget);
      orbitQuat.setFromAxisAngle(fieldUp, totalYaw);
      cameraOffsetVec.applyQuaternion(orbitQuat);
      camera.up.applyQuaternion(orbitQuat);

      orbitPitchAxis.crossVectors(cameraOffsetVec, camera.up);
      if (orbitPitchAxis.lengthSq() > 1e-6) {
        orbitPitchAxis.normalize();
        const offsetLen = Math.max(1e-5, cameraOffsetVec.length());
        const currentElev = Math.asin(THREE.MathUtils.clamp(cameraOffsetVec.dot(fieldUp) / offsetLen, -0.99, 0.99));
        const clampedDeltaPitch = THREE.MathUtils.clamp(currentElev + totalPitch, -1.32, 1.38) - currentElev;
        orbitQuat.setFromAxisAngle(orbitPitchAxis, clampedDeltaPitch);
        cameraOffsetVec.applyQuaternion(orbitQuat);
      }

      camera.position.copy(lookTarget).add(cameraOffsetVec);
    }

    camera.lookAt(lookTarget);
    camera.updateMatrixWorld();

    camRightWorld.setFromMatrixColumn(camera.matrixWorld, 0);
    cameraUpWorld.setFromMatrixColumn(camera.matrixWorld, 1);

    const halfHeightAtOrigin =
      -tempProjected.set(0, 0, 0).applyMatrix4(camera.matrixWorldInverse).z *
      Math.tan((camera.fov * Math.PI) / 360);

    holeOffsetSmoothed.lerp(holeOffsetTarget, 1 - Math.exp(-clampedDt * 20));
    holeWorldPos
      .copy(camRightWorld)
      .multiplyScalar(holeOffsetSmoothed.x * halfHeightAtOrigin * camera.aspect)
      .addScaledVector(cameraUpWorld, holeOffsetSmoothed.y * halfHeightAtOrigin);
    holeLocalPos.copy(holeWorldPos).applyQuaternion(invFieldTilt);
    holeOccluder.position.copy(holeLocalPos);

    // Physically pull the camera toward the projected event horizon as portal charge & dive build.
    if (portalCharge > 0.001 || portalDive > 0.001) {
      const divePull = Math.min(0.76, portalCharge * 0.16 + portalDive * 0.62);
      camera.position.lerp(holeWorldPos, divePull);
      lookTarget.lerp(holeWorldPos, Math.min(1, portalCharge * 0.65 + portalDive));
      camera.lookAt(lookTarget);
      camera.updateMatrixWorld();
      camRightWorld.setFromMatrixColumn(camera.matrixWorld, 0);
      cameraUpWorld.setFromMatrixColumn(camera.matrixWorld, 1);
    }

    fieldGroup.updateMatrixWorld(true);
    invFieldMatrix.copy(fieldGroup.matrixWorld).invert();

    offscreenSourceCount = 0;
    for (const sheet of sheetControllers) {
      sheet.updateField(holeLocalPos);
      if (sheet.update(camera, fieldGroup.matrixWorld, clampedDt)) {
        offscreenSourceCount++;
      }
    }

    tempProjected.copy(holeWorldPos).project(camera);
    const holeHalfHeight = Math.max(
      0.1,
      -holeViewPos.copy(holeWorldPos).applyMatrix4(camera.matrixWorldInverse).z *
        Math.tan((camera.fov * Math.PI) / 360),
    );
    if (dragHandle) {
      const handleDiameter = (1.94 / holeHalfHeight) * container.clientHeight;
      dragHandle.style.left = `${(tempProjected.x + 1) * 50}%`;
      dragHandle.style.top = `${(1 - tempProjected.y) * 50}%`;
      dragHandle.style.width = `${handleDiameter}px`;
      dragHandle.style.height = `${handleDiameter}px`;
    }

    backdrop.update(camera, pose.theta + orbitYawSmoothed, pose.elevation + orbitPitchSmoothed * 0.45, clampedDt);
    const starUniforms = backdrop.stars.material.uniforms;
    starUniforms.uAspect.value = camera.aspect;
    starUniforms.uHoleScreen.value.set(tempProjected.x, tempProjected.y);
    starUniforms.uHoleRadiusNdc.value = 1.94 / holeHalfHeight;
    starUniforms.uPortalCharge.value = portalCharge;
    starUniforms.uPortalDive.value = portalDive;
    starUniforms.uPointer.value.copy(pointerNdc);

    camRightLocal.setFromMatrixColumn(camera.matrixWorld, 0).applyQuaternion(invFieldTilt);
    camUpLocal.setFromMatrixColumn(camera.matrixWorld, 1).applyQuaternion(invFieldTilt);

    const diskUniforms = diskMesh.material.uniforms;
    diskUniforms.uEye.value.copy(camera.position).sub(holeWorldPos).applyQuaternion(invFieldTilt);
    diskUniforms.uRight.value.copy(camRightLocal);
    diskUniforms.uUp.value.copy(camUpLocal);
    diskUniforms.uForward.value
      .setFromMatrixColumn(camera.matrixWorld, 2)
      .negate()
      .applyQuaternion(invFieldTilt);
    diskUniforms.uAspect.value = camera.aspect;
    diskUniforms.uTanFov.value = Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5));
    diskUniforms.uPixelHeight.value = container.clientHeight * pixelRatio;
    diskUniforms.uPulse.value = pulse;
    diskUniforms.uPortalCharge.value = portalCharge;
    diskUniforms.uPortalDive.value = portalDive;

    const particleUniforms = diskParticles.points.material.uniforms;
    particleUniforms.uHole.value.copy(holeLocalPos);
    particleUniforms.uEyeLocal.value.copy(diskUniforms.uEye.value);
    particleUniforms.uCamRightLocal.value.copy(camRightLocal);
    particleUniforms.uCamUpLocal.value.copy(camUpLocal);
    particleUniforms.uCamForwardLocal.value.copy(diskUniforms.uForward.value);
    particleUniforms.uHoleScreen.value.set(tempProjected.x, tempProjected.y);
    particleUniforms.uHoleRadiusNdc.value = 1.94 / holeHalfHeight;
    particleUniforms.uAspect.value = camera.aspect;
    particleUniforms.uPixelRatio.value = pixelRatio;
    particleUniforms.uPointer.value.copy(pointerNdc);
    particleUniforms.uPointerVel.value.copy(pointerVelSmoothed);
    particleUniforms.uClickPointer.value.copy(clickOrigin);
    particleUniforms.uClickAge.value = clickAge;
    particleUniforms.uInteraction.value = prefersReducedMotion ? 0.15 : 1;
    particleUniforms.uPortalCharge.value = portalCharge;
    particleUniforms.uPortalDive.value = portalDive;

    const cardUniforms = formulaCards.mesh.material.uniforms;
    cardUniforms.uHole.value.copy(holeLocalPos);
    cardUniforms.uPixelHeight.value = container.clientHeight;
    cardUniforms.uTanFov.value = diskUniforms.uTanFov.value;
    cardUniforms.uRight.value.copy(camRightLocal);
    cardUniforms.uUp.value.copy(camUpLocal);
    cardUniforms.uPointer.value.copy(pointerNdc);
    cardUniforms.uPointerActive.value = THREE.MathUtils.lerp(
      cardUniforms.uPointerActive.value,
      pointerActive ? (prefersReducedMotion ? 0.2 : 1) : 0,
      smoothFactor,
    );
    cardUniforms.uPulse.value = pulse;
    cardUniforms.uClickPointer.value.copy(clickOrigin);
    cardUniforms.uPortalCharge.value = portalCharge;
    cardUniforms.uPortalDive.value = portalDive;

    starUniforms.uPointerActive.value = cardUniforms.uPointerActive.value;
    particleUniforms.uPointerActive.value = cardUniforms.uPointerActive.value;

    // Tight, high-contrast radiant Bloom: blazes intensely along the horizon disk & hero stars without fogging the pitch-black shadow.
    const edgeOnFlare = 1 - THREE.MathUtils.smoothstep(Math.abs(pose.elevation), 0.04, 0.28);
    bloomPass.strength = 0.44 + edgeOnFlare * 0.12 + pulse * 0.12 + portalCharge * 0.26 + portalDive * 0.46;
    bloomPass.threshold = Math.max(0.70, 0.90 - edgeOnFlare * 0.05 - portalCharge * 0.12 - portalDive * 0.20);

    // Enable optical radial warp pass ONLY during active charge, dive, or click shockwave.
    const warpActive =
      !prefersReducedMotion &&
      !qualityLevel &&
      (portalCharge > 0.005 || portalDive > 0.002 || pulse > 0.08);
    portalWarpPass.enabled = warpActive;
    if (warpActive) {
      portalWarpPass.uniforms.uCenter.value.set(
        THREE.MathUtils.clamp((tempProjected.x + 1) * 0.5, 0.08, 0.92),
        THREE.MathUtils.clamp((tempProjected.y + 1) * 0.5, 0.08, 0.92),
      );
      portalWarpPass.uniforms.uAspect.value = camera.aspect;
      portalWarpPass.uniforms.uCharge.value = portalCharge;
      portalWarpPass.uniforms.uDive.value = portalDive;
      portalWarpPass.uniforms.uPulse.value = pulse;
    }

    diskUniforms.uPointer.value.copy(pointerNdc);
    diskUniforms.uPointerActive.value = cardUniforms.uPointerActive.value;
    diskUniforms.uClickPointer.value.copy(clickOrigin);
    diskUniforms.uClickAge.value = clickAge;
    diskUniforms.uInteraction.value = prefersReducedMotion ? 0.15 : 1;

    if (pointerActive && (pointerMoved || Math.abs(targetProgress - smoothedProgress) > 1e-4) && frameCount % 3 === 0) {
      raycaster.setFromCamera(pointerNdc, camera);
      const visibleSheets = sheetMeshes.filter((mesh) => mesh.material.uniforms.uVisibility.value > 0.1);
      const sheetHit = raycaster.intersectObjects(visibleSheets, false)[0];
      const coreHit = raycaster.intersectObject(holeOccluder, false)[0];
      const nextHovered =
        sheetHit && (!coreHit || sheetHit.distance < coreHit.distance)
          ? sheetMeshes.indexOf(sheetHit.object as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>)
          : -1;

      if (nextHovered !== -1 && sheetHit) {
        const hoverUniforms = sheetMeshes[nextHovered].material.uniforms;
        if (nextHovered !== hoveredSheet || hoverUniforms.uHover.value.distanceTo(sheetHit.point) > 0.5) {
          lastHoverPulseTime = elapsedTime;
        }
        hoverUniforms.uHover.value.copy(sheetHit.point);
      }

      hoveredSheet = nextHovered;
      if (nextHovered === -1) {
        localRay.copy(raycaster.ray).applyMatrix4(invFieldMatrix);
        if (localRay.intersectPlane(diskPlane, planeHit) && planeHit.length() > 1.94 && planeHit.length() < 30) {
          hoveredSheet = 9;
        }
      }
      pointerMoved = false;
    }

    const corridorFocus = THREE.MathUtils.smoothstep(smoothedProgress, 0.68, 0.88);
    const peripheralDim = 1 - corridorFocus * 0.45;
    for (let i = 0; i < sheetMeshes.length; i++) {
      const uniforms = sheetMeshes[i].material.uniforms;
      uniforms.uHole.value.copy(holeLocalPos);
      // Keep formula ribbons whisper-subtle and cool-toned so the GPT-Astra star-arm galaxy leads the composition.
      uniforms.uVisibility.value =
        i >= 7
          ? THREE.MathUtils.smoothstep(smoothedProgress, 0.68, 0.78) * (0.15 + portalCharge * 0.24)
          : (i === 3 ? 0.10 : i % 2 === 0 ? 0.06 : 0.035) * peripheralDim;
      uniforms.uPointer.value.copy(pointerNdc);
      uniforms.uClickPointer.value.copy(clickOrigin);
      uniforms.uPointerActive.value = cardUniforms.uPointerActive.value;
      uniforms.uClickAge.value = clickAge;
      uniforms.uAspect.value = camera.aspect;
      uniforms.uInteraction.value = prefersReducedMotion ? 0.15 : 1;
      uniforms.uHoverStrength.value = THREE.MathUtils.lerp(
        uniforms.uHoverStrength.value,
        +(i === hoveredSheet),
        smoothFactor,
      );
      uniforms.uPulse.value = Math.min(1, (elapsedTime - lastHoverPulseTime) / 0.8);
      uniforms.uPortalCharge.value = portalCharge;
      uniforms.uPortalDive.value = portalDive;
    }

    if (isMiniTool) renderer.info.reset();
    try {
      composer.render();
    } catch {
      cancelAnimationFrame(rafId);
      contextLost = true;
      onFallback();
      return;
    }

    if (isMiniTool) {
      container.dataset.drawCalls = String(renderer.info.render.calls);
      container.dataset.triangles = String(renderer.info.render.triangles);
      container.dataset.bufferPixels = String(renderer.domElement.width * renderer.domElement.height);
      container.dataset.textureWidth = String((atlasTexture.image as HTMLCanvasElement).width);
      container.dataset.quality = qualityLevel ? 'low' : 'medium';

      if (frameCount > 30) {
        frameSampleCount++;
        frameSampleMs += rawDt * 1000;
      }
      if (frameSampleCount >= 60) {
        const avgMs = frameSampleMs / frameSampleCount;
        slowWindows = avgMs > (qualityLevel ? 80 : 48) ? slowWindows + 1 : 0;
        frameSampleCount = 0;
        frameSampleMs = 0;

        if (slowWindows >= 2) {
          slowWindows = 0;
          if (qualityLevel) {
            cancelAnimationFrame(rafId);
            contextLost = true;
            onFallback();
            return;
          }
          qualityLevel = 1;
          bloomPass.enabled = false;
          const oldAtlas = atlasTexture;
          atlasTexture = createAtlasTexture(1024);
          atlasTexture.anisotropy = renderer.capabilities.getMaxAnisotropy();
          for (const mesh of sheetMeshes) {
            mesh.material.uniforms.uAtlas.value = atlasTexture;
          }
          cardUniforms.uAtlas.value = atlasTexture;
          diskUniforms.uAtlas.value = atlasTexture;
          diskMesh.material.defines.ATLAS_W = '1024.0';
          diskMesh.material.defines.ATLAS_H = '768.0';
          diskMesh.material.needsUpdate = true;
          formulaCards.mesh.geometry.instanceCount = 48;
          backdrop.stars.geometry.setDrawRange(0, 8000);
          backdrop.nebula.visible = false;
          oldAtlas.dispose();
          onResize();
        }
      }
    }

    frameCount++;
    if (frameCount === 2) onReady();

    if (frameCount % 3 === 0) {
      container.dataset.progress = smoothedProgress.toFixed(5);
      container.dataset.time = elapsedTime.toFixed(2);
      container.dataset.camera = camera.position
        .toArray()
        .map((v) => v.toFixed(4))
        .join(',');
      container.dataset.hover = String(hoveredSheet);
      container.dataset.pulse = pulse.toFixed(3);
      container.dataset.equations = String(formulaCards.mesh.geometry.instanceCount);
      container.dataset.formulaVariants = '48';
      container.dataset.pixelRatio = String(pixelRatio);
      container.dataset.flowTime = timeUniform.value.toFixed(3);
      container.dataset.clickOrigin = clickOrigin
        .toArray()
        .map((v) => v.toFixed(3))
        .join(',');
      container.dataset.clickAge = clickAge.toFixed(3);
      container.dataset.holeOffset = holeOffsetTarget
        .toArray()
        .map((v) => v.toFixed(4))
        .join(',');
      container.dataset.fieldOrigin = fieldGroup.position.toArray().join(',');
      container.dataset.holeWorld = holeWorldPos
        .toArray()
        .map((v) => v.toFixed(4))
        .join(',');
      container.dataset.offscreenSources = String(offscreenSourceCount);
      container.dataset.dragging = String(activePointerId !== null);
    }
  }

  onScroll();
  if (isMiniTool) {
    renderer.info.autoReset = false;
    renderer.initTexture(atlasTexture);
    renderer.compile(scene, camera);
  }
  if (isVisible) {
    rafId = requestAnimationFrame(renderLoop);
  }

  return () => {
    if (disposed) return;
    disposed = true;
    cancelAnimationFrame(rafId);
    resizeObserver?.disconnect();
    window.removeEventListener('resize', onResize);
    window.removeEventListener('scroll', onScroll);
    container.removeEventListener('pointerdown', onCanvasPointerDown);
    window.removeEventListener('pointerup', onCanvasPointerRelease);
    window.removeEventListener('pointercancel', onCanvasPointerRelease);
    container.removeEventListener('dblclick', onCanvasDoubleClick);
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('click', onWindowClick);
    onHandlePointerRelease();
    onCanvasPointerRelease();
    dragHandle?.removeEventListener('pointerdown', onHandlePointerDown);
    dragHandle?.removeEventListener('pointerup', onHandlePointerRelease);
    dragHandle?.removeEventListener('pointercancel', onHandlePointerRelease);
    dragHandle?.removeEventListener('lostpointercapture', onHandlePointerRelease);
    dragHandle?.removeEventListener('keydown', onHandleKeyDown);
    document.documentElement.removeEventListener('pointerleave', onPointerLeave);
    window.removeEventListener('blur', onWindowBlur);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    if (reducedMotionQuery.removeEventListener) {
      reducedMotionQuery.removeEventListener('change', onReducedMotionChange);
    } else {
      reducedMotionQuery.removeListener(onReducedMotionChange);
    }
    renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
    renderer.domElement.removeEventListener('webglcontextrestored', onContextRestored);

    scene.traverse((obj) => {
      if (obj instanceof THREE.Mesh || obj instanceof THREE.Points) {
        obj.geometry.dispose();
        const materials = Array.isArray(obj.material) ? obj.material : [obj.material];
        materials.forEach((mat) => mat.dispose());
      }
    });
    atlasTexture.dispose();
    bloomPass.dispose();
    portalWarpPass.dispose();
    outputPass.dispose();
    composer.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
    renderer.domElement.remove();
  };
}
