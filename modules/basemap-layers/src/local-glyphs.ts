// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// deck.gl-community
// SPDX-License-Identifier: MIT AND BSD-3-Clause
// Copyright (c) vis.gl contributors
// Copyright (c) 2023, MapLibre contributors

// The glyphs that the fonts of the browser draw, as MapLibre GL JS 6.23 draws them in
// src/render/glyph_manager.ts. The characters of `isLocalGlyph` are those of
// `codePointUsesLocalIdeographFontFamily` and `codePointIsInComplexShapingScript` in its
// src/util/unicode_properties.g.ts.
import TinySDF from '@mapbox/tiny-sdf';
import {GLYPH_BORDER, GLYPH_CUTOFF, GLYPH_EM, GLYPH_RADIUS} from './glyph-pbf';
import type {Glyph} from './glyph-pbf';
import {isCluster} from './graphemes';

const LOCAL_GLYPH_REGEXP =
  /[\u02EA\u02EB\u1100-\u11FF\u2E80-\u2FDF\u3000-\u30FF\u3105-\u312F\u3131-\u318E\u31A0-\u4DBF\u4E00-\uA48C\uA490-\uA4C6\uA960-\uA97C\uAC00-\uD7C6\uD7CB-\uD7FB\uF900-\uFA6D\uFA70-\uFAD9\uFE10-\uFE1F\uFE30-\uFE4F\uFF00-\uFFEF]|\uD81B[\uDFE0-\uDFFF]|[\uD81C-\uD822\uD840-\uD868\uD86A-\uD86D\uD86F-\uD872\uD874-\uD879\uD880-\uD883\uD885-\uD88C][\uDC00-\uDFFF]|\uD823[\uDC00-\uDCD5\uDCFF-\uDD1E\uDD80-\uDDF2]|\uD82B[\uDFF0-\uDFFF]|\uD82C[\uDC00-\uDEFB]|\uD83C[\uDE00-\uDEFF]|\uD869[\uDC00-\uDEDF\uDF00-\uDFFF]|\uD86E[\uDC00-\uDC1D\uDC20-\uDFFF]|\uD873[\uDC00-\uDEAD\uDEB0-\uDFFF]|\uD87A[\uDC00-\uDFE0\uDFF0-\uDFFF]|\uD87B[\uDC00-\uDE5D]|\uD87E[\uDC00-\uDE1D]|\uD884[\uDC00-\uDF4A\uDF50-\uDFFF]|\uD88D[\uDC00-\uDC79]/;
/** The scripts whose letters join in clusters, such as Devanagari, Thai and Khmer. */
const COMPLEX_SCRIPT_REGEXP =
  /[\u0900-\u109F\u1700-\u17FF\u1900-\u194F\u19E0-\u1AAF\u1B00-\u1C4F\u1CC0-\u1CCF\uA800-\uA82F\uA880-\uA8FF\uA930-\uA95F\uA980-\uAAFF\uABC0-\uABFF]|\uD802[\uDE00-\uDE5F]|\uD804[\uDC00-\uDCCF\uDD00-\uDD4F\uDD80-\uDE4F\uDEB0-\uDFFF]|\uD805[\uDC00-\uDCDF\uDD80-\uDE5F\uDE80-\uDF4F]|\uD806[\uDC00-\uDC4F\uDD00-\uDD5F\uDDA0-\uDEAF\uDF00-\uDF7F]|\uD807[\uDC00-\uDCBF\uDD00-\uDDAF\uDEE0-\uDF5F\uDFC0-\uDFFF]|\uD818[\uDD00-\uDD3F]/;
/** The first of these characters: Latin text needs no test. */
const FIRST_LOCAL_GLYPH = 0x2ea;

/**
 * Whether MapLibre GL JS draws a character with the browser's fonts and never with the style's
 * glyphs, by default (`localIdeographFontFamily`): CJK ideographs, hangul, hiragana and katakana,
 * with their punctuation, its vertical forms and the full-width forms. Also the letters of the
 * scripts that have clusters, which only the browser's fonts can draw: a word has one font.
 */
