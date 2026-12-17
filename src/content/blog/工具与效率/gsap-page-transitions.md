---
title: GSAP 配合 Astro ClientRouter 做无缝转场
pubDate: 2026-03-18
description: Astro 的 ClientRouter 提供了转场的时机，但动画细节还是要交给 GSAP。记录几个常见坑和处理方式。
category: 工具与效率
tags:
  - GSAP
  - Astro
  - 动画
draft: false
---

## astro:page-load 和 astro:before-swap

`ClientRouter` 在切页时会触发一串事件，最常用的两个：

- `astro:before-swap` —— DOM 替换之前，适合做退场动画
- `astro:page-load` —— 新页面脚本执行后，适合做入场动画和重新绑定监听器

```js
document.addEventListener('astro:page-load', () => {
  gsap.from('.post-card', {
    y: 24,
    opacity: 0,
    stagger: 0.06,
    duration: 0.5,
    ease: 'power2.out',
  });
});
```

:::danger
`astro:page-load` 在每次转场后都会触发，包括浏览器前进/后退。如果监听器里有一次性逻辑（比如初始化 Three.js 场景），一定要先判断是否已经初始化过，否则会重复创建场景造成内存泄漏。
:::

## 转场期间避免白屏的关键

ClientRouter 默认的 `transition:animate` 已经能处理大部分淡入淡出，但如果要做更复杂的动画（比如黑洞吞噬式转场），需要自己接管：

```astro
<div transition:persist transition:name="blackhole-scene">
  <canvas id="bh-canvas"></canvas>
</div>
```

`transition:persist` 可以让某个 DOM 节点跨页面保留状态，不被重新创建，这对需要维持 WebGL 上下文的场景非常关键。

> [!note]
> 永久保留的节点要谨慎使用，否则多个页面之间的布局差异会导致该节点位置跳动。
