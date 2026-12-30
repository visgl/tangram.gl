// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// deck.gl-community
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {log} from '@deck.gl/core';
import {
  NO_PATTERN_FADES,
  NO_PATTERN_FRAME,
  type PackedPatternFades,
  type PatternFrame,
  packPatternFrame
} from './pattern-frame';
import {getCompiledStyleProperty, type StyleFeature} from './style-expression';
import {
  type ResolvedSpriteIcon,
  type SpriteAtlas,
  type SpriteIconMappingEntry,
  getSpriteImageNames,
  resolveSpriteIcon
} from './sprite';

type StyleLayerLike = {
  paint?: Record<string, unknown>;
  layout?: Record<string, unknown>;
};

/** The features of a patterned fill whose images come from one sprite. */
export type FillPatternGroup = {
  atlas: SpriteAtlas;
  /** The atlas's index in the style's sprite list, unique per group. */
  atlasIndex: number;
  features: any[];
  /** The image name in the atlas's mapping, for every feature or per feature. */
  getFillPattern: string | ((feature: StyleFeature) => string);
  /** The image's pixel ratio, device pixels per CSS pixel, for every feature or per feature. */
  getPixelRatio: number | ((feature: StyleFeature) => number);
  /** The names of the group's images, sorted. */
  names: string[];
  /**
   * Whether the images are distance fields (`sdf: true` in the sprite index), which `fill-color`
   * colors: only for `fill-pattern`, as in MapLibre GL JS. A layer should not mix such images with
   * others. Where it does, all images are drawn as the first one: here the first image of the group
   * at this zoom, and in MapLibre GL JS, which warns about it, the first one that the tile requests.
   */
  sdf: boolean;
  /** The group's pattern atlas, made on first use and released with the group. */
  patternAtlas?: PatternAtlas;
  /**
   * The "from" images of the cross-fade (see `pattern-crossfade.ts`), for every feature or per
   * feature: evaluated one integer zoom below (`zoomIn`) and above (`zoomOut`) the image of
   * `getFillPattern`. A feature whose "from" image is in another sprite, or in none, takes its
   * "to" image. `names` includes them.
   */
  getFillPatternFade: PatternFadeAccessors;
  /** Whether the style can give a feature another image at another zoom. */
  isZoomDependent: boolean;
};

/** The "from" images of a group's cross-fade (see `FillPatternGroup.getFillPatternFade`). */
export type PatternFadeAccessors = {
  /** The image a view that zoomed in fades from. */
  zoomIn: string | ((feature: StyleFeature) => string);
  /** The image a view that zoomed out fades from. */
  zoomOut: string | ((feature: StyleFeature) => string);
  /**
   * The "to" image's pixel ratio over each "from" image's, `[zoomIn, zoomOut]`: the size of a
   * "from" image relative to the "to" image's scale.
   */
  scales: [number, number] | ((feature: StyleFeature) => [number, number]);
};

/** The three images of a feature: the "to" image and the "from" images of the cross-fade. */
type ResolvedFadeIcons = {
  to: ResolvedSpriteIcon;
  zoomIn: ResolvedSpriteIcon;
  zoomOut: ResolvedSpriteIcon;
};

/** The "from" icon, or the "to" icon where the "from" icon is missing or in another sprite. */
function getIconInSameAtlas(icon: ResolvedSpriteIcon | null, to: ResolvedSpriteIcon): ResolvedSpriteIcon {
  return icon && icon.atlas === to.atlas ? icon : to;
}

function getFadeScales({to, zoomIn, zoomOut}: ResolvedFadeIcons): [number, number] {
  return [
    to.entry.pixelRatio / zoomIn.entry.pixelRatio,
    to.entry.pixelRatio / zoomOut.entry.pixelRatio
  ];
}

const warnedMissingPatterns = new Set<string>();

function warnMissingPattern(propertyName: string, name: string): void {
  const key = `${propertyName}:${name}`;
  if (!warnedMissingPatterns.has(key)) {
    warnedMissingPatterns.add(key);
    log.warn(`[BasemapLayer] ${propertyName} "${name}" is not in the style's sprite; skipped`)();
  }
}

