// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// deck.gl-community
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// A `TextLayer` draws its labels from one font atlas, by character. To draw the glyphs of other font
// stacks of the same glyph store too, a character of another font stack is given a code point of its
// own, in the private planes of Unicode, which stands for the pair in the atlas and in measurements.
import type {GlyphStore} from './glyph-store';

/** The private planes 15 and 16. A glyph store has no glyphs there. */
const FIRST_FONT_CHARACTER = 0xf0000;
const LAST_FONT_CHARACTER = 0x10fffd;

/** The high surrogates of the private planes. */
const FONT_CHARACTERS = /[\udb80-\udbff]/;

/** A character without a glyph in any font. */
const MISSING_CHARACTER = '\uffff';

type FontCharacter = {fontStack: string; character: string};

type FontCharacters = {
  codes: Map<string, Map<string, string>>;
  sources: Map<string, FontCharacter>;
};

const storeCharacters = new WeakMap<GlyphStore, FontCharacters>();

/** Whether a character lies in the planes the characters of other font stacks are given. */
function isFontCharacter(character: string): boolean {
  return character.codePointAt(0)! >= FIRST_FONT_CHARACTER;
}

/**
 * The character that stands for `character` of `fontStack` in the font atlases of `store`. A line
 * break stays one. Once every private code point is taken, a character stays as it is, and is drawn
 * in the font stack of its layer.
 */
export function encodeFontCharacter(
  store: GlyphStore,
  fontStack: string,
  character: string
): string {
  if (character === '\n') {
    return character;
  }
  if (isFontCharacter(character)) {
    return MISSING_CHARACTER;
  }
  let characters = storeCharacters.get(store);
  if (!characters) {
    characters = {codes: new Map(), sources: new Map()};
    storeCharacters.set(store, characters);
  }
  const code = characters.codes.get(fontStack)?.get(character);
  if (code !== undefined) {
    return code;
  }
  // Font stacks come from untrusted tiles: past the last code point, nothing more is stored.
  const codePoint = FIRST_FONT_CHARACTER + characters.sources.size;
  if (codePoint > LAST_FONT_CHARACTER) {
    return character;
  }
  let codes = characters.codes.get(fontStack);
  if (!codes) {
    codes = new Map();
    characters.codes.set(fontStack, codes);
  }
  const added = String.fromCodePoint(codePoint);
  codes.set(character, added);
  characters.sources.set(added, {fontStack, character});
  return added;
}

/** The font stack and the character that a character of a label in `fontStack` stands for. */
export function decodeFontCharacter(
  store: GlyphStore,
  fontStack: string,
  character: string
): FontCharacter {
  return (
    (isFontCharacter(character) && storeCharacters.get(store)?.sources.get(character)) || {
      fontStack,
      character
    }
  );
}

/**
 * `text` of a tile without characters of the private planes, which would stand for characters of
 * a font. No glyph range has them, so they are not drawn, as before.
 */
export function removeFontCharacters(text: string): string {
  return FONT_CHARACTERS.test(text)
    ? Array.from(text, character => (isFontCharacter(character) ? MISSING_CHARACTER : character)).join('')
    : text;
}

/** The text that a label stands for, without the fonts of its characters. */
export function decodeFontText(store: GlyphStore | null | undefined, text: string): string {
  if (!store || !FONT_CHARACTERS.test(text)) {
    return text;
  }
  return Array.from(text, character => decodeFontCharacter(store, '', character).character).join('');
}
