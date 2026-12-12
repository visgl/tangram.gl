// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {FeatureStateLookup} from './feature-state';
import {
  type CompiledStyleProperty,
  getBoundGlobalStateId,
  getCompiledStyleProperty,
  type StyleFeature
} from './style-expression';

type StyleLayerLike = {
  paint?: Record<string, unknown>;
  layout?: Record<string, unknown>;
};

/**
 * Zoom step at which style values are evaluated. Layout, stepped paint and the endpoints of
 * composite paint attributes step every `STYLE_ZOOM_STEP` zoom levels.
 */
export const STYLE_ZOOM_STEP = 0.25;

/**
 * SPIKE (local only): build tile sublayers at the tile zoom, as MapLibre builds buckets. Turn it
 * on with `?tilezoom` in the page URL.
 */
export const TILE_ZOOM_SPIKE =
  typeof location !== 'undefined' && /[?&]tilezoom(?:[=&]|$)/.test(location.search);

/**
 * The zoom span between the two attribute samples of composite paint. With `TILE_ZOOM_SPIKE`,
 * the attributes hold the values at the tile zoom and the next integer zoom.
 */
export const ATTRIBUTE_ZOOM_SPAN = TILE_ZOOM_SPIKE ? 1 : STYLE_ZOOM_STEP;

/**
 * Zoom at which stepped paint and layout values are evaluated: the zoom rounded down to a
 * `STYLE_ZOOM_STEP`.
 *
 * On WebGL, supported composite paint blends attributes evaluated at the enclosing style zoom
 * steps on the GPU. Stepping keeps every tile on the same evaluation zoom, so neighbouring
 * tiles agree at their seams.
 */
export function getZoomBucket(zoom: number): number {
  return Math.floor(zoom / STYLE_ZOOM_STEP) * STYLE_ZOOM_STEP;
}

/** Uses the viewport zoom while it is within the style step of the generated sublayer. */
export function getZoomPaintZoom(viewportZoom: number, generationZoom?: number): number {
  // SPIKE: the blend factor clamps to the attribute interval, so the view zoom is always used.
  if (TILE_ZOOM_SPIKE) {
    return viewportZoom;
  }
  return generationZoom === undefined || getZoomBucket(viewportZoom) === getZoomBucket(generationZoom)
    ? viewportZoom
    : generationZoom;
}

/** Zoom at which filters are evaluated: the integer zoom, as the style spec specifies. */
export function getFilterZoom(zoom: number): number {
  return Math.floor(zoom);
}

/**
 * A key that changes whenever style evaluation or layer visibility changes: at every
 * `STYLE_ZOOM_STEP` (which includes every integer zoom, where filters change), and at every
 * fractional `minzoom`/`maxzoom` in `zoomLimits`. Layer visibility uses the exact zoom, as in
 * MapLibre, so crossing a fractional limit must regenerate sublayers too.
 */
export function getStyleZoomKey(zoom: number, zoomLimits: readonly (number | undefined)[]): string {
  const crossed = zoomLimits.filter(
    limit => limit !== undefined && !Number.isInteger(limit) && zoom >= limit
  ).length;
  return `${getZoomBucket(zoom)}:${crossed}`;
}

/** The style inputs and conversion for one paint value. */
export type PaintProperty<T> = {
  /** The style properties passed to the conversion in order. */
  names: string[];
  /** Combines the evaluated style properties into a width or color. */
  combine: (values: any[]) => T;
};

/** A paint property that supplies a layer-wide value or the curve for blending feature values. */
type ZoomPaintProperty<T> = {
  /** Evaluates the layer-wide value, or returns undefined for per-feature paint. */
  evaluate: (zoom: number) => T | undefined;
  /** Whether any of the inputs reads zoom. */
  isZoomDependent: boolean;
  /** Whether any of the inputs reads the feature or its state. */
  isFeatureDependent: boolean;
  /** The curve used to blend the lower and upper per-feature samples. */
  interpolation: CompiledStyleProperty['zoomInterpolation'];
  /** The zoom stops of that curve, or null when the inputs do not share one curve. */
  zoomStops: readonly number[] | null;
};

/**
 * Compiles the properties that supply a layer-wide value or a composite blend factor.
 * Discrete inputs are held at the lower sample's zoom. When interpolating inputs use different
 * zoom curves, the composite values blend linearly between their sampled zooms.
 */
export function compileZoomPaintProperty<T>(
  styleLayer: StyleLayerLike,
  definition: PaintProperty<T>
): ZoomPaintProperty<T> {
  const properties = definition.names.map(name => getCompiledStyleProperty(styleLayer, name));
  const zoomProperties = properties.filter(property => property?.isZoomDependent);
  const perFeature = properties.some(property => property?.isFeatureDependent);
  const interpolated = zoomProperties.filter(property => property?.zoomInterpolation);
  const curve = interpolated[0]?.zoomInterpolation ?? null;
  const curveKey = JSON.stringify(curve);
  const matchesCurve = interpolated.every(property => JSON.stringify(property?.zoomInterpolation) === curveKey);
  const constants = perFeature
    ? []
    : properties.map(property => property?.isZoomDependent ? undefined : property?.evaluate(0));
  const constant = !perFeature && !zoomProperties.length ? definition.combine(constants) : undefined;
  const evaluate = perFeature
    ? () => undefined
    : zoomProperties.length
      ? (zoom: number) =>
          definition.combine(
            properties.map((property, index) =>
              property?.isZoomDependent ? property.evaluate(zoom) : constants[index]
            )
          )
      : () => constant;
  return {
    evaluate,
    isZoomDependent: zoomProperties.length > 0,
    isFeatureDependent: perFeature,
    interpolation: perFeature ? (matchesCurve ? curve : {name: 'linear'}) : null,
    zoomStops:
      perFeature && matchesCurve && interpolated.length === 1
        ? interpolated[0]?.zoomStops ?? null
        : null
  };
}

