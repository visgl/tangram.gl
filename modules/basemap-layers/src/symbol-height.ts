// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * What the tile layers need of `symbol-height-offset`. `MVTLabelLayer` draws and places each symbol
 * at its height.
 */

import {STYLE_ZOOM_STEP} from './style-accessor';
import {getCompiledStyleProperty} from './style-expression';
import type {BasemapStyleLayer} from './style-resolver';

/**
 * The greatest height in meters that a symbol is taken to have when its height comes from its
 * feature: tiles are selected before their features are known. The mountains and most aircraft are
 * lower. In a pitched view this selects a few more tiles than the ground does. On a map, MapLibre GL
 * JS takes a height only near the horizon: up to 500 meters, or up to the greatest that it has seen.
 */
const ASSUMED_FEATURE_HEIGHT = 10_000;

/** The ranges of each run of style layers by their greatest height, by its first layer. */
const heightRanges = new WeakMap<BasemapStyleLayer, Map<number, [number, number]>>();
/** An animated height has a new range in each frame. Some views can each use one of these. */
const MAX_KEPT_RANGES = 32;

/**
 * The height in meters of a value of `symbol-height-offset`. An expression can divide by zero: a
 * value that is not finite is on the ground.
 */
export function getSymbolHeight(value: unknown): number {
  const height = Number(value);
  return Number.isFinite(height) ? height : 0;
}

/**
 * The ground and the greatest `symbol-height-offset` of the style layers, in meters, for the
 * `zRange` of their tile layer. Null when no symbol is above the ground. In a pitched view, a
 * raised symbol can show while the ground below it is outside the screen, so its tile must be
 * selected too.
 *
 * As in MapLibre GL JS, a symbol below the ground adds no tile. Such a tile layer would select all
 * tiles between the ground and the lowest symbol: at a high zoom, that is thousands of tiles.
 *
 * A range holds from one integer zoom to the next, for the zoom steps at which each layer shows. The
 * same range is the same array: deck.gl updates all tiles for a new one.
 */
export function getSymbolHeightRange(
  styleLayers: readonly BasemapStyleLayer[],
  zoom: number
): [number, number] | null {
  const start = Math.floor(zoom);
  const end = start + 1;
  let max = 0;
  for (const styleLayer of styleLayers) {
    const {type, layout, minzoom = -Infinity, maxzoom = Infinity} = styleLayer;
    const offset =
      type === 'symbol' && layout?.visibility !== 'none'
        ? getCompiledStyleProperty(styleLayer, 'symbol-height-offset')
        : null;
    if (!offset) {
      continue;
    }
    const placement = getCompiledStyleProperty(styleLayer, 'symbol-placement');
    for (let step = start; step < end; step += STYLE_ZOOM_STEP) {
      const isDrawn = minzoom < step + STYLE_ZOOM_STEP && maxzoom > step;
      // The heights are for point placement only (see `MVTLabelLayer.hasSymbolHeight`).
      if (isDrawn && (placement?.evaluate(step) ?? 'point') === 'point') {
        const height = offset.isFeatureDependent
          ? ASSUMED_FEATURE_HEIGHT
          : getSymbolHeight(offset.evaluate(step));
        max = Math.max(max, height);
      }
    }
  }
  if (max === 0) {
    return null;
  }
  const [firstLayer] = styleLayers;
  const ranges = heightRanges.get(firstLayer) ?? new Map<number, [number, number]>();
  heightRanges.set(firstLayer, ranges);
  let range = ranges.get(max);
  if (!range) {
    if (ranges.size >= MAX_KEPT_RANGES) {
      ranges.clear();
    }
    range = [0, max];
    ranges.set(max, range);
  }
  return range;
}
