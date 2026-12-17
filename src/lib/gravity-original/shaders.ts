import type { Vec3Tuple } from './curves';

export const INTERACTION_GLSL = /* glsl */ `
uniform vec2 uPointer, uClickPointer;
uniform float uPointerActive, uClickAge, uAspect, uInteraction;

float pointerHover(vec2 screen) {
  vec2 delta = (screen - uPointer) * vec2(uAspect, 1.0);
  return exp(-dot(delta, delta) * 24.0) * uPointerActive * uInteraction;
}

float clickWave(vec2 screen) {
  float distanceToClick = length((screen - uClickPointer) * vec2(uAspect, 1.0));
  float ring = (distanceToClick - uClickAge * 1.15) * 12.0;
  return exp(-ring * ring) * exp(-uClickAge * 1.3) * uInteraction;
}
`;

export const GRAVITY_FIELD_GLSL = /* glsl */ `
uniform vec3 uHole;

vec3 gravityPosition(vec3 p) {
  if (dot(uHole, uHole) < 0.000001) return p;
  // Integrate a compact velocity field along the sink's displacement. Each
  // small step preserves orientation, unlike one large weighted translation
  // whose Jacobian can turn negative and fold a sheet into a sharp connector.
  vec3 q = p;
  vec3 delta = uHole / 16.0;
  for (int i = 0; i < 16; i++) {
    vec3 center = delta * float(i);
    float influence = 1.0 - smoothstep(2.0, 15.0, length(q - center));
    q += delta * influence;
  }
  return q;
}
`;

/**
 * CPU mirror of GLSL gravityPosition() used to keep sheet arclength UVs distortion-free
 * when the user drags the black hole core.
 */
export function displaceByGravityField(
  point: readonly [number, number, number],
  holeOffset: readonly [number, number, number],
  out: Vec3Tuple = [0, 0, 0],
): Vec3Tuple {
  const smoothstep = (edge0: number, edge1: number, x: number): number => {
    const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
    return t * t * (3 - 2 * t);
  };

  if (Math.hypot(holeOffset[0], holeOffset[1], holeOffset[2]) < 0.001) {
    out[0] = point[0];
    out[1] = point[1];
    out[2] = point[2];
    return out;
  }

  let x = point[0];
  let y = point[1];
  let z = point[2];
  const dx = holeOffset[0] / 16;
  const dy = holeOffset[1] / 16;
  const dz = holeOffset[2] / 16;

  for (let i = 0; i < 16; i++) {
    const influence = 1 - smoothstep(2, 15, Math.hypot(x - dx * i, y - dy * i, z - dz * i));
    x += dx * influence;
    y += dy * influence;
    z += dz * influence;
  }

  out[0] = x;
  out[1] = y;
  out[2] = z;
  return out;
}

export const SHEET_VERTEX_SHADER = /* glsl */ `
${INTERACTION_GLSL}
${GRAVITY_FIELD_GLSL}
uniform float uTime, uPortalCharge, uPortalDive;
attribute vec2 aFlowUv;
varying vec2 vUv;
varying vec2 vFlowUv;
varying vec3 vWorld;
varying vec4 vClip;
varying vec3 vHorizon;
varying vec3 vCoreWorld;

void main() {
  vUv = uv;
  vFlowUv = aFlowUv;
  vec3 p = gravityPosition(position);

  // Silky traveling undulation along each ribbon's normal so the fabric breathes smoothly.
  float outsideCore = smoothstep(1.94, 5.2, length(p - uHole));
  float silkBelly = sin(clamp(uv.y, 0.0, 1.0) * 3.14159);
  float silkWave =
    sin(aFlowUv.x * 0.24 - uTime * 0.52 + p.z * 0.16) * 0.11 +
    cos(aFlowUv.x * 0.11 + aFlowUv.y * 0.45 + uTime * 0.32) * 0.06;
  p += normal * silkWave * (0.4 + 0.6 * silkBelly) * outsideCore;
  p.y += sin(p.x * 0.28 + p.z * 0.22 + uTime * 0.18) * 0.05 * outsideCore;

  // Compress the surrounding formula corridor inward as the visitor charges the portal spring.
  float portalPull = clamp(uPortalCharge * 0.24 + uPortalDive * 0.48, 0.0, 0.72);
  if (portalPull > 0.001) {
    vec3 rel = p - uHole;
    float dist = length(rel);
    float zone = smoothstep(2.0, 14.0, dist);
    float targetDist = max(1.98, dist * (1.0 - portalPull * zone));
    p = uHole + (rel / max(0.001, dist)) * targetDist;
  }

  vec4 clip = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
  vec2 screen = clip.xy / max(0.01, clip.w);
  float hover = pointerHover(screen) * step(0.0, clip.w);
  float wave = clickWave(screen) * step(0.0, clip.w);
  float cameraClearance = smoothstep(1.3, 3.0, length((modelViewMatrix * vec4(p, 1.0)).xyz));
  p += normal * (hover * 0.48 * sin(uTime * 2.2 + screen.x * 4.5) + wave * 0.72) * outsideCore * cameraClearance;
  vWorld = (modelMatrix * vec4(p, 1.0)).xyz;
  gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
  vClip = gl_Position;
  vec4 holeClip = projectionMatrix * modelViewMatrix * vec4(uHole, 1.0);
  vHorizon = vec3(holeClip.xy / holeClip.w, 1.94 * projectionMatrix[1][1] / holeClip.w);
  vCoreWorld = (modelMatrix * vec4(uHole, 1.0)).xyz;
}
`;

