/**
 * 场景几何曲线：相机关键帧插值 + 公式曲面的路径函数。
 *
 * 这一层是纯数学，不含 three.js 依赖，方便单独调参。
 */

import { COVER_SHEET_START, HOLE_RADIUS, KEY_ELEVATION, KEY_RADIUS, KEY_T, KEY_THETA } from './constants';

export const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

/** 滚动进度归一化：页面可滚动高度为 0 时返回 0，避免除零 */
export const scrollProgress = (scrollY: number, scrollHeight: number, innerHeight: number) =>
  scrollHeight <= innerHeight ? 0 : clamp01(scrollY / (scrollHeight - innerHeight));

/** 平滑阶跃，和 GLSL 的 smoothstep 同语义 */
export const smoothstep = (edge0: number, edge1: number, x: number) => {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
};

/**
 * 非均匀 Catmull-Rom 插值。
 *
 * 关键帧在时间轴上分布不均（0 / .15 / .4 / .65 / .9 / 1），
 * 用单调三次 Hermite（Fritsch–Carlson 切线）避免过冲，镜头不会甩出去。
 */
export function catmullRom(values: number[], t: number): number {
  const x = clamp01(t);
  let i = 0;
  while (i < KEY_T.length - 2 && x > KEY_T[i + 1]) i++;

  const slope = (k: number) => (values[k + 1] - values[k]) / (KEY_T[k + 1] - KEY_T[k]);

  // Fritsch–Carlson：相邻斜率异号时切线归零，保证单调、不过冲
  const tangent = (k: number) => {
    if (k === 0 || k === KEY_T.length - 1) return 0;
    const prev = slope(k - 1);
    const next = slope(k);
    if (prev * next <= 0) return 0;
    return (2 * prev * next) / (prev + next);
  };

  const span = KEY_T[i + 1] - KEY_T[i];
  const u = (x - KEY_T[i]) / span;
  const u2 = u * u;
  const u3 = u2 * u;

  return (
    (2 * u3 - 3 * u2 + 1) * values[i] +
    (u3 - 2 * u2 + u) * span * tangent(i) +
    (-2 * u3 + 3 * u2) * values[i + 1] +
    (u3 - u2) * span * tangent(i + 1)
  );
}

export interface CameraFrame {
  theta: number;
  elevation: number;
  radius: number;
  position: [number, number, number];
  target: [number, number, number];
}

/**
 * 由滚动进度求相机位置。
 *
 * 相机在球坐标里绕着黑洞走：theta 控制水平绕行、elevation 控制俯仰、
 * radius 控制远近。target 在末段会向中心收拢，形成「坠入」的观感。
 */
export function cameraAt(progress: number, compact = false): CameraFrame {
  const t = clamp01(progress);
  const theta = catmullRom(KEY_THETA, t);
  const elevation = catmullRom(KEY_ELEVATION, t);
  const radius = catmullRom(KEY_RADIUS, t);

  const position: [number, number, number] = [
    Math.sin(theta) * Math.cos(elevation) * radius,
    Math.sin(elevation) * radius,
    Math.cos(theta) * Math.cos(elevation) * radius,
  ];

  // 末段 target 收缩到 0 附近，视线直冲视界
  const shrink = -2.8 * Math.sin(Math.PI * clamp01((t - 0.65) / 0.35)) ** 2;

  return {
    theta,
    elevation,
    radius,
    position,
    target: [Math.cos(theta) * shrink, compact ? 0.04 : 0.1, -Math.sin(theta) * shrink],
  };
}

/**
 * 公式曲面第 `sheet` 张、沿路径 `t ∈ [0,1]`、横向 `across ∈ [0,1]` 处的三维坐标。
 *
 * sheet 0..6 是沿对数螺旋展开的宽曲面，7/8 是贴在相机附近的「封面」曲面，
 * 用于把画面整个包住。
 */
