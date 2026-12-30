// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/** The place and the shape of a red label on a white picture, to compare two renderers. */

import {expect} from 'vitest';
import {writeComparison} from './comparison-output';
import {VIEWPORT} from './scenes';

const SIZE = VIEWPORT.width;

/** How red a pixel is over white, from 0 to 1. */
function getRed(pixels: Uint8ClampedArray, index: number): number {
  return Math.max(0, pixels[index] - pixels[index + 1]) / 255;
}

/** The part of the red of two pictures that is in the same pixels, from 0 to 1. */
function getOverlap(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  let [common, sum] = [0, 0];
  for (let index = 0; index < a.length; index += 4) {
    const [redA, redB] = [getRed(a, index), getRed(b, index)];
    common += Math.min(redA, redB);
    sum += redA + redB;
  }
  return (2 * common) / sum;
}

/**
 * How many pixels are red, their center, twice their standard deviation along the axes of the screen,
 * and their correlation.
 */
function measureShape(pixels: Uint8ClampedArray) {
  let [area, sx, sy, sxx, syy, sxy] = [0, 0, 0, 0, 0, 0];
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const weight = getRed(pixels, (y * SIZE + x) * 4);
      area += weight;
      sx += weight * x;
      sy += weight * y;
      sxx += weight * x * x;
      syy += weight * y * y;
      sxy += weight * x * y;
    }
  }
  const [x, y] = [sx / area, sy / area];
  const [xx, yy, xy] = [sxx / area - x * x, syy / area - y * y, sxy / area - x * y];
  return {area, x, y, width: 2 * Math.sqrt(xx), height: 2 * Math.sqrt(yy), slope: xy / Math.sqrt(xx * yy)};
}

type LabelComparison = {
  /** The name of the output files, or null to write none. */
  output: string | null;
  /** Whether MapLibre GL JS does not draw the label. */
  isHidden?: boolean;
};

/**
 * Compares the place, the shape and the area of a red label in a render of MapLibre GL JS and in
 * ours.
 */
export async function compareLabelShapes(
  reference: Uint8ClampedArray,
  pixels: Uint8ClampedArray,
  {output, isHidden = false}: LabelComparison
): Promise<void> {
  const [expected, actual] = [measureShape(reference), measureShape(pixels)];
  const values = {expected, actual, overlap: getOverlap(reference, pixels)};
  if (output) {
    await writeComparison(output, [reference, pixels], values);
  }
  const message = JSON.stringify(values);
  if (isHidden) {
    expect([expected.area, actual.area], message).toEqual([0, 0]);
    return;
  }
  expect(expected.area, message).toBeGreaterThan(20);
  expect(Math.hypot(actual.x - expected.x, actual.y - expected.y), message).toBeLessThan(0.5);
  // deck.gl draws with multisampling, MapLibre GL JS without: where a glyph is almost a line, as at
  // the horizon of a globe, a part of a pixel is lighter.
  expect(Math.abs(actual.area / expected.area - 1), message).toBeLessThan(0.08);
  expect(Math.abs(actual.width - expected.width), message).toBeLessThan(0.5);
  expect(Math.abs(actual.height - expected.height), message).toBeLessThan(0.5);
  expect(actual.slope, message).toBeCloseTo(expected.slope, 1);
  // A label that reads the other way has the same values, but not the same pixels.
  expect(values.overlap, message).toBeGreaterThan(0.88);
}
