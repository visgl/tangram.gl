// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * The fog of the style's `sky` draws on the style's `terrain` as MapLibre GL JS draws it.
 *
 * Each case draws a background on a terrain at sea level with both renderers, and compares the
 * pixels below the horizon line. With `VITE_TERRAIN_FOG_OUTPUT=1`, a comparison image of each case
 * and the measured values are written to `__output__/`.
 */

import {describe, expect, test} from 'vitest';
import {writeComparison} from './comparison-output';
import {FIXTURE_ROOT} from './fixtures';
import {renderBasemapLayer, renderMapLibre} from './renderers';
import {VIEWPORT, type ReferenceScene} from './scenes';

const env = (import.meta as any).env || {};
const OUTPUT = env.VITE_TERRAIN_FOG_OUTPUT === '1';

const CASES: {id: string; sky: Record<string, unknown>; pitch: number}[] = [
  {id: 'default fog, pitch 62', sky: {}, pitch: 62},
  {id: 'default fog, pitch 65', sky: {}, pitch: 65},
  {id: 'default fog, pitch 80', sky: {}, pitch: 80},
  {
    id: 'custom colors and distances, pitch 75',
    sky: {
      'fog-color': 'rgba(40, 80, 200, 0.7)',
      'horizon-color': '#f7c873',
      'fog-ground-blend': 0.2,
      'horizon-fog-blend': 0.6
    },
    pitch: 75
  },
  {
    id: 'zoom expressions, pitch 75',
    sky: {
      'fog-color': ['interpolate', ['linear'], ['zoom'], 0, '#ff0000', 8, '#0000ff'],
      'fog-ground-blend': ['interpolate', ['linear'], ['zoom'], 0, 1, 8, 0]
    },
    pitch: 75
  },
  {id: 'no fog, pitch 60', sky: {'fog-ground-blend': 0}, pitch: 60}
];

/** The rows below the horizon line that are left out: the renderers end the ground at other rows. */
const HORIZON_MARGIN = 4;

/** The most that a color channel of a pixel may differ. */
const TOLERANCE = 2;

function getFogStyle(sky: Record<string, unknown>): any {
  return {
    version: 8,
    sources: {
      dem: {
        type: 'raster-dem',
        // One image for all tiles. The low `maxzoom` keeps the count of terrain tiles small: with
        // software rendering, a view of 42 tiles needs more than one minute.
        tiles: [`${location.origin}/${FIXTURE_ROOT}/terrain/sea-level.png`],
        encoding: 'terrarium',
        tileSize: 256,
        maxzoom: 1
      }
    },
    terrain: {source: 'dem'},
    sky,
    layers: [{id: 'background', type: 'background', paint: {'background-color': '#4f7a4f'}}]
  };
}

/** The first row below the horizon line of MapLibre GL JS (its `getMercatorHorizon`). */
function getFirstGroundRow(pitch: number): number {
  const cameraToCenter = VIEWPORT.height * 1.5;
  const horizon = cameraToCenter * Math.tan(((90 - pitch) * Math.PI) / 180) * 0.85;
  return Math.max(Math.ceil(VIEWPORT.height / 2 - horizon), 0) + HORIZON_MARGIN;
}

/** The greatest difference of a color channel below the horizon line. */
function getMaxGroundDifference(
  reference: Uint8ClampedArray,
  candidate: Uint8ClampedArray,
  pitch: number
): number {
  let maxDifference = 0;
  for (let index = getFirstGroundRow(pitch) * VIEWPORT.width * 4; index < reference.length; index++) {
    maxDifference = Math.max(maxDifference, Math.abs(reference[index] - candidate[index]));
  }
  return maxDifference;
}

describe('terrain fog', () => {
  test.each(CASES)('$id', async ({id, sky, pitch}) => {
    const scene: ReferenceScene = {id, style: 'ofm-positron', center: [0, 0], zoom: 6};
    const style = getFogStyle(sky);
    const reference = await renderMapLibre(structuredClone(style), scene, {pitch});
    const candidate = await renderBasemapLayer(style, scene, {atmosphere: true}, {pitch});
    const maxDifference = getMaxGroundDifference(reference.pixels, candidate.pixels, pitch);
    if (OUTPUT) {
      await writeComparison(`terrain fog ${id}`, [reference.pixels, candidate.pixels], {maxDifference});
    }
    expect(reference.problems).toEqual([]);
    expect(candidate.problems).toEqual([]);
    expect(maxDifference).toBeLessThanOrEqual(TOLERANCE);
  }, 120_000);
});
