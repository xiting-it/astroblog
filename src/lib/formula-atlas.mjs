/**
 * 构建期生成「公式图集」SVG。
 *
 * 这是黑洞吸积盘的全部视觉来源：盘面上的每一道金光都是公式字形本身，
 * 没有任何单独的气体 / 光束 / 光子环图层。因此图集必须是纯白墨迹 + 黑底，
 * 由着色器取红色通道当遮罩用。
 *
 * 布局：4 列 × 12 行 = 48 个公式变体，与着色器里的 ATLAS_COLS / ATLAS_ROWS 对齐。
 * 每个公式随机抽取，但在构建期用固定种子，保证多次构建产物一致。
 */

import { mathjax } from 'mathjax-full/js/mathjax.js';
import { TeX } from 'mathjax-full/js/input/tex.js';
import { SVG } from 'mathjax-full/js/output/svg.js';
import { liteAdaptor } from 'mathjax-full/js/adaptors/liteAdaptor.js';
import { RegisterHTMLHandler } from 'mathjax-full/js/handlers/html.js';
import { AllPackages } from 'mathjax-full/js/input/tex/AllPackages.js';

/**
 * 网格用 8×12 而不是 4×24：
 * 4 列时每个单元格是 1024×256 的扁条，公式会被压扁；
 * 8×12 得到 512×512 的方形单元格，公式比例正常、缩小时笔画也不糊。
 */
export const ATLAS_COLS = 8;
export const ATLAS_ROWS = 12;
export const FORMULA_COUNT = ATLAS_COLS * ATLAS_ROWS;
export const ATLAS_WIDTH = 4096;
export const ATLAS_HEIGHT = 6144;

const CELL_W = ATLAS_WIDTH / ATLAS_COLS;
const CELL_H = ATLAS_HEIGHT / ATLAS_ROWS;

