// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// Compares the glyphs that the browser's fonts draw with MapLibre GL JS: the place and the area of
// the ink of a label. The recorded fixtures have no file for some of the ranges and fonts below, and
// a glyph range has no grapheme clusters. The page has the fonts of the scripts.

import {WebMercatorViewport} from '@deck.gl/core';
import montserratFile from '@fontsource/montserrat/files/montserrat-latin-400-normal.woff2?url';
import {afterAll, beforeAll, describe, expect, test} from 'vitest';
import {addPageFonts} from '../page-fonts';
import {loadReferenceStyle} from './fixtures';
import {renderBasemapLayer, renderMapLibre} from './renderers';
import {DEFAULT_SCENES, VIEWPORT} from './scenes';

const SCENE = DEFAULT_SCENES.find(scene => scene.id === 'paris-liberty-z13.3')!;
/** The most an edge of the ink may lie from MapLibre's, in pixels. */
const EDGE_TOLERANCE = 1;
/**
 * The most the area of the ink may differ from that of MapLibre, which draws the glyphs at twice the
 * resolution. The largest difference is 7% on macOS and 15% on Linux (Devanagari in a bold font).
 */
const AREA_TOLERANCE = 0.18;

const REGULAR = {'text-font': ['Noto Sans Regular']};
/** The recorded files of this font have some characters of Devanagari. */
const BOLD = {'text-font': ['Noto Sans Bold']};
const LINE = {'symbol-placement': 'line-center'};

/** Font files of a style. The first one has only Latin letters, which are wider than those of Noto Sans. */
const [MONTSERRAT, MISSING] = [montserratFile, '/missing.woff2'].map(
  file => new URL(file, location.href).href
);
const LATIN = {url: MONTSERRAT, 'unicode-range': ['U+0-FF']};

/** Letters with a page font. Each is a label in the center of its cell of the view. */
const LETTERS = [...'कखगघचछजझटठडढतथदध'];
const CELL = VIEWPORT.width / 4;
const LETTER_SIZE = 72;
/**
 * How far the letters may be from MapLibre's on average, in pixels: a quarter of a unit of 1/24 em.
 * MapLibre draws them at twice the resolution, so one letter can be further away.
 */
const PLACE_TOLERANCE = LETTER_SIZE / 24 / 4;

/** The text of each label, its layout, and root properties of the style. */
const CASES: Record<
  string,
  [text: string, layout: Record<string, unknown>, root?: Record<string, unknown>]
> = {
  'an emoji': ['Park 🙂 Zoo', REGULAR],
  'a range without a file': ['กทม ขอนแกน', REGULAR],
  'a font without files': ['Hamburg', {'text-font': ['Georgia Bold Italic']}],
  'ideographs in a bold font': ['東京 Tokyo', BOLD],
  'the default font': ['Ab 🙂', {}],
  'an emoji sequence': ['Zoo 👨‍👩‍👧 Park', REGULAR],
  'Hebrew with points': ['יִשְׂרָאֵל', REGULAR],
  Devanagari: ['नेपाल भारत', BOLD],
  'Devanagari along a line, with letter spaces': [
    'नेपाल भारत',
    {...BOLD, ...LINE, 'text-letter-spacing': 0.2}
  ],
  'Burmese on more lines': ['ဗိုလ်ချုပ်အောင်ဆန်းဈေး', {...REGULAR, 'text-max-width': 5}],
  'Khmer on more lines': ['ព្រះបរមរាជវាំងរាជធានីភ្នំពេញ', {...REGULAR, 'text-max-width': 5}],
  'Thai on more lines': ['สถานีรถไฟหัวลำโพงกรุงเทพมหานคร', {...REGULAR, 'text-max-width': 5}],
  'a font file': [
    'Hamburg',
    {'text-font': ['Montserrat']},
    {'font-faces': {Montserrat: MONTSERRAT}}
  ],
  'a font file for one script': [
    'Paris दिल्ली',
    REGULAR,
    {'font-faces': {'Noto Sans Regular': [LATIN]}}
  ],
  'a font file that fails to load': [
    'Hamburg',
    REGULAR,
    {'font-faces': {'Noto Sans Regular': MISSING}}
  ],
  'a font file in a style without glyphs': [
    'Hamburg 東京',
    {'text-font': ['Montserrat']},
    {glyphs: null, 'font-faces': {Montserrat: [LATIN]}}
  ]
};

/** The bounds and the area of the ink. */
function getInk(pixels: Uint8ClampedArray): {bounds: number[]; area: number} {
  const bounds = [Infinity, Infinity, -Infinity, -Infinity];
  let area = 0;
  for (let i = 0; i < pixels.length / 4; i++) {
    const value = pixels[i * 4] / 255;
    area += value;
    if (value > 0.5) {
      const x = i % VIEWPORT.width;
      const y = Math.floor(i / VIEWPORT.width);
      bounds[0] = Math.min(bounds[0], x);
      bounds[1] = Math.min(bounds[1], y);
      bounds[2] = Math.max(bounds[2], x);
      bounds[3] = Math.max(bounds[3], y);
    }
  }
  return {bounds, area};
}