/** The feature that a copy with other coordinates was made from. */
const patternFeatureSources = new WeakMap<StyleFeature, StyleFeature>();

/**
 * Records that `copy` draws the feature `source` with other coordinates and the same properties,
 * as an extrusion above the ground does. The accessors of the feature's pattern group then give
 * the copy the images of `source`, without a new evaluation of the pattern.
 */
export function setPatternFeatureSource(copy: StyleFeature, source: StyleFeature): void {
  patternFeatureSources.set(copy, source);
}

/** The latest groups per tile content and style layer, reused while their inputs are unchanged. */
const patternGroupCache = new WeakMap<
  any[],
  WeakMap<StyleLayerLike, {key: unknown[]; groups: FillPatternGroup[]}>
>();

/**
 * Splits a patterned fill's features by the sprite their `fill-pattern` image is in. Features
 * whose image is in no loaded sprite draw nothing, as in MapLibre GL JS. But a `fill-pattern` or a
 * `fill-extrusion-pattern` that depends only on the zoom then draws the image of the zoom above.
 * `fill-pattern` is evaluated at the integer zoom, as the style spec does for cross-faded properties.
 *
 * Returns no groups while the sprites load (`null`) or when the layer has no `fill-pattern`. A
 * pattern that does not depend on feature data keeps the tile's feature array, so deck.gl does not
 * re-tessellate the features at a new zoom step; per-feature groups are cached per tile, style
 * layer, sprite list and zoom. `propertyName` is `line-pattern` for a patterned line, which is
 * grouped the same way, `background-pattern` for a patterned background, whose features are the
 * polygons that cover the map, and `fill-extrusion-pattern` for patterned extrusions.
 */
