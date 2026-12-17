import * as THREE from 'three';
import { evaluateSheetPoint, type Vec3Tuple } from './curves';
import { displaceByGravityField } from './shaders';

export interface DynamicSheetHandle {
  geometry: THREE.BufferGeometry;
  updateField(holeOffset: THREE.Vector3): void;
  update(camera: THREE.PerspectiveCamera, fieldMatrixWorld: THREE.Matrix4, dt?: number): boolean;
}

/**
 * Builds one of the 9 curved formula sheets with a dynamic cubic-Bezier extension tail
 * that smoothly steers its outer edge outside the camera frustum so no abrupt cutoffs appear.
 */
export function createDynamicSheet(
  sheetIndex: number,
  isCompact: boolean,
  isMiniTool = false,
): DynamicSheetHandle {
  const lengthSegments = isMiniTool ? 128 : isCompact ? 180 : 300;
  const widthSegments = isMiniTool ? 8 : isCompact ? 12 : 20;
  const tailSegments = isMiniTool ? 24 : 36;
  const stride = widthSegments + 1;
  const vertexCount = (lengthSegments + 1 + tailSegments) * stride;

  const positions = new Float32Array(vertexCount * 3);
  const uvs = new Float32Array(vertexCount * 2);
  const flowUvs = new Float32Array(vertexCount * 2);
  const indices: number[] = [];

  let totalArcLength = 0;
  let prevCenter = evaluateSheetPoint(sheetIndex, 0, 0.5);

  for (let s = 0; s <= lengthSegments; s++) {
    const u = s / lengthSegments;
    const center = evaluateSheetPoint(sheetIndex, u, 0.5);
    totalArcLength += Math.hypot(
      center[0] - prevCenter[0],
      center[1] - prevCenter[1],
      center[2] - prevCenter[2],
    );
    prevCenter = center;

    const leftEdge = evaluateSheetPoint(sheetIndex, u, 0);
    const rightEdge = evaluateSheetPoint(sheetIndex, u, 1);
    const crossWidth = Math.hypot(
      rightEdge[0] - leftEdge[0],
      rightEdge[1] - leftEdge[1],
      rightEdge[2] - leftEdge[2],
    );

    for (let w = 0; w <= widthSegments; w++) {
      const v = w / widthSegments;
      const idx = s * stride + w;
      positions.set(evaluateSheetPoint(sheetIndex, u, v), idx * 3);
      uvs.set([u, v], idx * 2);
      flowUvs.set([totalArcLength, (v - 0.5) * crossWidth], idx * 2);
    }
  }

  const isCorridor = sheetIndex >= 7;
  const anchorRow = isCorridor ? 0 : lengthSegments;
  const anchorArc = isCorridor ? 0 : totalArcLength;
  const tailDirection = isCorridor ? -1 : 1;

  const pushQuadStrip = (rowA: number, rowB: number, flipWinding: boolean) => {
    for (let w = 0; w < widthSegments; w++) {
      if (flipWinding) {
        indices.push(rowA + w, rowB + w, rowA + w + 1, rowB + w, rowB + w + 1, rowA + w + 1);
      } else {
        indices.push(rowA + w, rowA + w + 1, rowB + w, rowB + w, rowA + w + 1, rowB + w + 1);
      }
    }
  };

  for (let s = 0; s < lengthSegments; s++) {
    pushQuadStrip(s * stride, (s + 1) * stride, sheetIndex === 8);
  }

  for (let t = 1; t <= tailSegments; t++) {
    const row = lengthSegments + t;
    pushQuadStrip(
      (t === 1 ? anchorRow : row - 1) * stride,
      row * stride,
      isCorridor ? sheetIndex !== 8 : sheetIndex === 8,
    );
    for (let w = 0; w <= widthSegments; w++) {
      positions.set(
        positions.subarray((anchorRow * stride + w) * 3, (anchorRow * stride + w) * 3 + 3),
        (row * stride + w) * 3,
      );
      uvs.set([isCorridor ? -t / tailSegments : 1 + t / tailSegments, w / widthSegments], (row * stride + w) * 2);
    }
  }

  const geometry = new THREE.BufferGeometry();
  const positionAttr = new THREE.BufferAttribute(positions, 3).setUsage(THREE.DynamicDrawUsage);
  const flowUvAttr = new THREE.BufferAttribute(flowUvs, 2).setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('position', positionAttr);
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geometry.setAttribute('aFlowUv', flowUvAttr);
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 100);

  const normalAttr = geometry.getAttribute('normal') as THREE.BufferAttribute;
  normalAttr.setUsage(THREE.DynamicDrawUsage);

  const anchorU = isCorridor ? 0 : 1;
  const anchorPoint = new THREE.Vector3(...evaluateSheetPoint(sheetIndex, anchorU, 0.5));
  const neighborPoint = new THREE.Vector3(
    ...evaluateSheetPoint(sheetIndex, anchorU - tailDirection * 0.001, 0.5),
  );
  const anchorTangent = anchorPoint.clone().sub(neighborPoint).normalize();
  const anchorSpan = new THREE.Vector3(...evaluateSheetPoint(sheetIndex, anchorU, 1)).sub(
    new THREE.Vector3(...evaluateSheetPoint(sheetIndex, anchorU, 0)),
  );
  const anchorWidth = anchorSpan.length();

  const invFieldMatrix = new THREE.Matrix4();
  const viewAnchor = new THREE.Vector3();
  const viewTangent = new THREE.Vector3();
  const ctrl1 = new THREE.Vector3();
  const ctrl2 = new THREE.Vector3();
  const endTarget = new THREE.Vector3();
  const curvePos = new THREE.Vector3();
  const prevCurvePos = new THREE.Vector3();
  const curveDeriv = new THREE.Vector3();
  const curveNormal = new THREE.Vector3();
  const tempVec = new THREE.Vector3();
  const projectedEnds = Array.from({ length: stride }, () => new THREE.Vector3());

  let smoothedExitAngle: number | undefined;

  const isEndOffscreen = (): boolean =>
    projectedEnds.every((p) => p.z < -1) ||
    projectedEnds.every((p) => p.x < -1.1) ||
    projectedEnds.every((p) => p.x > 1.1) ||
    projectedEnds.every((p) => p.y < -1.1) ||
    projectedEnds.every((p) => p.y > 1.1);

  const lastHoleOffset = new THREE.Vector3();
  const displacedArcs = new Float32Array(lengthSegments + 1);
  const displacedWidths = new Float32Array(lengthSegments + 1);
  const holeTuple: Vec3Tuple = [0, 0, 0];
  const rawTuple: Vec3Tuple = [0, 0, 0];
  const centerOut: Vec3Tuple = [0, 0, 0];
  const leftOut: Vec3Tuple = [0, 0, 0];
  const rightOut: Vec3Tuple = [0, 0, 0];

  const sampleDisplaced = (row: number, col: number, out: Vec3Tuple) => {
    const offset = (row * stride + col) * 3;
    rawTuple[0] = positions[offset];
    rawTuple[1] = positions[offset + 1];
    rawTuple[2] = positions[offset + 2];
    displaceByGravityField(rawTuple, holeTuple, out);
  };

  return {
    geometry,
    updateField(holeOffset) {
      if (lastHoleOffset.distanceToSquared(holeOffset) < 1e-4) return;
      lastHoleOffset.copy(holeOffset);
      holeTuple[0] = holeOffset.x;
      holeTuple[1] = holeOffset.y;
      holeTuple[2] = holeOffset.z;

      let runningArc = 0;
      let prevX = 0;
      let prevY = 0;
      let prevZ = 0;

      for (let s = 0; s <= lengthSegments; s++) {
        sampleDisplaced(s, widthSegments / 2, centerOut);
        if (s > 0) {
          runningArc += Math.hypot(centerOut[0] - prevX, centerOut[1] - prevY, centerOut[2] - prevZ);
        }
        prevX = centerOut[0];
        prevY = centerOut[1];
        prevZ = centerOut[2];
        displacedArcs[s] = runningArc;

        sampleDisplaced(s, 0, leftOut);
        sampleDisplaced(s, widthSegments, rightOut);
        displacedWidths[s] = Math.hypot(
          rightOut[0] - leftOut[0],
          rightOut[1] - leftOut[1],
          rightOut[2] - leftOut[2],
        );
      }

      const arcShift = isCorridor ? 0 : anchorArc - runningArc;
      for (let s = 0; s <= lengthSegments; s++) {
        for (let w = 0; w <= widthSegments; w++) {
          const offset = (s * stride + w) * 2;
          flowUvs[offset] = displacedArcs[s] + arcShift;
          flowUvs[offset + 1] = (w / widthSegments - 0.5) * displacedWidths[s];
        }
      }
      flowUvAttr.addUpdateRange(0, (lengthSegments + 1) * stride * 2);
      flowUvAttr.needsUpdate = true;
    },
    update(camera, fieldMatrixWorld, dt = 1) {
      invFieldMatrix.copy(fieldMatrixWorld).invert();
      viewAnchor.copy(anchorPoint).applyMatrix4(fieldMatrixWorld).applyMatrix4(camera.matrixWorldInverse);
      viewTangent
        .copy(anchorTangent)
        .transformDirection(fieldMatrixWorld)
        .transformDirection(camera.matrixWorldInverse);

      const depth = -viewAnchor.z;
      const tanHalfFov = Math.tan((camera.fov * Math.PI) / 360);
      const handleDist = Math.min(6, Math.max(0.4, Math.abs(depth) * 0.4));
      ctrl1.copy(anchorPoint).addScaledVector(anchorTangent, handleDist);

      if (depth <= 0) {
        endTarget.copy(viewAnchor).addScaledVector(viewTangent, 60);
        endTarget.z = Math.max(25, endTarget.z);
      } else {
        const ndcX = viewAnchor.x / (Math.max(0.1, depth) * tanHalfFov * camera.aspect);
        const ndcY = viewAnchor.y / (Math.max(0.1, depth) * tanHalfFov);
        let dirX = (viewTangent.x * depth + viewAnchor.x * viewTangent.z) / camera.aspect;
        let dirY = viewTangent.y * depth + viewAnchor.y * viewTangent.z;
        if (Math.max(Math.abs(ndcX), Math.abs(ndcY)) > 1.1 || dirX * ndcX + dirY * ndcY < 0) {
          dirX = ndcX;
          dirY = ndcY;
        }
        if (Math.hypot(dirX, dirY) < 0.001) {
          dirX = Math.cos(sheetIndex * 1.7);
          dirY = Math.sin(sheetIndex * 1.7);
        }

        const farDepth = Math.max(38, depth + 28);
        const exitMargin = 1.55 + anchorWidth / (Math.max(10, farDepth - anchorWidth) * tanHalfFov * Math.min(camera.aspect, 1));
        const rawAngle = Math.atan2(dirY, dirX);
        if (smoothedExitAngle === undefined) {
          smoothedExitAngle = rawAngle;
        }
        const angleDelta = Math.atan2(
          Math.sin(rawAngle - smoothedExitAngle),
          Math.cos(rawAngle - smoothedExitAngle),
        );
        smoothedExitAngle += angleDelta * (1 - Math.exp(-dt * 5));

        const exitX = Math.cos(smoothedExitAngle) * exitMargin * Math.SQRT2;
        const exitY = Math.sin(smoothedExitAngle) * exitMargin * Math.SQRT2;
        endTarget.set(exitX * farDepth * tanHalfFov * camera.aspect, exitY * farDepth * tanHalfFov, -farDepth);
      }

      endTarget.applyMatrix4(camera.matrixWorld).applyMatrix4(invFieldMatrix);
      ctrl2.copy(anchorPoint).lerp(endTarget, 0.72);
      geometry.boundingSphere!.radius = Math.max(
        60,
        endTarget.length() + anchorWidth,
        ctrl1.length() + anchorWidth,
        ctrl2.length() + anchorWidth,
      );
      prevCurvePos.copy(anchorPoint);

      let tailArc = 0;
      for (let t = 1; t <= tailSegments; t++) {
        const k = t / tailSegments;
        const invK = 1 - k;
        const row = lengthSegments + t;

        curvePos
          .copy(anchorPoint)
          .multiplyScalar(invK * invK * invK)
          .addScaledVector(ctrl1, 3 * invK * invK * k)
          .addScaledVector(ctrl2, 3 * invK * k * k)
          .addScaledVector(endTarget, k * k * k);
        tailArc += curvePos.distanceTo(prevCurvePos);
        prevCurvePos.copy(curvePos);

        curveDeriv
          .copy(ctrl1)
          .sub(anchorPoint)
          .multiplyScalar(3 * invK * invK)
          .addScaledVector(tempVec.copy(ctrl2).sub(ctrl1), 6 * invK * k)
          .addScaledVector(tempVec.copy(endTarget).sub(ctrl2), 3 * k * k);

        curveNormal
          .crossVectors(curveDeriv, anchorSpan)
          .normalize()
          .multiplyScalar(isCorridor ? (sheetIndex === 8 ? -1 : 1) : -1);

        for (let w = 0; w <= widthSegments; w++) {
          const idx = row * stride + w;
          tempVec.copy(curvePos).addScaledVector(anchorSpan, w / widthSegments - 0.5);
          positions[idx * 3] = tempVec.x;
          positions[idx * 3 + 1] = tempVec.y;
          positions[idx * 3 + 2] = tempVec.z;
          normalAttr.setXYZ(idx, curveNormal.x, curveNormal.y, curveNormal.z);
          flowUvs[idx * 2] = anchorArc + tailDirection * tailArc;
          flowUvs[idx * 2 + 1] = (w / widthSegments - 0.5) * anchorWidth;

          if (t === tailSegments) {
            projectedEnds[w].copy(tempVec).applyMatrix4(fieldMatrixWorld).applyMatrix4(camera.matrixWorldInverse);
            if (projectedEnds[w].z >= 0) {
              projectedEnds[w].set(0, 0, -2);
            } else {
              projectedEnds[w].copy(tempVec).applyMatrix4(fieldMatrixWorld).project(camera);
            }
          }
        }
      }

      const tailStart = (lengthSegments + 1) * stride;
      positionAttr.addUpdateRange(tailStart * 3, tailSegments * stride * 3);
      positionAttr.needsUpdate = true;
      flowUvAttr.addUpdateRange(tailStart * 2, tailSegments * stride * 2);
      flowUvAttr.needsUpdate = true;
      normalAttr.addUpdateRange(tailStart * 3, tailSegments * stride * 3);
      normalAttr.needsUpdate = true;
      return isEndOffscreen();
    },
  };
}
