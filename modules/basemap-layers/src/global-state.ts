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
  /** The style with global state, or `base` when it does not read the global state. */
  style: ResolvedBasemapStyle | null;
  /** The global state of `style`. */
  values: BasemapGlobalState;
  /**
   * The style layer with global state of each style layer, and its key: the contents of the style
   * layer and the values it read (see `getGlobalStateLayerKey`).
   */
  layers: WeakMap<ResolvedBasemapStyleLayer, {key: unknown[]; layer: ResolvedBasemapStyleLayer}>;
  /** The copy with global state of a `light` or `sky` object, and its key: the values it read. */
  roots: WeakMap<object, {key: unknown[]; copy: object}>;
};

/** Makes an empty cache for `getStyleWithGlobalState`. */
export function createGlobalStateCache(): GlobalStateCache {
  return {base: null, style: null, values: {}, layers: new WeakMap(), roots: new WeakMap()};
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
    // The first item in the array of a `semiliteral` is a value, not an operator.
    const items = value[0] === 'semiliteral' && Array.isArray(value[1]) ? value[1] : value;
    for (const item of items) {
      addGlobalStateNames(item, names);
    }
  } else if (value && typeof value === 'object') {
    for (const item of Object.values(value)) {
      addGlobalStateNames(item, names);
    }
  }
}

/** Whether two lists hold the same values, by `Object.is`. */
function isSameValues(a: readonly unknown[] | undefined, b: readonly unknown[]): boolean {
  return a !== undefined && a.length === b.length && a.every((item, index) => Object.is(item, b[index]));
}

/**
 * The contents of a style layer that its global state depends on: the contents of its filter, and
 * its paint and layout objects and values. A filter edited in place, or a paint or layout value
 * set in place, changes it, as `compileStyleFilter` and `getCompiledStyleProperty` compare them.
 */
function getStyleLayerSnapshot(styleLayer: ResolvedBasemapStyleLayer): unknown[] {
  const {paint, layout, filter} = styleLayer;
  return [
    filter === undefined ? undefined : JSON.stringify(filter),
    paint,
    ...(paint ? Object.entries(paint).flat() : []),
    layout,
    ...(layout ? Object.entries(layout).flat() : [])
  ];
}

const globalStateNamesCache = new WeakMap<
  ResolvedBasemapStyleLayer,
  {snapshot: unknown[]; names: string[]}
>();

/**
 * The names of the global state that a style layer reads in its paint, its layout and its filter,
 * sorted. Cached per style layer object while its contents do not change (see
 * `getStyleLayerSnapshot`).
 */
export function getStyleLayerGlobalStateNames(
  styleLayer: ResolvedBasemapStyleLayer,
  snapshot: unknown[] = getStyleLayerSnapshot(styleLayer)
): string[] {
  const cached = globalStateNamesCache.get(styleLayer);
  if (cached && isSameValues(cached.snapshot, snapshot)) {
    return cached.names;
  }
  const found = new Set<string>();
  addGlobalStateNames(styleLayer.paint, found);
  addGlobalStateNames(styleLayer.layout, found);
  addGlobalStateNames(styleLayer.filter, found);
  const names = [...found].sort();
  globalStateNamesCache.set(styleLayer, {snapshot, names});
  return names;
}

/**
 * The values of the global state that a style layer reads, to compare by `Object.is`: a value
 * that is an object or an array is compared by its JSON, so that one edited in place is read
 * again, and each other value by itself, so that `NaN`, `Infinity` and `null` are not the same.
 */
function getGlobalStateValueKey(names: string[], values: BasemapGlobalState): unknown[] {
  return names.flatMap(name => {
    const value = values[name];
    return value !== null && typeof value === 'object'
      ? ['object', JSON.stringify(value)]
      : [typeof value, value];
  });
}

/** Whether a value reads the global state, and what it reads is not the same in the two states. */
export function isGlobalStateChanged(
  value: unknown,
  previous: BasemapGlobalState | undefined,
  next: BasemapGlobalState | undefined
): boolean {
  const names = new Set<string>();
  addGlobalStateNames(value, names);
  const [previousKey, nextKey] = [previous, next].map(values =>
    getGlobalStateValueKey([...names], values ?? {})
  );
  return !isSameValues(previousKey, nextKey);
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
 * A `light` or `sky` object whose expressions read `values`: a copy, made again only when a value
 * that it reads changes, or the object itself if it does not read the global state.
 */
function getRootWithGlobalState(
  root: unknown,
  values: BasemapGlobalState,
  cache: GlobalStateCache
): unknown {
  const names = new Set<string>();
  addGlobalStateNames(root, names);
  if (!names.size) {
    return root;
  }
  const key = getGlobalStateValueKey([...names], values);
  let entry = cache.roots.get(root as object);
  if (!entry || !isSameValues(entry.key, key)) {
    entry = {key, copy: {...(root as object)}};
    bindStyleGlobalState(entry.copy, values);
    cache.roots.set(root as object, entry);
  }
  return entry.copy;
}

/**
 * `style` with the global state of its `state` and of `globalState` (see `getGlobalStateValues`):
 * each style layer that reads `["global-state", ...]` is a copy that reads these values, and so are
 * its `light` and `sky`. A copy is made again only when a value that the layer reads changes, or the
 * layer is edited in place, and the other style layers keep their objects, so that only the layers
 * that read a changed value update, as a style updated by diff.
 * Returns `style` itself when it does not read the global state.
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
    const snapshot = getStyleLayerSnapshot(styleLayer);
    const names = getStyleLayerGlobalStateNames(styleLayer, snapshot);
    if (!names.length && !hasVisibilityExpression(styleLayer)) {
      changed ||= previous?.layers[index] !== styleLayer;
      return styleLayer;
    }
    // A copy is made again when the style layer is edited in place, as its filter and an
    // expression visibility are copied.
    const key = [...snapshot, ...getGlobalStateValueKey(names, values)];
    let entry = cache.layers.get(styleLayer);
    if (!entry || !isSameValues(entry.key, key)) {
      entry = {key, layer: createGlobalStateLayer(styleLayer, values)};
      cache.layers.set(styleLayer, entry);
    }
    changed ||= previous?.layers[index] !== entry.layer;
    return entry.layer;
  });
  const light = getRootWithGlobalState(style.light, values, cache);
  const sky = getRootWithGlobalState(style.sky, values, cache);
  changed ||= previous?.light !== light || previous?.sky !== sky;
  if (changed) {
    const isSame =
      light === style.light &&
      sky === style.sky &&
      layers.every((layer, index) => layer === style.layers[index]);
    Object.assign(cache, {base: style, style: isSame ? style : {...style, layers, light, sky}});
  }
  cache.values = values;
  return cache.style!;
}
