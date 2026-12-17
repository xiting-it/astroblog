/**
 * 天文精密观测站画布引擎：
 * 1. 主视觉三维浑天仪 + 宇宙微波背景辐射（CMB）各向异性核心 + 球面经纬电枢网
 * 2. 电枢球画布群（三联精密观测微画布）：
 *    - CMB 普朗克角功率谱曲线（C_ℓ 声学峰）
 *    - 三维经纬电枢球线框（Armature Geodesic Globe）
 *    - 引力相空间李萨如轨迹（Orbital Phase Trace）
 *
 * 所有画布共享单一 rAF 循环，支持 DPR 锐利渲染、页面隐藏自动暂停、
 * 减弱动态静态降级，以及 ClientRouter 切页完整释放。
 */

export interface ObservatoryMountOptions {
  armillaryCanvas: HTMLCanvasElement;
  telemetryEl?: HTMLElement | null;
  cmbCanvas?: HTMLCanvasElement | null;
  armatureCanvas?: HTMLCanvasElement | null;
  phaseCanvas?: HTMLCanvasElement | null;
}

export interface ObservatoryHandle {
  /** 切换文章分类时平滑改变电枢球倾角，形成视觉联动 */
  setSectorIndex: (index: number) => void;
  dispose: () => void;
}

interface Vec3 {
  x: number;
  y: number;
  z: number;
}

function rotateXYZ(p: Vec3, rx: number, ry: number, rz: number): Vec3 {
  // Rotate around Y (yaw)
  const cy = Math.cos(ry);
  const sy = Math.sin(ry);
  const x1 = p.x * cy + p.z * sy;
  const z1 = -p.x * sy + p.z * cy;
  const y1 = p.y;

  // Rotate around X (pitch)
  const cx = Math.cos(rx);
  const sx = Math.sin(rx);
  const y2 = y1 * cx - z1 * sx;
  const z2 = y1 * sx + z1 * cx;
  const x2 = x1;

  // Rotate around Z (roll)
  const cz = Math.cos(rz);
  const sz = Math.sin(rz);
  return {
    x: x2 * cz - y2 * sz,
    y: x2 * sz + y2 * cz,
    z: z2,
  };
}

/** 轻量确定性 2D 值噪声 + FBM，用于离线烘焙普朗克 CMB 温度涨落图 */
function hash2(x: number, y: number): number {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

function noise2(x: number, y: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = hash2(ix, iy);
  const b = hash2(ix + 1, iy);
  const c = hash2(ix, iy + 1);
  const d = hash2(ix + 1, iy + 1);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

function fbm2(x: number, y: number): number {
  let v = 0;
  let amp = 0.52;
  let freq = 1;
  for (let i = 0; i < 4; i++) {
    v += amp * noise2(x * freq, y * freq);
    freq *= 2.08;
    amp *= 0.48;
  }
  return v;
}

/** 烘焙一张圆形普朗克宇宙微波背景辐射（CMB）温度各向异性离屏纹理 */
function createCmbCoreSprite(size: number): HTMLCanvasElement {
  const off = document.createElement('canvas');
  off.width = size;
  off.height = size;
  const ctx = off.getContext('2d');
  if (!ctx) return off;

  const img = ctx.createImageData(size, size);
  const data = img.data;
  const half = size * 0.5;

  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      const nx = (px - half) / half;
      const ny = (py - half) / half;
      const r2 = nx * nx + ny * ny;
      if (r2 > 1) continue;

      // 球面法向映射（球极投影让斑块沿球体边缘自然透视收拢）
      const nz = Math.sqrt(Math.max(0, 1 - r2));
      const lon = Math.atan2(nx, nz) * 2.1;
      const lat = Math.asin(Math.max(-1, Math.min(1, ny))) * 2.1;

      const n1 = fbm2(lon * 2.4 + 4.1, lat * 2.4 - 2.3);
      const n2 = fbm2(lon * 5.2 - 1.7 + n1 * 1.4, lat * 5.2 + 3.2 - n1 * 1.2);
      const t = Math.max(0, Math.min(1, n1 * 0.55 + n2 * 0.58 - 0.14));

      // 克制的天文普朗克色标：深靛夜空 -> 冰川蓝 -> 星钻白 -> 极克制暖杏热点
      let r: number;
      let g: number;
      let b: number;
      if (t < 0.36) {
        const k = t / 0.36;
        r = 10 + k * 24;
        g = 22 + k * 54;
        b = 48 + k * 96;
      } else if (t < 0.68) {
        const k = (t - 0.36) / 0.32;
        r = 34 + k * 102;
        g = 76 + k * 112;
        b = 144 + k * 96;
      } else if (t < 0.86) {
        const k = (t - 0.68) / 0.18;
        r = 136 + k * 96;
        g = 188 + k * 42;
        b = 240 - k * 18;
      } else {
        const k = (t - 0.86) / 0.14;
        r = 232 + k * 20;
        g = 230 - k * 52;
        b = 222 - k * 92;
      }

      // 球面边缘柔光与中心微透视明暗
      const limb = Math.pow(nz, 0.58);
      const edgeRim = Math.pow(1 - nz, 3.2) * 0.65;
      const alpha = Math.min(1, (0.28 + t * 0.44) * limb + edgeRim * 0.48);

      const idx = (py * size + px) * 4;
      data[idx] = Math.min(255, Math.round(r + edgeRim * 95));
      data[idx + 1] = Math.min(255, Math.round(g + edgeRim * 125));
      data[idx + 2] = Math.min(255, Math.round(b + edgeRim * 160));
      data[idx + 3] = Math.min(255, Math.round(alpha * 215));
    }
  }

  ctx.putImageData(img, 0, 0);
  return off;
}

