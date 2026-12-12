// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {FillProjection} from './fill-triangles';
import {isProjectedViewport} from './projected-viewport';

/**
 * The projection of a projected viewport in which the worker can triangulate fills as deck.gl
 * does, or null. A view with a `resolution` cuts polygons by a grid, and one with a
 * `targetToCommonMatrix` converts positions in another way: deck.gl triangulates their fills.
 */
export function getFillProjection(viewport: unknown): FillProjection | null {
  if (!isProjectedViewport(viewport)) {
    return null;
  }
  const {crs, resolution, targetToCommonMatrix, distanceScales} = viewport as {
    crs?: {signature?: unknown};
    resolution?: number;
    targetToCommonMatrix?: unknown;
    distanceScales?: {unitsPerWorldUnit?: ArrayLike<number>};
  };
  const unitsPerWorldUnit = distanceScales?.unitsPerWorldUnit;
  const cutsOrRefines = Boolean(resolution) || Boolean(targetToCommonMatrix);
  if (typeof crs?.signature !== 'string' || cutsOrRefines || !unitsPerWorldUnit) {
    return null;
  }
  // math.gl uses a JSON tuple for engine-specific CRS metadata. The worker needs a CRS
  // definition that its own engine can resolve without the main thread's grids or registrations.
  if (crs.signature.startsWith('[')) {
    return null;
  }
  return {crs: crs.signature, unitsPerWorldUnit: Array.from(unitsPerWorldUnit)};
}
