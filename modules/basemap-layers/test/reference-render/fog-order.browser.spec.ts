// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * The fog of the `sky` on a map without `terrain` is after the last flat layer that is visible, as in
 * MapLibre GL JS. The flat layers and the circle of the scene have one source. A comparison image is written
 * to `__output__/`.
 */

import {expect, test} from 'vitest';
import {writeComparison} from './comparison-output';
import {renderBasemapLayer, renderMapLibre} from './renderers';
import {VIEWPORT, type ReferenceScene} from './scenes';

const PITCH = 70;
const SKY = {'fog-color': '#3355aa', 'horizon-color': '#f7c873', 'fog-ground-blend': 0};

/** A box in pixels from the center of the view, x to the right and y up. */
function getBox(kind: string, zoom: number, [west, south, east, north]: number[]) {
  const [left, bottom, right, top] = [west, south, east, north].map(value => (value * 360) / (512 * 2 ** zoom));
  const ring = [[left, bottom], [right, bottom], [right, top], [left, top], [left, bottom]];
  return {type: 'Feature', properties: {kind}, geometry: {type: 'Polygon', coordinates: [ring]}};
}

async function renderBoth(id: string, zoom: number, features: any[], layers: object[]) {
  const style: any = {
    version: 8,
    sky: SKY,
    sources: {data: {type: 'geojson', data: {type: 'FeatureCollection', features}}},
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#4f7a4f'}},
      ...layers.map(layer => ({source: 'data', ...layer}))
    ]
  };
  const scene: ReferenceScene = {id, style: 'ofm-positron', center: [0, 0], zoom};
  const options = {pitch: PITCH};
  const reference = await renderMapLibre(structuredClone(style), scene, options);
  const candidate = await renderBasemapLayer(structuredClone(style), scene, {atmosphere: true}, options);
  expect(reference.problems).toEqual([]);
  expect(candidate.problems).toEqual([]);
  const differences: number[] = [];
  // Below the horizon.
  for (let index = VIEWPORT.width * 100 * 4; index < reference.pixels.length; index += 4) {
    differences.push(
      [0, 1, 2].reduce(
        (sum, channel) => sum + Math.abs(reference.pixels[index + channel] - candidate.pixels[index + channel]),
        0
      )
    );
  }
  differences.sort((a, b) => a - b);
  const share = differences.filter(value => value > 12).length / differences.length;
  await writeComparison(id, [reference.pixels, candidate.pixels], {share, max: differences.at(-1)});
  return {reference: reference.pixels, candidate: candidate.pixels, share};
}

test('a circle after the last visible flat layer has no fog', async () => {
  const zoom = 9;
  const features = [getBox('ground', zoom, [-3000, -3000, 3000, 400])];
  const point = {type: 'Feature', properties: {kind: 'point'}, geometry: {type: 'Point', coordinates: [0, 180 * 360 / (512 * 2 ** zoom)]}};
  const {reference, candidate, share} = await renderBoth('fog-order-circle', zoom, [...features, point], [
    {id: 'ground', type: 'fill', filter: ['==', ['get', 'kind'], 'ground'], paint: {'fill-color': '#d0d0d0'}},
    {
      id: 'circle',
      type: 'circle',
      filter: ['==', ['get', 'kind'], 'point'],
      paint: {'circle-color': '#ff0000', 'circle-radius': 30}
    },
    {id: 'line', type: 'line', minzoom: 10, filter: ['==', ['get', 'kind'], 'ground']}
  ]);
  const isRed = (pixels: Uint8ClampedArray) => {
    let count = 0;
    for (let index = 0; index < pixels.length; index += 4) {
      count += pixels[index] === 255 && pixels[index + 1] === 0 && pixels[index + 2] === 0 ? 1 : 0;
    }
    return count;
  };
  expect(isRed(reference), 'red pixels of MapLibre').toBeGreaterThan(500);
  expect(isRed(candidate) / isRed(reference), 'red pixels').toBeCloseTo(1, 1);
  expect(share).toBeLessThan(0.01);
}, 120_000);
