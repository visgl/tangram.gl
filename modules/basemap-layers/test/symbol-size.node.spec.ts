// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {describe, expect, test} from 'vitest';
import {getCompiledStyleProperty} from '../src/style-expression';
import {SymbolSize} from '../src/symbol-size';

const FEATURE = {properties: {size: 10}};

/** The size drawn at `zoom`, with the data of the integer zoom `dataZoom`. */
function getDrawnSize(textSize: unknown, zoom: number, dataZoom = Math.floor(zoom)): number {
  const size = createSize(textSize, dataZoom);
  return size.getDataSize(FEATURE) * size.getScale(FEATURE, zoom);
}

function createSize(textSize: unknown, zoom: number): SymbolSize {
  const styleLayer = {type: 'symbol', layout: {'text-size': textSize}};
  return new SymbolSize(getCompiledStyleProperty(styleLayer as any, 'text-size'), 16, zoom);
}

const BY_ZOOM = ['interpolate', ['linear'], ['zoom'], 4, 10, 5, 20];
const SHRINKING = ['interpolate', ['linear'], ['zoom'], 4, 20, 5, 10];
const BY_BOTH = ['interpolate', ['linear'], ['zoom'], 4, ['get', 'size'], 5, ['*', 2, ['get', 'size']]];

describe('the size of a symbol at the zoom of the view, as MapLibre GL JS draws it', () => {
  test('a size that does not depend on the zoom', () => {
    expect(new SymbolSize(null, 16, 4).getDataSize()).toBe(16);
    expect(new SymbolSize(null, 16, 4).getScale(undefined, 4.7)).toBe(1);
    expect(getDrawnSize(12, 4.7)).toBe(12);
    expect(getDrawnSize(['get', 'size'], 4.7)).toBe(10);
  });

  test('a size that depends on the zoom only follows it, up to that at the next integer zoom', () => {
    for (const zoom of [4, 4.1, 4.24, 4.9]) {
      expect(getDrawnSize(BY_ZOOM, zoom)).toBeCloseTo(10 * (zoom - 3));
      // The size at zoom 5 is the largest that the symbols of zoom 4 have.
      expect(getDrawnSize(SHRINKING, zoom)).toBeCloseTo(10);
    }
    // While the symbols of the next zoom load, those of the last one keep their largest size.
    expect(getDrawnSize(BY_ZOOM, 5.5, 4)).toBeCloseTo(20);
    expect(getDrawnSize(BY_ZOOM, 3.5, 4)).toBeCloseTo(10);
  });

  test('the size of all symbols of a layer', () => {
    expect(new SymbolSize(null, 16, 4).getLayerSize(4.7)).toBe(16);
    expect(createSize(BY_ZOOM, 4).getLayerSize(4.5)).toBe(15);
    expect(createSize(SHRINKING, 4).getLayerSize(4.5)).toBe(10);
    expect(createSize(BY_BOTH, 4).getLayerSize(4.5)).toBeNull();
  });

  test('a size that also depends on the feature is interpolated between two zoom stops', () => {
    for (const zoom of [4, 4.1, 4.24, 4.9]) {
      expect(getDrawnSize(BY_BOTH, zoom)).toBeCloseTo(10 * (zoom - 3));
    }
    expect(getDrawnSize(BY_BOTH, 5.5, 4)).toBeCloseTo(20);
    // The stops around zooms 4 to 5 are 2 and 7. The stop at 4.5 between them is not read.
    const wide = ['interpolate', ['linear'], ['zoom'], 2, ['get', 'size'], 4.5, 99, 7, 60];
    expect(getDrawnSize(wide, 4.4)).toBeCloseTo(10 + (50 * 2.4) / 5);
    // Before the first stop, and after the last one.
    expect(getDrawnSize(BY_BOTH, 1.5)).toBeCloseTo(10);
    expect(getDrawnSize(BY_BOTH, 9.5)).toBeCloseTo(20);
    const exponential = ['interpolate', ['exponential', 2], ['zoom'], 4, ['get', 'size'], 5, 40];
    expect(getDrawnSize(exponential, 4.5)).toBeCloseTo(10 + 30 * (Math.SQRT2 - 1));
  });

  test('a size with steps', () => {
    const steps = ['step', ['zoom'], 10, 4.5, 14, 5, 30];
    expect(getDrawnSize(steps, 4.4)).toBeCloseTo(10);
    expect(getDrawnSize(steps, 4.5)).toBeCloseTo(14);
    // By feature, a step inside of a zoom level has no effect before the next level.
    const featureSteps = ['step', ['zoom'], ['get', 'size'], 4.5, 14, 5, 30];
    expect(getDrawnSize(featureSteps, 4.4)).toBeCloseTo(10);
    expect(getDrawnSize(featureSteps, 4.9)).toBeCloseTo(10);
    expect(getDrawnSize(featureSteps, 5)).toBeCloseTo(30);
  });

  test('the data has the size at the next integer zoom, and no other values change with the zoom', () => {
    expect(createSize(BY_ZOOM, 4).getDataSize(FEATURE)).toBe(20);
    expect(createSize(BY_ZOOM, 4).getRange(FEATURE)).toEqual([1, 1]);
    expect(createSize(BY_ZOOM, 4).hasFeatureRanges).toBe(false);
    expect(createSize(BY_BOTH, 4).getDataSize(FEATURE)).toBe(20);
    expect(createSize(BY_BOTH, 4).getRange(FEATURE)).toEqual([0.5, 1]);
    expect(createSize(BY_BOTH, 4).hasFeatureRanges).toBe(true);
    expect(createSize(['get', 'size'], 4).hasFeatureRanges).toBe(false);
  });

  test('a size of 0 at the next integer zoom', () => {
    // A size that depends on the zoom only is at most that at the next integer zoom.
    const byZoom = createSize(['interpolate', ['linear'], ['zoom'], 4, 14, 5, 0], 4);
    expect([byZoom.getLayoutSize(FEATURE), byZoom.getDataSize(FEATURE)]).toEqual([0, 0]);
    // The other sizes are drawn before that zoom, and the shaders cannot scale a size of 0.
    const fading = ['interpolate', ['linear'], ['zoom'], 4, ['get', 'size'], 5, 0];
    const byBoth = createSize(fading, 4);
    expect([byBoth.getLayoutSize(FEATURE), byBoth.getDataSize(FEATURE)]).toEqual([0, 10]);
    expect(getDrawnSize(fading, 4.25)).toBeCloseTo(7.5);
    const hidden = createSize(['step', ['zoom'], ['*', 0, ['get', 'size']], 5, 0], 4);
    expect(hidden.getDataSize(FEATURE) * hidden.getScale(FEATURE, 4.5)).toBe(0);
  });
});
