// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// deck.gl-community
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * Buildings are shaded as MapLibre GL JS shades `fill-extrusion`: from the style's `light`, with
 * walls darkening toward the ground (`fill-extrusion-vertical-gradient`). deck.gl's default lights
 * drew them in other colors, which in the split view example stood out more than any other
 * difference.
 *
 * Each case renders OpenFreeMap Liberty's `building-3d` alone on black, opaque in most cases, at
 * pitch 60 over the street grid of `new-york-positron-z14.2`, with both renderers, and compares the
 * colors of the pixels that both draw a building on. With `VITE_EXTRUSION_LIGHTING_OUTPUT=1`, a comparison
 * image of each case and the measured colors are written to `__output__/`.
 */

import {afterAll, describe, expect, test} from 'vitest';
import {commands} from 'vitest/browser';
import {loadReferenceStyle} from './fixtures';
import {renderBasemapLayer, renderMapLibre} from './renderers';
import {DEFAULT_SCENES, VIEWPORT} from './scenes';

const env = (import.meta as any).env || {};
const OUTPUT = env.VITE_EXTRUSION_LIGHTING_OUTPUT === '1';

const SCENE = {
  ...DEFAULT_SCENES.find(scene => scene.id === 'new-york-positron-z14.2')!,
  style: 'ofm-liberty' as const
};
const PITCH = 60;

type LightingCase = {
  id: string;
  /** Replaces the building layer's paint. */
  paint?: Record<string, unknown>;
  /** The style's `light`. */
  light?: Record<string, unknown>;
  /** Camera bearing, in degrees. Default 0. */
  bearing?: number;
};

const CASES: LightingCase[] = [
  {id: "Liberty's buildings, default light"},
  {id: 'saturated color', paint: {'fill-extrusion-color': '#c04020'}},
  {id: 'without the vertical gradient', paint: {'fill-extrusion-vertical-gradient': false}},
  // MapLibre colors only the closest surface: the walls behind a building do not show.
  {id: 'half opacity', paint: {'fill-extrusion-opacity': 0.5}},
  {
    id: 'half opacity, saturated color, map turned 120°',
    paint: {'fill-extrusion-opacity': 0.5, 'fill-extrusion-color': '#c04020'},
    bearing: 120
  },
  // A light anchored to the viewport turns with the map, so the same walls face it.
  {id: 'default light, map turned 120°', bearing: 120},
  {
    id: 'a low, bright, map-anchored light',
    light: {anchor: 'map', position: [1.5, 90, 80], intensity: 0.8, color: '#ffe0c0'}
  },
  {
    id: 'a map-anchored light, map turned 120°',
    light: {anchor: 'map', position: [1.5, 90, 80], intensity: 0.8, color: '#ffe0c0'},
    bearing: 120
  },
  // The walls away from a saturated light take its complementary color, but not with ambient light.
  {id: 'a red light', light: {color: '#ff2000', intensity: 0.8}},
  {id: 'an ambient color', light: {'ambient-color': '#4060ff'}},
  {
    id: 'translucent colors of the light',
    light: {color: 'rgba(255, 200, 100, 0.6)', 'ambient-color': 'rgba(64, 96, 255, 0.5)'}
  },
  {id: 'an ambient intensity', light: {color: '#ff2000', intensity: 0.8, 'ambient-intensity': 0.1}},
  {
    id: 'an ambient color and intensity, saturated color, half opacity',
    light: {color: '#ffe0c0', intensity: 0.4, 'ambient-color': '#80a0ff', 'ambient-intensity': 0.9},
    paint: {'fill-extrusion-color': '#c04020', 'fill-extrusion-opacity': 0.5}
  }
];

/**
 * The most the mean color of the faces of the buildings may differ from MapLibre's, per channel, in
 * 0-255. What is left comes from faces whose edges are more than a pixel apart.
 */
const MEAN_TOLERANCE = 4;

/**
 * The most the median pixel of the faces may differ from MapLibre's at the same place, as the sum of
 * its RGB differences. A mean color can match with walls and roofs swapped: deck.gl's lights lit
 * the walls MapLibre leaves dark and darkened its bright roofs, which put the median at 165 with
 * a mean 8 off. Shaded as MapLibre, most pixels match exactly.
 */
const MEDIAN_PIXEL_TOLERANCE = 6;

/** Liberty's `building-3d` alone on a black background, opaque if `paint` has no opacity. */
function getBuildingStyle(style: any, {paint = {}, light}: LightingCase): any {
  const building = style.layers.find((layer: any) => layer.id === 'building-3d');
  return {
    ...style,
    ...(light ? {light} : {}),
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#000000'}},
      {...building, paint: {...building.paint, 'fill-extrusion-opacity': 1, ...paint}}
    ]
  };
}