export const SHEET_FRAGMENT_SHADER = /* glsl */ `
${INTERACTION_GLSL}
uniform sampler2D uAtlas;
uniform vec3 uColor;
uniform vec3 uAccentColor;
uniform float uTime, uPortalCharge, uPortalDive;
uniform vec3 uHover;
uniform float uHoverStrength;
uniform float uPulse;
uniform vec2 uRepeat;
uniform vec2 uAtlasOffset;
uniform float uFlow;
uniform float uVisibility;
varying vec2 vUv;
varying vec2 vFlowUv;
varying vec3 vWorld;
varying vec4 vClip;
varying vec3 vHorizon;
varying vec3 vCoreWorld;

void main() {
  // Physical arc length and transverse distance preserve glyph proportions on
  // wide folds. Each sheet starts on different rows of the formula library.
  float flowBoost = 1.0 + uPortalCharge * 0.65 + uPortalDive * 1.45;
  vec2 lettering = vFlowUv * uRepeat + uAtlasOffset + vec2(uTime * uFlow * flowBoost, 0.0);
  float text = texture2D(uAtlas, lettering).r;

  // Safely resolve bent surface normal without zero-length NaN on grazing folds.
  vec3 rawNormal = cross(dFdx(vWorld), dFdy(vWorld));
  float normalLen = length(rawNormal);
  vec3 surfaceNormal = normalLen > 1e-5 ? (rawNormal / normalLen) : vec3(0.0, 1.0, 0.0);
  vec3 toEyeVec = cameraPosition - vWorld;
  vec3 toEye = toEyeVec / max(1e-4, length(toEyeVec));
  vec3 toCoreVec = vCoreWorld - vWorld;
  float coreDist = length(toCoreVec);
  vec3 toCore = toCoreVec / max(1e-4, coreDist);
  float ndotv = clamp(abs(dot(surfaceNormal, toEye)), 0.0, 1.0);
  float grazing = pow(max(1e-4, 1.0 - ndotv), 2.5);
  float coreLight = exp(-coreDist * 0.048);
  float backlight = clamp(abs(dot(surfaceNormal, toCore)), 0.0, 1.0);

  float fineInk = texture2D(uAtlas, lettering * vec2(3.0, 4.0) + vec2(0.137, 0.319)).r;
  float microInk = texture2D(uAtlas, lettering * vec2(9.0, 11.0) + vec2(0.593, 0.721)).r;
  float glint = pow(max(1e-4, 0.5 + 0.5 * sin(vFlowUv.x * 1.6 - vFlowUv.y * 2.8 - uTime * 0.65)), 16.0);

  // Subtle warm light packets drifting inward along the equations toward the event horizon.
  float flowSign = uFlow >= 0.0 ? 1.0 : -1.0;
  float infallPacket = pow(max(1e-4, 0.5 + 0.5 * sin(vFlowUv.x * 0.34 + flowSign * uTime * 1.25 + uAtlasOffset.x * 24.0)), 10.0);
  float rowAccent = 0.28 + 0.72 * pow(max(1e-4, 0.5 + 0.5 * sin(vFlowUv.y * 1.15 + uAtlasOffset.y * 41.0)), 5.0);
  float pulse = 0.92 + 0.08 * sin(vUv.x * 24.0 + uTime * 0.22);

  vec2 screen = vClip.xy / max(0.01, abs(vClip.w));
  float hover = pointerHover(screen);
  float wave = clickWave(screen);

  // Soft feathered silk edges & gentle longitudinal taper so ribbons never clip with hard rectangular borders.
  float edgeDistance = clamp(min(vUv.y, 1.0 - vUv.y), 0.0, 0.5);
  float feather = smoothstep(0.0, 0.18, edgeDistance);
  float endFade = smoothstep(0.0, 0.09, vUv.x) * (1.0 - smoothstep(0.92, 1.25, vUv.x));
  float silkSelvedge = exp(-edgeDistance * 85.0) * 0.08 * (0.3 + grazing * 1.8) * (0.4 + coreLight * 0.8);
  float veil = (0.001 + 0.012 * grazing * (0.35 + coreLight * 0.8) + 0.006 * infallPacket * coreLight) * sin(clamp(vUv.y, 0.0, 1.0) * 3.14159);

  // Keep the black hole shadow silhouette clean while letting luminous glyphs pass gracefully in front.
  float membrane = smoothstep(vHorizon.z * 0.96, vHorizon.z * 1.35, length((screen - vHorizon.xy) * vec2(uAspect, 1.0)));
  silkSelvedge *= membrane;
  veil *= membrane;

  float primary = text * feather * (0.48 * rowAccent + infallPacket * 0.42 + hover * 2.4 + wave * 2.8) * pulse;
  float filigree = (fineInk * (0.045 + coreLight * 0.08 + infallPacket * 0.05) + microInk * (0.012 + glint * 0.18 * coreLight)) * feather;
  float portalLift = 1.0 + uPortalCharge * 0.45 + uPortalDive * 0.65;
  float luminosity = (primary + filigree + silkSelvedge * (0.65 + wave * 1.4 + uPortalCharge * 1.1) + veil * 0.6) * uVisibility * endFade * portalLift;

  // Understated starlight silver-pearl so formulas whisper like cosmic constellations without clashing.
  vec3 foldTint = mix(uColor, uAccentColor, clamp(grazing * 0.55 + coreLight * 0.4, 0.0, 1.0));
  vec3 pearlWhite = vec3(0.90, 0.95, 1.0);
  vec3 tint = mix(
    foldTint,
    pearlWhite,
    clamp(grazing * 0.42 + backlight * coreLight * 0.25 + infallPacket * 0.25 + hover * 0.42 + uPortalCharge * 0.25, 0.0, 0.82)
  );

  gl_FragColor = vec4(max(vec3(0.0), tint * luminosity), 1.0);
}
`;

export const DISK_VERTEX_SHADER = /* glsl */ `
varying vec2 vScreen;

void main() {
  vScreen = position.xy;
  gl_Position = vec4(position.xy, 1.0, 1.0);
}
`;

