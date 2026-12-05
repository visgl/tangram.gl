// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {Task} from '@math.gl/tasks';
import {triangulateFillPolygons, type FillPolygons, type FillTriangles} from './fill-triangles';
import type {ProjectedPaths} from './path-positions';

/**
 * The triangles of the fills of a tile, and in a projected view the projected positions of its
 * paths, or why they could not be made.
 */
export type FillTaskResult = {triangles: FillTriangles; paths?: ProjectedPaths} | {error: string};

/**
 * Triangulates the fills of a vector tile in a map view with earcut in a worker (see
 * `fill-worker.ts`), so that a tile with large polygons does not hold the main thread. Stateless.
 * The worker has no projection code: the fills of a projected view go to `ProjectedFillTask`.
 */
export const FillTask = {
  id: 'tangram-fill-triangles',
  worker: {
    create: () => new Worker(new URL('./fill-task-worker.js', import.meta.url), {type: 'module'}),
    capabilities: {atomic: true, streaming: false}
  },
  process: (input: FillPolygons): FillTaskResult => {
    if (input.projection) {
      return {error: `The map fill worker has no projection ${input.projection.crs}`};
    }
    try {
      return {triangles: triangulateFillPolygons(input)};
    } catch (error) {
      return {error: error instanceof Error ? error.message : String(error)};
    }
  }
} satisfies Task<{input: FillPolygons; output: FillTaskResult}>;
