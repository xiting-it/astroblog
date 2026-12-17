export type Vec3Tuple = [number, number, number];

export interface CameraPose {
  theta: number;
  elevation: number;
  radius: number;
  position: Vec3Tuple;
  target: Vec3Tuple;
}

export const clamp01 = (value: number): number => Math.max(0, Math.min(1, value));

export const computeScrollProgress = (
  scrollY: number,
  scrollHeight: number,
  innerHeight: number,
): number => (scrollHeight <= innerHeight ? 0 : clamp01(scrollY / (scrollHeight - innerHeight)));

const CAMERA_STOPS = [0, 0.15, 0.4, 0.65, 0.9, 1] as const;
const CAMERA_THETAS = [-0.55, -0.48, 0.95, 2.05, 2.92, 3.18] as const;
const CAMERA_ELEVATIONS = [0.18, 0.25, 0.92, 0.055, 0.22, 0.24] as const;
const CAMERA_RADII = [18.8, 18, 27.5, 21, 12.2, 10.6] as const;

/**
 * Monotone cubic Hermite interpolation (harmonic-mean tangents) across CAMERA_STOPS.
 */
function sampleMonotoneHermite(values: readonly number[], t: number): number {
  let segment = 0;
  while (segment < CAMERA_STOPS.length - 2 && t > CAMERA_STOPS[segment + 1]) {
    segment++;
  }

  const secant = (index: number): number =>
    (values[index + 1] - values[index]) / (CAMERA_STOPS[index + 1] - CAMERA_STOPS[index]);

  const tangent = (index: number): number => {
    if (index === 0 || index === CAMERA_STOPS.length - 1) return 0;
    const prevSlope = secant(index - 1);
    const nextSlope = secant(index);
    return prevSlope * nextSlope <= 0
      ? 0
      : (2 * prevSlope * nextSlope) / (prevSlope + nextSlope);
  };

  const span = CAMERA_STOPS[segment + 1] - CAMERA_STOPS[segment];
  const s = (t - CAMERA_STOPS[segment]) / span;

  return (
    (2 * s ** 3 - 3 * s ** 2 + 1) * values[segment] +
    (s ** 3 - 2 * s ** 2 + s) * span * tangent(segment) +
    (-2 * s ** 3 + 3 * s ** 2) * values[segment + 1] +
    (s ** 3 - s ** 2) * span * tangent(segment + 1)
  );
}

/**
 * Evaluates the orbital camera position and look-at target along normalized scroll progress [0, 1].
 */
export function evaluateCameraPose(progress: number, isPortrait = false): CameraPose {
  const t = clamp01(progress);
  const theta = sampleMonotoneHermite(CAMERA_THETAS, t);
  const elevation = sampleMonotoneHermite(CAMERA_ELEVATIONS, t);
  const radius = sampleMonotoneHermite(CAMERA_RADII, t);

  const position: Vec3Tuple = [
    Math.sin(theta) * Math.cos(elevation) * radius,
    Math.sin(elevation) * radius,
    Math.cos(theta) * Math.cos(elevation) * radius,
  ];

  const lateralShift = -2.8 * Math.sin(Math.PI * clamp01((t - 0.65) / 0.35)) ** 2;

  return {
    theta,
    elevation,
    radius,
    position,
    target: [Math.cos(theta) * lateralShift, isPortrait ? 0.04 : 0.1, -Math.sin(theta) * lateralShift],
  };
}

/**
 * Parametric surface generator for the 9 sculptural formula ribbons.
 * - Indices 0..6: flowing silk-Möbius spirals with continuous helical twist, concave silk camber,
 *   and alternating upper/lower celestial elevation arcs that unwind gracefully into the horizon.
 * - Indices 7..8: twin concave cathedral-arch corridor ribbons embracing the camera path before plunging inward.
 */
