// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * Compares the layout of lines, fills and circles between two integer zooms with MapLibre GL JS's. The
 * style specification evaluates layout properties at integer zooms only: at zoom 4.8, a value that changes
 * at zoom 4.5 is still the value of zoom 4. `BasemapLayer` used to take the value at zoom 4.75.
 *
 * The scenes have no network data. Each is one style layer with two features that overlap. As a control,
 * MapLibre GL JS draws each scene again with the value that the property has at zoom 4.75. With
 * `VITE_LAYOUT_ZOOM_OUTPUT=1`, a comparison image of each scene is written to `__output__/`.
 */

import {expect, test} from 'vitest';
import {writeComparison} from './comparison-output';
import {renderBasemapLayer, renderMapLibre} from './renderers';
import type {ReferenceScene} from './scenes';

const env = (import.meta as any).env || {};
const OUTPUT = env.VITE_LAYOUT_ZOOM_OUTPUT === '1';

/** The view is inside one tile of zoom 4. */
const SCENE: ReferenceScene = {
  id: 'geometry-layout-zoom',
  style: 'ofm-positron',
  center: [11, 11],
  zoom: 4.8
};

type LayerType = 'line' | 'fill' | 'circle';

/** Offsets from the center of the view, in degrees of longitude and latitude. */
const GEOMETRIES: Record<LayerType, object[]> = {
  line: [
    {type: 'LineString', coordinates: [[-4.5, -2.5], [-1, 2.5], [2.5, -2.5]]},
    {type: 'LineString', coordinates: [[-2.5, 2.5], [1, -2.5], [4.5, 2.5]]}
  ],
  fill: [
    {type: 'Polygon', coordinates: [[[-4, -3], [1, -3], [1, 2], [-4, 2], [-4, -3]]]},
    {type: 'Polygon', coordinates: [[[-1, -2], [4, -2], [4, 3], [-1, 3], [-1, -2]]]}
  ],
  circle: [
    {type: 'Point', coordinates: [-1, 0]},
    {type: 'Point', coordinates: [1, 0]}
  ]
};

const COLOR = ['get', 'color'];
const PAINT: Record<LayerType, object> = {
  line: {'line-width': 60, 'line-color': COLOR},
  fill: {'fill-color': COLOR},
  circle: {'circle-radius': 80, 'circle-color': COLOR}
};

const RANK = ['get', 'rank'];
const REVERSE_RANK = ['-', ['get', 'rank']];
const getStep = (before: unknown, after: unknown) => ['step', ['zoom'], before, 4.5, after];

/** The property, its value, its value at zoom 4.75, and the layout that it needs. */
const CASES: [name: string, value: unknown, later: unknown, layout?: object][] = [
  ['line-cap', getStep('butt', 'round'), 'round'],
  ['line-join', getStep('miter', 'round'), 'round'],
  ['line-miter-limit', ['interpolate', ['linear'], ['zoom'], 4, 1, 5, 5], 4, {'line-join': 'miter'}],
  ['line-sort-key', getStep(RANK, REVERSE_RANK), REVERSE_RANK],
  ['fill-sort-key', getStep(RANK, REVERSE_RANK), REVERSE_RANK],
  ['circle-sort-key', getStep(RANK, REVERSE_RANK), REVERSE_RANK]
];

const moveToCenter = (coordinates: any): any =>
  typeof coordinates[0] === 'number'
    ? coordinates.map((value: number, axis: number) => value + SCENE.center[axis])
    : coordinates.map(moveToCenter);

function getStyle(name: string, layout: object): any {
  const type = name.split('-')[0] as LayerType;
  return {
    version: 8,
    sources: {
      data: {
        type: 'geojson',
        data: {
          type: 'FeatureCollection',
          features: GEOMETRIES[type].map((geometry: any, index) => ({
            type: 'Feature',
            properties: {rank: index + 1, color: ['#d02020', '#2050d0'][index]},
            geometry: {...geometry, coordinates: moveToCenter(geometry.coordinates)}
          }))
        }
      }
    },
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#ffffff'}},
      {id: 'layer', source: 'data', type, layout, paint: PAINT[type]}
    ]
  };
}

/** How much two renders differ, in pixels of full strength: a smooth edge counts by its coverage. */
function getDifference(first: Uint8ClampedArray, second: Uint8ClampedArray): number {
  let sum = 0;
  for (let index = 0; index < first.length; index += 4) {
    sum += Math.max(...[0, 1, 2].map(channel => Math.abs(first[index + channel] - second[index + channel])));
  }
  return Math.round(sum / 255);
}

test.each(CASES)('%s at zoom 4.8 has its value of zoom 4', async (name, value, later, layout) => {
  const style = getStyle(name, {...layout, [name]: value});
  const reference = await renderMapLibre(structuredClone(style), SCENE);
  const control = await renderMapLibre(getStyle(name, {...layout, [name]: later}), SCENE);
  const candidate = await renderBasemapLayer(style, SCENE);
  expect([...reference.problems, ...control.problems, ...candidate.problems]).toEqual([]);
  const measured = {
    difference: getDifference(reference.pixels, candidate.pixels),
    control: getDifference(reference.pixels, control.pixels)
  };
  if (OUTPUT) {
    await writeComparison(`layout zoom ${name}`, [reference.pixels, candidate.pixels, control.pixels], measured);
  }
  // The smooth edges of the two renderers are different, by 17 to 352 pixels in these scenes.
  expect(measured.control, 'the property shows in the scene').toBeGreaterThan(700);
  expect(measured.difference).toBeLessThan(measured.control / 3);
}, 120_000);