/** Whether the 3 x 3 pixels around `[x, y]` have one color: a face of a building, not an edge. */
function isFacePixel(pixels: Uint8ClampedArray, x: number, y: number): boolean {
  const {width, height} = VIEWPORT;
  if (x < 1 || y < 1 || x >= width - 1 || y >= height - 1) {
    return false;
  }
  const center = (y * width + x) * 4;
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const index = center + (dy * width + dx) * 4;
      for (let channel = 0; channel < 3; channel++) {
        if (Math.abs(pixels[index + channel] - pixels[center + channel]) > 12) {
          return false;
        }
      }
    }
  }
  return true;
}

/**
 * Over the pixels that are not black in either render, on the faces of MapLibre's buildings: the
 * mean RGB of each render, and the median of the pixels' summed RGB differences. The pixels at the
 * edges do not count: deck.gl's edges are antialiased, and an edge can be a pixel apart. In this
 * scene they are two thirds of the pixels, and dark walls next to bright roofs would decide the mean.
 */
function getFaceColors(reference: Uint8ClampedArray, candidate: Uint8ClampedArray) {
  const {width} = VIEWPORT;
  const sums = [0, 0, 0, 0, 0, 0];
  const differences: number[] = [];
  let count = 0;
  for (let index = 0; index < reference.length; index += 4) {
    const drawn = (pixels: Uint8ClampedArray) =>
      pixels[index] + pixels[index + 1] + pixels[index + 2] > 24;
    const pixel = index / 4;
    if (
      drawn(reference) &&
      drawn(candidate) &&
      isFacePixel(reference, pixel % width, Math.floor(pixel / width))
    ) {
      let difference = 0;
      for (let channel = 0; channel < 3; channel++) {
        sums[channel] += reference[index + channel];
        sums[channel + 3] += candidate[index + channel];
        difference += Math.abs(reference[index + channel] - candidate[index + channel]);
      }
      differences.push(difference);
      count++;
    }
  }
  const mean = sums.map(sum => sum / Math.max(count, 1));
  differences.sort((a, b) => a - b);
  const medianDifference = differences[Math.floor(differences.length / 2)] ?? 0;
  return {count, reference: mean.slice(0, 3), candidate: mean.slice(3), medianDifference};
}

async function writeComparison(
  id: string,
  reference: Uint8ClampedArray,
  candidate: Uint8ClampedArray
) {
  const {width, height} = VIEWPORT;
  const canvas = document.createElement('canvas');
  canvas.width = width * 2;
  canvas.height = height;
  const context = canvas.getContext('2d')!;
  context.putImageData(new ImageData(new Uint8ClampedArray(reference), width, height), 0, 0);
  context.putImageData(new ImageData(new Uint8ClampedArray(candidate), width, height), width, 0);
  const name = id.replace(/[^a-z0-9]+/gi, '-').toLowerCase();
  await commands.writeFile(
    `modules/basemap-layers/test/reference-render/__output__/extrusion-lighting-${name}.png`,
    canvas.toDataURL('image/png').split(',')[1],
    'base64'
  );
}

const measured: Record<string, unknown> = {};

describe('fill-extrusion lighting', () => {
  test.each(CASES)('$id', async lightingCase => {
    const style = getBuildingStyle(await loadReferenceStyle(SCENE.style), lightingCase);
    const options = {pitch: PITCH, bearing: lightingCase.bearing ?? 0};
    const reference = await renderMapLibre(structuredClone(style), SCENE, options);
    const candidate = await renderBasemapLayer(structuredClone(style), SCENE, {}, options);
    if (OUTPUT) {
      await writeComparison(lightingCase.id, reference.pixels, candidate.pixels);
    }
    // A pitched view reaches past the recorded tiles toward the horizon: both renderers draw
    // without them.
    const problems = candidate.problems.filter(problem => !problem.startsWith('Missing fixture'));
    expect(problems).toEqual([]);

    const colors = getFaceColors(reference.pixels, candidate.pixels);
    measured[lightingCase.id] = colors;
    expect(colors.count, 'face pixels').toBeGreaterThan(20_000);
    for (let channel = 0; channel < 3; channel++) {
      const offset = Math.abs(colors.candidate[channel] - colors.reference[channel]);
      expect(offset, `mean ${'RGB'[channel]} offset from MapLibre`).toBeLessThanOrEqual(
        MEAN_TOLERANCE
      );
    }
    expect(colors.medianDifference, 'median pixel difference from MapLibre').toBeLessThanOrEqual(
      MEDIAN_PIXEL_TOLERANCE
    );
  }, 120_000);

  afterAll(async () => {
    if (OUTPUT) {
      await commands.writeFile(
        'modules/basemap-layers/test/reference-render/__output__/extrusion-lighting.json',
        `${JSON.stringify(measured, null, 2)}\n`
      );
    }
  });
});
