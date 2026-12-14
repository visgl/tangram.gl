// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/* eslint-disable import/no-extraneous-dependencies */
import {describe, expect, test, vi} from 'vitest';
import {Color} from '@maplibre/maplibre-gl-style-spec';
import {colorToArray, filterFeatures, parseProperties} from '../src/mapbox-style';
import {resolveBasemapStyle} from '../src/style-resolver';
import {compileStylePropertyValue, getStylePropertyDefault} from '../src/style-expression';

function evaluatePaint(paint: Record<string, unknown>, zoom: number) {
  return Object.assign({}, ...parseProperties({id: 'layer', type: 'line', paint}, {zoom}));
}

describe('style-spec evaluation', () => {
  test.each(['fill-extrusion-height', 'fill-extrusion-base'])(
    '%s uses zero without a type warning when a feature has no height',
    name => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const input = ['get', 'metres'];
        const height = compileStylePropertyValue(name, input)!;
        expect(height.isFeatureDependent).toBe(true);
        expect(height.evaluate(13, {properties: {}})).toBe(0);
        expect(height.evaluateWithGlobals({zoom: 14}, {properties: {metres: null}})).toBe(0);
        expect(height.evaluate(14, {properties: {metres: 7.5}})).toBe(7.5);
        expect(height.evaluate(13, {properties: {metres: 0}})).toBe(0);
        expect(input).toEqual(['get', 'metres']);
        expect(warn).not.toHaveBeenCalled();
      } finally {
        warn.mockRestore();
      }
    }
  );

  test('extrusion height keeps explicit fallbacks, object lookups and feature state', () => {
    const name = 'fill-extrusion-height';
    const feature = {properties: {roof: {height: 7}}};
    const fallback = compileStylePropertyValue(name, ['coalesce', ['get', 'height'], 5])!;
    expect(fallback.evaluate(13, feature)).toBe(5);
    const nested = compileStylePropertyValue(name, ['get', 'height', ['get', 'roof']])!;
    expect(nested.evaluate(14, feature)).toBe(7);
    const state = compileStylePropertyValue(name, ['feature-state', 'height'])!;
    expect(state.isStateDependent).toBe(true);
    expect(state.evaluate(14, feature, undefined, {height: 12})).toBe(12);
    expect(state.evaluate(14, feature, undefined, {height: 18})).toBe(18);
  });

  test('colors evaluate to [r, g, b, a] with RGB in 0-255 and alpha in 0-1', () => {
    const {'line-color': color} = evaluatePaint({'line-color': 'rgba(255, 128, 0, 0.5)'}, 0);
    expect(color).toHaveLength(4);
    expect(color[0]).toBeCloseTo(255, 6);
    expect(color[1]).toBeCloseTo(128, 6);
    expect(color[2]).toBeCloseTo(0, 6);
    expect(color[3]).toBeCloseTo(0.5, 6);
  });

  test('paddings evaluate to [top, right, bottom, left], from one to four values', () => {
    const evaluate = (value: unknown, properties = {}) =>
      compileStylePropertyValue('icon-padding', value)?.evaluate(12, {properties});
    expect(evaluate(2)).toEqual([2, 2, 2, 2]);
    expect(evaluate([1, 2])).toEqual([1, 2, 1, 2]);
    expect(evaluate([1, 2, 3])).toEqual([1, 2, 3, 2]);
    expect(evaluate([1, 2, 3, 4])).toEqual([1, 2, 3, 4]);
    expect(evaluate(['get', 'padding'], {padding: [3, 6]})).toEqual([3, 6, 3, 6]);
    expect(getStylePropertyDefault('icon-padding')).toEqual([2, 2, 2, 2]);
  });

  test('a fully transparent color evaluates to [0, 0, 0, 0]', () => {
    expect(colorToArray(Color.parse('rgba(255, 0, 0, 0)')!)).toEqual([0, 0, 0, 0]);
  });

  test('legacy zoom functions with stops interpolate', () => {
    const paint = {
      'line-width': {
        stops: [
          [0, 1],
          [10, 5]
        ]
      }
    };
    expect(evaluatePaint(paint, 5)['line-width']).toBeCloseTo(3, 6);
    expect(evaluatePaint(paint, 10)['line-width']).toBeCloseTo(5, 6);
  });

  test('expression and legacy filters select the same features', () => {
    const features = [
      {type: 2, properties: {class: 'minor'}},
      {type: 2, properties: {class: 'major'}}
    ];
    const expression = filterFeatures({features, filter: ['==', ['get', 'class'], 'major']});
    const legacy = filterFeatures({features, filter: ['==', 'class', 'major']});
    expect(expression).toEqual([features[1]]);
    expect(legacy).toEqual([features[1]]);
  });

  test('layers with ref inherit the referenced layer properties', async () => {
    const style = await resolveBasemapStyle({
      version: 8,
      sources: {base: {type: 'vector', tiles: ['https://example.com/{z}/{x}/{y}.pbf']}},
      layers: [
        {id: 'roads', type: 'line', source: 'base', 'source-layer': 'roads'},
        {id: 'roads-casing', ref: 'roads', paint: {'line-width': 4}}
      ]
    });
    expect(style.layers[1]).toMatchObject({
      id: 'roads-casing',
      type: 'line',
      source: 'base',
      'source-layer': 'roads'
    });
  });
});
