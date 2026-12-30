// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/** Compares the fade of a blurred line at a bevel with that of MapLibre GL JS. */

import {describe, expect, test} from 'vitest';
import {
  deviceType,
  drawMapLibre,
  drawTile,
  type FadeScene,
  getDifference,
  toLngLat
} from './crossfade-comparison';

/** A line with a right angle. */
function getScene(blur: unknown): FadeScene {
  return {
    layer: {
      type: 'line',
      layout: {'line-join': 'bevel'},
      paint: {'line-color': '#000000', 'line-width': 24, 'line-blur': blur}
    },
    features: [
      {
        type: 'Feature',
        properties: {blur: 8},
        geometry: {type: 'LineString', coordinates: [[-64, 32], [0, -32], [64, 32]].map(toLngLat)}
      }
    ]
  };
}

describe(`${deviceType}: line-blur at a bevel`, () => {
  // Measured on an Apple M5, WebGL and WebGPU: 0.013 and 0.012. Without the fade of the cut: 0.026 and 0.022.
  test.each([
    ['a layer', 8],
    ['a feature', ['get', 'blur']]
  ])('fades the cut edge with the blur of %s', async (_name, blur) => {
    const scene = getScene(blur);
    const expected = await drawMapLibre(scene, [5], 0);
    const image = await drawTile(scene, [{zoom: 5, now: 300}]);
    expect(getDifference(expected, image)).toBeLessThan(0.018);
  });
});
