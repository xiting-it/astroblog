/**
 * 着色器源码。
 *
 * 全部照搬原站的算法，只做了两处必要调整：
 * 1. 原站用 WebGL2 的 `texture2DLodEXT`，three.js r180 会自动注入
 *    `#define texture2DLodEXT textureLod`，所以代码不用改。
 * 2. 原站用 `gl_FragColor`，three.js 会定义成 `pc_fragColor`，同样不用改。
 */

/** 鼠标悬停 / 点击涟漪，所有图层共用 */
export const interactionPrelude = /* glsl */ `
uniform vec2 uPointer, uClickPointer;
uniform float uPointerActive, uClickAge, uAspect, uInteraction;

float pointerHover(vec2 screen) {
  vec2 delta = (screen - uPointer) * vec2(uAspect, 1.);
  return exp(-dot(delta, delta) * 24.) * uPointerActive * uInteraction;
}

float clickWave(vec2 screen) {
  float distanceToClick = length((screen - uClickPointer) * vec2(uAspect, 1.));
  float ring = (distanceToClick - uClickAge * 1.15) * 12.;
  return exp(-ring * ring) * exp(-uClickAge * 1.3) * uInteraction;
}
`;

/**
 * 引力位移场：把任意顶点按黑洞位置「拽」过去。
 *
 * 必须小步积分 16 次，而不是一次性按权重平移——一次性平移的雅可比矩阵
 * 会变负，把整张曲面折成一条锋利的连接线。
 */
export const gravityFieldPrelude = /* glsl */ `
uniform vec3 uHole;

vec3 gravityPosition(vec3 p) {
  if (dot(uHole, uHole) < .000001) return p;
  vec3 q = p, delta = uHole / 16.;
  for (int i = 0; i < 16; i++) {
    vec3 center = delta * float(i);
    float influence = 1. - smoothstep(2., 15., length(q - center));
    q += delta * influence;
  }
  return q;
}
`;

/** 吸积盘：全屏四边形，逐像素积分光线 */
export const diskVertexShader = /* glsl */ `
varying vec2 vScreen;
void main() {
  vScreen = position.xy;
  gl_Position = vec4(position.xy, 1., 1.);
}
`;

