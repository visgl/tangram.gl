// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// deck.gl-community
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import webFontUrl from '@fontsource/noto-sans/files/noto-sans-latin-400-normal.woff2?url';
import TinySDF from '@mapbox/tiny-sdf';
import {describe, expect, test, vi} from 'vitest';
// The font atlas manager `TextLayer` draws with, which `@deck.gl/layers` does not export.
// eslint-disable-next-line import/no-relative-packages
import FontAtlasManager from '../../../node_modules/@deck.gl/layers/dist/text-layer/font-atlas-manager.js';
import {getGlyphFontRenderer, getStyleGlyph} from '../src/glyph-font-renderer';
import type {Glyph} from '../src/glyph-pbf';
import {GlyphStore} from '../src/glyph-store';
import {LabelTextLayer} from '../src/label-text-layer';
import {
  MAX_LOCAL_GLYPH_FONTS,
  MAX_LOCAL_GLYPHS,
  MAX_LOCAL_GLYPHS_PER_FONT
} from '../src/local-glyphs';
import {MVTLabelLayer} from '../src/mvt-label-layer';
import {DRAWN_IMAGE_CHARACTER} from '../src/text-images';

const URL_TEMPLATE = 'https://glyphs.example/{fontstack}/{range}.pbf';
const STYLE_LAYER = {layout: {'text-field': 'A', 'text-font': ['literal', ['Noto Sans Regular']]}};

/**
 * A glyph store at {@link URL_TEMPLATE} whose every glyph is a square of `size` pixels of the
 * distance `value`, advancing `advance` pixels, as if its ranges had loaded.
 */
class FixedGlyphStore extends GlyphStore {
  constructor(
    private readonly advance: number,
    private readonly size: number,
    private readonly value: number
  ) {
    super({url: URL_TEMPLATE});
  }

  override getGlyph(_fontStack: string, codePoint: number): Glyph {
    const side = this.size + 6;
    return {
      id: codePoint,
      bitmap: new Uint8Array(side * side).fill(this.value),
      width: this.size,
      height: this.size,
      left: 0,
      top: 0,
      advance: this.advance
    };
  }
}

/** The atlas `TextLayer` draws a label layer's text `A` with, of the layer's font props. */
function getAtlas(glyphs: GlyphStore) {
  const layer = new MVTLabelLayer({id: 'labels', styleLayer: STYLE_LAYER, glyphs} as any);
  const manager = new FontAtlasManager();
  manager.setProps({...(layer.getFontProps() as any), characterSet: new Set(['A'])});
  const {atlas} = manager;
  const frame = atlas!.mapping.A;
  const pixel = (atlas!.data as HTMLCanvasElement)
    .getContext('2d')!
    .getImageData(frame.x + frame.width / 2, frame.y + frame.height / 2, 1, 1).data[3];
  return {atlas, layer, advance: frame.advance, width: frame.width, pixel};
}

/** A store whose glyph `A` has its ink far to the right of the pen, as a wide opening bracket. */
class BearingGlyphStore extends FixedGlyphStore {
  override getGlyph(fontStack: string, codePoint: number): Glyph {
    const glyph = super.getGlyph(fontStack, codePoint);
    const isFirst = codePoint === 65;
    return {...glyph, bitmap: glyph.bitmap.fill(isFirst ? 100 : 200), left: isFirst ? 14 : 0};
  }
}

