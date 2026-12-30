// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {
  type CompiledStyleProperty,
  getZoomInterpolationFactor,
  type StyleFeature
} from './style-expression';

/** The sizes of a symbol between two integer zooms. */
type SymbolSizes = {
  /** The size at the next integer zoom (see `SymbolSize.getLayoutSize`). */
  layoutSize: number;
  /** The size that the data of the symbol has (see `SymbolSize.getDataSize`). */
  dataSize: number;
  /** Two drawn sizes over `dataSize` (see `SymbolSize.getRange`). */
  range: [number, number];
};

/** What the shaders need to draw symbols at their size at the zoom of a view. */
export type SymbolZoomScale = {
  /** The size of every symbol over the size of its data. */
  scale: number;
  /** Where the size of a symbol is in its own range: 0 at the first value, and 1 at the second. */
  factor: number;
};

const ONE: [number, number] = [1, 1];

/**
 * `text-size` or `icon-size` of a style layer from an integer zoom to the next one, as MapLibre GL
 * JS draws it. The size of a symbol changes with each zoom of the view, but its data does not: the
 * shaders scale it (see `getZoomScale`).
 *
 * - A size that depends on the zoom only is that at the zoom of the view, and at most the size at
 *   the next integer zoom.
 * - A size that also depends on the feature is interpolated between the sizes at two zoom stops:
 *   the last one up to the integer zoom, and the first one from the next integer zoom on.
 */
export class SymbolSize {
  /** The zoom stops of a size that depends on the zoom and on the feature. */
  private readonly stops: [number, number];
  private readonly featureSizes = new WeakMap<object, SymbolSizes>();
  /** The sizes of every symbol, when they do not depend on the feature. */
  private layerSizes: SymbolSizes | null = null;
  private zoomScale: {zoom: number; value: SymbolZoomScale} | null = null;

  /**
   * `property` is the style property, or null for a layer that does not set it, and `zoom` is the
   * integer zoom.
   */
  constructor(
    readonly property: CompiledStyleProperty | null,
    private readonly defaultSize: number,
    readonly zoom: number
  ) {
    const stops = property?.zoomStops ?? [];
    this.stops = [
      stops.filter(stop => stop <= zoom).pop() ?? stops[0],
      stops.find(stop => stop >= zoom + 1) ?? stops[stops.length - 1]
    ];
  }

  /** Whether each symbol has a range of its own (see `getRange`). */
  get hasFeatureRanges(): boolean {
    return Boolean(this.property?.isZoomDependent && this.property.isFeatureDependent);
  }

  /**
   * The size at the next integer zoom, for which MapLibre GL JS makes the collision boxes and the
   * icons fitted to text.
   */
  getLayoutSize(feature?: StyleFeature): number {
    return this.getSizes(feature).layoutSize;
  }

  /**
   * The size that the data of a symbol has: the layout size. Where that is 0, but the symbol has
   * another size before that zoom, it is the larger one of those at the two zoom stops.
   */
  getDataSize(feature?: StyleFeature): number {
    return this.getSizes(feature).dataSize;
  }

  /** The sizes at the two zoom stops over the size of the data. `[1, 1]` without such stops. */
  getRange(feature?: StyleFeature): [number, number] {
    return this.getSizes(feature).range;
  }

  /** The drawn size of all symbols at the zoom of a view, or null if it depends on the feature. */
  getLayerSize(zoom: number): number | null {
    return this.property?.isFeatureDependent
      ? null
      : Math.min(this.evaluate(zoom), this.getDataSize());
  }

  /** The scale of the symbols at the zoom of a view. */
  getZoomScale(zoom: number): SymbolZoomScale {
    if (this.zoomScale?.zoom !== zoom) {
      this.zoomScale = {zoom, value: this.evaluateZoomScale(zoom)};
    }
    return this.zoomScale.value;
  }

  /** The size at which a symbol is drawn at the zoom of a view, over the size that its data has. */
  getScale(feature: StyleFeature | undefined, zoom: number): number {
    const [lower, upper] = this.getRange(feature);
    const {scale, factor} = this.getZoomScale(zoom);
    return scale * (lower + (upper - lower) * factor);
  }

  private evaluate(zoom: number, feature?: StyleFeature): number {
    return Math.max(0, Number(this.property?.evaluate(zoom, feature) ?? this.defaultSize)) || 0;
  }

  private evaluateZoomScale(zoom: number): SymbolZoomScale {
    const {property} = this;
    if (!property?.isZoomDependent) {
      return {scale: 1, factor: 0};
    }
    if (this.hasFeatureRanges) {
      const factor = getZoomInterpolationFactor(property.zoomInterpolation, zoom, ...this.stops);
      return {scale: 1, factor};
    }
    const dataSize = this.getDataSize();
    return {scale: dataSize > 0 ? Math.min(this.evaluate(zoom) / dataSize, 1) : 1, factor: 0};
  }

  private getSizes(feature?: StyleFeature): SymbolSizes {
    if (!this.property?.isFeatureDependent) {
      this.layerSizes ||= this.evaluateSizes();
      return this.layerSizes;
    }
    let sizes = feature && this.featureSizes.get(feature);
    if (!sizes) {
      sizes = this.evaluateSizes(feature);
      if (feature) {
        this.featureSizes.set(feature, sizes);
      }
    }
    return sizes;
  }

  private evaluateSizes(feature?: StyleFeature): SymbolSizes {
    const layoutSize = this.evaluate(this.zoom + 1, feature);
    if (!this.hasFeatureRanges) {
      return {layoutSize, dataSize: layoutSize, range: ONE};
    }
    const [lower, upper] = this.stops.map(stop => this.evaluate(stop, feature));
    const dataSize = layoutSize || Math.max(lower, upper);
    const range: [number, number] = dataSize ? [lower / dataSize, upper / dataSize] : ONE;
    return {layoutSize, dataSize, range};
  }
}