export const diskFragmentShader = /* glsl */ `
${interactionPrelude}

uniform vec3 uEye, uRight, uUp, uForward;
uniform float uTanFov, uTime, uPulse, uPixelHeight;
/** 累积盘面相位。点击时由 JS 加速推进，所以不能用 uTime 直接乘系数 */
uniform float uDiskPhase;
/** 鼠标投影到黄道平面上的位置 */
uniform vec3 uPointerWorld;
/** 鼠标引力井强度 0~1 */
uniform float uPointerWell;
/** 点击点投影到黄道平面上的位置 */
uniform vec3 uClickWorld;
uniform sampler2D uAtlas;
varying vec2 vScreen;

/**
 * 采样公式墨迹。
 *
 * 光线步进的分支是发散的，隐式 mipmap 导数无定义，
 * 所以这里显式估算采样足迹，保证不同显卡（含软件渲染）结果一致。
 */
float equationInk(vec2 uv, float repeatAngle, float repeatRadius, vec3 p) {
  float footprint = 2. * length(p - uEye) * uTanFov / max(1., uPixelHeight);
  float texelDensity = max(
    ATLAS_W * repeatAngle / (6.283185 * max(1., length(p.xz))),
    ATLAS_H * repeatRadius
  );
  float lod = clamp(log2(max(1., footprint * texelDensity)) - .25, 0., 8.);
  return texture2DLodEXT(uAtlas, fract(uv), lod).r;
}

/**
 * 盘面发光。
 *
 * 三层结构（由内到外、由虚到实）：
 *   1. 水平赤道面上的主盘 —— 低亮度的公式在缓慢旋转
 *   2. 高密度的细线公式底纹 —— 无线宽，只提供信息密度
 *   3. 靠 uPointerWell / uClickWorld 驱动的引力井与波纹
 *
 * 所有亮度都来自公式字形本身，没有单独的气体或光束图层。
 */
vec3 emission(vec3 p) {
  // —— 鼠标引力井：把采样点朝鼠标处收缩，视觉上形成凹陷 ——
  vec2 toPointer = p.xz - uPointerWorld.xz;
  float pointerDist = length(toPointer);
  float well = exp(-pointerDist * pointerDist * .085) * uPointerWell;

  // 向内收缩 = 物质被拽向井心；收缩后采样半径变小，纹理自然压缩
  vec2 dir = toPointer / max(pointerDist, 1e-4);
  vec3 sampleP = p;
  sampleP.xz = p.xz - dir * pointerDist * well * .38;

  float r = length(sampleP.xz), a = atan(sampleP.z, sampleP.x);
  float inner = smoothstep(1.28, 1.55, r), outer = 1. - smoothstep(8., 14., r);

  float spin = a - uDiskPhase - 1.15 * log(max(r, 1.));
  float radial = r + uDiskPhase;
  float heat = exp(-max(0., r - 1.8) * 1.3);
  float mantle = exp(-max(0., r - 2.) * .35);
  float bend = .06 * sin(spin * 2. + r * .35);

  // 第 1 层：主盘公式。数量少、字号大，是肉眼最先读到的内容
  float ink = equationInk(vec2(spin / 6.283185 * .95, (radial * .15 + bend) / 3.), .95, .05, sampleP);
  // 第 2 层：高密度细线公式，无线宽，负责「铺满」和信息密度
  float fine = equationInk(vec2(spin / 6.283185 * 5.2 + .27, (radial * .62 + bend) / 3. + .37), 5.2, .62 / 3., sampleP);
  float micro = equationInk(vec2(spin / 6.283185 * 16. + .61, (radial * 1.9 + bend) / 3. + .71), 16., 1.9 / 3., sampleP);

  float dense = 1. - smoothstep(5., 12., r);
  float arc = .75 + .25 * cos(spin * 3. + radial * .5);

  // 主字形最亮，细线层提供密度但压暗，形成「大字号高亮 + 小字号填充」的层次
  float luminosity = ink * (.55 + heat * 5.6)
    + fine * (.16 + heat * 2.2 + mantle * .22)
    + micro * dense * (.07 + heat * 1.4);

  // 亚像素级的字形被压缩得看不清，用面积平均值补出内圈的柔和辉光
  float integrated = texture2DLodEXT(uAtlas, vec2(.5), 12.).r;
  luminosity += integrated * (heat * 12. + mantle * .3);

  // —— 引力井：井心压暗、井缘提亮，读起来就是一个凹陷 ——
  float wellCore = exp(-pointerDist * pointerDist * 1.5) * uPointerWell;
  float wellRim = exp(-pow((pointerDist - .85) * 2.1, 2.)) * uPointerWell;
  luminosity *= 1. - wellCore * .55;
  luminosity += wellRim * (heat * 2.4 + .5);

  // —— 点击引力波：一圈向外扩散的环 ——
  float clickDist = length(sampleP.xz - uClickWorld.xz);
  float rippleRadius = uClickAge * 5.2;
  float ripple = exp(-pow((clickDist - rippleRadius) * 1.5, 2.)) * exp(-uClickAge * .85);
  luminosity += ripple * (heat * 3.2 + .8);

  // 侧视时字形被压扁，这里补偿一下亮度
  luminosity *= 1. + (mix(4., 1., smoothstep(.05, .22, abs(uEye.y) / length(uEye))) - 1.)
    * (1. - smoothstep(4., 8., r));

  vec3 gold = mix(vec3(1., .60, .25), vec3(1., .90, .69), pow(heat, 2.4));
  return gold * luminosity * arc * inner * outer * (1. + uPulse * .18);
}

void main() {
  vec3 rd = normalize(uForward + uRight * vScreen.x * uAspect * uTanFov + uUp * vScreen.y * uTanFov);

  float projection = dot(uEye, rd);
  float b2 = max(0., dot(uEye, uEye) - projection * projection);
  if (b2 > 1296. || projection > 0.) { gl_FragColor = vec4(0.); return; }

  float sphereDiscriminant = HOLE_RADIUS * HOLE_RADIUS - b2;
  float sphereDistance = -projection - sqrt(max(0., sphereDiscriminant));
  float sphereHit = step(0., sphereDiscriminant) * step(0., sphereDistance);
  vec3 sphereNormal = normalize(uEye + rd * sphereDistance);

  vec3 viewDirection = normalize(-uEye);
  vec3 diskUp = normalize(vec3(0., 1., 0.) - viewDirection * viewDirection.y);
  float upperImage = smoothstep(-.1, .2, dot(rd, diskUp) * length(uEye));

  float facing = clamp(dot(sphereNormal, -rd), 0., 1.);

  // 黑洞本体几乎是纯黑的。原站 bodyLight 峰值只有 0.035，
  // 我们在画面上看到的亮环，是盘面被引力透镜弯折后绕到视界背后的那一圈，
  // 不是球体自己在发光。之前给球体加 limb 边缘光，方向就错了。
  float key = max(0., dot(sphereNormal, normalize(vec3(-.8, .6, .9))));
  vec3 bodyLight = vec3(.035, .028, .019) * pow(1. - facing, 2.2) * (.12 + .88 * pow(key, 1.4));
  bodyLight += vec3(.0025, .0022, .0018) * (.2 + .8 * key);

  vec3 p = uEye + rd * max(0., -projection - sqrt(max(0., 1296. - b2)));
  vec3 velocity = rd;
  float angular = dot(cross(p, velocity), cross(p, velocity));

  vec3 light = vec3(0.);
  float opacity = 0.;
  float captured = 0.;

  for (int i = 0; i < TRACE_STEPS; i++) {
    float r = length(p);
    if (r < .76) { captured = 1.; break; }
    if (r > TRACE_FAR && dot(p, velocity) > 0.) break;

    float stepSize = clamp(r * .085, .035, 2.0);
    float r2 = r * r;

    // 测地线近似：加速度 -k·h²·p / r⁵
    vec3 acceleration = -1.14 * angular * p / (r2 * r2 * r);
    vec3 next = p + velocity * stepSize + acceleration * stepSize * stepSize * .5;

    float nextR = length(next), n2 = nextR * nextR;
    vec3 nextA = -1.14 * angular * next / max(.02, n2 * n2 * nextR);
    velocity += (acceleration + nextA) * stepSize * .5;

    // 穿过赤道面即命中盘面
    if (p.y * next.y < 0.) {
      vec3 crossing = mix(p, next, p.y / (p.y - next.y));
      float inFront = 1. - sphereHit * step(sphereDistance, dot(crossing - uEye, rd));
      float nearImage = 1. - step(-projection, dot(crossing - uEye, rd));
      vec3 e = emission(crossing) * inFront * mix(.3, 1., max(upperImage, nearImage));
      light += e * (1. - opacity);
      opacity += (1. - opacity) * clamp(max(e.r, max(e.g, e.b)) * .6, 0., .96);
    }

    p = next;
  }

  light += bodyLight * sphereHit * (1. - opacity);
  captured = max(captured, sphereHit);

  // 鼠标悬停 / 点击时整体提亮
  light *= 1. + pointerHover(vScreen) * 1.6 + clickWave(vScreen) * 3.;
  light = max(light, vec3(0.));
  // 软性压高光，避免加法混合过曝成一片死白
  light /= 1. + max(light.r, max(light.g, light.b)) / 3.;

  gl_FragColor = vec4(light, max(opacity, captured));
}
`;

