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
import {writeComparison} from './comparison-output';
import {FIXTURE_ROOT, loadReferenceStyle} from './fixtures';
import {renderBasemapLayer, renderMapLibre} from './renderers';
import {VIEWPORT, type ReferenceScene} from './scenes';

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

/**
 * The most pixels that may differ, as a share of the pixels that MapLibre GL JS draws a circle on.
 * Measured: 0, 0.017 for the roads, at the edges of circles that overlap, and 0.0002. Without the
 * circles at vertices, all pixels differ.
 */
const MAX_DIFFERENT_SHARE = 0.025;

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

/** Whether `value` is between the colors of the pixel (`x`, `y`) and of the pixels next to it. */
function isBetweenNearColors(pixels: Uint8ClampedArray, x: number, y: number, value: number): boolean {
  let least = 255;
  let most = 0;
  for (let row = Math.max(0, y - 1); row <= Math.min(VIEWPORT.height - 1, y + 1); row++) {
    for (let column = Math.max(0, x - 1); column <= Math.min(VIEWPORT.width - 1, x + 1); column++) {
      const color = pixels[(row * VIEWPORT.width + column) * 4];
      least = Math.min(least, color);
      most = Math.max(most, color);
    }
  }
  return value >= least - 16 && value <= most + 16;
}

/**
 * The pixels that MapLibre GL JS draws a circle on, and those that differ. The edge of a deck.gl
 * circle is half a pixel farther from its center than the edge of MapLibre GL JS. So a pixel differs
 * when its color is not between the colors around that pixel in the other render.
 */
function compare(reference: Uint8ClampedArray, candidate: Uint8ClampedArray) {
  let drawn = 0;
  let different = 0;
  for (let y = 0; y < VIEWPORT.height; y++) {
    for (let x = 0; x < VIEWPORT.width; x++) {
      const index = (y * VIEWPORT.width + x) * 4;
      if (reference[index] > 100) drawn++;
      if (
        !isBetweenNearColors(candidate, x, y, reference[index]) ||
        !isBetweenNearColors(reference, x, y, candidate[index])
      ) {
        different++;
      }
    }
  }
  return {drawn, different};
}

describe('circles at the vertices of lines and polygons', () => {
  test.each(CASES)('$id', async vertexCase => {
    const style = await getVertexStyle(vertexCase);
    const reference = await renderMapLibre(structuredClone(style), vertexCase.scene);
    const candidate = await renderBasemapLayer(structuredClone(style), vertexCase.scene);
    expect(reference.problems).toEqual([]);
    expect(candidate.problems).toEqual([]);
    const measured = compare(reference.pixels, candidate.pixels);
    if (OUTPUT) {
      await writeComparison(
        `circle-vertices-${vertexCase.id}`,
        [reference.pixels, candidate.pixels],
        measured
      );
    }
    expect(measured.drawn, 'pixels that MapLibre GL JS draws').toBeGreaterThan(4000);
    expect(measured.different / measured.drawn, 'share of the pixels that differ').toBeLessThan(
      MAX_DIFFERENT_SHARE
    );
  }, 120_000);
});
