// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {Task} from '@math.gl/tasks';
import {triangulateFillPolygons, type FillPolygons, type FillTriangles} from './fill-triangles';

/** The triangles of the fills of a tile, or why they could not be made. */
export type FillTaskResult = {triangles: FillTriangles} | {error: string};

/**
 * Triangulates the fills of a vector tile with earcut in a worker (see `fill-worker.ts`), so that
 * a tile with large polygons does not hold the main thread. Stateless.
 */
export const FillTask = {
  id: 'tangram-fill-triangles',
  worker: {
    create: () => new Worker(new URL('./fill-task-worker.js', import.meta.url), {type: 'module'}),
    capabilities: {atomic: true, streaming: false}
  },
  process: (input: FillPolygons): FillTaskResult => {
    try {
      return {triangles: triangulateFillPolygons(input)};
    } catch (error) {
      return {error: error instanceof Error ? error.message : String(error)};
    }
  }
} satisfies Task<{input: FillPolygons; output: FillTaskResult}>;
