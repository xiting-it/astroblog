/**
 * 全站子页面与纹章共用的「动态变形 3D/4D 发光线条引擎」
 *
 * 采用高 DPI 2D Canvas + 真实 3D/4D 数学投影与深度排序，避免多 WebGL 上下文冲突，
 * 并获得浏览器原生抗锯齿的极细发丝级发光线条与丝滑连续形变效果：
 *   - tesseract : 4D 超立方体 ↔ 16-Cell 对偶超八面体连续翻折变形（/categories）
 *   - penrose   : 潘洛斯视错觉超三角 ↔ 4D 五胞体呼吸错位变形（/tags）
 *   - klein     : 无缝克莱因瓶 ↔ 鹦鹉螺单侧螺旋流形动态变形（/archive）
 *   - mobius    : 宽幅单侧莫比乌斯无限流带（/about）
 *   - hopf      : 4D 霍普夫纤维化 S³→S² 互锁圆环连续翻涌
 *   - necker    : 双稳态视错觉奈克立方回廊（/404 · /search）
 *   - sigil     : 文章页首/页末极简微缩高维拓扑纹章（/blog/*）
 */

export type TopologyKind = 'tesseract' | 'penrose' | 'klein' | 'mobius' | 'hopf' | 'necker' | 'sigil';

export interface KineticTopologyOptions {
  canvas: HTMLCanvasElement;
  kind: TopologyKind;
  /** 是否开启柔和鼠标微视差（微缩纹章可关闭） */
  interactive?: boolean;
}

export interface KineticTopologyHandle {
  dispose: () => void;
}

interface Vec3 {
  x: number;
  y: number;
  z: number;
}

interface Vec4 {
  x: number;
  y: number;
  z: number;
  w: number;
}

interface Proj2D {
  x: number;
  y: number;
  z: number;
  scale: number;
}

interface SegItem {
  a: Proj2D;
  b: Proj2D;
  depth: number;
  alpha: number;
  width: number;
  hue: 'ice' | 'blue' | 'bright' | 'ghost';
  dashed?: boolean;
  pulse?: number; // 0..1 沿线段行进的微光脉冲位置
}

function rot3(p: Vec3, rx: number, ry: number, rz: number): Vec3 {
  let { x, y, z } = p;
  // X
  const cx = Math.cos(rx);
  const sx = Math.sin(rx);
  const y1 = y * cx - z * sx;
  const z1 = y * sx + z * cx;
  y = y1;
  z = z1;
  // Y
  const cy = Math.cos(ry);
  const sy = Math.sin(ry);
  const x2 = x * cy + z * sy;
  const z2 = -x * sy + z * cy;
  x = x2;
  z = z2;
  // Z
  const cz = Math.cos(rz);
  const sz = Math.sin(rz);
  return {
    x: x * cz - y * sz,
    y: x * sz + y * cz,
    z,
  };
}

function rot4(p: Vec4, xw: number, yw: number, zw: number, xy: number): Vec4 {
  let { x, y, z, w } = p;
  // XW 平面（核心 4D 里翻外旋转）
  const c1 = Math.cos(xw);
  const s1 = Math.sin(xw);
  [x, w] = [x * c1 - w * s1, x * s1 + w * c1];
  // YW 平面
  const c2 = Math.cos(yw);
  const s2 = Math.sin(yw);
  [y, w] = [y * c2 - w * s2, y * s2 + w * c2];
  // ZW 平面
  const c3 = Math.cos(zw);
  const s3 = Math.sin(zw);
  [z, w] = [z * c3 - w * s3, z * s3 + w * c3];
  // XY 平面
  const c4 = Math.cos(xy);
  const s4 = Math.sin(xy);
  [x, y] = [x * c4 - y * s4, x * s4 + y * c4];
  return { x, y, z, w };
}

function project3D(p: Vec3, cx: number, cy: number, scale: number, fov = 4.2): Proj2D {
  const denom = Math.max(0.85, fov - p.z);
  const persp = fov / denom;
  return {
    x: cx + p.x * scale * persp,
    y: cy - p.y * scale * persp,
    z: p.z,
    scale: persp,
  };
}

/** 严格安全包络缩放：确保任意四维旋转与形变角度下，所有顶点、棱线与光晕绝不触碰或裁切画布边缘 */
function fitProjectedPoints(pts: Proj2D[], cx: number, cy: number, maxRadius: number) {
  let maxD = 0;
  for (let i = 0; i < pts.length; i++) {
    const d = Math.hypot(pts[i].x - cx, pts[i].y - cy);
    if (d > maxD) maxD = d;
  }
  if (maxD > maxRadius && maxD > 1e-4) {
    const k = maxRadius / maxD;
    for (let i = 0; i < pts.length; i++) {
      pts[i].x = cx + (pts[i].x - cx) * k;
      pts[i].y = cy + (pts[i].y - cy) * k;
      pts[i].scale *= k;
    }
  }
}

/** 宽幅画布等比安全包络缩放：充分利用横向展宽同时保证四边零裁切 */
function fitProjectedPointsBox(pts: Proj2D[], cx: number, cy: number, maxHalfW: number, maxHalfH: number) {
  let maxX = 0;
  let maxY = 0;
  for (let i = 0; i < pts.length; i++) {
    const ax = Math.abs(pts[i].x - cx);
    const ay = Math.abs(pts[i].y - cy);
    if (ax > maxX) maxX = ax;
    if (ay > maxY) maxY = ay;
  }
  const kx = maxX > maxHalfW && maxX > 1e-4 ? maxHalfW / maxX : 1;
  const ky = maxY > maxHalfH && maxY > 1e-4 ? maxHalfH / maxY : 1;
  const k = Math.min(kx, ky);
  if (k < 1) {
    for (let i = 0; i < pts.length; i++) {
      pts[i].x = cx + (pts[i].x - cx) * k;
      pts[i].y = cy + (pts[i].y - cy) * k;
      pts[i].scale *= k;
    }
  }
}

