// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * Circles on a globe, measured against MapLibre GL JS. Each case draws large circles with both
 * renderers and compares every pixel, with a tolerance of 3 of 255 for the rounding of colors on a GPU.
 * The globe covers the whole view: both renderers draw its edge differently. With
 * `VITE_CIRCLE_GLOBE_OUTPUT=1`, the renders and the measured values of each case are written to
 * `__output__/`.
 */

import {describe, expect, test} from 'vitest';
import {comparePixels, isSoftwareRenderer, writeComparison} from './comparison-output';
import {createGlobeRenderer} from './globe-renderer';
import {renderMapLibre} from './renderers';
import type {ReferenceScene} from './scenes';

const env = (import.meta as any).env || {};
const OUTPUT = env.VITE_CIRCLE_GLOBE_OUTPUT === '1';

const renderGlobe = createGlobeRenderer();
const IS_SOFTWARE = isSoftwareRenderer();

/**
 * The limit for the difference of a color, of 255, in SwiftShader. The sine and the cosine of the device
 * put a point on the sphere, and each renderer has its own formula for that. They have an error of up to
 * 0.0002 in SwiftShader, and of less than 0.000001 on a GPU. SwiftShader also rounds the corners of a
 * square to a sixteenth of a pixel. So both renderers draw a circle at places that are a part of a pixel
 * from each other. The limit is about a third of a pixel at the edge between the fill and the stroke.
 *
 * Measured: up to 85. With flat circles on the ground it is 237, and 190 when the ground hides a piece
 * of a circle.
 */
const SOFTWARE_LIMIT = 120;

const VIEWS = [
  {title: 'from above', longitude: 0, latitude: 0, zoom: 3, pitch: 0, bearing: 0},
  {title: 'at an angle', longitude: 11.25, latitude: 41, zoom: 4, pitch: 30, bearing: 20}
];

/**
 * A grid of points around the center of a view, `spacing` pixels of the Web Mercator map from each
 * other. Each is on a whole pixel of that map: both renderers place it there exactly.
 */
function getPoints({longitude, latitude, zoom}: (typeof VIEWS)[number], spacing: number): object[] {
  const worldSize = 512 * 2 ** zoom;
  const x = Math.round((longitude / 360) * worldSize);
  const y = Math.round((Math.asinh(Math.tan((latitude / 180) * Math.PI)) / (2 * Math.PI)) * worldSize);
  const steps = [-3, -2, -1, 0, 1, 2, 3];
  return steps.flatMap(row =>
    steps.map(column => ({
      type: 'Feature',
      properties: {},
      geometry: {
        type: 'Point',
        coordinates: [
          ((x + column * spacing) / worldSize) * 360,
          (Math.atan(Math.sinh(((y + row * spacing) / worldSize) * 2 * Math.PI)) / Math.PI) * 180
        ]
      }
    }))
  );
}

describe.each(VIEWS)('circles on a globe, $title', ({title, ...view}) => {
  test.each([
    ['viewport', 'map'],
    ['viewport', 'viewport'],
    ['map', 'map'],
    ['map', 'viewport']
  ])('with a %s alignment and a %s scale', async (alignment, scale) => {
    const style: any = {
      version: 8,
      projection: {type: 'globe'},
      sources: {
        points: {
          type: 'geojson',
          data: {type: 'FeatureCollection', features: getPoints({title, ...view}, 140)}
        }
      },
      layers: [
        {id: 'background', type: 'background', paint: {'background-color': '#d0e0f0'}},
        {
          id: 'circles',
          type: 'circle',
          source: 'points',
          paint: {
            'circle-color': '#ffd34d',
            'circle-radius': 48,
            'circle-stroke-color': '#123a6b',
            'circle-stroke-width': 8,
            'circle-pitch-alignment': alignment,
            'circle-pitch-scale': scale
          }
        }
      ]
    };
    const scene: ReferenceScene = {
      id: 'circle-globe',
      style: 'ofm-positron',
      center: [view.longitude, view.latitude],
      zoom: view.zoom
    };
    const {pitch, bearing} = view;
    const reference = await renderMapLibre(structuredClone(style), scene, {pitch, bearing});
    const candidate = await renderGlobe(style, view);
    expect(reference.problems).toEqual([]);

    const measured = comparePixels(reference.pixels, candidate, [0xd0, 0xe0, 0xf0]);
    if (OUTPUT) {
      const name = `circle-globe-${title}-${alignment}-${scale}`;
      await writeComparison(name, [reference.pixels, candidate], measured);
    }
    expect(measured.drawn, 'pixels of the circles').toBeGreaterThan(100_000);
    if (IS_SOFTWARE) {
      expect(measured.largest, 'the largest difference of a color').toBeLessThan(SOFTWARE_LIMIT);
    } else if (alignment === 'viewport') {
      expect(measured.different, `pixels that differ, by up to ${measured.largest}`).toBe(0);
    } else {
      // Both renderers divide the square around a circle into 3 by 3 flat parts. Our square is half a
      // pixel larger on each side, so the parts are not at exactly the same places.
      expect(measured.different / measured.drawn).toBeLessThan(0.01);
      expect(measured.largest).toBeLessThan(20);
    }
  }, 120_000);
});