function sizeCanvas(canvas: HTMLCanvasElement): { ctx: CanvasRenderingContext2D | null; w: number; h: number } {
  const ctx = canvas.getContext('2d');
  const w = canvas.clientWidth || 300;
  const h = canvas.clientHeight || 160;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const targetW = Math.round(w * dpr);
  const targetH = Math.round(h * dpr);
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }
  if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h };
}

/** 绘制真实三维经线环（先立于经度面再整体施加 pitch/yaw，避免平面自转坍缩） */
function drawMeridian3D(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  longitude: number,
  rx: number,
  ry: number,
  segments: number,
  frontStyle: string,
  backStyle: string,
  lineWidth: number,
) {
  const fov = radius * 4.2;
  const cosLon = Math.cos(longitude);
  const sinLon = Math.sin(longitude);
  let prevX = 0;
  let prevY = 0;
  let prevZ = 0;

  for (let i = 0; i <= segments; i++) {
    const theta = (i / segments) * Math.PI * 2;
    const cT = Math.cos(theta);
    const sT = Math.sin(theta);
    const pt = rotateXYZ({ x: cT * cosLon * radius, y: sT * radius, z: cT * sinLon * radius }, rx, ry, 0);
    const persp = fov / (fov - pt.z);
    const sx = cx + pt.x * persp;
    const sy = cy + pt.y * persp;

    if (i > 0) {
      const avgZ = (prevZ + pt.z) * 0.5;
      ctx.beginPath();
      ctx.moveTo(prevX, prevY);
      ctx.lineTo(sx, sy);
      ctx.strokeStyle = avgZ >= 0 ? frontStyle : backStyle;
      ctx.lineWidth = avgZ >= 0 ? lineWidth : lineWidth * 0.72;
      ctx.stroke();
    }

    prevX = sx;
    prevY = sy;
    prevZ = pt.z;
  }
}

