// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * SDF icons and their halos (`icon-color`, `icon-halo-color`, `icon-halo-width`,
 * `icon-halo-blur`), as MapLibre GL JS draws them. The `sprites/sdf-disc` fixture holds one SDF
 * image: a disc of radius 8 px whose alpha channel is its distance field (192 at the edge, 32 less
 * per pixel outward, as the style specification's SDF images). Three points draw it, each with
 * its own size and halo: a red fill with a green halo on black, so each pixel tells whether it
 * shows the fill, the halo or neither. Both renders are compared pixel by pixel. With
 * `VITE_ICON_HALO_OUTPUT=1`, the renders are written to `__output__/`.
 */

import {describe, expect, test} from 'vitest';
import {commands} from 'vitest/browser';
import {loadReferenceStyle, toFixtureUrl} from './fixtures';
import {renderBasemapLayer, renderMapLibre} from './renderers';
import {VIEWPORT, type ReferenceScene} from './scenes';

const env = (import.meta as any).env || {};
const OUTPUT = env.VITE_ICON_HALO_OUTPUT === '1';

const SCENE: ReferenceScene = {
  id: 'icon-halo-z2',
  style: 'ofm-positron',
  center: [0, 0],
  zoom: 2
};

/** Each point's `icon-size`, `icon-halo-width` and `icon-halo-blur`, read by the style. */
const POINTS: {coordinates: [number, number]; size: number; width: number; blur: number}[] = [
  {coordinates: [-30, 15], size: 1, width: 3, blur: 0},
  {coordinates: [30, 15], size: 2, width: 2, blur: 1},
  {coordinates: [0, -25], size: 1.5, width: 0, blur: 0}
];

/** Black background, red fill, green halo. */
const COLORS = [
  [0, 0, 0],
  [255, 0, 0],
  [0, 255, 0]
];

/**
 * Least share of the pixels either renderer draws the fill or the halo on that both draw the
 * same on. Measured: 0.999. Drawn as alpha masks without halos, as before `SdfIconExtension`:
 * 0.620.
 */
const MIN_OVERLAP = 0.95;

/**
 * Most mean difference of the red and green channels, out of 255, over those pixels. Measured:
 * 0.5. Before `SdfIconExtension`: 52.7.
 */
const MAX_MEAN_DIFFERENCE = 12;

async function getStyle(): Promise<any> {
  const reference = await loadReferenceStyle(SCENE.style);
  return {
    version: 8,
    glyphs: reference.glyphs,
    sprite: toFixtureUrl('https://sprites/sdf-disc'),
    sources: {
      points: {
        type: 'geojson',
        data: {
          type: 'FeatureCollection',
          features: POINTS.map(({coordinates, ...properties}) => ({
            type: 'Feature',
            geometry: {type: 'Point', coordinates},
            properties
          }))
        }
      }
    },
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#000000'}},
      {
        id: 'icons',
        type: 'symbol',
        source: 'points',
        layout: {
          'icon-image': 'disc',
          'icon-size': ['get', 'size'],
          'icon-allow-overlap': true
        },
        paint: {
          'icon-color': '#ff0000',
          'icon-halo-color': '#00ff00',
          'icon-halo-width': ['get', 'width'],
          'icon-halo-blur': ['get', 'blur']
        }
      }
    ]
  };
}

/** The color a pixel shows, as an index into `COLORS`: the nearest. 0 is the background. */
function getColor(pixels: Uint8ClampedArray, index: number): number {
  let nearest = 0;
  let nearestDistance = Infinity;
  for (let color = 0; color < COLORS.length; color++) {
    const [r, g, b] = COLORS[color];
    const distance =
      (pixels[index] - r) ** 2 + (pixels[index + 1] - g) ** 2 + (pixels[index + 2] - b) ** 2;
    if (distance < nearestDistance) {
      nearest = color;
      nearestDistance = distance;
    }
  }
  return nearest;
}

/**
 * Over the pixels either render shows the fill or the halo on: the share where both show the
 * same, and the mean absolute difference of the red and green channels.
 */
function compare(reference: Uint8ClampedArray, candidate: Uint8ClampedArray) {
  let either = 0;
  let both = 0;
  let difference = 0;
  for (let index = 0; index < reference.length; index += 4) {
    const inReference = getColor(reference, index);
    const inCandidate = getColor(candidate, index);
    if (inReference || inCandidate) {
      either++;
      difference +=
        (Math.abs(reference[index] - candidate[index]) +
          Math.abs(reference[index + 1] - candidate[index + 1])) /
        2;
    }
    if (inReference && inReference === inCandidate) both++;
  }
  const count = Math.max(either, 1);
  return {either, overlap: both / count, meanDifference: difference / count};
}

async function writePng(name: string, pixels: Uint8ClampedArray): Promise<void> {
  const canvas = document.createElement('canvas');
  canvas.width = VIEWPORT.width;
  canvas.height = VIEWPORT.height;
  canvas
    .getContext('2d')!
    .putImageData(new ImageData(new Uint8ClampedArray(pixels), VIEWPORT.width), 0, 0);
  const base64 = canvas.toDataURL('image/png').split(',')[1];
  const directory = 'modules/basemap-layers/test/reference-render/__output__';
  await commands.writeFile(`${directory}/${name}.png`, base64, 'base64');
}

describe('SDF icon halos', () => {
  test('draw as MapLibre draws them', async () => {
    const style = await getStyle();
    const reference = await renderMapLibre(structuredClone(style), SCENE);
    const candidate = await renderBasemapLayer(structuredClone(style), SCENE);
    expect(reference.problems).toEqual([]);
    expect(candidate.problems).toEqual([]);
    const scores = compare(reference.pixels, candidate.pixels);
    if (OUTPUT) {
      await writePng('icon-halo-maplibre', reference.pixels);
      await writePng('icon-halo-basemap', candidate.pixels);
      console.warn('icon-halo', JSON.stringify(scores));
    }
    expect(scores.either, 'pixels either renderer draws an icon on').toBeGreaterThan(1_500);
    expect(scores.overlap, 'share of icon pixels both draw alike').toBeGreaterThanOrEqual(
      MIN_OVERLAP
    );
    expect(scores.meanDifference, 'mean channel difference').toBeLessThanOrEqual(
      MAX_MEAN_DIFFERENCE
    );
  }, 240_000);
});
