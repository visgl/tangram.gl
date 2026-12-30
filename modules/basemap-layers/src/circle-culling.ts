// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {Viewport} from '@deck.gl/core';
import {isGlobeViewport} from './is-globe-viewport';

/** A screen rectangle in pixels, as deck.gl's `cullRect`. */
export type CullRect = {x: number; y: number; width: number; height: number};

/** The longitudes and latitudes of a tile. */
export type TileBounds = {west: number; south: number; east: number; north: number};

/** The antialiased edge outside a circle, in pixels. */
const EDGE_WIDTH = 1;

const RADIANS = Math.PI / 180;

/** `matrix * [x, y, z, 1]`, for a matrix in column order. */
export function transform(matrix: number[], [x, y, z]: number[]): number[] {
  return [0, 1, 2, 3].map(
    row => matrix[row] * x + matrix[row + 4] * y + matrix[row + 8] * z + matrix[row + 12]
  );
}

/**
 * The largest distance from a place in a tile of a globe to the surface that linear interpolation
 * gives between the corners of the tile. It is the error of this interpolation: an eighth of the
 * square of the length of each side, for a radius of 1.
 */
export function getGlobeTileBend({west, south, east, north}: TileBounds, radius: number): number {
  const width = (east - west) * RADIANS;
  const height = (north - south) * RADIANS;
  const latitudeNearEquator = south * north <= 0 ? 0 : Math.min(Math.abs(south), Math.abs(north));
  return (radius / 8) * (width ** 2 * Math.cos(latitudeNearEquator * RADIANS) + height ** 2);
}

/**
 * Whether a circle of a tile can show in `cullRect`, the rectangle of a pick. The centers of the
 * circles are in the tile. The circles reach over its edges by up to `reach` pixels, measured at the
 * focal distance of the view.
 *
 * The corners of the tile, each with a ball for the reach and for the bend of the globe between them,
 * are projected to the screen: the box around them contains each circle. A circle that shows in the
 * rectangle is never culled.
 */
export function isCircleTileInCullRect(
  viewport: Viewport,
  cullRect: CullRect,
  tile: TileBounds,
  reach: number
): boolean {
  if (!Number.isFinite(reach)) {
    return true;
  }
  const {west, south, east, north} = tile;
  const {scale, focalDistance, projectionMatrix} = viewport;
  // As `project.focalDistance` in the shaders: the clip-space w where a pixel has its own size.
  const focalW = projectionMatrix[15] - projectionMatrix[11] * focalDistance;
  // A repeated map draws each tile in the views of all copies of the world.
  const views = (viewport as {subViewports?: Viewport[] | null}).subViewports || [viewport];
  return views.some(view => {
    const corners = [[west, south], [east, south], [west, north], [east, north]].map(
      ([longitude, latitude]) => view.projectPosition([longitude, latitude, 0])
    );
    const bend = isGlobeViewport(viewport) ? getGlobeTileBend(tile, Math.hypot(...corners[0])) : 0;
    const {viewMatrix, viewProjectionMatrix: matrix} = view;
    const clipCorners = corners.map(corner => transform(matrix, corner));
    // The change of w for one common unit in the direction of the view.
    const slope = Math.hypot(matrix[3], matrix[7], matrix[11]);
    // `circle-pitch-scale: viewport` enlarges the circles that are farther than the focal distance.
    const farthestW = Math.max(...clipCorners.map(([, , , w]) => w)) + slope * bend;
    const radius = bend + (reach * Math.max(1, farthestW / focalW)) / scale;
    // The pixels of one common unit where w is 1: for a circle that faces the viewer, and for one on
    // the ground. They are different in a first-person view.
    const unitPixels = Math.max(
      scale * focalW,
      (Math.hypot(viewMatrix[0], viewMatrix[1], viewMatrix[2]) * projectionMatrix[5] * view.height) / 2
    );

    let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const [index, [clipX, clipY, , w]] of clipCorners.entries()) {
      const nearestW = w - slope * radius;
      if (!(nearestW > 0)) {
        // The ball reaches the plane of the camera: it can show anywhere.
        return true;
      }
      // A ball away from the axis of the camera is longer on the screen.
      const [cameraX, cameraY, cameraZ] = transform(viewMatrix, corners[index]);
      const stretch = Math.hypot(cameraX, cameraY, cameraZ) / Math.abs(cameraZ);
      const screenRadius = (radius * unitPixels * stretch) / nearestW + EDGE_WIDTH;
      const x = view.x + ((clipX / w + 1) / 2) * view.width;
      const y = view.y + ((1 - clipY / w) / 2) * view.height;
      minX = Math.min(minX, x - screenRadius);
      minY = Math.min(minY, y - screenRadius);
      maxX = Math.max(maxX, x + screenRadius);
      maxY = Math.max(maxY, y + screenRadius);
    }
    return (
      minX <= cullRect.x + cullRect.width &&
      maxX >= cullRect.x &&
      minY <= cullRect.y + cullRect.height &&
      maxY >= cullRect.y
    );
  });
}