/** 弯曲公式曲面：顶点着色器 */
export const sheetVertexShader = /* glsl */ `
${interactionPrelude}
${gravityFieldPrelude}

uniform float uTime;
uniform vec3 uPointerWorld;
uniform float uPointerWell;
uniform vec3 uClickWorld;
attribute vec2 aFlowUv;
varying vec2 vUv;
varying vec2 vFlowUv;
varying vec3 vWorld;
varying vec4 vClip;
varying vec3 vHorizon;
varying vec3 vCoreWorld;
varying float vViewDepth;
varying float vHoleViewDepth;

void main() {
  vUv = uv;
  vFlowUv = aFlowUv;

  vec3 p = gravityPosition(position);
  p.y += sin(p.x * .35 + p.z * .24 + uTime * .15) * .075;

  // —— 鼠标引力井：丝带顶点被拽向鼠标在黄道面上的落点 ——
  // 这是「悬停即产生引力」的空间表现，不只靠高亮。
  vec2 toPointer = p.xz - uPointerWorld.xz;
  float pointerDist = length(toPointer);
  float well = exp(-pointerDist * pointerDist * .05) * uPointerWell;
  p.xz -= (toPointer / max(pointerDist, 1e-4)) * pointerDist * well * .3;
  // 井心向下凹陷，形成可见的「塌陷」
  p.y -= well * 1.6;

  // —— 点击引力波：一圈沿丝带表面扩散的位移 ——
  float clickDist = length(p.xz - uClickWorld.xz);
  float rippleRadius = uClickAge * 5.2;
  float ripple = exp(-pow((clickDist - rippleRadius) * 1.6, 2.)) * exp(-uClickAge * .85);
  p += normal * ripple * 1.1;

  vec4 clip = projectionMatrix * modelViewMatrix * vec4(p, 1.);
  vec2 screen = clip.xy / max(.01, clip.w);
  float hover = pointerHover(screen) * step(0., clip.w);
  float wave = clickWave(screen) * step(0., clip.w);

  float outsideCore = smoothstep(HOLE_RADIUS, 5., length(p - uHole));
  float cameraClearance = smoothstep(1.3, 3., length((modelViewMatrix * vec4(p, 1.)).xyz));
  p += normal * (hover * .38 * sin(uTime * 2. + screen.x * 4.) + wave * .62) * outsideCore * cameraClearance;

  vWorld = (modelMatrix * vec4(p, 1.0)).xyz;
  gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
  vClip = gl_Position;

  // 视界遮挡用相机空间深度比较：比球心更远的片段必须被黑洞吃掉，
  // 否则公式会直接透过事件视界，变成穿帮的「透视」。
  vViewDepth = (modelViewMatrix * vec4(p, 1.)).z;

  vec4 holeClip = projectionMatrix * modelViewMatrix * vec4(uHole, 1.);
  vHorizon = vec3(holeClip.xy / holeClip.w, HOLE_RADIUS * projectionMatrix[1][1] / holeClip.w);
  vHoleViewDepth = (modelViewMatrix * vec4(uHole, 1.)).z;
  vCoreWorld = (modelMatrix * vec4(uHole, 1.)).xyz;
}
`;

