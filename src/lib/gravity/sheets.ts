/**
 * 弯曲公式曲面。
 *
 * 每张曲面是一条沿路径扫出的带状网格，路径随相机移动而重算：
 * 从黑洞附近出发，绕到相机身后再包住整个画面。UV 用的是真实弧长，
 * 所以公式字形贴在弯折的面上不会被拉伸变形。
 */

import * as THREE from 'three';
import { SHEET_COUNT } from './constants';
import { sheetPath } from './curves';

interface SheetHandle {
  geometry: THREE.BufferGeometry;
  /** 每帧调用：按当前相机重算路径顶点与流动 UV */
  update: (camera: THREE.PerspectiveCamera, inverseWorld: THREE.Matrix4) => void;
}

export function createSheet(sheet: number, compact: boolean, mini: boolean): SheetHandle {
  const segments = mini ? 128 : compact ? 180 : 300;
  const acrossSegments = mini ? 8 : compact ? 12 : 20;
  const bezierSegments = mini ? 24 : 36;

  const rowSize = acrossSegments + 1;
  const totalRows = segments + 1 + bezierSegments;
  const vertexCount = totalRows * rowSize;

  const positions = new Float32Array(vertexCount * 3);
  const uvs = new Float32Array(vertexCount * 2);
  const flowUvs = new Float32Array(vertexCount * 2);
  const indices: number[] = [];

  // 初始静态形状（未变形），后续每帧再覆盖
  let accumulated = 0;
  let previous = sheetPath(sheet, 0, 0.5);

  for (let i = 0; i <= segments; i++) {
    const point = sheetPath(sheet, i / segments, 0.5);
    accumulated += Math.hypot(
      point[0] - previous[0],
      point[1] - previous[1],
      point[2] - previous[2]
    );
    previous = point;

    const left = sheetPath(sheet, i / segments, 0);
    const right = sheetPath(sheet, i / segments, 1);
    const width = Math.hypot(right[0] - left[0], right[1] - left[1], right[2] - left[2]);

    for (let j = 0; j <= acrossSegments; j++) {
      const index = i * rowSize + j;
      positions.set(sheetPath(sheet, i / segments, j / acrossSegments), index * 3);
      uvs.set([i / segments, j / acrossSegments], index * 2);
      flowUvs.set([accumulated, (j / acrossSegments - 0.5) * width], index * 2);
    }
  }

  const isClosed = sheet >= 7;

  const pushQuad = (a: number, b: number, flip: boolean) => {
    if (flip) {
      indices.push(a, b, a + 1, b, b + 1, a + 1);
    } else {
      indices.push(a, a + 1, b, b, a + 1, b + 1);
    }
  };

  for (let i = 0; i < segments; i++) {
    pushQuad(i * rowSize, (i + 1) * rowSize, sheet === 8);
  }

  // 封面曲面额外扫出一段贝塞尔延伸，把画面整个包住
  const tailStart = isClosed ? 0 : segments;

  for (let k = 1; k <= bezierSegments; k++) {
    const index = segments + k;
    const source = (k === 1 ? tailStart : index - 1) * rowSize;
    const target = index * rowSize;

    pushQuad(source, target, sheet >= 7 ? sheet !== 8 : sheet === 8);

    // 复制上一行顶点作为起点，随后由 update() 覆盖成真实位置
    for (let j = 0; j <= acrossSegments; j++) {
      const from = (tailStart * rowSize + j) * 3;
      const to = (target + j) * 3;
      positions.set(positions.subarray(from, from + 3), to);
      uvs.set([sheet >= 7 ? -k / bezierSegments : 1 + k / bezierSegments, j / acrossSegments], (target + j) * 2);
    }
  }

  const geometry = new THREE.BufferGeometry();
  const positionAttr = new THREE.BufferAttribute(positions, 3).setUsage(THREE.DynamicDrawUsage);
  const flowAttr = new THREE.BufferAttribute(flowUvs, 2).setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('position', positionAttr);
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geometry.setAttribute('aFlowUv', flowAttr);
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 100);

  const normalAttr = geometry.getAttribute('normal') as THREE.BufferAttribute;
  normalAttr.setUsage(THREE.DynamicDrawUsage);
  // —— 每帧重算路径 ——
  const surfacePoint = sheet >= 7 ? 0 : 1;
  const anchor = new THREE.Vector3(...sheetPath(sheet, surfacePoint, 0.5));
  const behind = new THREE.Vector3(...sheetPath(sheet, surfacePoint - (sheet >= 7 ? 0 : 0.001), 0.5));
  const tangent = anchor.clone().sub(behind).normalize();
  const acrossVector = new THREE.Vector3(...sheetPath(sheet, surfacePoint, 1)).sub(
    new THREE.Vector3(...sheetPath(sheet, surfacePoint, 0))
  );
  const acrossLength = acrossVector.length();

  const lastCenter = new THREE.Vector3();

  const scratchPoint = new THREE.Vector3();
  const scratchTangent = new THREE.Vector3();
  const scratchA = new THREE.Vector3();
  const scratchB = new THREE.Vector3();
  const scratchC = new THREE.Vector3();
  const scratchD = new THREE.Vector3();
  const scratchNormal = new THREE.Vector3();
  const scratchWorld = new THREE.Vector3();

  const lastRow = Array.from({ length: rowSize }, () => new THREE.Vector3());

  const isOffscreen = () =>
    lastRow.every((v) => v.z < -1) ||
    lastRow.every((v) => v.x < -1.1) ||
    lastRow.every((v) => v.x > 1.1) ||
    lastRow.every((v) => v.y < -1.1) ||
    lastRow.every((v) => v.y > 1.1);

  function update(camera: THREE.PerspectiveCamera, inverseWorld: THREE.Matrix4) {
    // 相机几乎没动就跳过重算，省掉大量三角函数
    if (lastCenter.distanceToSquared(camera.position) < 1e-4) return;
    lastCenter.copy(camera.position);

    const inv = inverseWorld;

    // 锚点与切线转到相机空间
    scratchPoint.copy(anchor).applyMatrix4(camera.matrixWorldInverse);
    scratchTangent.copy(tangent).transformDirection(inv).transformDirection(camera.matrixWorldInverse);

    const depth = -scratchPoint.z;
    const tanFov = Math.tan((camera.fov * Math.PI) / 360);

    // 曲面的远端控制点：始终落在相机前方足够远处，形成包裹感
    const farPoint = scratchC.copy(anchor).addScaledVector(tangent, Math.min(6, Math.max(0.4, Math.abs(depth) * 0.4)));
    const farDepth = -scratchPoint.z;

    if (farDepth <= 0) {
      scratchD.copy(scratchPoint).addScaledVector(scratchTangent, 60);
      scratchD.z = Math.max(25, scratchD.z);
    } else {
      const nx = scratchPoint.x / (Math.max(0.1, farDepth) * tanFov * camera.aspect);
      const ny = scratchPoint.y / (Math.max(0.1, farDepth) * tanFov);
      let ax = (scratchTangent.x * farDepth + scratchPoint.x) / camera.aspect;
      let ay = scratchTangent.y * farDepth + scratchPoint.y;

      if (Math.max(Math.abs(nx), Math.abs(ny)) > 1.1 || ax * nx + ay * ny < 0) {
        ax = nx;
        ay = ny;
      }
      if (Math.hypot(ax, ay) < 0.001) {
        ax = Math.cos(sheet * 1.7);
        ay = Math.sin(sheet * 1.7);
      }

      const distance = Math.max(38, farDepth + 28);
      const spread = 1.55 + acrossLength / (Math.max(10, distance - acrossLength) * tanFov * Math.min(camera.aspect, 1));
      const angle = Math.atan2(ay, ax);

      scratchD.set(
        Math.cos(angle) * spread * Math.SQRT2 * distance * tanFov * camera.aspect,
        Math.sin(angle) * spread * Math.SQRT2 * distance * tanFov,
        -distance
      );
    }

    scratchD.applyMatrix4(camera.matrixWorld).applyMatrix4(inv);
    scratchB.copy(anchor).lerp(scratchD, 0.72);

    geometry.boundingSphere!.radius = Math.max(
      60,
      scratchD.length() + acrossLength,
      farPoint.length() + acrossLength,
      scratchB.length() + acrossLength
    );

    // 沿三次贝塞尔采样，累积真实弧长
    let travelled = 0;
    scratchA.copy(anchor);

    for (let k = 1; k <= bezierSegments; k++) {
      const u = k / bezierSegments;
      const iu = 1 - u;
      const row = segments + k;

      scratchWorld
        .copy(anchor)
        .multiplyScalar(iu * iu * iu)
        .addScaledVector(farPoint, 3 * iu * iu * u)
        .addScaledVector(scratchB, 3 * iu * u * u)
        .addScaledVector(scratchD, u * u * u);

      travelled += scratchWorld.distanceTo(scratchA);
      scratchA.copy(scratchWorld);

      scratchC
        .copy(farPoint)
        .sub(anchor)
        .multiplyScalar(3 * iu * iu)
        .addScaledVector(scratchNormal.copy(scratchB).sub(farPoint), 6 * iu * u)
        .addScaledVector(scratchNormal.copy(scratchD).sub(scratchB), 3 * u * u);

      scratchNormal.crossVectors(scratchC, acrossVector).normalize().multiplyScalar(sheet >= 7 ? (sheet === 8 ? -1 : 1) : -1);

      for (let j = 0; j <= acrossSegments; j++) {
        const index = row * rowSize + j;
        scratchWorld
          .copy(scratchA)
          .addScaledVector(acrossVector, j / acrossSegments - 0.5);

        positions[index * 3] = scratchWorld.x;
        positions[index * 3 + 1] = scratchWorld.y;
        positions[index * 3 + 2] = scratchWorld.z;
        normalAttr.setXYZ(index, scratchNormal.x, scratchNormal.y, scratchNormal.z);

        flowUvs[index * 2] = accumulated + (sheet >= 7 ? 0 : travelled);
        flowUvs[index * 2 + 1] = (j / acrossSegments - 0.5) * acrossLength;

        if (k === bezierSegments) {
          lastRow[j].copy(scratchWorld).applyMatrix4(inv).applyMatrix4(camera.matrixWorldInverse);
          if (lastRow[j].z >= 0) {
            lastRow[j].set(0, 0, -2);
          } else {
            lastRow[j].copy(scratchWorld).applyMatrix4(inv).project(camera);
          }
        }
      }
    }

    // 主路径顶点保持初始形状不动，只有延伸段是动态的
    const offset = (segments + 1) * rowSize;
    positionAttr.addUpdateRange(offset * 3, bezierSegments * rowSize * 3);
    positionAttr.needsUpdate = true;
    flowAttr.addUpdateRange(offset * 2, bezierSegments * rowSize * 2);
    flowAttr.needsUpdate = true;
    normalAttr.addUpdateRange(offset * 3, bezierSegments * rowSize * 3);
    normalAttr.needsUpdate = true;

    return isOffscreen();
  }

  // 初始化时先跑一次，避免首帧顶点全在原点
  lastCenter.set(Number.NaN, Number.NaN, Number.NaN);

  return { geometry, update };
}

/** 一次性建好全部曲面 */
export function createSheets(compact: boolean, mini: boolean) {
  return Array.from({ length: SHEET_COUNT }, (_, i) => createSheet(i, compact, mini));
}