export function getFillPatternGroups(
  features: any[],
  styleLayer: StyleLayerLike,
  zoom: number,
  spriteAtlases: SpriteAtlas[] | null | undefined,
  propertyName:
    | 'fill-pattern'
    | 'line-pattern'
    | 'background-pattern'
    | 'fill-extrusion-pattern' = 'fill-pattern'
): FillPatternGroup[] {
  const property = getCompiledStyleProperty(styleLayer, propertyName);
  if (!property || !spriteAtlases?.length) {
    return [];
  }
  const patternZoom = Math.floor(zoom);
  const imageNames = getSpriteImageNames(spriteAtlases);
  const isSdf = ({entry}: ResolvedSpriteIcon) => propertyName === 'fill-pattern' && entry.mask;
  const getNameAt = (evaluationZoom: number, feature?: StyleFeature): string =>
    String(property.evaluate(evaluationZoom, feature, imageNames) ?? '');
  const resolveName = (name: string): ResolvedSpriteIcon | null => {
    if (!name) {
      return null;
    }
    const icon = resolveSpriteIcon(spriteAtlases, name);
    if (!icon) {
      warnMissingPattern(propertyName, name);
    }
    return icon;
  };
  // MapLibre GL JS draws fills and extrusions with the images of their tile's atlas, which its
  // worker fills without a zoom history: a pattern that depends only on the zoom adds the images of
  // the tile's zoom and the zoom above. Where it finds one of the two images of the cross-fade, it
  // draws this image in place of the other. A data-driven pattern adds the images of all three
  // zooms, and `background-pattern` reads the map's atlas of every image.
  // After a zoom in, MapLibre GL JS fades from the image of the zoom below, which is not in this
  // atlas. So if the "to" image is missing, it draws nothing. Here, the image of the zoom above
  // draws in its place in all views: the picture does not depend on the zooms before.
  const usesImageAbove =
    (propertyName === 'fill-pattern' || propertyName === 'fill-extrusion-pattern') &&
    !property.isFeatureDependent;
  // The "to" image at the integer zoom, and the "from" images one zoom below and above it, as
  // MapLibre GL JS evaluates cross-faded properties.
  const resolve = (feature?: StyleFeature): ResolvedFadeIcons | null => {
    const toName = getNameAt(patternZoom, feature);
    const to = resolveName(toName);
    if (!property.isZoomDependent) {
      return to && {to, zoomIn: to, zoomOut: to};
    }
    if (!to) {
      // A name that no sprite has: the image of the zoom above. No name: nothing.
      const above = toName && usesImageAbove ? resolveName(getNameAt(patternZoom + 1, feature)) : null;
      return above && {to: above, zoomIn: above, zoomOut: above};
    }
    const zoomIn = getIconInSameAtlas(resolveName(getNameAt(patternZoom - 1, feature)), to);
    const zoomOut = getIconInSameAtlas(resolveName(getNameAt(patternZoom + 1, feature)), to);
    // Zooming in, the "from" image must be one that MapLibre GL JS finds in the tile's atlas.
    const fromBelowDrawn = !usesImageAbove || zoomIn.name === zoomOut.name;
    return {to, zoomIn: fromBelowDrawn ? zoomIn : to, zoomOut};
  };

  if (!property.isFeatureDependent) {
    const icons = resolve();
    if (!icons) {
      return [];
    }
    const {to: icon, zoomIn, zoomOut} = icons;
    return [
      {
        atlas: icon.atlas,
        atlasIndex: spriteAtlases.indexOf(icon.atlas),
        features,
        getFillPattern: icon.name,
        getPixelRatio: icon.entry.pixelRatio,
        names: [...new Set([icon.name, zoomIn.name, zoomOut.name])].sort(),
        sdf: isSdf(icon),
        getFillPatternFade: {
          zoomIn: zoomIn.name,
          zoomOut: zoomOut.name,
          scales: getFadeScales(icons)
        },
        isZoomDependent: property.isZoomDependent
      }
    ];
  }

  // The compiled property is another object when the style layer has a new pattern value.
  const key = [spriteAtlases, property.isZoomDependent ? patternZoom : null, property];
  let byStyleLayer = patternGroupCache.get(features);
  if (!byStyleLayer) {
    byStyleLayer = new WeakMap();
    patternGroupCache.set(features, byStyleLayer);
  }
  const cached = byStyleLayer.get(styleLayer);
  if (cached && cached.key.every((entry, index) => entry === key[index])) {
    return cached.groups;
  }

  const icons = new Map<StyleFeature, ResolvedFadeIcons>();
  // Extrusions above the ground draw copies of the features, with the same properties (see
  // `setPatternFeatureSource`). A copy without a recorded source is evaluated once.
  const copyIcons = new WeakMap<StyleFeature, ResolvedFadeIcons>();
  const getIcons = (feature: StyleFeature): ResolvedFadeIcons => {
    let resolved = icons.get(feature) ?? copyIcons.get(feature);
    if (!resolved) {
      const source = patternFeatureSources.get(feature);
      resolved = (source && icons.get(source)) ?? resolve(feature)!;
      copyIcons.set(feature, resolved);
    }
    return resolved;
  };
  const groups = new Map<SpriteAtlas, FillPatternGroup>();
  const pixelRatios = new Map<SpriteAtlas, Set<number>>();
  for (const feature of features) {
    const resolved = resolve(feature);
    if (!resolved) {
      continue;
    }
    const icon = resolved.to;
    icons.set(feature, resolved);
    let group = groups.get(icon.atlas);
    if (!group) {
      group = {
        atlas: icon.atlas,
        atlasIndex: spriteAtlases.indexOf(icon.atlas),
        features: [],
        getFillPattern: feature => getIcons(feature).to.name,
        getPixelRatio: feature => getIcons(feature).to.entry.pixelRatio,
        names: [],
        sdf: isSdf(icon),
        getFillPatternFade: {
          zoomIn: feature => getIcons(feature).zoomIn.name,
          zoomOut: feature => getIcons(feature).zoomOut.name,
          scales: feature => getFadeScales(getIcons(feature))
        },
        isZoomDependent: property.isZoomDependent
      };
      groups.set(icon.atlas, group);
      pixelRatios.set(icon.atlas, new Set());
    }
    group.features.push(feature);
    group.names.push(icon.name, resolved.zoomIn.name, resolved.zoomOut.name);
    const ratios = pixelRatios.get(icon.atlas)!;
    ratios.add(icon.entry.pixelRatio);
    ratios.add(resolved.zoomIn.entry.pixelRatio);
    ratios.add(resolved.zoomOut.entry.pixelRatio);
  }
  const result = [...groups.values()];
  for (const group of result) {
    group.names = [...new Set(group.names)].sort();
  }
  // A constant pixel ratio, as a sprite normally has, keeps the pattern scale a constant, and
  // the cross-fade's scales 1.
  for (const group of result) {
    const ratios = pixelRatios.get(group.atlas)!;
    if (ratios.size === 1) {
      group.getPixelRatio = [...ratios][0];
      group.getFillPatternFade.scales = [1, 1];
    }
  }
  byStyleLayer.set(styleLayer, {key, groups: result});
  return result;
}