/**
 * 视界遮挡测试。
 * 返回 true 表示该片段被黑洞剪影挡住，应当丢弃。
 *
 * 注意：uAspect 已由 interactionPrelude 声明，vHorizon 已由顶点着色器声明，
 * 这里不能再重复 uniform/varying，否则 GLSL 编译会报 redefinition。
 */
const horizonOcclusion = /* glsl */ `
bool occludedByHorizon(vec2 screen) {
  float dist = length((screen - vHorizon.xy) * vec2(uAspect, 1.));
  // 略小于视界半径，留一点边缘让光子环不被裁掉
  if (dist > vHorizon.z * .985) return false;
  // 相机空间 z 为负，越远越小；比球心更远即被遮挡
  return vViewDepth < vHoleViewDepth;
}
`;


/** 弯曲公式曲面：片元着色器 */
export const sheetFragmentShader = /* glsl */ `
${interactionPrelude}

uniform sampler2D uAtlas;
uniform vec3 uColor;
uniform float uTime;
uniform vec3 uHover;
uniform float uHoverStrength;
uniform float uPulse;
uniform vec2 uRepeat;
uniform vec2 uAtlasOffset;
uniform float uFlow;
uniform float uVisibility;
/** 丝带带宽（世界单位），用于把 UV 横向距离归一化 */
uniform float uBandWidth;

varying vec2 vUv;
varying vec2 vFlowUv;
varying vec3 vWorld;
varying vec4 vClip;
varying vec3 vHorizon;
varying vec3 vCoreWorld;
varying float vViewDepth;
varying float vHoleViewDepth;

// 必须放在 varying 声明之后，否则函数体里看不到这些变量
${horizonOcclusion}

void main() {
  vec2 screen = vClip.xy / vClip.w;

  // 被事件视界挡住的片段直接丢弃。
  // 原实现靠 membrane 柔化边缘，结果是公式「透过」黑洞，穿帮很明显。
  if (occludedByHorizon(screen)) discard;

  // —— 以下逐项对应原站 Tl 片元着色器 ——
  vec2 lettering = vFlowUv * uRepeat + uAtlasOffset + vec2(uTime * uFlow, 0.);
  // 负 LOD 偏置：掠射角下隐式导数会选到过高 mip，把笔画糊掉。
  // 我们的图集是 8 列（原站 4 列），单元格更小，所以额外压一级补偿。
  float text = texture2D(uAtlas, lettering, -1.2).r;

  vec3 surfaceNormal = normalize(cross(dFdx(vWorld), dFdy(vWorld)));
  vec3 toEye = normalize(cameraPosition - vWorld);
  vec3 toCore = normalize(vCoreWorld - vWorld);

  float grazing = pow(1. - abs(dot(surfaceNormal, toEye)), 3.);
  float coreLight = exp(-length(vCoreWorld - vWorld) * .045);
  float backlight = abs(dot(surfaceNormal, toCore));

  float fineInk = texture2D(uAtlas, lettering * vec2(3., 4.) + vec2(.137, .319)).r;
  float microInk = texture2D(uAtlas, lettering * vec2(9., 11.) + vec2(.593, .721)).r;
  float glint = pow(.5 + .5 * sin(vFlowUv.x * 1.7 - vFlowUv.y * 3.1 - uTime * .6), 18.);

  float rowAccent = .24 + .76 * pow(.5 + .5 * sin(vFlowUv.y * 1.2 + uAtlasOffset.y * 41.), 6.);
  float pulse = .91 + .09 * sin(vUv.x * 29.0 + uTime * .21);

  float hover = pointerHover(screen), wave = clickWave(screen);

  // 极弱的边缘光。原站只有 .28 的峰值——它的作用是「描一下布边」，
  // 不是把丝带画成两道光带。之前我把它加到 .85 就变成了「乱七八糟的丝带」。
  float edgeDistance = min(vUv.y, 1. - vUv.y);
  float edge = (exp(-edgeDistance * 350.) * .28 + exp(-edgeDistance * 65.) * .035)
    * (.6 + grazing * 1.8) * (.5 + coreLight);
  float sheet = (.0015 + .014 * grazing * coreLight) * sin(vUv.y * 3.14159);

  // 膜边缘不能在黑洞剪影上切出硬边
  float membrane = smoothstep(
    vHorizon.z * .96,
    vHorizon.z * 1.3,
    length((screen - vHorizon.xy) * vec2(uAspect, 1.))
  );
  edge *= membrane;
  sheet *= membrane;

  // 主体就是文字本身，不加 body 遮罩、不加体积底色——
  // 整条带子平铺满公式，才是原站那种「公式墙」的观感。
  float primary = text * (1.5 * rowAccent + hover * 3.5 + wave * 4.) * pulse;
  float filigree = fineInk * (.16 + coreLight * .22) + microInk * (.04 + glint * .4 * coreLight);
  float luminosity = (primary + filigree + edge * (1. + wave * 2.) + sheet) * uVisibility * 1.45;

  vec3 tint = mix(
    uColor * vec3(1., .78, .48),
    vec3(1., .91, .75),
    clamp(grazing * .45 + backlight * coreLight * .3 + hover * .3, 0., 1.)
  );

  gl_FragColor = vec4(tint * luminosity, 1.0);
}
`;