export function evaluateSheetPoint(sheetIndex: number, u: number, v: number): Vec3Tuple {
  const sAcross = v - 0.5;
  // Parabolic cross-section camber vanishes smoothly at u=0 and u=1 so offscreen Bezier extensions join seamlessly.
  const camberProfile = (0.25 - sAcross * sAcross) * Math.sin(clamp01(u) * Math.PI);

  if (sheetIndex >= 7) {
    const sideSign = sheetIndex === 7 ? -1 : 1;
    const sampleCorridor = (s: number): Vec3Tuple => {
      const current = evaluateCameraPose(0.63 + s * 0.24);
      const next = evaluateCameraPose(0.631 + s * 0.24);
      const dx = next.position[0] - current.position[0];
      const dz = next.position[2] - current.position[2];
      const horizontalLen = Math.hypot(dx, dz);
      const nx = dz / horizontalLen;
      const nz = -dx / horizontalLen;

      // Graceful concave arch cupping the camera instead of flat vertical walls.
      const archCup = (0.25 - sAcross * sAcross) * 2.2 * Math.sin(clamp01(s) * Math.PI);
      const twist = sideSign * (0.22 + 0.34 * Math.sin(s * Math.PI * 1.15));
      const heightSpan = 5.6 + 0.8 * Math.sin(s * Math.PI);
      const lateralOffset = sideSign * (2.95 + 0.55 * Math.sin(s * Math.PI) + archCup) + sAcross * heightSpan * Math.sin(twist);
      const dropProgress = clamp01(s / 0.58);
      const entryDrop = 4.6 * (1 - dropProgress * dropProgress * (3 - 2 * dropProgress));

      return [
        current.position[0] + nx * lateralOffset,
        current.position[1] + sAcross * heightSpan * Math.cos(twist) + Math.sin(s * Math.PI * 2) * 0.42 - entryDrop,
        current.position[2] + nz * lateralOffset,
      ];
    };

    if (u <= 0.62) return sampleCorridor(u / 0.68);

    const anchor = sampleCorridor(1);
    const plunge = (u - 0.68) / 0.32;
    const anchorRadius = Math.hypot(anchor[0], anchor[2]);
    const spiralAngle = Math.atan2(anchor[2], anchor[0]) + plunge * plunge * 2.85;
    const spiralRadius = 1.42 + (anchorRadius - 1.42) * (1 - plunge);
    const spiralPoint: Vec3Tuple = [
      Math.cos(spiralAngle) * spiralRadius,
      anchor[1] * (1 - plunge) ** 3.6 - 2.6 * Math.sin(Math.PI * plunge) - 0.35 * plunge,
      Math.sin(spiralAngle) * spiralRadius,
    ];

    if (u >= 0.76) return spiralPoint;

    const blend = clamp01((u - 0.62) / 0.14);
    const smooth = blend * blend * (3 - 2 * blend);
    const corridorPoint = sampleCorridor(u / 0.68);
    return [
      corridorPoint[0] + (spiralPoint[0] - corridorPoint[0]) * smooth,
      corridorPoint[1] + (spiralPoint[1] - corridorPoint[1]) * smooth,
      corridorPoint[2] + (spiralPoint[2] - corridorPoint[2]) * smooth,
    ];
  }

  // Golden-angle staggered celestial spirals with smooth S-curve width breathing and calm, graceful roll.
  const angle = sheetIndex * 0.8976 + 0.76 - u * (2.92 + 0.22 * Math.sin(sheetIndex * 1.9));
  const baseRadius = 0.82 + (21.4 + sheetIndex * 0.8) * u ** 0.86;

  const tIn = clamp01(u / 0.22);
  const smoothIn = tIn * tIn * (3 - 2 * tIn);
  const breath = 0.9 + 0.14 * Math.sin(u * Math.PI * 1.2 + sheetIndex * 0.8);
  const isHeroRibbon = sheetIndex % 2 === 0 || sheetIndex === 3;
  const bandWidth = (1.3 + baseRadius * 0.28) * (isHeroRibbon ? 0.96 : 0.5) * smoothIn * breath;

  // Gentle, progressive silk roll (no harsh pinching or tangled flips).
  const baseRoll = sheetIndex === 3 ? 1.05 : sheetIndex === 4 ? 0.88 : sheetIndex === 6 ? 0.58 : 0.24;
  const helicalRoll =
    (baseRoll + (sheetIndex % 2 === 0 ? 0.32 : -0.24) * u + 0.14 * Math.sin(u * Math.PI * 1.6 + sheetIndex)) *
    Math.sin(clamp01(u * 1.65) * Math.PI * 0.5);

  const camberNormalR = -Math.sin(helicalRoll) * camberProfile * bandWidth * 0.28;
  const camberNormalY = Math.cos(helicalRoll) * camberProfile * bandWidth * 0.28;

  const radius = baseRadius + sAcross * bandWidth * Math.cos(helicalRoll) + camberNormalR;
  const spineWave =
    -0.5 * smoothIn -
    u * (1.35 + sheetIndex * 0.16) +
    Math.sin(u * Math.PI * 1.6 + sheetIndex) * u * 0.72 +
    (sheetIndex === 3 ? 0.6 * Math.sin(u * Math.PI) : 0);
  const rawY = spineWave + sAcross * bandWidth * Math.sin(helicalRoll) + camberNormalY;

  const horizonTaper = clamp01((baseRadius - 1.94) / 3.2);
  const smoothHorizon = horizonTaper * horizonTaper * (3 - 2 * horizonTaper);

  return [
    Math.cos(angle) * radius,
    rawY * smoothHorizon,
    Math.sin(angle) * radius,
  ];
}
