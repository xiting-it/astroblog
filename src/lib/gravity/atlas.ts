/**
 * 公式图集的运行时加载。
 *
 * 构建期生成的 SVG 通过 `?raw` 内联进来，这里把它转成 data URL、
 * 画进 canvas、再上传成 Three.js 纹理。这样首屏只需要一次额外的
 * 图片解码，不会多一个网络请求。
 */

import * as THREE from 'three';

export const ATLAS_WIDTH = 4096;
export const ATLAS_HEIGHT = 6144;

let cached: THREE.Texture | null = null;

/** 把 SVG 字符串转成纹理；失败时抛出，由调用方决定是否降级 */
export function loadAtlasTexture(svgMarkup: string): Promise<THREE.Texture> {
  if (cached) return Promise.resolve(cached);

  return new Promise((resolve, reject) => {
    const image = new Image();

    image.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = ATLAS_WIDTH;
        canvas.height = ATLAS_HEIGHT;

        const context = canvas.getContext('2d');
        if (!context) {
          reject(new Error('Canvas 2D 不可用'));
          return;
        }

        // SVG 里已经是黑底白字，直接画即可
        context.drawImage(image, 0, 0, canvas.width, canvas.height);

        const texture = new THREE.CanvasTexture(canvas);
        texture.wrapS = THREE.RepeatWrapping;
        texture.wrapT = THREE.RepeatWrapping;
        texture.minFilter = THREE.LinearMipmapLinearFilter;
        texture.magFilter = THREE.LinearFilter;
        texture.generateMipmaps = true;
        texture.needsUpdate = true;

        cached = texture;
        resolve(texture);
      } catch (error) {
        reject(error);
      }
    };

    image.onerror = () => reject(new Error('公式图集加载失败'));
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgMarkup)}`;
  });
}

export function disposeAtlasTexture() {
  cached?.dispose();
  cached = null;
}