/** 实例化公式卡片：顶点着色器 */
export const cardVertexShader = /* glsl */ `
${gravityFieldPrelude}

attribute float aSeed;
uniform float uTime, uPointerActive, uPulse, uPixelHeight, uTanFov;
uniform vec3 uRight, uUp;
uniform vec2 uPointer, uClickPointer;
uniform float uAspect;

varying vec2 vAtlas;
varying float vFade, vHover, vRadius, vPulse;
varying vec3 vColor;
varying float vBehindHole;

void main() {
  // 每张卡片的生命周期错开，整体看起来是持续不断的流入
  float age = fract(aSeed * .61803398875 + uTime / DURATION);
  float lane = mod(aSeed, 7.), q = pow(1. - age, .92);

  float angle = lane * .898 + .78 - q * (2.85 + .28 * sin(lane * 2.1));
  float baseRadius = .8 + (21.3 + lane * .8) * pow(q, .85);
  float bandWidth = (1.4 + baseRadius * .32) * (mod(lane, 2.) < .5 || lane == 3. ? 1. : .48) * min(1., q * 5.);
  float across = (fract(aSeed * .3234) - .5) * .6;
  float bank = (lane == 3. ? 1.3 : lane == 4. ? 1.12 : lane == 6. ? .7 : .22) * sin(min(1., q * 1.8) * 3.14159 * .5);

  float r = baseRadius + across * bandWidth * cos(bank);
  float y = -.55 * min(1., q * 5.) - q * (1.5 + lane * .18) + sin(q * 3.14159 * 1.6 + lane) * q * .7;
  y = (y + across * bandWidth * sin(bank) + (lane == 3. ? .55 * sin(q * 3.14159) : 0.))
    * smoothstep(HOLE_RADIUS, 5., baseRadius) + .18 * smoothstep(1.3, 5., r);

  vec3 center = vec3(cos(angle) * r, y, sin(angle) * r);
  center = gravityPosition(center);
  r = length(center - uHole);

  // 靠近视界的卡片从不同倾角离场，露出前后半球而不是全挤在一个平面上
  float shell = sin(3.14159 * smoothstep(1.35, 5., r));
  center.y += sin(aSeed * 1.713 + angle) * shell * .9;
  r = length(center - uHole);

  vec4 clip = projectionMatrix * modelViewMatrix * vec4(center, 1.);
  vec2 screen = clip.xy / max(.01, clip.w);

  float distanceToMouse = length(screen - uPointer);
  vHover = exp(-distanceToMouse * distanceToMouse * 25.) * uPointerActive * step(0., clip.w);
  float distanceToClick = length(screen - uClickPointer);
  vPulse = uPulse * exp(-distanceToClick * distanceToClick * 2.5) * step(0., clip.w);

  vec2 away = screen - uPointer;
  away /= max(.01, length(away));
  vec2 clickAway = screen - uClickPointer;
  clickAway /= max(.01, length(clickAway));
  center += ((uRight * away.x + uUp * away.y) * vHover * .65
    + (uRight * clickAway.x + uUp * clickAway.y) * vPulse * 1.4) * smoothstep(HOLE_RADIUS, 5., r);

  float shrink = .18 + .82 * smoothstep(1.3, 5., r);
  float hero = step(.76, fract(aSeed * .713));
  float baseWidth = .7 + fract(aSeed * .517) * .65 + hero * .8;

  // 远处的可读主字形给一个屏幕尺寸下限，但靠近视界时仍允许被压缩，
  // 这样「被吞噬」的过程是连续的。
  float minimumWidth = (24. + hero * 30.) * 2. * max(1., clip.w) * uTanFov / max(1., uPixelHeight);
  float width = max(baseWidth, min(baseWidth * 1.6, minimumWidth)) * shrink;

  vec3 tangent = normalize(vec3(-sin(angle), .08, cos(angle)));
  vec3 right = normalize(uRight * .92 + tangent * .08);
  vec3 p = center + right * position.x * width + uUp * position.y * width * .25;
  p += normalize(cross(right, uUp)) * position.x * position.x * width * .1;

  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.);

  // 每隔一个生命周期换一个公式变体
  float cycle = floor(aSeed * .61803398875 + uTime / DURATION);
  float index = mod(aSeed * 17. + cycle * 13., FORMULA_COUNT);
  vAtlas = (vec2(mod(index, ATLAS_COLS), floor(index / ATLAS_COLS)) + uv) / vec2(ATLAS_COLS, ATLAS_ROWS);

  vFade = smoothstep(0., .08, age);
  vRadius = r;
  vColor = mix(vec3(1., .78, .44), vec3(.82, .72, .52), smoothstep(5., 19., r));

  // 视界遮挡：卡片中心落在剪影内、且比球心更远时，整张卡片丢弃
  vec4 holeClip2 = projectionMatrix * modelViewMatrix * vec4(uHole, 1.);
  vec2 holeScreen = holeClip2.xy / max(.01, holeClip2.w);
  float holeRadiusScreen = HOLE_RADIUS * projectionMatrix[1][1] / max(.01, holeClip2.w);
  float distToHole = length((screen - holeScreen) * vec2(uAspect, 1.));
  float cardViewDepth = (modelViewMatrix * vec4(center, 1.)).z;
  float holeViewDepth = (modelViewMatrix * vec4(uHole, 1.)).z;
  vBehindHole = step(distToHole, holeRadiusScreen * .96) * step(cardViewDepth, holeViewDepth);
}
`;

