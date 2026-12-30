// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// deck.gl-community
// SPDX-License-Identifier: MIT AND BSD-3-Clause
// Copyright (c) vis.gl contributors
// Copyright (c) 2023, MapLibre contributors

// The sections of a `["format", ...]` value of `text-field`. The line heights and the vertical
// alignment follow `shapeLines` and `align` of MapLibre GL JS 6.13, src/symbol/shaping.ts.
import type {ParagraphLayout} from './label-text-layer';
import {IMAGE_CHARACTER, type TextImage} from './text-images';
import {transformText} from './text-layout';

/** The style of the characters of a label, one entry per code point of its text. */
export type TextSections = {
  /** `font-scale`: the size of each character, in shares of the text size. 0 for an image. */
  scales: number[];
  /** `text-color` as `[r, g, b, a]` as the label's color, or null for the color of the label. */
  colors: (number[] | null)[];
  /** `text-font` as the name of a font stack, or null for the font of the label. */
  fonts: (string | null)[];
  /** `vertical-align` within the line: 0 for `top`, 0.5 for `center`, 1 for `bottom`. */
  alignments: number[];
  /** The images among the characters, null for a character of a font. Only for text with images. */
  images?: (TextImage | null)[];
  /** Whether MapLibre lays the lines out about their middle, whatever the anchor (see below). */
  isCentered?: boolean;
};

/** Formatted text before it is wrapped, in logical order. */
export type FormattedText = {text: string; sections: TextSections | null};

/** A section of the `Formatted` value of the style specification. */
type FormattedSection = {
  text: string;
  scale: number | null;
  fontStack?: string | null;
  textColor: {rgb?: number[]; r: number; g: number; b: number; a: number} | null;
  verticalAlign?: string | null;
  /** The image that the section draws in place of text. */
  image?: {name: string} | null;
};

const ALIGNMENTS = new Map([
  ['top', 0],
  ['center', 0.5]
]);

/** MapLibre's `SHAPING_DEFAULT_OFFSET`, in ems: from the middle of a line up to its em box. */
const SHAPING_OFFSET = 17 / 24;

/**
 * MapLibre draws an image in text one CSS pixel to the right of its place in the line, and three
 * below it: the borders of the images and of the glyphs in its atlases.
 */
const IMAGE_OFFSET_X = 1;
const IMAGE_OFFSET_Y = 3;

/** The advance of a character without a glyph, as `TextLayer` lays it out. */
const MISSING_CHARACTER_WIDTH = 32;

/** The halves of a character. Two halves would join where a missing image between them is removed. */
const LONE_SURROGATES = /\p{Surrogate}/gu;

/** Characters past the Latin letters, which may join the characters next to them. */
const JOINING_CHARACTER = /[^\u0000-\u02ff]/;

let graphemeSegmenter: Intl.Segmenter | null | undefined;

/** The index of the first code point of the grapheme cluster of each code point of `characters`. */
function getClusterStarts(characters: string[]): number[] {
  const starts = characters.map((_, index) => index);
  if (!characters.some(character => JOINING_CHARACTER.test(character))) {
    return starts;
  }
  if (graphemeSegmenter === undefined) {
    graphemeSegmenter = Intl.Segmenter
      ? new Intl.Segmenter(undefined, {granularity: 'grapheme'})
      : null;
  }
  if (!graphemeSegmenter) {
    return starts;
  }
  let index = 0;
  for (const {segment} of graphemeSegmenter.segment(characters.join(''))) {
    const start = index;
    for (const _ of segment) {
      starts[index++] = start;
    }
  }
  return starts;
}

/** Whether a `text-field` value may give formatted text: it has a `format` expression. */
export function hasFormatExpression(textField: unknown): boolean {
  return (
    Boolean(textField) &&
    typeof textField === 'object' &&
    JSON.stringify(textField).includes('["format"')
  );
}

/** The text of an evaluated `text-field` without its images. Null when the value has no sections. */
export function getSectionsText(value: unknown, transform: unknown): string | null {
  const formatted = (value as {sections?: FormattedSection[]} | null)?.sections;
  return Array.isArray(formatted)
    ? formatted.map(({text}) => transformText(text || '', transform)).join('')
    : null;
}

