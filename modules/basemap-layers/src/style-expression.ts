// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// The only module that imports the style-spec package, so the expression engine can be swapped
// in one place.
import {log} from '@deck.gl/core';
import {
  Color,
  ColorArray,
  Interpolate,
  type InterpolationType,
  NumberArray,
  Padding,
  VariableAnchorOffsetCollection,
  createExpression,
  expression,
  featureFilter,
  getCameraIndependentFilter,
  latest
} from '@maplibre/maplibre-gl-style-spec';
import {getTileGeometry, isReadingGeometry, type TileGeometry} from './tile-geometry';

/** The style specification, read by names that are not constant. */
const Reference: Record<string, any> = latest;

/** A feature as seen by style expressions: a GeoJSON feature or a numeric-typed tile feature. */
export type StyleFeature = {
  type?: number | string;
  id?: unknown;
  geometry?: {type: string};
  properties?: Record<string, unknown>;
};

/** A style property compiled once and evaluated per zoom and feature. */
export type CompiledStyleProperty = {
  /** True for a `layout` property, false for a `paint` property. */
  isLayout: boolean;
  /** True when the value depends on `["zoom"]`. */
  isZoomDependent: boolean;
  /** True when the value depends on feature data (`["get", ...]`, `match`, ...). */
  isFeatureDependent: boolean;
  /** True when the value depends on the feature's state (`["feature-state", ...]`). */
  isStateDependent: boolean;
  /** True when the value reads the global state (`["global-state", ...]`). */
  isGlobalStateDependent: boolean;
  /** Interpolation of the outer zoom curve, or null for discrete or zoom-independent values. */
  zoomInterpolation: InterpolationType | null;
  /**
   * The zoom stops of the outer zoom curve, in order: none for a zoom-independent value. The first
   * stop of a `step` expression is `-Infinity`.
   */
  zoomStops: readonly number[];
  /**
   * Evaluates the property. Colors are returned as `[r, g, b, a]`, with `a` in 0-1.
   * `availableImages` lists the loaded sprite image names, which `["image", ...]` checks.
   * `featureState` is the feature's state, which `["feature-state", ...]` reads.
   */
  evaluate: (
    zoom: number,
    feature?: StyleFeature,
    availableImages?: string[],
    featureState?: Record<string, unknown>
  ) => unknown;
  /**
   * Evaluates the property with every global input, such as `heatmapDensity` or `lineProgress`
   * as well as `zoom`. Colors are returned as in `evaluate`.
   */
  evaluateWithGlobals: (globals: Record<string, unknown>, feature?: StyleFeature) => unknown;
  /**
   * Evaluates the property at a zoom, without a feature, for a transition: as `evaluate`, but a
   * transparent color keeps its RGB, as the colors that MapLibre GL JS interpolates keep it.
   */
  evaluateForTransition: (zoom: number) => unknown;
};

/** The objects of a style that have expressions, other than its layers. */
export type StyleRootName = 'light' | 'sky';

type StyleLayerLike = {
  paint?: Record<string, unknown>;
  layout?: Record<string, unknown>;
};

type PropertyReference = Record<string, unknown> | null;

const GEOMETRY_TYPES: Record<string, number> = {
  Point: 1,
  MultiPoint: 1,
  LineString: 2,
  MultiLineString: 2,
  Polygon: 3,
  MultiPolygon: 3
};

type CompiledPropertyEntry = {
  propertyType: 'paint' | 'layout';
  value: unknown;
  compiled: CompiledStyleProperty | null;
};

const compiledPropertyCache = new WeakMap<object, Map<string, CompiledPropertyEntry>>();
/** Compiled filters per filter array, with the array's contents when it was compiled. */
const compiledFilterCache = new WeakMap<
  object,
  {snapshot: string; compiled: StyleFilter; evaluator: StyleFilterEvaluator}
>();
const warnedValues = new Set<string>();
/** The global state that `["global-state", ...]` reads (see `bindStyleGlobalState`), per object. */
const boundGlobalStates = new WeakMap<object, Readonly<Record<string, unknown>>>();
/** A number per bound global state object, which changes with each new state (see `bindStyleGlobalState`). */
const boundGlobalStateIds = new WeakMap<object, number>();
let lastGlobalStateId = 0;

type StyleFilter = (globalProperties: Record<string, unknown>, feature: StyleFeature) => boolean;

/**
 * A condition that every feature that a filter selects meets: the value of the property `key`
 * (or, when `key` is `null`, the geometry type name, see `getStyleGeometryTypeName`) is one of
 * `values`. A feature that does not meet it is not selected, so it does not need an evaluation.
 */