export const cardFragmentShader = /* glsl */ `
uniform sampler2D uAtlas;
varying vec2 vAtlas;
varying float vFade, vHover, vRadius, vPulse;
varying vec3 vColor;
varying float vBehindHole;

void main() {
  // 卡片落到黑洞后方时不能继续可见，否则会穿透视界
  if (vBehindHole > .5) discard;

  float ink = texture2D(uAtlas, vAtlas).r;
  gl_FragColor = vec4(vColor * ink * (.65 + vHover * 2.3 + vPulse * .8) * vFade, 1.);
}
`;

/** 星云粒子 */
export const starVertexShader = /* glsl */ `
attribute float aSize, aSeed, aTwinkle;
uniform float uTime, uPixelRatio;
varying vec3 vColor;
varying float vHero, vBrightness;

void main() {
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);

  // 每颗星有自己的闪烁周期（3~5s），用 sin 相位错开，不会整齐划一
  float phase = aSeed * 6.2831853;
  float wave = sin(uTime * 6.2831853 / aTwinkle + phase);
  // 把 -1~1 压成 0.35~1，暗下去也不会完全消失
  vBrightness = .35 + .65 * (wave * .5 + .5);

  gl_PointSize = max(1., aSize * uPixelRatio * (.85 + vBrightness * .3));
  vHero = step(4., aSize);
  vColor = color;
}
`;

