// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// deck.gl-community
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {TextLayerProps} from '@deck.gl/layers';
import {decodeFontCharacter} from './font-characters';
import {GLYPH_BORDER, GLYPH_CUTOFF, GLYPH_EM, GLYPH_RADIUS} from './glyph-pbf';
import type {Glyph} from './glyph-pbf';
import type {GlyphStore} from './glyph-store';
import {isCluster} from './graphemes';
import {getLocalGlyph, isLocalGlyph} from './local-glyphs';

type GetFontRenderer = NonNullable<TextLayerProps['_getFontRenderer']>;
type FontRenderer = ReturnType<GetFontRenderer>;

/**
 * `TextLayer`'s font settings for glyphs from a style's `glyphs` URL: distance fields one em of
 * {@link GLYPH_EM} pixels high, reaching 8 pixels, with the edge at 0.75, as MapLibre GL JS draws
 * them. Cells are packed `buffer` pixels apart, the border of the glyph bitmaps.
 */
export const GLYPH_FONT_SETTINGS = {
  sdf: true,
  fontSize: GLYPH_EM,
  buffer: GLYPH_BORDER,
  radius: GLYPH_RADIUS,
  cutoff: GLYPH_CUTOFF,
  smoothing: 0.1
};

/**
 * MapLibre GL JS sets each line's glyphs this many pixels below the line's top, at one em of
 * {@link GLYPH_EM} pixels (`SHAPING_DEFAULT_OFFSET`, negated).
 */
const LINE_GLYPH_OFFSET = 17;

/**
 * The glyph a character of `fontStack` is drawn with, as in MapLibre GL JS: with a font file of the
 * style, from the store's ranges, or with the browser's fonts for the characters of `isLocalGlyph`,
 * those whose range failed to load and grapheme clusters, which the ranges do not have. Null while
 * its file or range loads, and when the range has none: the character is then not drawn.
 */
export function getStyleGlyph(
  store: GlyphStore,
  fontStack: string,
  character: string
): Glyph | null {
  // A character may stand for one of another font stack, or for a cluster.
  const source = decodeFontCharacter(store, fontStack, character);
  const codePoint = source.character.codePointAt(0);
  if (codePoint === undefined) {
    return null;
  }
  const fontFamily = store.getFontFamily?.(source.fontStack, codePoint);
  if (fontFamily) {
    return getLocalGlyph(fontFamily, source.character);
  }
  if (!isCluster(source.character) && !isLocalGlyph(codePoint)) {
    const glyph = store.getGlyph(source.fontStack, codePoint);
    if (glyph !== undefined || !store.hasGlyphs(source.fontStack, source.character)) {
      return glyph ?? null;
    }
  }
  return getLocalGlyph(source.fontStack, source.character);
}

/**
 * A function giving a character's advance in ems: the glyph's advance, as MapLibre GL JS lays text
 * out. A character without a glyph advances nothing.
 */
export function getGlyphCharacterMeasurer(
  store: GlyphStore,
  fontStack: string
): (character: string) => number {
  const widths = new Map<string, number>();
  return character => {
    let width = widths.get(character);
    if (width === undefined) {
      const glyph = getStyleGlyph(store, fontStack, character);
      width = (glyph?.advance ?? 0) / GLYPH_EM;
      // A character whose range is still loading is measured again once it has loaded.
      const source = decodeFontCharacter(store, fontStack, character);
      if (glyph || store.hasGlyphs(source.fontStack, source.character)) {
        widths.set(character, width);
      }
    }
    return width;
  };
}

/** A font renderer that knows whether a character has glyphs, in a font stack that is in use. */
export type GlyphFontRenderer = FontRenderer & {hasCharacter: (character: string) => boolean};

/**
 * `TextLayer`'s font renderer for the glyphs of a font stack. With
 * {@link GLYPH_FONT_SETTINGS}, `TextLayer` lays each character's glyph out as MapLibre GL JS does:
 * the line's baseline offset puts it {@link LINE_GLYPH_OFFSET} pixels below the line's top, and the
 * glyph's bitmap is drawn `top` pixels below that and `left` pixels right of the pen.
 */
export function getGlyphFontRenderer(store: GlyphStore, fontStack: string): GlyphFontRenderer {
  return {
    hasCharacter(character: string) {
      const source = decodeFontCharacter(store, fontStack, character);
      return (
        // Local glyphs are always there: those of other font stacks count while a layer uses them.
        (source.fontStack === fontStack || store.isRetained(source.fontStack)) &&
        store.hasGlyphs(source.fontStack, source.character)
      );
    },
    measure(character?: string) {
      if (character === undefined) {
        // `TextLayer` sets the baseline `(ascent - descent) / 2` from the middle of the line.
        return {advance: 0, width: 0, ascent: 0, descent: 2 * LINE_GLYPH_OFFSET};
      }
      const glyph = getStyleGlyph(store, fontStack, character);
      if (!glyph) {
        return {advance: 0, width: 0, ascent: 0, descent: 0};
      }
      return {
        advance: glyph.advance,
        width: glyph.width,
        ascent: glyph.top,
        descent: glyph.height - glyph.top
      };
    },
    draw(character: string) {
      const glyph = getStyleGlyph(store, fontStack, character);
      if (!glyph || !glyph.bitmap.length) {
        return {data: new ImageData(1, 1), left: 0, top: 0};
      }
      const width = glyph.width + 2 * GLYPH_BORDER;
      const height = glyph.height + 2 * GLYPH_BORDER;
      const data = new ImageData(width, height);
      for (let i = 0; i < glyph.bitmap.length; i++) {
        data.data[4 * i + 3] = glyph.bitmap[i];
      }
      // The bitmap fills the cell of the glyph in the atlas, whatever its bearing: a glyph that starts
      // far left or right of the pen would else be drawn over another cell. `LabelTextLayer` draws
      // the cell at the bearing.
      return {
        data,
        left: GLYPH_BORDER,
        top: GLYPH_BORDER,
        layoutOffsetX: glyph.left - GLYPH_BORDER
      };
    }
  };
}