export type StyleFilterCondition = {
  key: string | null;
  values: readonly unknown[];
};

/** A compiled filter for features made by `toStyleEvaluationFeature` (see `compileStyleFilterEvaluator`). */
export type StyleFilterEvaluator = {
  /** Whether the filter selects the feature. */
  evaluate: (
    globalProperties: Record<string, unknown>,
    feature: StyleEvaluationFeature,
    geometry?: TileGeometry
  ) => boolean;
  /** Whether the filter reads the geometry (see `getTileGeometry`), which `evaluate` then takes. */
  readsGeometry: boolean;
  /**
   * Whether the filter reads `["pitch"]`, `["bearing"]` or `["distance-from-camera"]`. Without a value
   * they are 0, 0 and 1, as in the tiles of MapLibre GL JS.
   */
  readsCamera: boolean;
  /** Conditions that each selected feature meets (see `StyleFilterCondition`). Can be empty. */
  conditions: readonly StyleFilterCondition[];
};

/** Logs an invalid style value once per property and value. */
function warnInvalidValue(propertyName: string, value: unknown, error: unknown): void {
  const key = `${propertyName}:${JSON.stringify(value)}`;
  if (!warnedValues.has(key)) {
    warnedValues.add(key);
    log.warn(`Ignoring invalid style value for ${propertyName}: ${String(error)}`)();
  }
}

/**
 * Gives `globalState` to the expressions of a style layer object, of a filter array, or of a `light`
 * or `sky` object: the compiled properties of the layer (see `getCompiledStyleProperty`), the
 * compiled filter (see `compileStyleFilter`), `evaluateStyleLight` and `evaluateStyleSky` read
 * `["global-state", key]` from it. The expression array of one property of a style layer can have
 * its own state, in place of the one of the layer. Bind a new object for each new state: the
 * compiled expressions are cached per object.
 */
export function bindStyleGlobalState(
  target: object,
  globalState: Readonly<Record<string, unknown>>
): void {
  boundGlobalStates.set(target, globalState);
  boundGlobalStateIds.set(target, ++lastGlobalStateId);
}

/** The global state bound to `target` (see `bindStyleGlobalState`), if any. */
export function getBoundGlobalState(
  target: unknown
): Readonly<Record<string, unknown>> | undefined {
  return target && typeof target === 'object' ? boundGlobalStates.get(target) : undefined;
}

/**
 * A number that changes each time a global state is bound to `target` (see
 * `bindStyleGlobalState`), or 0 without one. Accessors that read `["global-state", ...]` take it
 * in their update triggers: the expression stays the same while the state it reads changes.
 */
export function getBoundGlobalStateId(target: object | null | undefined): number {
  return (target && boundGlobalStateIds.get(target)) || 0;
}

/** Returns whether a style property is a `layout` or a `paint` property. */
export function getStylePropertyType(propertyName: string): 'layout' | 'paint' {
  return Reference.layout.some((group: string) => Reference[group]?.[propertyName])
    ? 'layout'
    : 'paint';
}

/**
 * Resolves the style-spec reference metadata for a property name: a layout or paint property, or
 * with `root` a property of the style's `light` or `sky`.
 */
export function getStylePropertyReference(
  propertyName: string,
  root?: StyleRootName
): PropertyReference {
  for (const group of root ? [root] : [...Reference.layout, ...Reference.paint]) {
    const reference = Reference[group]?.[propertyName];
    if (reference) {
      return reference as PropertyReference;
    }
  }
  return null;
}

/** Returns the style-spec geometry type code (1 point, 2 line, 3 polygon) of a feature. */
export function getStyleGeometryType(feature: StyleFeature): number | undefined {
  if (feature.type === 1 || feature.type === 2 || feature.type === 3) {
    return feature.type;
  }
  return GEOMETRY_TYPES[feature.geometry?.type || ''];
}

/**
 * A feature as the style-spec expressions read it: the geometry type code, the id and the
 * properties. Make one for each feature and reuse it for all filters of a tile (see
 * `compileStyleFilterEvaluator`).
 */
export type StyleEvaluationFeature = {
  type: number | undefined;
  id: unknown;
  properties: Record<string, unknown>;
};

/** The geometry type names that `["geometry-type"]` and `$type` give for each type code. */
const GEOMETRY_TYPE_NAMES = ['Unknown', 'Point', 'LineString', 'Polygon'];

/**
 * The id that `["id"]` gives. A text that is a whole number is that number, as in MapLibre GL JS:
 * many programs write the ids of a GeoJSON file as text. Any other text stays as it is, where
 * MapLibre reads the digits at its start, or gives no id.
 */
