// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// deck.gl-community
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// A `TextLayer` draws its labels from one font atlas, by code point. Other glyphs are given a code
// point of their own, in the private planes of Unicode, which stands for them in the atlas and in
// measurements: a character of another font stack of the same glyph store, and a grapheme cluster,
// whose code points the browser draws as one shape. A character of a text that lies in these planes
// itself, such as that of an icon font, is given another one, so that each code has one meaning.
import type {GlyphStore} from './glyph-store';
import {canContainClusters, isCluster} from './graphemes';

/** The private planes 15 and 16. */
const FIRST_FONT_CHARACTER = 0xf0000;
const LAST_FONT_CHARACTER = 0x10fffd;

/** The high surrogates of the private planes. */
const FONT_CHARACTERS = /[\udb80-\udbff]/;

/** The font stack and the grapheme that a character stands for. */
type FontCharacter = {fontStack: string; character: string};

/** The codes given so far, by font stack and grapheme, and what they stand for. */
class FontCharacters {
  readonly codes = new Map<string, Map<string, string>>();
  readonly sources = new Map<string, FontCharacter>();
}

const storeCharacters = new WeakMap<GlyphStore, FontCharacters>();
/** The codes of labels in CSS fonts, whose atlases all these labels share. Their font stack is ''. */
const cssCharacters = new FontCharacters();

/** The codes of a glyph store, or those of the labels in CSS fonts without one. */
function getFontCharacters(store: GlyphStore | null | undefined): FontCharacters {
  if (!store) {
    return cssCharacters;
  }
  let characters = storeCharacters.get(store);
  if (!characters) {
    characters = new FontCharacters();
    storeCharacters.set(store, characters);
  }
  return characters;
}

/** Whether a character lies in the planes of the codes. */
export function isFontCharacter(character: string): boolean {
  return character.codePointAt(0)! >= FIRST_FONT_CHARACTER;
}

/** Whether a grapheme needs a code of its own also in the font stack of its layer. */
export function needsFontCharacter(grapheme: string): boolean {
  return isCluster(grapheme) || isFontCharacter(grapheme);
}

/** Whether `text` may have a grapheme that needs a code of its own (see `needsFontCharacter`). */
export function canNeedFontCharacters(text: string): boolean {
  return canContainClusters(text) || FONT_CHARACTERS.test(text);
}

/**
 * The character that stands for a grapheme of `fontStack` in the font atlases of `store`, or in
 * those of CSS fonts without a store. A line break stays one. Once every code is taken, only the
 * first code point of a grapheme is drawn, in the font stack of its layer.
 */
export function encodeFontCharacter(
  store: GlyphStore | null | undefined,
  fontStack: string,
  grapheme: string
): string {
  if (grapheme === '\n' || grapheme === '\r\n') {
    return '\n';
  }
  const {codes, sources} = getFontCharacters(store);
  const code = codes.get(fontStack)?.get(grapheme);
  if (code !== undefined) {
    return code;
  }
  // Font stacks and texts come from untrusted tiles: past the last code, nothing more is stored.
  const codePoint = FIRST_FONT_CHARACTER + sources.size;
  if (codePoint > LAST_FONT_CHARACTER) {
    return isFontCharacter(grapheme) ? '\uffff' : String.fromCodePoint(grapheme.codePointAt(0)!);
  }
  let stackCodes = codes.get(fontStack);
  if (!stackCodes) {
    stackCodes = new Map();
    codes.set(fontStack, stackCodes);
  }
  const added = String.fromCodePoint(codePoint);
  stackCodes.set(grapheme, added);
  sources.set(added, {fontStack, character: grapheme});
  return added;
}

/** The font stack and the grapheme that a character of a label in `fontStack` stands for. */
export function decodeFontCharacter(
  store: GlyphStore | null | undefined,
  fontStack: string,
  character: string
): FontCharacter {
  return (
    (isFontCharacter(character) && getFontCharacters(store).sources.get(character)) || {
      fontStack,
      character
    }
  );
}

/** The text that a label stands for, without the fonts of its characters. */
export function decodeFontText(store: GlyphStore | null | undefined, text: string): string {
  return FONT_CHARACTERS.test(text)
    ? Array.from(text, character => decodeFontCharacter(store, '', character).character).join('')
    : text;
}
