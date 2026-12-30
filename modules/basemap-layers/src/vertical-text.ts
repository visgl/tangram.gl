// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// Vertical labels at points (`text-writing-mode`) and along steep lines, laid out as MapLibre GL JS
// lays them out in src/symbol/shaping.ts and quads.ts. The characters below follow its
// src/util/script_detection.ts, unicode_properties.g.ts and verticalize_punctuation.ts
// (BSD-3-Clause).

/** Characters that stay upright in vertical text. */
const UPRIGHT_REGEXP =
  /[\u02EA\u02EB\u1100-\u11FF\u1401-\u167F\u18B0-\u18FF\u2065\u20DD-\u20E0\u20E2-\u20E4\u2B97\u2BF0-\u2BFF\u2E50\u2E51\u2E80-\u3007\u3012\u3013\u3020-\u302F\u3031-\u30FB\u30FD-\uA4CF\uA960-\uA97F\uAC00-\uD7FF\uF900-\uFAFF\uFE10-\uFE1F\uFE30-\uFE48\uFE50-\uFE57\uFE5F-\uFE62\uFE67-\uFE6F\uFF00-\uFF07\uFF0A-\uFF0C\uFF0E-\uFF19\uFF1F-\uFF3A\uFF3C\uFF3E\uFF40-\uFF5A\uFFE0-\uFFE2\uFFE4-\uFFE7\uFFF0-\uFFF8]|\uD802[\uDD80-\uDD9F]|\uD805[\uDD80-\uDDFF]|\uD806[\uDE00-\uDEBF]|[\uD80C-\uD810\uD81C-\uD822\uD83C\uD83D\uD840-\uD87E\uD880-\uD8BE][\uDC00-\uDFFF]|\uD811[\uDC00-\uDE7F]|\uD81B[\uDFE0-\uDFFF]|\uD823[\uDC00-\uDDFF]|\uD82B[\uDFF0-\uDFFF]|\uD82C[\uDC00-\uDEFF]|\uD833[\uDEC0-\uDFCF]|\uD834[\uDC00-\uDDFF\uDEE0-\uDF7F]|\uD836[\uDC00-\uDEAF]|\uD83E[\uDD00-\uDEFF]|[\uD87F\uD8BF][\uDC00-\uDFFD]/;

/** Characters that take the orientation of their neighbors. */
const NEUTRAL_REGEXP =
  /[\xA7\xA9\xAE\xB1\xBC-\xBE\xD7\xF7\u2016\u2020\u2021\u2030\u2031\u203B\u203C\u2042\u2047-\u2049\u2051\u2100-\u218F\u221E\u2234\u2235\u2300-\u2307\u230C-\u231F\u2324-\u2328\u232B\u237D-\u239A\u23BE-\u23CD\u23CF\u23D1-\u23DB\u23E2-\u2422\u2424-\u24FF\u25A0-\u2619\u2620-\u2767\u2776-\u2793\u2B12-\u2B2F\u2B50-\u2B59\u2BB8-\u2BEB\u3000-\u303F\u30A0-\u30FF\uE000-\uF8FF\uFE30-\uFE6F\uFF00-\uFFEF\uFFFC\uFFFD]|[\uDB80-\uDBFF][\uDC00-\uDFFF]/;

const PUNCTUATION = '!#$%&()*+,-./:;<=>?@[\\]^_`{|}~¢£¥¦¬¯–—‘’“”…⋯‧₩、。〈〉《》「」『』【】〔〕〖〗！（），－．：；＜＞？［］＿｛｜｝｟｠｡｢｣';
/** The vertical form of each character of `PUNCTUATION`. */
const VERTICAL_PUNCTUATION = '︕＃＄％＆︵︶＊＋︐︲・／︓︔︿＝﹀︖＠﹇＼﹈＾︳｀︷―︸～￠￡￥￤￢￣︲︱﹃﹄﹁﹂︙︙・￦︑︒︿﹀︽︾﹁﹂﹃﹄︻︼︹︺︗︘︕︵︶︐︲・︓︔︿﹀︖﹇﹈︳︷―︸︵︶︒﹁﹂';

const VERTICAL_FORMS = new Map(
  Array.from(PUNCTUATION).map((character, i) => [character, Array.from(VERTICAL_PUNCTUATION)[i]])
);

/** Whether `text` has a character of a script that is also written vertically. */
export function canWriteVertically(text: string): boolean {
  return Array.from(text).some(character => UPRIGHT_REGEXP.test(character));
}

/**
 * Labels have one character for each grapheme, and some characters stand for a grapheme of another font
 * (see `encodeFontCharacter`): `decode` gives the grapheme, and `encode` a character for a grapheme in
 * the font of another character.
 */
export type TextCodec = {
  decode: (character: string) => string;
  encode: (grapheme: string, character: string) => string;
};
const PLAIN_TEXT: TextCodec = {decode: character => character, encode: grapheme => grapheme};

/** Whether a character next to punctuation lets it take its vertical form. */
function allowsVerticalForm(character: string | undefined): boolean {
  return (
    character === undefined ||
    UPRIGHT_REGEXP.test(character) ||
    NEUTRAL_REGEXP.test(character) ||
    VERTICAL_FORMS.has(character)
  );
}

/**
 * The characters that draw a label's lines (`text` broken by '\n') vertically, one line after the
 * other: punctuation takes its vertical form, unless it is next to a Latin letter, say.
 */
