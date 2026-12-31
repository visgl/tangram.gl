// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * The style's `sky` draws as MapLibre GL JS draws it on a map: the sky color above the horizon
 * line, blended to the horizon color in a band above the line.
 *
 * Each case draws a background and a sky, pitched far enough for the sky to show, with both
 * renderers, and compares every pixel. The two renderers end the ground at different rows near
 * the horizon line: deck.gl's far plane ends it above MapLibre's horizon line, and MapLibre's
 * tiles can end it below. The rows between the ends of the ground and the line are left out of
 * the pixel comparison. With `VITE_SKY_OUTPUT=1`, a comparison image of each case and the
 * measured values are written to `__output__/`.
 */

import {WebMercatorViewport} from '@deck.gl/core';
import {afterAll, describe, expect, test} from 'vitest';
import {commands} from 'vitest/browser';
import {renderBasemapLayer, renderMapLibre, type RenderOptions} from './renderers';
import {VIEWPORT, type ReferenceScene} from './scenes';

const env = (import.meta as any).env || {};
const OUTPUT = env.VITE_SKY_OUTPUT === '1';

const SCENE: ReferenceScene = {id: 'sky-z4', style: 'ofm-positron', center: [0, 41], zoom: 4};

type SkyCase = {
  id: string;
  /** The style's `sky`. */
  sky: Record<string, unknown>;
  options: RenderOptions;
  /** Default 4. */
  zoom?: number;
};

const CASES: SkyCase[] = [
  {id: 'default sky, pitch 80', sky: {}, options: {pitch: 80}},
  {
    // Not turned: with a bearing, both renderers end the ground where their tiles end, which is
    // not a row of the view.
    id: 'custom colors and band, pitch 75',
    sky: {'sky-color': '#2a62c9', 'horizon-color': '#f7c873', 'sky-horizon-blend': 0.3},
    options: {pitch: 75}
  },
  {
    id: 'zoom expressions, translucent sky, pitch 85',
    sky: {
      'sky-color': ['interpolate', ['linear'], ['zoom'], 0, '#000033', 8, '#6699ff'],
      'horizon-color': 'rgba(255, 128, 64, 0.5)',
      'sky-horizon-blend': ['interpolate', ['linear'], ['zoom'], 0, 1, 8, 0.2]
    },
    options: {pitch: 85}
  },
  {
    // MapLibre's far plane is behind its horizon line, so the sky starts at the end of the ground.
    id: 'close to the ground, pitch 80',
    sky: {'sky-color': '#2a62c9', 'horizon-color': '#f7c873', 'sky-horizon-blend': 0.3},
    options: {pitch: 80},
    zoom: 19
  },
  {id: 'no sky in view, pitch 60', sky: {}, options: {pitch: 60}}
];

/** The most the median pixel may differ from MapLibre's at the same place, summed over RGB. */
const MEDIAN_PIXEL_TOLERANCE = 3;

/** The most the 99th percentile pixel away from the horizon line may differ, summed over RGB. */
const P99_PIXEL_TOLERANCE = 3;

/** The rows around the ends of the ground that the pixel comparison also leaves out. */
const HORIZON_MARGIN = 2;

function getSkyStyle({sky}: SkyCase): any {
  return {
    version: 8,
    sources: {},
    // Without the fog, the ends of the ground have its color.
    sky: {'fog-ground-blend': 1, ...sky},
    layers: [{id: 'background', type: 'background', paint: {'background-color': '#4f7a4f'}}]
  };
}

/** The row of MapLibre's horizon line from the top of the view, as `getMercatorHorizon` puts it. */
function getHorizonRow(pitch: number): number {
  const cameraToCenter = VIEWPORT.height / 2 / Math.tan(Math.atan(0.5 / 1.5));
  const pitchRadians = (pitch * Math.PI) / 180;
  const horizon =
    cameraToCenter *
    Math.min(
      Math.tan(Math.PI / 2 - pitchRadians) * 0.85,
      Math.tan((89.25 * Math.PI) / 180 - pitchRadians)
    );
  return VIEWPORT.height / 2 - horizon;
}

/**
 * The row where deck.gl's ground ends, from the top of the view: where the ground meets the far
 * plane of the view's projection, below the center of the view.
 */
function getGroundEndRow(pitch: number, zoom: number): number {
  const {projectionMatrix} = new WebMercatorViewport({...VIEWPORT, zoom, pitch});
  const far = projectionMatrix[14] / (projectionMatrix[10] + 1);
  // deck.gl's camera is 1.5 view heights from the center of the view.
  const height = 1.5 * Math.cos((pitch * Math.PI) / 180);
  const depression = ((90 - pitch) * Math.PI) / 180;
  const tangent = (far * Math.sin(depression) - height) / (far * Math.cos(depression));
  return VIEWPORT.height / 2 - tangent * (VIEWPORT.height / 2) * projectionMatrix[5];
}

