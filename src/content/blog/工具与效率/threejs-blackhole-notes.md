---
title: 用 Three.js 做一个还看得过去的黑洞
pubDate: 2026-02-03
description: 记录用 Three.js 搭建吸积盘与引力透镜效果的几个要点：着色器怎么写、性能怎么控制、移动端怎么降级。
category: 工具与效率
tags:
  - Three.js
  - WebGL
  - 性能优化
draft: false
---

## 吸积盘不是一个平面贴图

真实的吸积盘效果靠的是在 Fragment Shader 里叠加噪声和极坐标扭曲，而不是贴一张旋转的图片：

```glsl
float angle = atan(uv.y, uv.x);
float radius = length(uv);
float swirl = angle + radius * 4.0 - uTime * 0.6;
float n = noise(vec2(swirl, radius * 8.0));
```

:::caution
噪声函数在移动 GPU 上开销不小，fragment shader 里尽量减少 `noise()` 调用次数，能合并的采样尽量合并。
:::

## 性能降级策略

- 桌面端：完整粒子系统 + 后处理辉光
- 移动端（`<768px` 或检测到低端 GPU）：直接换成预渲染的静态帧或极简 Canvas2D 版本，不加载 Three.js 场景本体

```ts
const isLowPower = window.innerWidth < 768 || navigator.hardwareConcurrency <= 4;
if (isLowPower) {
  renderStaticFallback();
} else {
  initThreeScene();
}
```

> [!tip]
> `requestAnimationFrame` 节流到 30fps 在大多数移动设备上就足够平滑，没必要死磕 60fps。

## 内存清理容易被忽略

页面切换时一定要手动 dispose geometry、material 和 texture，否则在 SPA 式路由里内存会一路涨上去。
