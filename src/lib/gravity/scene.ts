/**
 * 引力黑洞场景总装。
 *
 * 图层顺序（由后到前）：
 *   1. 星云尘埃球（BackSide 大球，加法混合）
 *   2. 星点粒子
 *   3. 吸积盘 ray-march（全屏 quad，加法混合）
 *   4. 9 张弯曲公式曲面
 *   5. 实例化公式卡片
 *   6. 黑洞遮挡球（只写深度，不写颜色）
 *
 * 相机由滚动进度驱动，位置查 Catmull-Rom 关键帧表。
 */

import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';

import { COVER_SHEET_START, CURTAIN_SPEED_DEG, HOLE_RADIUS, TIME_SCALE, TRACE_STEPS_HIGH, TRACE_STEPS_LOW } from './constants';
import { cameraAt, scrollProgress } from './curves';
import { diskFragmentShader, diskVertexShader, sheetFragmentShader, sheetVertexShader } from './shaders';
import { createSheets } from './sheets';
import { createFormulaCards, createStarfield } from './background';
import { loadAtlasTexture } from './atlas';
import { createScrollSpring } from './spring';
import atlasSvg from 'virtual:formula-atlas';

export interface GravitySceneOptions {
  /** 场景挂载的容器 */
  container: HTMLElement;
  /** 首帧渲染完成（用于淡入） */
  onReady?: () => void;
  /** WebGL 不可用，需要降级 */
  onFallback?: () => void;
}

export interface GravitySceneHandle {
  dispose: () => void;
  /** 外部驱动：滚动进度 0~1 */
  setProgress: (value: number) => void;
  /** 外部驱动：黑洞拖拽偏移 */
  setDrag: (x: number, y: number) => void;
}

/** 加载公式图集并转成纹理 */
export async function prepareScene() {
  return loadAtlasTexture(atlasSvg);
}

