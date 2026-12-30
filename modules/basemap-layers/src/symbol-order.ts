// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// The order in which the symbols of a style layer draw where they can overlap, as MapLibre GL JS
// orders them: by their height on the screen, by `symbol-sort-key`, or as in the source.

/** How symbols are ordered: `none` for a layer whose symbols cannot overlap. */
export type SymbolOrder = 'none' | 'viewport-y' | 'sort-key' | 'source';

/** MapLibre's tile extent and tile size: it compares heights in units of a sixteenth of a pixel. */
const EXTENT = 8192;

/**
 * The draw order of a style layer's symbols, from its `symbol-z-order`, whether its
 * `symbol-sort-key` depends on the feature, and whether its symbols can overlap.
 */
export function getSymbolOrder(
  zOrder: unknown,
  hasSortKey: boolean,
  canOverlap: boolean
): SymbolOrder {
  if (!canOverlap) {
    return 'none';
  }
  if (zOrder !== 'viewport-y' && hasSortKey) {
    return 'sort-key';
  }
  return zOrder === 'source' ? 'source' : 'viewport-y';
}

/**
 * The height on the screen of each world position (0 to 1, y down) of a map turned by `bearing`
 * degrees, larger for a lower one, in the units in which MapLibre compares them at `zoom`.
 */
export function getScreenHeights(
  positions: readonly number[][],
  bearing: number,
  zoom: number
): Float64Array {
  const angle = (-bearing * Math.PI) / 180;
  const scale = EXTENT * 2 ** Math.floor(zoom);
  const sin = Math.sin(angle) * scale;
  const cos = Math.cos(angle) * scale;
  return Float64Array.from(positions, ([x, y]) => Math.round(sin * x + cos * y));
}