/** The top row of MapLibre's ground in the middle column, counted up from the bottom row. */
function getReferenceGroundEndRow(pixels: Uint8ClampedArray): number {
  const column = VIEWPORT.width / 2;
  const ground = pixels.slice(((VIEWPORT.height - 1) * VIEWPORT.width + column) * 4).slice(0, 3);
  for (let row = VIEWPORT.height - 1; row >= 0; row--) {
    const index = (row * VIEWPORT.width + column) * 4;
    if ([0, 1, 2].some(channel => pixels[index + channel] !== ground[channel])) {
      return row + 1;
    }
  }
  return 0;
}

/**
 * The median and the 99th percentile summed RGB differences, away from the rows between the ends
 * of the ground.
 */
function compare(reference: Uint8ClampedArray, candidate: Uint8ClampedArray, pitch: number, zoom: number) {
  const horizonRow = getHorizonRow(pitch);
  const groundEndRow = getGroundEndRow(pitch, zoom);
  const referenceGroundEndRow = getReferenceGroundEndRow(reference);
  const top = Math.min(horizonRow, groundEndRow, referenceGroundEndRow) - HORIZON_MARGIN;
  const bottom = Math.max(horizonRow, groundEndRow, referenceGroundEndRow) + HORIZON_MARGIN;
  const differences: number[] = [];
  for (let row = 0; row < VIEWPORT.height; row++) {
    const center = row + 0.5;
    if (center > top && center < bottom) {
      continue;
    }
    for (let column = 0; column < VIEWPORT.width; column++) {
      const index = (row * VIEWPORT.width + column) * 4;
      let difference = 0;
      for (let channel = 0; channel < 3; channel++) {
        difference += Math.abs(reference[index + channel] - candidate[index + channel]);
      }
      differences.push(difference);
    }
  }
  const count = differences.length;
  differences.sort((a, b) => a - b);
  return {
    horizonRow,
    groundEndRow,
    referenceGroundEndRow,
    medianDifference: differences[Math.floor(count / 2)],
    p99Difference: differences[Math.floor(count * 0.99)],
    maxDifference: differences[count - 1]
  };
}

async function writeComparison(id: string, reference: Uint8ClampedArray, candidate: Uint8ClampedArray) {
  const {width, height} = VIEWPORT;
  const canvas = document.createElement('canvas');
  canvas.width = width * 3;
  canvas.height = height;
  const context = canvas.getContext('2d')!;
  context.putImageData(new ImageData(new Uint8ClampedArray(reference), width, height), 0, 0);
  context.putImageData(new ImageData(new Uint8ClampedArray(candidate), width, height), width, 0);
  // The difference, amplified 8 times, black where the renders agree.
  const difference = new Uint8ClampedArray(reference.length);
  for (let index = 0; index < reference.length; index += 4) {
    for (let channel = 0; channel < 3; channel++) {
      difference[index + channel] =
        Math.abs(reference[index + channel] - candidate[index + channel]) * 8;
    }
    difference[index + 3] = 255;
  }
  context.putImageData(new ImageData(difference, width, height), width * 2, 0);
  const name = id.replace(/[^a-z0-9]+/gi, '-').toLowerCase();
  await commands.writeFile(
    `modules/basemap-layers/test/reference-render/__output__/sky-${name}.png`,
    canvas.toDataURL('image/png').split(',')[1],
    'base64'
  );
}

const measured: Record<string, unknown> = {};

describe('sky', () => {
  test.each(CASES)('$id', async skyCase => {
    const style = getSkyStyle(skyCase);
    const scene = {...SCENE, zoom: skyCase.zoom ?? SCENE.zoom};
    const reference = await renderMapLibre(structuredClone(style), scene, skyCase.options);
    const candidate = await renderBasemapLayer(structuredClone(style), scene, {atmosphere: true}, skyCase.options);
    if (OUTPUT) {
      await writeComparison(skyCase.id, reference.pixels, candidate.pixels);
    }
    expect(reference.problems).toEqual([]);
    expect(candidate.problems).toEqual([]);

    const colors = compare(reference.pixels, candidate.pixels, skyCase.options.pitch ?? 0, scene.zoom);
    measured[skyCase.id] = colors;
    expect(colors.medianDifference, 'median pixel difference from MapLibre').toBeLessThanOrEqual(
      MEDIAN_PIXEL_TOLERANCE
    );
    expect(colors.p99Difference, '99th percentile pixel difference').toBeLessThanOrEqual(
      P99_PIXEL_TOLERANCE
    );
  }, 120_000);

  afterAll(async () => {
    if (OUTPUT) {
      await commands.writeFile(
        'modules/basemap-layers/test/reference-render/__output__/sky.json',
        `${JSON.stringify(measured, null, 2)}\n`
      );
    }
  });
});
