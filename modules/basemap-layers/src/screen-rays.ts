// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {Viewport} from '@deck.gl/core';
import {Matrix4} from '@math.gl/core/matrix';

type Vector3 = [number, number, number];

/**
 * The rays of the pixels of a view, in its common space. A pixel has a place on the screen from -1 to 1
 * on each axis. `origin + originX * x + originY * y` is its point on the near plane, and
 * `ray + rayX * x + rayY * y` the direction from that point into the scene.
 */
export type ScreenRays = {
  origin: Vector3;
  originX: Vector3;
  originY: Vector3;
  ray: Vector3;
  rayX: Vector3;
  rayY: Vector3;
  /** The depth on the near plane, and its step along a ray: w, or z for an orthographic camera. */
  depths: [number, number];
  /** 1 for an orthographic camera, which has the same w at each depth. */
  isOrthographic: number;
};

const screenRays = new WeakMap<Viewport, ScreenRays>();

/**
 * Returns the rays of the pixels of a view. The points of a plane of constant depth change linearly on the
 * screen, with a perspective and with an orthographic camera: so do the near and the far end of a ray.
 */
export function getScreenRays(viewport: Viewport): ScreenRays {
  let rays = screenRays.get(viewport);
  if (!rays) {
    const matrix = new Matrix4(viewport.viewProjectionMatrix).invert();
    /** The w of a clip space position at the near plane (-1) or the far plane (1). */
    const getW = (depth: number) => 1 / (matrix[11] * depth + matrix[15]);
    /** The point at the center of the screen, or its step to an edge, at the near or the far plane. */
    const getPoint = (depth: number, column?: 0 | 1): Vector3 =>
      [0, 1, 2].map(row =>
        (column === undefined ? matrix[8 + row] * depth + matrix[12 + row] : matrix[4 * column + row]) *
        getW(depth)
      ) as Vector3;
    const near = [getPoint(-1), getPoint(-1, 0), getPoint(-1, 1)];
    const far = [getPoint(1), getPoint(1, 0), getPoint(1, 1)];
    const length = Math.hypot(...far[0].map((value, axis) => value - near[0][axis])) || 1;
    const [ray, rayX, rayY] = far.map((point, index) =>
      point.map((value, axis) => (value - near[index][axis]) / length) as Vector3
    );
    // The w of an orthographic camera does not change with the depth.
    const isOrthographic = matrix[11] === 0;
    const getDepth = (depth: number) => (isOrthographic ? depth : getW(depth));
    rays = {
      origin: near[0],
      originX: near[1],
      originY: near[2],
      ray,
      rayX,
      rayY,
      depths: [getDepth(-1), (getDepth(1) - getDepth(-1)) / length],
      isOrthographic: isOrthographic ? 1 : 0
    };
    screenRays.set(viewport, rays);
  }
  return rays;
}
