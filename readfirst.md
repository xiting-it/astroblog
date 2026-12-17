# AstroBlog 项目架构详解

> 本文档描述**当前实际代码**。历史上从 NexT Muse → Starlight 浅色 → 黑洞暗色主题迁移过两轮，
> 若你看到 `NextLayout` / `NextHeader` / `public/css/next.css` 之类的旧名字，说明那是过时资料。

## 一、整体技术栈

- **框架**：Astro 6.3 + MDX，`output: 'static'`，`build.format: 'directory'`
- **样式**：Tailwind v4（`@tailwindcss/vite`）+ `src/styles/global.css` 里的 `@theme` 变量
- **3D**：three.js 0.180 + `three/examples/jsm/postprocessing`
- **动画**：GSAP（转场）+ 纯 CSS 过渡（滚动入场）
- **数学排版**：MathJax 3（**构建期**生成公式图集，运行时不加载）
- **部署**：Cloudflare Pages
- **语言**：TypeScript

## 二、目录结构

```
astroblog/
├── src/
│   ├── components/
│   │   ├── NavBar.astro            # 头部 + 导航（读 yaml 的 header / navigation）
│   │   ├── SiteFooter.astro        # 页脚（备案信息硬编码）
│   │   ├── PostCard.astro          # 文章卡片（含 3D 倾斜）
│   │   ├── TerminalSearch.astro    # 终端风搜索弹窗（⌘K）
│   │   ├── Giscus.astro            # 评论（懒加载）
│   │   ├── CategoryTabs.astro      # 分类 Tab 自动轮播
│   │   ├── StatBars.astro          # 写作统计条形图
│   │   ├── QuoteCarousel.astro     # 引言轮播
│   │   ├── gravity/
│   │   │   └── LandingGravity.astro  # 落地页 WebGL 挂载点 + CSS 降级
│   │   └── ...
│   ├── layouts/
│   │   └── BaseLayout.astro        # 唯一主布局
│   ├── lib/
│   │   ├── config.ts               # 加载 site-config.yaml
│   │   ├── search-index.ts         # 构建期生成搜索索引
│   │   ├── tags.ts                 # 标签名规范化
│   │   ├── formula-atlas.mjs       # 构建期用 MathJax 生成公式图集
│   │   └── gravity/                # 黑洞场景
│   │       ├── constants.ts        # 视界半径 / 相机关键帧 / 图集网格
│   │       ├── curves.ts           # Catmull-Rom 插值 + 曲面路径函数
│   │       ├── shaders.ts          # 全部 GLSL
│   │       ├── sheets.ts           # 弯曲公式曲面几何
│   │       ├── background.ts       # 星云 / 星点 / 实例化公式卡片
│   │       ├── atlas.ts            # SVG → CanvasTexture
│   │       └── scene.ts            # 场景总装
│   ├── scripts/
│   │   └── reveal.ts               # IntersectionObserver 滚动入场
│   ├── pages/
│   │   ├── index.astro             # 黑洞落地页（800vh 滚动叙事）
│   │   ├── home.astro              # 文章列表第 1 页
│   │   ├── page/[page].astro       # 第 2 页起
│   │   ├── blog/[...slug].astro    # 文章详情
│   │   ├── tags.astro + tags/[tag].astro
│   │   ├── categories.astro + categories/[category].astro
│   │   ├── archive.astro / search.astro / about.astro / 404.astro
│   ├── content/blog/**/*.{md,mdx}
│   ├── content.config.ts
│   └── styles/global.css
├── site-config.yaml
├── astro.config.mjs
├── remark-custom-blockquotes.js     # Aside 容器（:::note 与 > [!note] 两种语法）
├── vite-plugin-formula-atlas.mjs    # 虚拟模块 virtual:formula-atlas
└── wrangler.toml
```

## 三、路由

| 路径 | 说明 |
|---|---|
| `/` | **黑洞落地页**，800vh 滚动驱动镜头，滚到底自动跳 `/home` |
| `/home` | 文章列表第 1 页（每页 5 篇） |
| `/page/[N]` | 第 2 页起 |
| `/blog/[...slug]` | 文章详情，URL 为 `/blog/{id}/`（id 不含 `.md`，目录名会进 URL） |
| `/archive`、`/categories`、`/tags`、`/about`、`/search` | 常规页 |

> 注意：首页不是文章列表，列表在 `/home`。

## 四、配置

### `site-config.yaml`（单一配置源）

经 `src/lib/config.ts` 的 `loadConfig()` 读取并做模块级缓存，缺 `site` 字段直接抛错（fail fast）。