describe('the font atlas of a glyph store', () => {
  test('keeps a glyph with a large left bearing apart from the next glyph', () => {
    const glyphs = new BearingGlyphStore(24, 8, 0);
    const layer = new MVTLabelLayer({id: 'labels', styleLayer: STYLE_LAYER, glyphs} as any);
    const manager = new FontAtlasManager();
    const {fontSettings, ...font} = layer.getFontProps() as any;
    manager.setProps({...font, ...fontSettings, characterSet: new Set(['A', 'B'])});
    const {mapping, data} = manager.atlas!;
    const context = (data as HTMLCanvasElement).getContext('2d')!;
    const getPixels = ({x, y, width, height}: {x: number; y: number; width: number; height: number}) =>
      [...context.getImageData(x, y, width, height).data.filter((_, index) => index % 4 === 3)];
    // Each frame has all of its own bitmap.
    expect(new Set(getPixels(mapping.A))).toEqual(new Set([100]));
    expect(new Set(getPixels(mapping.B))).toEqual(new Set([200]));
  });

  test('is drawn again for a new store at the same URL', () => {
    const first = getAtlas(new FixedGlyphStore(10, 8, 100));
    const second = getAtlas(new FixedGlyphStore(20, 16, 200));

    expect(first.advance).toBe(10);
    expect(second.advance).toBe(20);
    expect(second.width).toBeGreaterThan(first.width);
    expect(first.pixel).toBe(100);
    expect(second.pixel).toBe(200);
    expect(second.atlas).not.toBe(first.atlas);
    // The text is measured again with the new store too.
    expect(second.layer.getFontKey()).not.toBe(first.layer.getFontKey());
  });

  test('is shared by the layers of one store', () => {
    const glyphs = new FixedGlyphStore(10, 8, 100);
    const first = getAtlas(glyphs);
    const second = getAtlas(glyphs);

    expect(second.atlas).toBe(first.atlas);
    expect(second.layer.getFontKey()).toBe(first.layer.getFontKey());
  });

  test('keeps the character of an image, which has no glyph, when it grows', () => {
    const glyphs = new FixedGlyphStore(10, 8, 100);
    const layer = new MVTLabelLayer({id: 'labels', styleLayer: STYLE_LAYER, glyphs} as any);
    const getCharacters = (...characters: string[]) => {
      const text = new LabelTextLayer({id: 'text', data: []} as any);
      text.initializeState();
      const {fontAtlasManager} = text.state;
      fontAtlasManager.setProps({
        ...(layer.getFontProps() as any),
        characterSet: new Set(characters)
      });
      return Object.keys(fontAtlasManager.mapping!);
    };

    expect(getCharacters('A', DRAWN_IMAGE_CHARACTER)).toEqual(['A', DRAWN_IMAGE_CHARACTER]);
    // Without it, the layer with the images makes the atlas again.
    expect(getCharacters('B')).toContain(DRAWN_IMAGE_CHARACTER);
  });
});