// luma.gl's WebGPU sampler leaves `mipmapFilter: 'none'` out, which samples the nearest mipmap
// level: the level of detail is clamped to the full-size image instead.
const PATTERN_TEXTURE_PARAMETERS = {mipmapFilter: 'none', lodMaxClamp: 0} as const;

type PatternAtlas = {
  image: SpriteAtlas['image'] | OffscreenCanvas | HTMLCanvasElement | ImageData;
  mapping: Record<string, SpriteIconMappingEntry>;
};

/**
 * The most images of a pattern atlas kept per sprite: a pattern's image and the two images it
 * cross-fades from (see `getFillPatternGroups`).
 */
const MAX_CACHED_PATTERN_IMAGES = 3;

/**
 * Pattern atlases of one pattern's images per sprite, by their names. A sprite has a fixed set of
 * images, and a style few zoom steps per pattern, so this holds a few small canvases per pattern
 * a style draws, for as long as the sprite is loaded. Atlases of more images, and atlases of
 * several images that a data-driven pattern picks per feature, depend on a tile's features and
 * are kept on their group instead (see `getGroupPatternAtlas`), so they are released with the
 * tile.
 */
const patternAtlasCache = new WeakMap<SpriteAtlas, Map<string, PatternAtlas>>();

function createCanvas(width: number, height: number): OffscreenCanvas | HTMLCanvasElement | null {
  if (typeof OffscreenCanvas !== 'undefined') {
    return new OffscreenCanvas(width, height);
  }
  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas;
  }
  return null;
}

/**
 * An atlas of the named sprite images for a pattern, each with a 1 pixel border copied from its
 * opposite edge, as MapLibre GL JS pads its pattern atlas. A sprite packs its images edge to edge,
 * so a linear filter at an image's edge would blend in the next image and draw a seam between the
 * repeats; with the border, it blends in the image's own wrapped pixels. The atlas holds only
 * these images, so each fill uploads a small texture instead of the whole sprite. Where the
 * sprite image is a URL, or no canvas is available, it returns the sprite itself.
 */
export function getPatternAtlas(atlas: SpriteAtlas, names: string[]): PatternAtlas {
  if (names.length === 0 || names.length > MAX_CACHED_PATTERN_IMAGES) {
    return createPatternAtlas(atlas, names);
  }
  let byNames = patternAtlasCache.get(atlas);
  if (!byNames) {
    byNames = new Map();
    patternAtlasCache.set(atlas, byNames);
  }
  const key = JSON.stringify(names);
  let result = byNames.get(key);
  if (!result) {
    result = createPatternAtlas(atlas, names);
    byNames.set(key, result);
  }
  return result;
}

/**
 * The pattern atlas of a group, made on first use and kept on the group. The images of a pattern
 * that does not depend on feature data are the same in every tile at a zoom step, and one image
 * is one of the sprite's: those atlases are shared through `getPatternAtlas`. A data-driven
 * pattern can pick a different set of images in each tile, so its atlas of several images
 * is the group's own and is released with the tile's groups. Each layer makes its own texture
 * from the atlas image, and destroys it with the layer.
 */
function getGroupPatternAtlas(group: FillPatternGroup): PatternAtlas {
  const shared = typeof group.getFillPattern === 'string' || group.names.length === 1;
  group.patternAtlas ??= shared
    ? getPatternAtlas(group.atlas, group.names)
    : createPatternAtlas(group.atlas, group.names);
  return group.patternAtlas;
}

