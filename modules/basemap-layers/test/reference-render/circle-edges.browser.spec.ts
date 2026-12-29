// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * The edges of circles, measured against MapLibre GL JS. Each case draws 64 circles that do not
 * overlap, with both renderers, and compares every pixel. With `VITE_CIRCLE_EDGES_OUTPUT=1`, the
 * renders and the measured values of each case are written to `__output__/`.
 */

import {describe, expect, test} from 'vitest';
import {comparePixels, writeComparison} from './comparison-output';
import {renderBasemapLayer, renderMapLibre} from './renderers';
import {VIEWPORT, type ReferenceScene} from './scenes';

const env = (import.meta as any).env || {};
const OUTPUT = env.VITE_CIRCLE_EDGES_OUTPUT === '1';

const ZOOM = 3;
const WORLD_SIZE = 512 * 2 ** ZOOM;
/** The circles are in the middle of cells of this many pixels. */
const CELL = 64;
const COLUMNS = VIEWPORT.width / CELL;

const SCENE: ReferenceScene = {id: 'circle-edges', style: 'ofm-positron', center: [0, 0], zoom: ZOOM};

/** The longitude and latitude of a place in the view, in pixels from its center. */
function unproject(x: number, y: number): number[] {
  const longitude = (x / WORLD_SIZE) * 360;
  const latitude = (Math.atan(Math.sinh((-y / WORLD_SIZE) * 2 * Math.PI)) * 180) / Math.PI;
  return [longitude, latitude];
}

/**
 * A style of 64 circles, whose centers are at different places in a pixel. `getProperties` gives
 * the properties of each circle, which `paint` reads, from 0 for the first circle to 1 for the last.
 */
function getStyle(paint: Record<string, unknown>, getProperties: (t: number) => object): any {
  const features = Array.from({length: COLUMNS ** 2}, (_, index) => {
    const column = index % COLUMNS;
    const row = Math.floor(index / COLUMNS);
    // Steps of a quarter of a pixel: both renderers place a circle there exactly.
    const x = (column + 0.5) * CELL + (index % 4) / 4 - VIEWPORT.width / 2;
    const y = (row + 0.5) * CELL + ((index * 3) % 4) / 4 - VIEWPORT.height / 2;
    return {
      type: 'Feature',
      properties: getProperties(index / (COLUMNS ** 2 - 1)),
      geometry: {type: 'Point', coordinates: unproject(x, y)}
    };
  });
  return {
    version: 8,
    sources: {points: {type: 'geojson', data: {type: 'FeatureCollection', features}}},
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#d0e0f0'}},
      {id: 'circles', type: 'circle', source: 'points', paint}
    ]
  };
}

const CASES: {
  id: string;
  paint: Record<string, unknown>;
  getProperties: (t: number) => object;
}[] = [
  {
    id: 'circles of 0.25 to 30 pixels',
    paint: {'circle-color': '#8b1a1a', 'circle-radius': ['get', 'radius']},
    getProperties: t => ({radius: 0.25 + 29.75 * t ** 2})
  },
  {
    id: 'strokes of 0.25 to 8 pixels',
    paint: {
      'circle-color': '#ffd34d',
      'circle-radius': ['get', 'radius'],
      'circle-stroke-color': '#123a6b',
      'circle-stroke-width': ['get', 'stroke']
    },
    getProperties: t => ({radius: 2 + ((t * 63) % 8) * 2.5, stroke: 0.25 + 7.75 * t})
  },
  {
    id: 'a translucent fill and stroke',
    paint: {
      'circle-color': '#ffd34d',
      'circle-opacity': ['get', 'opacity'],
      'circle-radius': 14,
      'circle-stroke-color': '#123a6b',
      'circle-stroke-opacity': ['-', 1, ['get', 'opacity']],
      'circle-stroke-width': 6
    },
    getProperties: t => ({opacity: t})
  },
  {
    id: 'a blur of 0 to 2',
    paint: {
      'circle-color': '#ffd34d',
      'circle-radius': 16,
      'circle-blur': ['get', 'blur'],
      'circle-stroke-color': '#123a6b',
      'circle-stroke-width': 8
    },
    getProperties: t => ({blur: 2 * t})
  }
];

describe.each([1, 2])('the edges of circles with %s device pixels per pixel', pixelRatio => {
  test.each(CASES)('$id', async ({id, paint, getProperties}) => {
    const style = getStyle(paint, getProperties);
    const reference = await renderMapLibre(structuredClone(style), SCENE, {pixelRatio});
    const candidate = await renderBasemapLayer(style, SCENE, {}, {pixelRatio});
    expect(reference.problems).toEqual([]);
    expect(candidate.problems).toEqual([]);

    const measured = comparePixels(reference.pixels, candidate.pixels, [0xd0, 0xe0, 0xf0]);
    if (OUTPUT && pixelRatio === 1) {
      await writeComparison(`circle-edges-${id}`, [reference.pixels, candidate.pixels], measured);
    }
    expect(measured.drawn, 'pixels of the circles').toBeGreaterThan(1000);
    expect(measured.different, `pixels that differ, by up to ${measured.largest}`).toBe(0);
  }, 120_000);
});
