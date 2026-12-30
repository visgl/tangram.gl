// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/** Compares the ends of the dashes at the corner of a line with those of MapLibre GL JS. */

import {describe, expect, test} from 'vitest';
import {
  deviceType,
  drawMapLibre,
  drawTile,
  type FadeScene,
  getDifference,
  toLngLat
} from './crossfade-comparison';

/** A line of two sides with this angle between them, in degrees. */
function getScene(angle: number, cap: string, join: string, dashes: number[]): FadeScene {
  const half = ((angle / 2) * Math.PI) / 180;
  const [x, y] = [Math.sin(half) * 90, Math.cos(half) * 90];
  return {
    layer: {
      type: 'line',
      layout: {'line-cap': cap, 'line-join': join},
      paint: {'line-color': '#000000', 'line-width': 12, 'line-dasharray': dashes}
    },
    features: [
      {
        type: 'Feature',
        properties: {},
        geometry: {
          type: 'LineString',
          coordinates: [[-x, y / 2], [0, -y / 2], [x, y / 2]].map(toLngLat)
        }
      }
    ]
  };
}

describe(`${deviceType}: dashes at the corner of a line`, () => {
  // Measured on an Apple M5: 0.04, 0.05, 0.016 and 0.137. With dashes that end straight across the segment:
  // 0.13, 0.32, 0.062 and 0.211. A square cap makes the dashes of MapLibre GL JS a little longer. At 30
  // degrees, the ends are straight, and the difference is 0.106.
  test.each([
    [90, 'butt', 'miter', [0.5, 0.5], 0.07],
    [120, 'butt', 'bevel', [0.5, 0.5], 0.08],
    [120, 'round', 'round', [1, 1], 0.035],
    [90, 'square', 'miter', [0.5, 0.5], 0.17],
    [30, 'butt', 'miter', [0.5, 0.5], 0.12]
  ])('of %d degrees with %s caps and %s joins', async (angle, cap, join, dashes, limit) => {
    const scene = getScene(angle, cap, join, dashes);
    const expected = await drawMapLibre(scene, [5], 0);
    const image = await drawTile(scene, [{zoom: 5, now: 300}]);
    expect(getDifference(expected, image)).toBeLessThan(limit);
  });
});
