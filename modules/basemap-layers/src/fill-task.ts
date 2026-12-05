// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {Task} from '@math.gl/tasks';
import {projectionEngine} from '@math.gl/geospatial/projection';
import {
  triangulateFillPolygons,
  type FillConverter,
  type FillPolygons,
  type FillTriangles
} from './fill-triangles';

/** The triangles of the fills of a tile, or why they could not be made. */
export type FillTaskResult = {triangles: FillTriangles} | {error: string};

/** The converters of the projections that the worker has resolved, by signature. */
const converters = new Map<string, Promise<FillConverter>>();

/**
 * The math.gl converter between longitude/latitude and a projection, from its signature, as
 * deck.gl resolved it for the view. A signature that resolves to another projection is an error.
 */
function getConverter(signature: string): Promise<FillConverter> {
  let converter = converters.get(signature);
  if (!converter) {
    converter = projectionEngine.getCRS(signature).then(crs => {
      if (crs.signature !== signature) {
        throw new Error(`The projection ${signature} resolves to ${crs.signature}`);
      }
      return crs.converter.WGS84 as FillConverter;
    });
    converters.set(signature, converter);
  }
  return converter;
}

/**
 * Triangulates the fills of a vector tile with earcut in a worker (see `fill-worker.ts`), so that
 * a tile with large polygons does not hold the main thread. In a projected view, the worker also
 * converts the positions to the view's projection. Keeps the converters it resolves.
 */
export const FillTask = {
  id: 'tangram-fill-triangles',
  worker: {
    create: () => new Worker(new URL('./fill-task-worker.js', import.meta.url), {type: 'module'}),
    capabilities: {atomic: true, streaming: false}
  },
  process: async (input: FillPolygons): Promise<FillTaskResult> => {
    try {
      const converter = input.projection ? await getConverter(input.projection.crs) : undefined;
      return {triangles: triangulateFillPolygons(input, converter)};
    } catch (error) {
      return {error: error instanceof Error ? error.message : String(error)};
    }
  }
} satisfies Task<{input: FillPolygons; output: FillTaskResult}>;