/** 公式库：引力、测地线、场方程、机器学习、信息论混在一起，避免主题单一 */
const FORMULAS = [
  // —— 广义相对论 / 黑洞 ——
  String.raw`ds^2 = -\left(1-\frac{r_s}{r}\right)c^2 dt^2 + \left(1-\frac{r_s}{r}\right)^{-1} dr^2 + r^2 d\Omega^2`,
  String.raw`r_s = \frac{2GM}{c^2}`,
  String.raw`R_{\mu\nu} - \frac{1}{2}R\,g_{\mu\nu} + \Lambda g_{\mu\nu} = \frac{8\pi G}{c^4} T_{\mu\nu}`,
  String.raw`\frac{d^2 x^\mu}{d\tau^2} + \Gamma^\mu_{\alpha\beta}\frac{dx^\alpha}{d\tau}\frac{dx^\beta}{d\tau} = 0`,
  String.raw`\Gamma^\mu_{\alpha\beta} = \frac{1}{2}g^{\mu\nu}\left(\partial_\alpha g_{\beta\nu} + \partial_\beta g_{\alpha\nu} - \partial_\nu g_{\alpha\beta}\right)`,
  String.raw`r_\text{ph} = \frac{3GM}{c^2}`,
  String.raw`b_c = \frac{3\sqrt{3}\,GM}{c^2}`,
  String.raw`\Delta\phi = \frac{4GM}{c^2 b}`,
  String.raw`T_H = \frac{\hbar c^3}{8\pi G M k_B}`,
  String.raw`S_{BH} = \frac{k_B c^3 A}{4G\hbar}`,
  String.raw`\frac{\partial \psi}{\partial t} = -\frac{i}{\hbar}\hat{H}\psi`,
  String.raw`\mathcal{L} = \sqrt{-g}\left[\frac{R}{16\pi G} + \mathcal{L}_\text{matter}\right]`,
  String.raw`\omega = \frac{a}{r^3 + a^2 r + 2a^2 M}`,
  String.raw`\eta_{\mu\nu} = \mathrm{diag}(-1, 1, 1, 1)`,

  // —— 数学分析 / 微分几何 ——
  String.raw`\nabla_\mu T^{\mu\nu} = 0`,
  String.raw`\oint_{\partial \Sigma} \omega = \int_\Sigma d\omega`,
  String.raw`\int_{-\infty}^{\infty} e^{-x^2}\,dx = \sqrt{\pi}`,
  String.raw`\zeta(s) = \sum_{n=1}^{\infty} \frac{1}{n^s} = \prod_{p}\left(1-p^{-s}\right)^{-1}`,
  String.raw`e^{i\pi} + 1 = 0`,
  String.raw`\frac{\partial^2 u}{\partial t^2} = c^2 \nabla^2 u`,
  String.raw`\left[\hat{x}, \hat{p}\right] = i\hbar`,
  String.raw`\lim_{n\to\infty}\left(1+\frac{1}{n}\right)^n = e`,
  String.raw`\sum_{k=1}^{n} k^3 = \left(\frac{n(n+1)}{2}\right)^2`,
  String.raw`\mathcal{F}\{f\}(\xi) = \int_{-\infty}^{\infty} f(x)e^{-2\pi i x \xi}\,dx`,
  String.raw`\kappa = \frac{1}{R_1} + \frac{1}{R_2}`,
  String.raw`\det(A - \lambda I) = 0`,

  // —— 机器学习 / 优化 ——
  String.raw`\theta_{t+1} = \theta_t - \eta \nabla_\theta \mathcal{L}(\theta_t)`,
  String.raw`\mathcal{L} = -\sum_{i=1}^{N} y_i \log \hat{y}_i`,
  String.raw`\text{Attention}(Q,K,V) = \text{softmax}\left(\frac{QK^\top}{\sqrt{d_k}}\right)V`,
  String.raw`p(x) = \prod_{i=1}^{n} p(x_i \mid x_{<i})`,
  String.raw`\nabla_\theta \mathbb{E}_{\pi_\theta}[R] = \mathbb{E}\left[\nabla_\theta \log \pi_\theta(a\mid s)\,R\right]`,
  String.raw`\text{softmax}(z_i) = \frac{e^{z_i}}{\sum_j e^{z_j}}`,
  String.raw`\hat{y} = \sigma\left(\sum_i w_i x_i + b\right)`,
  String.raw`\mathcal{D}_{KL}(p \,\|\, q) = \sum_x p(x)\log\frac{p(x)}{q(x)}`,
  String.raw`H(X) = -\sum_{x} p(x)\log p(x)`,
  String.raw`\frac{\partial \mathcal{L}}{\partial W} = \delta\, h^\top`,
  String.raw`m_t = \beta_1 m_{t-1} + (1-\beta_1)g_t`,

  // —— 物理 / 信息 ——
  String.raw`E = mc^2`,
  String.raw`\Delta x\,\Delta p \geq \frac{\hbar}{2}`,
  String.raw`F = G\frac{m_1 m_2}{r^2}`,
  String.raw`\nabla \cdot \mathbf{E} = \frac{\rho}{\varepsilon_0}`,
  String.raw`\nabla \times \mathbf{B} = \mu_0 \mathbf{J} + \mu_0\varepsilon_0\frac{\partial \mathbf{E}}{\partial t}`,
  String.raw`i\hbar\frac{\partial}{\partial t}\Psi = \hat{H}\Psi`,
  String.raw`S = k_B \ln \Omega`,
  String.raw`\lambda_\text{max} T = 2.898\times10^{-3}\,\text{m}\cdot\text{K}`,
  String.raw`\mathcal{Z} = \sum_{i} e^{-\beta E_i}`,
  String.raw`\mu = \frac{\partial F}{\partial N}`,

  // —— 程序 / 计算 ——
  String.raw`T(n) = 2T\!\left(\frac{n}{2}\right) + \mathcal{O}(n)`,
  String.raw`\sum_{i=0}^{n-1} 2^i = 2^n - 1`,

  // —— 化学 ——
  String.raw`\mathrm{N_2 + 3H_2 \rightleftharpoons 2NH_3}`,
  String.raw`\mathrm{CO_2 + H_2O \rightleftharpoons H_2CO_3}`,
  String.raw`\mathrm{CH_4 + 2O_2 \rightarrow CO_2 + 2H_2O}`,
  String.raw`\mathrm{2H_2 + O_2 \rightarrow 2H_2O}`,
  String.raw`\Delta G^\circ = -RT\ln K`,
  String.raw`k = A\exp\!\left(-\frac{E_a}{RT}\right)`,
  String.raw`\mathrm{pH} = -\log_{10}[\mathrm{H^+}]`,
  String.raw`N_A = 6.02214076\times10^{23}\,\mathrm{mol^{-1}}`,

  // —— 生物 / 医学 ——
  String.raw`\mathrm{ATP + H_2O \rightarrow ADP + P_i}`,
  String.raw`v = \frac{V_{\max}[S]}{K_m + [S]}`,
  String.raw`\psi(\mathbf{r},t) = \sum_{n} c_n \phi_n(\mathbf{r})e^{-iE_n t/\hbar}`,
  String.raw`\frac{dN}{dt} = rN\left(1-\frac{N}{K}\right)`,
  String.raw`\Delta\Delta C_t = 2^{-\Delta\Delta C_t}`,

  // —— 工程 / 热力 ——
  String.raw`\eta = 1 - \frac{T_c}{T_h}`,
  String.raw`\nabla^2\phi = 4\pi G\rho`,
  String.raw`\sigma = \frac{F}{A} = E\varepsilon`,
  String.raw`Q = mc\Delta T`,
  String.raw`P = \frac{1}{2}\rho v^2 + \rho g h`,
  String.raw`\mathbf{F} = \frac{1}{4\pi\varepsilon_0}\frac{q_1 q_2}{r^2}\hat{\mathbf{r}}`,

  // —— 概率 / 统计 ——
  String.raw`P(A\mid B) = \frac{P(B\mid A)P(A)}{P(B)}`,
  String.raw`\sigma^2 = \frac{1}{N}\sum_{i=1}^{N}(x_i - \mu)^2`,
  String.raw`\mathcal{N}(x\mid\mu,\sigma^2) = \frac{1}{\sqrt{2\pi\sigma^2}}e^{-\frac{(x-\mu)^2}{2\sigma^2}}`,
  String.raw`\mathbb{E}[X] = \sum_i x_i p_i`,
  String.raw`\mathrm{Cov}(X,Y) = \mathbb{E}[(X-\mu_X)(Y-\mu_Y)]`,

  // —— 更多数学 ——
  String.raw`\Gamma(z) = \int_0^\infty t^{z-1}e^{-t}\,dt`,
  String.raw`\sum_{n=1}^{\infty}\frac{1}{n^2} = \frac{\pi^2}{6}`,
  String.raw`\nabla \times \mathbf{F} = \left(\frac{\partial F_z}{\partial y} - \frac{\partial F_y}{\partial z}\right)\hat{\imath} + \cdots`,
  String.raw`\oint_{\partial S}\mathbf{F}\cdot d\mathbf{r} = \iint_S (\nabla\times\mathbf{F})\cdot d\mathbf{S}`,
  String.raw`e^{x} = \sum_{n=0}^{\infty}\frac{x^n}{n!}`,
  String.raw`\int_{-\infty}^{\infty} e^{-ax^2}\,dx = \sqrt{\frac{\pi}{a}}`,
  String.raw`\lambda = \frac{h}{p}`,
  String.raw`\alpha \approx \frac{1}{137.036}`,
  String.raw`c = 2.99792458\times10^{8}\,\mathrm{m/s}`,
  String.raw`\hbar = 1.054571817\times10^{-34}\,\mathrm{J\cdot s}`,
  String.raw`\frac{\partial \rho}{\partial t} + \nabla\cdot(\rho\mathbf{v}) = 0`,
  String.raw`\nabla^2 u = \frac{1}{c^2}\frac{\partial^2 u}{\partial t^2}`,
  String.raw`\det(A - \lambda I) = 0`,
  String.raw`\mathcal{L} = T - V`,
  String.raw`\frac{d}{dt}\frac{\partial L}{\partial \dot{q}_i} - \frac{\partial L}{\partial q_i} = 0`,
];

