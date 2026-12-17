import * as THREE from 'three';

export const DEFAULT_ATLAS_URL = '/assets/math-atlas.svg';
export const ATLAS_BASE_WIDTH = 4096;
export const ATLAS_BASE_HEIGHT = 3072;

let cachedImage: HTMLImageElement | undefined;
let cachedUrl: string | undefined;
let inflightLoad: Promise<void> | undefined;

/**
 * Preloads the SVG formula atlas into an Image element before WebGL scene creation.
 */
export function prepareGravityScene(atlasUrl = DEFAULT_ATLAS_URL): Promise<void> {
  if (cachedImage && cachedUrl === atlasUrl) {
    return Promise.resolve();
  }

  if (cachedUrl !== atlasUrl) {
    cachedImage = undefined;
    inflightLoad = undefined;
    cachedUrl = atlasUrl;
  }

  inflightLoad ||= (async () => {
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('Formula artwork unavailable'));
      img.src = atlasUrl;
    });
    cachedImage = img;
  })().catch((error) => {
    inflightLoad = undefined;
    throw error;
  });

  return inflightLoad;
}

/**
 * Rasterizes the preloaded SVG atlas onto an offscreen canvas and wraps it in a repeating CanvasTexture.
 */
export function createAtlasTexture(width = ATLAS_BASE_WIDTH): THREE.CanvasTexture {
  if (!cachedImage) {
    throw new Error('Formula artwork must be prepared before scene creation');
  }

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = Math.round((ATLAS_BASE_HEIGHT * width) / ATLAS_BASE_WIDTH);

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D unavailable');
  }

  ctx.drawImage(cachedImage, 0, 0, canvas.width, canvas.height);

  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  return texture;
}