export function createGravityScene(options: GravitySceneOptions): GravitySceneHandle {
  const { container, onReady, onFallback } = options;

  const compact = window.matchMedia('(max-width: 700px)').matches;
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  let prefersReduced = reducedMotion.matches;

  const width = container.clientWidth;
  const height = container.clientHeight;

  const renderer = new THREE.WebGLRenderer({
    antialias: false,
    powerPreference: 'high-performance',
    alpha: false,
  });
  renderer.setClearColor(0x000000, 1);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, compact ? 1.25 : 1.5));
  renderer.setSize(width, height);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1;
  renderer.domElement.setAttribute('role', 'img');
  renderer.domElement.setAttribute(
    'aria-label',
    '实时三维引力宇宙：吸积盘由数学公式构成，滚动前进，向上返回。'
  );
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const cameraGroup = new THREE.Group();
  scene.add(cameraGroup);

  // 整体略微倾斜，让盘面呈椭圆而不是一条线
  const baseQuaternion = new THREE.Quaternion().setFromAxisAngle(
    new THREE.Vector3(Math.cos(1.08), 0, -Math.sin(1.08)),
    -0.47
  );
  const upTilt = new THREE.Vector3(0, 1, 0).applyQuaternion(baseQuaternion);
  cameraGroup.quaternion.copy(baseQuaternion);

  const camera = new THREE.PerspectiveCamera(compact ? 65 : 46, width / height, 0.08, 220);
  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));

  // 泛光：阈值压低一些，让公式高光有更明显的辉光扩散，
  // 强度略升，整体画面不至于发闷
  const bloom = new UnrealBloomPass(new THREE.Vector2(width, height), 0.62, 0.42, 0.85);
  composer.addPass(bloom);

  const output = new ShaderPass(
    new THREE.ShaderMaterial({
      uniforms: { tDiffuse: { value: null } },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D tDiffuse;
        varying vec2 vUv;
        void main() {
          vec4 texel = texture2D(tDiffuse, vUv);
          gl_FragColor = texel;
        }
      `,
    })
  );
  composer.addPass(output);

  const timeUniform = { value: 0 };

  // —— 图层 ——
  const starfield = createStarfield(compact, renderer.getPixelRatio());
  scene.add(starfield.group);

  // 黑洞遮挡球：只写深度，让后面的盘面被正确遮住
  const occluder = new THREE.Mesh(
    new THREE.SphereGeometry(HOLE_RADIUS, compact ? 32 : 80, compact ? 24 : 48),
    new THREE.MeshBasicMaterial({ colorWrite: false })
  );
  cameraGroup.add(occluder);

  const cards = createFormulaCards(compact, null as unknown as THREE.Texture);
  cameraGroup.add(cards.mesh);

  const sheets = createSheets(compact, false);
  const sheetMaterials: THREE.ShaderMaterial[] = [];
  /** 每张曲面的基础可见度：7/8 是封面层，始终隐藏 */
  const sheetBaseVisibility: number[] = [];

  // —— 交互状态 ——
  const pointer = new THREE.Vector2(5, 5);
  const clickPointer = new THREE.Vector2();
  const pointerActive = { value: 0 };
  const pulse = { value: 0 };
  const clickAge = { value: 100 };

  /** 鼠标投影到黄道平面（世界 y=0）上的位置，驱动引力井 */
  const pointerWorld = new THREE.Vector3(0, 0, -999);
  /** 点击点在黄道平面上的位置，驱动扩散波纹 */
  const clickWorld = new THREE.Vector3(0, 0, -999);
  /** 鼠标引力井强度，进出时平滑过渡 */
  const pointerWell = { value: 0 };
  /** 累积盘面相位：点击时加速推进，而不是直接乘 uTime */
  let diskPhase = 0;
  /** 点击后的加速余量，指数衰减回 0 */
  let clickBoost = 0;

  const holeOffset = new THREE.Vector2();
  const dragTarget = new THREE.Vector2();
  const dragBase = new THREE.Vector2();

  let draggingPointerId: number | null = null;
  let dragMoved = false;
  let suppressClickUntil = 0;

  // —— 场景装配（需要等图集） ——
  let disposed = false;
  let rafId = 0;
  let lastTime = performance.now();
  let elapsed = 0;
  let curtainAngle = 0;
  let progressTarget = 0;
  const scrollSpring = createScrollSpring();
  let progressSmooth = 0;
  let firstFramePending = true;
  let disk: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial> | null = null;

  const pointerNdc = new THREE.Vector2();
  const inverseWorld = new THREE.Matrix4();
  const cameraRight = new THREE.Vector3();
  const cameraUp = new THREE.Vector3();
  const holeWorld = new THREE.Vector3();

  const setPointerFromEvent = (clientX: number, clientY: number, out: THREE.Vector2) => {
    out.set((clientX / window.innerWidth) * 2 - 1, 1 - (clientY / window.innerHeight) * 2);
    return out;
  };

  /**
   * 把屏幕 NDC 投影到黄道平面（世界 y=0），得到光线与赤道面的交点。
   * 这是鼠标引力井的落点；没有交点（视线与盘面平行）时退回一个远处哨兵值。
   */
  const rayScratch = new THREE.Vector3();
  function projectToDiskPlane(ndc: THREE.Vector2, out: THREE.Vector3) {
    if (Math.abs(ndc.x) > 1.5 || Math.abs(ndc.y) > 1.5) {
      out.set(0, 0, -999);
      return;
    }

    rayScratch.set(ndc.x, ndc.y, 0.5).unproject(camera).sub(camera.position).normalize();

    // 视线与盘面几乎平行时没有有意义的交点
    if (Math.abs(rayScratch.y) < 1e-3) {
      out.set(0, 0, -999);
      return;
    }

    const t = -camera.position.y / rayScratch.y;
    if (t <= 0) {
      out.set(0, 0, -999);
      return;
    }

    out.copy(camera.position).addScaledVector(rayScratch, t);
  }

  function updateCamera(progress: number) {
    const frame = cameraAt(progress, compact);
    camera.position.fromArray(frame.position).applyQuaternion(baseQuaternion);

    const target = new THREE.Vector3().fromArray(frame.target).applyQuaternion(baseQuaternion);

    // 接近末段时把 up 向量转向，避免镜头俯冲时画面翻转
    const blend = Math.exp(-(((progress - 0.65) / 0.1) ** 4));
    camera.up.set(0, 1, 0).lerp(upTilt, blend).normalize();

    const forward = target.clone().sub(camera.position).normalize();
    const rolled = upTilt.clone().applyAxisAngle(forward, 0.43);
    camera.up.lerp(rolled, THREE.MathUtils.smoothstep(progress, 0.73, 0.9)).normalize();
    camera.lookAt(target);

    // 鼠标 / 拖拽带来的轻微视差
    cameraRight.setFromMatrixColumn(camera.matrix, 0);
    const parallax = prefersReduced ? 0.015 : 0.3;
    camera.position
      .addScaledVector(cameraRight, dragTarget.x * parallax)
      .addScaledVector(new THREE.Vector3(0, 1, 0), dragTarget.y * parallax);
    camera.lookAt(target);
    camera.updateMatrixWorld();

    return { target, forward };
  }

  function render() {
    if (disposed) return;
    rafId = requestAnimationFrame(render);

    const now = performance.now();
    const rawDelta = (now - lastTime) / 1000;
    const delta = Math.min(rawDelta, 0.15);
    lastTime = now;

    // TIME_SCALE 让吸积盘旋转、卡片飞入、噪声流动一起慢下来。
    // 原站速度在桌面屏上偏快，公式来不及看清就被卷走了。
    const speed = prefersReduced ? 0.13 : TIME_SCALE;
    elapsed += Math.min(rawDelta, 1) * speed;
    timeUniform.value += Math.min(rawDelta, 1) * speed * (1 + pulse.value * 3);

    // 幕布旋转角（弧度），独立于场景时间，便于单独调
    curtainAngle += Math.min(rawDelta, 1) * speed * THREE.MathUtils.degToRad(CURTAIN_SPEED_DEG);

    // 滚动进度用弹簧推进：会略微过冲再回弹，产生惯性与阻尼感
    const smoothed = scrollSpring.step(delta);
    progressSmooth = smoothed;

    // 盘面相位：平时缓慢推进，点击后短时间加速（约 2 秒衰减完）
    clickBoost *= Math.exp(-delta * 1.15);
    if (clickBoost < 1e-3) clickBoost = 0;
    diskPhase += Math.min(rawDelta, 1) * speed * (0.34 + clickBoost * 1.9);

    // 点击波纹的年龄与强度必须逐帧推进，否则涟漪永远停在起点
    clickAge.value += delta;
    pulse.value *= Math.exp(-delta * 2.4);
    if (pulse.value < 1e-3) pulse.value = 0;

    // 鼠标引力井：进出时平滑过渡，避免突兀
    const wellTarget = pointerActive.value > 0.5 ? 1 : 0;
    pointerWell.value += (wellTarget - pointerWell.value) * (1 - Math.exp(-delta * 6));

    if (draggingPointerId === null) {
      holeOffset.lerp(pointer, 1 - Math.exp(-delta * 8));
    }

    const { forward } = updateCamera(progressSmooth);

    // 投影必须在相机矩阵更新之后，否则引力井会滞后一帧
    if (disk) {
      projectToDiskPlane(pointer, pointerWorld);
    }

    cameraRight.setFromMatrixColumn(camera.matrixWorld, 0);
    cameraUp.setFromMatrixColumn(camera.matrixWorld, 1);
    const holeWorld = new THREE.Vector3(holeOffset.x, holeOffset.y, 0);

    const tanFov = Math.tan((camera.fov * Math.PI) / 360);
    const pixelHeight = renderer.domElement.height;

    // 更新各图层 uniform
    starfield.update(camera, elapsed, curtainAngle);

    cards.material.uniforms.uTime.value = timeUniform.value;
    cards.material.uniforms.uRight.value.copy(cameraRight);
    cards.material.uniforms.uUp.value.copy(cameraUp);
    cards.material.uniforms.uPointer.value.copy(pointer);
    cards.material.uniforms.uClickPointer.value.copy(clickPointer);
    cards.material.uniforms.uPointerActive.value = pointerActive.value;
    cards.material.uniforms.uPulse.value = pulse.value;
    cards.material.uniforms.uTanFov.value = tanFov;
    cards.material.uniforms.uPixelHeight.value = pixelHeight;
    cards.material.uniforms.uAspect.value = camera.aspect;

    inverseWorld.copy(camera.matrixWorld).invert();

    for (const sheet of sheets) {
      sheet.update(camera, inverseWorld);
    }

    if (disk) {
      disk.material.uniforms.uEye.value.copy(camera.position);
      disk.material.uniforms.uRight.value.copy(cameraRight);
      disk.material.uniforms.uUp.value.copy(cameraUp);
      disk.material.uniforms.uForward.value.copy(forward);
      disk.material.uniforms.uTanFov.value = tanFov;
      disk.material.uniforms.uAspect.value = camera.aspect;
      disk.material.uniforms.uTime.value = timeUniform.value;
      disk.material.uniforms.uDiskPhase.value = diskPhase;
      disk.material.uniforms.uPulse.value = pulse.value;
      disk.material.uniforms.uPixelHeight.value = pixelHeight;
      disk.material.uniforms.uPointer.value.copy(pointer);
      disk.material.uniforms.uClickPointer.value.copy(clickPointer);
      disk.material.uniforms.uPointerActive.value = pointerActive.value;
      disk.material.uniforms.uClickAge.value = clickAge.value;
      disk.material.uniforms.uPointerWorld.value.copy(pointerWorld);
      disk.material.uniforms.uPointerWell.value = pointerWell.value;
      disk.material.uniforms.uClickWorld.value.copy(clickWorld);
    }

    for (let i = 0; i < sheetMaterials.length; i++) {
      const material = sheetMaterials[i];
      material.uniforms.uTime.value = timeUniform.value;
      material.uniforms.uHole.value.copy(holeWorld);
      material.uniforms.uPointer.value.copy(pointer);
      material.uniforms.uClickPointer.value.copy(clickPointer);
      material.uniforms.uPointerActive.value = pointerActive.value;
      material.uniforms.uClickAge.value = clickAge.value;
      material.uniforms.uAspect.value = camera.aspect;
      material.uniforms.uPulse.value = pulse.value;
      material.uniforms.uPointerWorld.value.copy(pointerWorld);
      material.uniforms.uPointerWell.value = pointerWell.value;
      material.uniforms.uClickWorld.value.copy(clickWorld);

      // 第三层：镜头越近越亮越清晰，远离时淡成半透明。
      // 这就是「刚贴近 → 半透明低亮 → 完全贴近 → 最高亮度」的层次感。
      // 下限给 0.45，否则远景里的丝带几乎看不见。
      const base = sheetBaseVisibility[i];
      if (base > 0) {
        const dist = camera.position.length();
        const proximity = THREE.MathUtils.clamp((32 - dist) / 18, 0.45, 1);
        material.uniforms.uVisibility.value = base * proximity;
      }
    }

    composer.render();

    if (firstFramePending) {
      firstFramePending = false;
      onReady?.();
    }
  }

  // —— 异步装配 ——
  (async () => {
    try {
      const texture = await loadAtlasTexture(atlasSvg);
      if (disposed) return;

      cards.material.uniforms.uAtlas.value = texture;

      // 吸积盘
      const diskMaterial = new THREE.ShaderMaterial({
        vertexShader: diskVertexShader,
        fragmentShader: diskFragmentShader,
        defines: {
          TRACE_STEPS: compact ? TRACE_STEPS_LOW : TRACE_STEPS_HIGH,
          HOLE_RADIUS: HOLE_RADIUS.toFixed(3),
          TRACE_FAR: '36.2',
          ATLAS_W: texture.image.width.toFixed(1),
          ATLAS_H: texture.image.height.toFixed(1),
        },
        uniforms: {
          uEye: { value: new THREE.Vector3() },
          uRight: { value: new THREE.Vector3(1, 0, 0) },
          uUp: { value: new THREE.Vector3(0, 1, 0) },
          uForward: { value: new THREE.Vector3(0, 0, -1) },
          uAspect: { value: camera.aspect },
          uTanFov: { value: 0.5 },
          uTime: timeUniform,
          uDiskPhase: { value: 0 },
          uPointerWorld: { value: pointerWorld },
          uPointerWell: pointerWell,
          uClickWorld: { value: clickWorld },
          uAtlas: { value: texture },
          uPulse: pulse,
          uPointer: { value: pointer },
          uPointerActive: pointerActive,
          uClickPointer: { value: clickPointer },
          uClickAge: clickAge,
          uInteraction: { value: 1 },
          uPixelHeight: { value: 1080 },
        },
        transparent: true,
        depthTest: false,
        depthWrite: false,
        blending: THREE.CustomBlending,
        blendSrc: THREE.OneFactor,
        blendDst: THREE.OneMinusSrcAlphaFactor,
      });

      disk = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), diskMaterial);
      disk.frustumCulled = false;
      disk.renderOrder = -1;
      scene.add(disk);

      // 弯曲公式曲面
      sheets.forEach((handle, index) => {
        // 原站：封面层用 0xe8d5b4，其余统一 0xdec79b
        const isCover = index >= COVER_SHEET_START;
        const sheetColor = isCover ? 0xe8d5b4 : 0xdec79b;

        const material = new THREE.ShaderMaterial({
          vertexShader: sheetVertexShader,
          fragmentShader: sheetFragmentShader,
          defines: { HOLE_RADIUS: HOLE_RADIUS.toFixed(3) },
          uniforms: {
            uTime: timeUniform,
            uAtlas: { value: texture },
            uColor: { value: new THREE.Color(sheetColor) },
            uHole: { value: new THREE.Vector3() },
            // —— 以下 uniform 全部照搬原站 ——
            uRepeat: {
              value: new THREE.Vector2(
                isCover ? 1 / 6 : index === 3 ? 1 / 10 : 1 / 12,
                isCover ? 1 / 4.5 : index === 3 ? 1 / 7.5 : 1 / 9
              ),
            },
            uAtlasOffset: {
              value: new THREE.Vector2(index * 0.173, ((index * 5) % 12) / 12),
            },
            uFlow: { value: isCover ? -0.055 : 0.055 },
            uBandWidth: { value: 4 },
            // 封面层默认隐藏
            uVisibility: { value: isCover ? 0 : 1 },
            uPointer: { value: pointer },
            uClickPointer: { value: clickPointer },
            uPointerActive: pointerActive,
            uClickAge: clickAge,
            uAspect: { value: camera.aspect },
            uInteraction: { value: 1 },
            uPointerWorld: { value: pointerWorld },
            uPointerWell: pointerWell,
            uClickWorld: { value: clickWorld },
            uHover: { value: new THREE.Vector3(1000, 1000, 1000) },
            uHoverStrength: { value: 0 },
            uPulse: pulse,
          },
          transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
        forceSinglePass: true,
      });

      const mesh = new THREE.Mesh(handle.geometry, material);
      mesh.frustumCulled = false;
      cameraGroup.add(mesh);
      sheetMaterials.push(material);
      sheetBaseVisibility.push(isCover ? 0 : 1);
    });

      // 首帧编译，避免第一次滚动时卡顿
      renderer.compile(scene, camera);
      onReady?.();
    } catch (error) {
      console.warn('Gravity Journey: 场景装配失败', error);
      onFallback?.();
    }
  })();

  // —— 事件绑定 ——
  const onScroll = () => {
    progressTarget = scrollProgress(
      window.scrollY,
      document.documentElement.scrollHeight,
      window.innerHeight
    );
    // 目标值交给弹簧，实际进度由 step() 带阻尼地追上去
    scrollSpring.setTarget(progressTarget);
    container.dataset.exploring = progressTarget > 0.005 ? 'true' : 'false';
  };

  const onPointerMove = (event: PointerEvent) => {
    if (draggingPointerId === event.pointerId) {
      setPointerFromEvent(event.clientX, event.clientY, pointerNdc);
      const dx = pointerNdc.x - dragBase.x;
      const dy = pointerNdc.y - dragBase.y;
      if (Math.hypot((dx * container.clientWidth) / 2, (dy * container.clientHeight) / 2) > 4) {
        dragMoved = true;
      }
      if (dragMoved) {
        dragTarget.set(
          THREE.MathUtils.clamp(holeOffset.x + dx, -0.7, 0.7),
          THREE.MathUtils.clamp(holeOffset.y + dy, -0.7, 0.7)
        );
      }
      return;
    }
    if (event.pointerType !== 'touch') {
      setPointerFromEvent(event.clientX, event.clientY, pointer);
      pointerActive.value = 1;
    }
  };

  const onPointerLeave = () => {
    pointer.set(0, 0);
    pointerActive.value = 0;
  };

  const onPointerDown = (event: PointerEvent) => {
    if (!event.isPrimary || event.button !== 0 || draggingPointerId !== null) return;
    draggingPointerId = event.pointerId;
    dragMoved = false;
    setPointerFromEvent(event.clientX, event.clientY, dragBase);
    dragTarget.copy(holeOffset);
    pointerActive.value = 0;
  };

  const onPointerUp = (event?: PointerEvent) => {
    if (draggingPointerId === null) return;
    draggingPointerId = null;
    // 刚拖完的那一下不要触发点击涟漪
    suppressClickUntil = dragMoved && event?.type === 'pointerup' ? performance.now() + 500 : 0;
    dragMoved = false;
  };

  const onClick = (event: MouseEvent) => {
    if (performance.now() < suppressClickUntil) {
      suppressClickUntil = 0;
      return;
    }
    setPointerFromEvent(event.clientX, event.clientY, clickPointer);
    pulse.value = 1;
    clickAge.value = 0;

    // 点击 = 盘面短促加速 + 一圈向外扩散的引力波
    clickBoost = 1;
    projectToDiskPlane(clickPointer, clickWorld);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const map: Record<string, [number, number]> = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, 1],
      ArrowDown: [0, -1],
    };
    const dir = map[event.key];
    if (!dir) return;
    event.preventDefault();
    const step = event.shiftKey ? 0.1 : 0.035;
    dragTarget.set(
      THREE.MathUtils.clamp(dragTarget.x + dir[0] * step, -0.7, 0.7),
      THREE.MathUtils.clamp(dragTarget.y + dir[1] * step, -0.7, 0.7)
    );
  };

  const onVisibility = () => {
    if (document.hidden) {
      cancelAnimationFrame(rafId);
    } else {
      lastTime = performance.now();
      rafId = requestAnimationFrame(render);
    }
  };

  const onMotionChange = () => {
    prefersReduced = reducedMotion.matches;
  };

  const onResize = () => {
    const w = container.clientWidth;
    const h = container.clientHeight;
    if (!w || !h) return;
    camera.aspect = w / h;
    camera.fov = w / h < 0.8 ? 65 : 46;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h);
    composer.setSize(w, h);
    onScroll();
  };

  const resizeObserver = new ResizeObserver(onResize);
  resizeObserver.observe(container);

  window.addEventListener('resize', onResize);
  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('pointermove', onPointerMove, { passive: true });
  window.addEventListener('click', onClick);
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('blur', () => onPointerUp());
  document.documentElement.addEventListener('pointerleave', onPointerLeave);
  document.addEventListener('visibilitychange', onVisibility);
  if (reducedMotion.addEventListener) {
    reducedMotion.addEventListener('change', onMotionChange);
  }

  const handleElement = document.querySelector<HTMLElement>('[data-gravity-drag-handle]');
  handleElement?.addEventListener('pointerdown', onPointerDown);
  handleElement?.addEventListener('pointerup', onPointerUp);
  handleElement?.addEventListener('pointercancel', onPointerUp);
  handleElement?.addEventListener('keydown', onKeyDown as EventListener);

  onScroll();
  rafId = requestAnimationFrame(render);

  return {
    setProgress(value: number) {
      progressTarget = THREE.MathUtils.clamp(value, 0, 1);
      scrollSpring.setTarget(progressTarget);
    },
    setDrag(x: number, y: number) {
      dragTarget.set(
        THREE.MathUtils.clamp(x, -0.7, 0.7),
        THREE.MathUtils.clamp(y, -0.7, 0.7)
      );
    },
    dispose() {
      disposed = true;
      cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
      window.removeEventListener('resize', onResize);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('click', onClick);
      window.removeEventListener('keydown', onKeyDown);
      document.documentElement.removeEventListener('pointerleave', onPointerLeave);
      document.removeEventListener('visibilitychange', onVisibility);
      handleElement?.removeEventListener('pointerdown', onPointerDown);
      handleElement?.removeEventListener('pointerup', onPointerUp);
      handleElement?.removeEventListener('pointercancel', onPointerUp);

      scene.traverse((object) => {
        if (object instanceof THREE.Mesh || object instanceof THREE.Points) {
          object.geometry.dispose();
          const materials = Array.isArray(object.material) ? object.material : [object.material];
          materials.forEach((m) => m.dispose());
        }
      });
      composer.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
    },
  };
}

// 由 Vite 在构建时注入的图集 SVG（类型见 src/env.d.ts）