describe("glyphs of the browser's fonts", () => {
  test('are drawn once for each font stack', () => {
    const draw = vi.spyOn(TinySDF.prototype, 'draw');
    try {
      const store = new GlyphStore({url: URL_TEMPLATE});
      const first = getGlyphFontRenderer(store, 'Noto Sans Regular');
      const metrics = first.measure('東');
      const image = first.draw('東').data;
      expect(metrics.advance).toBeGreaterThan(0);

      const second = getGlyphFontRenderer(new GlyphStore({url: URL_TEMPLATE}), 'Noto Sans Regular');
      expect(second.measure('東')).toEqual(metrics);
      expect([...second.draw('東').data.data]).toEqual([...image.data]);
      expect(draw).toHaveBeenCalledTimes(1);

      getStyleGlyph(store, 'Noto Sans Bold', '東');
      getStyleGlyph(store, 'Noto Sans Regular', '京');
      expect(draw).toHaveBeenCalledTimes(3);
    } finally {
      draw.mockRestore();
    }
  });

  test('draw the characters of a range that failed to load', async () => {
    const store = new GlyphStore({
      url: URL_TEMPLATE,
      fetch: (async () => new Response(null, {status: 404})) as typeof fetch,
      onError: () => {}
    });
    const font = 'Noto Sans Regular';
    // Nothing is drawn, or kept, while the range loads.
    expect(getStyleGlyph(store, font, 'W')).toBeNull();
    await store.load(font, ['W🙂', '\u200b']);
    const [letter, emoji, control] = ['W', '🙂', '\u200b'].map(
      character => getStyleGlyph(store, font, character)!
    );
    for (const glyph of [letter, emoji]) {
      expect(glyph.advance).toBeGreaterThan(12);
      expect(glyph.bitmap).toHaveLength((glyph.width + 6) * (glyph.height + 6));
      expect(Math.max(...glyph.bitmap)).toBeGreaterThan(200);
    }
    // As in MapLibre, a control character has no width.
    expect(control).toMatchObject({advance: 0, width: 0});
  });

  test('wait for a web font of the stack, and draw without one that fails', async () => {
    const store = new GlyphStore({url: URL_TEMPLATE});
    for (const [name, url, status] of [
      ['Loop Web', webFontUrl, 'loaded'],
      ['Loop Missing', 'data:font/woff2,', 'error']
    ]) {
      const font = new FontFace(name, `url(${url})`);
      document.fonts.add(font);
      try {
        expect(store.hasGlyphs(name, '東')).toBe(false);
        await store.load(name, ['東']);
        expect(font.status).toBe(status);
        expect(store.hasGlyphs(name, '東')).toBe(true);
        expect(store.load(name, ['東'])).toBeNull();
      } finally {
        document.fonts.delete(font);
      }
    }
  });

  test('use sans-serif for the ideographs of the default font, as MapLibre GL JS', () => {
    const store = new GlyphStore({url: URL_TEMPLATE});
    const glyph = getStyleGlyph(store, 'sans-serif', '東');
    const getGlyph = (font: string) => getStyleGlyph(store, font, '東');
    expect(getGlyph('Open Sans Regular,Arial Unicode MS Regular')).toBe(glyph);
    expect(getGlyph('Open Sans Regular')).not.toBe(glyph);
  });

  test('are drawn again after the page has loaded a font', () => {
    const store = new GlyphStore({url: URL_TEMPLATE});
    const first = getStyleGlyph(store, 'Noto Sans Regular', '京');
    expect(getStyleGlyph(store, 'Noto Sans Regular', '京')).toBe(first);
    document.fonts.dispatchEvent(new Event('loadingdone'));
    expect(getStyleGlyph(store, 'Noto Sans Regular', '京')).not.toBe(first);
  });

  test('are kept up to a limit for each font, the first ones', () => {
    const store = new GlyphStore({url: URL_TEMPLATE});
    const getGlyph = (index: number) =>
      getStyleGlyph(store, 'Limit Regular', String.fromCodePoint(0x4e00 + index));
    const first = getGlyph(0);
    for (let index = 1; index <= MAX_LOCAL_GLYPHS_PER_FONT + 1; index++) {
      getGlyph(index);
    }
    // An atlas measures all its characters and then draws them, in the same order.
    expect(getGlyph(0)).toBe(first);
    expect(getGlyph(1)).toBe(getGlyph(1));
  });

  test('are kept for the fonts used last', () => {
    const store = new GlyphStore({url: URL_TEMPLATE});
    const getGlyph = (font: number) => getStyleGlyph(store, `Font ${font} Regular`, '東');
    const first = getGlyph(0);
    const second = getGlyph(1);
    // The font used last stays.
    expect(getGlyph(0)).toBe(first);
    for (let font = 2; font <= MAX_LOCAL_GLYPH_FONTS; font++) {
      getGlyph(font);
    }
    expect(getGlyph(0)).toBe(first);
    expect(getGlyph(1)).not.toBe(second);
  });

  test('are kept up to a limit for all fonts, those used last', () => {
    const empty = {glyphWidth: 0, glyphHeight: 0, glyphLeft: 0, glyphTop: 0, glyphAdvance: 24};
    const draw = vi.spyOn(TinySDF.prototype, 'draw').mockReturnValue(empty as any);
    try {
      const store = new GlyphStore({url: URL_TEMPLATE});
      const getGlyph = (font: number, index: number) =>
        getStyleGlyph(store, `Total ${font} Regular`, String.fromCodePoint(0x4e00 + index));
      const first = getGlyph(0, 0);
      for (let font = 1; font <= MAX_LOCAL_GLYPHS / MAX_LOCAL_GLYPHS_PER_FONT; font++) {
        expect(getGlyph(0, 0)).toBe(first);
        for (let index = 0; index < MAX_LOCAL_GLYPHS_PER_FONT; index++) {
          getGlyph(font, index);
        }
      }
      const second = getGlyph(2, 0);
      expect(getGlyph(0, 0)).toBe(first);
      expect(getGlyph(2, 0)).toBe(second);
      // The font used longest ago went.
      draw.mockClear();
      getGlyph(1, 0);
      expect(draw).toHaveBeenCalledTimes(1);
    } finally {
      draw.mockRestore();
    }
  });
});
