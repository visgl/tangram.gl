// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {Viewport} from '@deck.gl/core';

/** MapLibre GL JS's maximum angle of the horizon line on a map, in degrees from the vertical. */
const MAX_MAP_HORIZON_ANGLE = 89.25;
/** MapLibre GL JS draws at least this many meters below the camera. */
const MIN_RENDER_DISTANCE_BELOW_CAMERA = 100;

const DEGREES_TO_RADIANS = Math.PI / 180;

/** A column-major 4x4 matrix times a point (`w` 1) or a direction (`w` 0). */
export function transformVector(matrix: ArrayLike<number>, [x, y, z]: number[], w: number): number[] {
  return [0, 1, 2].map(
    row => matrix[row] * x + matrix[row + 4] * y + matrix[row + 8] * z + matrix[row + 12] * w
  );
}

/**
 * The height of MapLibre GL JS's horizon line above the center of a map with a pitch in radians, at
 * a distance of 1 (its `getMercatorHorizon`).
 */
function getMapHorizonSlope(pitch: number): number {
  return Math.min(
    Math.tan(Math.PI / 2 - pitch) * 0.85,
    Math.tan(MAX_MAP_HORIZON_ANGLE * DEGREES_TO_RADIANS - pitch)
  );
}

/** The law of sines of MapLibre GL JS's far plane: the ground from the center to `angle` above it. */
function getGroundDistance(angle: number, pitch: number, cameraDistance: number): number {
  const farAngle = Math.min(Math.max(Math.PI / 2 - pitch - angle, 0.01), Math.PI - 0.01);
  return (Math.sin(angle) * cameraDistance) / Math.sin(farAngle);
}

/**
 * The distances along the view axis where the fog of MapLibre GL JS starts and ends, in view space
 * units: from the sea level at the center of the view to the far plane of MapLibre's camera (see
 * its `_calcMatrices` and `_calculateNearFarZ`), which is not the far plane of deck.gl.
 *
 * One difference, on purpose: in an area below the sea level, MapLibre moves its far plane to the
 * lowest point of the DEM tile at the center of the view. So its fog changes suddenly when the
 * center moves to another tile. Here the fog depends only on the camera, and changes smoothly.
 */
export function getFogDistances(viewport: Viewport & {pitch: number}): [near: number, far: number] {
  const {projectionMatrix, viewMatrix, center, pitch, distanceScales} = viewport;
  // From the camera to the center of the view, also in the other copies of the world of a repeated map.
  const cameraDistance = viewport.focalDistance;
  const pitchRadians = pitch * DEGREES_TO_RADIANS;
  const limitedPitch = Math.min(pitch, MAX_MAP_HORIZON_ANGLE) * DEGREES_TO_RADIANS;
  // Heights above the sea level, in view space units.
  const unitScale = Math.hypot(...transformVector(viewMatrix, [0, 0, 1], 0));
  const centerHeight = center[2] * unitScale;
  const cameraHeight = Math.cos(pitchRadians) * cameraDistance + centerHeight;
  const lowestHeight = Math.min(
    centerHeight,
    cameraHeight - MIN_RENDER_DISTANCE_BELOW_CAMERA * distanceScales.unitsPerMeter[2] * unitScale
  );

  const near = Math.max(cameraDistance / 2, cameraDistance + centerHeight / Math.cos(limitedPitch));
  const lowestDistance = near - Math.min(lowestHeight, 0) / Math.cos(limitedPitch);

  // The angles from the center of the view to its top and to the horizon line. The padding of the
  // view moves the center. Without the minimum, a large bottom padding would put the far plane before
  // the center, as in MapLibre, which then draws no map behind the center.
  const centerOffset = projectionMatrix[9] / projectionMatrix[5];
  const fieldOfView = 2 * Math.atan(1 / projectionMatrix[5]);
  const topAngle = fieldOfView * (0.5 + projectionMatrix[9] / 2);
  const horizonSlope = getMapHorizonSlope(pitchRadians);
  const minHorizonAngle = (90 - MAX_MAP_HORIZON_ANGLE) * DEGREES_TO_RADIANS;
  const horizonAngle = Math.atan(horizonSlope);
  const groundDistance = Math.min(
    getGroundDistance(topAngle, pitchRadians, lowestDistance),
    getGroundDistance(
      horizonAngle > minHorizonAngle
        ? Math.max(horizonAngle * (1 + centerOffset / horizonSlope), minHorizonAngle)
        : minHorizonAngle,
      pitchRadians,
      lowestDistance
    )
  );
  return [near, (Math.sin(limitedPitch) * groundDistance + lowestDistance) * 1.01];
}

/**
 * The height of the horizon line of MapLibre GL JS's sky above the center of a pitched map, in pixels (its
 * `getMercatorSkyHorizon`): at the horizon line of the camera, or higher, where the far plane ends the ground.
 */
export function getSkyHorizon(viewport: Viewport & {pitch: number}, focalLength: number): number {
  const pitch = viewport.pitch * DEGREES_TO_RADIANS;
  const horizon = focalLength * getMapHorizonSlope(pitch);
  const sinPitch = Math.sin(pitch);
  const [near, far] = getFogDistances(viewport);
  // The height of the camera above the sea level.
  const cameraHeight = near * Math.cos(pitch);
  if (sinPitch < 1e-6 || cameraHeight <= 0) {
    return horizon;
  }
  // One pixel lower, so that the page does not show between the sky and the ground.
  return Math.max(horizon, (focalLength * (Math.cos(pitch) - cameraHeight / far)) / sinPitch - 1);
}
