// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * `circle` layers draw a circle at each vertex of the lines and polygons of their source, as MapLibre
 * GL JS draws them. The circles are translucent: one that a renderer draws twice is darker.
 *
 * One case draws GeoJSON shapes that cross tile edges, and the others the lines and polygons of four
 * recorded vector tiles. Both renderers draw each case, and every pixel is compared. With
 * `VITE_CIRCLE_VERTICES_OUTPUT=1`, a comparison image of each case is written to `__output__/`.
 */

import {describe, expect, test} from 'vitest';
import {comparePixels, writeComparison} from './comparison-output';
import {FIXTURE_ROOT, loadReferenceStyle} from './fixtures';
import {renderBasemapLayer, renderMapLibre} from './renderers';
import type {ReferenceScene} from './scenes';

const OUTPUT = ((import.meta as any).env || {}).VITE_CIRCLE_VERTICES_OUTPUT === '1';

/** Over Europe, where the shapes cross the zoom 3 tile edges at longitude 0 and latitude 41. */
const EUROPE: ReferenceScene = {
  id: 'circle-vertices-europe-z3.3',
  style: 'ofm-positron',
  center: [10, 45],
  zoom: 3.3
};

/** The recorded New York tiles meet near the center. */
const NEW_YORK: ReferenceScene = {
  id: 'circle-vertices-new-york-z14.2',
  style: 'ofm-positron',
  center: [-73.99, 40.735],
  zoom: 14.2
};

type VertexCase = {
  id: string;
  scene: ReferenceScene;
  /** The layer of the vector tiles; without it, the source is the GeoJSON shapes. */
  sourceLayer?: string;
  radius: number;
};

const CASES: VertexCase[] = [
  {id: 'GeoJSON shapes', scene: EUROPE, radius: 10},
  {id: 'roads of vector tiles', scene: NEW_YORK, sourceLayer: 'transportation', radius: 4},
  {id: 'water of vector tiles', scene: NEW_YORK, sourceLayer: 'water', radius: 14}
];

/** The circles are half as bright as white. */
const CIRCLE_COLOR = 'rgba(255, 255, 255, 0.5)';

async function getVertexStyle({scene, sourceLayer, radius}: VertexCase): Promise<any> {
  const reference = await loadReferenceStyle(scene.style);
  const source = sourceLayer
    ? reference.sources.openmaptiles
    : {type: 'geojson', data: `${location.origin}/${FIXTURE_ROOT}/geojson/shapes.json`};
  return {
    version: 8,
    sources: {shapes: source},
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#000000'}},
      {
        id: 'vertices',
        type: 'circle',
        source: 'shapes',
        ...(sourceLayer ? {'source-layer': sourceLayer} : {}),
        paint: {'circle-color': CIRCLE_COLOR, 'circle-radius': radius}
      }
    ]
  };
}

describe('circles at the vertices of lines and polygons', () => {
  test.each(CASES)('$id', async vertexCase => {
    const style = await getVertexStyle(vertexCase);
    const reference = await renderMapLibre(structuredClone(style), vertexCase.scene);
    const candidate = await renderBasemapLayer(structuredClone(style), vertexCase.scene);
    expect(reference.problems).toEqual([]);
    expect(candidate.problems).toEqual([]);
    const measured = comparePixels(reference.pixels, candidate.pixels, [0, 0, 0]);
    if (OUTPUT) {
      await writeComparison(
        `circle-vertices-${vertexCase.id}`,
        [reference.pixels, candidate.pixels],
        measured
      );
    }
    expect(measured.drawn, 'pixels that MapLibre GL JS draws').toBeGreaterThan(4000);
    expect(measured.different, 'pixels that differ').toBe(0);
  }, 120_000);
});