export const DISK_FRAGMENT_SHADER = /* glsl */ `
${INTERACTION_GLSL}
uniform vec3 uEye, uRight, uUp, uForward;
uniform float uTanFov, uTime, uPulse, uPixelHeight, uPortalCharge, uPortalDive;
uniform sampler2D uAtlas;
varying vec2 vScreen;

float equationInk(vec2 uv, float repeatAngle, float repeatRadius, vec3 p) {
  // Implicit mip derivatives are undefined in divergent ray-march branches.
  // Estimate the footprint explicitly so D3D/NVIDIA and software agree.
  float footprint = 2.0 * length(p - uEye) * uTanFov / max(1.0, uPixelHeight);
  float texelDensity = max(
    ATLAS_W * repeatAngle / (6.283185 * max(1.0, length(p.xz))),
    ATLAS_H * repeatRadius
  );
  float lod = clamp(log2(max(1.0, footprint * texelDensity)) - 0.25, 0.0, 8.0);
  return texture2DLodEXT(uAtlas, fract(uv), lod).r;
}

vec2 rot2(vec2 v, float ang) {
  float c = cos(ang);
  float s = sin(ang);
  return vec2(c * v.x - s * v.y, s * v.x + c * v.y);
}

float diskHash(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 34.23);
  return fract(p.x * p.y);
}

float diskNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(diskHash(i), diskHash(i + vec2(1.0, 0.0)), f.x),
    mix(diskHash(i + vec2(0.0, 1.0)), diskHash(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}

float diskFbm(vec2 p) {
  float v = 0.0;
  float amp = 0.54;
  mat2 m = mat2(0.80, -0.60, 0.60, 0.80);
  for (int i = 0; i < 3; i++) {
    v += amp * diskNoise(p);
    p = m * p * 2.08 + vec2(7.3, 11.1);
    amp *= 0.48;
  }
  return v;
}

// 100% 360-degree seamless swirling accretion plasma using spiral-twisted Cartesian FBM.
// Zero atan() branch cut seam and zero rigid vinyl-record stripes.
vec2 spiralPlasma(vec2 xz, float r, float time) {
  float logR = log(max(r, 1.0));
  // Differential Keplerian shear angles (smooth function of r only -> seamless around full circle).
  float angSlow = -time * 0.26 - 2.65 * logR;
  float angFast = -time * 0.54 - 4.45 * logR;
  vec2 qSlow = rot2(xz, angSlow) * (0.52 / pow(max(r, 1.5), 0.22));
  vec2 qFast = rot2(xz, angFast) * (1.28 / pow(max(r, 1.5), 0.16));

  // Domain-warped turbulent plasma arms & glowing outer filaments.
  float warp = diskFbm(qSlow * 0.85 + vec2(time * 0.05, -time * 0.04));
  float clouds = diskFbm(qSlow + vec2(warp * 1.45, -warp * 1.15));
  float wisps = diskFbm(qFast + vec2(clouds * 1.85, warp * 1.25));

  // Organic spiral arms (strictly integer angular multiples -> zero seam).
  float a = atan(xz.y, xz.x);
  float spiralArm = 0.5 + 0.5 * cos(2.0 * (a - time * 0.22 - 2.15 * logR) + warp * 2.6);
  float fineArm = 0.5 + 0.5 * cos(3.0 * (a - time * 0.38 - 3.35 * logR) + wisps * 3.1);

  float density = clamp(clouds * 0.65 + wisps * 0.42 + spiralArm * 0.36 - 0.28, 0.0, 1.45);
  // Carve deeper dark turbulent canyons between blazing spiral arms for dramatic cinema contrast.
  density = pow(max(1e-4, density), 1.35);
  float brightFilaments = pow(max(1e-4, clamp(wisps * 0.72 + fineArm * 0.50, 0.0, 1.0)), 2.5);
  return vec2(density, brightFilaments);
}

vec3 celestialRingRamp(float temp) {
  vec3 deepSapphire = vec3(0.06, 0.15, 0.36);
  vec3 electricIce = vec3(0.28, 0.58, 0.98);
  vec3 celestialPearl = vec3(0.84, 0.93, 1.0);
  vec3 incandescentWhite = vec3(1.0, 0.99, 0.97);
  if (temp < 0.28) return mix(deepSapphire, electricIce, temp / 0.28);
  if (temp < 0.66) return mix(electricIce, celestialPearl, (temp - 0.28) / 0.38);
  return mix(celestialPearl, incandescentWhite, (temp - 0.66) / 0.34);
}

vec3 emission(vec3 p, vec3 rayDir, int crossingIndex, float waveBoost) {
  float r = length(p.xz);
  float a = atan(p.z, p.x);
  float inner = smoothstep(1.24, 1.54, r);
  // Rich luminous inner accretion disk hugging the event horizon, fading cleanly before the outer GPT-Astra star-arm lanes.
  float outer = 1.0 - smoothstep(4.2, 8.2, r);
  if (outer <= 0.001) return vec3(0.0);

  float spinRate = 0.34 + uPortalCharge * 0.32 + uPortalDive * 0.65;
  float keplerFactor = 0.70 + 1.50 * pow(1.85 / max(r, 1.45), 1.15);
  float spin = a - uTime * spinRate * keplerFactor - 1.40 * log(max(r, 1.0));
  float radial = r + uTime * spinRate * 0.85 + waveBoost * 0.35;

  float bend = 0.055 * sin(spin * 2.0 + r * 0.38);
  float ink = equationInk(vec2(spin / 6.283185 * 2.0, (radial * 0.18 + bend) / 3.0), 2.0, 0.06, p);
  float fine = equationInk(vec2(spin / 6.283185 * 7.0 + 0.27, (radial * 0.82 + bend) / 3.0 + 0.37), 7.0, 0.82 / 3.0, p);

  vec2 plasma = spiralPlasma(p.xz, r, uTime * (0.85 + uPortalCharge * 0.55));
  float cloudDensity = plasma.x;
  float filamentFire = plasma.y;

  // Blazing relativistic ISCO core + intensely luminous swirling inner plasma halo around the event horizon.
  float innerHeat = exp(-max(0.0, r - 1.72) * 1.05);
  float midGlow = exp(-max(0.0, r - 2.28) * 0.44);
  float plasmaBreath = 0.90 + 0.14 * sin(uTime * 1.25 - r * 1.15 + a * 2.0);

  float formulaLayer =
    ink * (innerHeat * 0.44 + midGlow * 0.10) +
    fine * (innerHeat * 0.48 + midGlow * 0.12);

  float plasmaBody =
    (innerHeat * 2.05 + midGlow * 0.78) *
    (0.32 + cloudDensity * 1.08 + filamentFire * 1.70) * plasmaBreath;

  float integrated = texture2DLodEXT(uAtlas, vec2(0.5), 12.0).r;
  float luminosity = formulaLayer * (0.45 + cloudDensity * 0.55) + plasmaBody + integrated * (innerHeat * 2.65 + midGlow * 0.26);

  vec3 orbitalTangent = normalize(vec3(-p.z, 0.0, p.x) + vec3(1e-5, 0.0, 0.0));
  vec3 toViewer = -normalize(rayDir);
  float approach = dot(orbitalTangent, toViewer);
  float beta = clamp(0.50 * inversesqrt(max(r, 1.55) / 1.55), 0.12, 0.50);
  float doppler = clamp(1.0 / (1.0 - beta * approach), 0.48, 2.05);
  float beaming = mix(1.0, pow(max(1e-4, doppler), 1.82), smoothstep(1.3, 1.9, r));

  // Vivid, radiant gravitationally lensed upper/lower light arch curving over the pitch-black shadow.
  float photonArc = crossingIndex >= 1
    ? (1.35 + 1.85 * exp(-abs(r - 2.04) * 1.75) * (0.68 + 0.32 * max(0.0, approach)))
    : 1.0;

  float portalAnnulus = 1.0 + (uPortalCharge * 1.25 + uPortalDive * 2.0) * exp(-abs(r - 2.05) * 0.78);

  luminosity *= 1.0 + (mix(1.75, 1.0, smoothstep(0.05, 0.24, abs(uEye.y) / length(uEye))) - 1.0) * (1.0 - smoothstep(3.8, 7.6, r));
  luminosity *= beaming * photonArc * portalAnnulus;

  float temp = clamp(
    (doppler - 0.56) / 1.42 +
    pow(max(1e-4, innerHeat), 1.48) * 0.54 +
    filamentFire * 0.28 +
    uPortalCharge * 0.24,
    0.0,
    1.0
  );
  vec3 color = celestialRingRamp(temp);

  return color * luminosity * inner * outer * (1.0 + uPulse * 0.32);
}

void main() {
  vec3 rd = normalize(uForward + uRight * vScreen.x * uAspect * uTanFov + uUp * vScreen.y * uTanFov);
  float projection = dot(uEye, rd);
  float b2 = max(0.0, dot(uEye, uEye) - projection * projection);
  if (b2 > 1296.0 || projection > 0.0) {
    gl_FragColor = vec4(0.0);
    return;
  }
  // The visible body uses the same sphere as the scene's depth occluder. Its
  // normals are reconstructed in 3D, rather than shading a flat screen circle.
  float sphereDiscriminant = 1.94 * 1.94 - b2;
  float sphereDistance = -projection - sqrt(max(0.0, sphereDiscriminant));
  float sphereHit = step(0.0, sphereDiscriminant) * step(0.0, sphereDistance);
  vec3 sphereNormal = normalize(uEye + rd * sphereDistance);
  vec3 viewDirection = normalize(-uEye);
  vec3 diskUp = normalize(vec3(0.0, 1.0, 0.0) - viewDirection * viewDirection.y);
  float upperImage = smoothstep(-0.18, 0.25, dot(rd, diskUp) * length(uEye));
  float facing = clamp(dot(sphereNormal, -rd), 0.0, 1.0);
  float key = max(0.0, dot(sphereNormal, normalize(vec3(-0.8, 0.6, 0.9))));
  // Pitch-black obsidian void inside the event horizon shadow.
  vec3 bodyLight = vec3(0.0018, 0.0026, 0.0052) * pow(max(1e-4, 1.0 - facing), 4.0) * (0.14 + 0.86 * pow(max(1e-4, key), 1.5));

  float waveBoost = clickWave(vScreen);
  vec3 p = uEye + rd * max(0.0, -projection - sqrt(max(0.0, 1296.0 - b2)));
  vec3 velocity = rd;
  float angular = dot(cross(p, velocity), cross(p, velocity));
  vec3 light = vec3(0.0);
  float opacity = 0.0;
  float captured = 0.0;
  int crossings = 0;
  float minR = 100.0;
  vec3 closestPos = p;
  vec3 closestVel = velocity;

  for (int i = 0; i < TRACE_STEPS; i++) {
    float r = length(p);
    if (r < minR) {
      minR = r;
      closestPos = p;
      closestVel = velocity;
    }
    if (r < 0.76) {
      captured = 1.0;
      break;
    }
    if (r > 36.2 && dot(p, velocity) > 0.0) break;
    float stepSize = clamp(r * 0.085, 0.035, 2.0);
    float r2 = r * r;
    vec3 acceleration = -1.14 * angular * p / (r2 * r2 * r);
    vec3 next = p + velocity * stepSize + acceleration * stepSize * stepSize * 0.5;
    float nextR = length(next);
    float n2 = nextR * nextR;
    vec3 nextA = -1.14 * angular * next / max(0.02, n2 * n2 * nextR);
    velocity += (acceleration + nextA) * stepSize * 0.5;

    // Radiant volumetric relativistic horizon corona (r < 7.8), tapering cleanly into pure black before the outer star arms.
    float absY = abs(p.y);
    float diskHalfThickness = 0.20 + 0.052 * max(0.0, r - 1.95);
    if (absY < diskHalfThickness * 2.1 && r > 1.78 && r < 7.8) {
      float inFrontCorona = 1.0 - sphereHit * step(sphereDistance, dot(p - uEye, rd));
      float hNorm = absY / max(0.10, diskHalfThickness);
      float verticalFalloff = exp(-hNorm * hNorm * 3.0);
      float radialFalloff = smoothstep(1.78, 2.32, r) * (1.0 - smoothstep(4.4, 7.8, r));
      float volAng = -uTime * (0.32 + uPortalCharge * 0.28) - 2.4 * log(max(r, 1.0));
      vec2 volQ = rot2(p.xz, volAng) * 0.40;
      float volCloud = diskNoise(volQ) * 0.65 + diskNoise(volQ * 2.35 + vec2(3.7, -2.1)) * 0.35;
      float volWisps = pow(max(1e-4, smoothstep(0.24, 0.94, volCloud)), 1.32);
      vec3 volTan = normalize(vec3(-p.z, 0.0, p.x) + vec3(1e-5, 0.0, 0.0));
      float volApproach = dot(volTan, -normalize(velocity));
      float volDoppler = clamp(1.0 / (1.0 - 0.48 * volApproach), 0.52, 1.92);
      float volDensity = verticalFalloff * radialFalloff * volWisps * exp(-max(0.0, r - 2.0) * 0.48) * stepSize * 0.088 * inFrontCorona;
      vec3 volColor = celestialRingRamp(clamp((volDoppler - 0.52) / 1.38 + exp(-max(0.0, r - 1.95) * 0.68) * 0.42 + volWisps * 0.16, 0.0, 1.0));
      light += volColor * volDensity * pow(max(1e-4, volDoppler), 1.40) * (1.0 - opacity);
      opacity += (1.0 - opacity) * clamp(volDensity * 0.22, 0.0, 0.22);
    }

    if (p.y * next.y < 0.0) {
      vec3 crossing = mix(p, next, p.y / (p.y - next.y));
      // A back-side disk crossing cannot paint over the front hemisphere.
      float inFront = 1.0 - sphereHit * step(sphereDistance, dot(crossing - uEye, rd));
      // Smoothly weight gravitationally lensed upper/lower arches with zero hard seams.
      float archWeight = crossings == 0 ? 1.0 : mix(0.75, 1.24, upperImage);
      vec3 e = emission(crossing, velocity, crossings, waveBoost) * inFront * archWeight;
      light += e * (1.0 - opacity);
      opacity += (1.0 - opacity) * clamp(max(e.r, max(e.g, e.b)) * 0.45, 0.0, 0.94);
      crossings++;
    }
    p = next;
  }

  // Incandescent, blazing diamond-ice Einstein photon-sphere ring hugging the pure pitch-black event horizon.
  float photonRingMask = (1.0 - captured) * (1.0 - sphereHit) * exp(-pow((minR - 1.24) / 0.062, 2.0));
  if (photonRingMask > 0.004) {
    vec3 ringTan = normalize(vec3(-closestPos.z, 0.0, closestPos.x) + vec3(1e-5, 0.0, 0.0));
    float ringApproach = dot(ringTan, -normalize(closestVel));
    float ringDoppler = clamp(1.0 / (1.0 - 0.48 * ringApproach), 0.56, 2.02);
    vec3 ringColor = celestialRingRamp(clamp(0.70 + ringApproach * 0.34 + uPortalCharge * 0.20, 0.0, 1.0));
    float ringEnergy = photonRingMask * (2.85 + uPortalCharge * 1.75 + uPortalDive * 2.45) * pow(max(1e-4, ringDoppler), 1.38);
    light += ringColor * ringEnergy * (1.0 - opacity * 0.58);
    opacity = max(opacity, clamp(photonRingMask * 0.92, 0.0, 0.96));
  }

  light += bodyLight * sphereHit * (1.0 - opacity);
  captured = max(captured, sphereHit);
  light *= 1.0 + pointerHover(vScreen) * 1.25 + waveBoost * 2.4;
  light = max(light, vec3(0.0));
  float ceiling = 4.6 + uPortalCharge * 2.2 + uPortalDive * 3.0;
  light /= 1.0 + max(light.r, max(light.g, light.b)) / ceiling;
  gl_FragColor = vec4(light, max(opacity, captured));
}
`;