export function sheetPath(sheet: number, t: number, across: number): [number, number, number] {
  if (sheet >= COVER_SHEET_START) {
    // 封面曲面：贴着相机路径走，最后收拢成一个环
    const follow = (u: number): [number, number, number] => {
      const a = cameraAt(0.63 + u * 0.24);
      const b = cameraAt(0.631 + u * 0.24);
      const dx = b.position[0] - a.position[0];
      const dz = b.position[2] - a.position[2];
      const len = Math.hypot(dx, dz) || 1e-6;
      const side = (sheet === 7 ? -1 : 1) * (2.8 + 0.45 * Math.sin(u * Math.PI));
      const fade = clamp01(u / 0.55);
      const lift = 5 * (1 - fade * fade * (3 - 2 * fade));
      return [
        a.position[0] + (dz / len) * side,
        a.position[1] + (across - 0.5) * 5.7 + Math.sin(u * Math.PI * 2) * 0.45 - lift,
        a.position[2] - (dx / len) * side,
      ];
    };

    if (t <= 0.62) return follow(t / 0.68);

    const end = follow(1);
    const k = (t - 0.68) / 0.32;
    const r = Math.hypot(end[0], end[2]);
    const angle = Math.atan2(end[2], end[0]) + k * k * 2.7;
    const radius = 1.4 + (r - 1.4) * (1 - k);
    const spiral: [number, number, number] = [
      Math.cos(angle) * radius,
      end[1] * (1 - k) ** 4 - 3 * Math.sin(Math.PI * k) - 0.4 * k,
      Math.sin(angle) * radius,
    ];

    if (t >= 0.75) return spiral;

    // 0.62~0.75 之间做一次平滑过渡，避免折角
    const blendT = clamp01((t - 0.62) / 0.13);
    const blend = blendT * blendT * (3 - 2 * blendT);
    const from = follow(t / 0.68);
    return [
      from[0] + (spiral[0] - from[0]) * blend,
      from[1] + (spiral[1] - from[1]) * blend,
      from[2] + (spiral[2] - from[2]) * blend,
    ];
  }

  // —— 以下公式与原站 `pl()` 逐项对应，不要随意改系数 ——
  const angle = sheet * 0.898 + 0.78 - t * (2.85 + 0.28 * Math.sin(sheet * 2.1));
  const baseRadius = 0.8 + (21.3 + sheet * 0.8) * t ** 0.85;

  // 带宽：原站是 (1.4 + r*0.32)，之前被我放大到 (4.6 + r*1.05)，
  // 结果丝带宽了 3 倍、彼此穿插成一团乱麻。这里原样还原。
  const bandWidth =
    (1.4 + baseRadius * 0.32) *
    (sheet % 2 === 0 || sheet === 3 ? 1 : 0.48) *
    Math.min(1, t * 5);

  // 横截面倾角：只有 3 / 4 / 6 号是「竖起来」的，其余近乎水平。
  // 原站正是靠这个分布形成「层层平行幕布」而不是杂乱丝带。
  const bank =
    (sheet === 3 ? 1.3 : sheet === 4 ? 1.12 : sheet === 6 ? 0.7 : 0.22) *
    Math.sin(Math.min(1, t * 1.8) * Math.PI * 0.5);

  const radial = baseRadius + (across - 0.5) * bandWidth * Math.cos(bank);
  const vertical =
    -0.55 * Math.min(1, t * 5) -
    t * (1.5 + sheet * 0.18) +
    Math.sin(t * Math.PI * 1.6 + sheet) * t * 0.7 +
    (across - 0.5) * bandWidth * Math.sin(bank) +
    (sheet === 3 ? 0.55 * Math.sin(t * Math.PI) : 0);

  // 越靠近视界，曲面越向赤道面压平
  const flatten = clamp01((baseRadius - HOLE_RADIUS) / 3.06);
  const y = vertical * flatten * flatten * (3 - 2 * flatten);

  return [Math.cos(angle) * radial, y, Math.sin(angle) * radial];
}
