// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * A style without `glyphs` draws its text with the fonts of the browser. MapLibre GL JS puts the
 * baseline of a line of such text always at the same distance from the middle of the line, whatever
 * the ascent and the descent of the font are. The tests compare the edges of a letter that has a
 * horizontal top and bottom.
 */

import '@fontsource/noto-sans/latin-400.css';
import {beforeAll, expect, test} from 'vitest';
import {writeComparison} from './comparison-output';
import {renderBasemapLayer, renderMapLibre} from './renderers';
import {VIEWPORT, type ReferenceScene} from './scenes';

const SCENE: ReferenceScene = {id: 'browser-font-place', style: 'ofm-positron', center: [0, 0], zoom: 2};

/** The size of the text, in pixels, and the greatest distance between the edges of a letter. */
const TEXT_SIZE = 64;
const MAX_DISTANCE = 1;

/** The rows of the top and bottom edges of the ink: where a pixel is half covered. */
function getInkEdges(pixels: Uint8ClampedArray): {top: number; bottom: number} {
  const {width, height} = VIEWPORT;
  const rows = Array.from({length: height}, (_, y) => {
    let darkest = 255;
    for (let x = 0; x < width; x++) {
      darkest = Math.min(darkest, pixels[4 * (y * width + x)]);
    }
    return (255 - darkest) / 255;
  });
  const isInk = (coverage: number) => coverage >= 0.5;
  const top = rows.findIndex(isInk);
  const bottom = rows.length - 1 - [...rows].reverse().findIndex(isInk);
  // Between the centers of two rows
  return {
    top: top - (rows[top] - 0.5) / (rows[top] - rows[top - 1]),
    bottom: bottom + (rows[bottom] - 0.5) / (rows[bottom] - rows[bottom + 1])
  };
}

// Both renderers draw this font, whatever fonts the computer has
beforeAll(async () => {
  await document.fonts.load(`${TEXT_SIZE}px "Noto Sans"`, 'H');
});

test.each([
  {name: 'one line', text: 'H', anchor: 'center'},
  {name: 'two lines', text: 'H\nH', anchor: 'center'},
  {name: 'below the point', text: 'H', anchor: 'top'},
  {name: 'above the point', text: 'H', anchor: 'bottom'}
])('text of the browser, $name', async ({name, text, anchor}) => {
  const style = {
    version: 8,
    sources: {
      point: {
        type: 'geojson',
        data: {type: 'Feature', properties: {}, geometry: {type: 'Point', coordinates: [0, 0]}}
      }
    },
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#ffffff'}},
      {
        id: 'text',
        type: 'symbol',
        source: 'point',
        layout: {
          'text-field': text,
          'text-font': ['Noto Sans'],
          'text-size': TEXT_SIZE,
          'text-anchor': anchor
        },
        paint: {'text-color': '#000000'}
      }
    ]
  };
  const reference = await renderMapLibre(structuredClone(style), SCENE);
  const candidate = await renderBasemapLayer(structuredClone(style), SCENE);
  expect(reference.problems).toEqual([]);
  expect(candidate.problems).toEqual([]);

  const expected = getInkEdges(reference.pixels);
  const actual = getInkEdges(candidate.pixels);
  await writeComparison(`browser-font-place-${name}`, [reference.pixels, candidate.pixels], {
    expected,
    actual
  });
  expect(Math.abs(actual.top - expected.top), 'top').toBeLessThanOrEqual(MAX_DISTANCE);
  expect(Math.abs(actual.bottom - expected.bottom), 'bottom').toBeLessThanOrEqual(MAX_DISTANCE);
});