export const CARDS_VERTEX_SHADER = /* glsl */ `
${GRAVITY_FIELD_GLSL}
attribute float aSeed;
uniform float uTime, uPointerActive, uPulse, uPixelHeight, uTanFov, uPortalCharge, uPortalDive;
uniform vec3 uRight, uUp;
uniform vec2 uPointer, uClickPointer;
varying vec2 vAtlas;
varying float vFade, vHover, vRadius, vPulse;
varying vec3 vColor;

void main() {
  float age = fract(aSeed * 0.61803398875 + uTime / DURATION);
  float lane = mod(aSeed, 7.0);
  float q = pow(1.0 - age, 0.92);
  float angle = lane * 0.898 + 0.78 - q * (2.85 + 0.28 * sin(lane * 2.1));
  float baseRadius = 0.8 + (21.3 + lane * 0.8) * pow(q, 0.85);
  float bandWidth = (1.4 + baseRadius * 0.32) * (mod(lane, 2.0) < 0.5 || lane == 3.0 ? 1.0 : 0.48) * min(1.0, q * 5.0);
  float across = (fract(aSeed * 0.3234) - 0.5) * 0.6;
  float bank = (lane == 3.0 ? 1.3 : lane == 4.0 ? 1.12 : lane == 6.0 ? 0.7 : 0.22) * sin(min(1.0, q * 1.8) * 3.14159 * 0.5);
  float r = baseRadius + across * bandWidth * cos(bank);
  float y = -0.55 * min(1.0, q * 5.0) - q * (1.5 + lane * 0.18) + sin(q * 3.14159 * 1.6 + lane) * q * 0.7;
  y = (y + across * bandWidth * sin(bank) + (lane == 3.0 ? 0.55 * sin(q * 3.14159) : 0.0)) * smoothstep(1.94, 5.0, baseRadius)
      + 0.18 * smoothstep(1.3, 5.0, r);

  vec3 center = vec3(cos(angle) * r, y, sin(angle) * r);
  center = gravityPosition(center);
  r = length(center - uHole);

  // Pull orbiting equation fragments inward as the portal charges.
  float inward = clamp(uPortalCharge * 0.22 + uPortalDive * 0.45, 0.0, 0.68);
  center = uHole + (center - uHole) * (1.0 - inward * smoothstep(2.0, 12.0, r));
  r = length(center - uHole);

  // Close fragments leave the sheet on different inclined approaches, revealing
  // the front/back hemispheres instead of all orbiting on one flat plane.
  float shell = sin(3.14159 * smoothstep(1.35, 5.0, r));
  center.y += sin(aSeed * 1.713 + angle) * shell * 0.9;
  r = length(center - uHole);

  vec4 clip = projectionMatrix * modelViewMatrix * vec4(center, 1.0);
  vec2 screen = clip.xy / max(0.01, clip.w);
  float distanceToMouse = length(screen - uPointer);
  vHover = exp(-distanceToMouse * distanceToMouse * 25.0) * uPointerActive * step(0.0, clip.w);
  float distanceToClick = length(screen - uClickPointer);
  vPulse = uPulse * exp(-distanceToClick * distanceToClick * 2.5) * step(0.0, clip.w);
  vec2 away = screen - uPointer;
  away /= max(0.01, length(away));
  vec2 clickAway = screen - uClickPointer;
  clickAway /= max(0.01, length(clickAway));

  center += ((uRight * away.x + uUp * away.y) * vHover * 0.65 + (uRight * clickAway.x + uUp * clickAway.y) * vPulse * 1.4) * smoothstep(1.94, 5.0, r);
  float shrink = 0.18 + 0.82 * smoothstep(1.3, 5.0, r);
  float hero = step(0.76, fract(aSeed * 0.713));
  float baseWidth = 0.7 + fract(aSeed * 0.517) * 0.65 + hero * 0.8;
  // Give distant readable accents a modest screen-size floor. Compression is
  // still allowed at the horizon so consumption remains continuous.
  float minimumWidth = (24.0 + hero * 30.0) * 2.0 * max(1.0, clip.w) * uTanFov / max(1.0, uPixelHeight);
  float width = max(baseWidth, min(baseWidth * 1.6, minimumWidth)) * shrink;
  vec3 tangent = normalize(vec3(-sin(angle), 0.08, cos(angle)));
  vec3 right = normalize(uRight * 0.92 + tangent * 0.08);
  vec3 p = center + right * position.x * width + uUp * position.y * width * 0.25;
  p += normalize(cross(right, uUp)) * position.x * position.x * width * 0.1;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);

  float cycle = floor(aSeed * 0.61803398875 + uTime / DURATION);
  float index = mod(aSeed * 17.0 + cycle * 13.0, FORMULA_COUNT);
  vAtlas = (vec2(mod(index, ATLAS_COLS), floor(index / ATLAS_COLS)) + uv) / vec2(ATLAS_COLS, ATLAS_ROWS);
  vFade = smoothstep(0.0, 0.08, age);
  vRadius = r;
  vColor = mix(vec3(0.84, 0.92, 1.0), vec3(0.54, 0.68, 0.88), smoothstep(4.5, 19.0, r));
}
`;