/** The number of pattern atlases `getPatternAtlas` keeps for a sprite, for tests. */
export function getCachedPatternAtlasCount(atlas: SpriteAtlas): number {
  return patternAtlasCache.get(atlas)?.size ?? 0;
}

/**
 * The largest width and height of a pattern atlas. WebGL 2 guarantees textures of 2048 pixels; in
 * practice every device that runs it supports 4096, as MapLibre GL JS also assumes for its atlases.
 */
export const MAX_PATTERN_ATLAS_SIZE = 4096;

/**
 * Places images with a 1 pixel border on each side in rows no wider than `maxSize`: shelf packing,
 * tallest images first. Returns each image's top left corner, inside its border, and the atlas
 * size, or `null` when the images do not fit in `maxSize` by `maxSize`.
 */
export function packPatternImages(
  sizes: {width: number; height: number}[],
  maxSize = MAX_PATTERN_ATLAS_SIZE
): {positions: [number, number][]; width: number; height: number} | null {
  const order = sizes.map((_, index) => index).sort((a, b) => sizes[b].height - sizes[a].height);
  const positions: [number, number][] = new Array(sizes.length);
  let x = 0;
  let y = 0;
  let rowHeight = 0;
  let width = 0;
  for (const index of order) {
    const w = sizes[index].width + 2;
    const h = sizes[index].height + 2;
    if (x > 0 && x + w > maxSize) {
      y += rowHeight;
      x = 0;
      rowHeight = 0;
    }
    if (x + w > maxSize || y + h > maxSize) {
      return null;
    }
    positions[index] = [x + 1, y + 1];
    x += w;
    rowHeight = Math.max(rowHeight, h);
    width = Math.max(width, x);
  }
  return {positions, width, height: y + rowHeight};
}

function createPatternAtlas(atlas: SpriteAtlas, names: string[]): PatternAtlas {
  const sprite: PatternAtlas = {image: atlas.image, mapping: atlas.mapping};
  const entries = names.map(name => atlas.mapping[name]);
  const packing = packPatternImages(entries);
  if (!packing) {
    // Too many images for one texture: the sprite itself, which the style's renderer loaded as
    // one texture, draws them, with seams at the image edges.
    log.warn(
      '[BasemapLayer] fill-pattern images exceed the pattern atlas size; using the sprite'
    )();
    return sprite;
  }
  const canvas =
    typeof atlas.image === 'string' ? null : createCanvas(packing.width, packing.height);
  // The atlas is read back once with `getImageData`. A canvas that the browser keeps on the GPU
  // returns its pixels only after the GPU has done all earlier work, the map's frames included,
  // and blocks the main thread for that time. `willReadFrequently` keeps the canvas in memory.
  const context = canvas?.getContext('2d', {willReadFrequently: true}) as
    | OffscreenCanvasRenderingContext2D
    | CanvasRenderingContext2D
    | null
    | undefined;
  if (!canvas || !context) {
    return sprite;
  }
  const mapping: Record<string, SpriteIconMappingEntry> = {};
  names.forEach((name, index) => {
    const entry = entries[index];
    const {x, y, width: w, height: h} = entry;
    const [left, top] = packing.positions[index];
    // The image, then each border from the opposite edge, corners included: a 3x3 tiling of the
    // image clipped to its 1 pixel border.
    for (const dx of [-1, 0, 1]) {
      for (const dy of [-1, 0, 1]) {
        const sx = dx === 0 ? x : dx < 0 ? x + w - 1 : x;
        const sy = dy === 0 ? y : dy < 0 ? y + h - 1 : y;
        const sw = dx === 0 ? w : 1;
        const sh = dy === 0 ? h : 1;
        const tx = left + (dx === 0 ? 0 : dx < 0 ? -1 : w);
        const ty = top + (dy === 0 ? 0 : dy < 0 ? -1 : h);
        context.drawImage(atlas.image as CanvasImageSource, sx, sy, sw, sh, tx, ty, sw, sh);
      }
    }
    mapping[name] = {...entry, x: left, y: top};
  });
  const image = context.getImageData(0, 0, packing.width, packing.height);
  // Each image with its border on its own, so that no image takes colors from its neighbour's.
  names.forEach((name, index) => {
    const [left, top] = packing.positions[index];
    const {width: w, height: h} = entries[index];
    bleedIntoTransparentPixels(image, [left - 1, top - 1, left + w + 1, top + h + 1]);
  });
  return {image, mapping};
}