function strokeLine(ctx: CanvasRenderingContext2D, seg: SegItem, sizeScale = 1) {
  const { a, b, alpha, width, hue, dashed, pulse } = seg;
  if (alpha <= 0.015) return;
  const w = width * sizeScale;

  ctx.save();
  if (dashed) ctx.setLineDash([3 * sizeScale, 5 * sizeScale]);
  ctx.lineCap = 'round';

  // 外层门户双色柔光鞘（bright = 香槟星金 / ice = 星光冰蓝）
  if (hue === 'bright' || hue === 'ice') {
    ctx.strokeStyle =
      hue === 'bright'
        ? `rgba(255, 214, 146, ${(alpha * 0.24).toFixed(3)})`
        : `rgba(142, 188, 255, ${(alpha * 0.16).toFixed(3)})`;
    ctx.lineWidth = w * 3.0;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }

  // 主发丝线条（门户同源色阶：香槟金白 / 冰蓝星光 / 深空蓝 / 淡星紫）
  if (hue === 'bright') {
    ctx.strokeStyle = `rgba(255, 236, 200, ${alpha.toFixed(3)})`;
  } else if (hue === 'ice') {
    ctx.strokeStyle = `rgba(182, 212, 255, ${alpha.toFixed(3)})`;
  } else if (hue === 'blue') {
    ctx.strokeStyle = `rgba(120, 158, 224, ${alpha.toFixed(3)})`;
  } else {
    ctx.strokeStyle = `rgba(164, 148, 218, ${(alpha * 0.52).toFixed(3)})`;
  }
  ctx.lineWidth = w;
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(b.x, b.y);
  ctx.stroke();

  // 沿线段行进的门户金白流光脉冲（18% 尾迹）
  if (typeof pulse === 'number') {
    const px = a.x + (b.x - a.x) * pulse;
    const py = a.y + (b.y - a.y) * pulse;
    const tx = a.x + (b.x - a.x) * Math.max(0, pulse - 0.18);
    const ty = a.y + (b.y - a.y) * Math.max(0, pulse - 0.18);
    const grad = ctx.createLinearGradient(tx, ty, px, py);
    grad.addColorStop(0, 'rgba(255, 198, 114, 0)');
    grad.addColorStop(0.55, `rgba(255, 214, 142, ${(Math.min(1, alpha * 0.95)).toFixed(3)})`);
    grad.addColorStop(1, `rgba(255, 252, 245, ${Math.min(1, alpha * 1.3).toFixed(3)})`);
    ctx.strokeStyle = grad;
    ctx.lineWidth = w * 1.38;
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.moveTo(tx, ty);
    ctx.lineTo(px, py);
    ctx.stroke();
  }

  ctx.restore();
}