export const CARDS_FRAGMENT_SHADER = /* glsl */ `
uniform sampler2D uAtlas;
varying vec2 vAtlas;
varying float vFade, vHover, vRadius, vPulse;
varying vec3 vColor;

void main() {
  float ink = texture2D(uAtlas, vAtlas).r;
  float fade = vFade;
  gl_FragColor = vec4(vColor * ink * (0.075 + vHover * 1.15 + vPulse * 0.45) * fade, 1.0);
}
`;

export const STARS_VERTEX_SHADER = /* glsl */ `
attribute float aSize, aSeed;
uniform float uTime, uPixelRatio, uAspect, uHoleRadiusNdc, uPortalCharge, uPortalDive, uPointerActive;
uniform vec2 uHoleScreen, uPointer;
varying vec3 vColor;
varying float vHero;
varying float vLensBoost;
varying vec2 vStreakDir;
varying float vStreakAmount;

void main() {
  vec4 clip = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  vLensBoost = 0.0;
  vStreakDir = vec2(0.0, 1.0);
  vStreakAmount = 0.0;

  if (clip.w > 0.001) {
    vec2 ndc = clip.xy / clip.w;
    vec2 toStar = (ndc - uHoleScreen) * vec2(uAspect, 1.0);
    float dist = max(length(toStar), 0.0015);
    vec2 radialDir = toStar / dist;

    // Einstein-ring radial deflection around the projected black hole core.
    float einsteinR = max(0.075, uHoleRadiusNdc * 1.48);
    float lensField = (einsteinR * einsteinR) / (dist + einsteinR * 0.42);
    float deflect = lensField * (0.48 + uPortalCharge * 0.78 + uPortalDive * 1.15);

    // Subtle inward pull during portal charge/dive so the cosmos converges into the horizon.
    float converge = (uPortalCharge * 0.22 + uPortalDive * 0.62) * smoothstep(einsteinR * 0.9, 1.8, dist);
    vec2 displacedNdc = ndc + vec2((radialDir.x * (deflect - converge * dist)) / max(0.001, uAspect), radialDir.y * (deflect - converge * dist));

    // Tactile micro-lens around cursor so moving the pointer subtly warps distant starlight.
    if (uPointerActive > 0.01) {
      vec2 toPtr = (displacedNdc - uPointer) * vec2(uAspect, 1.0);
      float ptrDist = max(length(toPtr), 0.004);
      float ptrLens = exp(-ptrDist * ptrDist * 28.0) * 0.022 * uPointerActive;
      displacedNdc += vec2((toPtr.x / ptrDist * ptrLens) / max(0.001, uAspect), (toPtr.y / ptrDist * ptrLens));
    }

    clip.xy = displacedNdc * clip.w;

    // Shimmering amplification right along the Einstein ring perimeter.
    float ringBand = exp(-pow((dist - einsteinR * 1.12) / max(0.04, einsteinR * 0.55), 2.0));
    vLensBoost = ringBand * (0.85 + uPortalCharge * 1.4);

    vStreakDir = normalize(vec2(radialDir.x / max(0.001, uAspect), radialDir.y));
    vStreakAmount = clamp((uPortalCharge * 0.65 + uPortalDive * 1.35) * smoothstep(einsteinR * 0.6, 1.1, dist), 0.0, 1.0);
  }

  gl_Position = clip;
  float sizeBoost = 1.0 + vLensBoost * 0.65 + vStreakAmount * 1.8;
  gl_PointSize = max(1.0, aSize * uPixelRatio * sizeBoost);
  vHero = step(4.0, aSize);
  vec3 twinkle = color * (0.88 + 0.12 * sin(uTime * 0.17 + aSeed * 80.0));
  vColor = mix(twinkle, vec3(0.95, 0.96, 1.0) * 1.65, clamp(vLensBoost * 0.45 + vStreakAmount * 0.35, 0.0, 0.85));
}
`;

