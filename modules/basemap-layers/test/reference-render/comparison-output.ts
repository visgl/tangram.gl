// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {commands} from 'vitest/browser';
import {VIEWPORT} from './scenes';

const OUTPUT_DIRECTORY = 'modules/basemap-layers/test/reference-render/__output__';

/**
 * Writes renders side by side, MapLibre GL JS's first, to `__output__/<name>.png`, and the
 * measured values to `__output__/<name>.json`.
 */
export async function writeComparison(
  name: string,
  renders: Uint8ClampedArray[],
  measured: unknown
): Promise<void> {
  const {width, height} = VIEWPORT;
  const canvas = document.createElement('canvas');
  canvas.width = width * renders.length;
  canvas.height = height;
  const context = canvas.getContext('2d')!;
  renders.forEach((pixels, index) => {
    const image = new ImageData(new Uint8ClampedArray(pixels), width, height);
    context.putImageData(image, width * index, 0);
  });
  const file = name.replace(/[^a-z0-9]+/gi, '-').toLowerCase();
  await commands.writeFile(
    `${OUTPUT_DIRECTORY}/${file}.png`,
    canvas.toDataURL('image/png').split(',')[1],
    'base64'
  );
  await commands.writeFile(`${OUTPUT_DIRECTORY}/${file}.json`, JSON.stringify(measured, null, 2));
}

/** Whether WebGL draws in software, without a GPU, as on a CI runner. */
export function isSoftwareRenderer(): boolean {
  const gl = document.createElement('canvas').getContext('webgl2')!;
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  return /SwiftShader/i.test(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
}

/** What `comparePixels` measures. */
export type PixelComparison = {
  /** The pixels of the reference that do not have the color of the background. */
  drawn: number;
  /** The pixels whose colors differ by more than 3 of 255 in a channel. */
  different: number;
  /** The largest difference of a channel. */
  largest: number;
};

/** Compares each pixel of two renders of the same size over a `background`. */
export function comparePixels(
  reference: Uint8ClampedArray,
  candidate: Uint8ClampedArray,
  background: [number, number, number]
): PixelComparison {
  if (candidate.length !== reference.length) {
    throw new Error(`The renders have ${reference.length} and ${candidate.length} bytes`);
  }
  let drawn = 0;
  let different = 0;
  let largest = 0;
  for (let index = 0; index < reference.length; index += 4) {
    let contrast = 0;
    let difference = 0;
    for (let channel = 0; channel < 3; channel++) {
      const value = reference[index + channel];
      contrast = Math.max(contrast, Math.abs(value - background[channel]));
      difference = Math.max(difference, Math.abs(value - candidate[index + channel]));
    }
    drawn += contrast > 3 ? 1 : 0;
    different += difference > 3 ? 1 : 0;
    largest = Math.max(largest, difference);
  }
  return {drawn, different, largest};
}

/** The most that a color channel of a pixel may differ. */
const CHANNEL_TOLERANCE = 8;

/**
 * The share of the pixels in either render, except those that are almost black, whose color is not
 * between the colors around the same place in the other render: the renderers can put an edge a
 * pixel apart, and deck.gl's edges are antialiased.
 */
export function getEdgeTolerantDifference(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  const {width, height} = VIEWPORT;
  let drawn = 0;
  let different = 0;
  for (const [from, to] of [
    [a, b],
    [b, a]
  ]) {
    for (let y = 1; y < height - 1; y++) {
      for (let x = 1; x < width - 1; x++) {
        const index = (y * width + x) * 4;
        if (from[index] + from[index + 1] + from[index + 2] <= 24) {
          continue;
        }
        drawn++;
        const isBetween = [0, 1, 2].every(channel => {
          const around = [-1, 0, 1].flatMap(row =>
            [-1, 0, 1].map(column => to[index + (row * width + column) * 4 + channel])
          );
          const value = from[index + channel];
          return (
            value >= Math.min(...around) - CHANNEL_TOLERANCE &&
            value <= Math.max(...around) + CHANNEL_TOLERANCE
          );
        });
        if (!isBetween) {
          different++;
        }
      }
    }
  }
  return different / Math.max(drawn, 1);
}
