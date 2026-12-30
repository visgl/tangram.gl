// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * `fill-extrusion-pattern` draws as MapLibre GL JS draws it: the sprite image repeats on the roofs
 * at its size at the integer zoom, anchored to the map, and on the walls along each ring and up the
 * wall, multiplied by the light. Each case renders OpenFreeMap Liberty's `building-3d` alone, opaque
 * on black, at pitch 60 over the street grid of `new-york-positron-z14.2`, with both renderers, and
 * compares the pixels both draw a building on. As a control, the same buildings drawn without the
 * pattern, in `fill-extrusion-color`, must differ. With `VITE_EXTRUSION_PATTERN_OUTPUT=1`, the
 * renders and the measured values of each case are written to `__output__/`.
 */

import {describe, expect, test} from 'vitest';
import {writeComparison} from './comparison-output';
import {loadReferenceStyle} from './fixtures';
import {renderBasemapLayer, renderMapLibre} from './renderers';
import {DEFAULT_SCENES, VIEWPORT} from './scenes';

const env = (import.meta as any).env || {};
const OUTPUT = env.VITE_EXTRUSION_PATTERN_OUTPUT === '1';

const SCENE = {
  ...DEFAULT_SCENES.find(scene => scene.id === 'new-york-positron-z14.2')!,
  style: 'ofm-liberty' as const
};
const PITCH = 60;

type PatternCase = {
  id: string;
  /** Replaces the building layer's paint. */
  paint: Record<string, unknown>;
  /** Camera bearing, in degrees. Default 0. */
  bearing?: number;
};

/** `pedestrian_polygon` (64 x 64 pixels) from the style's sprite. */
const CASES: PatternCase[] = [
  {id: 'pedestrian pattern', paint: {'fill-extrusion-pattern': 'pedestrian_polygon'}},
  // A light anchored to the viewport turns with the map, so other walls face it.
  {
    id: 'pedestrian pattern, map turned 120°',
    paint: {'fill-extrusion-pattern': 'pedestrian_polygon'},
    bearing: 120
  },
  {
    id: 'pedestrian pattern without the vertical gradient',
    paint: {
      'fill-extrusion-pattern': 'pedestrian_polygon',
      'fill-extrusion-vertical-gradient': false
    }
  }
];

/**
 * The most the median 8 x 8 pixel block both renderers draw on may differ, as the sum of its mean
 * RGB differences. Blocks, as the image's fine stripes fall a pixel apart between the renderers.
 * Measured: 5.5 to 6.2. Both draw the closest surface only, so the image's translucent pixels show
 * the black background, not the buildings behind; with the buildings behind: 60 to 80. In
 * fill-extrusion-color: 265 to 313.
 */
const MEDIAN_BLOCK_TOLERANCE = 20;

/** The least share of the pixels either renderer draws on that both draw on. Measured: 0.94 to 0.96. */
const MIN_OVERLAP = 0.9;

/** The side of the blocks that are compared, in pixels. */
const BLOCK = 8;

/** Liberty's `building-3d` alone on a black background, opaque. */
function getBuildingStyle(style: any, paint: Record<string, unknown>): any {
  const building = style.layers.find((layer: any) => layer.id === 'building-3d');
  return {
    ...style,
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#000000'}},
      {...building, paint: {...building.paint, 'fill-extrusion-opacity': 1, ...paint}}
    ]
  };
}

/** The mean RGB of each block of `BLOCK` x `BLOCK` pixels, row by row. */
function getBlockMeans(pixels: Uint8ClampedArray): number[][] {
  const {width, height} = VIEWPORT;
  const means: number[][] = [];
  for (let top = 0; top + BLOCK <= height; top += BLOCK) {
    for (let left = 0; left + BLOCK <= width; left += BLOCK) {
      const sum = [0, 0, 0];
      for (let y = top; y < top + BLOCK; y++) {
        for (let x = left; x < left + BLOCK; x++) {
          const index = (y * width + x) * 4;
          for (let channel = 0; channel < 3; channel++) {
            sum[channel] += pixels[index + channel];
          }
        }
      }
      means.push(sum.map(value => value / (BLOCK * BLOCK)));
    }
  }
  return means;
}

/**
 * The share of the pixels either render draws on (not black) that both draw on, and the median
 * summed RGB difference of the blocks that both draw on.
 */
function compareRenders(reference: Uint8ClampedArray, candidate: Uint8ClampedArray) {
  let either = 0;
  let both = 0;
  for (let index = 0; index < reference.length; index += 4) {
    const drawn = (pixels: Uint8ClampedArray) =>
      pixels[index] + pixels[index + 1] + pixels[index + 2] > 24;
    const inReference = drawn(reference);
    const inCandidate = drawn(candidate);
    if (inReference || inCandidate) either++;
    if (inReference && inCandidate) both++;
  }
  const referenceBlocks = getBlockMeans(reference);
  const candidateBlocks = getBlockMeans(candidate);
  const differences: number[] = [];
  referenceBlocks.forEach((block, index) => {
    const other = candidateBlocks[index];
    const sum = (color: number[]) => color[0] + color[1] + color[2];
    if (sum(block) > 30 && sum(other) > 30) {
      differences.push(block.reduce((total, value, channel) => total + Math.abs(value - other[channel]), 0));
    }
  });
  differences.sort((a, b) => a - b);
  return {
    either,
    overlap: both / Math.max(either, 1),
    medianBlockDifference: differences[Math.floor(differences.length / 2)] ?? 0
  };
}

describe('fill-extrusion-pattern', () => {
  test.each(CASES)('$id', async ({id, paint, bearing = 0}) => {
    const style = getBuildingStyle(await loadReferenceStyle(SCENE.style), paint);
    const options = {pitch: PITCH, bearing};
    const reference = await renderMapLibre(structuredClone(style), SCENE, options);
    // The style has no text.
    const basemapOptions = {...options, hasOneDraw: true};
    const candidate = await renderBasemapLayer(structuredClone(style), SCENE, {}, basemapOptions);
    const plainStyle = structuredClone(style);
    delete plainStyle.layers[1].paint['fill-extrusion-pattern'];
    const plain = await renderBasemapLayer(plainStyle, SCENE, {}, basemapOptions);
    // A pitched view reaches past the recorded tiles toward the horizon: both renderers draw
    // without them.
    const problems = candidate.problems.filter(problem => !problem.startsWith('Missing fixture'));
    expect(problems).toEqual([]);

    const pattern = compareRenders(reference.pixels, candidate.pixels);
    const control = compareRenders(reference.pixels, plain.pixels);
    if (OUTPUT) {
      await writeComparison(
        `extrusion-pattern-${id}`,
        [reference.pixels, candidate.pixels, plain.pixels],
        {pattern, control}
      );
    }
    expect(pattern.either, 'pixels either renderer draws').toBeGreaterThan(20_000);
    expect(pattern.overlap, 'share of drawn pixels both draw').toBeGreaterThanOrEqual(MIN_OVERLAP);
    expect(pattern.medianBlockDifference).toBeLessThanOrEqual(MEDIAN_BLOCK_TOLERANCE);
    expect(control.medianBlockDifference, 'fill-extrusion-color differs').toBeGreaterThan(
      2 * MEDIAN_BLOCK_TOLERANCE
    );
  }, 300_000);
});