function getEvaluationId(id: unknown): unknown {
  return typeof id === 'string' && String(parseInt(id, 10)) === id ? Number(id) : id;
}

/** Makes the feature that the style-spec expressions read (see `StyleEvaluationFeature`). */
export function toStyleEvaluationFeature(feature: StyleFeature): StyleEvaluationFeature {
  return {
    type: getStyleGeometryType(feature),
    id: getEvaluationId(feature.id),
    properties: feature.properties || {}
  };
}

/** `feature` with its geometry, for an expression that reads it (see `isReadingGeometry`). */
function addEvaluationGeometry(
  feature: StyleEvaluationFeature | undefined,
  geometry: TileGeometry | undefined
) {
  return feature && geometry ? {...feature, geometry: geometry.getPoints()} : feature;
}

/**
 * The geometry type name that a filter reads for `feature` with `["geometry-type"]` or `$type`,
 * as the style-spec evaluation context gives it for `toStyleEvaluationFeature(feature)`.
 */
export function getStyleGeometryTypeName(feature: StyleFeature): string | undefined {
  const type = getStyleGeometryType(feature);
  return type === undefined ? undefined : GEOMETRY_TYPE_NAMES[type];
}

function toEvaluationFeature(feature?: StyleFeature) {
  return feature ? toStyleEvaluationFeature(feature) : undefined;
}

/**
 * Converts a style-spec color to `[r, g, b, a]` with RGB in 0-255 and alpha in 0-1, the shape
 * `@mapbox/mapbox-gl-style-spec`'s `Color#toArray()` returned. MapLibre's `Color` stores
 * premultiplied components; its `rgb` getter returns them un-premultiplied in 0-1.
 */
export function colorToArray(color: Color): [number, number, number, number] {
  return color.a === 0 ? [0, 0, 0, 0] : colorToTransitionArray(color);
}

/** As `colorToArray`, but a transparent color keeps the RGB that the style gives it. */
function colorToTransitionArray(color: Color): [number, number, number, number] {
  const [r, g, b, a] = color.rgb;
  return [r * 255, g * 255, b * 255, a];
}

/**
 * Returns the style specification's default for a property (see `getStylePropertyReference`), in the
 * shape `evaluate` returns: colors as `[r, g, b, a]`, paddings as `[top, right, bottom, left]`.
 * Undefined for a property without a default.
 */
export function getStylePropertyDefault(propertyName: string, root?: StyleRootName): unknown {
  const reference = getStylePropertyReference(propertyName, root);
  const value = reference?.default;
  if (reference?.type === 'color' && typeof value === 'string') {
    const color = Color.parse(value);
    return color ? colorToArray(color) : undefined;
  }
  if (reference?.type === 'padding') {
    return Padding.parse(value as number | number[])?.values;
  }
  if (reference?.type === 'numberArray') {
    return NumberArray.parse(value as number | number[])?.values;
  }
  if (reference?.type === 'colorArray') {
    return ColorArray.parse(value as string | string[])?.values.map(colorToArray);
  }
  return value;
}

/**
 * Converts an evaluated value to plain data: colors as `[r, g, b, a]`, paddings and number arrays
 * as arrays of numbers, color arrays as arrays of `[r, g, b, a]`.
 */
export function toPlainValue(value: any): unknown {
  if (value instanceof Padding || value instanceof NumberArray) {
    return value.values;
  }
  if (value instanceof ColorArray) {
    return value.values.map(colorToArray);
  }
  if (value instanceof VariableAnchorOffsetCollection) {
    // `[anchor, [x, y], anchor, [x, y], ...]`.
    return value.values;
  }
  return value instanceof Color ? colorToArray(value) : value;
}

/** As `toPlainValue`, but a transparent color keeps the RGB that the style gives it. */
function toTransitionValue(value: any): unknown {
  if (value instanceof ColorArray) {
    return value.values.map(colorToTransitionArray);
  }
  return value instanceof Color ? colorToTransitionArray(value) : toPlainValue(value);
}

/** A direct get reads a named property of the current feature. */
function getFeatureKey(value: unknown): string | undefined {
  return Array.isArray(value) &&
    value.length === 2 &&
    value[0] === 'get' &&
    typeof value[1] === 'string'
    ? value[1]
    : undefined;
}

/**
 * MapLibre asserts the literal's type before an ordered comparison. A missing value
 * selects the default of the whole expression. Follow only the first operand of
 * short-circuit operators. A later operand might never run.
 */