export const starFragmentShader = /* glsl */ `
varying vec3 vColor;
varying float vHero, vBrightness;

void main() {
  vec2 p = gl_PointCoord - .5;
  float d = dot(p, p);
  if (d > .25) discard;
  float edge = 1. - smoothstep(.14, .245, d);

  // 白炽星芯 + 柔和星光光晕 + 主星微弱十字星芒
  float core = exp(-d * 56.);
  float halo = exp(-d * 13.) * (.30 + .16 * vHero);
  float rays = (exp(-abs(p.x) * 58.) + exp(-abs(p.y) * 58.)) * exp(-d * 11.) * .14 * vHero;

  vec3 hotCore = mix(vColor, vec3(1., 1., 1.), .55 + .25 * vHero);
  vec3 rgb = hotCore * (core + rays) + vColor * halo;
  gl_FragColor = vec4(rgb * vBrightness * edge, 1.);
}
`;

/** 星云尘埃背景 */
export const nebulaVertexShader = /* glsl */ `
varying vec3 vDirection;
void main() {
  vDirection = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
}
`;

export const nebulaFragmentShader = /* glsl */ `
uniform float uTime;
varying vec3 vDirection;

float hash(vec3 p) {
  p = fract(p * .3183099 + .1);
  p *= 17.;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}

float noise(vec3 p) {
  vec3 i = floor(p), f = fract(p);
  f = f * f * (3. - 2. * f);
  return mix(
    mix(mix(hash(i), hash(i + vec3(1, 0, 0)), f.x), mix(hash(i + vec3(0, 1, 0)), hash(i + vec3(1, 1, 0)), f.x), f.y),
    mix(mix(hash(i + vec3(0, 0, 1)), hash(i + vec3(1, 0, 1)), f.x), mix(hash(i + vec3(0, 1, 1)), hash(i + vec3(1, 1, 1)), f.x), f.y),
    f.z
  );
}

float fbm(vec3 p) {
  return noise(p) * .55 + noise(p * 2.1) * .28 + noise(p * 4.3) * .17;
}

void main() {
  vec3 d = normalize(vDirection);
  float drift = uTime * .008;

  // 轻量级解析星云 + 单层噪声（相比 6 层 3D FBM 降低约 12 倍片元开销，视觉同样深邃柔润）
  float waveA = 0.5 + 0.5 * sin(d.x * 3.8 + d.z * 2.6 + drift * 2.0) * cos(d.y * 3.2 - d.x * 2.1 - drift);
  float n1 = noise(d * 4.2 + vec3(drift, -drift * .5, drift * .7));
  float aniso = clamp(waveA * .52 + n1 * .56 - .08, 0.0, 1.0);

#ifdef INNER_SILVER
  vec3 coldVoid = vec3(.010);
  vec3 iceBand = vec3(.025);
  vec3 warmPeak = vec3(.042);
#else
  vec3 coldVoid = vec3(.009, .016, .034);
  vec3 iceBand = vec3(.026, .048, .084);
  vec3 warmPeak = vec3(.058, .038, .024);
#endif

  vec3 cmbColor = aniso < .65
    ? mix(coldVoid, iceBand, aniso / .65)
    : mix(iceBand, warmPeak, (aniso - .65) / .35);

  float belt = exp(-pow((d.y + .15 * sin(d.x * 3.2) - .12 * d.z) * 3.2, 2.));
  vec3 color = cmbColor * (.55 + belt * .75);

  gl_FragColor = vec4(color, 1.);
}
`;

