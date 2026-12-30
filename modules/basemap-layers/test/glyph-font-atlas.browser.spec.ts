// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// deck.gl-community
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import TinySDF from '@mapbox/tiny-sdf';
import {describe, expect, test, vi} from 'vitest';
// The font atlas manager `TextLayer` draws with, which `@deck.gl/layers` does not export.
// eslint-disable-next-line import/no-relative-packages
import FontAtlasManager from '../../../node_modules/@deck.gl/layers/dist/text-layer/font-atlas-manager.js';
import {getGlyphFontRenderer, getStyleGlyph} from '../src/glyph-font-renderer';
import type {Glyph} from '../src/glyph-pbf';
import {GlyphStore} from '../src/glyph-store';
import {MVTLabelLayer} from '../src/mvt-label-layer';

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
});

describe("glyphs of the browser's fonts", () => {
  test('are drawn once for each font weight', () => {
    const draw = vi.spyOn(TinySDF.prototype, 'draw');
    try {
      const store = new GlyphStore({url: URL_TEMPLATE});
      const first = getGlyphFontRenderer(store, 'Noto Sans Regular');
      const metrics = first.measure('東');
      const image = first.draw('東').data;
      expect(metrics.advance).toBeGreaterThan(0);

      const second = getGlyphFontRenderer(store, 'Open Sans Regular');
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
});