function getRequiredComparisonKey(value: unknown): string | undefined {
  while (Array.isArray(value) && ['all', 'any', '!', 'case'].includes(value[0])) {
    value = value[1];
  }
  if (!Array.isArray(value) || value.length !== 3 || !['<', '<=', '>', '>='].includes(value[0])) {
    return undefined;
  }
  const [, left, right] = value;
  if (typeof right === 'number' || typeof right === 'string') {
    return getFeatureKey(left);
  }
  return typeof left === 'number' || typeof left === 'string' ? getFeatureKey(right) : undefined;
}

/**
 * Compiles a single property value against its style-spec reference (see
 * `getStylePropertyReference`). Returns `null` and logs a warning once for a value the style spec
 * rejects, so the property is treated as unset, as MapLibre skips invalid properties.
 */
export function compileStylePropertyValue(
  propertyName: string,
  value: unknown,
  globalState?: Readonly<Record<string, unknown>>,
  root?: StyleRootName
): CompiledStyleProperty | null {
  const path = root ? `${root}.${propertyName}` : propertyName;
  const reference = getStylePropertyReference(propertyName, root);
  let compiled: any;
  try {
    // An array whose first element is not a known operator is read as a literal. That is only
    // valid for array-typed properties (`text-font`, `line-dasharray`, ...), paddings
    // (`icon-padding: [2, 4]`), number and color arrays and `text-variable-anchor-offset`.
    const takesArray =
      reference?.type === 'array' ||
      reference?.type === 'padding' ||
      reference?.type === 'numberArray' ||
      reference?.type === 'colorArray' ||
      reference?.type === 'variableAnchorOffsetCollection';
    if (Array.isArray(value) && !takesArray && !expression.isExpression(value)) {
      throw new Error(`Unknown expression "${String(value[0])}"`);
    }
    // Keep explicit fallbacks and nested object lookups under MapLibre control.
    let input = value;
    if (
      (reference?.type === 'number' && typeof reference.default === 'number') ||
      (reference?.type === 'color' && typeof reference.default === 'string')
    ) {
      const key = getRequiredComparisonKey(value);
      if (key !== undefined) {
        input = ['case', ['==', ['get', key], null], reference.default, value];
      } else if (getFeatureKey(value) !== undefined) {
        input = ['coalesce', value, reference.default];
      }
    }
    compiled = expression.normalizePropertyExpression(
      input as any,
      path,
      reference as any,
      globalState as Record<string, unknown> | undefined
    );
  } catch (error) {
    warnInvalidValue(path, value, error);
    return null;
  }
  const readsGeometry = isReadingGeometry(value);
  const kind: string = compiled.kind;
  let zoomInterpolation: InterpolationType | null = compiled.interpolationType ?? null;
  if (kind === 'composite' && value && typeof value === 'object' && 'stops' in value) {
    // A legacy composite function evaluates its zoom axis exponentially, even when the compiler
    // reports linear interpolation. The default base of 1 gives linear interpolation.
    const base = 'base' in value && typeof value.base === 'number' ? value.base : 1;
    zoomInterpolation = base === 1 ? {name: 'linear'} : {name: 'exponential', base};
  }

  return {
    isLayout: getStylePropertyType(propertyName) === 'layout',
    isZoomDependent: kind === 'camera' || kind === 'composite',
    isFeatureDependent: kind === 'source' || kind === 'composite',
    isStateDependent: Boolean(compiled.isStateDependent),
    isGlobalStateDependent: Boolean(compiled.globalStateRefs?.size),
    zoomInterpolation,
    zoomStops: compiled.zoomStops ?? [],
    evaluate: (zoom, feature, availableImages, featureState) => {
      const evaluationFeature = toEvaluationFeature(feature);
      const geometry = readsGeometry && feature ? getTileGeometry(feature) : undefined;
      return toPlainValue(
        compiled.evaluate(
          {zoom},
          addEvaluationGeometry(evaluationFeature, geometry) as any,
          featureState as any,
          geometry?.index,
          availableImages
        )
      );
    },
    evaluateWithGlobals: (globals, feature) =>
      toPlainValue(compiled.evaluate(globals as any, toEvaluationFeature(feature) as any)),
    evaluateForTransition: zoom => toTransitionValue(compiled.evaluate({zoom}))
  };
}

/** The clamped blend between two attribute zooms. A discrete zoom curve holds its lower value. */
export function getZoomInterpolationFactor(
  interpolation: InterpolationType | null,
  zoom: number,
  lower: number,
  upper: number
): number {
  if (!interpolation || zoom <= lower) {
    return 0;
  }
  if (zoom >= upper) {
    return 1;
  }
  return Math.max(0, Math.min(1, Interpolate.interpolationFactor(interpolation, zoom, lower, upper)));
}