/**
 * Gives each fully transparent pixel of the rectangle `[left, top, right, bottom)` (the whole
 * image by default) next to a visible one the alpha-weighted average color of its neighbors in
 * the rectangle, keeping it transparent. MapLibre GL JS samples its pattern atlas, which is
 * premultiplied, with a linear filter, so a pattern's edges blend toward transparent in its own
 * color. A canvas uploads unpremultiplied, with transparent pixels black: the filter would blend
 * the edges toward black, and draw light patterns with dark outlines. The image is read back from
 * the canvas so that these colors survive (a canvas keeps none for transparent pixels). It is
 * changed in place, with no copy: only transparent pixels change, and their alpha, which weighs
 * every neighbor's color, stays 0, so no pixel's new color depends on another's.
 */
export function bleedIntoTransparentPixels(
  {data, width, height}: ImageData,
  [left, top, right, bottom]: number[] = [0, 0, width, height]
): void {
  for (let y = top; y < bottom; y++) {
    for (let x = left; x < right; x++) {
      const i = (y * width + x) * 4;
      if (data[i + 3] !== 0) {
        continue;
      }
      let r = 0;
      let g = 0;
      let b = 0;
      let count = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < left || ny < top || nx >= right || ny >= bottom) {
            continue;
          }
          // Weighted by alpha, as a premultiplied filter weighs them.
          const j = (ny * width + nx) * 4;
          const alpha = data[j + 3];
          r += data[j] * alpha;
          g += data[j + 1] * alpha;
          b += data[j + 2] * alpha;
          count += alpha;
        }
      }
      if (count) {
        data[i] = r / count;
        data[i + 1] = g / count;
        data[i + 2] = b / count;
      }
    }
  }
}

/** Consecutive features, in draw order, whose images are in one group's atlas. */
export type PatternRun = {
  group: FillPatternGroup;
  features: any[];
  /** Unique among the runs of one list of groups, and the same while the groups are reused. */
  key: string;
};

/** The runs per list of groups. */
const patternRunCache = new WeakMap<FillPatternGroup[], PatternRun[]>();

/**
 * Splits groups into runs of consecutive `features` with the same atlas, so that sublayers drawn
 * run after run keep the features' draw order, such as `line-sort-key`'s, across atlases. A group
 * whose features are consecutive stays one run. The runs of a group share its pattern atlas.
 * Cached per list of groups, which `getFillPatternGroups` reuses while its inputs are unchanged.
 */
export function getPatternRuns(features: any[], groups: FillPatternGroup[]): PatternRun[] {
  const cached = patternRunCache.get(groups);
  if (cached) {
    return cached;
  }
  const groupOf = new Map<any, FillPatternGroup>();
  for (const group of groups) {
    for (const feature of group.features) {
      groupOf.set(feature, group);
    }
  }
  const result: PatternRun[] = [];
  const runCounts = new Map<FillPatternGroup, number>();
  for (const feature of features) {
    const group = groupOf.get(feature);
    if (!group) {
      continue;
    }
    let run = result[result.length - 1];
    if (run?.group !== group) {
      const count = runCounts.get(group) ?? 0;
      runCounts.set(group, count + 1);
      const key = count ? `${group.atlasIndex}-${count}` : `${group.atlasIndex}`;
      run = {group, features: [], key};
      result.push(run);
    }
    run.features.push(feature);
  }
  // A group of one run keeps its feature array, so deck.gl does not re-tessellate its features.
  for (const run of result) {
    if (runCounts.get(run.group) === 1) {
      run.features = run.group.features;
    }
  }
  patternRunCache.set(groups, result);
  return result;
}

/** The features without an image per list of groups. */
const unpatternedCache = new WeakMap<FillPatternGroup[], any[]>();

/**
 * The features of a patterned fill that no group draws, because no loaded sprite has their image.
 * MapLibre GL JS draws no fill for them, but still draws their `fill-outline-color` outline.
 * Cached per list of groups, which `getFillPatternGroups` reuses while its inputs are unchanged.
 */