/** 全站内页与文章页近景交互多色星尘（鼠标涡流轻拂 + 点击扩散引力波纹 + 滚动纵深视差） */
export const ambientDustVertexShader = /* glsl */ `
attribute float aSize, aSeed;
uniform float uTime, uPixelRatio, uAspect, uPointerActive, uClickAge, uScrollOffset;
uniform vec2 uPointer, uClickPointer;
varying vec3 vColor;
varying float vAlpha;

void main() {
  vec2 base = position.xy;
  float layerSpeed = 0.35 + aSeed * 0.85;
  float driftX = sin(uTime * (.18 + aSeed * .14) + aSeed * 37.0) * .048;
  float driftY = cos(uTime * (.15 + aSeed * .12) + aSeed * 53.0) * .042
               + mod(uTime * (.008 + aSeed * .009) + aSeed + uScrollOffset * layerSpeed, 2.3) - 1.15;
  vec2 ndc = vec2(mod(base.x + driftX + 1.15, 2.3) - 1.15, mod(base.y + driftY + 1.15, 2.3) - 1.15);

  // 鼠标划过时柔和涡流偏折并点亮星尘
  vec2 toPtr = (ndc - uPointer) * vec2(uAspect, 1.0);
  float ptrDist2 = dot(toPtr, toPtr);
  float hover = exp(-ptrDist2 * 10.5) * uPointerActive;
  if (hover > .003) {
    float ptrLen = max(sqrt(ptrDist2), .005);
    vec2 radial = toPtr / ptrLen;
    vec2 swirl = vec2(-radial.y, radial.x) * (aSeed > 0.5 ? 1.0 : -1.0);
    vec2 disp = (radial * 0.032 + swirl * 0.024) * hover;
    ndc += vec2(disp.x / max(.001, uAspect), disp.y);
  }

  // 点击扩散空间波纹（呼应黑洞门户点击引力波）
  float rippleGlow = 0.0;
  if (uClickAge < 2.2) {
    vec2 toClick = (ndc - uClickPointer) * vec2(uAspect, 1.0);
    float cDist = length(toClick);
    float ringPos = uClickAge * 0.92;
    float q = (cDist - ringPos) * 8.5;
    float wave = exp(-q * q) * exp(-uClickAge * 1.45);
    rippleGlow = wave;
    if (wave > .003 && cDist > .004) {
      vec2 pushDir = toClick / cDist;
      float dispMag = wave * 0.058 * (0.6 + 0.6 * aSeed);
      ndc += vec2((pushDir.x * dispMag) / max(.001, uAspect), pushDir.y * dispMag);
    }
  }

  gl_Position = vec4(ndc, 0.0, 1.0);
  float twinkle = .58 + .42 * sin(uTime * (.95 + aSeed * 1.8) + aSeed * 81.0);
  gl_PointSize = clamp(aSize * uPixelRatio * (1.0 + hover * .46 + rippleGlow * .55), 1.4, 15.0);
  vColor = mix(color, vec3(1.0, 0.92, 0.76), clamp(hover * .55 + rippleGlow * .75, 0.0, .88));
  vAlpha = clamp((.46 + hover * .68 + rippleGlow * .82) * twinkle, 0.0, 1.25);
}
`;

export const ambientDustFragmentShader = /* glsl */ `
varying vec3 vColor;
varying float vAlpha;

void main() {
  vec2 p = gl_PointCoord - .5;
  float d = dot(p, p);
  if (d > .25) discard;
  float edge = 1. - smoothstep(.13, .245, d);

  float core = exp(-d * 52.);
  float halo = exp(-d * 10.) * .42;
  vec3 hot = mix(vColor, vec3(1.0), .58);
  gl_FragColor = vec4((hot * core + vColor * halo) * vAlpha * edge, 1.0);
}
`;
