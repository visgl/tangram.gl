// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * The box around what a picture shows, `left, top, right, bottom`, in pixels. `getCoverage` returns
 * how much of a pixel it covers, from 0 to 1. The second argument is the first and the last column
 * and row to look at; the picture has one more pixel on each side.
 *
 * Each side of the box is where the coverage is one half, between two pixels. The font and the GPU
 * of the computer can put the edge of a glyph at any place in a pixel. So the number of the pixels
 * above a limit can change by one for a very small difference.
 */
export function getCoveredBox(
  getCoverage: (x: number, y: number) => number,
  [left, top, right, bottom]: number[]
): number[] {
  const box = [Infinity, Infinity, -Infinity, -Infinity];
  for (let y = top; y <= bottom; y++) {
    for (let x = left; x <= right; x++) {
      const coverage = getCoverage(x, y);
      if (coverage >= 0.5) {
        /** How far the picture reaches from the middle of this pixel to that of the next one. */
        const getReach = (next: number) =>
          next < 0.5 ? (coverage - 0.5) / (coverage - next) : 1;
        box[0] = Math.min(box[0], x + 0.5 - getReach(getCoverage(x - 1, y)));
        box[1] = Math.min(box[1], y + 0.5 - getReach(getCoverage(x, y - 1)));
        box[2] = Math.max(box[2], x + 0.5 + getReach(getCoverage(x + 1, y)));
        box[3] = Math.max(box[3], y + 0.5 + getReach(getCoverage(x, y + 1)));
      }
    }
  }
  return box;
}

/**
 * The boxes around the shapes of a picture (see `getCoveredBox`). The pixels of one shape have
 * `gap` other pixels between them at most.
 */
export function getCoveredBoxes(
  getCoverage: (x: number, y: number) => number,
  {width, height}: {width: number; height: number},
  gap: number
): number[][] {
  const isInked = Uint8Array.from({length: width * height}, (_, i) =>
    getCoverage(i % width, Math.floor(i / width)) >= 0.5 ? 1 : 0
  );
  const boxes: number[][] = [];
  for (let start = isInked.indexOf(1); start >= 0; start = isInked.indexOf(1, start)) {
    const box = [Infinity, Infinity, -Infinity, -Infinity];
    const open = [start];
    isInked[start] = 0;
    while (open.length) {
      const index = open.pop()!;
      const [x, y] = [index % width, Math.floor(index / width)];
      box[0] = Math.min(box[0], x);
      box[1] = Math.min(box[1], y);
      box[2] = Math.max(box[2], x);
      box[3] = Math.max(box[3], y);
      const reach = gap + 1;
      for (let ny = Math.max(0, y - reach); ny <= Math.min(height - 1, y + reach); ny++) {
        for (let nx = Math.max(0, x - reach); nx <= Math.min(width - 1, x + reach); nx++) {
          if (isInked[ny * width + nx]) {
            isInked[ny * width + nx] = 0;
            open.push(ny * width + nx);
          }
        }
      }
    }
    boxes.push(getCoveredBox(getCoverage, box));
  }
  return boxes;
}

/**
 * The box around what a picture shows in red, green or blue, by the index of the channel of a pixel.
 * Black and white do not count. The space around a globe is transparent, and a pixel there has its
 * full color with the smallest alpha.
 */
export function getColorBox(
  {data, width, height}: {data: ArrayLike<number>; width: number; height: number},
  channel: number
): number[] {
  const [second, third] = [(channel + 1) % 3, (channel + 2) % 3];
  const getCoverage = (x: number, y: number) => {
    const pixel = (y * width + x) * 4;
    const color = data[pixel + channel] - Math.max(data[pixel + second], data[pixel + third]);
    return (color / 255) * (data[pixel + 3] / 255);
  };
  return getCoveredBox(getCoverage, [1, 1, width - 2, height - 2]);
}