export function getFeaturesWithoutPattern(features: any[], groups: FillPatternGroup[]): any[] {
  let result = unpatternedCache.get(groups);
  if (!result) {
    const patterned = new Set(groups.flatMap(group => group.features));
    result = patterned.size === features.length ? [] : features.filter(f => !patterned.has(f));
    unpatternedCache.set(groups, result);
  }
  return result;
}

/** A value of a pattern for every feature, or per feature. */
type PatternValue<ValueT> = ValueT | ((feature: StyleFeature) => ValueT);

/** Combines values of a pattern: a constant where all of them are constants, else per feature. */
function combinePatternValues<ValuesT extends unknown[], ResultT>(
  values: {[Index in keyof ValuesT]: PatternValue<ValuesT[Index]>},
  combine: (...values: ValuesT) => ResultT
): PatternValue<ResultT> {
  const getResult = (feature?: StyleFeature) =>
    combine(
      ...(values.map(value => (typeof value === 'function' ? value(feature) : value)) as ValuesT)
    );
  return values.some(value => typeof value === 'function') ? getResult : getResult();
}

/**
 * The vertical offset, in its own repeats, that places the rows of an image as MapLibre GL JS
 * places them: from the top of the world, in pixels at the integer zoom. deck.gl places the rows
 * from the bottom of the world, which is a fraction of a repeat away unless the image height
 * divides the world height. The image has `pixelRatio` of its pixels in a CSS pixel.
 */
function getPatternRowOffset(
  {atlas}: FillPatternGroup,
  name: string,
  pixelRatio: number,
  zoom: number
): number {
  const repeats = (512 * 2 ** Math.floor(zoom) * pixelRatio) / atlas.mapping[name].height;
  return repeats - Math.floor(repeats);
}

/**
 * `FillPatternExtension` props for a group: the sprite atlas and mapping, and each image repeated
 * at its CSS-pixel size at the integer zoom, as MapLibre GL JS sizes patterns. Between integer
 * zooms the pattern scales with the map, and it steps back at the next integer zoom, where
 * `FillPatternExtension` cross-fades it with the "from" images of the group: at twice (zooming in)
 * or half (zooming out) their size. The image supplies the colors, so the fill color is only the
 * opacity. The fill color colors a distance field.
 */
export function getFillPatternProps(
  group: FillPatternGroup,
  zoom: number,
  fade: PatternFadeAccessors = group.getFillPatternFade
) {
  const unitScale = 2 ** -Math.floor(zoom);
  const {getFillPattern, getPixelRatio} = group;
  // Kept on the group: a tile's groups, and so their atlases, are released with its features.
  // A layer turns the atlas image into its own texture and keeps the image as a prop, so no live
  // layer loses its texture when an atlas is released.
  const {image, mapping} = getGroupPatternAtlas(group);
  return {
    fillPatternAtlas: image,
    fillPatternMapping: mapping,
    fillPatternMask: group.sdf,
    fillPatternSdf: group.sdf,
    // Sampled without mipmaps, as in MapLibre GL JS: a mipmap level would blend the atlas's
    // images, and an image's own quadrants. Patterns minify only where a sprite's pixel ratio
    // exceeds the screen's.
    textureParameters: PATTERN_TEXTURE_PARAMETERS,
    fillPatternSizeUnits: 'common' as const,
    fillPatternZoom: Math.floor(zoom),
    getFillPattern,
    getFillPatternScale: combinePatternValues(
      [getPixelRatio],
      (pixelRatio: number) => unitScale / pixelRatio
    ),
    getFillPatternOffset: combinePatternValues(
      [getFillPattern, getPixelRatio],
      (name: string, pixelRatio: number): [number, number] => [
        0,
        getPatternRowOffset(group, name, pixelRatio, zoom)
      ]
    ),
    getFillPatternFadeIn: fade.zoomIn,
    getFillPatternFadeOut: fade.zoomOut,
    getFillPatternFadeTransform: combinePatternValues(
      [fade.zoomIn, fade.zoomOut, fade.scales, getPixelRatio],
      (
        zoomIn: string,
        zoomOut: string,
        [scaleIn, scaleOut]: [number, number],
        pixelRatio: number
      ): [number, number, number, number] => [
        scaleIn,
        scaleOut,
        getPatternRowOffset(group, zoomIn, pixelRatio / scaleIn / 2, zoom),
        getPatternRowOffset(group, zoomOut, (pixelRatio / scaleOut) * 2, zoom)
      ]
    )
  };
}

