// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// The images of a `["format", ["image", ...]]` value of `text-field`. As in MapLibre GL JS 6.13, an
// image is one character of the text: it has a width, it can end a line, and it moves with the text.
// `text-sections.ts` lays it out, and `text-image-layer.ts` draws it.
import {
  resolveSpriteIcon,
  warnMissingIcon,
  type ResolvedSpriteIcon,
  type SpriteAtlas
} from './sprite';
import type {StyledTextLayout} from './text-layout';

/**
 * The character that stands for an image while a label is laid out. As in MapLibre, it is a private
 * character, which reads from left to right. The text of a tile can have the same character: only
 * `TextSections.images` tells which characters are images.
 */
export const IMAGE_CHARACTER = '\ue000';

/**
 * The character that the font atlas gets for an image. No font has a glyph for it. A font can have
 * one for `IMAGE_CHARACTER`.
 */
export const DRAWN_IMAGE_CHARACTER = '\uffff';

/** The least text size, in pixels, at which a label can be visible. */
export const MIN_TEXT_SIZE = 1 / 128;

/** An image in the text of a label. */
export type TextImage = {
  /** The image in its sprite, or null when no sprite has it. */
  icon: ResolvedSpriteIcon | null;
  /** The size of the image, in ems of the text size: 0 when no sprite has it, or without text size. */
  width: number;
  height: number;
  /** One CSS pixel of the image, in ems of the text size. */
  pixel: number;
};

/**
 * The image `name` of the sprites, for text that is laid out at `textSize` pixels. The image has its
 * own size at this text size. A missing image has no size, and a warning tells its name.
 */
export function getTextImage(
  name: string,
  atlases: readonly SpriteAtlas[] | null | undefined,
  textSize: number
): TextImage {
  const icon = resolveSpriteIcon(atlases || undefined, name);
  if (!icon) {
    warnMissingIcon(name, 'text-field image');
    return {icon: null, width: 0, height: 0, pixel: 0};
  }
  const {width, height, pixelRatio} = icon.entry;
  const pixel = textSize >= MIN_TEXT_SIZE ? 1 / textSize : 0;
  return {
    icon,
    width: (width / pixelRatio) * pixel,
    height: (height / pixelRatio) * pixel,
    pixel
  };
}

/** Whether a `text-field` value can have images: it has an `image` expression in a `format`. */
export function hasImageExpression(textField: unknown): boolean {
  if (!textField || typeof textField !== 'object') {
    return false;
  }
  const json = JSON.stringify(textField);
  return json.includes('["format"') && json.includes('["image"');
}

/**
 * A laid out text as the font atlas gets it, without its missing images. As in MapLibre, a line can
 * end after a missing image, but the image takes no room, and no letter spacing. The result is empty
 * when nothing of the text is visible, so that the label takes no place.
 */
export function replaceImageCharacters(
  {graphemes, sources}: StyledTextLayout,
  images: (TextImage | null)[]
): StyledTextLayout {
  const layout: StyledTextLayout = {graphemes: [], sources: []};
  sources.forEach((source, i) => {
    const image = images[source];
    if (image?.icon !== null) {
      layout.graphemes.push(image ? DRAWN_IMAGE_CHARACTER : graphemes[i]);
      layout.sources.push(source);
    }
  });
  return layout.graphemes.some(grapheme => grapheme.trim())
    ? layout
    : {graphemes: [], sources: []};
}

const spriteRevisions = new WeakMap<readonly SpriteAtlas[], number>();
let lastSpriteRevision = 0;

/** A number for each list of loaded sprites: 0 while they load, and -1 without a list. */
export function getSpriteRevision(atlases: readonly SpriteAtlas[] | null | undefined): number {
  if (!atlases) {
    return atlases === null ? 0 : -1;
  }
  let revision = spriteRevisions.get(atlases);
  if (revision === undefined) {
    revision = ++lastSpriteRevision;
    spriteRevisions.set(atlases, revision);
  }
  return revision;
}