/** The center of the ink in each cell, in pixels. */
function getCellCenters(pixels: Uint8ClampedArray): {x: number[]; y: number[]} {
  const cells = LETTERS.map(() => ({area: 0, x: 0, y: 0}));
  for (let i = 0; i < pixels.length / 4; i++) {
    const x = i % VIEWPORT.width;
    const y = Math.floor(i / VIEWPORT.width);
    const cell = cells[Math.floor(y / CELL) * 4 + Math.floor(x / CELL)];
    cell.area += pixels[i * 4];
    cell.x += pixels[i * 4] * x;
    cell.y += pixels[i * 4] * y;
  }
  return {x: cells.map(({area, x}) => x / area), y: cells.map(({area, y}) => y / area)};
}

/** The mean difference of two lists of numbers. */
function getMeanDifference(a: number[], b: number[]): number {
  return a.reduce((sum, value, i) => sum + value - b[i], 0) / a.length;
}

describe("glyphs of the browser's fonts", () => {
  let removeFonts: () => void;

  beforeAll(async () => {
    removeFonts = await addPageFonts([
      'Noto Sans Regular',
      'Noto Sans Bold',
      'Open Sans Regular',
      'Montserrat'
    ]);
  });

  afterAll(() => removeFonts());

  test.each(Object.entries(CASES))('draw %s as MapLibre', async (_, [text, layout, root]) => {
    const reference = await loadReferenceStyle(SCENE.style);
    const {glyphs, ...properties} = {glyphs: reference.glyphs, ...root};
    const [longitude, latitude] = SCENE.center;
    const geometry = layout['symbol-placement']
      ? {type: 'LineString', coordinates: [-0.02, 0.02].map(x => [longitude + x, latitude])}
      : {type: 'Point', coordinates: SCENE.center};
    const style: any = {
      version: 8,
      ...(glyphs && {glyphs}),
      ...properties,
      sources: {label: {type: 'geojson', data: {type: 'Feature', properties: {}, geometry}}},
      layers: [
        {id: 'background', type: 'background', paint: {'background-color': '#000000'}},
        {
          id: 'label',
          type: 'symbol',
          source: 'label',
          layout: {'text-field': text, 'text-size': 28, ...layout},
          paint: {'text-color': '#ffffff'}
        }
      ]
    };
    // A range without a file is an error of the layer, and a warning of MapLibre.
    const onError = () => true;
    const candidate = await renderBasemapLayer(structuredClone(style), SCENE, {onError});
    const maplibre = await renderMapLibre(structuredClone(style), SCENE);
    const measured = getInk(candidate.pixels);
    const expected = getInk(maplibre.pixels);
    const message = JSON.stringify({measured, expected});
    expect(expected.area, message).toBeGreaterThan(50);
    expected.bounds.forEach((edge, i) => {
      expect(Math.abs(measured.bounds[i] - edge), message).toBeLessThanOrEqual(EDGE_TOLERANCE);
    });
    expect(Math.abs(measured.area / expected.area - 1), message).toBeLessThan(AREA_TOLERANCE);
  }, 120_000);

  test('are at the place of MapLibre', async () => {
    const {glyphs} = await loadReferenceStyle(SCENE.style);
    const [longitude, latitude] = SCENE.center;
    const viewport = new WebMercatorViewport({...VIEWPORT, longitude, latitude, zoom: SCENE.zoom});
    const features = LETTERS.map((letter, i) => ({
      type: 'Feature',
      properties: {letter},
      geometry: {
        type: 'Point',
        coordinates: viewport.unproject([((i % 4) + 0.5) * CELL, (Math.floor(i / 4) + 0.5) * CELL])
      }
    }));
    const style: any = {
      version: 8,
      glyphs,
      sources: {letters: {type: 'geojson', data: {type: 'FeatureCollection', features}}},
      layers: [
        {id: 'background', type: 'background', paint: {'background-color': '#000000'}},
        {
          id: 'letters',
          type: 'symbol',
          source: 'letters',
          layout: {
            ...REGULAR,
            'text-field': ['get', 'letter'],
            'text-size': LETTER_SIZE,
            'text-allow-overlap': true
          },
          paint: {'text-color': '#ffffff'}
        }
      ]
    };
    const onError = () => true;
    const candidate = await renderBasemapLayer(structuredClone(style), SCENE, {onError});
    const maplibre = await renderMapLibre(structuredClone(style), SCENE);
    const [measured, expected] = [candidate, maplibre].map(({pixels}) => getCellCenters(pixels));
    const message = JSON.stringify({measured, expected});
    expect(Math.abs(getMeanDifference(measured.x, expected.x)), message).toBeLessThan(PLACE_TOLERANCE);
    expect(Math.abs(getMeanDifference(measured.y, expected.y)), message).toBeLessThan(PLACE_TOLERANCE);
  }, 120_000);
});
