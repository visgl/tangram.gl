// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {CompiledStyleProperty} from './style-expression';

/**
 * The halo width, in pixels, of the data of symbols whose halo width depends on the zoom only. It is
 * small, because the data of a label has a halo of at most a quarter of its text size.
 */
const DATA_HALO_WIDTH = 1 / 16;

/** The values that the data of symbols has for paint that depends on the zoom only. */
const DATA_PAINT = {
  color: [0, 0, 0, 1],
  opacity: 1,
  'halo-color': [0, 0, 0, 1],
  'halo-width': DATA_HALO_WIDTH,
  'halo-blur': 1
};

/** The paint of the text or of the icons of a style layer that `SymbolPaint` can take. */
export const SYMBOL_PAINT_NAMES = Object.keys(DATA_PAINT);

const DATA_VALUES = new Map<string, unknown>(
  ['text', 'icon'].flatMap(part =>
    Object.entries(DATA_PAINT).map(([name, value]): [string, unknown] => [`${part}-${name}`, value])
  )
);

/**
 * The value that the data of symbols has for a paint property that depends on the zoom only. The
 * shaders take the value at the zoom of the view (see `SymbolPaint`): they replace the color of the
 * data, and multiply its other values. Undefined for any other property. A value that reads the
 * state of a feature depends on the feature.
 */
export function getSymbolPaintDataValue(
  propertyName: string,
  {isZoomDependent, isFeatureDependent}: CompiledStyleProperty
): unknown {
  return isZoomDependent && !isFeatureDependent ? DATA_VALUES.get(propertyName) : undefined;
}

/** MapLibre GL JS does not draw a symbol with a lower opacity. */
const MIN_OPACITY = 0.1;

/** The opacity in 0-1 that a symbol is drawn with, for a value of `text-opacity` or `icon-opacity`. */
export function getSymbolOpacity(value: unknown): number {
  const opacity = Math.min(Number(value ?? 1), 1);
  return opacity >= MIN_OPACITY ? opacity : 0;
}

type ColorValue = [number, number, number, number];

/** The uniforms that draw symbols in the paint of one zoom. */
export type SymbolPaintUniforms = {
  /**
   * RGBA in 0-1. It replaces the color of the data, and its alpha multiplies the alpha of the data.
   * A negative alpha keeps the color of the data.
   */
  color: ColorValue;
  /** The color of the halo, as `color`. */
  haloColor: ColorValue;
  /** The factors of the width and of the blur of the halo. */
  haloSize: [number, number];
  /** The factor of the alpha of a symbol. */
  opacity: number;
  /** The factor of the alpha of its halo. */
  haloOpacity: number;
};

const COLOR_OF_DATA: ColorValue = [0, 0, 0, -1];

/** The uniforms that draw symbols in the paint of their data. */
export const DATA_PAINT_UNIFORMS: SymbolPaintUniforms = {
  color: COLOR_OF_DATA,
  haloColor: COLOR_OF_DATA,
  haloSize: [1, 1],
  opacity: 1,
  haloOpacity: 1
};

function getColorValue(value: unknown): ColorValue {
  if (!Array.isArray(value)) {
    return COLOR_OF_DATA;
  }
  const [red, green, blue, alpha] = value;
  return [red / 255, green / 255, blue / 255, alpha];
}

function getFactor(value: unknown, dataValue: number): number {
  return value === undefined ? 1 : Math.max(0, Number(value) / dataValue) || 0;
}

/**
 * The paint of the text or of the icons of a style layer that depends on the zoom only. As in
 * MapLibre GL JS, it changes with each zoom of the view, and the data of the symbols does not change.
 */
export class SymbolPaint {
  private current: {zoom: number; uniforms: SymbolPaintUniforms} | null = null;

  /** `properties` are in the order of `SYMBOL_PAINT_NAMES`, with null where the data has the value. */
  constructor(readonly properties: readonly (CompiledStyleProperty | null)[]) {}

  /** The uniforms at the zoom of a view. */
  getUniforms(zoom: number): SymbolPaintUniforms {
    if (this.current?.zoom !== zoom) {
      this.current = {zoom, uniforms: this.evaluateUniforms(zoom)};
    }
    return this.current.uniforms;
  }

  private evaluateUniforms(zoom: number): SymbolPaintUniforms {
    const values = this.properties.map(property => property?.evaluate(zoom));
    const [color, opacityValue, haloColor, haloWidth, haloBlur] = values;
    const opacity = getSymbolOpacity(opacityValue);
    const haloSize: [number, number] = [
      getFactor(haloWidth, DATA_HALO_WIDTH),
      getFactor(haloBlur, 1)
    ];
    return {
      color: getColorValue(color),
      haloColor: getColorValue(haloColor),
      haloSize,
      opacity,
      // MapLibre GL JS draws no halo with a width of 0.
      haloOpacity: haloSize[0] > 0 ? opacity : 0
    };
  }
}