- `site` — 标题、描述、关键词、作者
- `header` — 头部标题与副标题
- `navigation` — 导航菜单
- `search` — 开关与占位符（当前未被代码读取，预留）
- `comment.giscus` — 仓库、分类、主题等

> 已移除的字段：`background`（png/mp4/player 背景模式）、`comment.giscus.darkTheme`。
> 全站只有暗色，不做亮暗切换。

### `astro.config.mjs`

- `syntaxHighlight: false` — 构建期不高亮，客户端 highlight.js 处理
- `vite.plugins` — `tailwindcss()` + `formulaAtlasPlugin()`
- `vite.optimizeDeps.include` — **必须**列全 three 的 postprocessing 子路径，否则 dev 会 504

## 五、黑洞场景（重点）

落地页的视觉**不是**气体或粒子模拟，吸积盘的每一道光都是**数学公式字形本身**。

### 数据流

```
src/lib/formula-atlas.mjs  (构建期，MathJax)
  → 48 个公式 → 4096×3072 SVG（4 列 × 12 行，白字黑底）
  → vite-plugin-formula-atlas.mjs 暴露为 virtual:formula-atlas
  → 浏览器端 atlas.ts：<img> 解码 → canvas → CanvasTexture
  → 所有着色器采样这张图的 R 通道当墨迹遮罩
```

### 图层（由后到前）

1. 星云尘埃球（BackSide，噪声银河带）
2. 星点粒子（6.5 万点，含十字光芒的「英雄星」）
3. **吸积盘 ray-march**（全屏 quad，加法混合）
4. 9 张弯曲公式曲面（沿螺旋扫出的带状网格，UV 用真实弧长）
5. 实例化公式卡片（168 张，沿螺旋飞入视界）
6. 黑洞遮挡球（只写深度不写颜色）

### 关键算法

- **测地线积分**：`acceleration = -1.14 * h² * p / r⁵`，144 步（低性能 112 步）
- **盘面命中**：检测 `p.y * next.y < 0`，穿越点用线性插值求精确位置
- **相机**：`KEY_T/THETA/ELEVATION/RADIUS` 六段关键帧，Fritsch–Carlson 单调三次插值防过冲
- **黑洞拖拽**：`uHole` 偏移经 16 步速度场积分施加到所有顶点（一次性平移会让雅可比矩阵变负，把曲面折成尖刺）

### 降级

- 视口宽度 < 768px 或 WebGL 不可用 → 不初始化 Three.js，露出 CSS 静态吸积盘
- `prefers-reduced-motion` → 动画速度降到 0.13 倍
- 首帧渲染完成前容器 opacity 为 0，避免黑屏闪烁

## 六、Markdown 扩展

`remark-custom-blockquotes.js` 同时支持两种语法，渲染结果一致：

```markdown
:::note
备注
:::
```

```markdown
> [!note]
> 备注
```

支持 `note` / `tip` / `caution` / `danger` 四种，统一渲染成 `<aside class="aside aside-xxx">`，
标题文字由 CSS `::before` 注入 Font Awesome 字形，**不是真实文本节点**。

## 七、样式约定

- **配色**：`--color-ink-950`（最深）到 `--color-ink-50`（最浅）灰阶阶梯，强调色 `--color-accent` 是近白灰 `#f5f5f7`
- **字体**：系统字体栈（`-apple-system` / `PingFang SC` / `Microsoft YaHei`），代码用 `ui-monospace` / `SF Mono` / `Consolas`
- **唯一例外**：吸积盘使用暖白金 `#dec79b` ~ `#f5e6c8`，这是刻意的视觉焦点

## 八、已知约定与坑

- **标签名必须过 `normalizeTag()`**：Obsidian 风格的 `#概念` 若直接拼 URL 会变成 `/tags/#概念/`，浏览器当锚点处理，永远跳不到
- **统计页面必须过滤 draft**：`tags.astro` / `categories.astro` 已修
- **PostCard 不再是整卡 `<a>`**：内部有分类链接，嵌套 `<a>` 非法，改用绝对定位的覆盖层链接
- **`script` 标签**：非模块的内联脚本必须加 `is:inline`
- **Astro 脚本里不要用内联 `type` 修饰符**：`import { foo, type Bar }` 会导致整块 script 解析失败，拆成 `import type`
- **scroll 监听要防重复绑定**：ClientRouter 每次转场都会重跑 `initScrollUI`

## 九、常用命令

```bash
npm run dev      # 开发服务器 http://localhost:4321
npm run build    # 构建（含 astro check）
npm run preview  # 预览产物
```

## 十、部署

- 推送 `main` 到 GitHub → Cloudflare Pages 自动构建
- 域名：`blog.xiting3.xyz` / `blog.xitingit.top`
- 配置见 `wrangler.toml` 与 `public/_headers`
