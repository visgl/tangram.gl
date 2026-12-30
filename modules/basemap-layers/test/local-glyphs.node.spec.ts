// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {describe, expect, test} from 'vitest';
import {getLocalGlyphFont} from '../src/local-glyphs.ts';

describe('getLocalGlyphFont', () => {
  test('is the fonts of the stack, then sans-serif, as in MapLibre GL JS', () => {
    expect(getLocalGlyphFont('Noto Sans Bold,Noto Sans CJK JP Regular')).toEqual({
      fontFamily: '"Noto Sans Bold","Noto Sans CJK JP Regular",sans-serif',
      fontWeight: '700',
      fontStyle: 'normal'
    });
  });

  test('takes the weight and the style from the first name', () => {
    expect(getLocalGlyphFont('Roboto Light Italic').fontWeight).toBe('300');
    expect(getLocalGlyphFont('Roboto Light Italic').fontStyle).toBe('italic');
    expect(getLocalGlyphFont('Open Sans Extra Bold').fontWeight).toBe('800');
    expect(getLocalGlyphFont('Roboto Medium').fontWeight).toBe('500');
    expect(getLocalGlyphFont('Frutiger').fontWeight).toBe('normal');
  });

  test('quotes the names, except the generic families of CSS', () => {
    expect(getLocalGlyphFont('sans-serif').fontFamily).toBe('sans-serif');
    expect(getLocalGlyphFont('serif').fontFamily).toBe('serif,sans-serif');
    expect(getLocalGlyphFont('Noto Serif Bold,Monospace').fontFamily).toBe(
      '"Noto Serif Bold",Monospace,sans-serif'
    );
    expect(getLocalGlyphFont('A "quoted" Oblique').fontFamily).toBe(
      '"A \\"quoted\\" Oblique",sans-serif'
    );
  });
});