/**
 * The text of an evaluated `text-field`, with `text-transform` applied to each section as MapLibre
 * does, and the style of its characters: null sections when none has a style of its own. Null when
 * the value has no sections. An image is one character, `IMAGE_CHARACTER`: `getImage` gives its size.
 */
export function getFormattedText(
  value: unknown,
  transform: unknown,
  toColor: (color: any) => number[],
  getImage?: (name: string) => TextImage
): FormattedText | null {
  const formatted = (value as {sections?: FormattedSection[]} | null)?.sections;
  if (!Array.isArray(formatted)) {
    return null;
  }
  if (
    !formatted.some(
      ({scale, textColor, fontStack, image}) =>
        textColor || fontStack || (scale || 1) !== 1 || (image && getImage)
    )
  ) {
    const text = getSectionsText(value, transform)!;
    // `TextLayer` gives an empty line no room. The layout of sections does.
    if (!/^\s*\n|\n\s*\n/.test(text)) {
      return {text: text.trim(), sections: null};
    }
  }
  const characters: string[] = [];
  const sections: TextSections = {scales: [], colors: [], fonts: [], alignments: []};
  const images: TextImage[] = [];
  for (const {text, scale, textColor, fontStack, verticalAlign, image} of formatted) {
    const alignment = ALIGNMENTS.get(verticalAlign || 'bottom') ?? 1;
    if (image && getImage) {
      // Its character draws no glyph: a scale of 0 takes no room.
      images[characters.length] = getImage(image.name);
      characters.push(IMAGE_CHARACTER);
      sections.scales.push(0);
      sections.colors.push(null);
      sections.fonts.push(null);
      sections.alignments.push(alignment);
      continue;
    }
    // As in MapLibre, a size of 0 is the default, as an infinite one is here: it has no layout. A
    // negative size has no meaning: it takes no room.
    const size = Number.isFinite(scale) ? scale || 1 : 1;
    const color = textColor ? toColor(textColor) : null;
    const sectionText = transformText(text || '', transform);
    for (const character of getImage
      ? sectionText.replace(LONE_SURROGATES, '\ufffd')
      : sectionText) {
      characters.push(character);
      sections.scales.push(size > 0 ? size : 0);
      sections.colors.push(color);
      sections.fonts.push(fontStack || null);
      sections.alignments.push(alignment);
    }
  }
  // As in MapLibre, a cluster, such as a letter and its accent, has the style of its first
  // character. The lines are trimmed when they are laid out: an empty first line takes room.
  const starts = getClusterStarts(characters);
  if (images.length) {
    sections.images = images;
    // An accent after an image is a part of the image, which has no glyph.
    const isKept = (_: unknown, i: number) => starts[i] === i || !images[starts[i]];
    return {
      text: characters.filter(isKept).join(''),
      sections: reorderTextSections(sections, starts.filter(isKept))
    };
  }
  const text = characters.join('');
  return {
    text: text.trim() ? text : '',
    sections: reorderTextSections(sections, starts)
  };
}

/** The sections of a laid out label, whose characters come from `sources` (-1: a line break). */
export function reorderTextSections(sections: TextSections, sources: number[]): TextSections {
  const {images} = sections;
  return {
    scales: sources.map(source => sections.scales[source] ?? 1),
    colors: sources.map(source => sections.colors[source] ?? null),
    fonts: sources.map(source => sections.fonts[source] ?? null),
    alignments: sources.map(source => sections.alignments[source] ?? 1),
    ...(images && {images: sources.map(source => images[source] ?? null)})
  };
}

/**
 * The advance of character `index` of a label, in ems, without the letter spacing: that of its
 * glyph, `advance`, at its size, or the width of the image that the character stands for.
 */
export function getSectionAdvance(
  sections: TextSections | null,
  index: number,
  advance: number
): number {
  return sections
    ? (sections.images?.[index]?.width ?? advance * (sections.scales[index] ?? 1))
    : advance;
}

/** The size of a line of a label, in ems. */
type LineSize = {
  /** The largest `font-scale`: 1 for an image, 0 for a line without characters. */
  scale: number;
  /** The height of the largest em box, or of an image that is higher. */
  content: number;
};

/** The size of each line of a label. */
function getLineSizes(
  characters: string[],
  scales: number[],
  images?: (TextImage | null)[]
): LineSize[] {
  const lines: LineSize[] = [{scale: 0, content: 0}];
  characters.forEach((character, i) => {
    if (character === '\n') {
      lines.push({scale: 0, content: 0});
      return;
    }
    const line = lines[lines.length - 1];
    const image = images?.[i];
    line.scale = Math.max(line.scale, image ? 1 : scales[i]);
    line.content = Math.max(line.content, line.scale, image ? image.height : 0);
  });
  return lines;
}

