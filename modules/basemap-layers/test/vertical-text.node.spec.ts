// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {Formatted} from '@maplibre/maplibre-gl-style-spec';
import {describe, expect, test} from 'vitest';
// MapLibre GL JS's own function, from the source its package ships, to compare against.
import {shapeText} from '@maplibre-test/shaping';
import {WritingMode} from '@maplibre-test/writing-mode';
import {GridIndex} from '../src/grid-index';
import {placeSymbol, ANCHOR_SHIFT, type PlacementShape} from '../src/label-placement';
import {
  canWriteVertically,
  getVerticalLayout,
  getVerticalLine,
  getVerticalText
} from '../src/vertical-text';

const EM = 24;
const LETTER_SPACING = 0.25;

/** An advance in ems for each character: one em for the wide ones. */
function measure(character: string): number {
  const code = character.codePointAt(0)!;
  return code >= 0x3000 ? 1 : (5 + ((code * 7) % 13)) / EM;
}

/** Texts of up to nine characters of several scripts, with punctuation, the same each time. */
function getTexts(count: number): string[] {
  const characters = Array.from(
    '東京都号線国道ー一カヶ한글、。「」（）・0123456789ABCJRZabcxyzéÉ -.,/()[]&+!?:;～{}<>¥…’”①②％＃１Ａａ'
  );
  let seed = 7;
  const next = (end: number) => {
    seed = (seed * 1103515245 + 12345) % 2 ** 31;
    return Math.floor((seed / 2 ** 31) * end);
  };
  return Array.from({length: count}, () =>
    Array.from({length: 1 + next(9)}, () => characters[next(characters.length)])
      .join('')
      .trim()
  ).filter(canWriteVertically);
}

/**
 * How MapLibre GL JS writes a text down: its characters with their centers and, along a line, their
 * places on it, in ems from the start of the text or, along a line, from the anchor in its middle.
 */
function shapeVertically(text: string, isAlongLine: boolean) {
  const glyphs = new Proxy(
    {},
    {get: (_, character) => ({metrics: {advance: measure(String(character)) * EM}})}
  );
  const shaping = shapeText(
    Formatted.fromString(text),
    {font: {default: glyphs}},
    {},
    {},
    'font',
    Infinity,
    1.2 * EM,
    isAlongLine ? 'center' : 'left',
    isAlongLine ? 'center' : 'left',
    LETTER_SPACING * EM,
    [0, 0],
    WritingMode.vertical,
    !isAlongLine,
    16,
    16
  );
  return (shaping || {positionedLines: []}).positionedLines
    .flatMap(line => line.positionedGlyphs)
    .map(({x, vertical, grapheme}) => ({
      character: grapheme,
      // `getGlyphQuads` turns a glyph about the middle of its advance, and draws an upright one 10
      // units from its start.
      place: x / EM + measure(grapheme) / 2,
      center: x / EM + (vertical ? 10 / EM : measure(grapheme) / 2),
      isUpright: vertical
    }));
}