export function isLocalGlyph(codePoint: number): boolean {
  if (codePoint < FIRST_LOCAL_GLYPH) {
    return false;
  }
  const character = String.fromCodePoint(codePoint);
  return LOCAL_GLYPH_REGEXP.test(character) || COMPLEX_SCRIPT_REGEXP.test(character);
}

/**
 * MapLibre GL JS's alignment of a glyph drawn with the browser's fonts with the glyphs of glyph
 * ranges, whose `top` is measured from above the em box. MapLibre has 27.5 here, and moves the glyph
 * 0.5 to the right. But it draws these glyphs at twice the resolution, and there the padding of its
 * atlas is 0.5 less than its quads expect. So each glyph is 0.5 higher and further left.
 */
const LOCAL_GLYPH_TOP = 27;

/** The weights that MapLibre GL JS reads in a font's name (`_fontWeight`): the last match counts. */
const LOCAL_GLYPH_WEIGHTS = (
  [
    ['thin', 100],
    ['hairline', 100],
    ['extra light', 200],
    ['ultra light', 200],
    ['light', 300],
    ['normal', 400],
    ['regular', 400],
    ['medium', 500],
    ['semibold', 600],
    ['demibold', 600],
    ['bold', 700],
    ['extra bold', 800],
    ['ultra bold', 800],
    ['black', 900],
    ['heavy', 900],
    ['extra black', 950],
    ['ultra black', 950]
  ] as const
).map(([name, weight]) => ({test: new RegExp(`\\b${name}\\b`, 'i'), weight: String(weight)}));

/** The last resort, and MapLibre GL JS's default `localIdeographFontFamily`. */
const LOCAL_GLYPH_FAMILY = 'sans-serif';

/** The generic font families of CSS, which are keywords: a quoted one is the name of a font. */
const GENERIC_FONT_FAMILY =
  /^(serif|sans-serif|monospace|cursive|fantasy|system-ui|ui-serif|ui-sans-serif|ui-monospace|ui-rounded|math|emoji|fangsong)$/i;

/** A CSS font that draws local glyphs. */
type LocalGlyphFont = {fontFamily: string; fontWeight: string; fontStyle: string};

/**
 * The CSS font MapLibre GL JS draws the local glyphs of a font stack with: its fonts and then
 * `sans-serif`, with the weight and the style that the first font's name gives.
 */
export function getLocalGlyphFont(fontStack: string): LocalGlyphFont {
  if (fontStack === LOCAL_GLYPH_FAMILY) {
    return {fontFamily: LOCAL_GLYPH_FAMILY, fontWeight: 'normal', fontStyle: 'normal'};
  }
  const names = fontStack.split(',');
  const [first] = names;
  let fontWeight = 'normal';
  for (const {test, weight} of LOCAL_GLYPH_WEIGHTS) {
    if (test.test(first)) {
      fontWeight = weight;
    }
  }
  const fontStyle = /italic/i.test(first) ? 'italic' : /oblique/i.test(first) ? 'oblique' : 'normal';
  // MapLibre does not quote the names. A quoted name is also valid when it has a digit first.
  const families = names.map(name =>
    GENERIC_FONT_FAMILY.test(name.trim()) ? name.trim() : `"${name.replace(/["\\]/g, '\\$&')}"`
  );
  return {fontFamily: [...families, LOCAL_GLYPH_FAMILY].join(','), fontWeight, fontStyle};
}

type TinySDFOptions = NonNullable<ConstructorParameters<typeof TinySDF>[0]> & {
  fontSize: number;
  buffer: number;
};

/** The pixels of one em at which MapLibre GL JS draws local glyphs. */
const MAPLIBRE_EM = 2 * GLYPH_EM;

let advanceContext: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null = null;

/**
 * The advance of a grapheme at one em of {@link GLYPH_EM} pixels, measured at the size of MapLibre GL
 * JS. Chrome on Linux rounds advances to whole pixels: measured at half that size, a label would be up
 * to 2% wider or narrower than in MapLibre.
 */