function drawVertexGlint(ctx: CanvasRenderingContext2D, p: Proj2D, alpha: number, radius = 1.35, sizeScale = 1) {
  if (alpha <= 0.04) return;
  const r = Math.min(3.4, radius * sizeScale * Math.min(1.25, Math.max(0.7, p.scale)));
  ctx.fillStyle = `rgba(255, 220, 156, ${(alpha * 0.34).toFixed(3)})`;
  ctx.beginPath();
  ctx.arc(p.x, p.y, r * 2.4, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = `rgba(255, 246, 228, ${alpha.toFixed(3)})`;
  ctx.beginPath();
  ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
  ctx.fill();
}

/** 围绕高维几何体轻盈公转的门户多色微粒（严格约束在画布安全半径内不裁切） */
function drawOrbitingSparks(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  t: number,
  mx: number,
  my: number,
  count: number,
  boost: number,
  sizeScale = 1,
) {
  const cx = w * 0.5;
  const cy = h * 0.5;
  const isWide = w > h * 1.6;
  const baseRx = isWide ? w * 0.42 : Math.min(w, h) * 0.37;
  const baseRy = isWide ? h * 0.36 : Math.min(w, h) * 0.37;

  for (let i = 0; i < count; i++) {
    const seed = i * 1.6180339;
    const speed = (0.30 + (i % 4) * 0.13) * (i % 2 === 0 ? 1 : -1);
    const angle = t * speed + seed * 4.2;
    const tiltX = 0.45 + (i % 3) * 0.32 + my * 0.25;
    const tiltY = seed * 1.3 + mx * 0.3;
    const radialBreath = 0.72 + 0.24 * Math.sin(seed * 7.1 + t * 0.45) + boost * 0.06;
    const rx = Math.min(w * 0.46, baseRx * radialBreath);
    const ry = Math.min(h * 0.42, baseRy * radialBreath);
    const p3 = isWide
      ? {
          x: Math.cos(angle) * rx + mx * 12,
          y: Math.sin(angle * 1.15 + seed) * ry * 0.78 + my * 8,
          z: Math.sin(angle) * ry * 0.5,
        }
      : rot3({ x: Math.cos(angle) * rx, y: Math.sin(angle) * rx * 0.62, z: Math.sin(angle * 1.3) * rx * 0.42 }, tiltX, tiltY, seed);
    const x = cx + p3.x;
    const y = cy + p3.y;
    const depth = (p3.z / Math.max(1, baseRy)) * 0.5 + 0.5;
    const twinkle = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(t * (1.8 + (i % 5) * 0.45) + seed * 9.0));
    const alpha = Math.min(0.95, (0.28 + depth * 0.58 + boost * 0.25) * twinkle);
    const size = (0.9 + depth * 1.15) * sizeScale * (1 + boost * 0.18);

    const isGold = i % 3 === 0;
    const isBlue = i % 3 === 1;
    const glowColor = isGold
      ? `rgba(255, 210, 136, ${(alpha * 0.30).toFixed(3)})`
      : isBlue
        ? `rgba(136, 186, 255, ${(alpha * 0.28).toFixed(3)})`
        : `rgba(232, 224, 255, ${(alpha * 0.26).toFixed(3)})`;
    const coreColor = isGold
      ? `rgba(255, 240, 206, ${alpha.toFixed(3)})`
      : isBlue
        ? `rgba(210, 232, 255, ${alpha.toFixed(3)})`
        : `rgba(255, 255, 255, ${alpha.toFixed(3)})`;

    ctx.fillStyle = glowColor;
    ctx.beginPath();
    ctx.arc(x, y, size * 2.5, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = coreColor;
    ctx.beginPath();
    ctx.arc(x, y, size, 0, Math.PI * 2);
    ctx.fill();
  }
}

// ============================================================================
// 1. TESSERACT (4D 超立方体 ↔ 16-Cell 正交超体连续变形)
// ============================================================================
const TESS_VERTS: Vec4[] = [];
for (let i = 0; i < 16; i++) {
  TESS_VERTS.push({
    x: i & 1 ? 1 : -1,
    y: i & 2 ? 1 : -1,
    z: i & 4 ? 1 : -1,
    w: i & 8 ? 1 : -1,
  });
}
const TESS_EDGES: Array<[number, number]> = [];
for (let i = 0; i < 16; i++) {
  for (let b = 0; b < 4; b++) {
    const j = i ^ (1 << b);
    if (j > i) TESS_EDGES.push([i, j]);
  }
}
const ORTHO_VERTS: Vec4[] = [
  { x: 1.65, y: 0, z: 0, w: 0 },
  { x: -1.65, y: 0, z: 0, w: 0 },
  { x: 0, y: 1.65, z: 0, w: 0 },
  { x: 0, y: -1.65, z: 0, w: 0 },
  { x: 0, y: 0, z: 1.65, w: 0 },
  { x: 0, y: 0, z: -1.65, w: 0 },
  { x: 0, y: 0, z: 0, w: 1.65 },
  { x: 0, y: 0, z: 0, w: -1.65 },
];
const ORTHO_EDGES: Array<[number, number]> = [];
for (let i = 0; i < 8; i++) {
  for (let j = i + 1; j < 8; j++) {
    if ((i ^ 1) !== j) ORTHO_EDGES.push([i, j]);
  }
}

function renderTesseract(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  t: number,
  mx: number,
  my: number,
  sizeScale: number,
) {
  const cx = w * 0.5;
  const cy = h * 0.5;
  const minDim = Math.min(w, h);
  const scale = minDim * 0.25;

  // 连续 4D 变形相位：在纯 8-Cell 超立方与 16-Cell 对偶星体之间优雅呼吸演进
  const morph = 0.5 + 0.5 * Math.sin(t * 0.36);
  const xw = t * 0.42 + mx * 0.55;
  const yw = t * 0.27 - my * 0.45;
  const zw = t * 0.19;
  const xy = t * 0.14;
  const rx = 0.44 + my * 0.35 + Math.sin(t * 0.24) * 0.12;
  const ry = t * 0.18 + mx * 0.45;

  // 放宽四维投影视距（3.60）+ 安全包络约束（0.41*minDim），彻底杜绝任何旋转角度下的边角裁切
  const wDist = 3.6 - morph * 0.24;
  const projTess: Proj2D[] = TESS_VERTS.map((v, idx) => {
    const breath = 1 + 0.08 * Math.sin(t * 0.72 + idx * 0.4);
    const r4 = rot4({ x: v.x * breath, y: v.y * breath, z: v.z * breath, w: v.w * breath }, xw, yw, zw, xy);
    const wScale = 1.95 / Math.max(1.2, wDist - r4.w);
    const p3 = rot3({ x: r4.x * wScale, y: r4.y * wScale, z: r4.z * wScale }, rx, ry, 0.1);
    return project3D(p3, cx, cy, scale, 5.2);
  });

  const projOrtho: Proj2D[] = ORTHO_VERTS.map((v) => {
    const k = 0.65 + morph * 0.45;
    const r4 = rot4({ x: v.x * k, y: v.y * k, z: v.z * k, w: v.w * k }, xw + 0.3, yw, zw - 0.25, xy);
    const wScale = 1.95 / Math.max(1.2, wDist - r4.w);
    const p3 = rot3({ x: r4.x * wScale, y: r4.y * wScale, z: r4.z * wScale }, rx, ry, 0.1);
    return project3D(p3, cx, cy, scale, 5.2);
  });

  fitProjectedPoints([...projTess, ...projOrtho], cx, cy, minDim * 0.41);

  const segs: SegItem[] = [];
  TESS_EDGES.forEach(([i, j], idx) => {
    const a = projTess[i];
    const b = projTess[j];
    const depth = (a.z + b.z) * 0.5;
    const depthAlpha = Math.min(1, Math.max(0.22, 0.58 + depth * 0.28));
    const isOuterCube = (i & 8) === (j & 8);
    segs.push({
      a,
      b,
      depth,
      alpha: depthAlpha * (isOuterCube ? 0.94 : 0.72),
      width: isOuterCube ? 1.2 : 0.88,
      hue: depth > 0.32 ? 'bright' : isOuterCube ? 'ice' : 'blue',
      pulse: (idx % 5 === 0) ? ((t * 0.45 + idx * 0.17) % 1) : undefined,
    });
  });

  // 对偶 16-Cell 内部虚线骨架随 morph 相位浮现与消散
  if (morph > 0.12) {
    const dualAlpha = Math.pow(morph, 1.35) * 0.56;
    ORTHO_EDGES.forEach(([i, j]) => {
      const a = projOrtho[i];
      const b = projOrtho[j];
      const depth = (a.z + b.z) * 0.5;
      segs.push({
        a,
        b,
        depth: depth - 0.15,
        alpha: dualAlpha * Math.min(1, Math.max(0.2, 0.55 + depth * 0.22)),
        width: 0.75,
        hue: 'ghost',
        dashed: true,
      });
    });
  }

  segs.sort((u, v) => u.depth - v.depth);
  for (const s of segs) strokeLine(ctx, s, sizeScale);

  for (const p of projTess) {
    drawVertexGlint(ctx, p, Math.min(0.95, Math.max(0.26, 0.62 + p.z * 0.24)), 1.95, sizeScale);
  }
}

// ============================================================================
// 2. PENROSE + 4D PENTACHORON (潘洛斯视错觉超三角 ↔ 4D 五胞体呼吸变形)
// ============================================================================
const PENTA_VERTS: Vec4[] = [
  { x: 1, y: 1, z: 1, w: -0.45 },
  { x: 1, y: -1, z: -1, w: -0.45 },
  { x: -1, y: 1, z: -1, w: -0.45 },
  { x: -1, y: -1, z: 1, w: -0.45 },
  { x: 0, y: 0, z: 0, w: 1.78 },
];
const PENTA_EDGES: Array<[number, number]> = [];
for (let i = 0; i < 5; i++) {
  for (let j = i + 1; j < 5; j++) PENTA_EDGES.push([i, j]);
}

function renderPenrose(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  t: number,
  mx: number,
  my: number,
  sizeScale: number,
) {
  const cx = w * 0.5;
  const cy = h * 0.52;
  const minDim = Math.min(w, h);
  // 控制外框半径在安全包络内，保证折角外扩与解构漂移绝不触边
  const R = minDim * 0.295;

  // 1) 背景内嵌 4D 五胞体（正五胞体 / 四维正三棱锥）在中心连续四维旋转与缩放呼吸
  const morph = 0.5 + 0.5 * Math.sin(t * 0.44);
  const pentaScale = R * (0.44 + morph * 0.22);
  const p2d: Proj2D[] = PENTA_VERTS.map((v) => {
    const r4 = rot4(v, t * 0.52 + mx * 0.5, t * 0.34 - my * 0.4, t * 0.22, t * 0.16);
    const ws = 1.85 / Math.max(1.15, 3.35 - r4.w);
    const p3 = rot3({ x: r4.x * ws, y: r4.y * ws, z: r4.z * ws }, 0.35 + my * 0.3, t * 0.25 + mx * 0.4, 0);
    return project3D(p3, cx, cy, pentaScale, 4.8);
  });
  fitProjectedPoints(p2d, cx, cy, minDim * 0.34);

  const pentaSegs: SegItem[] = PENTA_EDGES.map(([i, j], idx) => {
    const a = p2d[i];
    const b = p2d[j];
    const depth = (a.z + b.z) * 0.5;
    return {
      a,
      b,
      depth,
      alpha: (0.34 + morph * 0.48) * Math.min(1, Math.max(0.24, 0.55 + depth * 0.25)),
      width: 0.92,
      hue: 'blue',
      dashed: idx % 2 === 1,
      pulse: (t * 0.52 + idx * 0.13) % 1,
    };
  });
  pentaSegs.sort((a, b) => a.depth - b.depth);
  for (const s of pentaSegs) strokeLine(ctx, s, sizeScale);
  for (const p of p2d) drawVertexGlint(ctx, p, 0.45 + morph * 0.42, 1.7, sizeScale);

  // 2) 前景「视觉欺骗潘洛斯超三角」：三条首尾互相穿插的平行线束
  // 随呼吸相位与鼠标微移，在“严丝合缝的不可能闭合”与“轻微空间断口错位”之间往复
  const spin = Math.sin(t * 0.32) * 0.16 + mx * 0.18;
  const breakGap = (0.5 - 0.5 * Math.cos(t * 0.55)) * 0.08 + Math.hypot(mx, my) * 0.05;
  const barThickness = R * (0.21 + 0.025 * Math.sin(t * 0.65));

  // 三条互成 120° 的不可能棱带，每条由 3 根平行发丝线（外棱、中脊、内棱）构成
  const ribOffsets = [-0.5, 0.0, 0.5];
  const baseAngles = [-Math.PI / 2, -Math.PI / 2 + (Math.PI * 2) / 3, -Math.PI / 2 + (Math.PI * 4) / 3];

  const vtx = (ang: number, rad: number, extraX = 0, extraY = 0) => ({
    x: cx + Math.cos(ang + spin) * rad + extraX,
    y: cy + Math.sin(ang + spin) * rad + extraY,
  });

  for (let side = 0; side < 3; side++) {
    const a0 = baseAngles[side];
    const a1 = baseAngles[(side + 1) % 3];
    const a2 = baseAngles[(side + 2) % 3];

    // 单位方向与法向，用于画出经典潘洛斯不可能转折的平行 L 型折线
    const pStart = vtx(a0, R);
    const pEnd = vtx(a1, R);
    const dx = pEnd.x - pStart.x;
    const dy = pEnd.y - pStart.y;
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len;
    const uy = dy / len;
    // 指向三角形内侧的法向
    const nx = -uy;
    const ny = ux;

    // 下一条边的单位方向（用于精确延伸到不可能转角交汇点）
    const pNext = vtx(a2, R);
    const ndx = pNext.x - pEnd.x;
    const ndy = pNext.y - pEnd.y;
    const nlen = Math.hypot(ndx, ndy) || 1;
    const nux = ndx / nlen;
    const nuy = ndy / nlen;

    // 当 breakGap > 0 时，让第一条臂沿自身法向产生极优雅的视错觉解构漂移
    const drift = side === 0 ? breakGap * R * 0.55 : 0;

    ribOffsets.forEach((off, rIdx) => {
      const shift = (off + 0.5) * barThickness + drift;
      // 经典潘洛斯错位：每条边从内缩起点延伸至外角，再折向下一条边形成不可能嵌套
      const insetStart = barThickness * (0.58 + off * 0.55);
      const extendEnd = barThickness * (0.28 - off * 0.55);

      const sx = pStart.x + ux * insetStart + nx * shift;
      const sy = pStart.y + uy * insetStart + ny * shift;
      const ex = pEnd.x + ux * extendEnd + nx * shift;
      const ey = pEnd.y + uy * extendEnd + ny * shift;

      // 折角延伸短臂（制造视觉欺骗的“上方压下方”悖论）
      const hookLen = barThickness * (1.12 - rIdx * 0.34);
      const hx = ex + nux * hookLen;
      const hy = ey + nuy * hookLen;

      const isOuter = rIdx === 0;
      const isMid = rIdx === 1;
      const alpha = isOuter ? 0.92 : isMid ? 0.58 : 0.78;
      const pulse = (t * 0.34 + side * 0.333 + rIdx * 0.08) % 1;

      strokeLine(
        ctx,
        {
          a: { x: sx, y: sy, z: 0, scale: 1 },
          b: { x: ex, y: ey, z: 0, scale: 1 },
          depth: 1,
          alpha,
          width: isOuter ? 1.3 : 0.9,
          hue: isOuter ? 'bright' : 'ice',
          pulse: isOuter ? pulse : undefined,
        },
        sizeScale,
      );

      strokeLine(
        ctx,
        {
          a: { x: ex, y: ey, z: 0, scale: 1 },
          b: { x: hx, y: hy, z: 0, scale: 1 },
          depth: 1,
          alpha: alpha * 0.9,
          width: isOuter ? 1.25 : 0.85,
          hue: isOuter ? 'bright' : 'ice',
        },
        sizeScale,
      );

      if (isOuter) {
        drawVertexGlint(ctx, { x: ex, y: ey, z: 0.4, scale: 1.05 }, 0.85, 2.0, sizeScale);
      }
    });
  }
}

// ============================================================================
// 3. KLEIN BOTTLE ↔ NAUTILUS SPIRAL (C∞ 无缝克莱因瓶 ↔ 鹦鹉螺单侧螺旋流形)
//    两者严格共享同一非定向粘合律 S(u + 2π, -v) = S(u, v)，彻底消除 u=π / u=2π 断口与跳变，
//    并沿 u ∈ [0, 4π] 完整闭合双覆盖流线，反转时自然舒展为发光鹦鹉螺螺旋腔体。
// ============================================================================
function sampleKleinClassic(u: number, v: number): Vec3 {
  const cu = Math.cos(u);
  const su = Math.sin(u);
  const r = 4 * (1 - cu * 0.5);
  // C∞ 解析半角相位：α(0)=0, α(π/2)=π/2, α(π)=π, α(3π/2)=π, α(2π)=π 且 α(u+2π)=α(u)+π
  const alpha = u * 0.5 + (Math.PI * 0.25) * (1 - cu);
  const nx = Math.cos(alpha);
  const ny = Math.sin(alpha);
  const sv = Math.sin(v);
  const cv = Math.cos(v);
  const x = 6 * cu * (1 + su) + r * nx * sv;
  const y = 16 * su + r * ny * sv;
  const z = r * cv;
  return { x: x * 0.078, y: (y - 1.2) * 0.068, z: z * 0.078 };
}

function sampleKleinNautilus(u: number, v: number): Vec3 {
  const cu = Math.cos(u);
  const su = Math.sin(u);
  const cu2 = Math.cos(u * 0.5);
  const su2 = Math.sin(u * 0.5);
  const sv = Math.sin(v);
  const cv = Math.cos(v);
  const s2v = Math.sin(2 * v);

  // 鹦鹉螺腔室比例调制：外侧气室丰盈舒展，内侧渐收旋入涡眼，严格满足 S(u+2π, -v) = S(u, v)
  const chamber = 0.86 + 0.36 * cu + 0.14 * su;
  const ringR = 0.78 + 0.38 * cu;
  const lobe = (cu2 * sv - su2 * s2v * 0.42) * chamber * 0.64;
  const rad = ringR + lobe;
  const z = (su2 * sv + cu2 * s2v * 0.42) * chamber * 0.68 + 0.22 * cv * (0.55 + 0.45 * cu);
  return {
    x: rad * cu * 0.96 - 0.14,
    y: rad * su * 0.96,
    z: z * 0.95,
  };
}

function renderKlein(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  t: number,
  mx: number,
  my: number,
  sizeScale: number,
) {
  const cx = w * 0.5;
  const cy = h * 0.5;
  const minDim = Math.min(w, h);
  const scale = minDim * 0.275;

  // 在无缝克莱因瓶与鹦鹉螺螺旋流形之间如丝绸般缓慢呼吸反转（平滑三次缓动，停留在鹦鹉螺态稍久）
  const rawPhase = 0.5 - 0.5 * Math.cos(t * 0.22 + 0.85);
  const smoothPhase = rawPhase * rawPhase * (3 - 2 * rawPhase);
  const morph = Math.pow(smoothPhase, 0.82);

  const rx = 0.42 + Math.sin(t * 0.19) * 0.24 + my * 0.42;
  const ry = t * 0.24 + mx * 0.52;
  const rz = 0.24 + Math.cos(t * 0.16) * 0.15;

  const allPts: Proj2D[] = [];
  const sample = (u: number, v: number): Proj2D => {
    const a = sampleKleinClassic(u, v);
    const b = sampleKleinNautilus(u, v);
    const p: Vec3 = {
      x: a.x + (b.x - a.x) * morph,
      y: a.y + (b.y - a.y) * morph,
      z: a.z + (b.z - a.z) * morph,
    };
    const pt = project3D(rot3(p, rx, ry, rz), cx, cy, scale, 4.7);
    allPts.push(pt);
    return pt;
  };

  const segs: SegItem[] = [];
  const uLines = 22;
  const vSteps = 30;
  const flowShift = (t * 0.34) % (Math.PI * 2);

  // 1) 横向气室环（因 S(2π, v) === S(0, -v) 为同一闭合环，跨 2π 滚动零闪烁、零跳变）
  for (let i = 0; i < uLines; i++) {
    const u = ((i / uLines) * Math.PI * 2 + flowShift * 0.35) % (Math.PI * 2);
    const first = sample(u, 0);
    let prev = first;
    for (let j = 1; j <= vSteps; j++) {
      const curr = j === vSteps ? first : sample(u, (j / vSteps) * Math.PI * 2);
      const depth = (prev.z + curr.z) * 0.5;
      const highlight = 0.5 + 0.5 * Math.sin(u - t * 1.05);
      segs.push({
        a: prev,
        b: curr,
        depth,
        alpha: Math.min(0.86, Math.max(0.12, (0.26 + depth * 0.22) * (0.62 + highlight * 0.56))),
        width: highlight > 0.85 ? 1.05 : 0.72,
        hue: highlight > 0.86 ? 'bright' : 'blue',
      });
      prev = curr;
    }
  }

  // 2) 纵向单侧流线（完整 u ∈ [0, 4π] 双覆盖闭合，穿过瓶口翻转再首尾相接，绝无悬空断头）
  const vPairCount = 6;
  const uSteps = 72;
  const vDrift = t * 0.08;
  for (let j = 0; j < vPairCount; j++) {
    const v = ((j + 0.5) / vPairCount) * Math.PI + vDrift;
    const first = sample(0, v);
    let prev = first;
    for (let i = 1; i <= uSteps; i++) {
      const u = (i / uSteps) * Math.PI * 4;
      const curr = i === uSteps ? first : sample(u, v);
      const depth = (prev.z + curr.z) * 0.5;
      const wave = Math.pow(0.5 + 0.5 * Math.sin(u - t * 1.85 + j * 1.05), 3);
      segs.push({
        a: prev,
        b: curr,
        depth: depth + 0.05,
        alpha: Math.min(0.95, Math.max(0.16, 0.34 + depth * 0.22 + wave * 0.52)),
        width: 0.78 + wave * 0.64,
        hue: wave > 0.52 ? 'bright' : 'ice',
      });
      prev = curr;
    }
  }

  // 安全包络拟合：保证克莱因瓶颈与鹦鹉螺腔室展开绝不触碰边缘
  fitProjectedPoints(allPts, cx, cy, minDim * 0.41);

  segs.sort((a, b) => a.depth - b.depth);
  for (const s of segs) strokeLine(ctx, s, sizeScale);
}

// ============================================================================
// 3B. MÖBIUS BAND (宽幅单侧莫比乌斯流带 — /about 专属横幅雕塑)
//     满足精确非定向粘合律 S(u+2π, -v) = S(u, v)：180° 单侧扭转波沿宽环连续游走，
//     单条黄金边界与冰蓝经线沿 u ∈ [0, 4π] 完整闭环，与全站门户金蓝雕塑风格完全统一。
// ============================================================================
function renderMobius(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  t: number,
  mx: number,
  my: number,
  sizeScale: number,
) {
  const cx = w * 0.5;
  const cy = h * 0.5;
  const scale = Math.min(w * 0.22, h * 0.72);

  // 保持宽幅水平构图面向观者，仅以优雅三维倾角随呼吸与鼠标轻摆，让 180° 扭转波沿带身持续流转
  const rx = 0.46 + Math.sin(t * 0.22) * 0.11 + my * 0.26;
  const ry = Math.sin(t * 0.19) * 0.24 + mx * 0.34;
  const rz = Math.cos(t * 0.16) * 0.055;

  // 扭转相位沿带身匀速流动 + 微妙无限符号收腰呼吸
  const twistFlow = t * 0.36;
  const infBreath = 0.5 - 0.5 * Math.cos(t * 0.28);

  const allPts: Proj2D[] = [];
  const sample = (u: number, v: number): Proj2D => {
    const cu = Math.cos(u);
    const su = Math.sin(u);
    const halfAng = u * 0.5 + twistFlow;
    const ch = Math.cos(halfAng);
    const sh = Math.sin(halfAng);

    // 宽椭圆莫比乌斯主环（横向舒展）+ 柔美双峰起伏
    const ribbonW = 0.44 + 0.04 * Math.cos(u - t * 0.45);
    const pinch = 1 - infBreath * 0.18 * su * su;
    const radX = 2.02 * pinch;
    const radZ = 0.88 * (1 + infBreath * 0.08 * cu * cu);

    const x = radX * cu + ribbonW * v * ch * cu;
    const z = radZ * su + ribbonW * v * ch * su;
    const y = ribbonW * v * sh * 1.05 + (0.14 + infBreath * 0.12) * Math.sin(2 * u - t * 0.3);

    const pt = project3D(rot3({ x, y, z }, rx, ry, rz), cx, cy, scale, 6.2);
    allPts.push(pt);
    return pt;
  };

  const segs: SegItem[] = [];

  // 1) 横向织纬细肋（沿 u ∈ [0, 2π) 均匀排布并随流光缓滑，清晰勾勒单侧 180° 翻转曲率）
  const ribCount = 44;
  const ribShift = (t * 0.22) % (Math.PI * 2);
  for (let i = 0; i < ribCount; i++) {
    const u = ((i / ribCount) * Math.PI * 2 + ribShift) % (Math.PI * 2);
    const a = sample(u, -1);
    const m = sample(u, 0);
    const b = sample(u, 1);
    const wave = 0.5 + 0.5 * Math.sin(u - t * 1.15);

    const d1 = (a.z + m.z) * 0.5;
    const d2 = (m.z + b.z) * 0.5;
    const alphaBase = (0.18 + wave * 0.34);
    segs.push({
      a,
      b: m,
      depth: d1 - 0.05,
      alpha: Math.min(0.68, Math.max(0.10, alphaBase * (0.65 + d1 * 0.22))),
      width: 0.68,
      hue: wave > 0.84 ? 'ice' : 'blue',
    });
    segs.push({
      a: m,
      b,
      depth: d2 - 0.05,
      alpha: Math.min(0.68, Math.max(0.10, alphaBase * (0.65 + d2 * 0.22))),
      width: 0.68,
      hue: wave > 0.84 ? 'ice' : 'blue',
    });
  }

  // 2) 纵向流线：单条闭合黄金外缘（v=1 走 4π 自动覆盖 v=-1）+ 2 组冰蓝内轨 + 1 条 2π 中心虚线中脊
  const uSteps = 96;
  const longitudinalSpecs: Array<{ v: number; period: number; isEdge: boolean; isCenter: boolean; phase: number }> = [
    { v: 1.0, period: Math.PI * 4, isEdge: true, isCenter: false, phase: 0 },
    { v: 0.62, period: Math.PI * 4, isEdge: false, isCenter: false, phase: 1.4 },
    { v: 0.28, period: Math.PI * 4, isEdge: false, isCenter: false, phase: 2.8 },
    { v: 0.0, period: Math.PI * 2, isEdge: false, isCenter: true, phase: 0.7 },
  ];

  for (const spec of longitudinalSpecs) {
    const steps = spec.isCenter ? 60 : uSteps;
    const first = sample(0, spec.v);
    let prev = first;
    for (let i = 1; i <= steps; i++) {
      const u = (i / steps) * spec.period;
      const curr = i === steps ? first : sample(u, spec.v);
      const depth = (prev.z + curr.z) * 0.5;
      const surge = Math.pow(0.5 + 0.5 * Math.sin(u - t * 2.1 + spec.phase), 3);

      if (spec.isEdge) {
        segs.push({
          a: prev,
          b: curr,
          depth: depth + 0.08,
          alpha: Math.min(0.98, Math.max(0.28, 0.52 + depth * 0.22 + surge * 0.46)),
          width: 1.05 + surge * 0.68,
          hue: surge > 0.36 || depth > 0.15 ? 'bright' : 'ice',
        });
      } else if (spec.isCenter) {
        segs.push({
          a: prev,
          b: curr,
          depth: depth + 0.02,
          alpha: Math.min(0.62, Math.max(0.14, 0.30 + depth * 0.16 + surge * 0.24)),
          width: 0.75,
          hue: 'ghost',
          dashed: true,
        });
      } else {
        segs.push({
          a: prev,
          b: curr,
          depth: depth + 0.04,
          alpha: Math.min(0.88, Math.max(0.18, 0.34 + depth * 0.20 + surge * 0.42)),
          width: 0.78 + surge * 0.42,
          hue: surge > 0.62 ? 'bright' : 'ice',
        });
      }
      prev = curr;
    }
  }

  // 两枚沿单侧莫比乌斯外缘持续滑行的门户金白星芒亮点（加入同批次拟合，像素级贴合外缘）
  const sparkPts: Proj2D[] = [];
  for (let k = 0; k < 2; k++) {
    const uSpark = (t * 0.72 + k * Math.PI * 2) % (Math.PI * 4);
    sparkPts.push(sample(uSpark, 1.0));
  }

  // 沿宽幅画布四边严格拟合（绝不裁切且充分利用横向空间）
  fitProjectedPointsBox(allPts, cx, cy, w * 0.45, h * 0.40);

  segs.sort((a, b) => a.depth - b.depth);
  for (const s of segs) strokeLine(ctx, s, sizeScale);

  for (const pSpark of sparkPts) {
    drawVertexGlint(ctx, pSpark, 0.92, 2.25, sizeScale);
  }
}

// ============================================================================
// 4. HOPF FIBRATION (4D 超球面 S³→S² 霍普夫互锁圆环连续翻涌)
// ============================================================================
function renderHopf(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  t: number,
  mx: number,
  my: number,
  sizeScale: number,
) {
  const cx = w * 0.5;
  const cy = h * 0.5;
  const minDim = Math.min(w, h);
  const scale = minDim * 0.23;

  const rx = 0.52 + Math.sin(t * 0.22) * 0.24 + my * 0.42;
  const ry = t * 0.22 + mx * 0.48;
  const rz = Math.cos(t * 0.18) * 0.2;

  const allPts: Proj2D[] = [];
  const segs: SegItem[] = [];
  const tori = [
    { eta: 0.62 + 0.16 * Math.sin(t * 0.42), count: 14, hue: 'bright' as const },
    { eta: 1.05 + 0.14 * Math.cos(t * 0.35), count: 18, hue: 'ice' as const },
    { eta: 1.44 + 0.12 * Math.sin(t * 0.28 + 1.2), count: 12, hue: 'blue' as const },
  ];

  const steps = 34;

  for (const torus of tori) {
    const cosEta = Math.cos(torus.eta * 0.5);
    const sinEta = Math.sin(torus.eta * 0.5);

    for (let k = 0; k < torus.count; k++) {
      const phi = (k / torus.count) * Math.PI * 2 + t * 0.24;
      let prev: Proj2D | null = null;

      for (let s = 0; s <= steps; s++) {
        const xi = (s / steps) * Math.PI * 2;
        const a = xi + phi * 0.5;
        const b = xi - phi * 0.5;
        const x1 = cosEta * Math.cos(a);
        const x2 = cosEta * Math.sin(a);
        const x3 = sinEta * Math.cos(b);
        const x4 = sinEta * Math.sin(b);

        const r4 = rot4({ x: x1, y: x2, z: x3, w: x4 }, t * 0.28, 0, 0, 0);
        const denom = Math.max(0.72, 1.48 - r4.w);
        const p3 = rot3(
          { x: (r4.x / denom) * 0.92, y: (r4.y / denom) * 0.92, z: (r4.z / denom) * 0.92 },
          rx,
          ry,
          rz,
        );
        const curr = project3D(p3, cx, cy, scale, 4.6);
        allPts.push(curr);

        if (prev) {
          const depth = (prev.z + curr.z) * 0.5;
          const pulse = 0.5 + 0.5 * Math.sin(xi - t * 1.9 + k * 0.6);
          segs.push({
            a: prev,
            b: curr,
            depth,
            alpha: Math.min(0.86, Math.max(0.12, (0.24 + depth * 0.22) * (0.55 + pulse * 0.65))),
            width: pulse > 0.82 ? 1.05 : 0.72,
            hue: pulse > 0.85 ? 'bright' : torus.hue,
          });
        }
        prev = curr;
      }
    }
  }

  fitProjectedPoints(allPts, cx, cy, minDim * 0.41);
  segs.sort((a, b) => a.depth - b.depth);
  for (const s of segs) strokeLine(ctx, s, sizeScale);
}

// ============================================================================
// 5. NECKER PARADOX (双稳态视错觉奈克嵌套折断立方体 — /404 & /search)
// ============================================================================
const CUBE_V: Vec3[] = [
  { x: -1, y: -1, z: -1 },
  { x: 1, y: -1, z: -1 },
  { x: 1, y: 1, z: -1 },
  { x: -1, y: 1, z: -1 },
  { x: -1, y: -1, z: 1 },
  { x: 1, y: -1, z: 1 },
  { x: 1, y: 1, z: 1 },
  { x: -1, y: 1, z: 1 },
];
const CUBE_E: Array<[number, number]> = [
  [0, 1], [1, 2], [2, 3], [3, 0],
  [4, 5], [5, 6], [6, 7], [7, 4],
  [0, 4], [1, 5], [2, 6], [3, 7],
];

function renderNecker(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  t: number,
  mx: number,
  my: number,
  sizeScale: number,
) {
  const cx = w * 0.5;
  const cy = h * 0.5;
  const minDim = Math.min(w, h);
  const baseScale = minDim * 0.24;
  const invertWave = Math.sin(t * 0.72);
  const segs: SegItem[] = [];
  const allPts: Proj2D[] = [];

  for (let layer = 0; layer < 3; layer++) {
    const s = 1 - layer * 0.28 + 0.06 * Math.sin(t * 0.65 + layer * 1.4);
    const rx = 0.615 + Math.sin(t * 0.26 + layer * 0.6) * 0.25 + my * 0.35;
    const ry = Math.PI * 0.25 + t * (0.16 * (layer % 2 === 0 ? 1 : -1)) + mx * 0.4;
    const pts = CUBE_V.map((v) => {
      const pt = project3D(rot3({ x: v.x * s, y: v.y * s, z: v.z * s }, rx, ry, layer * 0.08), cx, cy, baseScale, 5.2);
      allPts.push(pt);
      return pt;
    });
    CUBE_E.forEach(([i, j], idx) => {
      const a = pts[i];
      const b = pts[j];
      const depth = (a.z + b.z) * 0.5;
      const perceptualDepth = depth * (layer === 0 ? invertWave : 1);
      const alpha = Math.min(0.92, Math.max(0.16, 0.52 + perceptualDepth * 0.34));
      segs.push({
        a,
        b,
        depth: perceptualDepth,
        alpha,
        width: layer === 0 ? 1.15 : 0.8,
        hue: perceptualDepth > 0.25 ? 'bright' : layer === 2 ? 'blue' : 'ice',
        dashed: layer === 1 && idx % 3 === 0,
        pulse: layer === 0 && idx % 4 === 0 ? ((t * 0.5 + idx * 0.19) % 1) : undefined,
      });
    });
  }

  fitProjectedPoints(allPts, cx, cy, minDim * 0.41);
  segs.sort((a, b) => a.depth - b.depth);
  for (const s of segs) strokeLine(ctx, s, sizeScale);
}

// ============================================================================
// 6. SIGIL (文章页首/页末极简微缩动态拓扑纹章)
// ============================================================================
function renderSigil(ctx: CanvasRenderingContext2D, w: number, h: number, t: number) {
  const cx = w * 0.5;
  const cy = h * 0.5;
  const r = Math.min(w, h) * 0.34;

  // 外圈双倾斜门户金/冰蓝轨道椭圆线 + 内核缓转四维五胞体
  ctx.save();
  for (let i = 0; i < 2; i++) {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(t * (i === 0 ? 0.28 : -0.22) + i * 1.1);
    ctx.strokeStyle = i === 0 ? 'rgba(255, 214, 146, 0.46)' : 'rgba(142, 188, 255, 0.36)';
    ctx.lineWidth = 0.9;
    ctx.beginPath();
    ctx.ellipse(0, 0, r * 1.12, r * (0.42 + 0.14 * Math.sin(t * 0.5 + i)), 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  const pts = PENTA_VERTS.map((v) => {
    const r4 = rot4(v, t * 0.55, t * 0.36, t * 0.22, 0);
    const ws = 1.5 / Math.max(0.85, 3.0 - r4.w);
    const p3 = rot3({ x: r4.x * ws, y: r4.y * ws, z: r4.z * ws }, 0.4, t * 0.3, 0);
    return project3D(p3, cx, cy, r * 0.65, 4.4);
  });

  for (const [i, j] of PENTA_EDGES) {
    const a = pts[i];
    const b = pts[j];
    const d = (a.z + b.z) * 0.5;
    strokeLine(ctx, {
      a,
      b,
      depth: d,
      alpha: Math.min(0.82, Math.max(0.22, 0.48 + d * 0.25)),
      width: 0.85,
      hue: d > 0.2 ? 'bright' : 'ice',
    });
  }
  ctx.restore();
}

// ============================================================================
// 统一入口与生命周期管理
// ============================================================================
export function createKineticTopology(options: KineticTopologyOptions): KineticTopologyHandle {
  const { canvas, kind, interactive = true } = options;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return { dispose() {} };
  }

  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let width = 1;
  let height = 1;
  let dpr = Math.min(window.devicePixelRatio || 1, 2);
  let disposed = false;
  let inView = true;
  let rafId = 0;
  let elapsed = 0;
  let last = performance.now();

  let targetMx = 0;
  let targetMy = 0;
  let smoothMx = 0;
  let smoothMy = 0;
  let spinBoost = 0;
  let phaseTime = 0;

  const drawFrame = (tVal: number) => {
    ctx!.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx!.clearRect(0, 0, width, height);
    const sizeScale = Math.min(1.55, Math.max(0.9, Math.min(width, height) / 300));

    switch (kind) {
      case 'tesseract':
        renderTesseract(ctx!, width, height, tVal, smoothMx, smoothMy, sizeScale);
        break;
      case 'penrose':
        renderPenrose(ctx!, width, height, tVal, smoothMx, smoothMy, sizeScale);
        break;
      case 'klein':
        renderKlein(ctx!, width, height, tVal, smoothMx, smoothMy, sizeScale);
        break;
      case 'mobius':
        renderMobius(ctx!, width, height, tVal, smoothMx, smoothMy, sizeScale);
        break;
      case 'hopf':
        renderHopf(ctx!, width, height, tVal, smoothMx, smoothMy, sizeScale);
        break;
      case 'necker':
        renderNecker(ctx!, width, height, tVal, smoothMx, smoothMy, sizeScale);
        break;
      case 'sigil':
        renderSigil(ctx!, width, height, tVal);
        break;
    }

    if (!reducedMotion) {
      const sparkCount = kind === 'sigil' ? 6 : kind === 'mobius' ? 14 : Math.min(width, height) >= 420 ? 18 : 12;
      drawOrbitingSparks(ctx!, width, height, tVal, smoothMx, smoothMy, sparkCount, spinBoost, sizeScale);
    }
  };

  const resize = () => {
    const rect = canvas.getBoundingClientRect();
    width = Math.max(1, Math.round(rect.width));
    height = Math.max(1, Math.round(rect.height));
    // 大画幅雕塑限制在 1.5x DPR，兼顾超锐抗锯齿与轻盈绘制开销
    dpr = Math.min(window.devicePixelRatio || 1, Math.min(width, height) > 420 ? 1.5 : 2);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    if (reducedMotion) {
      drawFrame(1.15);
    }
  };
  resize();

  const ro = new ResizeObserver(resize);
  ro.observe(canvas);

  if (reducedMotion) {
    drawFrame(1.15);
    return {
      dispose() {
        disposed = true;
        ro.disconnect();
      },
    };
  }

  const io = new IntersectionObserver(
    (entries) => {
      const visible = entries[0]?.isIntersecting ?? true;
      if (visible && !inView && !disposed && !document.hidden) {
        inView = true;
        last = performance.now();
        rafId = requestAnimationFrame(tick);
      } else if (!visible) {
        inView = false;
        cancelAnimationFrame(rafId);
      }
    },
    { threshold: 0.02 },
  );
  io.observe(canvas);

  const onPointerMove = (e: PointerEvent) => {
    if (!interactive || e.pointerType === 'touch') return;
    const rect = canvas.getBoundingClientRect();
    const nx = ((e.clientX - (rect.left + rect.width * 0.5)) / Math.max(180, window.innerWidth * 0.5));
    const ny = ((e.clientY - (rect.top + rect.height * 0.5)) / Math.max(180, window.innerHeight * 0.5));
    targetMx = Math.max(-1, Math.min(1, nx));
    targetMy = Math.max(-1, Math.min(1, ny));
  };

  const onPointerDown = () => {
    if (!interactive) return;
    spinBoost = Math.min(1.6, spinBoost + 0.95);
  };

  const onPointerLeave = () => {
    targetMx = 0;
    targetMy = 0;
  };

  const onVisibility = () => {
    if (document.hidden) {
      cancelAnimationFrame(rafId);
    } else if (!disposed && inView) {
      last = performance.now();
      rafId = requestAnimationFrame(tick);
    }
  };

  if (interactive) {
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerdown', onPointerDown, { passive: true });
    document.documentElement.addEventListener('pointerleave', onPointerLeave);
  }
  document.addEventListener('visibilitychange', onVisibility);

  function tick(now: number) {
    if (disposed || !inView) return;

    const dt = Math.min((now - last) / 1000, 0.06);
    last = now;
    elapsed += dt;
    spinBoost *= Math.exp(-dt * 2.4);
    phaseTime += dt * ((kind === 'sigil' ? 0.65 : 1.0) + spinBoost * 1.85);

    rafId = requestAnimationFrame(tick);

    const lerp = 1 - Math.exp(-dt * 4.8);
    smoothMx += (targetMx - smoothMx) * lerp;
    smoothMy += (targetMy - smoothMy) * lerp;

    drawFrame(phaseTime);
  }

  rafId = requestAnimationFrame(tick);

  return {
    dispose() {
      disposed = true;
      cancelAnimationFrame(rafId);
      ro.disconnect();
      io.disconnect();
      if (interactive) {
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerdown', onPointerDown);
        document.documentElement.removeEventListener('pointerleave', onPointerLeave);
      }
      document.removeEventListener('visibilitychange', onVisibility);
    },
  };
}
