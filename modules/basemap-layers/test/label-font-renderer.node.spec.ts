// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {afterEach, expect, test, vi} from 'vitest';
import {encodeFontCharacter} from '../src/font-characters.ts';
import {getLabelFontRenderer} from '../src/label-font-renderer.ts';

afterEach(() => {
  vi.unstubAllGlobals();
});

/** The settings of the labels in CSS fonts. */
const SETTINGS = {
  fontSize: 64,
  buffer: 18,
  radius: 24,
  cutoff: 0.24,
  fontFamily: 'sans-serif',
  fontWeight: 400
} as any;
/** The most ink of a cluster: a canvas of three ems without the buffer before the glyph. */
const MAX_INK = 3 * 64 - 32;
const CLUSTER = encodeFontCharacter(null, '', 'a\u0301\u0302');

/** A renderer with a canvas whose text has the given ink. */
function createRenderer(metrics: Partial<TextMetrics>) {
  const context = {
    measureText: () => metrics,
    clearRect: () => {},
    fillText: () => {},
    getImageData: (_x: number, _y: number, width: number, height: number) => ({
      data: new Uint8ClampedArray(4 * width * height).fill(255)
    })
  };
  vi.stubGlobal('document', {createElement: () => ({getContext: () => context})});
  vi.stubGlobal(
    'ImageData',
    class {
      readonly data: Uint8ClampedArray;
      constructor(
        readonly width: number,
        readonly height: number
      ) {
        this.data = new Uint8ClampedArray(4 * width * height);
      }
    }
  );
  return getLabelFontRenderer(SETTINGS);
}

test('a cluster has no larger cell in the atlas than its canvas can draw', () => {
  const metrics = {
    width: 9000,
    actualBoundingBoxLeft: 10,
    actualBoundingBoxRight: 9000,
    actualBoundingBoxAscent: 100,
    actualBoundingBoxDescent: 9000
  };
  const renderer = createRenderer(metrics);
  expect(renderer.measure(CLUSTER)).toEqual({
    advance: 9000,
    width: MAX_INK,
    ascent: 100,
    descent: MAX_INK - 100
  });
  expect(renderer.draw(CLUSTER).data).toMatchObject({
    width: MAX_INK + 2 * SETTINGS.buffer,
    height: MAX_INK + 2 * SETTINGS.buffer
  });
  // One character is as large as the font makes it.
  expect(renderer.measure('a').width).toBe(9010);

  const high = createRenderer({...metrics, actualBoundingBoxAscent: 9000});
  expect(high.measure(CLUSTER)).toMatchObject({ascent: MAX_INK, descent: 0});
  const empty = createRenderer({width: 9000, actualBoundingBoxAscent: 0});
  expect(empty.measure(CLUSTER).width).toBe(MAX_INK);
});

test.each([
  ['far right of its origin', 64, 124],
  ['far left of its origin', -40, 20]
])('the ink of a cluster that starts %s stays in its cell', (_, start, end) => {
  const renderer = createRenderer({
    width: 70,
    actualBoundingBoxLeft: -start,
    actualBoundingBoxRight: end,
    actualBoundingBoxAscent: 50,
    actualBoundingBoxDescent: 10
  });
  const {buffer} = SETTINGS;
  const {data, ...place} = renderer.draw(CLUSTER);
  expect([data.width, data.height]).toEqual([60 + 2 * buffer, 60 + 2 * buffer]);
  expect(renderer.measure(CLUSTER).width).toBeGreaterThanOrEqual(60);
  // At the start of its cell. The layer draws it at the bearing.
  expect(place).toEqual({left: buffer, top: buffer, layoutOffsetX: start - buffer});
});