function getAdvance(grapheme: string, font: LocalGlyphFont): number {
  const {fontFamily, fontWeight, fontStyle} = font;
  advanceContext ??=
    typeof OffscreenCanvas !== 'undefined'
      ? new OffscreenCanvas(1, 1).getContext('2d')!
      : document.createElement('canvas').getContext('2d')!;
  advanceContext.font = `${fontStyle} ${fontWeight} ${MAPLIBRE_EM}px ${fontFamily}`;
  return (advanceContext.measureText(grapheme).width * GLYPH_EM) / MAPLIBRE_EM;
}

/** The buffer that makes the canvas of a TinySDF, one em and four times its buffer, three ems wide. */
function getClusterCanvasBuffer({fontSize, buffer}: TinySDFOptions): number {
  return Math.max(buffer, Math.ceil(fontSize / 2));
}

/**
 * A TinySDF for grapheme clusters, which can be wider than one em, such as a Burmese syllable. As
 * MapLibre GL JS (`clusterEmsWide`), it is made with the buffer for a canvas of three ems, and then
 * takes the buffer that the atlas needs around a glyph.
 */
export function createClusterSDF(options: TinySDFOptions): TinySDF {
  const sdf = new TinySDF({...options, buffer: getClusterCanvasBuffer(options)});
  (sdf as TinySDF & {buffer: number}).buffer = options.buffer;
  return sdf;
}

/** The most pixels of ink that a TinySDF draws of a glyph, in width and height. */
export function getMaxGlyphSize(sdf: TinySDF): number {
  // TinySDF 2.0 takes the buffer that it has now, later versions take that of the constructor.
  const {maxGlyphDim, size, buffer} = sdf as TinySDF & Record<string, number>;
  return maxGlyphDim ?? size - buffer;
}

/**
 * The most fonts whose local glyphs are kept. A style can have a font file for each script of each of
 * its fonts.
 */
export const MAX_LOCAL_GLYPH_FONTS = 32;
/** The most local glyphs kept for one font. */
export const MAX_LOCAL_GLYPHS_PER_FONT = 4096;
/** The most local glyphs kept for all fonts. */
export const MAX_LOCAL_GLYPHS = 8 * MAX_LOCAL_GLYPHS_PER_FONT;

/** The glyphs drawn with a font, and what draws them: characters, and clusters of them. */
type LocalGlyphs = {
  sdf?: TinySDF;
  clusterSDF?: TinySDF;
  glyphs: Map<string, Glyph>;
  overflow: number;
};

/**
 * The fonts that local glyphs were drawn with last, with the glyphs drawn last in each: text is
 * measured for each label, and TinySDF draws a glyph to measure it. A style can name any number of
 * font stacks, from the data too, so both are limited.
 */
const LOCAL_GLYPH_FONTS = new Map<string, LocalGlyphs>();
let watchesFontLoads = false;

/** Drops the fonts used longest ago, while the fonts have too many glyphs together. */
function limitLocalGlyphs(): void {
  let count = 0;
  for (const {glyphs} of LOCAL_GLYPH_FONTS.values()) {
    count += glyphs.size;
  }
  for (const [font, {glyphs}] of LOCAL_GLYPH_FONTS) {
    if (count <= MAX_LOCAL_GLYPHS) {
      return;
    }
    LOCAL_GLYPH_FONTS.delete(font);
    count -= glyphs.size;
  }
}

/**
 * Drops the local glyphs when the document has loaded a font: a glyph drawn before with a
 * fallback font is drawn again with the font of its stack.
 */
function watchFontLoads(): void {
  if (watchesFontLoads) {
    return;
  }
  watchesFontLoads = true;
  if (typeof document !== 'undefined') {
    document.fonts?.addEventListener?.('loadingdone', () => LOCAL_GLYPH_FONTS.clear());
  }
}

/**
 * Loads the web fonts of a font stack that the page declares, for which MapLibre GL JS waits before
 * it draws local glyphs. Null when there are none to load.
 */