export function getVerticalText(text: string, codec: TextCodec = PLAIN_TEXT): string {
  const characters = Array.from(text.replaceAll('\n', ''));
  const graphemes = characters.map(codec.decode);
  return getVerticalForms(graphemes)
    .map((form, i) => (form === graphemes[i] ? characters[i] : codec.encode(form, characters[i])))
    .join('');
}

/** The graphemes of a line, with the vertical forms of the punctuation. */
function getVerticalForms(graphemes: string[]): string[] {
  return graphemes.map((grapheme, i) => {
    const form = VERTICAL_FORMS.get(grapheme);
    return form && allowsVerticalForm(graphemes[i - 1]) && allowsVerticalForm(graphemes[i + 1])
      ? form
      : grapheme;
  });
}

/** Whether a character of a vertical label is turned with the line: spaces and Arabic letters. */
function isTurned(character: string): boolean {
  return /[\s\p{sc=Arab}]/u.test(character);
}

/** MapLibre draws the center of a character 10 of the 24 units of its em below the top of the em. */
const EM_CENTER = 10 / 24;

/** Letters and digits that stay upright in text along a line: a number, or a short code as 'A1'. */
const UPRIGHT_RUN_REGEXP = /^(?=.*\p{Nd})[\p{Nd}\p{P}\p{S}]+$|^[\p{Lu}\p{Nd}]{1,3}$/u;

/** Text that is written down along a steep line of the map, in ems. */
export type VerticalLine = {
  length: number;
  /**
   * For each character: `offset`, from the start of the text to its place on the line; `shift`, from
   * there to its center, in the direction of the line at that place; and whether it stays upright.
   */
  glyphs: {offset: number; shift: number; isUpright: boolean}[];
};

/**
 * Lays out `text`, one line, to be written down along a line of the map, as MapLibre GL JS's
 * `determineLineVerticals` and `shapeLines`. Words of other scripts run along the line. The
 * characters of the label do not change with the view: punctuation has the place of its vertical
 * form, and runs along the line, where a bracket or a dash looks like that form.
 */
export function getVerticalLine(
  text: string,
  measure: (character: string) => number,
  letterSpacing: number,
  {decode}: TextCodec = PLAIN_TEXT
): VerticalLine {
  const labelCharacters = Array.from(text);
  const characters = labelCharacters.map(decode);
  const count = characters.length;
  const forms = getVerticalForms(characters);
  const isUpright = forms.map(form => UPRIGHT_REGEXP.test(form));
  for (let start = 0, end = 0; start < count; start = end + 1) {
    end = start;
    while (end < count && !isUpright[end] && !/\s/.test(characters[end])) {
      end++;
    }
    if (UPRIGHT_RUN_REGEXP.test(characters.slice(start, end).join(''))) {
      for (let i = start; i < end; i++) {
        isUpright[i] = /[\p{Nd}\p{Lu}]/u.test(characters[i]) && !isTurned(characters[i]);
      }
    }
  }
  const glyphs: VerticalLine['glyphs'] = [];
  let y = 0;
  characters.forEach((character, i) => {
    const isForm =
      forms[i] !== character ||
      (!isUpright[i] &&
        VERTICAL_FORMS.has(character) &&
        (isUpright[i - 1] ?? true) &&
        (isUpright[i + 1] ?? true));
    const isEm = isUpright[i] || isForm;
    const width = isForm ? 1 : measure(labelCharacters[i]);
    glyphs.push({
      offset: y + width / 2,
      shift: isEm ? EM_CENTER - width / 2 : 0,
      isUpright: isEm && !isForm
    });
    y += (isEm ? 1 : width) + letterSpacing;
  });
  if (glyphs[count - 1]?.isUpright) {
    // MapLibre centers the text with the advance of its last character, and not with its em.
    const shift = (1 - measure(labelCharacters[count - 1])) / 2;
    glyphs.forEach(glyph => {
      glyph.offset += shift;
    });
  }
  return {length: Math.max(0, y - letterSpacing), glyphs};
}

/** A vertical label, in ems: its lines run down, the first one on the right. */
export type VerticalLayout = {
  width: number;
  height: number;
  /**
   * For each character of `getVerticalText`, its center from the top right corner of the label (x
   * to the right, y down), and its angle in degrees, counter-clockwise.
   */
  glyphs: {x: number; y: number; angle: number}[];
};

/**
 * Lays out the lines of `text` (broken by '\n') vertically: each line starts at the top, and each
 * character takes an em, except spaces and Arabic letters, which are turned.
 */
export function getVerticalLayout(
  text: string,
  measure: (character: string) => number,
  letterSpacing: number,
  lineHeight: number,
  {decode}: TextCodec = PLAIN_TEXT
): VerticalLayout {
  const glyphs: VerticalLayout['glyphs'] = [];
  const lines = text.split('\n');
  let height = 0;
  lines.forEach((line, index) => {
    const x = -(index + 0.5) * lineHeight;
    let y = 0;
    for (const character of line) {
      const turned = isTurned(decode(character));
      const advance = turned ? measure(character) : 1;
      glyphs.push({x, y: y + (turned ? advance / 2 : EM_CENTER), angle: turned ? -90 : 0});
      y += advance + letterSpacing;
    }
    if (y) {
      height = Math.max(height, y - letterSpacing);
    }
  });
  return {width: lines.length * lineHeight, height, glyphs};
}