export const STARS_FRAGMENT_SHADER = /* glsl */ `
varying vec3 vColor;
varying float vHero;
varying float vLensBoost;
varying vec2 vStreakDir;
varying float vStreakAmount;

void main() {
  vec2 p = gl_PointCoord - 0.5;
  // Flip Y because gl_PointCoord.y runs top-to-bottom while NDC runs bottom-to-top.
  vec2 q = vec2(p.x, -p.y);
  vec2 dir = normalize(vStreakDir + vec2(1e-5, 0.0));
  vec2 perp = vec2(-dir.y, dir.x);

  // Elongate stars radially toward the horizon during portal charge and dive.
  float along = dot(q, dir) / (1.0 + vStreakAmount * 3.2);
  float across = dot(q, perp) * (1.0 + vStreakAmount * 1.1);
  float d = along * along + across * across;

  float core = exp(-d * 42.0);
  float halo = exp(-d * 12.0) * (0.2 + vLensBoost * 0.22);
  float rays = (exp(-abs(p.x) * 65.0) + exp(-abs(p.y) * 65.0)) * exp(-dot(p, p) * 10.0) * 0.1 * vHero;
  gl_FragColor = vec4(vColor * (core + halo + rays), 1.0);
}
`;

export const NEBULA_VERTEX_SHADER = /* glsl */ `
varying vec3 vDirection;

void main() {
  vDirection = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

export const NEBULA_FRAGMENT_SHADER = /* glsl */ `
varying vec3 vDirection;

float hash(vec3 p) {
  p = fract(p * 0.3183099 + 0.1);
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}

float noise(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(
      mix(hash(i), hash(i + vec3(1, 0, 0)), f.x),
      mix(hash(i + vec3(0, 1, 0)), hash(i + vec3(1, 1, 0)), f.x),
      f.y
    ),
    mix(
      mix(hash(i + vec3(0, 0, 1)), hash(i + vec3(1, 0, 1)), f.x),
      mix(hash(i + vec3(0, 1, 1)), hash(i + vec3(1, 1, 1)), f.x),
      f.y
    ),
    f.z
  );
}

void main() {
  vec3 d = normalize(vDirection);
  float n = noise(d * 4.0) * 0.6 + noise(d * 11.0) * 0.28 + noise(d * 29.0) * 0.12;
  float belt = exp(-pow((d.y + 0.13 * sin(d.x * 5.0) - 0.12 * d.z) * 5.0, 2.0));
  float dust = pow(max(0.0, n - 0.27), 2.0) * belt;
  vec3 shade = mix(vec3(0.028, 0.034, 0.042), vec3(0.047, 0.04, 0.029), noise(d * 3.0));
  gl_FragColor = vec4(shade * dust * 1.65, 1.0);
}
`;

export const PORTAL_WARP_VERTEX_SHADER = /* glsl */ `
varying vec2 vUv;

void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

export const PORTAL_WARP_FRAGMENT_SHADER = /* glsl */ `
uniform sampler2D tDiffuse;
uniform vec2 uCenter;
uniform float uAspect;
uniform float uCharge;
uniform float uDive;
uniform float uPulse;
varying vec2 vUv;

void main() {
  vec2 delta = vUv - uCenter;
  vec2 scaled = vec2(delta.x * uAspect, delta.y);
  float dist = max(length(scaled), 0.0005);
  vec2 dir = scaled / dist;

  // Radial gravitational pinch + tunnel zoom into the projected event horizon.
  float zoom = uCharge * 0.14 + uDive * 0.62;
  float pinch = (uCharge * 0.045 + uDive * 0.12 + uPulse * 0.018) * exp(-dist * 1.9);
  vec2 radialOffset = vec2((dir.x / max(0.001, uAspect)), dir.y);
  vec2 warpedUv = uCenter + delta * (1.0 - zoom) - radialOffset * pinch;

  // Restrained optical dispersion only on high-gradient outer edges during charge/dive.
  float ca = (uCharge * 0.0045 + uDive * 0.016) * smoothstep(0.06, 0.58, dist);
  vec3 color;
  if (ca > 0.0004) {
    vec2 shift = radialOffset * ca;
    color.r = texture2D(tDiffuse, clamp(warpedUv + shift, 0.001, 0.999)).r;
    color.g = texture2D(tDiffuse, clamp(warpedUv, 0.001, 0.999)).g;
    color.b = texture2D(tDiffuse, clamp(warpedUv - shift, 0.001, 0.999)).b;
  } else {
    color = texture2D(tDiffuse, clamp(warpedUv, 0.001, 0.999)).rgb;
  }

  // Brief diamond star-white annulus flash as the visitor crosses the horizon, then clean collapse to dark obsidian.
  float flash = sin(clamp(uDive, 0.0, 1.0) * 3.14159) * exp(-abs(dist - 0.18 * (1.0 - uDive * 0.6)) * 6.5);
  color += vec3(0.88, 0.94, 1.0) * flash * 0.35;

  float vignette = 1.0 - smoothstep(0.28, 1.18, dist) * (uCharge * 0.32 + uDive * 0.85);
  float collapseFade = 1.0 - smoothstep(0.62, 1.0, uDive);
  gl_FragColor = vec4(color * vignette * collapseFade, 1.0);
}
`;

