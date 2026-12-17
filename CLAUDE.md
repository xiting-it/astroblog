# CLAUDE.md

Claude Code 在本仓库工作时的指引。

> 详细架构说明见 [readfirst.md](./readfirst.md)。硬性约定与 AGENTS.md 一致。

## 项目概述

Astro 6 静态博客，中文内容为主，暗色黑洞主题，部署 Cloudflare Pages。
**首页 `/` 是黑洞落地页，文章列表在 `/home`。**

## 核心架构

### 内容集合（`src/content.config.ts`）

只有 `blog` 集合，`glob` 加载 `src/content/blog/**/*.{md,mdx}`。

Frontmatter：
- 必填：`title`、`pubDate`、`description`
- 选填：`category`、`tags`、`updatedDate`、`backgroundImage`、`draft`

文章 URL：`/blog/{id}/`，id 是相对路径去掉扩展名，**目录名会进 URL**
（`AI扫盲/aiabstract.md` → `/blog/AI扫盲/aiabstract/`）。

### 配置（`site-config.yaml`）

单一配置源，经 `src/lib/config.ts` 的 `loadConfig()` 读取并缓存，加载失败直接抛错。
字段：`site` / `header` / `navigation` / `search` / `comment`。
页脚备案信息硬编码在 `SiteFooter.astro`，不走 yaml。

### 布局

`BaseLayout.astro` 是唯一主布局，提供 SEO meta、ClientRouter、导航、页脚、
搜索弹窗、返回顶部、阅读进度条、代码高亮与复制按钮。

Props：`title`、`description`、`showProgress`、`bare`。
`bare` 用于落地页，剥掉导航 / 页脚 / 搜索。

### 关键组件

| 组件 | 用途 |
|---|---|
| `NavBar.astro` | 头部 + 导航（读 yaml 的 `header` / `navigation`） |
| `SiteFooter.astro` | 页脚（备案、CDN、版权，硬编码） |
| `PostCard.astro` | 文章卡片，含 3D 倾斜 |
| `TerminalSearch.astro` | 终端风搜索弹窗（⌘K 唤起） |
| `Giscus.astro` | 评论，懒加载 |
| `CategoryTabs.astro` | 分类 Tab 自动轮播（6s 进度条） |
| `StatBars.astro` | 写作统计条形图 |
| `QuoteCarousel.astro` | 引言轮播 |

### 黑洞场景（`src/lib/gravity/`）

落地页视觉全部来自**数学公式字形**，没有气体或粒子盘。

- `formula-atlas.mjs` 在**构建期**用 MathJax 生成 48 个公式的图集 SVG
- 通过 `virtual:formula-atlas` 虚拟模块注入，运行时转成 CanvasTexture
- `shaders.ts` 里所有图层都采样这张图的 R 通道
- 相机由 `KEY_T/THETA/ELEVATION/RADIUS` 六段关键帧驱动

改动坐标、半径、相机曲线请改 `constants.ts`，不要去着色器里翻魔数。

### Markdown 扩展

`remark-custom-blockquotes.js` 同时支持 `:::note` 和 Obsidian 的 `> [!note]`，
渲染成 `<aside class="aside aside-xxx">`，标题由 CSS `::before` 注入。

### 样式

`src/styles/global.css` 用 Tailwind v4 的 `@theme` 定义 `--color-ink-*` 灰阶。
强调色是近白灰，**唯一允许的暖色**是吸积盘的金白（`#dec79b` ~ `#f5e6c8`）。

## 硬性约定（踩过坑的）

1. **非模块内联脚本必须加 `is:inline`**，否则 Astro 当模块处理导致不执行。
2. **Astro `<script>` 里禁止内联 `type` 修饰符**：`import { foo, type Bar }` 会让整块脚本解析失败，
   报出几十条无关的 "Cannot find name"。拆成单独的 `import type { Bar }`。
3. **新增 three.js postprocessing 子路径后**，必须同步加进 `astro.config.mjs` 的
   `vite.optimizeDeps.include`，否则 dev 反复 504 Outdated Optimize Dep。
4. **标签名一律过 `normalizeTag()`**（`src/lib/tags.ts`）。Obsidian 风格 `#概念` 直接拼 URL
   会变成 `/tags/#概念/`，浏览器当锚点，永远 404。
5. **列表 / 统计页必须过滤 `draft`**，口径要和详情页一致。
6. **不要嵌套 `<a>`**。`PostCard` 用绝对定位的覆盖层链接实现整卡可点，
   分类链接靠 z-index 浮在上面。
7. **scroll 监听要防重复绑定**，ClientRouter 每次转场都会重跑初始化函数。
8. 代码高亮在客户端做（`syntaxHighlight: false`），主题是 tokyo-night-dark。

## 常用命令

```bash
npm run dev      # localhost:4321
npm run build    # astro check && astro build
npm run preview
```

## 部署

推送 `main` 到 GitHub → Cloudflare Pages 自动构建。
域名 `blog.xiting3.xyz` / `blog.xitingit.top`，配置见 `wrangler.toml` 与 `public/_headers`。
