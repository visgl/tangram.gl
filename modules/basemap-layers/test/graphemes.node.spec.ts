// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {describe, expect, test} from 'vitest';
import {
  canContainClusters,
  getWordStarts,
  isCluster,
  isWrittenWithoutSpaces,
  MAX_CLUSTER_LENGTH,
  toGraphemes
} from '../src/graphemes.ts';
import {decodeFontCharacter} from '../src/font-characters.ts';
import {MVTLabelLayer} from '../src/mvt-label-layer.ts';

describe('toGraphemes', () => {
  // The results of MapLibre GL JS 6.13 (src/util/graphemes.ts).
  test.each([
    ['Latin letters', 'Zürich 1', [...'Zürich 1']],
    ['a decomposed letter', 'Zu\u0308rich', ['Z', 'u\u0308', 'r', 'i', 'c', 'h']],
    ['Hebrew with points', 'שָׁלוֹם', ['שָׁ', 'ל', 'וֹ', 'ם']],
    ['Devanagari', 'नई दिल्ली', ['न', 'ई', ' ', 'दि', 'ल्ली']],
    ['Khmer', 'ភ្នំពេញ', ['ភ្នំ', 'ពេ', 'ញ']],
    ['Burmese', 'မန္တလေး', ['မ', 'န္တ', 'လေး']],
    ['Thai', 'กรุงเทพ', ['ก', 'รุ', 'ง', 'เ', 'ท', 'พ']],
    ['emoji sequences', '👨‍👩‍👧🇫🇷1️⃣🙂', ['👨‍👩‍👧', '🇫🇷', '1️⃣', '🙂']],
    ['a line break of two characters', 'a\r\nb', ['a', '\r\n', 'b']]
  ])('cuts %s', (_, text, graphemes) => {
    expect(toGraphemes(text)).toEqual(graphemes);
    expect(canContainClusters(text) || !graphemes.some(isCluster)).toBe(true);
  });

  test('does not look for clusters in most texts', () => {
    expect(['Zürich 1', 'Москва', 'Αθήνα', '東京', '🙂'].some(canContainClusters)).toBe(false);
  });

  test.each([
    // The segmenter cuts after each joiner, and the parts are joined again.
    ['letters with joiners', 'a\u200d', 2 * Math.floor(MAX_CLUSTER_LENGTH / 2)],
    // One segment.
    ['emoji with joiners', '\u{1f468}\u200d', 2],
    ['a letter with many accents', 'a\u0301'.padEnd(500, '\u0302'), 1]
  ])('cuts a cluster that is too long: %s', (_, part, longest) => {
    const text = part.repeat(20_000 / part.length);
    const graphemes = toGraphemes(text);
    expect(graphemes.join('')).toBe(text);
    expect(Math.max(...graphemes.map(grapheme => grapheme.length))).toBe(longest);
  });

  test('tells a cluster from one character, also past U+FFFF', () => {
    expect(['a', '🙂', '漢'].some(isCluster)).toBe(false);
    expect(['a\u0301', '1️⃣', '\r\n'].every(isCluster)).toBe(true);
  });
});

describe('getWordStarts', () => {
  test('finds the words of a script without spaces', () => {
    // Railway station.
    const text = 'สถานีรถไฟ';
    expect([...getWordStarts(text)]).toEqual([0, 5]);
    expect([...text].every(character => isWrittenWithoutSpaces(character.codePointAt(0)!))).toBe(true);
    expect([...'a 漢'].some(character => isWrittenWithoutSpaces(character.codePointAt(0)!))).toBe(false);
  });
});

describe('labels with clusters', () => {
  /** Two letters of Devanagari, each with a mark, and a Latin letter. */
  const FEATURE = {
    geometry: {type: 'Point', coordinates: [0, 0]},
    properties: {name: 'दिली a'}
  } as any;

  function createLabelLayer(layout: Record<string, unknown> = {}) {
    const layer = new MVTLabelLayer({
      id: 'labels',
      config: {labels: true},
      zoom: 8,
      styleLayer: {layout: {'text-field': ['get', 'name'], 'text-size': 10, ...layout}}
    } as any);
    layer.state = {labelData: []} as any;
    return layer;
  }

  const decode = (label: string) =>
    Array.from(label, character => decodeFontCharacter(null, '', character).character);

  test('have one character for each cluster', () => {
    for (const placement of ['point', 'line-center']) {
      const label = createLabelLayer({'symbol-placement': placement}).getLabel(FEATURE)!;
      expect(decode(label)).toEqual(['दि', 'ली', ' ', 'a']);
    }
    const wrapped = createLabelLayer({'text-max-width': 0.5}).getLabel(FEATURE)!;
    expect(decode(wrapped)).toEqual(['दि', 'ली', '\n', 'a']);
  });

  test('have one letter space and one width for each cluster', () => {
    const layer = createLabelLayer({'text-letter-spacing': 0.1});
    const [width] = layer.measureLabel(FEATURE, () => 1, 1.2);
    expect(width).toBeCloseTo(43);
  });

  test('have one section for each cluster', () => {
    const layer = createLabelLayer({
      'text-field': ['format', ['get', 'name'], {'font-scale': 2}, 'दि', {}]
    });
    expect(decode(layer.getLabel(FEATURE)!)).toEqual(['दि', 'ली', ' ', 'a', 'दि']);
    expect(layer.getLabelSections(FEATURE)!.scales).toEqual([2, 2, 2, 2, 1]);
  });
});
