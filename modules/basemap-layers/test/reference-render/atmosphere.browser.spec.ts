// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * The atmosphere of the style's `sky` draws over and around a globe as MapLibre GL JS draws it: as light that
 * adds to a dark ground, and that does not go past white on a light one. With `VITE_ATMOSPHERE_OUTPUT=1`,
 * a comparison image of each case is written to `__output__/`.
 */

import {expect, test} from 'vitest';
import {writeComparison} from './comparison-output';
import {createGlobeRenderer} from './globe-renderer';
import {renderMapLibre} from './renderers';
import {VIEWPORT, type ReferenceScene} from './scenes';

const OUTPUT = (import.meta as any).env?.VITE_ATMOSPHERE_OUTPUT === '1';

const renderGlobe = createGlobeRenderer();

const SCENE: ReferenceScene = {id: 'atmosphere', style: 'ofm-positron', center: [20, 0], zoom: 0.5};

/** The summed RGB differences of the pixels, from the smallest. */
function getDifferences(a: Uint8ClampedArray, b: Uint8ClampedArray): number[] {
  const {width, height} = VIEWPORT;
  return Array.from({length: width * height}, (_, pixel) =>
    [0, 1, 2].reduce((sum, i) => sum + Math.abs(a[4 * pixel + i] - b[4 * pixel + i]), 0)
  ).sort((x, y) => x - y);
}

test.each([
  ['a dark ground', '#102010'],
  ['a light ground', '#e0d8c8']
])('the atmosphere over %s', async (name, color) => {
  const getStyle = (blend: number): any => ({
    version: 8,
    projection: {type: 'globe'},
    // `renderGlobe` waits for the tiles of a source.
    sources: {empty: {type: 'geojson', data: {type: 'FeatureCollection', features: []}}},
    // The sun is at the side, so a part of the globe is at night.
    light: {anchor: 'viewport', position: [1.5, 90, 80]},
    sky: {'atmosphere-blend': blend},
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': color}},
      {id: 'empty', type: 'fill', source: 'empty'}
    ]
  });
  const reference = await renderMapLibre(getStyle(1), SCENE);
  expect(reference.problems).toEqual([]);
  const [longitude, latitude] = SCENE.center;
  const viewState = {longitude, latitude, zoom: SCENE.zoom};
  const candidate = await renderGlobe(getStyle(1), viewState, {atmosphere: true});
  const differences = getDifferences(reference.pixels, candidate);
  const [median, p98] = [0.5, 0.98].map(share => differences[Math.floor(differences.length * share)]);
  if (OUTPUT) {
    await writeComparison(`atmosphere ${name}`, [reference.pixels, candidate], {median, p98});
  }
  expect(median).toBeLessThanOrEqual(3);
  expect(p98).toBeLessThanOrEqual(6);
  // The air changes the picture.
  const plain = await renderGlobe(getStyle(0), viewState, {atmosphere: true});
  expect(getDifferences(plain, candidate)[Math.floor(differences.length * 0.98)]).toBeGreaterThan(40);
});