export const DISK_PARTICLES_VERTEX_SHADER = /* glsl */ `
${INTERACTION_GLSL}
${GRAVITY_FIELD_GLSL}
attribute vec4 aOrbit;   // x: radius, y: baseAngle, z: heightOffset, w: seed
attribute vec3 aMeta;    // x: size, y: layer (0=disk, 1=upperArch, 2=lowerArch), z: starTier (0..1)
attribute vec3 aColor;   // astrophysical per-star color (star-white, ice-blue, warm apricot-gold)
attribute vec4 aScatter; // x: radialDisp, y: verticalDisp, z: angularDisp, w: roleSeed

uniform float uTime, uPixelRatio, uHoleRadiusNdc, uPortalCharge, uPortalDive;
uniform vec3 uEyeLocal, uCamRightLocal, uCamUpLocal, uCamForwardLocal;
uniform vec2 uHoleScreen, uPointerVel;

varying vec3 vColor;
varying float vAlpha;
varying float vTier;
varying vec2 vStreakDir;
varying float vStreakAmount;

void main() {
  float baseR = aOrbit.x;
  float baseAngle = aOrbit.y;
  float heightOffset = aOrbit.z;
  float pSeed = aOrbit.w;
  float baseSize = aMeta.x;
  float layer = aMeta.y;
  float starTier = aMeta.z;
  float roleSeed = aScatter.w;

  // 1) Coherent galactic density-wave pattern rotation + subtle living swirl
  float patternOmega = 0.115 * (1.0 + uPortalCharge * 0.95 + uPortalDive * 2.5);
  float diveTwist = (uPortalCharge * 0.72 + uPortalDive * 2.4) * pow(2.25 / max(baseR, 1.8), 0.92);

  // 2) Continuous active accretion infall stream (~30% of equatorial stars spiral inward into the horizon & respawn outward!)
  float isInfall = step(roleSeed, 0.30) * (1.0 - step(0.5, layer));
  float infallLife = 1.0;
  float rWork = baseR;
  float infallAngleBoost = 0.0;
  float infallGlow = 0.0;
  if (isInfall > 0.5) {
    float streamSpeed = 0.055 + pSeed * 0.048 + uPortalCharge * 0.06;
    float age = fract(roleSeed * 7.31 + uTime * streamSpeed);
    // Smooth logarithmic inward plunge along the spiral arm from outer tail into r = 2.02.
    float targetR = mix(17.2, 2.04, pow(max(1e-4, age), 0.86));
    // Keep star locked to its parent spiral arm equation while gliding smoothly inward.
    float logDelta = log(max(targetR, 1.8) / max(baseR, 1.8));
    infallAngleBoost = 4.65 * logDelta + age * 0.85;
    rWork = targetR;
    // Soft birth at outer tail, bright diamond flare approaching the glowing horizon, clean dissolve at r = 2.04.
    infallLife = smoothstep(0.0, 0.14, age) * (1.0 - smoothstep(0.90, 1.0, age));
    infallGlow = smoothstep(0.62, 0.94, age) * 0.85;
  }

  // 3) Autonomous Cosmic Breathing — Organic Dispersion <-> Gravity Re-gathering Cycles!
  // Smooth ~10.5s cosmic breath + traveling spiral density wave so star arms visibly disperse into 3D mist and re-condense!
  float logR = log(max(rWork, 1.8));
  float globalCycle = 0.5 - 0.5 * cos(uTime * 0.62 - logR * 0.85);
  float waveCycle = 0.5 + 0.5 * sin(uTime * 0.95 - logR * 2.15 + baseAngle * 1.0);
  // Spend crisper moments condensed as razor-sharp GPT-Astra arms, then bloom & scatter organically before gathering back.
  float autoDisperse = pow(max(1e-4, globalCycle), 1.9) * 0.62 + pow(max(1e-4, waveCycle), 3.2) * 0.32;
  // Re-condense tightly when charging the portal dive so the entire spiral snaps taut before plunging!
  autoDisperse *= (1.0 - clamp(uPortalCharge * 0.8 + uPortalDive, 0.0, 1.0)) * (1.0 - isInfall * 0.55);

  // 4) Click-triggered Explosive 3D Dispersion -> Elastic Gravity Re-gathering Shockwave!
  float burstEnvelope = 0.0;
  float burstSpin = 0.0;
  if (uClickAge < 4.2) {
    float expandFront = smoothstep(0.0, 0.34, uClickAge);
    float gravityGather = exp(-max(0.0, uClickAge - 0.18) * 1.25);
    // Subtle elastic overshoot bounce as gravity pulls the dispersed stars back into the spiral arms.
    float elasticSnap = 1.0 - 0.18 * sin(uClickAge * 3.8) * exp(-uClickAge * 1.1);
    burstEnvelope = expandFront * gravityGather * elasticSnap * uInteraction;
    burstSpin = burstEnvelope * (0.45 + 0.35 * sin(pSeed * 12.56));
  }

  float totalDisperse = autoDisperse + burstEnvelope * 1.55;

  // Apply 3D radial, azimuthal, and vertical billowing dispersion + living curl drift!
  float curlX = sin(uTime * 0.72 + pSeed * 19.3 + rWork * 0.45) * 0.18;
  float curlY = cos(uTime * 0.84 + pSeed * 27.1 + baseAngle * 2.0) * (0.09 + 0.025 * rWork);
  float curlA = sin(uTime * 0.55 + pSeed * 13.7 - rWork * 0.32) * 0.055;

  float pull = clamp(uPortalCharge * 0.24 + uPortalDive * 0.58, 0.0, 0.74);
  float r = rWork * (1.0 - pull * smoothstep(2.0, 14.0, rWork));
  r += aScatter.x * totalDisperse * (0.48 + 0.045 * rWork) + curlX * (0.6 + totalDisperse);
  r = max(2.02, r);

  float angle =
    baseAngle +
    uTime * patternOmega +
    diveTwist +
    infallAngleBoost +
    aScatter.z * totalDisperse * 0.42 +
    burstSpin +
    curlA;

  float y =
    heightOffset * (1.0 + totalDisperse * 0.65) +
    aScatter.y * totalDisperse * (0.36 + 0.04 * rWork) +
    curlY * (0.8 + totalDisperse * 0.9) +
    sin(angle * 2.0 - uTime * 0.52 + r * 0.45) * (0.04 + 0.015 * r);

  vec3 localPos = vec3(cos(angle) * r, y, sin(angle) * r);

  // Gravitational lensing arch for layers 1 (upper arch) and 2 (lower arch)
  vec3 holeToP = localPos;
  float depthBehind = dot(holeToP, uCamForwardLocal);
  float archVisibility = 1.0;

  if (layer > 0.5) {
    float farMask = smoothstep(-0.35, 1.6, depthBehind);
    float camElev = abs(uEyeLocal.y) / max(1.0, length(uEyeLocal));
    float edgePresence = 1.0 - smoothstep(0.32, 0.82, camElev);
    float bendSign = layer < 1.5 ? 1.0 : -1.0;

    float lateralDist = abs(dot(holeToP, uCamRightLocal));
    float archRadius = max(2.08, r * (layer < 1.5 ? 0.95 : 0.88));
    float archLift = sqrt(max(0.0, archRadius * archRadius - min(lateralDist * lateralDist, archRadius * archRadius * 0.96)));
    float verticalArch = bendSign * (archLift * 0.88 + 0.34 * exp(-lateralDist * 0.35));

    vec3 archPos = uCamRightLocal * dot(holeToP, uCamRightLocal) * 1.02 + uCamUpLocal * verticalArch + uCamForwardLocal * (depthBehind * 0.25);
    localPos = mix(localPos, archPos, farMask * edgePresence);
    archVisibility = farMask * edgePresence * (layer < 1.5 ? 0.92 : 0.58);
  }

  vec3 displaced = localPos + uHole;

  vec4 clip = projectionMatrix * modelViewMatrix * vec4(displaced, 1.0);
  vAlpha = 0.0;
  vColor = vec3(0.0);
  vTier = starTier;
  vStreakDir = vec2(1.0, 0.0);
  vStreakAmount = 0.0;

  if (clip.w > 0.05) {
    vec2 ndc = clip.xy / clip.w;
    vec2 fromHole = (ndc - uHoleScreen) * vec2(uAspect, 1.0);
    float screenHoleDist = max(length(fromHole), 0.001);
    vec2 holeDir = fromHole / screenHoleDist;

    // Deflect back-side equatorial stars cleanly around the Einstein ring & keep the obsidian event horizon pure black.
    float shadowCut = 1.0;
    if (layer < 0.5 && depthBehind > 0.0) {
      float holeR = max(0.06, uHoleRadiusNdc * 1.04);
      float lensPush = (holeR * holeR) / (screenHoleDist + holeR * 0.35) * 0.34;
      ndc += vec2((holeDir.x * lensPush) / max(0.001, uAspect), holeDir.y * lensPush);
      fromHole = (ndc - uHoleScreen) * vec2(uAspect, 1.0);
      screenHoleDist = max(length(fromHole), 0.001);
      shadowCut = smoothstep(holeR * 0.95, holeR * 1.08, screenHoleDist);
    }

    // 5) Tactile Fluid Cursor Vortex Dispersion & Re-gathering Wake!
    // Wider influence radius so passing the cursor visibly parts, swirls, and lights up the star arms before they gather back.
    vec2 toPtr = (ndc - uPointer) * vec2(uAspect, 1.0);
    float ptrDist2 = dot(toPtr, toPtr);
    float fluidHover = exp(-ptrDist2 * 9.5) * uPointerActive * uInteraction;
    float wave = clickWave(ndc);

    if (fluidHover > 0.003) {
      float ptrLen = max(sqrt(ptrDist2), 0.004);
      vec2 pushDir = toPtr / ptrLen;
      vec2 swirlDir = vec2(-pushDir.y, pushDir.x);
      float ptrSpeed = clamp(length(uPointerVel) * 1.8, 0.0, 1.4);
      vec2 wakeVec =
        pushDir * (fluidHover * (0.095 + ptrSpeed * 0.065) * (0.7 + 0.6 * pSeed)) +
        swirlDir * (fluidHover * 0.055 * (pSeed > 0.5 ? 1.0 : -1.0)) +
        uPointerVel * (fluidHover * 0.32);
      ndc += vec2(wakeVec.x / max(0.001, uAspect), wakeVec.y);
    }
    if (wave > 0.004) {
      vec2 toClk = (ndc - uClickPointer) * vec2(uAspect, 1.0);
      float clkLen = max(length(toClk), 0.004);
      vec2 waveDir = toClk / clkLen;
      ndc += vec2((waveDir.x * wave * 0.085) / max(0.001, uAspect), waveDir.y * wave * 0.085);
    }

    clip.xy = ndc * clip.w;

    // Subtle relativistic Doppler lift
    vec3 orbTan = normalize(vec3(-sin(angle), 0.0, cos(angle)) + vec3(1e-5, 0.0, 0.0));
    vec3 viewVec = normalize(uEyeLocal - localPos);
    float approach = dot(orbTan, viewVec);
    float dopplerLift = clamp(1.0 + approach * 0.24 * smoothstep(14.0, 2.5, r), 0.78, 1.32);

    // Living scintillation + brightness pulse during gathering condensation & dispersion burst!
    float twinkle = 0.74 + 0.26 * sin(uTime * (1.1 + pSeed * 2.5) + pSeed * 97.3);
    float radialFade = smoothstep(2.00, 2.38, r) * (1.0 - smoothstep(14.2, 19.2, r));
    float innerCalm = mix(0.62, 1.08, smoothstep(2.1, 5.8, r));
    float camElevNorm = abs(uEyeLocal.y) / max(1.0, length(uEyeLocal));
    float edgeCalm = mix(0.48, 1.0, smoothstep(0.06, 0.44, camElevNorm));
    // Condensed arms sparkle crisper; dispersed mist softens slightly like airy stardust.
    float disperseAtten = mix(1.08, 0.76, clamp(autoDisperse * 0.9, 0.0, 1.0));

    vec3 starColor = mix(
      aColor,
      vec3(0.96, 0.98, 1.0) * 1.42,
      clamp(fluidHover * 0.65 + wave * 0.72 + burstEnvelope * 0.35 + infallGlow * 0.65 + uPortalCharge * 0.24, 0.0, 0.88)
    );

    float energy = radialFade * innerCalm * edgeCalm * disperseAtten * infallLife * twinkle * dopplerLift * shadowCut * archVisibility;
    energy *= (0.94 + fluidHover * 1.45 + wave * 1.65 + burstEnvelope * 0.65 + infallGlow * 0.75 + uPortalCharge * 0.55 + uPortalDive * 0.95);

    vColor = starColor;
    vAlpha = clamp(energy, 0.0, 2.0);

    // Round crisp jewel orbs at rest; stretch gently during explosive click scatter or portal dive!
    vec2 radialScreen = normalize(vec2(holeDir.x / max(0.001, uAspect), holeDir.y) + vec2(1e-5, 0.0));
    vStreakDir = radialScreen;
    vStreakAmount = clamp(uPortalCharge * 0.45 + uPortalDive * 1.35 + burstEnvelope * 0.32, 0.0, 1.0);
  }

  gl_Position = clip;
  float distScale = clamp(18.5 / max(3.0, clip.w), 0.58, 1.85);
  float dynamicBloom = 1.0 + burstEnvelope * 0.22 + autoDisperse * 0.12;
  float sizeScale = baseSize * uPixelRatio * distScale * dynamicBloom * (1.0 + vStreakAmount * 0.85);
  gl_PointSize = clamp(sizeScale, 1.3, 38.0);
}
`;

