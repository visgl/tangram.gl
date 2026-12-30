// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {getZoomBucket, STYLE_ZOOM_STEP} from './style-accessor';
import {type CompiledStyleProperty, getCompiledStyleProperty} from './style-expression';
import type {ResolvedBasemapStyleLayer as BasemapStyleLayer} from './style-resolver';
import {keepLastValue} from './zoom-paint-extension';

/** Gives a paint value at the zoom of a frame. */
export type PaintByZoom<T> = (zoom: number) => T;

/** A function of the zoom, and the compiled properties that it evaluates. */
type CachedPaint<T> = {properties: (CompiledStyleProperty | null)[]; getValue: PaintByZoom<T> | null};

/**
 * Returns a function that gives, for a style layer, what `combine` makes of the values of the paint
 * properties `names` at a zoom. It gives null if the value does not depend on the zoom, or if it
 * depends on the feature. The value stays the same function while the properties do, so that the
 * layers do not change.
 */
export function createPaintByZoom<T>(names: string[], combine: (values: any[]) => T) {
  const cache = new WeakMap<BasemapStyleLayer, CachedPaint<T>>();
  return (layer: BasemapStyleLayer): PaintByZoom<T> | null => {
    const properties = names.map(name => getCompiledStyleProperty(layer, name));
    const cached = cache.get(layer);
    if (cached?.properties.every((property, index) => property === properties[index])) {
      return cached.getValue;
    }
    const isByZoom =
      properties.some(property => property?.isZoomDependent) &&
      !properties.some(property => property?.isFeatureDependent);
    const getValue = isByZoom
      ? keepLastValue(zoom => combine(properties.map(property => property?.evaluate(zoom))))
      : null;
    cache.set(layer, {properties, getValue});
    return getValue;
  };
}

/** Zooms in the style step of `zoom` at which a curve of the paint property `name` can turn. */
export function getZoomsInStep(layer: BasemapStyleLayer, name: string, zoom: number): number[] {
  const bucket = getZoomBucket(zoom);
  const nextBucket = bucket + STYLE_ZOOM_STEP;
  const stops = getCompiledStyleProperty(layer, name)?.zoomStops ?? [];
  // Just before the next step: the value of a `step` expression can change there.
  return [bucket, ...stops.filter(stop => stop > bucket && stop < nextBucket), nextBucket - 1e-6];
}