/**
 * The images that a group fades from, for a shader that reads the numbers of `packPatternFrame`. The own
 * image of a feature replaces one that two numbers cannot hold.
 */
function getPackableFade(group: FillPatternGroup, propertyName: string): PatternFadeAccessors {
  const {getFillPattern, getFillPatternFade: fade} = group;
  const {mapping} = getGroupPatternAtlas(group);
  const canPack = (name: string) =>
    packPatternFrame(mapping[name], name, propertyName) !== NO_PATTERN_FRAME;
  const getName = (name: string, ownName: string) => (canPack(name) ? name : ownName);
  return {
    zoomIn: combinePatternValues([fade.zoomIn, getFillPattern], getName),
    zoomOut: combinePatternValues([fade.zoomOut, getFillPattern], getName),
    scales: combinePatternValues(
      [fade.zoomIn, fade.zoomOut, fade.scales],
      (below: string, above: string, [scaleIn, scaleOut]: [number, number]): [number, number] => [
        canPack(below) ? scaleIn : 1,
        canPack(above) ? scaleOut : 1
      ]
    )
  };
}

/** The places of the images of a fade in the pattern atlas of its group. */
function packPatternFades(
  {zoomIn, zoomOut}: PatternFadeAccessors,
  mapping: Record<string, PatternFrame>,
  propertyName: string
): PatternValue<PackedPatternFades> {
  return combinePatternValues([zoomIn, zoomOut], (below: string, above: string) => [
    ...packPatternFrame(mapping[below], below, propertyName),
    ...packPatternFrame(mapping[above], above, propertyName)
  ]);
}

/** The props of `getFillPatternProps` for an extrusion, whose `FillPatternExtension` is `packed`. */
export function getExtrusionPatternProps(group: FillPatternGroup, zoom: number) {
  const propertyName = 'fill-extrusion-pattern';
  const fade = getPackableFade(group, propertyName);
  const props = getFillPatternProps(group, zoom, fade);
  const {fillPatternMapping: mapping} = props;
  return {
    ...props,
    getPackedFillPattern: combinePatternValues(
      [props.getFillPattern, props.getFillPatternScale, props.getFillPatternOffset],
      (name: string, scale: number, [, rowOffset]: [number, number]) => [
        ...packPatternFrame(mapping[name], name, propertyName),
        scale,
        rowOffset
      ]
    ),
    getPackedFillPatternFades: packPatternFades(fade, mapping, propertyName)
  };
}

/** The update triggers of the accessors of a pattern that depend on the zoom. */
export function getFillPatternUpdateTriggers(zoom: number) {
  const patternZoom = Math.floor(zoom);
  return {
    getFillPatternScale: patternZoom,
    getFillPatternOffset: patternZoom,
    getFillPatternFadeTransform: patternZoom,
    getPackedFillPattern: patternZoom,
    getPackedFillPatternFades: patternZoom
  };
}

/**
 * `LinePatternExtension` props for a group of patterned lines: the pattern atlas, which its
 * shader reads as MapLibre GL JS's does, the integer zoom that the pattern's repeats are measured at,
 * and the images that the lines fade from.
 */
export function getLinePatternProps(group: FillPatternGroup, zoom: number) {
  const {image, mapping} = getGroupPatternAtlas(group);
  return {
    linePatternAtlas: image,
    linePatternMapping: mapping,
    linePatternZoom: Math.floor(zoom),
    textureParameters: PATTERN_TEXTURE_PARAMETERS,
    getLinePattern: group.getFillPattern,
    getLinePatternFades: group.isZoomDependent
      ? packPatternFades(getPackableFade(group, 'line-pattern'), mapping, 'line-pattern')
      : NO_PATTERN_FADES
  };
}
