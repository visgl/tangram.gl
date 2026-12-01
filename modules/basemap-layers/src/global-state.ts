// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {bindStyleGlobalState, compileStylePropertyValue} from './style-expression';
import type {ResolvedBasemapStyle, ResolvedBasemapStyleLayer} from './style-resolver';

/**
 * Values of the global state, by name, which `["global-state", name]` reads, as MapLibre GL JS's
 * `setGlobalStateProperty(name, value)` sets them. A `null` or `undefined` value gives the default
 * of the style's `state`.
 */
export type BasemapGlobalState = Readonly<Record<string, unknown>>;

/**
 * The style with global state, and what it was made from. `getStyleWithGlobalState` reads and
 * writes it, so that a style layer keeps its object while the values that it reads do not change.
 */
export type GlobalStateCache = {
  /** The style that `style` was made from. */
  base: ResolvedBasemapStyle | null;
  /** The style with global state, or `base` when no style layer reads the global state. */
  style: ResolvedBasemapStyle | null;
  /** The global state of `style`. */
  values: BasemapGlobalState;
  /** The style layer with global state of each style layer, and the values it read, as JSON. */
  layers: WeakMap<ResolvedBasemapStyleLayer, {key: string; layer: ResolvedBasemapStyleLayer}>;
};

/** Makes an empty cache for `getStyleWithGlobalState`. */
export function createGlobalStateCache(): GlobalStateCache {
  return {base: null, style: null, values: {}, layers: new WeakMap()};
}

/**
 * The global state of a style: the `default` of each entry of its `state`, with each value of
 * `globalState` that is not `null` or `undefined` over it.
 */
export function getGlobalStateValues(
  style: object | null | undefined,
  globalState?: BasemapGlobalState | null
): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  const defaults = (style as {state?: unknown} | null | undefined)?.state;
  if (defaults && typeof defaults === 'object') {
    for (const [name, entry] of Object.entries(defaults)) {
      if (entry && typeof entry === 'object' && 'default' in entry) {
        values[name] = (entry as {default: unknown}).default;
      }
    }
  }
  for (const [name, value] of Object.entries(globalState || {})) {
    if (value !== null && value !== undefined) {
      values[name] = value;
    }
  }
  return values;
}

/** The names that a value reads with `["global-state", name]`, added to `names`. */
function addGlobalStateNames(value: unknown, names: Set<string>): void {
  if (Array.isArray(value)) {
    // A literal holds data, not expressions.
    if (value[0] === 'literal') {
      return;
    }
    if (value[0] === 'global-state' && typeof value[1] === 'string') {
      names.add(value[1]);
      return;
    }
    for (const item of value) {
      addGlobalStateNames(item, names);
    }
  } else if (value && typeof value === 'object') {
    for (const item of Object.values(value)) {
      addGlobalStateNames(item, names);
    }
  }
}

const globalStateNamesCache = new WeakMap<ResolvedBasemapStyleLayer, string[]>();

/**
 * The names of the global state that a style layer reads in its paint, its layout and its filter,
 * sorted. Cached per style layer object.
 */
export function getStyleLayerGlobalStateNames(styleLayer: ResolvedBasemapStyleLayer): string[] {
  let names = globalStateNamesCache.get(styleLayer);
  if (!names) {
    const found = new Set<string>();
    addGlobalStateNames(styleLayer.paint, found);
    addGlobalStateNames(styleLayer.layout, found);
    addGlobalStateNames(styleLayer.filter, found);
    names = [...found].sort();
    globalStateNamesCache.set(styleLayer, names);
  }
  return names;
}

/** Whether a `visibility` value is an expression, which only `["global-state", ...]` can change. */
function hasVisibilityExpression(styleLayer: ResolvedBasemapStyleLayer): boolean {
  const visibility = styleLayer.layout?.visibility;
  return visibility !== undefined && visibility !== 'visible' && visibility !== 'none';
}

/**
 * A copy of a style layer whose expressions read `values` (see `bindStyleGlobalState`): its
 * filter is a new array, and an expression `visibility` is evaluated to `'visible'` or `'none'`, as
 * the other code reads it.
 */
function createGlobalStateLayer(
  styleLayer: ResolvedBasemapStyleLayer,
  values: BasemapGlobalState
): ResolvedBasemapStyleLayer {
  const layer = {...styleLayer};
  if (Array.isArray(styleLayer.filter)) {
    layer.filter = [...styleLayer.filter];
    bindStyleGlobalState(layer.filter, values);
  }
  if (hasVisibilityExpression(styleLayer)) {
    const visibility = compileStylePropertyValue(
      'visibility',
      styleLayer.layout!.visibility,
      values
    )?.evaluate(0);
    layer.layout = {...styleLayer.layout, visibility: visibility === 'none' ? 'none' : 'visible'};
  }
  bindStyleGlobalState(layer, values);
  return layer;
}

/**
 * `style` with the global state of its `state` and of `globalState` (see `getGlobalStateValues`):
 * each style layer that reads `["global-state", ...]` is a copy that reads these values. A copy is
 * made again only when a value that the layer reads changes, and the other style layers keep their
 * objects, so that only the layers that read a changed value update, as a style updated by diff.
 * Returns `style` itself when no style layer reads the global state.
 */
export function getStyleWithGlobalState(
  style: ResolvedBasemapStyle,
  globalState: BasemapGlobalState | null | undefined,
  cache: GlobalStateCache
): ResolvedBasemapStyle {
  const values = getGlobalStateValues(style, globalState);
  const previous = cache.style;
  let changed = cache.base !== style || !previous;
  const layers = style.layers.map((styleLayer, index) => {
    const names = getStyleLayerGlobalStateNames(styleLayer);
    if (!names.length && !hasVisibilityExpression(styleLayer)) {
      changed ||= previous?.layers[index] !== styleLayer;
      return styleLayer;
    }
    const key = JSON.stringify(names.map(name => values[name] ?? null));
    let entry = cache.layers.get(styleLayer);
    if (entry?.key !== key) {
      entry = {key, layer: createGlobalStateLayer(styleLayer, values)};
      cache.layers.set(styleLayer, entry);
    }
    changed ||= previous?.layers[index] !== entry.layer;
    return entry.layer;
  });
  if (changed) {
    const withState = layers.every((layer, index) => layer === style.layers[index])
      ? style
      : {...style, layers};
    Object.assign(cache, {base: style, style: withState});
  }
  cache.values = values;
  return cache.style!;
}