/**
 * Returns a compiled `paint` or `layout` property of a style layer, or `null` when the layer
 * does not set it. Compilation is cached per style layer object and property; the cached entry is
 * reused only while the layer still holds the same value, so editing a property in place
 * recompiles it. `["global-state", ...]` reads the state bound to the value or to the layer object
 * (see `bindStyleGlobalState`), or `null` without one.
 */
export function getCompiledStyleProperty(
  styleLayer: StyleLayerLike,
  propertyName: string
): CompiledStyleProperty | null {
  let layerCache = compiledPropertyCache.get(styleLayer);
  if (!layerCache) {
    layerCache = new Map();
    compiledPropertyCache.set(styleLayer, layerCache);
  }

  let entry = layerCache.get(propertyName);
  const propertyType = entry?.propertyType ?? getStylePropertyType(propertyName);
  const value = styleLayer[propertyType]?.[propertyName];
  if (!entry || entry.value !== value) {
    entry = {
      propertyType,
      value,
      compiled:
        value === undefined
          ? null
          : compileStylePropertyValue(
              propertyName,
              value,
              getBoundGlobalState(value) ?? getBoundGlobalState(styleLayer)
            )
    };
    layerCache.set(propertyName, entry);
  }
  return entry.compiled;
}

/** The stops of an interpolated color ramp: each stop's input, and its color. */
export type ColorRampStops = {
  inputs: number[];
  /** Premultiplied RGBA in 0-1, as MapLibre GL JS's `Color` stores it. */
  colors: [number, number, number, number][];
};

/**
 * The stops of a color ramp property, such as `color-relief-color`, as MapLibre GL JS reads them:
 * the inputs of an `interpolate` (or `interpolate-hcl`, `interpolate-lab`) expression, and the
 * colors it evaluates to at each. `null` for any other value, such as a `step` expression or a
 * constant color, which MapLibre draws transparent. An invalid value logs a warning once. The colors
 * read `["global-state", key]` from `globalState`. A color that has no value is transparent.
 */
export function getColorRampStops(
  propertyName: string,
  value: unknown,
  inputName: string,
  globalState?: Readonly<Record<string, unknown>>
): ColorRampStops | null {
  if (value === undefined) {
    return null;
  }
  const reference = getStylePropertyReference(propertyName);
  const compiled = expression.createPropertyExpression(
    value as any,
    propertyName,
    reference as any,
    globalState as Record<string, unknown> | undefined
  );
  if (compiled.result !== 'success') {
    warnInvalidValue(propertyName, value, compiled.value.map(error => error.message).join(', '));
    return null;
  }
  const ramp = compiled.value as any;
  const interpolate = ramp.kind === 'constant' ? ramp._styleExpression?.expression : null;
  if (!(interpolate instanceof Interpolate)) {
    return null;
  }
  const inputs = [...interpolate.labels];
  // An interpolation has no value at a stop when the color of the next stop has none. The
  // expression with this one stop then gives its color.
  const evaluateStop = (index: number): Color | null => {
    const [operator, type, input, ...stops] = value as unknown[];
    const stop = expression.createPropertyExpression(
      [operator, type, input, ...stops.slice(2 * index, 2 * index + 2)] as any,
      propertyName,
      reference as any,
      globalState as Record<string, unknown> | undefined
    );
    return stop.result === 'success'
      ? ((stop.value as any).evaluate({[inputName]: inputs[index]}) as Color | null)
      : null;
  };
  const colors = inputs.map((input, index) => {
    const color =
      (ramp.evaluate({[inputName]: input}) as Color | null) ?? evaluateStop(index) ?? Color.transparent;
    return [color.r, color.g, color.b, color.a] as [number, number, number, number];
  });
  return {inputs, colors};
}

/**
 * Compiles a style-spec filter into a feature predicate, cached per filter array. The cached
 * predicate is reused only while the array's contents are unchanged, so a filter edited in place
 * is recompiled. A filter the style spec rejects logs a warning once and matches no features.
 * `["global-state", ...]` reads the state bound to the filter array (see `bindStyleGlobalState`).
 */
export function compileStyleFilter(filter: unknown): StyleFilter {
  return getCompiledFilter(filter).compiled;
}

/**
 * Compiles a style-spec filter as `compileStyleFilter` does, for features made once with
 * `toStyleEvaluationFeature` and reused for each filter. It also gives the conditions that each
 * selected feature meets, so a caller can skip the evaluation of other features. `snapshot` is
 * `JSON.stringify(filter)` when the caller has it.
 */