/** A deck.gl accessor built from one or more style properties. */
export type StyleAccessor<T> = {
  /** A constant when no property depends on feature data, otherwise a per-feature function. */
  value: T | ((feature: StyleFeature) => T);
  /**
   * Set for a per-feature value, and undefined for a constant. `getStyleAccessor` gives a string
   * of the evaluation zoom (`getZoomBucket`) when the value also depends on zoom, of the feature
   * states when it reads them, of the global state when it reads it, and of the style values of
   * its properties: it changes at a zoom step, with the states, with the global state, and when a
   * style change gives new values to the same features.
   */
  updateTrigger?: number | string;
};

/** The JSON text of the style value of each compiled style property, as an update trigger names it. */
const compiledPropertyKeys = new WeakMap<CompiledStyleProperty, string>();

/**
 * A key of the style values of `propertyNames` in `styleLayer`, which changes when one of the
 * values changes. A style change by diff or a paint transition can give new paint values to the
 * same features: deck.gl then calculates the per-feature values again only for a new update
 * trigger, not for a new accessor function.
 */
function getPropertiesKey(
  styleLayer: StyleLayerLike,
  propertyNames: string[],
  properties: (CompiledStyleProperty | null)[]
): string {
  return properties
    .map((property, index) => {
      if (!property) {
        return '';
      }
      let key = compiledPropertyKeys.get(property);
      if (key === undefined) {
        const name = propertyNames[index];
        key = JSON.stringify(styleLayer.paint?.[name] ?? styleLayer.layout?.[name]) ?? '';
        compiledPropertyKeys.set(property, key);
      }
      return key;
    })
    .join('|');
}

/**
 * Builds a deck.gl accessor from style properties, evaluated at the stepped zoom
 * (`getZoomBucket`). Feature-independent values become constants. Data-driven values become
 * per-feature functions, with an update trigger that changes at each zoom step when they also
 * depend on zoom, and when their style values change (see `StyleAccessor.updateTrigger`). With
 * `featureState`, `["feature-state", ...]` reads each feature's state from it, and the update
 * trigger of a value that reads it changes with the states: only that attribute is computed
 * again, and the geometry is kept. The update trigger of a value that reads `["global-state", ...]`
 * changes with the state bound to the style layer (see `bindStyleGlobalState`).
 *
 * With `exactZoom`, the accessor evaluates the properties at the supplied zoom. With `stepZoom`,
 * discrete zoom-dependent properties are sampled at that zoom instead.
 */
export function getStyleAccessor<T>(
  styleLayer: StyleLayerLike,
  propertyNames: string[],
  zoom: number,
  combine: (values: any[]) => T,
  featureState?: FeatureStateLookup,
  {exactZoom = false, stepZoom}: {exactZoom?: boolean; stepZoom?: number} = {}
): StyleAccessor<T> {
  const properties = propertyNames.map(name => getCompiledStyleProperty(styleLayer, name));
  const isFeatureDependent = properties.some(property => property?.isFeatureDependent);
  const zoomBucket = exactZoom ? zoom : getZoomBucket(zoom);
  const evaluationZooms = properties.map(property =>
    property?.isZoomDependent && !property.zoomInterpolation ? stepZoom ?? zoomBucket : zoomBucket
  );

  if (!isFeatureDependent) {
    return {value: combine(properties.map((property, index) => property?.evaluate(evaluationZooms[index])))};
  }

  const isZoomDependent = properties.some(property => property?.isZoomDependent);
  const state = properties.some(property => property?.isStateDependent) ? featureState : undefined;
  const trigger = state
    ? `${isZoomDependent ? zoomBucket : ''}:state-${state.token}`
    : isZoomDependent ? zoomBucket : undefined;
  return {
    value: (feature: StyleFeature) => {
      const featureValues = state?.get(feature);
      return combine(
        properties.map((property, index) =>
          property?.evaluate(evaluationZooms[index], feature, undefined, featureValues)
        )
      );
    },
    updateTrigger: `${
      withGlobalStateTrigger(
        trigger,
        properties.some(property => property?.isGlobalStateDependent)
          ? getBoundGlobalStateId(styleLayer)
          : 0
      ) ?? ''
    }|${getPropertiesKey(styleLayer, propertyNames, properties)}`
  };
}

/**
 * An update trigger with the global state that the accessor reads: `["global-state", ...]` keeps
 * its expression while the state changes, and the feature data can stay the same array.
 */
function withGlobalStateTrigger(
  trigger: number | string | undefined,
  globalStateId: number
): number | string | undefined {
  return globalStateId ? `${trigger ?? ''}:global-${globalStateId}` : trigger;
}

/** Converts a style color (alpha 0-1 or 0-255) and opacity into a deck.gl RGBA color. */
export function withOpacity(
  color: number[] | null | undefined,
  opacity = 1
): [number, number, number, number] {
  if (!color) {
    return [0, 0, 0, 0];
  }

  const alpha = color.length > 3 ? (color[3] <= 1 ? color[3] * 255 : color[3]) : 255;
  return [color[0], color[1], color[2], Math.round(alpha * opacity)];
}