export const DISK_PARTICLES_FRAGMENT_SHADER = /* glsl */ `
varying vec3 vColor;
varying float vAlpha;
varying float vTier;
varying vec2 vStreakDir;
varying float vStreakAmount;

void main() {
  if (vAlpha < 0.004) discard;
  vec2 p = gl_PointCoord - 0.5;
  vec2 q = vec2(p.x, -p.y);
  vec2 dir = normalize(vStreakDir + vec2(1e-5, 0.0));
  vec2 perp = vec2(-dir.y, dir.x);

  float along = dot(q, dir) / (1.0 + vStreakAmount * 2.6);
  float across = dot(q, perp) * (1.0 + vStreakAmount * 1.05);
  float d = along * along + across * across;

  // Discard outside soft circular bokeh disk & smoothly feather near quad edge so large foreground orbs never clip square.
  float rawR2 = dot(p, p);
  if (rawR2 > 0.25 || d > 0.25) discard;
  float edgeFeather = 1.0 - smoothstep(0.13, 0.245, rawR2);

  // GPT-Astra jewel-star light profile:
  // 1) Incandescent pure white-hot core pinpoint
  // 2) Rich astrophysical colored body (ice-blue, star-white, or soft warm apricot)
  // 3) Lush airy circular bokeh aura for Hero orbs
  float hotCore = exp(-d * 74.0);
  float innerGlow = exp(-d * 20.0) * (0.50 + vTier * 0.30);
  float bokehHalo = exp(-d * 6.2) * (0.08 + vTier * 0.16);

  // Subtle soft 4-point star shimmer on the largest Tier-1 Hero orbs only.
  float heroMask = smoothstep(0.78, 0.98, vTier);
  float crossRays = (exp(-abs(p.x) * 48.0) + exp(-abs(p.y) * 48.0)) * exp(-rawR2 * 16.0) * 0.12 * heroMask;

  vec3 whiteHot = mix(vColor, vec3(1.0, 1.0, 1.0), 0.68 + vTier * 0.24);
  vec3 finalRgb = whiteHot * (hotCore * (0.98 + vTier * 0.38) + crossRays) + vColor * (innerGlow + bokehHalo);
  gl_FragColor = vec4(max(vec3(0.0), finalRgb * vAlpha * edgeFeather), 1.0);
}
`;
