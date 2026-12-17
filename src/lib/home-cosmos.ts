import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';

export interface HomeCosmosOptions {
  container: HTMLElement;
  frameEl: HTMLElement;
  articles: HTMLElement[];
  masthead: HTMLElement | null;
  endMarker: HTMLElement | null;
  onActiveChange?: (index: number) => void;
  onPinPulse?: (index: number) => void;
  onFirstFrame?: () => void;
  onFallback?: () => void;
}

export interface HomeCosmosHandle {
  setHoveredIndex: (index: number | null) => void;
  setFocusedIndex: (index: number | null) => void;
  dispose: () => void;
}

// 6 篇文章各自藏在光褶里的汉字印记（洞 · 灰 · 令 · 念 · 转 · 星）
const FOLD_GLYPHS = ['洞', '灰', '令', '念', '转', '星'] as const;

// 6 条主脊轨迹的 v 分布（完整不断线，形成焦散刀锋白脊）
const PRINCIPAL_V = [-0.82, -0.36, -0.08, 0.04, 0.29, 0.74] as const;

function makeRand(seedInit: number) {
  let s = seedInit >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function bitReverseScore(n: number): number {
  let res = 0;
  let f = 0.5;
  let x = n;
  while (x > 0) {
    if (x & 1) res += f;
    x >>= 1;
    f *= 0.5;
  }
  return res;
}

function softClamp(val: number, limit: number): number {
  return limit * Math.tanh(val / limit);
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** 线段 AB 到点 P 的最近距离平方及参数 u∈[0,1] */
function distSqPointToSegment(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): { d2: number; cx: number; cy: number } {
  const abx = bx - ax;
  const aby = by - ay;
  const len2 = abx * abx + aby * aby;
  let t = 0;
  if (len2 > 1e-4) {
    t = clamp(((px - ax) * abx + (py - ay) * aby) / len2, 0, 1);
  }
  const cx = ax + abx * t;
  const cy = ay + aby * t;
  const dx = px - cx;
  const dy = py - cy;
  return { d2: dx * dx + dy * dy, cx, cy };
}

// ============================================================================
// 共享 GLSL：统一动态曲面 DataTexture 采样 + 真实三维透视投影
// 位置纹理 (world.xyz, waveEnergy) + 辅助纹理 (screenTangent.xy, concentration, fresnel)
// 将每顶点纹理采样从 25 次压缩至仅 2–3 次，兼顾极致流畅与亚像素贴合
// ============================================================================
function buildSurfaceGlsl(useHardwareLinear: boolean): string {
  const samplerBody = useHardwareLinear
    ? /* glsl */ `
vec4 sampleTexInSpan(sampler2D tex, float t, float v) {
  float tc = clamp(t, 0.0, 1.0);
  float vc = clamp(v * 0.5 + 0.5, 0.0, 1.0);
  float u = (0.5 + tc * (uSurfaceSize.x - 1.0)) / uSurfaceSize.x;
  float vv = (uSpanRow0 + 0.5 + vc * (uSpanRows - 1.0)) / uSurfaceSize.y;
  return texture2D(tex, vec2(u, vv));
}
`
    : /* glsl */ `
vec4 sampleTexInSpan(sampler2D tex, float t, float v) {
  float tc = clamp(t, 0.0, 1.0);
  float vc = clamp(v * 0.5 + 0.5, 0.0, 1.0);
  float fx = tc * (uSurfaceSize.x - 1.0);
  float fy = vc * (uSpanRows - 1.0);
  float x0 = floor(fx);
  float x1 = min(uSurfaceSize.x - 1.0, x0 + 1.0);
  float y0 = floor(fy);
  float y1 = min(uSpanRows - 1.0, y0 + 1.0);
  float tx = fx - x0;
  float ty = fy - y0;
  float u0 = (x0 + 0.5) / uSurfaceSize.x;
  float u1 = (x1 + 0.5) / uSurfaceSize.x;
  float v0 = (uSpanRow0 + y0 + 0.5) / uSurfaceSize.y;
  float v1 = (uSpanRow0 + y1 + 0.5) / uSurfaceSize.y;
  vec4 c00 = texture2D(tex, vec2(u0, v0));
  vec4 c10 = texture2D(tex, vec2(u1, v0));
  vec4 c01 = texture2D(tex, vec2(u0, v1));
  vec4 c11 = texture2D(tex, vec2(u1, v1));
  return mix(mix(c00, c10, tx), mix(c01, c11, tx), ty);
}
`;

  return /* glsl */ `
uniform sampler2D uSurfaceTex;
uniform sampler2D uSurfaceAuxTex;
uniform vec2 uSurfaceSize;   // (texW, texH)
uniform float uSpanRow0;     // 当前段在纹理中的起始行索引
uniform float uSpanRows;     // 当前段纵向行数 (17 桌面 / 9 移动)
uniform vec2 uViewport;
uniform vec2 uEyeOffset;     // 独立轻弹簧眼位视差（最多 ±22px / ±12px）

${samplerBody}

vec4 sampleSurfaceWorld(float t, float v) {
  return sampleTexInSpan(uSurfaceTex, t, v);
}

vec4 sampleSurfaceAux(float t, float v) {
  return sampleTexInSpan(uSurfaceAuxTex, t, v);
}

// 透视投影：返回 vec4(screenPx.x, screenPx.y, perspScale k, waveEnergy)
// z=0（装订锚点处）严格 k=1，像素级锁合 DOM 针尖
vec4 projectSurfacePoint(vec4 world) {
  float f = clamp(uViewport.y * 1.55, 950.0, 1900.0);
  float z = clamp(world.z, -0.22 * f, 0.22 * f);
  float k = f / (f - z);
  vec2 eye = uViewport * 0.5 + uEyeOffset;
  vec2 px = eye + (world.xy - eye) * k;
  return vec4(px, k, world.w);
}

vec4 evalSurface(float t, float v) {
  return projectSurfacePoint(sampleSurfaceWorld(t, v));
}
`;
}

// ============================================================================
// 着色器 A：224 缕液态银弦（真实 3D 翻面 Fresnel 刀锋 + 张力波能量 + 弱丝绕字避让）
// ============================================================================
function buildFilamentVertexShader(surfaceGlsl: string): string {
  return /* glsl */ `
attribute float aT;
attribute float aSide;
attribute float aV;
attribute float aWidth;
attribute float aGain;
attribute float aSeed;
attribute float aPrincipal;

uniform float uScrollY;
uniform float uDocHeight;
uniform sampler2D uTextMask;
uniform float uTextMaskReady;
uniform float uMobile;
uniform float uTime;
uniform float uFoldIndex;
uniform float uFlowTime;

${surfaceGlsl}

varying float vDistPx;
varying float vCoreWidth;
varying float vGain;
varying float vConcentration;
varying float vFresnel;
varying float vDepthScale;
varying float vWaveEnergy;
varying float vT;
varying float vV;
varying float vSeed;
varying float vPrincipal;
varying float vBreath;

void main() {
  vec4 wNow = sampleSurfaceWorld(aT, aV);
  vec4 aux = sampleSurfaceAux(aT, aV);
  vec4 pNow = projectSurfacePoint(wNow);

  vec2 T = aux.xy;
  float tLen = length(T);
  T = tLen > 0.001 ? (T / tLen) : vec2(1.0, 0.0);
  vec2 N = vec2(-T.y, T.x);

  vConcentration = aux.z;
  vFresnel = aux.w;

  // 弱丝在文字边缘读取预烘焙梯度（仅 1 次采样）产生 8–12px 优雅引力绕行
  vec2 centerPx = pNow.xy;
  float E = sin(3.14159265 * aT);
  E = E * E;
  if (aPrincipal < 0.5 && uTextMaskReady > 0.5 && uMobile < 0.5) {
    vec2 muv = vec2(
      clamp(centerPx.x / max(1.0, uViewport.x), 0.0, 1.0),
      1.0 - clamp((centerPx.y + uScrollY) / max(1.0, uDocHeight), 0.0, 1.0)
    );
    vec3 mData = texture2D(uTextMask, muv).rgb;
    float m0 = mData.r;
    if (m0 > 0.02 && m0 < 0.96) {
      vec2 grad = mData.gb * 2.0 - 1.0;
      float gLen = length(grad);
      if (gLen > 0.02) {
        centerPx -= (grad / gLen) * (12.0 * m0 * (1.0 - m0 * 0.45) * E);
      }
    }
  }

  // 双频不等周期有机呼吸（±6% 主脊脉动，不再死板匀速）
  float bio = 0.65 * sin(0.82 * uTime + 0.55 * uFoldIndex) + 0.35 * sin(0.47 * uTime + 1.2 + 0.35 * uFoldIndex);
  float flowPhase = 6.2831853 * (aT - uFlowTime / 7.8 + 0.13 * uFoldIndex);
  float flowWave = pow(0.5 + 0.5 * cos(flowPhase), 6.0);
  vBreath = 1.0 + 0.04 * bio + (0.045 + 0.08 * aPrincipal) * flowWave;

  float perspWidth = clamp(pNow.z, 0.82, 1.20);
  float coreW = aWidth * perspWidth;
  float halfExt = coreW * 3.8;
  vec2 finalPx = centerPx + N * (aSide * halfExt);

  vDistPx = aSide * halfExt;
  vCoreWidth = coreW;
  vGain = aGain;
  vDepthScale = pNow.z;
  vWaveEnergy = pNow.w;
  vT = aT;
  vV = aV;
  vSeed = aSeed;
  vPrincipal = aPrincipal;

  vec2 ndc = vec2(
    2.0 * finalPx.x / max(1.0, uViewport.x) - 1.0,
    1.0 - 2.0 * finalPx.y / max(1.0, uViewport.y)
  );
  gl_Position = vec4(ndc, 0.0, 1.0);
}
`;
}

const FILAMENT_FRAGMENT_SHADER = /* glsl */ `
uniform float uTime;
uniform float uFoldIndex;
uniform float uSpanMode;
uniform float uMobile;
uniform float uFocusWeight;
uniform float uPersonality;
uniform float uGlyphIndex;
uniform float uGlyphEnable;
uniform float uGlyphFlash;  // 文章悬停触发的 500ms 汉字显形冲量
uniform sampler2D uGlyphAtlas;
uniform float uGlobalGain;

varying float vDistPx;
varying float vCoreWidth;
varying float vGain;
varying float vConcentration;
varying float vFresnel;
varying float vDepthScale;
varying float vWaveEnergy;
varying float vT;
varying float vV;
varying float vSeed;
varying float vPrincipal;
varying float vBreath;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float smoothNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}

float sampleGlyph(float t, float v) {
  if (uGlyphEnable < 0.5 || uSpanMode > 0.5) return 0.0;
  vec2 guv = vec2((t - 0.22) / 0.36, (v + 0.75) / 1.5);
  if (guv.x < 0.0 || guv.x > 1.0 || guv.y < 0.0 || guv.y > 1.0) return 0.0;
  guv.x += 0.025 * sin(12.0 * v + uTime * 0.2);
  guv.y += 0.018 * sin(15.0 * t);
  if (guv.x < 0.0 || guv.x > 1.0 || guv.y < 0.0 || guv.y > 1.0) return 0.0;

  float col = mod(uGlyphIndex, 3.0);
  float row = floor(uGlyphIndex / 3.0);
  vec2 atlasUv = vec2((col + guv.x) / 3.0, 1.0 - (row + 1.0 - guv.y) / 2.0);
  return texture2D(uGlyphAtlas, atlasUv).r;
}

void main() {
  float w = max(0.25, vCoreWidth);
  float d = vDistPx;
  float core = exp(-pow(d / w, 2.0));
  float halo = exp(-abs(d) / (3.8 * w));
  float profile = core + 0.13 * halo;
  if (profile < 0.002) discard;

  // 书法飞白（弱丝选择性留白断开，6 条主脊始终连贯不断）
  float nField = smoothNoise(vec2(vT * 8.0, vV * 31.0 + vSeed * 17.0));
  float termMode = step(1.5, uPersonality) * step(uPersonality, 2.5);
  float flyingWhite = mix(smoothstep(0.15 + termMode * 0.12, 0.52 + termMode * 0.1, nField), 1.0, vPrincipal);

  float endMask = 1.0;
  if (uMobile > 0.5) {
    // 移动端篇间轻羽 S 弧两端柔和羽化消融于深空，绝不出现生硬切头
    endMask = smoothstep(0.0, 0.24, vT) * (1.0 - smoothstep(0.76, 1.0, vT));
  } else if (uSpanMode > 0.5 && uSpanMode < 1.5) {
    endMask = smoothstep(0.0, 0.52, vT);
  } else if (uSpanMode > 1.5) {
    endMask = mix(1.0, 0.35 + 0.65 * vPrincipal, smoothstep(0.45, 0.96, vT)) * (1.0 - smoothstep(0.96, 1.0, vT));
  }

  // 汉字折射印记（悬停文章时短促清晰显形）
  float gCenter = sampleGlyph(vT, vV);
  float gEdge = abs(sampleGlyph(vT + 0.008, vV) - gCenter) + abs(sampleGlyph(vT, vV + 0.014) - gCenter);
  float glyphVis = clamp(0.20 + 0.62 * uFocusWeight + 0.68 * uGlyphFlash, 0.0, 1.35);
  float glyphCut = 1.0 - gCenter * 0.42 * (1.0 - 0.65 * vPrincipal) * min(1.0, glyphVis);
  float glyphRim = gEdge * 0.22 * glyphVis;

  // 门户与内页同源高饱和线性光学色谱（经 ACESFilmic 色调映射后仍保持鲜明深空蓝与暖星金层次）
  // 弱丝与折扇外缘呈深空蓝宝石/星光冰蓝与微紫，主脊焦散/翻面刀锋/张力波峰绽放门户暖琥珀与香槟金
  vec3 deepSapphire = vec3(0.04, 0.13, 0.44);
  vec3 starIceBlue  = vec3(0.16, 0.42, 0.94);
  vec3 cosmicViolet = vec3(0.40, 0.24, 0.86);
  vec3 portalAmber  = vec3(1.00, 0.48, 0.11);
  vec3 champagne    = vec3(1.00, 0.76, 0.34);
  vec3 warmIvory    = vec3(1.00, 0.95, 0.84);

  float edgeViolet = smoothstep(0.32, 0.96, abs(vV)) * (1.0 - vPrincipal) * (0.45 + 0.55 * sin(vSeed * 19.3 + uFoldIndex));
  float ridgeHeat = clamp((vConcentration - 0.72) * 0.44 + vFresnel * 0.78 + vPrincipal * 0.42 + vWaveEnergy * 0.58, 0.0, 1.0);
  vec3 coolBase = mix(deepSapphire, starIceBlue, clamp(0.28 + vConcentration * 0.26 + (1.0 - abs(vV)) * 0.24, 0.0, 1.0));
  coolBase = mix(coolBase, cosmicViolet, clamp(edgeViolet * 0.42, 0.0, 0.45));

  vec3 warmTone = mix(portalAmber, champagne, clamp(0.35 + vPrincipal * 0.45 + vFresnel * 0.25, 0.0, 1.0));
  float warmMix = clamp(pow(max(1e-4, ridgeHeat), 1.05) * 0.92 + vPrincipal * 0.36 + vWaveEnergy * 0.48, 0.0, 1.0);
  vec3 col = mix(coolBase, warmTone, warmMix);
  // 仅最锐利的主脊焦散核心与强波峰收束至暖炽白，保留丰富的金蓝色彩张力
  col = mix(col, warmIvory, clamp(pow(max(1e-4, ridgeHeat), 2.65) * (0.42 + 0.44 * vPrincipal) + vWaveEnergy * 0.26, 0.0, 0.78));

  float pinchGlow = exp(-pow(min(vT, 1.0 - vT) / 0.06, 2.0));
  col = mix(col, vec3(1.0, 0.84, 0.50), pinchGlow * 0.88);

  // 真实三维纵深衰减：近侧略亮，远侧降低约 25%，建立清晰立体层次
  float depthShade = mix(0.75, 1.14, smoothstep(0.82, 1.18, vDepthScale));

  // 张力波 / 传导脉冲增益（主脊最高 +115%，弱丝 +35%）
  float waveBoost = 1.0 + vWaveEnergy * mix(0.35, 1.15, vPrincipal);

  float concGain = mix(1.0, vConcentration, 0.55);
  float focusBoost = 1.0 + uFocusWeight * 0.28;
  float energy = (vGain * concGain + vFresnel * 0.18 + glyphRim)
               * profile
               * depthShade
               * flyingWhite
               * glyphCut
               * endMask
               * focusBoost
               * waveBoost
               * vBreath
               * uGlobalGain;

  float pinchClamp = uMobile > 0.5 ? 1.0 : mix(1.0, 0.15, pinchGlow * (1.0 - vPrincipal * 0.55));
  gl_FragColor = vec4(max(vec3(0.0), col * energy * pinchClamp), 1.0);
}
`;

// ============================================================================
// 着色器 B：液态水银光学折面（与物理曲面实时联动，翻面掠射刀锋白光）
// ============================================================================
function buildSheetVertexShader(surfaceGlsl: string): string {
  return /* glsl */ `
attribute float aT;
attribute float aV;

${surfaceGlsl}

varying float vT;
varying float vV;
varying float vFresnel;
varying float vDepthScale;
varying float vWaveEnergy;

void main() {
  vec4 wNow = sampleSurfaceWorld(aT, aV);
  vec4 aux = sampleSurfaceAux(aT, aV);
  vec4 pNow = projectSurfacePoint(wNow);

  vT = aT;
  vV = aV;
  vFresnel = aux.w;
  vDepthScale = pNow.z;
  vWaveEnergy = pNow.w;

  vec2 ndc = vec2(
    2.0 * pNow.x / max(1.0, uViewport.x) - 1.0,
    1.0 - 2.0 * pNow.y / max(1.0, uViewport.y)
  );
  gl_Position = vec4(ndc, 0.0, 1.0);
}
`;
}

const SHEET_FRAGMENT_SHADER = /* glsl */ `
uniform float uSpanMode;
uniform float uMobile;
uniform float uFocusWeight;
uniform float uGlyphIndex;
uniform float uGlyphEnable;
uniform float uGlyphFlash;
uniform float uTime;
uniform sampler2D uGlyphAtlas;

varying float vT;
varying float vV;
varying float vFresnel;
varying float vDepthScale;
varying float vWaveEnergy;

void main() {
  float env = sin(3.14159265 * vT);
  env = env * env;
  float endMask = uMobile > 0.5
                ? smoothstep(0.0, 0.26, vT) * (1.0 - smoothstep(0.74, 1.0, vT))
                : uSpanMode > 0.5 && uSpanMode < 1.5 ? smoothstep(0.0, 0.55, vT)
                : uSpanMode > 1.5 ? (1.0 - smoothstep(0.55, 1.0, vT))
                : 1.0;

  float baseSheet = 0.024 * pow(max(1e-4, 1.0 - abs(vV)), 0.7) + 0.086 * vFresnel;

  float glyphGlow = 0.0;
  if (uGlyphEnable > 0.5 && uSpanMode < 0.5) {
    vec2 guv = vec2((vT - 0.22) / 0.36, (vV + 0.75) / 1.5);
    if (guv.x >= 0.0 && guv.x <= 1.0 && guv.y >= 0.0 && guv.y <= 1.0) {
      guv.x += 0.025 * sin(12.0 * vV + uTime * 0.2);
      guv.y += 0.018 * sin(15.0 * vT);
      if (guv.x >= 0.0 && guv.x <= 1.0 && guv.y >= 0.0 && guv.y <= 1.0) {
        float col = mod(uGlyphIndex, 3.0);
        float row = floor(uGlyphIndex / 3.0);
        vec2 atlasUv = vec2((col + guv.x) / 3.0, 1.0 - (row + 1.0 - guv.y) / 2.0);
        glyphGlow = texture2D(uGlyphAtlas, atlasUv).r * (0.016 + 0.045 * uFocusWeight + 0.075 * uGlyphFlash);
      }
    }
  }

  float depthShade = mix(0.75, 1.12, smoothstep(0.82, 1.18, vDepthScale));
  vec3 sheetDeep = vec3(0.05, 0.16, 0.48);
  vec3 sheetGold = vec3(1.00, 0.66, 0.24);
  vec3 col = mix(sheetDeep, sheetGold, clamp(vFresnel * 0.72 + vWaveEnergy * 0.55 + glyphGlow * 5.2, 0.0, 1.0));
  float intensity = (baseSheet + glyphGlow) * env * endMask * depthShade * (1.0 + uFocusWeight * 0.28 + vWaveEnergy * 0.60);
  gl_FragColor = vec4(max(vec3(0.0), col * intensity), 1.0);
}
`;

// ============================================================================
// 着色器 C：GPU 游走银粒与主脊流光银针（严格锁定正在弹性弯曲的物理曲面）
// ============================================================================
function buildMoteVertexShader(surfaceGlsl: string): string {
  return /* glsl */ `
attribute float aS;
attribute float aSide;
attribute float aV;
attribute float aBasePhase;
attribute float aClusterOff;
attribute float aPeriod;
attribute float aWidth;
attribute float aTail;
attribute float aGain;
attribute float aKind;
attribute vec3 aColor;

uniform float uFlowTime;
uniform float uDirectWeight;
uniform float uSpanArcLen;

${surfaceGlsl}

varying float vS;
varying float vD;
varying float vHead;
varying float vT;
varying float vGain;
varying float vDepthScale;
varying float vWaveEnergy;
varying vec3 vColor;

void main() {
  float phase = aBasePhase + aClusterOff * (1.0 - 0.28 * uDirectWeight);
  float head = fract(uFlowTime / aPeriod + phase);

  float tailT = clamp(aTail / max(uSpanArcLen, 180.0), 0.001, 0.055);
  float t = max(0.0, head - (1.0 - aS) * tailT);
  vec4 p = evalSurface(t, aV);
  vec4 aux = sampleSurfaceAux(t, aV);
  vec2 T = aux.xy;
  float tLen = length(T);
  T = tLen > 0.001 ? (T / tLen) : vec2(1.0, 0.0);
  vec2 N = vec2(-T.y, T.x);

  float perspW = clamp(p.z, 0.82, 1.22);
  vec2 px = p.xy + N * (aSide * aWidth * perspW * 2.5);

  vS = aS;
  vD = aSide * 2.5;
  vHead = head;
  vT = t;
  vDepthScale = p.z;
  vWaveEnergy = p.w;
  vGain = aGain * (1.0 + uDirectWeight * mix(0.22, 0.16, aKind));
  vColor = aColor;

  vec2 ndc = vec2(
    2.0 * px.x / max(1.0, uViewport.x) - 1.0,
    1.0 - 2.0 * px.y / max(1.0, uViewport.y)
  );
  gl_Position = vec4(ndc, 0.0, 1.0);
}
`;
}

const MOTE_FRAGMENT_SHADER = /* glsl */ `
uniform float uSpanMode;
uniform float uMobile;

varying float vS;
varying float vD;
varying float vHead;
varying float vT;
varying float vGain;
varying float vDepthScale;
varying float vWaveEnergy;
varying vec3 vColor;

void main() {
  float endMask = 1.0;
  if (uMobile > 0.5) {
    endMask = smoothstep(0.0, 0.22, vT) * (1.0 - smoothstep(0.78, 1.0, vT));
  } else if (uSpanMode > 0.5 && uSpanMode < 1.5) {
    endMask = smoothstep(0.0, 0.52, vT);
  } else if (uSpanMode > 1.5) {
    endMask = 1.0 - smoothstep(0.88, 1.0, vT);
  }

  float envelope = smoothstep(0.015, 0.09, vHead) * (1.0 - smoothstep(0.90, 0.985, vHead));
  float core = exp(-2.5 * vD * vD);
  float pearlHead = exp(-24.0 * (1.0 - vS) * (1.0 - vS)) * exp(-1.5 * vD * vD);
  float headGlow = exp(-80.0 * (1.0 - vS) * (1.0 - vS));
  float trail = exp(-4.2 * (1.0 - vS)) * smoothstep(0.0, 0.14, vS);
  float sheen = 0.14 * exp(-0.48 * vD * vD) * trail;

  float depthShade = mix(0.75, 1.15, smoothstep(0.82, 1.18, vDepthScale));
  float waveBoost = 1.0 + vWaveEnergy * 0.65;
  float I = vGain * envelope * endMask * depthShade * waveBoost * (core * (0.34 * trail + 0.66 * headGlow) + 0.54 * pearlHead + sheen);
  if (I < 0.0015) discard;
  vec3 rgb = mix(vColor, vec3(1.0, 0.96, 0.88), clamp(pearlHead * 0.36 + headGlow * 0.28, 0.0, 0.58));
  gl_FragColor = vec4(rgb * I, 1.0);
}
`;

// ============================================================================
// 着色器 D：三层深空若隐若现星辰（叠加空间引力波微偏折与偶发十字微星芒）
// ============================================================================
const STAR_VERTEX_SHADER = /* glsl */ `
attribute vec2 aSeed;
attribute float aCoreSize;
attribute float aPeriod;
attribute float aPhase;
attribute float aPeak;
attribute float aScrollFactor;
attribute float aDriftAmp;
attribute float aDriftSpeed;
attribute float aParallaxScale;
attribute float aGlint;
attribute float aLayer; // 0 far, 1 mid, 2 near
attribute vec3 aColor;

uniform vec2 uViewport;
uniform float uScrollY;
uniform float uTime;
uniform float uPixelRatio;
uniform vec2 uEyeOffset;
uniform float uEnableGlint;
uniform vec4 uWaves[4]; // (screenX, screenY, age, amp)

varying float vBrightness;
varying float vFlash;
varying float vCoreSize;
varying float vBoxCss;
varying float vGlint;
varying vec3 vColor;

void main() {
  float p = fract(uTime / aPeriod + aPhase);
  // 与全站内页一致的持续柔和呼吸闪烁（下限 0.30 绝不熄灭，配合偶发闪耀星芒）
  float wave = 0.5 + 0.5 * sin(p * 6.2831853);
  float life = 0.30 + 0.70 * wave;
  float q = (p - 0.47) / 0.055;
  float flash = exp(-q * q);
  float brightness = aPeak * life * (0.64 + 0.48 * flash);

  float vw = max(1.0, uViewport.x);
  float vh = max(1.0, uViewport.y);

  float driftX = sin(uTime * aDriftSpeed + aPhase * 6.2831853) * aDriftAmp;
  float driftY = cos(uTime * aDriftSpeed * 0.83 + aSeed.x * 11.7) * aDriftAmp;

  // 远星视差 2-4px，中星 8-13px，近星更立体
  float paraGain = aLayer < 0.5 ? 0.16 : (aLayer < 1.5 ? 0.54 : 0.95);
  float sx = mod(aSeed.x * vw + driftX + uEyeOffset.x * paraGain * aParallaxScale + vw, vw);
  float sy = mod(aSeed.y * vh - uScrollY * aScrollFactor + driftY + uEyeOffset.y * paraGain * aParallaxScale + vh * 4.0, vh);

  // 点击空间引力波对中近景星辰施加约 3-6px 径向折射偏折（空间被推开感）
  vec2 pos = vec2(sx, sy);
  float waveAmpScale = aLayer < 0.5 ? 0.15 : (aLayer < 1.5 ? 0.55 : 0.95);
  for (int i = 0; i < 4; i++) {
    vec4 wv = uWaves[i];
    if (wv.w > 0.001 && wv.z >= 0.0 && wv.z < 1.35) {
      vec2 d = pos - wv.xy;
      float r = length(d);
      if (r > 1.0) {
        float wq = (r - 610.0 * wv.z) / 42.0;
        float disp = 10.0 * wq * exp(-wq * wq) * exp(-1.9 * wv.z) * wv.w * waveAmpScale;
        pos += (d / r) * disp;
        brightness *= (1.0 + 0.35 * exp(-wq * wq) * exp(-1.9 * wv.z) * wv.w);
      }
    }
  }

  float edgeFade = smoothstep(0.0, 16.0, pos.x)
                 * smoothstep(0.0, 16.0, vw - pos.x)
                 * smoothstep(0.0, 16.0, pos.y)
                 * smoothstep(0.0, 16.0, vh - pos.y);

  float useGlint = step(0.5, aGlint) * step(0.5, uEnableGlint);
  float boxCss = mix(aCoreSize * 3.4, clamp(aCoreSize * 5.8, 11.0, 16.0), useGlint);

  vBrightness = brightness * edgeFade;
  vFlash = flash;
  vCoreSize = aCoreSize;
  vBoxCss = boxCss;
  vGlint = useGlint;
  vColor = aColor;

  vec2 ndc = vec2(2.0 * pos.x / vw - 1.0, 1.0 - 2.0 * pos.y / vh);
  gl_Position = vec4(ndc, 0.0, 1.0);
  gl_PointSize = vBrightness > 0.0005 ? clamp(boxCss * uPixelRatio, 1.8, 42.0) : 0.0;
}
`;

const STAR_FRAGMENT_SHADER = /* glsl */ `
varying float vBrightness;
varying float vFlash;
varying float vCoreSize;
varying float vBoxCss;
varying float vGlint;
varying vec3 vColor;

void main() {
  if (vBrightness < 0.0005) discard;
  vec2 posCss = (gl_PointCoord - 0.5) * vBoxCss;
  float coreRadius = max(0.45, vCoreSize * 0.5);
  float r = length(posCss) / coreRadius;

  float core = exp(-2.4 * r * r);
  float halo = 0.22 * exp(-0.42 * r * r);
  float crossLight = 0.0;
  if (vGlint > 0.5) {
    vec2 c = abs(posCss) / max(0.85, vCoreSize * 0.72);
    crossLight = exp(-c.x * 5.5 - c.y * 0.75) + exp(-c.y * 5.5 - c.x * 0.75);
  }

  float energy = min(1.35, vBrightness * (core + halo * 1.45 + 0.48 * vGlint * (0.32 + 0.68 * vFlash) * crossLight));
  if (energy < 0.0008) discard;
  vec3 rgb = mix(vColor, vec3(1.0, 0.98, 0.94), clamp(core * 0.42, 0.0, 0.62));
  gl_FragColor = vec4(rgb * energy, 1.0);
}
`;

// ============================================================================
// 着色器 E：近景自由物理银尘（含 24 粒灵动微尘 + 8 粒 8–18px 柔和前景失焦浮尘）
// 随指针涡流卷动、点击径向爆散、滚轮惯性拉伸
// ============================================================================
const DUST_VERTEX_SHADER = /* glsl */ `
attribute float aSize;
attribute float aAlpha;
attribute float aBokeh; // 0 = 锐利自由银尘, 1 = 柔和前景失焦浮尘
attribute vec3 aColor;

uniform vec2 uViewport;
uniform float uPixelRatio;

varying float vAlpha;
varying float vBokeh;
varying vec3 vColor;

void main() {
  vAlpha = aAlpha;
  vBokeh = aBokeh;
  vColor = aColor;
  vec2 ndc = vec2(
    2.0 * position.x / max(1.0, uViewport.x) - 1.0,
    1.0 - 2.0 * position.y / max(1.0, uViewport.y)
  );
  gl_Position = vec4(ndc, 0.0, 1.0);
  gl_PointSize = aAlpha > 0.001 ? clamp(aSize * uPixelRatio, 2.0, 56.0) : 0.0;
}
`;

const DUST_FRAGMENT_SHADER = /* glsl */ `
varying float vAlpha;
varying float vBokeh;
varying vec3 vColor;

void main() {
  if (vAlpha < 0.001) discard;
  vec2 p = gl_PointCoord - 0.5;
  float r2 = dot(p, p);
  if (r2 > 0.25) discard;
  float edge = 1.0 - smoothstep(0.14, 0.25, r2);
  float sharp = exp(-r2 * 44.0) + 0.42 * exp(-r2 * 9.5);
  float softBokeh = exp(-r2 * 7.2) * 0.88 + 0.16 * smoothstep(0.24, 0.06, r2);
  float I = mix(sharp, softBokeh, vBokeh) * vAlpha * edge;
  if (I < 0.0006) discard;
  vec3 rgb = mix(vColor, vec3(1.0, 0.97, 0.92), (1.0 - vBokeh) * exp(-r2 * 48.0) * 0.38);
  gl_FragColor = vec4(rgb * I, 1.0);
}
`;

// ============================================================================
// 着色器 F：偶发细银流星（45–110px，闲置时偶尔划过黑曜石深空）
// ============================================================================
const METEOR_VERTEX_SHADER = /* glsl */ `
attribute float aS;
attribute float aSide;

uniform vec2 uViewport;
uniform vec2 uMeteorStart;
uniform vec2 uMeteorEnd;
uniform float uMeteorAlpha;

varying float vS;
varying float vSide;
varying float vAlpha;

void main() {
  vec2 pos = mix(uMeteorStart, uMeteorEnd, aS);
  vec2 dir = uMeteorEnd - uMeteorStart;
  float len = max(1.0, length(dir));
  vec2 N = vec2(-dir.y, dir.x) / len;
  float halfW = mix(0.6, 2.4, aS);
  vec2 px = pos + N * (aSide * halfW);

  vS = aS;
  vSide = aSide;
  vAlpha = uMeteorAlpha;

  vec2 ndc = vec2(
    2.0 * px.x / max(1.0, uViewport.x) - 1.0,
    1.0 - 2.0 * px.y / max(1.0, uViewport.y)
  );
  gl_Position = vec4(ndc, 0.0, 1.0);
}
`;

const METEOR_FRAGMENT_SHADER = /* glsl */ `
varying float vS;
varying float vSide;
varying float vAlpha;

void main() {
  if (vAlpha < 0.002) discard;
  float lat = exp(-vSide * vSide * 5.2);
  float head = exp(-55.0 * (1.0 - vS) * (1.0 - vS));
  float tail = exp(-3.4 * (1.0 - vS)) * smoothstep(0.0, 0.18, vS);
  float I = vAlpha * lat * (0.35 * tail + 0.95 * head);
  if (I < 0.001) discard;
  vec3 meteorCol = mix(vec3(1.0, 0.78, 0.46), vec3(1.0, 0.98, 0.95), smoothstep(0.35, 0.96, vS));
  gl_FragColor = vec4(meteorCol * I, 1.0);
}
`;

// ============================================================================
// 着色器 G：装订针尖 + 传波唤醒爆发 + 点击白芯（零蓝偏、零金偏）
// ============================================================================
const ANCHOR_VERTEX_SHADER = /* glsl */ `
attribute float aSize;
attribute float aAlpha;
attribute float aRingRadius;
attribute float aRingAlpha;
attribute vec3 aColor;

uniform vec2 uViewport;
uniform float uPixelRatio;
uniform float uEnableRing;

varying float vCoreSize;
varying float vAlpha;
varying float vRingRadius;
varying float vRingAlpha;
varying float vBoxCss;
varying vec3 vColor;

void main() {
  float hasRing = step(0.5, uEnableRing) * step(0.001, aRingAlpha);
  float boxCss = max(aSize * 2.5, hasRing > 0.5 ? (aRingRadius * 2.0 + 6.0) : 0.0);

  vCoreSize = aSize;
  vAlpha = aAlpha;
  vRingRadius = aRingRadius;
  vRingAlpha = aRingAlpha * hasRing;
  vBoxCss = boxCss;
  vColor = aColor;

  vec2 ndc = vec2(
    2.0 * position.x / max(1.0, uViewport.x) - 1.0,
    1.0 - 2.0 * position.y / max(1.0, uViewport.y)
  );
  gl_Position = vec4(ndc, 0.0, 1.0);
  gl_PointSize = (aAlpha > 0.004 || aRingAlpha > 0.001) ? clamp(boxCss * uPixelRatio, 2.0, 56.0) : 0.0;
}
`;

const ANCHOR_FRAGMENT_SHADER = /* glsl */ `
varying float vCoreSize;
varying float vAlpha;
varying float vRingRadius;
varying float vRingAlpha;
varying float vBoxCss;
varying vec3 vColor;

void main() {
  if (vAlpha < 0.004 && vRingAlpha < 0.001) discard;
  vec2 posCss = (gl_PointCoord - 0.5) * vBoxCss;
  float distPx = length(posCss);
  float halfBox = vBoxCss * 0.5;
  if (distPx > halfBox) discard;

  float edge = 1.0 - smoothstep(halfBox * 0.72, halfBox, distPx);
  float normCore = distPx / max(1.0, vCoreSize * 0.5);
  float core = exp(-normCore * normCore * 6.0);
  float halo = exp(-normCore * normCore * 1.35) * 0.36;
  vec3 rgb = mix(vColor, vec3(1.0), core * 0.72) * (core + halo) * vAlpha * edge;

  if (vRingAlpha > 0.001) {
    float ringDelta = (distPx - vRingRadius) / 1.05;
    float ring = exp(-ringDelta * ringDelta);
    rgb += vColor * ring * vRingAlpha * edge;
  }

  if (max(rgb.r, max(rgb.g, rgb.b)) < 0.001) discard;
  gl_FragColor = vec4(rgb, 1.0);
}
`;

// ============================================================================
// 着色器 H：Post-Bloom 逐行胶囊文字保护层 + 全站同源双色宇宙星云幕布合成
// 使用 Range.getClientRects() 生成的单通道胶囊保护纹理，并零额外 DrawCall 融入其他页面同款旋转星云
// ============================================================================
const PROTECTION_SHADER = {
  uniforms: {
    tDiffuse: { value: null },
    uViewport: { value: new THREE.Vector2(1440, 900) },
    uScrollY: { value: 0 },
    uDocHeight: { value: 2400 },
    uTextMask: { value: null as THREE.Texture | null },
    uTextMaskReady: { value: 0 },
    uFooterTopPx: { value: 99999 },
    uTime: { value: 0 },
    uEyeOffset: { value: new THREE.Vector2(0, 0) },
    uMobile: { value: 0 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform vec2 uViewport;
    uniform float uScrollY;
    uniform float uDocHeight;
    uniform sampler2D uTextMask;
    uniform float uTextMaskReady;
    uniform float uFooterTopPx;
    uniform float uTime;
    uniform vec2 uEyeOffset;
    uniform float uMobile;
    varying vec2 vUv;

    float hash3(vec3 p) {
      p = fract(p * 0.3183099 + 0.1);
      p *= 17.0;
      return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
    }

    float noise3(vec3 p) {
      vec3 i = floor(p);
      vec3 f = fract(p);
      f = f * f * (3.0 - 2.0 * f);
      return mix(
        mix(mix(hash3(i), hash3(i + vec3(1, 0, 0)), f.x), mix(hash3(i + vec3(0, 1, 0)), hash3(i + vec3(1, 1, 0)), f.x), f.y),
        mix(mix(hash3(i + vec3(0, 0, 1)), hash3(i + vec3(1, 0, 1)), f.x), mix(hash3(i + vec3(0, 1, 1)), hash3(i + vec3(1, 1, 1)), f.x), f.y),
        f.z
      );
    }

    vec3 evalCosmicNebula(vec2 uv) {
      float aspect = uViewport.x / max(1.0, uViewport.y);
      vec2 ndc = (uv - 0.5) * vec2(aspect, 1.0);
      vec3 d = normalize(vec3(ndc * 1.35, -1.0));

      // 与全站内页 backdrop.ts 同步的缓慢宇宙幕布自转、鼠标微视差与滚动仰角
      float yaw = uTime * 0.011 - uEyeOffset.x * 0.0012;
      float pitch = -uEyeOffset.y * 0.0012 + uScrollY * 0.00014;
      float cy = cos(yaw), sy = sin(yaw);
      d.xz = mat2(cy, -sy, sy, cy) * d.xz;
      float cp = cos(pitch), sp = sin(pitch);
      d.yz = mat2(cp, -sp, sp, cp) * d.yz;

      float drift = uTime * 0.008;
      float waveA = 0.5 + 0.5 * sin(d.x * 3.8 + d.z * 2.6 + drift * 2.0) * cos(d.y * 3.2 - d.x * 2.1 - drift);
      float n1 = noise3(d * 4.2 + vec3(drift, -drift * 0.5, drift * 0.7));
      float aniso = clamp(waveA * 0.52 + n1 * 0.56 - 0.08, 0.0, 1.0);

      // 线性空间深空蓝紫 + 门户暖金星云（经 ACES + sRGB 编码后与全站内页星云幕布无缝一致）
      vec3 coldVoid = vec3(0.00055, 0.00125, 0.0036);
      vec3 iceBand  = vec3(0.0022,  0.0058,  0.0165);
      vec3 warmPeak = vec3(0.0102,  0.0048,  0.0016);

      vec3 cmbColor = aniso < 0.65
        ? mix(coldVoid, iceBand, aniso / 0.65)
        : mix(iceBand, warmPeak, (aniso - 0.65) / 0.35);

      float belt = exp(-pow((d.y + 0.15 * sin(d.x * 3.2) - 0.12 * d.z) * 3.0, 2.0));
      return cmbColor * (0.62 + belt * 0.82);
    }

    void main() {
      vec4 tex = texture2D(tDiffuse, vUv);
      vec2 px = vec2(vUv.x * uViewport.x, (1.0 - vUv.y) * uViewport.y);

      float mask = 0.0;
      if (uTextMaskReady > 0.5) {
        vec2 muv = vec2(
          clamp(px.x / max(1.0, uViewport.x), 0.0, 1.0),
          1.0 - clamp((px.y + uScrollY) / max(1.0, uDocHeight), 0.0, 1.0)
        );
        mask = texture2D(uTextMask, muv).r;
      }

      float navFade = smoothstep(26.0, 94.0, px.y);
      float footerFade = 1.0 - smoothstep(uFooterTopPx - 140.0, uFooterTopPx + 10.0, px.y);
      // 移动端采用篇间轻羽 S 弧 + 开放星海，文字区仅保留极柔和 18% 暗化，彻底消除“黑柱子”生硬切割感
      float maskStrength = uMobile > 0.5 ? 0.18 : 1.0;
      float atten = (1.0 - mask * maskStrength) * navFade * footerFade;

      vec3 nebulaGround = evalCosmicNebula(vUv) * (1.0 - mask * (uMobile > 0.5 ? 0.10 : 0.32));
      vec3 result = nebulaGround + tex.rgb * atten;
      gl_FragColor = vec4(max(vec3(0.0), result), 1.0);
    }
  `,
};

/** 预构建 3×2 单色汉字折射图集（洞 · 灰 · 令 · 念 · 转 · 星） */
function createGlyphAtlasTexture(): THREE.CanvasTexture {
  const cell = 384;
  const canvas = document.createElement('canvas');
  canvas.width = cell * 3;
  canvas.height = cell * 2;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '600 264px "Noto Serif SC", "Songti SC", serif';
    FOLD_GLYPHS.forEach((ch, idx) => {
      const col = idx % 3;
      const row = Math.floor(idx / 3);
      ctx.fillText(ch, col * cell + cell * 0.5, row * cell + cell * 0.52);
    });
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

interface FilamentGeometryPack {
  geo: THREE.InstancedBufferGeometry;
  principalVs: number[];
  weakVs: number[];
  fullCount: number;
  subdivisions: number;
}

function createFilamentInstancedGeometry(filamentCount: number, subdivisions: number): FilamentGeometryPack {
  const vertsPerStrip = (subdivisions + 1) * 2;
  const aT = new Float32Array(vertsPerStrip);
  const aSide = new Float32Array(vertsPerStrip);
  const pos = new Float32Array(vertsPerStrip * 3);
  const indices: number[] = [];

  for (let s = 0; s <= subdivisions; s++) {
    const t = s / subdivisions;
    const i0 = s * 2;
    aT[i0] = t;
    aSide[i0] = -1;
    aT[i0 + 1] = t;
    aSide[i0 + 1] = 1;
    if (s < subdivisions) {
      indices.push(i0, i0 + 1, i0 + 2, i0 + 1, i0 + 3, i0 + 2);
    }
  }

  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aT', new THREE.BufferAttribute(aT, 1));
  geo.setAttribute('aSide', new THREE.BufferAttribute(aSide, 1));
  geo.setIndex(indices);

  const rawVs: number[] = [];
  for (let i = 0; i < filamentCount; i++) {
    const q = (i + 0.5) / filamentCount;
    const u = 2 * q - 1;
    rawVs.push(Math.sign(u) * Math.pow(Math.abs(u), 1.35));
  }

  const principalRawIndices: number[] = [];
  const principalSet = new Set<number>();
  for (const pv of PRINCIPAL_V) {
    let best = 0;
    let bestDiff = Infinity;
    for (let i = 0; i < filamentCount; i++) {
      if (principalSet.has(i)) continue;
      const diff = Math.abs(rawVs[i] - pv);
      if (diff < bestDiff) {
        bestDiff = diff;
        best = i;
      }
    }
    principalSet.add(best);
    principalRawIndices.push(best);
  }

  const weakRawIndices: number[] = [];
  for (let i = 0; i < filamentCount; i++) {
    if (!principalSet.has(i)) weakRawIndices.push(i);
  }
  weakRawIndices.sort((a, b) => bitReverseScore(a) - bitReverseScore(b));

  const orderedRawIndices = [...principalRawIndices, ...weakRawIndices];
  const principalVs = principalRawIndices.map((idx) => rawVs[idx]);
  const weakVs = weakRawIndices.map((idx) => rawVs[idx]);

  const rand = makeRand(20260717);
  const aV = new Float32Array(filamentCount);
  const aWidth = new Float32Array(filamentCount);
  const aGain = new Float32Array(filamentCount);
  const aSeed = new Float32Array(filamentCount);
  const aPrincipal = new Float32Array(filamentCount);

  for (let outIdx = 0; outIdx < filamentCount; outIdx++) {
    const rawIdx = orderedRawIndices[outIdx];
    const isPrincipal = outIdx < principalRawIndices.length;
    aV[outIdx] = rawVs[rawIdx];
    aSeed[outIdx] = rand();
    aPrincipal[outIdx] = isPrincipal ? 1 : 0;
    aWidth[outIdx] = isPrincipal ? 0.95 + rand() * 0.55 : 0.42 + rand() * 0.52;
    aGain[outIdx] = isPrincipal ? 0.58 + rand() * 0.52 : 0.052 + rand() * 0.145;
  }

  geo.setAttribute('aV', new THREE.InstancedBufferAttribute(aV, 1));
  geo.setAttribute('aWidth', new THREE.InstancedBufferAttribute(aWidth, 1));
  geo.setAttribute('aGain', new THREE.InstancedBufferAttribute(aGain, 1));
  geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(aSeed, 1));
  geo.setAttribute('aPrincipal', new THREE.InstancedBufferAttribute(aPrincipal, 1));
  geo.instanceCount = filamentCount;

  return { geo, principalVs, weakVs, fullCount: filamentCount, subdivisions };
}

interface MoteGeometryPack {
  geo: THREE.InstancedBufferGeometry;
  needleCount: number;
  moteCount: number;
  totalCount: number;
}

function createMoteInstancedGeometry(
  spanMode: number,
  spanSeed: number,
  isMobile: boolean,
  principalVs: number[],
  weakVs: number[],
): MoteGeometryPack {
  const isEdgeSpan = spanMode > 0.5;
  const moteCount = isMobile ? (isEdgeSpan ? 5 : 10) : isEdgeSpan ? 12 : 24;
  const needleCount = isMobile ? (isEdgeSpan ? 1 : 2) : isEdgeSpan ? 3 : 7;
  const totalCount = needleCount + moteCount;

  const segs = isMobile ? 4 : 6;
  const vertsPerStrip = (segs + 1) * 2;
  const aS = new Float32Array(vertsPerStrip);
  const aSide = new Float32Array(vertsPerStrip);
  const pos = new Float32Array(vertsPerStrip * 3);
  const indices: number[] = [];

  for (let s = 0; s <= segs; s++) {
    const f = s / segs;
    const i0 = s * 2;
    aS[i0] = f;
    aSide[i0] = -1;
    aS[i0 + 1] = f;
    aSide[i0 + 1] = 1;
    if (s < segs) {
      indices.push(i0, i0 + 1, i0 + 2, i0 + 1, i0 + 3, i0 + 2);
    }
  }

  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aS', new THREE.BufferAttribute(aS, 1));
  geo.setAttribute('aSide', new THREE.BufferAttribute(aSide, 1));
  geo.setIndex(indices);

  const rand = makeRand(91003 + spanSeed * 7919);
  const aV = new Float32Array(totalCount);
  const aBasePhase = new Float32Array(totalCount);
  const aClusterOff = new Float32Array(totalCount);
  const aPeriod = new Float32Array(totalCount);
  const aWidth = new Float32Array(totalCount);
  const aTail = new Float32Array(totalCount);
  const aGain = new Float32Array(totalCount);
  const aKind = new Float32Array(totalCount);
  const aColor = new Float32Array(totalCount * 3);

  const tailScale = isMobile ? 0.7 : 1.0;
  const gainScale = (isMobile ? 0.85 : 1.0) * (spanMode > 1.5 ? 0.74 : 1.0);
  const incomingLead = spanMode > 0.5 && spanMode < 1.5 ? 0.18 : 0.0;

  // 门户与全站内页同源高饱和线性粒子谱：香槟金、炽琥珀金、星光冰蓝、宝蓝与淡星紫
  const motePalette: Array<[number, number, number]> = [
    [1.0, 0.72, 0.24],  // 香槟金
    [1.0, 0.46, 0.12],  // 门户琥珀金
    [0.26, 0.60, 1.0],  // 星光冰蓝
    [0.98, 0.94, 0.86], // 温润星白
    [0.64, 0.44, 1.0],  // 深空星云紫
  ];

  for (let i = 0; i < needleCount; i++) {
    const pIdx = (i * 2 + spanSeed) % Math.max(1, principalVs.length);
    aV[i] = principalVs[pIdx] ?? 0;
    aBasePhase[i] = ((i / Math.max(1, needleCount)) + rand() * 0.14 + incomingLead) % 1;
    aClusterOff[i] = 0;
    aPeriod[i] = 4.4 + rand() * 2.6;
    aWidth[i] = 1.7 + rand() * 1.0;
    aTail[i] = (20.0 + rand() * 22.0) * tailScale;
    aGain[i] = (0.92 + rand() * 0.52) * gainScale;
    aKind[i] = 1.0;
    // 主脊流光针交替呈现门户琥珀金与星光冰蓝
    const isGoldNeedle = i % 3 !== 2;
    aColor[i * 3] = isGoldNeedle ? 1.0 : 0.36;
    aColor[i * 3 + 1] = isGoldNeedle ? 0.68 : 0.72;
    aColor[i * 3 + 2] = isGoldNeedle ? 0.22 : 1.0;
  }

  const safeWeakPoolLen = Math.max(1, Math.min(weakVs.length, isMobile ? 42 : 154));
  const clusterCount = isMobile ? (isEdgeSpan ? 2 : 3) : isEdgeSpan ? 2 : 4;
  const clusterPeriods = Array.from({ length: clusterCount }, () => 7.2 + rand() * 3.6);
  const clusterBaseOffset = rand() * 0.25;

  for (let m = 0; m < moteCount; m++) {
    const outIdx = needleCount + m;
    const cIdx = m % clusterCount;
    const basePhase = (cIdx / clusterCount + clusterBaseOffset + incomingLead) % 1;
    const wIdx = Math.floor(rand() * safeWeakPoolLen);

    aV[outIdx] = weakVs[wIdx] ?? 0;
    aBasePhase[outIdx] = basePhase;
    aClusterOff[outIdx] = (rand() * 2 - 1) * 0.022;
    aPeriod[outIdx] = clusterPeriods[cIdx];
    aWidth[outIdx] = 1.35 + rand() * 0.9;
    aTail[outIdx] = (6.5 + rand() * 7.0) * tailScale;
    aGain[outIdx] = (0.44 + rand() * 0.36) * gainScale;
    aKind[outIdx] = 0.0;

    const r = rand();
    const pick =
      r < 0.34 ? motePalette[0] : r < 0.50 ? motePalette[1] : r < 0.78 ? motePalette[2] : r < 0.91 ? motePalette[3] : motePalette[4];
    aColor[outIdx * 3] = pick[0];
    aColor[outIdx * 3 + 1] = pick[1];
    aColor[outIdx * 3 + 2] = pick[2];
  }

  geo.setAttribute('aV', new THREE.InstancedBufferAttribute(aV, 1));
  geo.setAttribute('aBasePhase', new THREE.InstancedBufferAttribute(aBasePhase, 1));
  geo.setAttribute('aClusterOff', new THREE.InstancedBufferAttribute(aClusterOff, 1));
  geo.setAttribute('aPeriod', new THREE.InstancedBufferAttribute(aPeriod, 1));
  geo.setAttribute('aWidth', new THREE.InstancedBufferAttribute(aWidth, 1));
  geo.setAttribute('aTail', new THREE.InstancedBufferAttribute(aTail, 1));
  geo.setAttribute('aGain', new THREE.InstancedBufferAttribute(aGain, 1));
  geo.setAttribute('aKind', new THREE.InstancedBufferAttribute(aKind, 1));
  geo.setAttribute('aColor', new THREE.InstancedBufferAttribute(aColor, 3));
  geo.instanceCount = totalCount;

  return { geo, needleCount, moteCount, totalCount };
}

function createStarfieldGeometry(isMobile: boolean): THREE.BufferGeometry {
  const farCount = isMobile ? 110 : 260;
  const midCount = isMobile ? 54 : 132;
  const nearCount = isMobile ? 20 : 54;
  const glintQuota = isMobile ? 6 : 20;
  const total = farCount + midCount + nearCount;

  const pos = new Float32Array(total * 3);
  const aSeed = new Float32Array(total * 2);
  const aCoreSize = new Float32Array(total);
  const aPeriod = new Float32Array(total);
  const aPhase = new Float32Array(total);
  const aPeak = new Float32Array(total);
  const aScrollFactor = new Float32Array(total);
  const aDriftAmp = new Float32Array(total);
  const aDriftSpeed = new Float32Array(total);
  const aParallaxScale = new Float32Array(total);
  const aGlint = new Float32Array(total);
  const aLayer = new Float32Array(total);
  const aColor = new Float32Array(total * 3);

  // 线性高饱和门户同源星色（与内页 backdrop.ts #ffcf86 / #ffaa5c / #9bc4ff / #c8b6ff 一致）
  const starPalette: Array<[number, number, number]> = [
    [1.0, 0.72, 0.28],  // 香槟金星
    [1.0, 0.46, 0.14],  // 琥珀暖星
    [0.30, 0.64, 1.0],  // 星光冰蓝
    [0.98, 0.96, 0.92], // 温润星白
    [0.64, 0.46, 1.0],  // 深空星云紫
  ];

  const rand = makeRand(884217);
  let cursor = 0;

  const pushLayer = (
    layer: number,
    count: number,
    sizeRange: [number, number],
    periodRange: [number, number],
    peakRange: [number, number],
    scrollFactor: number,
    driftRange: [number, number],
    parallaxScale: number,
    glints: number,
  ) => {
    for (let i = 0; i < count; i++) {
      const idx = cursor++;
      aSeed[idx * 2] = rand();
      aSeed[idx * 2 + 1] = rand();
      aCoreSize[idx] = sizeRange[0] + rand() * (sizeRange[1] - sizeRange[0]);
      aPeriod[idx] = periodRange[0] + rand() * (periodRange[1] - periodRange[0]);
      aPhase[idx] = rand();
      aPeak[idx] = peakRange[0] + rand() * (peakRange[1] - peakRange[0]);
      aScrollFactor[idx] = scrollFactor;
      aDriftAmp[idx] = driftRange[0] + rand() * (driftRange[1] - driftRange[0]);
      aDriftSpeed[idx] = 0.08 + rand() * 0.14;
      aParallaxScale[idx] = parallaxScale;
      aGlint[idx] = i < glints ? 1.0 : 0.0;
      aLayer[idx] = layer;
      const r = rand();
      const c =
        r < 0.30 ? starPalette[0] : r < 0.46 ? starPalette[1] : r < 0.76 ? starPalette[2] : r < 0.89 ? starPalette[3] : starPalette[4];
      aColor[idx * 3] = c[0];
      aColor[idx * 3 + 1] = c[1];
      aColor[idx * 3 + 2] = c[2];
    }
  };

  pushLayer(0, farCount, [1.0, 1.6], [7.5, 13.0], [0.18, 0.34], 0.008, [1.0, 1.8], 0.45, 0);
  pushLayer(1, midCount, [1.5, 2.4], [5.2, 9.6], [0.34, 0.62], 0.022, [1.6, 2.8], 0.78, 0);
  pushLayer(2, nearCount, [2.2, 3.6], [3.6, 6.8], [0.62, 1.05], 0.045, [2.4, 4.0], 1.0, glintQuota);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aSeed', new THREE.BufferAttribute(aSeed, 2));
  geo.setAttribute('aCoreSize', new THREE.BufferAttribute(aCoreSize, 1));
  geo.setAttribute('aPeriod', new THREE.BufferAttribute(aPeriod, 1));
  geo.setAttribute('aPhase', new THREE.BufferAttribute(aPhase, 1));
  geo.setAttribute('aPeak', new THREE.BufferAttribute(aPeak, 1));
  geo.setAttribute('aScrollFactor', new THREE.BufferAttribute(aScrollFactor, 1));
  geo.setAttribute('aDriftAmp', new THREE.BufferAttribute(aDriftAmp, 1));
  geo.setAttribute('aDriftSpeed', new THREE.BufferAttribute(aDriftSpeed, 1));
  geo.setAttribute('aParallaxScale', new THREE.BufferAttribute(aParallaxScale, 1));
  geo.setAttribute('aGlint', new THREE.BufferAttribute(aGlint, 1));
  geo.setAttribute('aLayer', new THREE.BufferAttribute(aLayer, 1));
  geo.setAttribute('aColor', new THREE.BufferAttribute(aColor, 3));
  return geo;
}

function createSheetGeometry(tSegs: number, vSegs: number): THREE.BufferGeometry {
  const cols = tSegs + 1;
  const rows = vSegs + 1;
  const count = cols * rows;
  const pos = new Float32Array(count * 3);
  const aT = new Float32Array(count);
  const aV = new Float32Array(count);
  const indices: number[] = [];

  for (let r = 0; r <= vSegs; r++) {
    const v = -1 + (r / vSegs) * 2;
    for (let c = 0; c <= tSegs; c++) {
      const idx = r * cols + c;
      aT[idx] = c / tSegs;
      aV[idx] = v;
      if (r < vSegs && c < tSegs) {
        const a = idx;
        const b = idx + 1;
        const d = idx + cols;
        const e = idx + cols + 1;
        indices.push(a, d, b, b, d, e);
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aT', new THREE.BufferAttribute(aT, 1));
  geo.setAttribute('aV', new THREE.BufferAttribute(aV, 1));
  geo.setIndex(indices);
  return geo;
}

function createMeteorGeometry(): THREE.BufferGeometry {
  const aS = new Float32Array([0, 0, 1, 1]);
  const aSide = new Float32Array([-1, 1, -1, 1]);
  const pos = new Float32Array(4 * 3);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aS', new THREE.BufferAttribute(aS, 1));
  geo.setAttribute('aSide', new THREE.BufferAttribute(aSide, 1));
  geo.setIndex([0, 1, 2, 1, 3, 2]);
  return geo;
}

/** 单段弹性物理骨架（三维阻尼波动方程，含位移记忆与速度惯性） */
interface SpanDynamics {
  n: number;
  lanes: number;
  /** 物理节点三维位移 [nodeIdx * 3 + (0:lat, 1:lon, 2:z)] */
  d: Float32Array;
  v: Float32Array;
  force: Float32Array;
  accel: Float32Array;
  /** 静止构图缓存（仅布局变化时重算） */
  restX: Float32Array;     // [n]
  restY: Float32Array;     // [n] (doc coords)
  restNx: Float32Array;    // [n] 屏幕法向
  restNy: Float32Array;    // [n]
  restTx: Float32Array;    // [n] 屏幕切向
  restTy: Float32Array;    // [n]
  restHalfW: Float32Array; // [n] 半宽（保持原非对称展开量）
  restArc: Float32Array;   // [n] 段内累计弧长
  /** 最近一帧投影后的屏幕坐标缓存（用于精准点击/拨弦命中） */
  projX: Float32Array;     // [n * lanes]
  projY: Float32Array;     // [n * lanes]
  arcStart: number;
  length: number;
}

interface SpanVisual {
  index: number; // -1 incoming, 0..N-2 normal, N-1 colophon
  mode: number;  // 0 normal, 1 incoming, 2 colophon
  mirror: number;
  personality: number;
  rowStart: number;
  dyn: SpanDynamics;
  filamentMesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  sheetMesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  moteMesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  motePack: MoteGeometryPack;
  flowTime: number;
  directWeight: number;
  glyphFlash: number;
  y0: number;
  h: number;
}

interface WaveEvent {
  active: boolean;
  x: number;
  docY: number;
  s0: number;
  born: number;
  amp: number;
  /** 0 = 双向, +1 = 向下, -1 = 向上 */
  dir: number;
  /** 0 = 点击爆发(含空间折射+回声), 1 = 节点悬停/开场, 2 = 自主脉冲 */
  kind: number;
  /** 位图记录已响应的针尖索引，确保同一事件每枚针尖只响应一次 */
  hitPinsMask: number;
}

interface DustParticle {
  homeX: number; // 0..1
  homeY: number; // 0..1
  x: number;     // viewport px
  y: number;     // viewport px
  vx: number;
  vy: number;
  size: number;
  baseAlpha: number;
  bokeh: number; // 0 or 1
  swirlSign: number;
  scrollFactor: number;
  phase: number;
  driftSpeed: number;
}

interface TextLineCapsule {
  x0: number;
  x1: number;
  y: number;     // doc Y center
  halfH: number;
  feather: number;
}

interface LayoutSnapshot {
  contentLeft: number;
  frameWidth: number;
  isMobile: boolean;
  docHeight: number;
  anchors: Array<{ x: number; y: number }>;
  anchorArcs: number[];
  footerTopDocY: number;
  endMarkerDocY: number;
  lineCapsules: TextLineCapsule[];
}

/** 评估原版三次贝塞尔构图（供静止骨架与宽度测量复用，100% 保留《光的装订线》经典构图） */
function evalBaseBezier(
  t: number,
  v: number,
  mode: number,
  mirror: number,
  foldIndex: number,
  mobile: boolean,
  contentLeft: number,
  frameWidth: number,
  y0: number,
  spanH: number,
): [number, number] {
  let p0x: number;
  let p0y: number;
  let p1x: number;
  let p1y: number;
  let p2x: number;
  let p2y: number;
  let p3x: number;
  let p3y: number;

  if (mode === 2) {
    if (mobile) {
      // 移动端尾段：从末篇下方缝隙优雅收束至底部居中“查看全部文章”上方
      const startX = foldIndex % 2 === 0 ? 0.22 : 0.78;
      p0x = startX;
      p0y = 0.08;
      p1x = startX + (startX < 0.5 ? 0.24 : -0.24) + 0.06 * v;
      p1y = 0.36 + 0.08 * v;
      p2x = 0.5 + 0.05 * v * (1 - t);
      p2y = 0.74;
      p3x = 0.5;
      p3y = 1.0;
    } else {
      const startX = 0.578;
      const endX = 0.5;
      const fan = 0.32;
      p0x = startX;
      p0y = 0;
      p1x = startX + (0.28 + fan * v);
      p1y = 0.34 + 0.12 * v;
      p2x = endX + 0.06 * v * (1 - t);
      p2y = 0.76;
      p3x = endX;
      p3y = 1;
    }
  } else if (mobile) {
    // 移动端 B+C 融合：纤盈轻羽 S 弧 strictly 漂浮于每两篇文章之间的水平留白缝隙中，绝不撞击文字区
    const leftToRight = foldIndex % 2 === 0;
    const xStart = leftToRight ? 0.06 : 0.94;
    const xEnd = leftToRight ? 0.94 : 0.06;
    const dir = leftToRight ? 1 : -1;
    p0x = xStart;
    p0y = 0.36 + 0.04 * v;
    p1x = xStart + dir * (0.34 + 0.07 * v);
    p1y = 0.08 + 0.24 * v;
    p2x = xEnd - dir * (0.34 - 0.07 * v);
    p2y = 0.92 + 0.24 * v;
    p3x = xEnd;
    p3y = 0.64 - 0.04 * v;
  } else {
    p0x = 0.422;
    p0y = 0;
    p1x = 1.62 + 0.34 * v;
    p1y = -0.16 + 0.34 * v;
    p2x = -0.43 - 0.26 * v;
    p2y = 1.58 + 0.34 * v;
    p3x = 0.578;
    p3y = 1;
    if (mirror > 0.5) {
      p0x = 1 - p0x;
      p1x = 1 - p1x;
      p2x = 1 - p2x;
      p3x = 1 - p3x;
    }
  }

  const omt = 1 - t;
  const bx = omt * omt * omt * p0x + 3 * omt * omt * t * p1x + 3 * omt * t * t * p2x + t * t * t * p3x;
  const by = omt * omt * omt * p0y + 3 * omt * omt * t * p1y + 3 * omt * t * t * p2y + t * t * t * p3y;
  return [contentLeft + frameWidth * bx, y0 + spanH * by];
}

/** 收集真实文本行的圆头胶囊几何（Range.getClientRects，同基线自动合并） */
function collectTextLineCapsules(
  elements: Array<{ el: HTMLElement; feather: number }>,
  scrollY: number,
): TextLineCapsule[] {
  const raw: Array<{ left: number; right: number; top: number; bottom: number; feather: number }> = [];
  const range = document.createRange();

  for (const { el, feather } of elements) {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let node: Node | null;
    while ((node = walker.nextNode())) {
      if (!node.textContent || !node.textContent.trim()) continue;
      range.selectNodeContents(node);
      const rects = range.getClientRects();
      for (let i = 0; i < rects.length; i++) {
        const r = rects[i];
        if (r.width < 2 || r.height < 2) continue;
        raw.push({
          left: r.left,
          right: r.right,
          top: r.top + scrollY,
          bottom: r.bottom + scrollY,
          feather,
        });
      }
    }
  }
  range.detach?.();

  // 按文档 Y 排序并合并同一基线的行片段
  raw.sort((a, b) => a.top - b.top || a.left - b.left);
  const merged: Array<{ left: number; right: number; top: number; bottom: number; feather: number }> = [];
  for (const r of raw) {
    const cy = (r.top + r.bottom) * 0.5;
    let found = false;
    for (let i = merged.length - 1; i >= Math.max(0, merged.length - 6); i--) {
      const m = merged[i];
      const mcy = (m.top + m.bottom) * 0.5;
      const tol = Math.max(8, (m.bottom - m.top) * 0.45);
      // 同一行且水平距离不超 180px（防止左右两栏偶然同行时误合并）
      if (Math.abs(cy - mcy) <= tol && r.left <= m.right + 180 && r.right >= m.left - 180) {
        m.left = Math.min(m.left, r.left);
        m.right = Math.max(m.right, r.right);
        m.top = Math.min(m.top, r.top);
        m.bottom = Math.max(m.bottom, r.bottom);
        m.feather = Math.max(m.feather, r.feather);
        found = true;
        break;
      }
    }
    if (!found) merged.push({ ...r });
  }

  return merged.map((m) => ({
    x0: m.left - 6,
    x1: m.right + 6,
    y: (m.top + m.bottom) * 0.5,
    halfH: (m.bottom - m.top) * 0.5 + 4,
    feather: m.feather,
  }));
}

/** 将逐行圆头胶囊距离场渲染到低分辨率离屏 Canvas（按 max 合并，零矩形暗框） */
function renderTextMaskCanvas(
  canvas: HTMLCanvasElement,
  capsules: TextLineCapsule[],
  viewportW: number,
  docHeight: number,
): void {
  const scale = Math.min(0.25, 1600 / Math.max(1, docHeight));
  const cw = Math.max(64, Math.round(viewportW * scale));
  const ch = Math.max(64, Math.round(docHeight * scale));
  if (canvas.width !== cw || canvas.height !== ch) {
    canvas.width = cw;
    canvas.height = ch;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const img = ctx.createImageData(cw, ch);
  const data = img.data;
  const maxField = new Float32Array(cw * ch);

  const invScale = 1 / scale;
  for (const cap of capsules) {
    const pad = cap.feather;
    const minPxX = Math.max(0, Math.floor((cap.x0 - cap.halfH - pad) * scale));
    const maxPxX = Math.min(cw - 1, Math.ceil((cap.x1 + cap.halfH + pad) * scale));
    const minPxY = Math.max(0, Math.floor((cap.y - cap.halfH - pad) * scale));
    const maxPxY = Math.min(ch - 1, Math.ceil((cap.y + cap.halfH + pad) * scale));
    const invFeather = 1 / Math.max(1, cap.feather);

    for (let py = minPxY; py <= maxPxY; py++) {
      const wy = (py + 0.5) * invScale;
      const dy = wy - cap.y;
      const rowOff = py * cw;
      for (let px = minPxX; px <= maxPxX; px++) {
        const wx = (px + 0.5) * invScale;
        const clampedX = wx < cap.x0 ? cap.x0 : wx > cap.x1 ? cap.x1 : wx;
        const dx = wx - clampedX;
        const dist = Math.hypot(dx, dy) - cap.halfH;
        let val = 0;
        if (dist <= 0) {
          val = 1.0;
        } else if (dist < cap.feather) {
          const u = dist * invFeather;
          // 两级柔和羽化：核心紧贴字形外缘，远端优雅淡出，绝不形成硬暗边
          const s1 = 1 - u * u * (3 - 2 * u);
          val = Math.pow(s1, 1.35);
        }
        if (val > maxField[rowOff + px]) {
          maxField[rowOff + px] = val;
        }
      }
    }
  }

  // 预烘焙 R=保护强度, G=水平梯度, B=垂直梯度，使顶点阶段单次采样即可让弱丝顺行缝绕行
  for (let py = 0; py < ch; py++) {
    const rowOff = py * cw;
    const prevRow = Math.max(0, py - 1) * cw;
    const nextRow = Math.min(ch - 1, py + 1) * cw;
    for (let px = 0; px < cw; px++) {
      const idx = rowOff + px;
      const v = Math.round(clamp(maxField[idx], 0, 1) * 255);
      const gx = maxField[rowOff + Math.min(cw - 1, px + 1)] - maxField[rowOff + Math.max(0, px - 1)];
      const gy = maxField[nextRow + px] - maxField[prevRow + px];
      const o = idx * 4;
      data[o] = v;
      data[o + 1] = Math.round(clamp(gx * 2.5 + 0.5, 0, 1) * 255);
      data[o + 2] = Math.round(clamp(gy * 2.5 + 0.5, 0, 1) * 255);
      data[o + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
}

/** 判断事件目标是否落在交互元素上（避免空白处拨弦/点击劫持链接、导航或搜索框） */
function isInteractiveTarget(e: Event): boolean {
  const path = typeof e.composedPath === 'function' ? e.composedPath() : [e.target];
  for (const node of path) {
    if (!(node instanceof Element)) continue;
    const tag = node.tagName;
    if (tag === 'A' || tag === 'BUTTON' || tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'LABEL') {
      return true;
    }
    if (
      node.closest(
        'header, nav, footer, [role="dialog"], [role="button"], #terminal-search-modal, .binding-link, .colophon-link',
      )
    ) {
      return true;
    }
  }
  return false;
}

export function createHomeCosmos(options: HomeCosmosOptions): HomeCosmosHandle {
  const { container, frameEl, articles, masthead, endMarker, onActiveChange, onPinPulse, onFirstFrame, onFallback } =
    options;

  const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  let reducedMotion = reducedMotionQuery.matches;
  const widthInit = Math.max(1, container.clientWidth || window.innerWidth);
  const heightInit = Math.max(1, container.clientHeight || window.innerHeight);
  let currentMobileTier = window.innerWidth < 900;
  let dprPenalty = 0;

  const calcPixelRatio = (w: number, h: number, mobile: boolean) => {
    const cap = Math.max(0.75, (mobile ? 1.0 : 1.2) - dprPenalty);
    const maxPixels = mobile ? 950_000 : 1_650_000;
    const budgetDpr = Math.sqrt(maxPixels / Math.max(1, w * h));
    return Math.max(0.75, Math.min(window.devicePixelRatio || 1, cap, budgetDpr));
  };

  let pixelRatio = calcPixelRatio(widthInit, heightInit, currentMobileTier);

  const renderer = new THREE.WebGLRenderer({
    antialias: !currentMobileTier,
    powerPreference: 'high-performance',
    alpha: false,
  });
  renderer.setClearColor(0x000000, 1);
  renderer.setPixelRatio(pixelRatio);
  renderer.setSize(widthInit, heightInit);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.94;
  renderer.domElement.setAttribute('aria-hidden', 'true');
  renderer.domElement.style.display = 'block';
  renderer.domElement.style.width = '100%';
  renderer.domElement.style.height = '100%';
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -10, 10);

  // 逐行胶囊文字保护离屏画布与纹理
  const maskCanvas = document.createElement('canvas');
  maskCanvas.width = 64;
  maskCanvas.height = 64;
  const textMaskTex = new THREE.CanvasTexture(maskCanvas);
  textMaskTex.minFilter = THREE.LinearFilter;
  textMaskTex.magFilter = THREE.LinearFilter;
  textMaskTex.wrapS = THREE.ClampToEdgeWrapping;
  textMaskTex.wrapT = THREE.ClampToEdgeWrapping;
  textMaskTex.generateMipmaps = false;

  // 共享 Uniforms
  const sharedViewport = { value: new THREE.Vector2(widthInit, heightInit) };
  const sharedScrollY = { value: window.scrollY };
  const sharedDocHeight = { value: Math.max(heightInit, document.documentElement.scrollHeight) };
  const sharedTime = { value: 0 };
  const sharedMobile = { value: currentMobileTier ? 1 : 0 };
  const sharedEyeOffset = { value: new THREE.Vector2(0, 0) };
  const sharedPixelRatio = { value: pixelRatio };
  const sharedEnableGlint = { value: 1.0 };
  const sharedEnableRing = { value: currentMobileTier ? 0.0 : 1.0 };
  const sharedTextMask = { value: textMaskTex };
  const sharedTextMaskReady = { value: 0.0 };
  const sharedWavesUniform = {
    value: Array.from({ length: 4 }, () => new THREE.Vector4(-9999, -9999, 99, 0)),
  };

  // 偶发细银流星 Uniforms
  const uMeteorStart = { value: new THREE.Vector2(-100, -100) };
  const uMeteorEnd = { value: new THREE.Vector2(-100, -100) };
  const uMeteorAlpha = { value: 0 };

  const glyphAtlas = createGlyphAtlasTexture();
  let disposed = false;

  const hasFloatLinear =
    renderer.extensions.has('OES_texture_float_linear') &&
    Boolean(renderer.extensions.get('OES_texture_float_linear'));
  const surfaceGlsl = buildSurfaceGlsl(hasFloatLinear);
  const filamentVertexShader = buildFilamentVertexShader(surfaceGlsl);
  const sheetVertexShader = buildSheetVertexShader(surfaceGlsl);
  const moteVertexShader = buildMoteVertexShader(surfaceGlsl);

  // 渲染管线与质量档可变资源
  let composer: EffectComposer | null = null;
  let bloomPass: UnrealBloomPass | null = null;
  let protectionPass: ShaderPass | null = null;
  let renderTarget: THREE.WebGLRenderTarget | null = null;

  let surfaceData: Float32Array = new Float32Array(4);
  let surfaceAuxData: Float32Array = new Float32Array(4);
  let surfaceTex: THREE.DataTexture | null = null;
  let surfaceAuxTex: THREE.DataTexture | null = null;
  let surfaceTexW = 65;
  let surfaceTexH = 119;
  let surfaceVRows = 17;
  const sharedSurfaceTex = { value: null as THREE.DataTexture | null };
  const sharedSurfaceAuxTex = { value: null as THREE.DataTexture | null };
  const sharedSurfaceSize = { value: new THREE.Vector2(65, 119) };
  const sharedSpanRows = { value: 17 };

  let filamentPack: FilamentGeometryPack | null = null;
  let sheetGeo: THREE.BufferGeometry | null = null;
  let starGeo: THREE.BufferGeometry | null = null;
  let starMat: THREE.ShaderMaterial | null = null;
  let starMesh: THREE.Points | null = null;
  let spans: SpanVisual[] = [];

  // 与全站内页同源的多色交互漂浮星尘（桌面 180 粒：28 粒失焦大光斑 + 152 粒灵动彩尘；移动 72 粒）
  const DUST_COUNT = 180;
  const MOBILE_DUST_COUNT = 72;
  const dustParticles: DustParticle[] = [];
  const dustPos = new Float32Array(DUST_COUNT * 3);
  const dustSize = new Float32Array(DUST_COUNT);
  const dustAlpha = new Float32Array(DUST_COUNT);
  const dustBokeh = new Float32Array(DUST_COUNT);
  const dustColor = new Float32Array(DUST_COUNT * 3);
  const dustGeo = new THREE.BufferGeometry();
  const dustPosAttr = new THREE.BufferAttribute(dustPos, 3);
  const dustSizeAttr = new THREE.BufferAttribute(dustSize, 1);
  const dustAlphaAttr = new THREE.BufferAttribute(dustAlpha, 1);
  const dustBokehAttr = new THREE.BufferAttribute(dustBokeh, 1);
  const dustColorAttr = new THREE.BufferAttribute(dustColor, 3);
  dustGeo.setAttribute('position', dustPosAttr);
  dustGeo.setAttribute('aSize', dustSizeAttr);
  dustGeo.setAttribute('aAlpha', dustAlphaAttr);
  dustGeo.setAttribute('aBokeh', dustBokehAttr);
  dustGeo.setAttribute('aColor', dustColorAttr);
  const dustMat = new THREE.ShaderMaterial({
    uniforms: { uViewport: sharedViewport, uPixelRatio: sharedPixelRatio },
    vertexShader: DUST_VERTEX_SHADER,
    fragmentShader: DUST_FRAGMENT_SHADER,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    depthTest: false,
  });
  const dustMesh = new THREE.Points(dustGeo, dustMat);
  dustMesh.frustumCulled = false;
  dustMesh.renderOrder = 24;
  scene.add(dustMesh);

  function initDustParticles(w: number, h: number) {
    dustParticles.length = 0;
    const rand = makeRand(73319);
    // 与全站内页 backdrop.ts 完全一致的多色漂浮微粒谱（线性高饱和）
    const dustPalette: Array<[number, number, number]> = [
      [1.0, 0.72, 0.26],  // 香槟金尘
      [1.0, 0.46, 0.12],  // 琥珀暖尘
      [0.28, 0.62, 1.0],  // 星光冰蓝
      [0.98, 0.96, 0.92], // 温润星白
      [0.64, 0.46, 1.0],  // 淡紫尘埃
    ];
    for (let i = 0; i < DUST_COUNT; i++) {
      const isBokeh = i < 28;
      const hx = rand();
      const hy = rand();
      const r = rand();
      const pick =
        r < 0.32 ? dustPalette[0] : r < 0.48 ? dustPalette[1] : r < 0.78 ? dustPalette[2] : r < 0.90 ? dustPalette[3] : dustPalette[4];
      dustColor[i * 3] = pick[0];
      dustColor[i * 3 + 1] = pick[1];
      dustColor[i * 3 + 2] = pick[2];
      dustParticles.push({
        homeX: hx,
        homeY: hy,
        x: hx * w,
        y: hy * h,
        vx: 0,
        vy: 0,
        size: isBokeh ? 7.2 + rand() * 7.8 : 2.2 + rand() * 3.6,
        baseAlpha: isBokeh ? 0.10 + rand() * 0.13 : 0.34 + rand() * 0.36,
        bokeh: isBokeh ? 1 : 0,
        swirlSign: rand() > 0.5 ? 1 : -1,
        scrollFactor: isBokeh ? 0.13 + rand() * 0.08 : 0.055 + rand() * 0.06,
        phase: rand() * Math.PI * 2,
        driftSpeed: 0.15 + rand() * 0.22,
      });
    }
    dustColorAttr.needsUpdate = true;
  }
  initDustParticles(widthInit, heightInit);

  // 偶发细银流星网格
  const meteorGeo = createMeteorGeometry();
  const meteorMat = new THREE.ShaderMaterial({
    uniforms: {
      uViewport: sharedViewport,
      uMeteorStart,
      uMeteorEnd,
      uMeteorAlpha,
    },
    vertexShader: METEOR_VERTEX_SHADER,
    fragmentShader: METEOR_FRAGMENT_SHADER,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    depthTest: false,
    side: THREE.DoubleSide,
  });
  const meteorMesh = new THREE.Mesh(meteorGeo, meteorMat);
  meteorMesh.frustumCulled = false;
  meteorMesh.renderOrder = 4;
  scene.add(meteorMesh);

  // 装订针尖 + 归档句点 + 1 枚空白点击短命白芯
  const totalArticleCount = Math.max(1, articles.length);
  const anchorPointCount = totalArticleCount + 2; // 0..N-1 文章锚点, N 尾线句点, N+1 点击白芯
  const ancPos = new Float32Array(anchorPointCount * 3);
  const ancSize = new Float32Array(anchorPointCount);
  const ancAlpha = new Float32Array(anchorPointCount);
  const ancRingRadius = new Float32Array(anchorPointCount);
  const ancRingAlpha = new Float32Array(anchorPointCount);
  const ancColor = new Float32Array(anchorPointCount * 3);
  const pinBurstAge = new Float32Array(totalArticleCount + 1).fill(99);

  const anchorGeo = new THREE.BufferGeometry();
  const ancPosAttr = new THREE.BufferAttribute(ancPos, 3);
  const ancSizeAttr = new THREE.BufferAttribute(ancSize, 1);
  const ancAlphaAttr = new THREE.BufferAttribute(ancAlpha, 1);
  const ancRingRadAttr = new THREE.BufferAttribute(ancRingRadius, 1);
  const ancRingAlphaAttr = new THREE.BufferAttribute(ancRingAlpha, 1);
  const ancColorAttr = new THREE.BufferAttribute(ancColor, 3);
  anchorGeo.setAttribute('position', ancPosAttr);
  anchorGeo.setAttribute('aSize', ancSizeAttr);
  anchorGeo.setAttribute('aAlpha', ancAlphaAttr);
  anchorGeo.setAttribute('aRingRadius', ancRingRadAttr);
  anchorGeo.setAttribute('aRingAlpha', ancRingAlphaAttr);
  anchorGeo.setAttribute('aColor', ancColorAttr);

  const anchorMat = new THREE.ShaderMaterial({
    uniforms: {
      uViewport: sharedViewport,
      uPixelRatio: sharedPixelRatio,
      uEnableRing: sharedEnableRing,
    },
    vertexShader: ANCHOR_VERTEX_SHADER,
    fragmentShader: ANCHOR_FRAGMENT_SHADER,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    depthTest: false,
  });
  const anchorMesh = new THREE.Points(anchorGeo, anchorMat);
  anchorMesh.frustumCulled = false;
  anchorMesh.renderOrder = 30;
  scene.add(anchorMesh);

  // 固定长度 4 的跨段传播事件池
  const waves: WaveEvent[] = Array.from({ length: 4 }, () => ({
    active: false,
    x: -9999,
    docY: -9999,
    s0: 0,
    born: -99,
    amp: 0,
    dir: 0,
    kind: 0,
    hitPinsMask: 0,
  }));
  let waveWriteCursor = 0;

  // 点击瞬时白芯状态
  let clickCoreX = -9999;
  let clickCoreDocY = -9999;
  let clickCoreAge = 99;

  // 偶发流星状态
  const meteorState = {
    active: false,
    age: 0,
    duration: 0.45,
    x0: 0,
    y0: 0,
    dx: 0,
    dy: 0,
    nextAt: 16,
  };

  // 自主生命脉冲 & 缓慢翻面状态
  let nextAutoPulseAt = 12;
  let pendingDoubleBeatAt = -1;
  let pendingDoubleBeatPin = -1;
  let nextAutoTurnAt = 22;
  let autoTurnAge = 99;
  let autoTurnDuration = 3.0;

  let degradeTier = 0;
  let allowBokeh = true;
  let allowMeteor = true;

  function createSpanDynamics(n: number, lanes: number): SpanDynamics {
    const total = n * lanes * 3;
    return {
      n,
      lanes,
      d: new Float32Array(total),
      v: new Float32Array(total),
      force: new Float32Array(total),
      accel: new Float32Array(total),
      restX: new Float32Array(n),
      restY: new Float32Array(n),
      restNx: new Float32Array(n),
      restNy: new Float32Array(n),
      restTx: new Float32Array(n),
      restTy: new Float32Array(n),
      restHalfW: new Float32Array(n),
      restArc: new Float32Array(n),
      projX: new Float32Array(n * lanes),
      projY: new Float32Array(n * lanes),
      arcStart: 0,
      length: 1,
    };
  }

  function disposeTierResources() {
    for (const sp of spans) {
      scene.remove(sp.sheetMesh, sp.filamentMesh, sp.moteMesh);
      sp.sheetMesh.material.dispose();
      sp.filamentMesh.material.dispose();
      sp.moteMesh.material.dispose();
      sp.motePack.geo.dispose();
    }
    spans = [];

    if (starMesh) {
      scene.remove(starMesh);
      starMesh = null;
    }
    starGeo?.dispose();
    starGeo = null;
    starMat?.dispose();
    starMat = null;

    surfaceTex?.dispose();
    surfaceTex = null;
    sharedSurfaceTex.value = null;
    surfaceAuxTex?.dispose();
    surfaceAuxTex = null;
    sharedSurfaceAuxTex.value = null;

    filamentPack?.geo.dispose();
    filamentPack = null;
    sheetGeo?.dispose();
    sheetGeo = null;

    bloomPass?.dispose();
    bloomPass = null;
    composer?.dispose();
    composer = null;
    renderTarget?.dispose();
    renderTarget = null;
    protectionPass = null;
  }

  function buildTierResources(w: number, h: number, mobile: boolean) {
    disposeTierResources();
    currentMobileTier = mobile;
    degradeTier = 0;
    dprPenalty = 0;
    allowBokeh = !mobile;
    allowMeteor = !mobile;
    pixelRatio = calcPixelRatio(w, h, mobile);
    sharedPixelRatio.value = pixelRatio;
    sharedMobile.value = mobile ? 1 : 0;
    sharedEnableGlint.value = 1.0;
    sharedEnableRing.value = mobile ? 0.0 : 1.0;
    dustMesh.visible = true;
    dustGeo.setDrawRange(0, mobile ? MOBILE_DUST_COUNT : DUST_COUNT);

    renderer.setPixelRatio(pixelRatio);
    renderer.setSize(w, h);

    const isWebGL2 = renderer.capabilities.isWebGL2;
    renderTarget = new THREE.WebGLRenderTarget(
      Math.max(1, Math.round(w * pixelRatio)),
      Math.max(1, Math.round(h * pixelRatio)),
      {
        type: !mobile && isWebGL2 ? THREE.HalfFloatType : THREE.UnsignedByteType,
        depthBuffer: false,
        stencilBuffer: false,
      },
    );
    composer = new EffectComposer(renderer, renderTarget);
    composer.setPixelRatio(pixelRatio);
    composer.setSize(w, h);
    composer.addPass(new RenderPass(scene, camera));

    if (!mobile) {
      // 半分辨率 Bloom：减少 75% 显存带宽与模糊填充率，在集显笔记本上依然顺滑且辉光更柔
      bloomPass = new UnrealBloomPass(
        new THREE.Vector2(Math.max(1, Math.round(w * 0.5)), Math.max(1, Math.round(h * 0.5))),
        0.32,
        0.24,
        0.92,
      );
      composer.addPass(bloomPass);
    }

    protectionPass = new ShaderPass(PROTECTION_SHADER);
    protectionPass.uniforms.uViewport.value.set(w, h);
    protectionPass.uniforms.uTextMask.value = textMaskTex;
    protectionPass.uniforms.uTextMaskReady.value = sharedTextMaskReady.value;
    protectionPass.uniforms.uTime = sharedTime;
    protectionPass.uniforms.uEyeOffset = sharedEyeOffset;
    protectionPass.uniforms.uMobile = sharedMobile;
    composer.addPass(protectionPass);
    composer.addPass(new OutputPass());

    // 1) 三层若隐若现星海
    starGeo = createStarfieldGeometry(mobile);
    starMat = new THREE.ShaderMaterial({
      uniforms: {
        uViewport: sharedViewport,
        uScrollY: sharedScrollY,
        uTime: sharedTime,
        uPixelRatio: sharedPixelRatio,
        uEyeOffset: sharedEyeOffset,
        uEnableGlint: sharedEnableGlint,
        uWaves: sharedWavesUniform,
      },
      vertexShader: STAR_VERTEX_SHADER,
      fragmentShader: STAR_FRAGMENT_SHADER,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      depthTest: false,
    });
    starMesh = new THREE.Points(starGeo, starMat);
    starMesh.frustumCulled = false;
    starMesh.renderOrder = 1;
    scene.add(starMesh);

    // 2) 统一物理曲面浮点 DataTexture（桌面 65×17/段，移动 33×9/段）
    const spanConfigs: Array<{ index: number; mode: number; mirror: number; glyphIdx: number; personality: number }> = [
      { index: -1, mode: 1, mirror: 1, glyphIdx: 0, personality: 0 },
    ];
    for (let i = 0; i < totalArticleCount - 1; i++) {
      spanConfigs.push({
        index: i,
        mode: 0,
        mirror: i % 2,
        glyphIdx: i % FOLD_GLYPHS.length,
        personality: i,
      });
    }
    spanConfigs.push({
      index: totalArticleCount - 1,
      mode: 2,
      mirror: (totalArticleCount - 1) % 2,
      glyphIdx: (totalArticleCount - 1) % FOLD_GLYPHS.length,
      personality: totalArticleCount - 1,
    });

    const physN = mobile ? 33 : 65;
    const physLanes = mobile ? 3 : 5;
    surfaceTexW = physN;
    surfaceVRows = mobile ? 9 : 17;
    surfaceTexH = spanConfigs.length * surfaceVRows;
    surfaceData = new Float32Array(surfaceTexW * surfaceTexH * 4);
    surfaceAuxData = new Float32Array(surfaceTexW * surfaceTexH * 4);

    const texFilter = hasFloatLinear ? THREE.LinearFilter : THREE.NearestFilter;
    surfaceTex = new THREE.DataTexture(surfaceData, surfaceTexW, surfaceTexH, THREE.RGBAFormat, THREE.FloatType);
    surfaceTex.minFilter = texFilter;
    surfaceTex.magFilter = texFilter;
    surfaceTex.wrapS = THREE.ClampToEdgeWrapping;
    surfaceTex.wrapT = THREE.ClampToEdgeWrapping;
    surfaceTex.generateMipmaps = false;
    surfaceTex.needsUpdate = true;

    surfaceAuxTex = new THREE.DataTexture(surfaceAuxData, surfaceTexW, surfaceTexH, THREE.RGBAFormat, THREE.FloatType);
    surfaceAuxTex.minFilter = texFilter;
    surfaceAuxTex.magFilter = texFilter;
    surfaceAuxTex.wrapS = THREE.ClampToEdgeWrapping;
    surfaceAuxTex.wrapT = THREE.ClampToEdgeWrapping;
    surfaceAuxTex.generateMipmaps = false;
    surfaceAuxTex.needsUpdate = true;

    sharedSurfaceTex.value = surfaceTex;
    sharedSurfaceAuxTex.value = surfaceAuxTex;
    sharedSurfaceSize.value.set(surfaceTexW, surfaceTexH);
    sharedSpanRows.value = surfaceVRows;

    // 3) 光丝与折面共享几何（128 缕 × 64 细分与物理节点 1:1 对齐，大幅降低重叠填充率）
    filamentPack = createFilamentInstancedGeometry(mobile ? 56 : 128, mobile ? 40 : 64);
    sheetGeo = createSheetGeometry(mobile ? 36 : 64, mobile ? 8 : 12);

    spanConfigs.forEach((cfg, sIdx) => {
      const rowStart = sIdx * surfaceVRows;
      const uFocusWeight = { value: 0 };
      const uFlowTime = { value: 0 };
      const uDirectWeight = { value: 0 };
      const uGlyphFlash = { value: 0 };
      const uSpanArcLen = { value: 480 };

      const baseUniforms = {
        uSurfaceTex: sharedSurfaceTex,
        uSurfaceAuxTex: sharedSurfaceAuxTex,
        uSurfaceSize: sharedSurfaceSize,
        uSpanRow0: { value: rowStart },
        uSpanRows: sharedSpanRows,
        uViewport: sharedViewport,
        uEyeOffset: sharedEyeOffset,
        uTime: sharedTime,
        uSpanMode: { value: cfg.mode },
        uFoldIndex: { value: cfg.index + 1 },
        uFocusWeight,
        uPersonality: { value: cfg.personality },
        uGlyphIndex: { value: cfg.glyphIdx },
        uGlyphEnable: { value: mobile ? 0 : 1 },
        uGlyphFlash,
        uGlyphAtlas: { value: glyphAtlas },
      };

      const sheetMat = new THREE.ShaderMaterial({
        uniforms: { ...baseUniforms, uMobile: sharedMobile },
        vertexShader: sheetVertexShader,
        fragmentShader: SHEET_FRAGMENT_SHADER,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        depthTest: false,
        side: THREE.DoubleSide,
      });
      const sheetMesh = new THREE.Mesh(sheetGeo!, sheetMat);
      sheetMesh.frustumCulled = false;
      sheetMesh.renderOrder = 10;
      scene.add(sheetMesh);

      const filamentMat = new THREE.ShaderMaterial({
        uniforms: {
          ...baseUniforms,
          uScrollY: sharedScrollY,
          uDocHeight: sharedDocHeight,
          uTextMask: sharedTextMask,
          uTextMaskReady: sharedTextMaskReady,
          uMobile: sharedMobile,
          uFlowTime,
          uGlobalGain: { value: !mobile ? 0.30 : 0.20 },
        },
        vertexShader: filamentVertexShader,
        fragmentShader: FILAMENT_FRAGMENT_SHADER,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        depthTest: false,
        side: THREE.DoubleSide,
      });
      const filamentMesh = new THREE.Mesh(filamentPack!.geo, filamentMat);
      filamentMesh.frustumCulled = false;
      filamentMesh.renderOrder = 15;
      scene.add(filamentMesh);

      const motePack = createMoteInstancedGeometry(
        cfg.mode,
        sIdx + 1,
        mobile,
        filamentPack!.principalVs,
        filamentPack!.weakVs,
      );
      const moteMat = new THREE.ShaderMaterial({
        uniforms: {
          ...baseUniforms,
          uMobile: sharedMobile,
          uFlowTime,
          uDirectWeight,
          uSpanArcLen,
        },
        vertexShader: moteVertexShader,
        fragmentShader: MOTE_FRAGMENT_SHADER,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        depthTest: false,
        side: THREE.DoubleSide,
      });
      const moteMesh = new THREE.Mesh(motePack.geo, moteMat);
      moteMesh.frustumCulled = false;
      moteMesh.renderOrder = 20;
      scene.add(moteMesh);

      spans.push({
        index: cfg.index,
        mode: cfg.mode,
        mirror: cfg.mirror,
        personality: cfg.personality,
        rowStart,
        dyn: createSpanDynamics(physN, physLanes),
        filamentMesh,
        sheetMesh,
        moteMesh,
        motePack,
        flowTime: 0,
        directWeight: 0,
        glyphFlash: 0,
        y0: 0,
        h: 260,
      });
    });
  }

  buildTierResources(widthInit, heightInit, currentMobileTier);

  // ============================================================================
  // 布局测量 + 静止弧长缓存 + 逐行胶囊文字保护纹理重建
  // ============================================================================
  let layout: LayoutSnapshot = {
    contentLeft: 0,
    frameWidth: Math.min(widthInit * 0.92, 1600),
    isMobile: currentMobileTier,
    docHeight: Math.max(heightInit, document.documentElement.scrollHeight),
    anchors: [],
    anchorArcs: [],
    footerTopDocY: 99999,
    endMarkerDocY: 1800,
    lineCapsules: [],
  };

  function buildRestSurface() {
    let globalArc = 0;
    const anchorArcs: number[] = new Array(totalArticleCount + 1).fill(0);

    for (const sp of spans) {
      const dyn = sp.dyn;
      const n = dyn.n;
      dyn.arcStart = globalArc;
      let acc = 0;

      for (let i = 0; i < n; i++) {
        const t = i / (n - 1);
        const [cx, cy] = evalBaseBezier(
          t,
          0,
          sp.mode,
          sp.mirror,
          sp.index + 1,
          layout.isMobile,
          layout.contentLeft,
          layout.frameWidth,
          sp.y0,
          sp.h,
        );
        dyn.restX[i] = cx;
        dyn.restY[i] = cy;

        // 估算该处光束自然半宽（保留原构图的非对称扇形张合）
        const [pxPos, pyPos] = evalBaseBezier(
          t,
          1,
          sp.mode,
          sp.mirror,
          sp.index + 1,
          layout.isMobile,
          layout.contentLeft,
          layout.frameWidth,
          sp.y0,
          sp.h,
        );
        const [pxNeg, pyNeg] = evalBaseBezier(
          t,
          -1,
          sp.mode,
          sp.mirror,
          sp.index + 1,
          layout.isMobile,
          layout.contentLeft,
          layout.frameWidth,
          sp.y0,
          sp.h,
        );
        const halfW = 0.5 * Math.hypot(pxPos - pxNeg, pyPos - pyNeg);
        dyn.restHalfW[i] = halfW;

        if (i > 0) {
          acc += Math.hypot(cx - dyn.restX[i - 1], cy - dyn.restY[i - 1]);
        }
        dyn.restArc[i] = acc;
      }

      // 计算切向与屏幕法向
      for (let i = 0; i < n; i++) {
        const i0 = Math.max(0, i - 1);
        const i1 = Math.min(n - 1, i + 1);
        const dx = dyn.restX[i1] - dyn.restX[i0];
        const dy = dyn.restY[i1] - dyn.restY[i0];
        const len = Math.hypot(dx, dy) || 1;
        const tx = dx / len;
        const ty = dy / len;
        dyn.restTx[i] = tx;
        dyn.restTy[i] = ty;
        dyn.restNx[i] = -ty;
        dyn.restNy[i] = tx;
      }

      dyn.length = Math.max(1, acc);
      sp.moteMesh.material.uniforms.uSpanArcLen.value = dyn.length;
      globalArc += dyn.length;

      // 记录每枚文章锚点及尾线句点的全局弧长位置
      if (sp.mode === 1) {
        anchorArcs[0] = globalArc;
      } else if (sp.mode === 0 && sp.index + 1 < totalArticleCount) {
        anchorArcs[sp.index + 1] = globalArc;
      } else if (sp.mode === 2) {
        anchorArcs[totalArticleCount] = globalArc;
      }
    }

    layout.anchorArcs = anchorArcs;
  }

  function measureLayout() {
    const vw = Math.max(1, container.clientWidth || window.innerWidth);
    const vh = Math.max(1, container.clientHeight || window.innerHeight);
    const scrollY = window.scrollY;
    const isMobile = vw < 900;
    const docHeight = Math.max(vh, document.documentElement.scrollHeight);
    const fRect = frameEl.getBoundingClientRect();
    const contentLeft = fRect.left;
    const frameWidth = Math.max(280, fRect.width);

    const anchors: Array<{ x: number; y: number }> = [];
    const articleBounds: Array<{ top: number; bottom: number }> = [];
    const maskElements: Array<{ el: HTMLElement; feather: number }> = [];

    if (masthead) {
      maskElements.push({ el: masthead, feather: isMobile ? 22 : 48 });
    }

    articles.forEach((art, idx) => {
      const box = art.querySelector<HTMLElement>('[data-binding-box]') ?? art;
      const br = box.getBoundingClientRect();
      const docTop = br.top + scrollY;
      const docBottom = br.bottom + scrollY;
      const docCy = docTop + br.height * 0.5;
      articleBounds.push({ top: docTop, bottom: docBottom });

      // 移动端针尖落在每篇文章上缘留白处（左右交替微星点），桌面端锁定 42.2%/57.8% 装订中轴
      const anchorRatioX = isMobile ? (idx % 2 === 0 ? 0.06 : 0.94) : idx % 2 === 0 ? 0.422 : 0.578;
      anchors.push({
        x: contentLeft + frameWidth * anchorRatioX,
        y: isMobile ? docTop - 16 : docCy,
      });

      const titleEl = box.querySelector<HTMLElement>('.binding-title');
      const metaEl = box.querySelector<HTMLElement>('.binding-meta');
      const deckEl = box.querySelector<HTMLElement>('.binding-deck');
      if (titleEl) maskElements.push({ el: titleEl, feather: isMobile ? 24 : 58 });
      if (metaEl) maskElements.push({ el: metaEl, feather: isMobile ? 18 : 36 });
      if (deckEl) maskElements.push({ el: deckEl, feather: isMobile ? 20 : 40 });
    });

    const mastheadBottomDocY = masthead ? masthead.getBoundingClientRect().bottom + scrollY : 160;
    const lastAnchorY = anchors[anchors.length - 1]?.y ?? 1400;
    const lastArticleBottomDocY = articleBounds[articleBounds.length - 1]?.bottom ?? lastAnchorY + 80;
    const endRect = endMarker?.getBoundingClientRect();
    const endMarkerDocY = endRect ? endRect.top + scrollY - 14 : lastArticleBottomDocY + 110;
    if (endMarker) {
      maskElements.push({ el: endMarker, feather: isMobile ? 20 : 34 });
    }

    const footerEl = document.querySelector<HTMLElement>('footer');
    const footerTopDocY = footerEl ? footerEl.getBoundingClientRect().top + scrollY : endMarkerDocY + 140;

    const lineCapsules = collectTextLineCapsules(maskElements, scrollY);
    renderTextMaskCanvas(maskCanvas, lineCapsules, vw, docHeight);
    textMaskTex.needsUpdate = true;
    sharedTextMaskReady.value = 1.0;

    layout = {
      contentLeft,
      frameWidth,
      isMobile,
      docHeight,
      anchors,
      anchorArcs: layout.anchorArcs,
      footerTopDocY,
      endMarkerDocY,
      lineCapsules,
    };

    sharedViewport.value.set(vw, vh);
    sharedDocHeight.value = docHeight;
    if (protectionPass) {
      protectionPass.uniforms.uViewport.value.set(vw, vh);
      protectionPass.uniforms.uDocHeight.value = docHeight;
      protectionPass.uniforms.uTextMaskReady.value = 1.0;
    }

    const avgH =
      anchors.length >= 2 ? Math.max(180, anchors[1].y - anchors[0].y) : Math.max(220, vh * 0.27);

    for (const sp of spans) {
      if (isMobile) {
        // 移动端：每一段轻羽严格嵌入“两篇文章之间的净空缝隙”，绝不穿越任何标题或摘要
        if (sp.mode === 1) {
          const firstTop = articleBounds[0]?.top ?? 240;
          const gapTop = Math.min(firstTop - 52, mastheadBottomDocY + 4);
          sp.y0 = gapTop;
          sp.h = Math.max(44, firstTop - 8 - gapTop);
        } else if (sp.mode === 2) {
          const yStart = lastArticleBottomDocY + 12;
          sp.y0 = yStart;
          sp.h = Math.max(64, endMarkerDocY - yStart);
        } else {
          const prevBot = articleBounds[sp.index]?.bottom ?? 260 + sp.index * 210;
          const nextTop = articleBounds[sp.index + 1]?.top ?? prevBot + 64;
          const gapH = Math.max(40, nextTop - prevBot - 8);
          sp.y0 = prevBot + 4;
          sp.h = gapH;
        }
      } else if (sp.mode === 1) {
        sp.y0 = (anchors[0]?.y ?? 295) - avgH;
        sp.h = avgH;
      } else if (sp.mode === 2) {
        const yStart = anchors[anchors.length - 1]?.y ?? 1400;
        sp.y0 = yStart;
        sp.h = Math.max(120, endMarkerDocY - yStart);
      } else {
        const a0 = anchors[sp.index];
        const a1 = anchors[sp.index + 1];
        sp.y0 = a0?.y ?? 295 + sp.index * avgH;
        sp.h = Math.max(140, (a1?.y ?? sp.y0 + avgH) - sp.y0);
      }
    }

    buildRestSurface();
  }

  measureLayout();

  if ('fonts' in document) {
    document.fonts.ready.then(() => {
      if (disposed) return;
      const fresh = createGlyphAtlasTexture();
      glyphAtlas.image = fresh.image;
      glyphAtlas.needsUpdate = true;
      fresh.dispose();
      measureLayout();
    });
  }

  // ============================================================================
  // 交互动力学状态：指针速度/拨弦/空白抓取 + 滚动二阶弹簧 + 独立眼位弹簧 + 波池
  // ============================================================================
  let hoveredIdx: number | null = null;
  let focusedIdx: number | null = null;
  let activeIdx = 0;
  let prevDirectIdx: number | null = null;
  const nodeTriggerCooldown = new Float32Array(totalArticleCount).fill(-99);
  const pendingNodeWaveTime = new Float32Array(totalArticleCount).fill(-1);

  const focusWeights = new Float32Array(totalArticleCount);
  focusWeights[0] = 1;

  // 指针与速度追踪（~35ms 平滑，限幅 2200 CSS px/s）
  let ptrInitialized = false;
  let ptrActive = false;
  let ptrX = widthInit * 0.5;
  let ptrY = heightInit * 0.5;
  let prevPtrX = ptrX;
  let prevPtrY = ptrY;
  let ptrVelX = 0;
  let ptrVelY = 0;
  let targetNormX = 0;
  let targetNormY = 0;
  let lastInputAt = 0;

  // 空白抓取与点击区分（拖动 >6px 视为抓取拨弦，不触发点击爆发）
  let downPointerId: number | null = null;
  let downX = 0;
  let downY = 0;
  let downMoved = false;
  let grabSpanIdx = -1;
  let grabNodeIdx = -1;
  let grabLaneIdx = -1;
  let grabStartX = 0;
  let grabStartY = 0;

  // 独立二阶滚动弹簧（a = 82*(target-x) - 11*v）
  let lastScrollY = window.scrollY;
  let scrollVelocity = 0;
  let scrollSpringX = 0;
  let scrollSpringV = 0;

  // 独立轻弹簧眼位视差（k=38, c=10，桌面最大 ±22px / ±12px）
  let eyeX = 0;
  let eyeY = 0;
  let eyeVx = 0;
  let eyeVy = 0;

  // 开场接力编舞（仅顶部首次进入且非 reduced-motion 时执行 1450ms 视觉接力）
  const runEntryChoreography = !reducedMotion && window.scrollY < 40;
  let entryElapsed = runEntryChoreography ? 0 : 10;
  let entryWaveFired = !runEntryChoreography;
  let firstFrameNotified = false;

  let rafId = 0;
  let elapsed = 0;
  let lastNow = performance.now();
  let lastCommitNow = lastNow;
  let mobileFrameAccum = 0;
  let slowDurationSec = 0;
  let physAccum = 0;
  let pluckWaveCooldown = 0;

  function emitWave(
    x: number,
    docY: number,
    s0: number,
    amp: number,
    dir: number,
    kind: number,
  ) {
    const slot = waves[waveWriteCursor];
    waveWriteCursor = (waveWriteCursor + 1) % waves.length;
    slot.active = true;
    slot.x = x;
    slot.docY = docY;
    slot.s0 = s0;
    slot.born = elapsed;
    slot.amp = amp;
    slot.dir = dir;
    slot.kind = kind;
    slot.hitPinsMask = 0;
  }

  /** 在可见物理投影曲面中查找距离屏幕点最近的节点与全局弧长 */
  function findNearestSurfaceNode(screenX: number, screenY: number) {
    let bestSpanIdx = -1;
    let bestNode = 0;
    let bestLane = 0;
    let bestD2 = Infinity;
    let bestArc = layout.anchorArcs[0] ?? 0;

    for (let sIdx = 0; sIdx < spans.length; sIdx++) {
      const sp = spans[sIdx];
      if (!sp.filamentMesh.visible) continue;
      const dyn = sp.dyn;
      const midLane = Math.floor(dyn.lanes / 2);
      for (let i = 1; i < dyn.n - 1; i++) {
        for (let l = 0; l < dyn.lanes; l++) {
          const pIdx = i * dyn.lanes + l;
          const dx = dyn.projX[pIdx] - screenX;
          const dy = dyn.projY[pIdx] - screenY;
          const d2 = dx * dx + dy * dy;
          if (d2 < bestD2) {
            bestD2 = d2;
            bestSpanIdx = sIdx;
            bestNode = i;
            bestLane = l;
            bestArc = dyn.arcStart + dyn.restArc[i];
          }
        }
      }
      // 防止首帧未投影时的保底
      if (bestSpanIdx === -1 && dyn.n > 2) {
        const idx = Math.floor(dyn.n * 0.5);
        bestSpanIdx = sIdx;
        bestNode = idx;
        bestLane = midLane;
        bestArc = dyn.arcStart + dyn.restArc[idx];
      }
    }

    return { spanIdx: bestSpanIdx, nodeIdx: bestNode, laneIdx: bestLane, dist: Math.sqrt(bestD2), arc: bestArc };
  }

  /** 对单个点击触发完整三层物理冲击（局部深陷 + 近尘爆散 + 空间折射 + 双向银弦传导） */
  function triggerClickImpact(screenX: number, screenY: number) {
    const scrollY = window.scrollY;
    const hit = findNearestSurfaceNode(screenX, screenY);

    clickCoreX = screenX;
    clickCoreDocY = screenY + scrollY;
    clickCoreAge = 0;

    emitWave(screenX, screenY + scrollY, hit.arc, 1.0, 0, 0);

    // 1) 点击处附近银丝瞬间向深处压陷约 30px（由速度注入实现先下陷再回弹）
    for (const sp of spans) {
      if (!sp.filamentMesh.visible) continue;
      const dyn = sp.dyn;
      for (let i = 1; i < dyn.n - 1; i++) {
        for (let l = 0; l < dyn.lanes; l++) {
          const pIdx = i * dyn.lanes + l;
          const dx = dyn.projX[pIdx] - screenX;
          const dy = dyn.projY[pIdx] - screenY;
          const r2 = dx * dx + dy * dy;
          if (r2 > 220 * 220) continue;
          const g = Math.exp(-r2 / (2 * 92 * 92));
          const o = pIdx * 3;
          // 压向深处并带一点径向弹开
          dyn.v[o + 2] -= (currentMobileTier ? 160 : 380) * g;
          const r = Math.sqrt(r2) || 1;
          const push = (currentMobileTier ? 45 : 110) * g;
          const lat = (dx / r) * dyn.restNx[i] + (dy / r) * dyn.restNy[i];
          const lon = (dx / r) * dyn.restTx[i] + (dy / r) * dyn.restTy[i];
          dyn.v[o] += lat * push;
          dyn.v[o + 1] += lon * push * 0.5;
        }
      }
    }

    // 2) 近景多色星尘获得 100–240 px/s 径向爆发初速度
    const activeDust = currentMobileTier ? MOBILE_DUST_COUNT : DUST_COUNT;
    for (let i = 0; i < activeDust; i++) {
      const dp = dustParticles[i];
      const dx = dp.x - screenX;
      const dy = dp.y - screenY;
      const r = Math.hypot(dx, dy) || 1;
      const falloff = Math.exp(-(r * r) / (2 * 240 * 240));
      if (falloff < 0.02) continue;
      const burst = (100 + 140 * (1 - dp.bokeh * 0.45)) * falloff;
      dp.vx += (dx / r) * burst;
      dp.vy += (dy / r) * burst;
    }
  }

  function clearGrab() {
    downPointerId = null;
    downMoved = false;
    grabSpanIdx = -1;
    grabNodeIdx = -1;
    grabLaneIdx = -1;
  }

  // ============================================================================
  // 事件监听（被动全局输入，严格放行链接/导航/搜索/滚动/文字选择）
  // ============================================================================
  const onPointerMove = (e: PointerEvent) => {
    if (e.pointerType === 'touch' || currentMobileTier) return;
    lastInputAt = elapsed;
    const nx = e.clientX;
    const ny = e.clientY;
    if (!ptrInitialized) {
      ptrInitialized = true;
      ptrX = prevPtrX = nx;
      ptrY = prevPtrY = ny;
    } else {
      ptrX = nx;
      ptrY = ny;
    }
    ptrActive = true;
    targetNormX = (nx / Math.max(1, sharedViewport.value.x)) * 2 - 1;
    targetNormY = (ny / Math.max(1, sharedViewport.value.y)) * 2 - 1;

    if (downPointerId === e.pointerId && !downMoved) {
      if (Math.hypot(nx - downX, ny - downY) > 6) {
        downMoved = true;
      }
    }
  };

  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    if (isInteractiveTarget(e)) return;
    lastInputAt = elapsed;

    downPointerId = e.pointerId;
    downX = e.clientX;
    downY = e.clientY;
    downMoved = false;

    if (e.pointerType !== 'touch' && !currentMobileTier) {
      ptrX = prevPtrX = e.clientX;
      ptrY = prevPtrY = e.clientY;
      ptrInitialized = true;
      ptrActive = true;

      // 空白处按下若靠近主脊 100px 以内，启动抓取约束
      const hit = findNearestSurfaceNode(e.clientX, e.clientY);
      if (hit.spanIdx >= 0 && hit.dist <= 100) {
        grabSpanIdx = hit.spanIdx;
        grabNodeIdx = hit.nodeIdx;
        grabLaneIdx = hit.laneIdx;
        grabStartX = e.clientX;
        grabStartY = e.clientY;
      }
    }
  };

  const onPointerUp = (e: PointerEvent) => {
    if (downPointerId !== e.pointerId) return;
    const moved = downMoved || Math.hypot(e.clientX - downX, e.clientY - downY) > 6;
    const wasGrabbing = grabSpanIdx >= 0 && moved;
    clearGrab();

    // 非拖动且未点在交互元素上：触发完整点击戏剧性三层冲击波
    if (!moved && !isInteractiveTarget(e)) {
      triggerClickImpact(e.clientX, e.clientY);
    } else if (wasGrabbing) {
      // 松手弹射：在释放处额外发一道轻微弹性张力波
      const hit = findNearestSurfaceNode(e.clientX, e.clientY);
      emitWave(e.clientX, e.clientY + window.scrollY, hit.arc, 0.55, 0, 1);
    }
  };

  const onPointerLeave = () => {
    ptrActive = false;
    targetNormX = 0;
    targetNormY = 0;
    clearGrab();
  };

  const onBlur = () => {
    ptrActive = false;
    ptrVelX = 0;
    ptrVelY = 0;
    clearGrab();
  };

  // ============================================================================
  // 分档慢帧降级（保留六条主脊、核心拨弦、传导波与文字保护）
  // ============================================================================
  function applyNextDegradeStep() {
    if (degradeTier >= 5) return;
    degradeTier++;
    if (degradeTier === 1) {
      allowMeteor = false;
      allowBokeh = false;
      uMeteorAlpha.value = 0;
    } else if (degradeTier === 2) {
      sharedEnableRing.value = 0.0;
      sharedEnableGlint.value = 0.0;
      for (const sp of spans) {
        sp.motePack.geo.instanceCount = sp.motePack.needleCount + Math.ceil(sp.motePack.moteCount * 0.5);
      }
    } else if (degradeTier === 3 && bloomPass) {
      bloomPass.enabled = false;
    } else if (degradeTier === 4 && filamentPack) {
      filamentPack.geo.instanceCount = Math.min(filamentPack.fullCount, currentMobileTier ? 40 : 88);
    } else if (degradeTier === 5) {
      dprPenalty = 0.25;
      const w = sharedViewport.value.x;
      const h = sharedViewport.value.y;
      pixelRatio = calcPixelRatio(w, h, currentMobileTier);
      sharedPixelRatio.value = pixelRatio;
      renderer.setPixelRatio(pixelRatio);
      composer?.setPixelRatio(pixelRatio);
    }
  }

  const onResize = () => {
    const w = Math.max(1, container.clientWidth || window.innerWidth);
    const h = Math.max(1, container.clientHeight || window.innerHeight);
    const mobile = w < 900;
    if (mobile !== currentMobileTier) {
      buildTierResources(w, h, mobile);
      initDustParticles(w, h);
      measureLayout();
      return;
    }
    pixelRatio = calcPixelRatio(w, h, mobile);
    sharedPixelRatio.value = pixelRatio;
    renderer.setPixelRatio(pixelRatio);
    renderer.setSize(w, h);
    composer?.setPixelRatio(pixelRatio);
    composer?.setSize(w, h);
    if (bloomPass) {
      bloomPass.setSize(Math.max(1, Math.round(w * 0.5)), Math.max(1, Math.round(h * 0.5)));
    }
    measureLayout();
  };

  const onContextLost = (e: Event) => {
    e.preventDefault();
    cancelAnimationFrame(rafId);
    onFallback?.();
  };

  const onVisibility = () => {
    if (document.hidden) {
      cancelAnimationFrame(rafId);
      clearGrab();
    } else if (!disposed) {
      lastNow = performance.now();
      lastCommitNow = lastNow;
      ptrVelX = 0;
      ptrVelY = 0;
      physAccum = 0;
      rafId = requestAnimationFrame(animate);
    }
  };

  const onReducedMotionChange = (e: MediaQueryListEvent) => {
    reducedMotion = e.matches;
    if (reducedMotion) {
      cancelAnimationFrame(rafId);
      onFallback?.();
    }
  };

  const ro = new ResizeObserver(onResize);
  ro.observe(container);
  ro.observe(frameEl);
  window.addEventListener('resize', onResize);
  window.addEventListener('pointermove', onPointerMove, { passive: true });
  window.addEventListener('pointerdown', onPointerDown, { passive: true });
  window.addEventListener('pointerup', onPointerUp, { passive: true });
  window.addEventListener('pointercancel', clearGrab, { passive: true });
  window.addEventListener('blur', onBlur);
  document.documentElement.addEventListener('pointerleave', onPointerLeave);
  document.addEventListener('visibilitychange', onVisibility);
  reducedMotionQuery.addEventListener('change', onReducedMotionChange);
  renderer.domElement.addEventListener('webglcontextlost', onContextLost, false);

  // ============================================================================
  // 核心物理步进：阻尼波动方程 + 指针引力/拨弦/抓取 + 滚动与眼位二阶弹簧
  // ============================================================================
  function stepDynamics(dt: number) {
    const mobile = currentMobileTier;
    const h = mobile ? 1 / 60 : 1 / 120;
    const maxSteps = mobile ? 3 : 5;
    physAccum = Math.min(physAccum + dt, h * maxSteps);

    // 滚动目标与速度平滑
    const targetScroll = clamp(scrollVelocity / 1500, -1, 1);
    const targetEyeX = mobile ? 0 : targetNormX * 22;
    const targetEyeY = mobile ? 0 : targetNormY * 12;

    const ks = mobile ? 288 : 1150;
    const kv = 95;
    const kRest = 62;
    const cDamp = 7.8;

    const latLim = mobile ? 16 : 52;
    const lonLim = mobile ? 10 : 24;
    const zLim = mobile ? 28 : 90;

    // 预先对可见段计算指针引力/拨弦与抓取外力（本帧所有子步共享平滑外力）
    for (let sIdx = 0; sIdx < spans.length; sIdx++) {
      const sp = spans[sIdx];
      const dyn = sp.dyn;
      dyn.force.fill(0);
      if (!sp.filamentMesh.visible) continue;

      const n = dyn.n;
      const lanes = dyn.lanes;

      // 1) 桌面端：慢慢靠近是引力吸附，快速横扫是弹性拨弦
      if (!mobile && ptrActive) {
        const ptrSpeed = Math.hypot(ptrVelX, ptrVelY);
        for (let i = 1; i < n - 1; i++) {
          const nx = dyn.restNx[i];
          const ny = dyn.restNy[i];
          const tx = dyn.restTx[i];
          const ty = dyn.restTy[i];
          const vn = ptrVelX * nx + ptrVelY * ny;
          const vt = ptrVelX * tx + ptrVelY * ty;

          for (let l = 0; l < lanes; l++) {
            const pIdx = i * lanes + l;
            const px = dyn.projX[pIdx];
            const py = dyn.projY[pIdx];
            const seg = distSqPointToSegment(px, py, prevPtrX, prevPtrY, ptrX, ptrY);
            if (seg.d2 > 220 * 220) continue;

            const g = Math.exp(-seg.d2 / (2 * 82 * 82));
            // 0.6–1.0 横向轨差异化权重，让纤维各自错落剪切而非橡胶板平移
            const laneWeight = 0.6 + 0.4 * Math.sin(((l + 0.5) / lanes) * Math.PI);

            const dxToPtr = seg.cx - px;
            const dyToPtr = seg.cy - py;
            const nearN = clamp(dxToPtr * nx + dyToPtr * ny, -20, 20);
            const fNear = 72 * g * nearN * laneWeight;
            const fPluckN = 11 * g * clamp(vn, -1500, 1500) * laneWeight;
            const fPluckT = 3.2 * g * clamp(vt, -1200, 1200) * laneWeight;
            const fDepth = 0.35 * fPluckN;

            const o = pIdx * 3;
            dyn.force[o] += fNear + fPluckN;
            dyn.force[o + 1] += fPluckT;
            dyn.force[o + 2] += fDepth;

            // 快速横扫触发一道真实张力传导波沿银弦跑远
            if (ptrSpeed > 520 && g > 0.55 && pluckWaveCooldown <= 0) {
              pluckWaveCooldown = 0.24;
              emitWave(px, py + window.scrollY, dyn.arcStart + dyn.restArc[i], clamp(ptrSpeed / 1900, 0.28, 0.72), 0, 1);
            }
          }
        }
      }

      // 2) 空白处按住抓取：建立临时弹性抓取约束，松手即释放弹射
      if (!mobile && grabSpanIdx === sIdx && grabNodeIdx > 0 && grabNodeIdx < n - 1) {
        const pullX = ptrX - grabStartX;
        const pullY = ptrY - grabStartY;
        const pullLen = Math.hypot(pullX, pullY);
        const clampedLen = Math.min(48, pullLen);
        const scale = pullLen > 1e-3 ? clampedLen / pullLen : 0;
        const gx = pullX * scale;
        const gy = pullY * scale;

        for (let di = -3; di <= 3; di++) {
          const ni = grabNodeIdx + di;
          if (ni <= 0 || ni >= n - 1) continue;
          const wLong = Math.exp(-(di * di) / 4.5);
          const nx = dyn.restNx[ni];
          const ny = dyn.restNy[ni];
          const tx = dyn.restTx[ni];
          const ty = dyn.restTy[ni];
          const tLat = gx * nx + gy * ny;
          const tLon = gx * tx + gy * ty;

          for (let l = 0; l < lanes; l++) {
            const wLane = Math.exp(-((l - grabLaneIdx) ** 2) / 3.2);
            const w = wLong * wLane;
            const o = (ni * lanes + l) * 3;
            dyn.force[o] += w * (210 * (tLat - dyn.d[o]) - 18 * dyn.v[o]);
            dyn.force[o + 1] += w * (180 * (tLon - dyn.d[o + 1]) - 16 * dyn.v[o + 1]);
            dyn.force[o + 2] += w * (-18 * Math.min(1, clampedLen / 48) - dyn.d[o + 2]) * 3.0;
          }
        }
      }
    }

    // 固定步长半隐式 Euler 积分
    while (physAccum >= h) {
      physAccum -= h;

      // 滚动二阶弹簧（a = 82*(target - x) - 11*v）
      const scrollAcc = 82 * (targetScroll - scrollSpringX) - 11 * scrollSpringV;
      scrollSpringV += scrollAcc * h;
      scrollSpringX += scrollSpringV * h;

      // 眼位独立轻弹簧（k=38, c=10）
      const eyeAx = 38 * (targetEyeX - eyeX) - 10 * eyeVx;
      const eyeAy = 38 * (targetEyeY - eyeY) - 10 * eyeVy;
      eyeVx += eyeAx * h;
      eyeVy += eyeAy * h;
      eyeX += eyeVx * h;
      eyeY += eyeVy * h;

      // 各可见段阻尼波动方程（两遍求解：先算全节点加速度，再统一更新速度与位移）
      for (const sp of spans) {
        if (!sp.filamentMesh.visible) continue;
        const dyn = sp.dyn;
        const n = dyn.n;
        const lanes = dyn.lanes;
        const d = dyn.d;
        const v = dyn.v;
        const force = dyn.force;
        const accel = dyn.accel;

        for (let i = 1; i < n - 1; i++) {
          for (let l = 0; l < lanes; l++) {
            const idx = (i * lanes + l) * 3;
            const prevS = ((i - 1) * lanes + l) * 3;
            const nextS = ((i + 1) * lanes + l) * 3;
            const prevL = (i * lanes + Math.max(0, l - 1)) * 3;
            const nextL = (i * lanes + Math.min(lanes - 1, l + 1)) * 3;

            for (let c = 0; c < 3; c++) {
              const dc = d[idx + c];
              const vc = v[idx + c];
              const ls = d[prevS + c] - 2 * dc + d[nextS + c];
              const lv = d[prevL + c] - 2 * dc + d[nextL + c];
              accel[idx + c] = ks * ls + kv * lv - kRest * dc - cDamp * vc + force[idx + c];
            }
          }
        }

        for (let i = 1; i < n - 1; i++) {
          for (let l = 0; l < lanes; l++) {
            const idx = (i * lanes + l) * 3;
            v[idx] += accel[idx] * h;
            v[idx + 1] += accel[idx + 1] * h;
            v[idx + 2] += accel[idx + 2] * h;

            d[idx] = softClamp(d[idx] + v[idx] * h, latLim);
            d[idx + 1] = softClamp(d[idx + 1] + v[idx + 1] * h, lonLim);
            d[idx + 2] = softClamp(d[idx + 2] + v[idx + 2] * h, zLim);
          }
        }
      }
    }
  }

  // ============================================================================
  // 事件波推进 + 针尖跨段唤醒检测
  // ============================================================================
  function updateWaves(scrollY: number) {
    const waveUniforms = sharedWavesUniform.value;

    for (let wi = 0; wi < waves.length; wi++) {
      const wv = waves[wi];
      if (!wv.active) {
        waveUniforms[wi].set(-9999, -9999, 99, 0);
        continue;
      }
      const age = elapsed - wv.born;
      const maxAge = wv.kind === 0 ? 3.8 : 2.6;
      if (age < 0 || age > maxAge) {
        wv.active = false;
        waveUniforms[wi].set(-9999, -9999, 99, 0);
        continue;
      }

      // 仅点击事件（kind=0）同步到星空空间折射 Uniform
      if (wv.kind === 0 && age < 1.35) {
        waveUniforms[wi].set(wv.x, wv.docY - scrollY, age, wv.amp);
      } else {
        waveUniforms[wi].set(-9999, -9999, 99, 0);
      }

      // 检测银弦传导波前（980 px/s）是否刚刚跨过某枚装订针尖
      const frontDist = 980 * age;
      for (let p = 0; p < layout.anchorArcs.length; p++) {
        const bit = 1 << p;
        if (wv.hitPinsMask & bit) continue;
        const deltaS = layout.anchorArcs[p] - wv.s0;
        if (wv.dir > 0 && deltaS < -10) continue;
        if (wv.dir < 0 && deltaS > 10) continue;
        const distS = Math.abs(deltaS);
        // 跳过出发点自身过近处（避免刚发射立即重复触发）
        if (distS < 24 && wv.kind !== 0) {
          wv.hitPinsMask |= bit;
          continue;
        }
        if (frontDist >= distS && frontDist - distS < 180) {
          wv.hitPinsMask |= bit;
          pinBurstAge[p] = 0;
          if (p < totalArticleCount) {
            onPinPulse?.(p);
          }
        }
      }
    }
  }

  /** 计算指定全局弧长 s 处的叠加银弦张力波能量（含 95ms / 24% 回声） */
  function evalArcWaveEnergy(s: number): number {
    let total = 0;
    for (let wi = 0; wi < waves.length; wi++) {
      const wv = waves[wi];
      if (!wv.active) continue;
      const age = elapsed - wv.born;
      if (age < 0) continue;
      const deltaS = s - wv.s0;
      if (wv.dir > 0 && deltaS < -40) continue;
      if (wv.dir < 0 && deltaS > 40) continue;
      const absD = Math.abs(deltaS);

      const q1 = (absD - 980 * age) / 64;
      let h = Math.exp(-q1 * q1) * Math.exp(-0.38 * age);

      // 点击事件附带 95ms 延迟、24% 强度的细回声
      if (wv.kind === 0 && age > 0.095) {
        const ageEcho = age - 0.095;
        const q2 = (absD - 980 * ageEcho) / 56;
        h += 0.24 * Math.exp(-q2 * q2) * Math.exp(-0.46 * ageEcho);
      }
      total += h * wv.amp;
    }
    return Math.min(1.65, total);
  }

  // ============================================================================
  // 构建并上传可见段动态三维曲面纹理 + 同步更新投影命中缓存
  // ============================================================================
  function updateAndUploadSurfaces(scrollY: number) {
    const vw = sharedViewport.value.x;
    const vh = sharedViewport.value.y;
    const f = clamp(vh * 1.55, 950, 1900);
    const eyeCx = vw * 0.5 + eyeX;
    const eyeCy = vh * 0.5 + eyeY;
    const mobile = currentMobileTier;
    const mobileScale = mobile ? 0.42 : 1.0;

    // 自主缓慢整束翻面相位（每 20–35s 一次，持续 2.4–3.6s）
    let autoTurnTheta = 0;
    if (autoTurnAge < autoTurnDuration) {
      const u = autoTurnAge / autoTurnDuration;
      autoTurnTheta = Math.sin(Math.PI * u) * Math.sin(Math.PI * u) * 0.92;
    }

    for (const sp of spans) {
      if (!sp.filamentMesh.visible) continue;
      const dyn = sp.dyn;
      const n = dyn.n;
      const lanes = dyn.lanes;
      const foldSeed = (sp.index + 1) * 0.65;
      const twistScale = sp.mode === 2 ? 0.42 : 1.0;
      const parallelCalm = sp.personality === 2 ? 0.52 : 1.0;

      // 双频有机呼吸宽度变化 ±3% + 悬停展开
      const bio = 0.65 * Math.sin(0.82 * elapsed + foldSeed) + 0.35 * Math.sin(0.47 * elapsed + 1.2 + foldSeed);
      const spanFocusExpand = sp.filamentMesh.material.uniforms.uFocusWeight.value * 0.06;

      for (let i = 0; i < n; i++) {
        const t = i / (n - 1);
        const sArc = dyn.arcStart + dyn.restArc[i];
        const sinPiT = Math.sin(Math.PI * t);
        const E = sinPiT * sinPiT;

        // 开场接力释放曲线：width = 1 - 0.52 * exp(-3.9 * tLocal) * cos(7.6 * tLocal)
        let entryWidthMul = 1.0;
        if (entryElapsed < 1.65) {
          const delay = sArc * 0.00022;
          const te = Math.max(0, entryElapsed - delay);
          entryWidthMul = 1.0 - 0.52 * Math.exp(-3.9 * te) * Math.cos(7.6 * te);
        }

        const waveE = evalArcWaveEnergy(sArc);
        const baseX = dyn.restX[i];
        const baseY = dyn.restY[i] - scrollY;
        const nx = dyn.restNx[i];
        const ny = dyn.restNy[i];
        const tx = dyn.restTx[i];
        const ty = dyn.restTy[i];

        // 局部三维横截面旋转角 θ：真实在空间中翻面，滚动弹簧驱动 +0.60rad 刀锋翻转
        const thetaRest = Math.PI * 2 * t + 0.42 * sinPiT + foldSeed;
        const theta =
          thetaRest +
          0.34 * Math.sin(0.49 * elapsed + 5.2 * t + foldSeed) +
          0.16 * Math.sin(0.83 * elapsed - 9.0 * t) +
          0.60 * scrollSpringX * mobileScale +
          0.24 * waveE +
          autoTurnTheta * Math.sin(Math.PI * t);

        const cosTheta = Math.cos(theta);
        const sinTheta = Math.sin(theta);

        // 中轴缓慢纵深起伏（55–95px）+ 滚动弹簧深度压缩（~65px）+ 纵向拖曳（~24px）
        const spineDepth =
          E *
          (72 * Math.sin(Math.PI * 2 * t + 0.31 * elapsed + foldSeed) +
            26 * Math.cos(Math.PI * 3 * t - 0.22 * elapsed) -
            65 * scrollSpringX * mobileScale) *
          twistScale;
        const scrollDragY = 24 * scrollSpringX * E * mobileScale;

        // 截面总半宽（受开场释放、双频呼吸、悬停展开与传导波 +8% 瞬时张开调制）
        const halfW =
          dyn.restHalfW[i] *
          entryWidthMul *
          (1 + 0.03 * bio + spanFocusExpand + 0.08 * Math.min(1, waveE));

        // 对点击空间折射波计算当前节点附近的径向推开位移
        let refractX = 0;
        let refractY = 0;
        for (let wi = 0; wi < waves.length; wi++) {
          const wv = waves[wi];
          if (!wv.active || wv.kind !== 0) continue;
          const age = elapsed - wv.born;
          if (age < 0 || age > 1.35) continue;
          const dx = baseX - wv.x;
          const dy = baseY - (wv.docY - scrollY);
          const r = Math.hypot(dx, dy);
          if (r > 1) {
            const wq = (r - 610 * age) / 42;
            const dRad = 13 * wq * Math.exp(-wq * wq) * Math.exp(-1.9 * age) * wv.amp * E;
            refractX += (dx / r) * dRad;
            refractY += (dy / r) * dRad;
          }
        }

        // 先填充 5（或 3）条物理控制轨的投影缓存（供下帧指针命中与拨弦使用）
        for (let l = 0; l < lanes; l++) {
          const vLane = -1 + (l / (lanes - 1)) * 2;
          const o = (i * lanes + l) * 3;
          const dLat = dyn.d[o];
          const dLon = dyn.d[o + 1];
          const dZ = dyn.d[o + 2];

          const ribbonLat = halfW * vLane * cosTheta;
          const ribbonZ = halfW * vLane * sinTheta * twistScale * parallelCalm * 0.72;
          const wx = baseX + nx * (ribbonLat + dLat) + tx * dLon + refractX;
          const wy = baseY + ny * (ribbonLat + dLat) + ty * dLon + scrollDragY + refractY;
          const wz = clamp(spineDepth + ribbonZ + dZ, -0.22 * f, 0.22 * f);

          const k = f / (f - wz);
          const pIdx = i * lanes + l;
          dyn.projX[pIdx] = eyeCx + (wx - eyeCx) * k;
          dyn.projY[pIdx] = eyeCy + (wy - eyeCy) * k;
        }

        // 再展开到 17（或 9）条细密纹理行，线性插值物理位移写入 DataTexture
        for (let row = 0; row < surfaceVRows; row++) {
          const vFrac = row / (surfaceVRows - 1);
          const vNorm = -1 + vFrac * 2;
          const lanePos = vFrac * (lanes - 1);
          const l0 = Math.floor(lanePos);
          const l1 = Math.min(lanes - 1, l0 + 1);
          const lf = lanePos - l0;

          const o0 = (i * lanes + l0) * 3;
          const o1 = (i * lanes + l1) * 3;
          const dLat = dyn.d[o0] + (dyn.d[o1] - dyn.d[o0]) * lf;
          const dLon = dyn.d[o0 + 1] + (dyn.d[o1 + 1] - dyn.d[o0 + 1]) * lf;
          const dZ = dyn.d[o0 + 2] + (dyn.d[o1 + 2] - dyn.d[o0 + 2]) * lf;

          // 保留原版性格 4（AI 扫盲）的微妙丝束聚拢韵律
          const vv = sp.personality === 3 ? vNorm + 0.06 * Math.sin(vNorm * Math.PI * 4) : vNorm;
          const ribbonLat = halfW * vv * cosTheta;
          const ribbonZ = halfW * vv * sinTheta * twistScale * parallelCalm * 0.72;

          // 微弱差分柔韧涟漪（在两端严格归零）
          const microLat =
            E * (3.2 * Math.sin(8.5 * t + 3.8 * vv + 0.45 * elapsed) + 1.6 * Math.sin(21.0 * t - 6.5 * vv - 0.28 * elapsed)) *
            parallelCalm *
            twistScale;

          const wx = baseX + nx * (ribbonLat + dLat + microLat) + tx * dLon + refractX;
          const wy = baseY + ny * (ribbonLat + dLat + microLat) + ty * dLon + scrollDragY + refractY;
          const wz = spineDepth + ribbonZ + dZ;

          const texOffset = ((sp.rowStart + row) * surfaceTexW + i) * 4;
          surfaceData[texOffset] = wx;
          surfaceData[texOffset + 1] = wy;
          surfaceData[texOffset + 2] = wz;
          surfaceData[texOffset + 3] = waveE;
        }
      }

      // 在 CPU 上一步计算完本段所有网格点的投影切向、焦散汇聚度与 3D 翻面 Fresnel，写入辅助纹理
      // 使 GPU 顶点着色器仅需单次读取即可完成所有计算（减少 10x+ 纹理采样）
      const dvStep = 2 / Math.max(1, surfaceVRows - 1);
      for (let row = 0; row < surfaceVRows; row++) {
        const rPrev = Math.max(0, row - 1);
        const rNext = Math.min(surfaceVRows - 1, row + 1);
        const dvSpan = Math.max(1e-4, (rNext - rPrev) * dvStep);

        for (let i = 0; i < n; i++) {
          const iPrev = Math.max(0, i - 1);
          const iNext = Math.min(n - 1, i + 1);

          const oPrev = ((sp.rowStart + row) * surfaceTexW + iPrev) * 4;
          const oNext = ((sp.rowStart + row) * surfaceTexW + iNext) * 4;
          const oDn = ((sp.rowStart + rPrev) * surfaceTexW + i) * 4;
          const oUp = ((sp.rowStart + rNext) * surfaceTexW + i) * 4;

          // 3D 世界坐标偏导与截面法线 Fresnel
          const dtX = surfaceData[oNext] - surfaceData[oPrev];
          const dtY = surfaceData[oNext + 1] - surfaceData[oPrev + 1];
          const dtZ = surfaceData[oNext + 2] - surfaceData[oPrev + 2];

          const dvX = surfaceData[oUp] - surfaceData[oDn];
          const dvY = surfaceData[oUp + 1] - surfaceData[oDn + 1];
          const dvZ = surfaceData[oUp + 2] - surfaceData[oDn + 2];

          const nx3 = dtY * dvZ - dtZ * dvY;
          const ny3 = dtZ * dvX - dtX * dvZ;
          const nz3 = dtX * dvY - dtY * dvX;
          const nLen = Math.hypot(nx3, ny3, nz3);
          const ndotv = nLen > 1e-4 ? Math.abs(nz3 / nLen) : 0.5;
          const oneMinus = Math.max(0, 1 - clamp(ndotv, 0, 1));
          const fresnel = oneMinus * oneMinus * oneMinus * oneMinus;

          // 屏幕投影切向与局部焦散汇聚度
          const kPrev = f / (f - clamp(surfaceData[oPrev + 2], -0.22 * f, 0.22 * f));
          const kNext = f / (f - clamp(surfaceData[oNext + 2], -0.22 * f, 0.22 * f));
          const pxPrev = eyeCx + (surfaceData[oPrev] - eyeCx) * kPrev;
          const pyPrev = eyeCy + (surfaceData[oPrev + 1] - eyeCy) * kPrev;
          const pxNext = eyeCx + (surfaceData[oNext] - eyeCx) * kNext;
          const pyNext = eyeCy + (surfaceData[oNext + 1] - eyeCy) * kNext;
          const stx = pxNext - pxPrev;
          const sty = pyNext - pyPrev;
          const stLen = Math.hypot(stx, sty) || 1;

          const kDn = f / (f - clamp(surfaceData[oDn + 2], -0.22 * f, 0.22 * f));
          const kUp = f / (f - clamp(surfaceData[oUp + 2], -0.22 * f, 0.22 * f));
          const pxDn = eyeCx + (surfaceData[oDn] - eyeCx) * kDn;
          const pyDn = eyeCy + (surfaceData[oDn + 1] - eyeCy) * kDn;
          const pxUp = eyeCx + (surfaceData[oUp] - eyeCx) * kUp;
          const pyUp = eyeCy + (surfaceData[oUp + 1] - eyeCy) * kUp;
          const jVal = Math.hypot(pxUp - pxDn, pyUp - pyDn) / dvSpan;
          const conc = clamp(32 / (jVal + 6.5), 0.28, 3.6);

          const auxOff = ((sp.rowStart + row) * surfaceTexW + i) * 4;
          surfaceAuxData[auxOff] = stx / stLen;
          surfaceAuxData[auxOff + 1] = sty / stLen;
          surfaceAuxData[auxOff + 2] = conc;
          surfaceAuxData[auxOff + 3] = fresnel;
        }
      }
    }

    if (surfaceTex) {
      surfaceTex.needsUpdate = true;
    }
    if (surfaceAuxTex) {
      surfaceAuxTex.needsUpdate = true;
    }
  }

  // ============================================================================
  // 近景自由物理多色星尘更新（指针涡流 + 点击散射 + 滚轮拉长 + 轨道慢漂回归）
  // ============================================================================
  function updateDust(dt: number, scrollY: number) {
    const vw = sharedViewport.value.x;
    const vh = sharedViewport.value.y;
    const activeCount = currentMobileTier ? MOBILE_DUST_COUNT : DUST_COUNT;

    for (let i = 0; i < activeCount; i++) {
      const dp = dustParticles[i];
      if (dp.bokeh > 0.5 && !allowBokeh) {
        dustAlpha[i] = 0;
        continue;
      }

      // 理想慢漂轨道位置（含滚轮高速视差与轻眼位视差）
      const orbitX =
        ((dp.homeX * vw + Math.sin(elapsed * dp.driftSpeed + dp.phase) * 24 + eyeX * (dp.bokeh ? 1.85 : 1.15)) % vw + vw) % vw;
      const orbitY =
        ((dp.homeY * vh - scrollY * dp.scrollFactor + Math.cos(elapsed * dp.driftSpeed * 0.8 + dp.phase) * 18 + eyeY * (dp.bokeh ? 1.5 : 0.95)) %
          vh +
          vh) %
        vh;

      // 1) 轻柔回轨力 + 阻尼 -2.6*v
      let dxHome = orbitX - dp.x;
      let dyHome = orbitY - dp.y;
      if (dxHome > vw * 0.5) dxHome -= vw;
      if (dxHome < -vw * 0.5) dxHome += vw;
      if (dyHome > vh * 0.5) dyHome -= vh;
      if (dyHome < -vh * 0.5) dyHome += vh;

      let ax = dxHome * 1.4 - 2.6 * dp.vx;
      let ay = dyHome * 1.4 - 2.6 * dp.vy;

      // 2) 指针涡流引力场：a += G * (150*u + 260*T*swirlSign + 0.8*ptrVel)
      if (ptrActive) {
        const toPtrX = ptrX - dp.x;
        const toPtrY = ptrY - dp.y;
        const r2 = toPtrX * toPtrX + toPtrY * toPtrY;
        if (r2 < 320 * 320) {
          const r = Math.sqrt(r2) || 1;
          const ux = toPtrX / r;
          const uy = toPtrY / r;
          const tx = -uy;
          const ty = ux;
          const g = Math.exp(-r2 / (2 * 125 * 125));
          ax += g * (150 * ux + 260 * tx * dp.swirlSign + 0.8 * ptrVelX);
          ay += g * (150 * uy + 260 * ty * dp.swirlSign + 0.8 * ptrVelY);
        }
      }

      // 3) 滚轮弹簧瞬时牵引
      ay -= scrollSpringX * (dp.bokeh ? 140 : 65);

      dp.vx += ax * dt;
      dp.vy += ay * dt;
      dp.x = ((dp.x + dp.vx * dt) % vw + vw) % vw;
      dp.y = ((dp.y + dp.vy * dt) % vh + vh) % vh;

      const edgeFade =
        clamp(dp.x / 24, 0, 1) *
        clamp((vw - dp.x) / 24, 0, 1) *
        clamp(dp.y / 24, 0, 1) *
        clamp((vh - dp.y) / 24, 0, 1);
      const speedGlow = 1 + Math.min(0.85, Math.hypot(dp.vx, dp.vy) / 280);
      const twinkle = 0.68 + 0.32 * Math.sin(elapsed * 0.9 + dp.phase);

      dustPos[i * 3] = dp.x;
      dustPos[i * 3 + 1] = dp.y;
      dustPos[i * 3 + 2] = 0;
      dustSize[i] = dp.size * (1 + Math.min(0.45, Math.abs(scrollSpringX) * 0.35));
      dustAlpha[i] = dp.baseAlpha * twinkle * speedGlow * edgeFade;
      dustBokeh[i] = dp.bokeh;
    }

    dustPosAttr.needsUpdate = true;
    dustSizeAttr.needsUpdate = true;
    dustAlphaAttr.needsUpdate = true;
    dustBokehAttr.needsUpdate = true;
  }

  // ============================================================================
  // 主循环（统一单 RAF + 单时钟）
  // ============================================================================
  function animate(now: number) {
    if (disposed) return;
    rafId = requestAnimationFrame(animate);

    const rawDt = (now - lastNow) / 1000;
    lastNow = now;

    if (currentMobileTier) {
      mobileFrameAccum += rawDt;
      if (mobileFrameAccum < 1 / 31) return;
    }

    const commitMs = now - lastCommitNow;
    lastCommitNow = now;
    const dt = Math.min(currentMobileTier ? mobileFrameAccum : rawDt, 0.05);
    mobileFrameAccum = 0;

    // 持续慢帧守卫（桌面 >18ms / 移动 >37ms 持续 2 秒依次降级）
    const budgetMs = currentMobileTier ? 37 : 18.2;
    if (firstFrameNotified && commitMs > budgetMs && commitMs < 250) {
      slowDurationSec += dt;
      if (slowDurationSec >= 2.0) {
        slowDurationSec = 0;
        applyNextDegradeStep();
      }
    } else {
      slowDurationSec = Math.max(0, slowDurationSec - dt * 0.5);
    }

    const timeScale = reducedMotion ? 0.15 : 1;
    elapsed += dt * timeScale;
    sharedTime.value = elapsed;
    pluckWaveCooldown = Math.max(0, pluckWaveCooldown - dt);

    const scrollY = window.scrollY;
    sharedScrollY.value = scrollY;
    const vw = sharedViewport.value.x;
    const vh = sharedViewport.value.y;

    // 指针速度平滑（tau ~35ms，限幅 2200 CSS px/s）
    if (dt > 0.001) {
      const rawVx = ptrActive ? (ptrX - prevPtrX) / dt : 0;
      const rawVy = ptrActive ? (ptrY - prevPtrY) / dt : 0;
      const clampedVx = clamp(rawVx, -2200, 2200);
      const clampedVy = clamp(rawVy, -2200, 2200);
      const velLerp = 1 - Math.exp(-dt / 0.035);
      ptrVelX += (clampedVx - ptrVelX) * velLerp;
      ptrVelY += (clampedVy - ptrVelY) * velLerp;
    }

    // 滚轮速度采样
    const instScrollVel = dt > 0.001 ? (scrollY - lastScrollY) / dt : 0;
    lastScrollY = scrollY;
    if (Math.abs(instScrollVel) > 15) lastInputAt = elapsed;
    scrollVelocity += (clamp(instScrollVel, -2400, 2400) - scrollVelocity) * (1 - Math.exp(-dt / 0.06));

    // 开场接力编舞：180ms 时沿导入段释放第一道穿越针尖的银白能量波并轻推近尘
    if (entryElapsed < 2.0) {
      entryElapsed += dt;
      if (!entryWaveFired && entryElapsed >= 0.16 && spans.length > 0) {
        entryWaveFired = true;
        const anc0 = layout.anchors[0];
        emitWave(anc0?.x ?? vw * 0.42, anc0?.y ?? 260, 0, 0.92, 1, 1);
        if (!currentMobileTier && anc0) {
          for (const dp of dustParticles) {
            const dx = dp.x - anc0.x;
            const dy = dp.y - (anc0.y - scrollY);
            const r = Math.hypot(dx, dy) || 1;
            const push = 95 * Math.exp(-(r * r) / (2 * 260 * 260));
            dp.vx += (dx / r) * push;
            dp.vy += (dy / r) * push;
          }
        }
      }
    }

    // 确定激活文章：键盘焦点 > 鼠标悬停 > 距离视口 48% 最近的文章
    let nearestIdx = 0;
    let nearestDist = Infinity;
    const targetY = vh * 0.48;
    for (let i = 0; i < layout.anchors.length; i++) {
      const sy = layout.anchors[i].y - scrollY;
      const dist = Math.abs(sy - targetY);
      if (dist < nearestDist) {
        nearestDist = dist;
        nearestIdx = i;
      }
    }
    const directIdx = focusedIdx !== null ? focusedIdx : hoveredIdx;
    const nextActive = directIdx !== null ? directIdx : nearestIdx;
    if (nextActive !== activeIdx) {
      activeIdx = nextActive;
      onActiveChange?.(activeIdx);
    }

    // 当 directIdx 有效变化时，安排 ~140ms 后（对应连接线扫光到达针尖时刻）发射定向共鸣波
    if (directIdx !== prevDirectIdx) {
      prevDirectIdx = directIdx;
      if (directIdx !== null && elapsed - nodeTriggerCooldown[directIdx] >= 0.18) {
        nodeTriggerCooldown[directIdx] = elapsed;
        pendingNodeWaveTime[directIdx] = elapsed + 0.135;
      }
    }
    for (let i = 0; i < totalArticleCount; i++) {
      if (pendingNodeWaveTime[i] >= 0 && elapsed >= pendingNodeWaveTime[i]) {
        pendingNodeWaveTime[i] = -1;
        const anc = layout.anchors[i];
        const sArc = layout.anchorArcs[i] ?? 0;
        if (anc) {
          pinBurstAge[i] = 0;
          emitWave(anc.x, anc.y, sArc, 0.48, 0, 1);
          // 触发相邻段对应汉字折射印记在 ~500ms 内短暂清晰显形
          for (const sp of spans) {
            if (sp.index === i || sp.index === i - 1) {
              sp.glyphFlash = 1.0;
            }
          }
        }
      }
    }

    // 自主生命节奏（无输入 > 5s 后允许低能量脉动、偶尔双拍与缓慢翻面、细银流星）
    const idleSec = elapsed - lastInputAt;
    const anyStrongActive =
      grabSpanIdx >= 0 ||
      waves.some((w) => w.active && w.kind === 0 && elapsed - w.born < 1.4);

    if (idleSec > 5.0 && !anyStrongActive) {
      if (elapsed >= nextAutoPulseAt && layout.anchors.length > 0) {
        // 挑一枚当前在视口内的锚点主动唤醒
        const inViewPins: number[] = [];
        for (let i = 0; i < layout.anchors.length; i++) {
          const sy = layout.anchors[i].y - scrollY;
          if (sy > 40 && sy < vh - 40) inViewPins.push(i);
        }
        const chosen = inViewPins.length > 0 ? inViewPins[Math.floor(Math.random() * inViewPins.length)] : activeIdx;
        const anc = layout.anchors[chosen];
        if (anc) {
          pinBurstAge[chosen] = 0;
          emitWave(anc.x, anc.y, layout.anchorArcs[chosen] ?? 0, 0.28, 0, 2);
          // 约 1/3 概率为双拍心跳（延迟 240ms，第二拍 42% 能量）
          if (Math.random() < 0.34) {
            pendingDoubleBeatAt = elapsed + 0.24;
            pendingDoubleBeatPin = chosen;
          }
        }
        nextAutoPulseAt = elapsed + 11 + Math.random() * 8;
      }

      if (pendingDoubleBeatAt > 0 && elapsed >= pendingDoubleBeatAt) {
        pendingDoubleBeatAt = -1;
        const anc = layout.anchors[pendingDoubleBeatPin];
        if (anc) {
          emitWave(anc.x, anc.y, layout.anchorArcs[pendingDoubleBeatPin] ?? 0, 0.14, 0, 2);
        }
      }

      if (elapsed >= nextAutoTurnAt && autoTurnAge >= autoTurnDuration) {
        autoTurnAge = 0;
        autoTurnDuration = 2.4 + Math.random() * 1.2;
        nextAutoTurnAt = elapsed + 20 + Math.random() * 15;
      }

      // 偶发细银流星（桌面端闲置时每 14–28s 划过一条）
      if (allowMeteor && !meteorState.active && elapsed >= meteorState.nextAt) {
        meteorState.active = true;
        meteorState.age = 0;
        meteorState.duration = 0.36 + Math.random() * 0.28;
        const fromLeft = Math.random() > 0.5;
        meteorState.x0 = vw * (fromLeft ? 0.1 + Math.random() * 0.45 : 0.45 + Math.random() * 0.45);
        meteorState.y0 = vh * (0.08 + Math.random() * 0.42);
        const angle = fromLeft ? 0.32 + Math.random() * 0.25 : Math.PI - (0.32 + Math.random() * 0.25);
        const travel = 190 + Math.random() * 170;
        meteorState.dx = Math.cos(angle) * travel;
        meteorState.dy = Math.sin(angle) * travel;
        meteorState.nextAt = elapsed + 14 + Math.random() * 14;
      }
    }
    autoTurnAge += dt;

    // 更新流星几何 Uniforms
    if (meteorState.active) {
      meteorState.age += dt;
      const u = meteorState.age / meteorState.duration;
      if (u >= 1) {
        meteorState.active = false;
        uMeteorAlpha.value = 0;
      } else {
        const lenFrac = clamp((55 + 50 * Math.sin(Math.PI * u)) / Math.hypot(meteorState.dx, meteorState.dy), 0.18, 0.48);
        const headU = u;
        const tailU = Math.max(0, u - lenFrac);
        uMeteorStart.value.set(meteorState.x0 + meteorState.dx * tailU, meteorState.y0 + meteorState.dy * tailU);
        uMeteorEnd.value.set(meteorState.x0 + meteorState.dx * headU, meteorState.y0 + meteorState.dy * headU);
        uMeteorAlpha.value = Math.sin(Math.PI * u) * 0.52;
      }
    } else {
      uMeteorAlpha.value = 0;
    }

    // 高斯焦点权重与各段可见性裁剪
    const focusLerp = 1 - Math.exp(-dt / 0.16);
    for (let i = 0; i < totalArticleCount; i++) {
      const sy = (layout.anchors[i]?.y ?? 0) - scrollY;
      const prox = Math.exp(-0.5 * ((sy - targetY) / Math.max(120, vh * 0.31)) ** 2);
      const isDirect = i === directIdx;
      focusWeights[i] += ((isDirect ? 1.0 : prox * 0.42) - focusWeights[i]) * focusLerp;
    }

    const overscan = vh * 0.35;
    const directInLerp = 1 - Math.exp(-dt / 0.18);
    const directOutLerp = 1 - Math.exp(-dt / 0.42);
    for (const sp of spans) {
      let targetDirect = 0;
      if (directIdx !== null) {
        if (sp.index === directIdx || sp.index === directIdx - 1) targetDirect = 1.0;
        else if (sp.index === directIdx + 1 || sp.index === directIdx - 2) targetDirect = 0.45;
      }
      const dLerp = targetDirect > sp.directWeight ? directInLerp : directOutLerp;
      sp.directWeight += (targetDirect - sp.directWeight) * dLerp;
      sp.flowTime += dt * timeScale * (1.0 + 0.42 * sp.directWeight + Math.abs(scrollSpringX) * 0.35);
      sp.glyphFlash = Math.max(0, sp.glyphFlash - dt * 1.9);

      const topScreen = sp.y0 - scrollY;
      const botScreen = sp.y0 + sp.h - scrollY;
      const visible = botScreen > -overscan && topScreen < vh + overscan;
      sp.filamentMesh.visible = visible;
      sp.sheetMesh.visible = visible;
      sp.moteMesh.visible = visible;

      if (!visible) continue;
      const idxA = clamp(sp.index, 0, totalArticleCount - 1);
      const idxB = clamp(sp.index + 1, 0, totalArticleCount - 1);
      const fWeight = Math.max(focusWeights[idxA], focusWeights[idxB] * 0.78);
      sp.filamentMesh.material.uniforms.uFocusWeight.value = fWeight;
      sp.filamentMesh.material.uniforms.uFlowTime.value = sp.flowTime;
      sp.filamentMesh.material.uniforms.uGlyphFlash.value = sp.glyphFlash;
      sp.moteMesh.material.uniforms.uDirectWeight.value = sp.directWeight;
    }

    // 1) 物理步进（阻尼波动方程 + 指针拨弦/抓取 + 滚动与眼位二阶弹簧）
    stepDynamics(dt);
    sharedEyeOffset.value.set(eyeX, eyeY);

    // 2) 更新跨段事件池与针尖唤醒
    updateWaves(scrollY);

    // 3) 构建并上传动态三维曲面 DataTexture（同步刷新投影命中缓存）
    updateAndUploadSurfaces(scrollY);

    // 4) 更新自由物理近景银尘
    updateDust(dt, scrollY);

    // 更新上一帧指针位置（必须在 stepDynamics 消费线段之后更新）
    prevPtrX = ptrX;
    prevPtrY = ptrY;

    // 5) 更新 6 枚文章装订针尖 + 归档句点 + 点击瞬时白芯
    for (let i = 0; i < totalArticleCount; i++) {
      pinBurstAge[i] += dt;
      const anc = layout.anchors[i];
      if (!anc) {
        ancAlpha[i] = 0;
        ancRingAlpha[i] = 0;
        continue;
      }
      // 移动端轻羽自由消融于深空，不再在左上/右上绘制孤立强锚点
      if (currentMobileTier) {
        ancAlpha[i] = 0;
        ancRingAlpha[i] = 0;
        continue;
      }
      const isFocused = i === activeIdx;
      const fw = focusWeights[i];
      const bAge = pinBurstAge[i];

      // 传波/悬停唤醒时的 160ms 白芯扩张 + 420ms 外晕衰减
      const coreBurst = bAge < 0.42 ? Math.sin(Math.min(1, bAge / 0.16) * Math.PI * 0.5) * Math.exp(-bAge * 5.2) : 0;
      const entryBoost = i === 0 && entryElapsed < 0.7 ? Math.exp(-entryElapsed * 4.5) * 0.65 : 0;

      // 轻柔基础呼吸
      const idleBreath = 0.5 + 0.5 * Math.sin(elapsed * 1.15 + i * 1.1);
      ancPos[i * 3] = anc.x;
      ancPos[i * 3 + 1] = anc.y - scrollY;
      ancPos[i * 3 + 2] = 0;
      ancSize[i] = (isFocused ? 10.8 + fw * 3.8 : 7.0 + fw * 2.5) + 7.2 * coreBurst + 4.5 * entryBoost + 0.5 * idleBreath;
      ancAlpha[i] = (0.58 + fw * 0.36) * (1 + 0.62 * coreBurst + entryBoost);

      if (!currentMobileTier && bAge >= 0 && bAge < 0.52) {
        const rp = bAge / 0.52;
        ancRingRadius[i] = 3.0 + 13.0 * rp;
        ancRingAlpha[i] = 0.14 * Math.sin(Math.PI * rp) * (1 - rp * 0.5);
      } else {
        ancRingRadius[i] = 2.0;
        ancRingAlpha[i] = 0;
      }

      // 激活或传波爆发的锚点泛出浓郁门户金芒，其余为星光冰蓝
      const goldMix = clamp((isFocused ? 0.85 : 0) + coreBurst * 0.95 + entryBoost, 0, 1);
      ancColor[i * 3] = 0.36 + 0.64 * goldMix;
      ancColor[i * 3 + 1] = 0.72 + 0.04 * goldMix;
      ancColor[i * 3 + 2] = 1.0 - 0.72 * goldMix;
    }

    // 底部归档句点（香槟金白）
    const endIdx = totalArticleCount;
    pinBurstAge[endIdx] += dt;
    const endBurst = pinBurstAge[endIdx] < 0.42 ? Math.exp(-pinBurstAge[endIdx] * 5.0) : 0;
    ancPos[endIdx * 3] = layout.contentLeft + layout.frameWidth * 0.5;
    ancPos[endIdx * 3 + 1] = layout.endMarkerDocY - scrollY;
    ancPos[endIdx * 3 + 2] = 0;
    ancSize[endIdx] = 8.4 + 5.0 * endBurst;
    ancAlpha[endIdx] = 0.84 * (1 + 0.5 * endBurst);
    ancRingRadius[endIdx] = 2.0;
    ancRingAlpha[endIdx] = 0;
    ancColor[endIdx * 3] = 1.0;
    ancColor[endIdx * 3 + 1] = 0.88;
    ancColor[endIdx * 3 + 2] = 0.66;

    // 点击空白处的短命金白核心
    const clickIdx = totalArticleCount + 1;
    clickCoreAge += dt;
    if (clickCoreAge < 0.24) {
      const cu = clickCoreAge / 0.24;
      ancPos[clickIdx * 3] = clickCoreX;
      ancPos[clickIdx * 3 + 1] = clickCoreDocY - scrollY;
      ancPos[clickIdx * 3 + 2] = 0;
      ancSize[clickIdx] = 6.5 + 8.5 * Math.sin(Math.PI * cu);
      ancAlpha[clickIdx] = Math.exp(-cu * 3.2) * 0.9;
      ancRingRadius[clickIdx] = 2.0;
      ancRingAlpha[clickIdx] = 0;
      ancColor[clickIdx * 3] = 1.0;
      ancColor[clickIdx * 3 + 1] = 0.84;
      ancColor[clickIdx * 3 + 2] = 0.56;
    } else {
      ancAlpha[clickIdx] = 0;
      ancRingAlpha[clickIdx] = 0;
    }

    ancPosAttr.needsUpdate = true;
    ancSizeAttr.needsUpdate = true;
    ancAlphaAttr.needsUpdate = true;
    ancRingRadAttr.needsUpdate = true;
    ancRingAlphaAttr.needsUpdate = true;
    ancColorAttr.needsUpdate = true;

    // 6) 同步逐行胶囊文字保护层滚动偏移
    if (protectionPass) {
      protectionPass.uniforms.uScrollY.value = scrollY;
      protectionPass.uniforms.uFooterTopPx.value = layout.footerTopDocY - scrollY;
    }

    if (composer) {
      composer.render();
    } else {
      renderer.render(scene, camera);
    }

    if (!firstFrameNotified) {
      firstFrameNotified = true;
      onFirstFrame?.();
    }
  }

  rafId = requestAnimationFrame(animate);

  return {
    setHoveredIndex(index: number | null) {
      hoveredIdx = index;
      if (index !== null) lastInputAt = elapsed;
    },
    setFocusedIndex(index: number | null) {
      focusedIdx = index;
      if (index !== null) lastInputAt = elapsed;
    },
    dispose() {
      disposed = true;
      cancelAnimationFrame(rafId);
      ro.disconnect();
      window.removeEventListener('resize', onResize);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', clearGrab);
      window.removeEventListener('blur', onBlur);
      document.documentElement.removeEventListener('pointerleave', onPointerLeave);
      document.removeEventListener('visibilitychange', onVisibility);
      reducedMotionQuery.removeEventListener('change', onReducedMotionChange);
      renderer.domElement.removeEventListener('webglcontextlost', onContextLost);

      disposeTierResources();
      scene.remove(anchorMesh, dustMesh, meteorMesh);
      anchorGeo.dispose();
      anchorMat.dispose();
      dustGeo.dispose();
      dustMat.dispose();
      meteorGeo.dispose();
      meteorMat.dispose();
      textMaskTex.dispose();
      glyphAtlas.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    },
  };
}
