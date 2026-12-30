// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * `circle-sort-key` orders the circles of all tiles, as in MapLibre GL JS: circles with a higher key draw
 * over those with a lower one. Both renderers draw circles that overlap, with different colors, where four
 * tiles meet, and each pixel is compared. As a control, the order without the key differs. With
 * `VITE_CIRCLE_SORT_KEY_OUTPUT=1`, a comparison image and the measured values are written to
 * `__output__/`.
 */

import {expect, test} from 'vitest';
import {comparePixels, writeComparison} from './comparison-output';
import {renderBasemapLayer, renderMapLibre} from './renderers';
import {VIEWPORT, type ReferenceScene} from './scenes';

const OUTPUT = ((import.meta as any).env || {}).VITE_CIRCLE_SORT_KEY_OUTPUT === '1';

/** Four tiles of zoom 10 meet at the center. */
const SCENE: ReferenceScene = {
  id: 'circle-sort-key-z10',
  style: 'ofm-positron',
  center: [0, 0],
  zoom: 10
};

/** Degrees per pixel at the zoom of the scene, near the equator. */
const DEGREES_PER_PIXEL = 360 / (512 * 2 ** SCENE.zoom);

/** Pseudorandom numbers from 0 to 1: the same circles in each run. */
function createRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 48271) % 2147483647;
    return state / 2147483647;
  };
}

/** Circles at random places of the view, with random colors, sizes and keys. */
function getCircles(): any {
  const random = createRandom(7);
  return {
    type: 'FeatureCollection',
    features: Array.from({length: 250}, () => ({
      type: 'Feature',
      properties: {
        color: `rgb(${[0, 1, 2].map(() => Math.floor(random() * 256))})`,
        radius: 15 + 25 * random(),
        key: Math.floor(100 * random())
      },
      geometry: {
        type: 'Point',
        coordinates: [VIEWPORT.width, VIEWPORT.height].map(
          size => (random() - 0.5) * size * DEGREES_PER_PIXEL
        )
      }
    }))
  };
}

function getCircleStyle(sortKey?: unknown): any {
  return {
    version: 8,
    sources: {circles: {type: 'geojson', data: getCircles()}},
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#ffffff'}},
      {
        id: 'circles',
        type: 'circle',
        source: 'circles',
        layout: sortKey === undefined ? {} : {'circle-sort-key': sortKey},
        paint: {
          'circle-color': ['get', 'color'],
          'circle-radius': ['get', 'radius'],
          'circle-stroke-color': '#000000',
          'circle-stroke-width': 2
        }
      }
    ]
  };
}

test.each([
  ['a key of each circle', ['get', 'key']],
  ['a few keys', ['floor', ['/', ['get', 'key'], 25]]]
])('circles of different tiles draw in the order of %s', async (name, sortKey) => {
  const reference = await renderMapLibre(getCircleStyle(sortKey), SCENE);
  const candidate = await renderBasemapLayer(getCircleStyle(sortKey), SCENE);
  const control = await renderBasemapLayer(getCircleStyle(), SCENE);
  const measured = {
    sorted: comparePixels(reference.pixels, candidate.pixels, [255, 255, 255]),
    control: comparePixels(reference.pixels, control.pixels, [255, 255, 255])
  };
  if (OUTPUT) {
    await writeComparison(
      `circle-sort-key-${name}`,
      [reference.pixels, candidate.pixels, control.pixels],
      measured
    );
  }
  expect([...reference.problems, ...candidate.problems, ...control.problems]).toEqual([]);
  expect(measured.sorted.drawn, 'pixels with a circle').toBeGreaterThan(200_000);
  expect(measured.control.different, 'different pixels without the key').toBeGreaterThan(50_000);
  expect(measured.sorted.different, 'different pixels').toBeLessThan(500);
}, 120_000);