export function compileStyleFilterEvaluator(
  filter: unknown,
  snapshot?: string
): StyleFilterEvaluator {
  return getCompiledFilter(filter, snapshot).evaluator;
}

/** Finds the names of the expressions that read the camera in the JSON of a filter. */
const CAMERA_EXPRESSION_PATTERN = /"(?:pitch|bearing|distance-from-camera)"/;

/**
 * The compiled filter of a symbol layer if it reads the camera, else null. A filter without the names of
 * the camera expressions is not compiled for this. `snapshot` is `JSON.stringify(filter)`.
 */
export function getCameraFilter(
  filter: unknown,
  snapshot: string = JSON.stringify(filter)
): StyleFilterEvaluator | null {
  if (!Array.isArray(filter) || !CAMERA_EXPRESSION_PATTERN.test(snapshot)) {
    return null;
  }
  const evaluator = compileStyleFilterEvaluator(filter, snapshot);
  return evaluator.readsCamera ? evaluator : null;
}

const symbolTileFilters = new WeakMap<object, {snapshot: string; filter: unknown}>();

/**
 * The part of a symbol layer's filter that a tile applies, as in MapLibre GL JS: the filter itself, or
 * for a filter that reads the camera, the conditions of its outer `all` that do not read it. Undefined
 * if no condition is left. A placement of the labels applies the complete filter (see
 * `getCameraFilter`). `snapshot` is `JSON.stringify(filter)`. The result is the same array while the
 * contents of the filter do not change, and reads the global state that the filter reads.
 */
export function getSymbolTileFilter(filter: unknown, snapshot: string): unknown {
  if (!getCameraFilter(filter, snapshot)) {
    return filter;
  }
  const key = filter as object;
  const cached = symbolTileFilters.get(key);
  if (cached?.snapshot === snapshot) {
    return cached.filter;
  }
  // A copy, so that an edit of a condition in place does not change the filter of this snapshot.
  const tileFilter = getCameraIndependentFilter(JSON.parse(snapshot), 'filter');
  const globalState = getBoundGlobalState(filter);
  if (tileFilter && globalState) {
    bindStyleGlobalState(tileFilter as object, globalState);
  }
  symbolTileFilters.set(key, {snapshot, filter: tileFilter});
  return tileFilter;
}

function getCompiledFilter(
  filter: unknown,
  knownSnapshot?: string
): {compiled: StyleFilter; evaluator: StyleFilterEvaluator} {
  const isCacheable = Boolean(filter) && typeof filter === 'object';
  const snapshot = isCacheable ? (knownSnapshot ?? JSON.stringify(filter)) : '';
  const cached = isCacheable ? compiledFilterCache.get(filter as object) : undefined;
  if (cached && cached.snapshot === snapshot) {
    return cached;
  }

  let compiled: StyleFilter;
  let evaluator: StyleFilterEvaluator;
  try {
    const globalState = isCacheable ? boundGlobalStates.get(filter as object) : undefined;
    const {filter: filterFn, needGeometry, needCamera} = featureFilter(
      filter as any,
      'filter',
      globalState as Record<string, unknown>
    );
    const isExpression = expression.isExpressionFilter(filter);
    const key = isExpression ? getRequiredComparisonKey(filter) : undefined;
    // A failed type assertion rejects the entire filter, even inside a negation.
    const evaluate = (
      globalProperties: Record<string, unknown>,
      feature: StyleEvaluationFeature,
      geometry?: TileGeometry
    ): boolean =>
      (key === undefined || feature.properties[key] != null) &&
      (needGeometry
        ? filterFn(
            globalProperties as any,
            addEvaluationGeometry(feature, geometry) as any,
            geometry?.index as any
          )
        : filterFn(globalProperties as any, feature as any));
    compiled = (globalProperties, feature) =>
      evaluate(
        globalProperties,
        toStyleEvaluationFeature(feature),
        needGeometry ? getTileGeometry(feature) : undefined
      );
    const conditions: StyleFilterCondition[] = [];
    collectFilterConditions(filter, isExpression, conditions);
    evaluator = {evaluate, conditions, readsGeometry: needGeometry, readsCamera: needCamera};
  } catch (error) {
    warnInvalidValue('filter', filter, error);
    compiled = () => false;
    evaluator = {evaluate: () => false, conditions: [], readsGeometry: false, readsCamera: false};
  }

  const entry = {snapshot, compiled, evaluator};
  if (isCacheable) {
    compiledFilterCache.set(filter as object, entry);
  }
  return entry;
}