export function loadLocalGlyphFont(fontStack: string): Promise<void> | null {
  if (typeof document === 'undefined' || !document.fonts?.load) {
    return null;
  }
  const {fontStyle, fontWeight, fontFamily} = getLocalGlyphFont(fontStack);
  const font = `${fontStyle} ${fontWeight} ${GLYPH_EM}px ${fontFamily}`;
  try {
    // A font that failed to load is asked for again, and the next font of the stack drawn.
    return document.fonts.check(font)
      ? null
      : document.fonts.load(font).then(
          () => {},
          () => {}
        );
  } catch {
    return null;
  }
}

/**
 * A grapheme drawn with the browser's fonts, as a glyph of a glyph range, or null without a canvas.
 * MapLibre GL JS draws these at twice the resolution; here they share the one-em atlas of the other
 * glyphs.
 */
export function getLocalGlyph(fontStack: string, grapheme: string): Glyph | null {
  if (typeof document === 'undefined' && typeof OffscreenCanvas === 'undefined') {
    return null;
  }
  watchFontLoads();
  const codePoint = grapheme.codePointAt(0)!;
  let entry = LOCAL_GLYPH_FONTS.get(fontStack);
  if (entry) {
    // The font used last is the last to go.
    LOCAL_GLYPH_FONTS.delete(fontStack);
  } else {
    if (LOCAL_GLYPH_FONTS.size >= MAX_LOCAL_GLYPH_FONTS) {
      LOCAL_GLYPH_FONTS.delete(LOCAL_GLYPH_FONTS.keys().next().value!);
    }
    entry = {glyphs: new Map(), overflow: 0};
  }
  LOCAL_GLYPH_FONTS.set(fontStack, entry);
  const {glyphs} = entry;
  const cached = glyphs.get(grapheme);
  if (cached) {
    return cached;
  }
  const font = getLocalGlyphFont(fontStack);
  const options = {
    fontSize: GLYPH_EM,
    buffer: GLYPH_BORDER,
    radius: GLYPH_RADIUS,
    cutoff: GLYPH_CUTOFF,
    ...font
  };
  const drawn = isCluster(grapheme)
    ? (entry.clusterSDF ??= createClusterSDF(options)).draw(grapheme)
    : (entry.sdf ??= new TinySDF(options)).draw(grapheme);
  // MapLibre gives control characters no room, and another character without an advance one em.
  const isControl = /^\p{Cf}+$/u.test(grapheme);
  let advance = isControl ? 0 : drawn.glyphAdvance || GLYPH_EM;
  // An ideograph is one em wide at each size. On Linux, to measure a new one takes 0.3 ms.
  if (advance && advance !== GLYPH_EM) {
    advance = getAdvance(grapheme, font);
  }
  const hasInk = !isControl && drawn.glyphWidth > 0 && drawn.glyphHeight > 0;
  const glyph = {
    id: codePoint,
    // TinySDF draws `glyphWidth + 2 * buffer` by `glyphHeight + 2 * buffer`, as a glyph range does.
    bitmap: hasInk ? drawn.data : new Uint8Array(0),
    width: hasInk ? drawn.glyphWidth : 0,
    height: hasInk ? drawn.glyphHeight : 0,
    left: drawn.glyphLeft,
    top: drawn.glyphTop - LOCAL_GLYPH_TOP,
    advance
  };
  if (glyphs.size < MAX_LOCAL_GLYPHS_PER_FONT) {
    glyphs.set(grapheme, glyph);
    limitLocalGlyphs();
  } else if (++entry.overflow > MAX_LOCAL_GLYPHS_PER_FONT) {
    // The text is other text now. Until then the first glyphs stay: an atlas measures all its
    // characters and then draws them in the same order, so to drop the oldest glyph for each new
    // one would draw each glyph two times.
    glyphs.clear();
    entry.overflow = 0;
    glyphs.set(grapheme, glyph);
  }
  return glyph;
}