/** 绘制带深度淡入淡出的三维圆环（浑天仪 / 纬线环通用） */
function drawRing3D(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  rx: number,
  ry: number,
  rz: number,
  segments: number,
  frontStyle: string,
  backStyle: string,
  lineWidth: number,
  tickCount = 0,
  tickLen = 4,
) {
  const fov = radius * 4.2;
  let prevX = 0;
  let prevY = 0;
  let prevZ = 0;

  for (let i = 0; i <= segments; i++) {
    const theta = (i / segments) * Math.PI * 2;
    const pt = rotateXYZ({ x: Math.cos(theta) * radius, y: 0, z: Math.sin(theta) * radius }, rx, ry, rz);
    const persp = fov / (fov - pt.z);
    const sx = cx + pt.x * persp;
    const sy = cy + pt.y * persp;

    if (i > 0) {
      const avgZ = (prevZ + pt.z) * 0.5;
      ctx.beginPath();
      ctx.moveTo(prevX, prevY);
      ctx.lineTo(sx, sy);
      ctx.strokeStyle = avgZ >= 0 ? frontStyle : backStyle;
      ctx.lineWidth = avgZ >= 0 ? lineWidth : lineWidth * 0.72;
      ctx.stroke();
    }

    prevX = sx;
    prevY = sy;
    prevZ = pt.z;
  }

  // 浑天仪精密角度刻度线
  if (tickCount > 0) {
    for (let t = 0; t < tickCount; t++) {
      const theta = (t / tickCount) * Math.PI * 2;
      const major = t % 6 === 0;
      const len = major ? tickLen * 1.85 : tickLen;
      const p0 = rotateXYZ({ x: Math.cos(theta) * (radius - len), y: 0, z: Math.sin(theta) * (radius - len) }, rx, ry, rz);
      const p1 = rotateXYZ({ x: Math.cos(theta) * radius, y: 0, z: Math.sin(theta) * radius }, rx, ry, rz);
      const depth = (p0.z + p1.z) * 0.5;
      if (depth < -radius * 0.35) continue;

      const s0 = fov / (fov - p0.z);
      const s1 = fov / (fov - p1.z);
      ctx.beginPath();
      ctx.moveTo(cx + p0.x * s0, cy + p0.y * s0);
      ctx.lineTo(cx + p1.x * s1, cy + p1.y * s1);
      ctx.strokeStyle = major
        ? depth >= 0
          ? 'rgba(224, 240, 255, 0.65)'
          : 'rgba(158, 200, 255, 0.2)'
        : depth >= 0
          ? 'rgba(168, 206, 255, 0.32)'
          : 'rgba(158, 200, 255, 0.1)';
      ctx.lineWidth = major ? 0.95 : 0.65;
      ctx.stroke();
    }
  }
}