/**
 * Compiles an expression of a GeoJSON source: its `filter`, whose `type` is `boolean`, or an
 * expression of its `clusterProperties`. As in MapLibre GL JS, it reads the GeoJSON feature as it
 * is in the data of the source, before the tiles are cut: `["geometry-type"]` is `"Feature"`,
 * `["zoom"]` is 0, and a filter in the legacy syntax is not valid. The value is `null` where the
 * expression fails, and it can be an object of the style specification, such as a `Color` (see
 * `toPlainValue`). Throws if the expression is not valid; `path` names it in the error.
 */
export function compileSourceExpression(
  value: unknown,
  path: string,
  type?: 'boolean'
): (feature: unknown, accumulated?: unknown) => unknown {
  const specification = type && {
    type,
    'property-type': 'data-driven',
    overridable: false,
    transition: false
  };
  const compiled = createExpression(value, path, specification as any);
  if (compiled.result === 'error') {
    throw new Error(
      `Invalid ${path}: ${compiled.value.map(({key, message}) => `${key} ${message}`.trim()).join(', ')}`
    );
  }
  // One object for all evaluations: a source can have hundreds of thousands of features.
  const globals: {zoom: number; accumulated: unknown} = {zoom: 0, accumulated: null};
  return (feature, accumulated = null) => {
    globals.accumulated = accumulated;
    return compiled.value.evaluate(globals as any, feature as any);
  };
}

/** A literal that a filter can compare a property with by identity. */
function isComparableLiteral(value: unknown): boolean {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
}

/**
 * The key of an expression that reads a feature value: a property name for `["get", name]`,
 * `null` for `["geometry-type"]`, or `undefined` for any other expression.
 */
function getExpressionInputKey(value: unknown): string | null | undefined {
  if (Array.isArray(value) && value.length === 1 && value[0] === 'geometry-type') {
    return null;
  }
  return getFeatureKey(value);
}

/**
 * Adds the conditions that every feature selected by `filter` meets (see
 * `StyleFilterCondition`). Each child of `all` must be true, so each child's condition is a
 * condition of the filter. Only forms whose result is `false` for every other value are used:
 * `==` with a literal, `in` with literals and `match` with a `false` fallback. A runtime error
 * also gives `false`. Other forms add no condition.
 */
function collectFilterConditions(
  filter: unknown,
  isExpression: boolean,
  conditions: StyleFilterCondition[]
): void {
  if (!Array.isArray(filter)) {
    return;
  }
  if (filter[0] === 'all') {
    for (let index = 1; index < filter.length; index++) {
      collectFilterConditions(filter[index], isExpression, conditions);
    }
    return;
  }
  const condition = isExpression
    ? getExpressionFilterCondition(filter)
    : getLegacyFilterCondition(filter);
  if (condition) {
    conditions.push(condition);
  }
}

/** The condition of a legacy `["==", key, value]` or `["in", key, ...values]` filter. */
function getLegacyFilterCondition(filter: unknown[]): StyleFilterCondition | null {
  const [operator, property] = filter;
  if (typeof property !== 'string' || property === '$id') {
    return null;
  }
  const key = property === '$type' ? null : property;
  if (operator === '==' && filter.length === 3 && isComparableLiteral(filter[2])) {
    return {key, values: [filter[2]]};
  }
  if (operator === 'in') {
    const values = filter.slice(2);
    return values.every(isComparableLiteral) ? {key, values} : null;
  }
  return null;
}

/**
 * The condition of an expression filter: `["==", input, literal]` (either order),
 * `["in", input, ["literal", [...]]]` or `["match", input, labels, output, ..., false]`, where
 * `input` is `["get", name]` or `["geometry-type"]`.
 */
function getExpressionFilterCondition(filter: unknown[]): StyleFilterCondition | null {
  const operator = filter[0];
  if (operator === '==' && filter.length === 3) {
    const [, left, right] = filter;
    const leftKey = getExpressionInputKey(left);
    if (leftKey !== undefined && isComparableLiteral(right)) {
      return {key: leftKey, values: [right]};
    }
    const rightKey = getExpressionInputKey(right);
    if (rightKey !== undefined && isComparableLiteral(left)) {
      return {key: rightKey, values: [left]};
    }
    return null;
  }
  if (operator === 'in' && filter.length === 3) {
    const key = getExpressionInputKey(filter[1]);
    const haystack = filter[2];
    if (
      key !== undefined &&
      Array.isArray(haystack) &&
      haystack.length === 2 &&
      haystack[0] === 'literal' &&
      Array.isArray(haystack[1]) &&
      haystack[1].every(isComparableLiteral)
    ) {
      return {key, values: haystack[1]};
    }
    return null;
  }
  // `["match", input, label, output, ..., fallback]`: an odd length of at least 5.
  if (operator === 'match' && filter.length >= 5 && filter.length % 2 === 1) {
    const key = getExpressionInputKey(filter[1]);
    if (key === undefined || filter[filter.length - 1] !== false) {
      return null;
    }
    const values: unknown[] = [];
    for (let index = 2; index < filter.length - 1; index += 2) {
      const label = filter[index];
      const labels = Array.isArray(label) ? label : [label];
      if (!labels.every(isComparableLiteral)) {
        return null;
      }
      // A label whose output is `false` selects nothing.
      if (filter[index + 1] !== false) {
        values.push(...labels);
      }
    }
    return {key, values};
  }
  return null;
}

