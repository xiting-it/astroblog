import { defineConfig } from 'astro/config';
import mdx from '@astrojs/mdx';
import remarkDirective from 'remark-directive';
import tailwindcss from '@tailwindcss/vite';
import { customBlockquotes } from './remark-custom-blockquotes.js';
import { formulaAtlasPlugin } from './vite-plugin-formula-atlas.mjs';

export default defineConfig({
  integrations: [
    mdx(),
  ],
  markdown: {
    remarkPlugins: [remarkDirective, customBlockquotes],
    // 代码高亮由 BaseLayout 加载的 highlight.js (CDN) 在客户端渲染，关闭构建期 shiki 避免重复处理
    syntaxHighlight: false,
    gfm: true, // 支持 GitHub Flavored Markdown
    smartypants: true, // 智能标点符号
  },
  output: 'static',
  site: 'https://blog.xiting3.xyz',
  devToolbar: {
    enabled: false,
  },
  vite: {
    plugins: [tailwindcss(), formulaAtlasPlugin()],
    // three 的 postprocessing 子路径在 dev 下会被反复重新优化，
    // 显式预打包避免 504 Outdated Optimize Dep
    optimizeDeps: {
      include: [
        'three',
        'three/examples/jsm/postprocessing/EffectComposer.js',
        'three/examples/jsm/postprocessing/RenderPass.js',
        'three/examples/jsm/postprocessing/ShaderPass.js',
        'three/examples/jsm/postprocessing/UnrealBloomPass.js',
        'three/examples/jsm/postprocessing/OutputPass.js',
      ],
    },
    server: {
      port: 4321,
    },
    resolve: {
      alias: {
        '@': './src',
      },
    },
  },
  build: {
    format: 'directory', // 使用目录格式，URL 更清晰
  },
  experimental: {
    clientPrerender: true, // 启用客户端预渲染
  },
});