export function mountObservatory(options: ObservatoryMountOptions): ObservatoryHandle {
  const { armillaryCanvas, telemetryEl, cmbCanvas, armatureCanvas, phaseCanvas } = options;
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const cmbSprite = createCmbCoreSprite(220);

  let disposed = false;
  let rafId = 0;
  let elapsed = 0;
  let last = performance.now();
  let frame = 0;

  // 鼠标温和联动倾角 + 连续阻尼角速度（绝无点击重置/跳变）
  let targetMouseX = 0;
  let targetMouseY = 0;
  let smoothMouseX = 0;
  let smoothMouseY = 0;
  let sectorTiltTarget = 0;
  let sectorTiltSmooth = 0;
  let gimbalSpinBoost = 0;
  let extraGimbalPhase = 0;

  const onMove = (e: PointerEvent) => {
    if (e.pointerType === 'touch' || reduced) return;
    targetMouseX = (e.clientX / Math.max(1, window.innerWidth)) * 2 - 1;
    targetMouseY = (e.clientY / Math.max(1, window.innerHeight)) * 2 - 1;
  };

  const onLeave = () => {
    targetMouseX = 0;
    targetMouseY = 0;
  };

  // 点击仅给浑天仪一个极轻微的连续角速度推力，绝不打断或重置任何动画
  const onDown = (e: PointerEvent) => {
    if (reduced || (e.pointerType === 'mouse' && e.button !== 0)) return;
    gimbalSpinBoost = Math.min(gimbalSpinBoost + 0.28, 0.72);
  };

  const drawArmillary = () => {
    const { ctx, w, h } = sizeCanvas(armillaryCanvas);
    if (!ctx) return;
    ctx.clearRect(0, 0, w, h);

    const cx = w * 0.5;
    const cy = h * 0.5;
    const R = Math.min(w, h) * 0.42;
    const coreR = R * 0.52;

    const baseYaw = elapsed * 0.14 + extraGimbalPhase + smoothMouseX * 0.48;
    const basePitch = 0.32 + smoothMouseY * 0.34;

    // 1) 极淡外圈观测十字标尺（天文仪器坐标系）
    ctx.save();
    ctx.strokeStyle = 'rgba(158, 200, 255, 0.09)';
    ctx.lineWidth = 0.75;
    ctx.beginPath();
    ctx.arc(cx, cy, R * 1.12, 0, Math.PI * 2);
    ctx.stroke();

    // 四个方位微刻度
    for (let k = 0; k < 4; k++) {
      const a = (k * Math.PI) / 2;
      const r0 = R * 1.08;
      const r1 = R * 1.16;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
      ctx.lineTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
      ctx.strokeStyle = 'rgba(196, 224, 255, 0.28)';
      ctx.stroke();
    }
    ctx.restore();

    // 2) 宇宙微波背景辐射（CMB）球形各向异性核心（缓慢自转）
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, coreR, 0, Math.PI * 2);
    ctx.clip();

    const coreGlow = ctx.createRadialGradient(cx - coreR * 0.22, cy - coreR * 0.24, coreR * 0.1, cx, cy, coreR * 1.05);
    coreGlow.addColorStop(0, 'rgba(168, 208, 255, 0.16)');
    coreGlow.addColorStop(0.55, 'rgba(56, 108, 198, 0.09)');
    coreGlow.addColorStop(1, 'rgba(8, 14, 28, 0.48)');
    ctx.fillStyle = coreGlow;
    ctx.fillRect(cx - coreR, cy - coreR, coreR * 2, coreR * 2);

    ctx.translate(cx, cy);
    ctx.rotate(elapsed * 0.045 + smoothMouseX * 0.18);
    ctx.globalAlpha = 0.78;
    ctx.drawImage(cmbSprite, -coreR, -coreR, coreR * 2, coreR * 2);
    ctx.restore();

    // CMB 核心极细大气光子边缘
    ctx.beginPath();
    ctx.arc(cx, cy, coreR, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(190, 222, 255, 0.35)';
    ctx.lineWidth = 0.85;
    ctx.stroke();

    // 3) 包裹 CMB 核心的精密电枢经纬网（Armature Meridian Cage）
    const cageR = coreR * 1.06;
    for (let m = 0; m < 6; m++) {
      const mAngle = (m / 6) * Math.PI;
      drawMeridian3D(
        ctx,
        cx,
        cy,
        cageR,
        mAngle,
        basePitch,
        baseYaw,
        44,
        'rgba(176, 214, 255, 0.24)',
        'rgba(120, 164, 224, 0.06)',
        0.65,
      );
    }
    // 两条纬线电枢环
    for (const latFactor of [-0.45, 0.45]) {
      const latR = cageR * Math.cos(latFactor * Math.PI * 0.5);
      const yShift = Math.sin(latFactor * Math.PI * 0.5) * cageR;
      const shiftedCenter = rotateXYZ({ x: 0, y: yShift, z: 0 }, basePitch, baseYaw, 0);
      drawRing3D(
        ctx,
        cx + shiftedCenter.x,
        cy + shiftedCenter.y,
        latR,
        basePitch,
        baseYaw,
        0,
        40,
        'rgba(168, 208, 255, 0.16)',
        'rgba(120, 164, 224, 0.05)',
        0.6,
      );
    }

    // 4) 浑天仪四重嵌套万向环（子午环 / 赤道环 / 黄道斜环 / 内时圈）
    // 外层子午基准环（带 72 格精密角度刻度）
    drawRing3D(
      ctx,
      cx,
      cy,
      R * 1.0,
      basePitch * 0.55 + 0.18,
      baseYaw * 0.35 + 0.42,
      Math.PI * 0.46,
      84,
      'rgba(220, 238, 255, 0.52)',
      'rgba(130, 174, 232, 0.14)',
      1.05,
      72,
      4.5,
    );

    // 赤道刻度环（缓慢顺向旋转）
    drawRing3D(
      ctx,
      cx,
      cy,
      R * 0.88,
      basePitch + 0.06,
      baseYaw * 0.85,
      0.08,
      80,
      'rgba(176, 214, 255, 0.62)',
      'rgba(116, 162, 224, 0.15)',
      1.1,
      48,
      3.8,
    );

    // 黄道倾角主环（23.4° 斜交，亮银星白高光，呼应黑洞吸积倾角）
    drawRing3D(
      ctx,
      cx,
      cy,
      R * 0.78,
      basePitch - 0.41,
      -baseYaw * 0.65 + 0.7,
      0.41,
      76,
      'rgba(244, 249, 255, 0.78)',
      'rgba(154, 198, 255, 0.18)',
      1.25,
      36,
      3.2,
    );

    // 内层极轴微调环
    drawRing3D(
      ctx,
      cx,
      cy,
      R * 0.66,
      basePitch + 0.52,
      baseYaw * 1.25,
      -0.32,
      64,
      'rgba(158, 200, 255, 0.38)',
      'rgba(110, 152, 212, 0.10)',
      0.85,
    );

    // 5) 浑天仪南北极轴细针 + 黄道春分/秋分交点星钻微标
    const fov = R * 4.2;
    const poleN = rotateXYZ({ x: 0, y: -R * 1.06, z: 0 }, basePitch + 0.06, baseYaw * 0.85, 0.08);
    const poleS = rotateXYZ({ x: 0, y: R * 1.06, z: 0 }, basePitch + 0.06, baseYaw * 0.85, 0.08);
    const sN = fov / (fov - poleN.z);
    const sS = fov / (fov - poleS.z);

    ctx.beginPath();
    ctx.moveTo(cx + poleN.x * sN, cy + poleN.y * sN);
    ctx.lineTo(cx + poleS.x * sS, cy + poleS.y * sS);
    ctx.strokeStyle = 'rgba(206, 230, 255, 0.24)';
    ctx.lineWidth = 0.75;
    ctx.stroke();

    // 3 颗沿轨道精确运行的观测节点（白 / 冰蓝 / 暖杏，呼应门户星色）
    const nodes: Array<{ r: number; ang: number; rx: number; ry: number; rz: number; rgb: string; rad: number }> = [
      { r: R * 0.78, ang: elapsed * 0.52, rx: basePitch - 0.41, ry: -baseYaw * 0.65 + 0.7, rz: 0.41, rgb: '245, 250, 255', rad: 2.6 },
      { r: R * 0.88, ang: -elapsed * 0.38 + 2.1, rx: basePitch + 0.06, ry: baseYaw * 0.85, rz: 0.08, rgb: '158, 204, 255', rad: 2.2 },
      { r: R * 0.78, ang: elapsed * 0.52 + Math.PI, rx: basePitch - 0.41, ry: -baseYaw * 0.65 + 0.7, rz: 0.41, rgb: '255, 192, 146', rad: 2.3 },
    ];
    for (const node of nodes) {
      const p = rotateXYZ({ x: Math.cos(node.ang) * node.r, y: 0, z: Math.sin(node.ang) * node.r }, node.rx, node.ry, node.rz);
      const sp = fov / (fov - p.z);
      const nx = cx + p.x * sp;
      const ny = cy + p.y * sp;
      const depthAlpha = p.z >= 0 ? 1 : 0.4;

      const glow = ctx.createRadialGradient(nx, ny, 0, nx, ny, node.rad * 4.5);
      glow.addColorStop(0, `rgba(255, 255, 255, ${depthAlpha.toFixed(2)})`);
      glow.addColorStop(0.35, `rgba(${node.rgb}, ${(depthAlpha * 0.6).toFixed(2)})`);
      glow.addColorStop(1, `rgba(${node.rgb}, 0)`);
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(nx, ny, node.rad * 4.5, 0, Math.PI * 2);
      ctx.fill();
    }

    // 更新底部实时天文坐标读数（低频节流避免 DOM 抖动）
    if (telemetryEl && frame % 4 === 0) {
      const raTotalMin = (((baseYaw * 180) / Math.PI) * 4 + 868) % 1440;
      const raPos = raTotalMin < 0 ? raTotalMin + 1440 : raTotalMin;
      const raH = Math.floor(raPos / 60)
        .toString()
        .padStart(2, '0');
      const raM = Math.floor(raPos % 60)
        .toString()
        .padStart(2, '0');
      const decDeg = Math.round(((basePitch - 0.1) * 180) / Math.PI);
      const decSign = decDeg >= 0 ? '+' : '-';
      const decAbs = Math.abs(decDeg).toString().padStart(2, '0');
      telemetryEl.textContent = `RA ${raH}h ${raM}m · DEC ${decSign}${decAbs}° · T_CMB 2.725 K`;
    }
  };

  /** 画布群 01：普朗克 CMB 角功率谱（ℓ = 2..2000 声学峰曲线） */
  const drawCmbSpectrum = () => {
    if (!cmbCanvas) return;
    const { ctx, w, h } = sizeCanvas(cmbCanvas);
    if (!ctx) return;
    ctx.clearRect(0, 0, w, h);

    const padX = 10;
    const baseY = h - 14;
    const usableW = w - padX * 2;
    const usableH = h - 26;

    // 极细基准坐标网格
    ctx.strokeStyle = 'rgba(158, 200, 255, 0.1)';
    ctx.lineWidth = 0.7;
    ctx.beginPath();
    ctx.moveTo(padX, baseY);
    ctx.lineTo(w - padX, baseY);
    ctx.moveTo(padX, baseY - usableH * 0.5);
    ctx.lineTo(w - padX, baseY - usableH * 0.5);
    ctx.stroke();

    // 经典 CMB 声学峰包络（主峰 ℓ≈220 + 次峰 ℓ≈540 + 第三峰 ℓ≈810 + 丝绸阻尼尾）
    const evalPeak = (u: number): number => {
      const breathe = 1 + 0.04 * Math.sin(elapsed * 0.9 + u * 5);
      const p0 = 0.16 * Math.exp(-Math.pow((u - 0.06) / 0.07, 2));
      const p1 = 0.94 * Math.exp(-Math.pow((u - 0.28) / 0.085, 2));
      const p2 = 0.46 * Math.exp(-Math.pow((u - 0.52) / 0.075, 2));
      const p3 = 0.36 * Math.exp(-Math.pow((u - 0.71) / 0.07, 2));
      const p4 = 0.16 * Math.exp(-Math.pow((u - 0.87) / 0.065, 2));
      const ripple = 0.015 * Math.sin(u * 26 - elapsed * 1.4) * (1 - u * 0.6);
      return Math.max(0.02, Math.min(1, (p0 + p1 + p2 + p3 + p4 + ripple) * breathe));
    };

    const steps = 96;
    ctx.beginPath();
    for (let i = 0; i <= steps; i++) {
      const u = i / steps;
      const x = padX + u * usableW;
      const y = baseY - evalPeak(u) * usableH;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    const lineGrad = ctx.createLinearGradient(padX, 0, w - padX, 0);
    lineGrad.addColorStop(0, 'rgba(130, 182, 255, 0.45)');
    lineGrad.addColorStop(0.28, 'rgba(244, 249, 255, 0.95)');
    lineGrad.addColorStop(0.65, 'rgba(164, 206, 255, 0.78)');
    lineGrad.addColorStop(1, 'rgba(255, 192, 146, 0.55)');
    ctx.strokeStyle = lineGrad;
    ctx.lineWidth = 1.35;
    ctx.stroke();

    // 曲线下方极淡蓝白填充
    ctx.lineTo(w - padX, baseY);
    ctx.lineTo(padX, baseY);
    ctx.closePath();
    const fillGrad = ctx.createLinearGradient(0, baseY - usableH, 0, baseY);
    fillGrad.addColorStop(0, 'rgba(158, 200, 255, 0.16)');
    fillGrad.addColorStop(1, 'rgba(158, 200, 255, 0.0)');
    ctx.fillStyle = fillGrad;
    ctx.fill();

    // 缓慢巡检光标点（扫描声学峰）
    const scanU = (elapsed * 0.085) % 1;
    const scanX = padX + scanU * usableW;
    const scanY = baseY - evalPeak(scanU) * usableH;
    ctx.beginPath();
    ctx.moveTo(scanX, baseY);
    ctx.lineTo(scanX, scanY);
    ctx.strokeStyle = 'rgba(216, 236, 255, 0.25)';
    ctx.lineWidth = 0.75;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(scanX, scanY, 2.4, 0, Math.PI * 2);
    ctx.fillStyle = '#f4f9ff';
    ctx.fill();
  };

  /** 画布群 02：三维经纬电枢球（Armature Geodesic Sphere） */
  const drawArmatureGlobe = () => {
    if (!armatureCanvas) return;
    const { ctx, w, h } = sizeCanvas(armatureCanvas);
    if (!ctx) return;
    ctx.clearRect(0, 0, w, h);

    const cx = w * 0.5;
    const cy = h * 0.5;
    const r = Math.min(w, h) * 0.39;
    const yaw = elapsed * 0.34 + smoothMouseX * 0.55;
    const pitch = 0.28 + sectorTiltSmooth + smoothMouseY * 0.3;

    // 6 条真实三维经线电枢（完整球面经纬笼）
    for (let m = 0; m < 6; m++) {
      const a = (m / 6) * Math.PI;
      drawMeridian3D(
        ctx,
        cx,
        cy,
        r,
        a,
        pitch,
        yaw,
        40,
        'rgba(180, 216, 255, 0.44)',
        'rgba(116, 160, 220, 0.11)',
        0.78,
      );
    }

    // 3 条纬线（含高亮赤道环）
    for (const lat of [-0.46, 0, 0.46]) {
      const lr = r * Math.cos(lat * Math.PI * 0.5);
      const yShift = Math.sin(lat * Math.PI * 0.5) * r;
      const offset = rotateXYZ({ x: 0, y: yShift, z: 0 }, pitch, yaw, 0);
      drawRing3D(
        ctx,
        cx + offset.x,
        cy + offset.y,
        lr,
        pitch,
        yaw,
        0,
        40,
        lat === 0 ? 'rgba(242, 248, 255, 0.75)' : 'rgba(158, 200, 255, 0.28)',
        'rgba(116, 160, 220, 0.09)',
        lat === 0 ? 1.1 : 0.7,
      );
    }

    // 外层倾斜电枢扫掠环
    drawRing3D(
      ctx,
      cx,
      cy,
      r * 1.18,
      pitch - 0.5,
      -yaw * 0.7,
      0.35,
      48,
      'rgba(255, 196, 150, 0.48)',
      'rgba(255, 196, 150, 0.10)',
      0.85,
    );
  };

  /** 画布群 03：引力相空间谐振轨迹（Orbital Phase Trace） */
  const drawPhaseTrace = () => {
    if (!phaseCanvas) return;
    const { ctx, w, h } = sizeCanvas(phaseCanvas);
    if (!ctx) return;
    ctx.clearRect(0, 0, w, h);

    const cx = w * 0.5;
    const cy = h * 0.5;
    const rx = w * 0.38;
    const ry = h * 0.34;

    // 细十字坐标轴
    ctx.strokeStyle = 'rgba(158, 200, 255, 0.09)';
    ctx.lineWidth = 0.7;
    ctx.beginPath();
    ctx.moveTo(14, cy);
    ctx.lineTo(w - 14, cy);
    ctx.moveTo(cx, 10);
    ctx.lineTo(cx, h - 10);
    ctx.stroke();

    // 缓慢演化的引力李萨如谐振相图
    const phaseShift = elapsed * 0.28 + smoothMouseX * 0.45;
    const steps = 180;
    ctx.beginPath();
    for (let i = 0; i <= steps; i++) {
      const t = (i / steps) * Math.PI * 2;
      const x = cx + Math.sin(3 * t + phaseShift) * rx * (0.85 + 0.15 * Math.cos(t));
      const y = cy + Math.sin(2 * t + smoothMouseY * 0.35) * ry;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    const g = ctx.createLinearGradient(cx - rx, cy, cx + rx, cy);
    g.addColorStop(0, 'rgba(130, 182, 255, 0.26)');
    g.addColorStop(0.5, 'rgba(232, 244, 255, 0.76)');
    g.addColorStop(1, 'rgba(255, 192, 146, 0.48)');
    ctx.strokeStyle = g;
    ctx.lineWidth = 1.05;
    ctx.stroke();

    // 沿相图运行的微光脉冲点
    const headT = (elapsed * 0.65) % (Math.PI * 2);
    const hx = cx + Math.sin(3 * headT + phaseShift) * rx * (0.85 + 0.15 * Math.cos(headT));
    const hy = cy + Math.sin(2 * headT + smoothMouseY * 0.35) * ry;
    const glow = ctx.createRadialGradient(hx, hy, 0, hx, hy, 9);
    glow.addColorStop(0, 'rgba(255, 255, 255, 0.95)');
    glow.addColorStop(0.4, 'rgba(158, 204, 255, 0.45)');
    glow.addColorStop(1, 'rgba(158, 204, 255, 0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(hx, hy, 9, 0, Math.PI * 2);
    ctx.fill();
  };

  const renderAll = (now: number) => {
    if (disposed) return;
    if (!reduced) {
      rafId = requestAnimationFrame(renderAll);
    }

    const dt = Math.min((now - last) / 1000, 0.08);
    last = now;
    if (!reduced) {
      elapsed += dt;
      gimbalSpinBoost *= Math.exp(-dt * 2.2);
      extraGimbalPhase += gimbalSpinBoost * dt;
    }

    const lerp = 1 - Math.exp(-dt * 4.5);
    smoothMouseX += (targetMouseX - smoothMouseX) * lerp;
    smoothMouseY += (targetMouseY - smoothMouseY) * lerp;
    sectorTiltSmooth += (sectorTiltTarget - sectorTiltSmooth) * lerp;

    drawArmillary();
    drawCmbSpectrum();
    drawArmatureGlobe();
    drawPhaseTrace();
    frame++;
  };

  const onVisibility = () => {
    if (document.hidden) {
      cancelAnimationFrame(rafId);
    } else if (!disposed && !reduced) {
      last = performance.now();
      rafId = requestAnimationFrame(renderAll);
    }
  };

  const ro = new ResizeObserver(() => {
    if (reduced) renderAll(performance.now());
  });
  ro.observe(armillaryCanvas);
  if (cmbCanvas) ro.observe(cmbCanvas);
  if (armatureCanvas) ro.observe(armatureCanvas);
  if (phaseCanvas) ro.observe(phaseCanvas);

  window.addEventListener('pointermove', onMove, { passive: true });
  window.addEventListener('pointerdown', onDown, { passive: true });
  document.documentElement.addEventListener('pointerleave', onLeave);
  document.addEventListener('visibilitychange', onVisibility);

  rafId = requestAnimationFrame(renderAll);

  return {
    setSectorIndex(index: number) {
      sectorTiltTarget = (index - 1) * 0.28;
    },
    dispose() {
      disposed = true;
      cancelAnimationFrame(rafId);
      ro.disconnect();
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerdown', onDown);
      document.documentElement.removeEventListener('pointerleave', onLeave);
      document.removeEventListener('visibilitychange', onVisibility);
    },
  };
}
