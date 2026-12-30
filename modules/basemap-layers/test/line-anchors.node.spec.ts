// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * The anchors of labels along lines, against MapLibre GL JS's `getAnchors` and `getCenterAnchor`,
 * from the source that its package ships.
 */

import Point from '@mapbox/point-geometry';
import {expect, test} from 'vitest';
import {getAnchors, getCenterAnchor} from '@maplibre-test/get-anchors';
import {getLineAnchors} from '../src/line-placement';

/** The size of a tile in MapLibre's units, and the units per pixel of a 512 px tile. */
const EXTENT = 8192;
const UNITS = EXTENT / 512;
/** The size, in pixels, at which MapLibre lays out glyphs. */
const GLYPH_SIZE = 24;
const MAX_ANGLE = 45;

function createRandom(seed: number): (min: number, max: number) => number {
  let state = seed;
  return (min, max) => {
    state = (state * 1664525 + 1013904223) % 2 ** 32;
    return min + (state / 2 ** 32) * (max - min);
  };
}

/** A line of 2 to 6 vertices inside the tile, which starts at its left edge when `isContinued`. */
function createLine(random: (min: number, max: number) => number, isContinued: boolean) {
  const isInside = (value: number) => value > 0 && value < EXTENT;
  while (true) {
    const line: number[][] = [];
    let [x, y] = [isContinued ? 0 : random(500, 3500), random(500, 6500)];
    let direction = random(-1, 1);
    for (let count = Math.floor(random(2, 7)); count > 0; count--) {
      line.push([Math.round(x), Math.round(y)]);
      const length = random(100, 2600);
      direction += random(-0.6, 0.6);
      x += Math.cos(direction) * length;
      y += Math.sin(direction) * length;
    }
    if (line.every(([px, py], i) => (isInside(px) || (i === 0 && isContinued)) && isInside(py))) {
      return line;
    }
  }
}

test.each([
  {name: 'usual spacings', spacings: [50, 450], lengths: [20, 320]},
  {name: 'spacings near the length of the label, and below it', spacings: [1, 41], lengths: [5, 65]}
])('places labels where MapLibre GL JS does: $name', ({spacings, lengths}) => {
  const random = createRandom(11);
  let labels = 0;
  for (let i = 0; i < 1500; i++) {
    const isContinued = random(0, 1) < 0.4;
    const line = createLine(random, isContinued);
    const spacing = random(spacings[0], spacings[1]);
    const textSize = random(10, 24);
    const boxScale = (UNITS * textSize) / GLYPH_SIZE;
    const overscaling = [1, 1, 2, 4][Math.floor(random(0, 4))];
    const hasText = random(0, 1) < 0.8;
    const shape = {left: 0, right: random(lengths[0], lengths[1])};
    const shapes = [hasText ? shape : null, hasText ? null : shape] as const;
    const maxAngle = (MAX_ANGLE * Math.PI) / 180;
    const points = line.map(([x, y]) => new Point(x, y));
    const expected = {
      line: getAnchors(
        points,
        spacing * UNITS,
        maxAngle,
        ...shapes,
        GLYPH_SIZE,
        boxScale,
        overscaling,
        EXTENT
      ),
      'line-center': [getCenterAnchor(points, maxAngle, ...shapes, GLYPH_SIZE, boxScale)].filter(
        anchor => anchor !== undefined
      )
    };
    const pixels = line.map(point => point.map(value => value / UNITS));
    for (const placement of ['line', 'line-center'] as const) {
      const anchors = getLineAnchors(pixels, {
        placement,
        spacing,
        maxAngle: MAX_ANGLE,
        labelLength: (shape.right * textSize) / GLYPH_SIZE,
        textSize,
        hasText,
        isContinued,
        overscaling
      });
      const message = JSON.stringify({i, placement, spacing, shape, textSize, overscaling, line});
      expect(anchors.length, message).toBe(expected[placement].length);
      anchors.forEach(({segment, t}, k) => {
        const [a, b] = [line[segment], line[segment + 1]];
        const {x, y} = expected[placement][k];
        // MapLibre rounds its anchors to whole units.
        expect(Math.abs(a[0] + (b[0] - a[0]) * t - x), message).toBeLessThan(1);
        expect(Math.abs(a[1] + (b[1] - a[1]) * t - y), message).toBeLessThan(1);
      });
      labels += anchors.length;
    }
  }
  expect(labels).toBeGreaterThan(2000);
});
