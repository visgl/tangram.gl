// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {Task} from '@math.gl/tasks';
import {projectionEngine} from '@math.gl/geospatial/projection';
import {
  triangulateFillPolygons,
  type FillConverter,
  type FillPolygons
} from './fill-triangles';
import type {FillTaskResult} from './fill-task';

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
 * Triangulates the fills of a vector tile in a projected view in a worker (see `fill-worker.ts`):
 * it converts the longitude/latitude positions to the view's projection, and runs earcut as
 * deck.gl does. A separate worker from `FillTask`, so that a map view does not load the math.gl
 * projection code. Keeps the converters it resolves.
 */
export const ProjectedFillTask = {
  id: 'tangram-projected-fill-triangles',
  worker: {
    create: () =>
      new Worker(new URL('./projected-fill-task-worker.js', import.meta.url), {type: 'module'}),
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