/** 确定性伪随机，保证每次构建图集完全一致 */
function makeRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

/** 转义 XML 文本 */
function escapeXml(s) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
}

let cachedAtlas = null;

/**
 * 生成整张公式图集 SVG 字符串。
 * 结果缓存在模块作用域，同一进程内只算一次（构建期多个页面会重复 import）。
 */
export function buildFormulaAtlas() {
  if (cachedAtlas) return cachedAtlas;

  const adaptor = liteAdaptor();
  RegisterHTMLHandler(adaptor);

  const tex = new TeX({ packages: AllPackages });
  // fontCache: 'none' 让每个公式自带 <defs>，方便独立裁剪进单元格
  const svg = new SVG({ fontCache: 'none' });
  const doc = mathjax.document('', { InputJax: tex, OutputJax: svg });

  const random = makeRandom(0x5eed1234);

  // 洗牌公式库，避免相邻单元格主题雷同
  const pool = FORMULAS.slice();
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }

  const cells = [];

  for (let i = 0; i < FORMULA_COUNT; i++) {
    const col = i % ATLAS_COLS;
    const row = Math.floor(i / ATLAS_COLS);
    const texSource = pool[i % pool.length];

    let inner = '';
    let vbWidth = 1000;
    let vbHeight = 300;
    let vbMinY = 0;

    try {
      const node = doc.convert(texSource, { display: true });
      const html = adaptor.outerHTML(node);
      // 只取 <svg>...</svg>，丢掉 mjx-container 外壳
      const match = html.match(/<svg[\s\S]*<\/svg>/);
      if (match) {
        inner = match[0];
        const vb = inner.match(/viewBox="([^"]+)"/);
        if (vb) {
          const parts = vb[1].trim().split(/\s+/).map(Number);
          if (parts.length === 4 && parts[2] > 0 && parts[3] > 0) {
            vbWidth = parts[2];
            vbHeight = parts[3];
            vbMinY = parts[1];
          }
        }
        // 去掉外层 svg 标签，只保留内部图元（内部已自带 scale(1,-1) 翻转）
        inner = inner.replace(/^<svg[^>]*>/, '').replace(/<\/svg>$/, '');
        // SVG 经 <img> 加载时 currentColor 不继承外部样式、默认是黑色，
        // 会变成黑底黑字。必须在这里硬编码成白色墨迹。
        inner = inner.replace(/currentColor/g, '#fff');
      }
    } catch {
      // 单个公式渲染失败不应该拖垮整个构建
      inner = '';
    }

    if (!inner) continue;

    // 单元格内留边距，公式按宽度等比缩放并居中
    const padX = CELL_W * 0.06;
    const padY = CELL_H * 0.14;
    const availW = CELL_W - padX * 2;
    const availH = CELL_H - padY * 2;

    const scale = Math.min(availW / vbWidth, availH / vbHeight);
    const drawW = vbWidth * scale;
    const drawH = vbHeight * scale;
    const offsetX = col * CELL_W + (CELL_W - drawW) / 2;
    const offsetY = row * CELL_H + (CELL_H - drawH) / 2;

    cells.push(
      `<svg x="${offsetX.toFixed(2)}" y="${offsetY.toFixed(2)}" width="${drawW.toFixed(2)}" height="${drawH.toFixed(2)}" ` +
        `viewBox="0 ${vbMinY.toFixed(2)} ${vbWidth.toFixed(2)} ${vbHeight.toFixed(2)}" preserveAspectRatio="xMidYMid meet">` +
        inner +
        `</svg>`
    );
  }

  const svgText =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${ATLAS_WIDTH}" height="${ATLAS_HEIGHT}" ` +
    `viewBox="0 0 ${ATLAS_WIDTH} ${ATLAS_HEIGHT}">` +
    `<rect width="100%" height="100%" fill="#000"/>` +
    `<g fill="#fff" stroke="#fff" color="#fff">${cells.join('')}</g>` +
    `</svg>`;

  cachedAtlas = svgText;
  return svgText;
}