describe('vertical text', () => {
  test('is for text with characters that stay upright', () => {
    expect(canWriteVertically('東京')).toBe(true);
    expect(canWriteVertically('Tokyo 東')).toBe(true);
    expect(canWriteVertically('Tokyo (1)')).toBe(false);
  });

  test('takes the vertical form of punctuation, but not next to Latin letters', () => {
    expect(getVerticalText('東ー、京')).toBe('東ー︑京');
    expect(getVerticalText('「東\n京」')).toBe('﹁東京﹂');
    expect(getVerticalText('東A-B')).toBe('東A-B');
  });

  test('puts the lines of a label at a point from the right to the left', () => {
    const {width, height, glyphs} = getVerticalLayout('東京A\n都', () => 0.5, 0.1, 1.2);
    expect(width).toBeCloseTo(2.4);
    expect(height).toBeCloseTo(3.2);
    [-0.6, -0.6, -0.6, -1.8].forEach((x, i) => expect(glyphs[i].x).toBeCloseTo(x));
    expect(glyphs[3].y).toBe(glyphs[0].y);
  });

  test('has the layout of MapLibre GL JS at points', () => {
    for (const text of getTexts(1000)) {
      const characters = Array.from(getVerticalText(text));
      const {glyphs} = getVerticalLayout(text, measure, LETTER_SPACING, 1.2);
      const expected = shapeVertically(text, false);
      expect(glyphs, text).toHaveLength(expected.length);
      glyphs.forEach(({y, angle}, i) => {
        expect(characters[i], text).toBe(expected[i].character);
        expect(y, text).toBeCloseTo(expected[i].center);
        expect(angle, text).toBe(expected[i].isUpright ? 0 : -90);
      });
    }
  });

  test('has the layout of MapLibre GL JS along lines', () => {
    for (const text of getTexts(1000)) {
      const characters = Array.from(text);
      const {length, glyphs} = getVerticalLine(text, measure, LETTER_SPACING);
      const expected = shapeVertically(text, true);
      expect(glyphs, text).toHaveLength(expected.length);
      glyphs.forEach(({offset, shift, isUpright}, i) => {
        // A vertical form has its place, but the character runs along the line.
        const isForm = expected[i].character !== characters[i];
        expect(offset - length / 2, text).toBeCloseTo(expected[i].place);
        expect(offset + shift - length / 2, text).toBeCloseTo(expected[i].center);
        expect(isUpright, text).toBe(expected[i].isUpright && !isForm);
      });
    }
  });

  test('keeps numbers and short codes upright along lines, and turns words', () => {
    const getUpright = (text: string) =>
      Array.from(text)
        .filter((_, i) => getVerticalLine(text, () => 0.5, 0).glyphs[i].isUpright)
        .join('');
    expect(getUpright('国道246号')).toBe('国道246号');
    expect(getUpright('首都高C2')).toBe('首都高C2');
    expect(getUpright('東京TOKYO')).toBe('東京');
    // The digits of a cursive script follow the line.
    expect(getUpright('東京١٢')).toBe('東京');
  });
});

test('a writing mode is tried when the text fits at no anchor in the mode before it', () => {
  const rules = {
    textOverlap: 'never',
    iconOverlap: 'never',
    textIgnorePlacement: false,
    iconIgnorePlacement: false,
    textOptional: false,
    iconOptional: false,
    hasTextData: true,
    hasIconData: false
  } as const;
  const shapes: PlacementShape[] = [
    {box: [0, 0, 40, 10]},
    {box: [10, 0, 50, 10]},
    {box: [0, 0, 10, 40]},
    {box: [60, 0, 70, 40]}
  ];
  const place = (textOverlap: 'never' | 'always') => {
    const grid = new GridIndex(200, 200, 25);
    grid.insert(5, 5, 20, 8);
    const bits = placeSymbol(
      grid,
      {
        slot: 0,
        text: shapes[0],
        icon: null,
        occluded: false,
        iconPending: false,
        textAnchors: {shapes, slots: [0, 1, 2, 3], key: {}, groupSize: 2}
      } as any,
      {...rules, textOverlap}
    );
    return bits >> ANCHOR_SHIFT;
  };
  expect(place('never')).toBe(3);
  // Text that can overlap keeps its first mode.
  expect(place('always')).toBe(0);
});

test('the anchor of the last placement is preferred in the first writing mode only', () => {
  const rules = {
    textOverlap: 'never',
    iconOverlap: 'never',
    textIgnorePlacement: false,
    iconIgnorePlacement: false,
    textOptional: false,
    iconOptional: false,
    hasTextData: true,
    hasIconData: false
  } as const;
  // Horizontal at the left and at the right, then vertical at the left and at the right.
  const shapes: PlacementShape[] = [
    {box: [0, 0, 40, 10]},
    {box: [50, 0, 90, 10]},
    {box: [0, 100, 10, 140]},
    {box: [50, 100, 60, 140]}
  ];
  const place = (blockers: number[][], previous: number) => {
    const grid = new GridIndex(200, 200, 25);
    for (const [x1, y1, x2, y2] of blockers) {
      grid.insert(x1, y1, x2, y2);
    }
    const symbol = {
      slot: 0,
      text: shapes[0],
      icon: null,
      occluded: false,
      iconPending: false,
      textAnchors: {shapes, slots: [0, 1, 2, 3], key: {}, groupSize: 2}
    } as any;
    return placeSymbol(grid, symbol, rules, previous) >> ANCHOR_SHIFT;
  };
  const horizontal = [
    [5, 2, 8, 8],
    [55, 2, 58, 8]
  ];
  expect(place([...horizontal, [2, 105, 8, 110]], -1)).toBe(3);
  // The vertical text at the left is free again: MapLibre takes it, in the order of the anchors.
  expect(place(horizontal, 3)).toBe(2);
  // In the first mode, the last anchor is kept while it fits.
  expect(place([], 1)).toBe(1);
});