/**
 * The height of a line, where an unscaled line has `lineHeight` and an em is `em` long. As in
 * MapLibre, a line is as high as its largest section, and an empty line as an unscaled one. An image
 * that is higher than an em of the largest section adds the difference.
 */
function getSizedLineHeight({scale, content}: LineSize, lineHeight: number, em: number): number {
  return (scale || 1) * lineHeight + (content - scale) * em;
}

/** The height of a label with sections, in ems, at `lineHeight` ems per unscaled line. */
export function getSectionsHeight(
  text: string,
  scales: number[],
  lineHeight: number,
  images?: (TextImage | null)[]
): number {
  let height = 0;
  for (const line of getLineSizes(Array.from(text), scales, images)) {
    height += getSizedLineHeight(line, lineHeight, 1);
  }
  return height;
}

/**
 * Lays out a label whose characters have sizes of their own, in font atlas pixels, as
 * `TextLayer`'s `transformParagraph` does for characters of one size.
 */
export function layOutTextSections(
  text: string,
  sections: TextSections,
  options: {
    mapping: Record<string, {advance: number; anchorX: number} | undefined>;
    /** From the middle of a line to its baseline, and the em, in atlas pixels. */
    baselineOffset: number;
    fontSize: number;
    /** The height of an unscaled line, in atlas pixels. */
    lineHeight: number;
    /** The position of the text anchor across the height of the label: 0 at its top, 1 at its bottom. */
    anchor: number;
  }
): ParagraphLayout {
  const {mapping, baselineOffset, fontSize, lineHeight} = options;
  // MapLibre shapes text with variable anchors once, about its middle, and then moves its box.
  const anchor = sections.isCentered ? 0.5 : options.anchor;
  const characters = Array.from(text);
  const lines = getLineSizes(characters, sections.scales, sections.images);
  const height = lines.reduce(
    (sum, line) => sum + getSizedLineHeight(line, lineHeight, fontSize),
    0
  );
  // As MapLibre's `align`: when the highest line has the default height, the em boxes are centered
  // in the lines, and the anchor counts every line as that high. Else they start at the top of
  // their lines, and the anchor counts the lines as high as they are, as the label's box does.
  const isDefaultHeight = lines.reduce((max, {content}) => Math.max(max, content), 0) === 1;
  const offset = isDefaultHeight
    ? lineHeight / 2 - SHAPING_OFFSET * fontSize - anchor * (lines.length * lineHeight - height)
    : 0;
  const ascent = baselineOffset + SHAPING_OFFSET * fontSize;
  const layout: ParagraphLayout = {
    // A line break keeps 0: it draws nothing.
    x: new Array(characters.length).fill(0),
    y: new Array(characters.length).fill(0),
    rowWidth: new Array(characters.length).fill(0),
    size: [0, height]
  };
  let top = 0;
  let start = 0;
  for (const line of lines) {
    let x = 0;
    let end = start;
    for (; end < characters.length && characters[end] !== '\n'; end++) {
      const image = sections.images?.[end];
      if (image) {
        // The middle of the image.
        layout.x[end] = x + (image.width / 2 + IMAGE_OFFSET_X * image.pixel) * fontSize;
        layout.y[end] =
          top +
          offset +
          ((line.content - image.height) * sections.alignments[end] +
            image.height / 2 +
            IMAGE_OFFSET_Y * image.pixel) *
            fontSize;
        x += image.width * fontSize;
        continue;
      }
      const scale = sections.scales[end];
      const frame = mapping[characters[end]];
      layout.x[end] = x + (frame ? frame.anchorX * scale : 0);
      layout.y[end] =
        top +
        offset +
        (line.content - scale) * fontSize * sections.alignments[end] +
        ascent * scale;
      x += (frame ? frame.advance : MISSING_CHARACTER_WIDTH) * scale;
    }
    layout.rowWidth.fill(x, start, end);
    layout.size[0] = Math.max(layout.size[0], x);
    top += getSizedLineHeight(line, lineHeight, fontSize);
    start = end + 1;
  }
  return layout;
}