/** A style's `light`, evaluated at one zoom. Colors are `[r, g, b, a]`, RGB in 0-255. */
export type EvaluatedStyleLight = {
  anchor: unknown;
  position: unknown;
  color: unknown;
  intensity: unknown;
  /** Undefined where the style does not set it: the specification has no default. */
  'ambient-color': unknown;
  /** As `ambient-color`. */
  'ambient-intensity': unknown;
};

const LIGHT_PROPERTIES = [
  'anchor',
  'position',
  'color',
  'intensity',
  'ambient-color',
  'ambient-intensity'
] as const;

/** The compiled properties per `light` or `sky` object, `null` where it does not set a valid value. */
const compiledRootCache = new WeakMap<object, Map<string, CompiledStyleProperty | null>>();

/**
 * Evaluates a property of a style's `light` or `sky` at a zoom. A property the style does not set,
 * or sets to a value the style spec rejects (logged once), takes the spec's default.
 * `["global-state", ...]` reads the state bound to the object (see `bindStyleGlobalState`).
 */
function evaluateRootProperty(
  root: StyleRootName,
  values: unknown,
  name: string,
  zoom: number
): unknown {
  if (!values || typeof values !== 'object') {
    return getStylePropertyDefault(name, root);
  }
  let compiled = compiledRootCache.get(values);
  if (!compiled) {
    compiled = new Map();
    compiledRootCache.set(values, compiled);
  }
  let property = compiled.get(name);
  if (property === undefined) {
    const value = (values as Record<string, unknown>)[name];
    property =
      value === undefined
        ? null
        : compileStylePropertyValue(name, value, getBoundGlobalState(values), root);
    compiled.set(name, property);
  }
  return property?.evaluate(zoom) ?? getStylePropertyDefault(name, root);
}

/** Evaluates a style's `light` at a zoom, property by property (see `evaluateRootProperty`). */
export function evaluateStyleLight(light: unknown, zoom: number): EvaluatedStyleLight {
  const evaluated = {} as EvaluatedStyleLight;
  for (const name of LIGHT_PROPERTIES) {
    evaluated[name] = evaluateRootProperty('light', light, name, zoom);
  }
  return evaluated;
}

/**
 * A style's `sky`, evaluated at one zoom. Colors are `[r, g, b, a]`, RGB in 0-255 and not
 * premultiplied; blends are numbers in 0-1.
 */
export type EvaluatedStyleSky = {
  'sky-color': [number, number, number, number];
  'horizon-color': [number, number, number, number];
  'fog-color': [number, number, number, number];
  'sky-horizon-blend': number;
  'horizon-fog-blend': number;
  'fog-ground-blend': number;
  'atmosphere-blend': number;
};

const SKY_PROPERTIES = [
  'sky-color',
  'horizon-color',
  'fog-color',
  'sky-horizon-blend',
  'horizon-fog-blend',
  'fog-ground-blend',
  'atmosphere-blend'
] as const;

/**
 * Evaluates a style's `sky` at a zoom, property by property (see `evaluateRootProperty`), as
 * MapLibre GL JS evaluates it. A value of the wrong type also takes the default, and blends are
 * clamped to 0-1.
 */
export function evaluateStyleSky(sky: unknown, zoom: number): EvaluatedStyleSky {
  const evaluated = {} as Record<string, unknown>;
  for (const name of SKY_PROPERTIES) {
    const value = evaluateRootProperty('sky', sky, name, zoom);
    const defaultValue = getStylePropertyDefault(name, 'sky');
    if (Array.isArray(defaultValue)) {
      evaluated[name] = Array.isArray(value) && value.length === 4 ? value : defaultValue;
    } else {
      evaluated[name] = Number.isFinite(value)
        ? Math.min(Math.max(value as number, 0), 1)
        : defaultValue;
    }
  }
  return evaluated as EvaluatedStyleSky;
}
