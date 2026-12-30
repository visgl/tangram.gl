// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/* eslint-disable import/no-extraneous-dependencies */
import {describe, expect, test, vi} from 'vitest';
import {LayerManager, WebMercatorViewport} from '@deck.gl/core';
import {NullDevice} from '@luma.gl/core/test-utils';
import {
  Color,
  featureFilter,
  expression,
  latest,
  type FilterSpecification,
  type ExpressionSpecification,
  type StylePropertySpecification
} from '@maplibre/maplibre-gl-style-spec';
import {BasemapLayer} from '../src/basemap-layer';
import {colorToArray, filterFeatures, parseProperties} from '../src/mapbox-style';
import {resolveBasemapStyle} from '../src/style-resolver';
import {
  compileStyleFilter,
  compileStylePropertyValue,
  getStylePropertyDefault
} from '../src/style-expression';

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

  test('["id"] is a number for an id that is a whole number in text', () => {
    const getIds = (filter: unknown) =>
      ['12', 12, '-3', '12a', 'a', 1.5, undefined].filter(id =>
        compileStyleFilter(filter)({zoom: 0}, {type: 1, id, properties: {}})
      );
    // MapLibre GL JS reads the ids of a GeoJSON source as numbers.
    expect(getIds(['==', ['id'], 12])).toEqual(['12', 12]);
    expect(getIds(['==', '$id', 12])).toEqual(['12', 12]);
    expect(getIds(['==', ['id'], -3])).toEqual(['-3']);
    // Another text is an id too, which MapLibre does not have.
    expect(getIds(['==', ['id'], 'a'])).toEqual(['a']);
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

describe('the source layer of a GeoJSON source', () => {
  /** Two layers of a GeoJSON source that name its source layer, and two layers that do not. */
  const getStyle = (color: string): any => ({
    version: 8,
    sources: {
      shapes: {type: 'geojson', data: {type: 'FeatureCollection', features: []}},
      base: {type: 'vector', tiles: ['https://example.com/{z}/{x}/{y}.pbf']}
    },
    layers: [
      {
        id: 'fill',
        type: 'fill',
        source: 'shapes',
        'source-layer': '_geojsonTileLayer',
        paint: {'fill-color': color}
      },
      {id: 'copy', ref: 'fill'},
      {id: 'other', type: 'fill', source: 'shapes', 'source-layer': 'other'},
      {id: 'vector', type: 'fill', source: 'base', 'source-layer': '_geojsonTileLayer'}
    ]
  });
  const getSourceLayers = (style: any) => style.layers.map((layer: any) => layer['source-layer']);
  const EXPECTED = [undefined, undefined, 'other', '_geojsonTileLayer'];

  test('can be named, as in MapLibre GL JS', async () => {
    const style = await resolveBasemapStyle(getStyle('#ff0000'));
    expect(getSourceLayers(style)).toEqual(EXPECTED);
  });

  test('can be named after a style update too', async () => {
    const manager = new LayerManager(new NullDevice({}), {
      viewport: new WebMercatorViewport({width: 64, height: 64, zoom: 2})
    });
    const fetch = () => new Promise(() => {});
    const update = (color: string) =>
      manager.setLayers([new BasemapLayer({id: 'basemap', style: getStyle(color), fetch} as any)]);
    const getResolvedStyle = () =>
      (manager.getLayers({layerIds: ['basemap']})[0] as any).state.resolvedStyle;
    update('#ff0000');
    await vi.waitFor(() => expect(getResolvedStyle()).toBeTruthy());
    const {sources} = getResolvedStyle();
    update('#0000ff');
    expect(getResolvedStyle().layers[0].paint).toEqual({'fill-color': '#0000ff'});
    expect(getResolvedStyle().sources).toBe(sources);
    expect(getSourceLayers(getResolvedStyle())).toEqual(EXPECTED);
    manager.setLayers([]);
    manager.finalize();
  });
});

describe('missing comparison properties', () => {
  const comparison: ExpressionSpecification = ['<=', ['get', 'ref_length'], 6];
  const liberty: ExpressionSpecification = [
    'all',
    comparison,
    ['match', ['geometry-type'], ['LineString', 'MultiLineString'], true, false],
    ['match', ['get', 'network'], ['us-highway', 'us-state'], true, false]
  ];
  const feature = (properties: Record<string, unknown>) => ({
    type: 2 as const,
    properties: {network: 'us-state', ...properties}
  });
  const rows = [
    feature({ref_length: 6}),
    feature({}),
    feature({ref_length: 0}),
    feature({ref_length: null}),
    feature({ref_length: 7}),
    feature({ref_length: 3, network: 'other'}),
    feature({ref_length: 5})
  ];

  test('keeps Liberty rows in order without a missing value warning', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const expected = featureFilter(liberty, 'filter');
      const selected = rows.filter(row => expected.filter({zoom: 12}, row));
      expect(selected).toEqual([rows[0], rows[2], rows[6]]);
      warn.mockClear();
      for (let pass = 0; pass < 2; pass++) {
        const actual = filterFeatures({
          features: rows,
          filter: liberty,
          globalProperties: {zoom: 12}
        });
        expect(actual).toEqual(selected);
        actual.forEach((row, index) => expect(row).toBe(selected[index]));
      }
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  test('uses the style default when a required numeric property is missing', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const inputs: ExpressionSpecification[] = [
        ['case', comparison, 5, 9],
        ['get', 'ref_length']
      ];
      for (const input of inputs) {
        const oracle = expression.normalizePropertyExpression(
          input,
          'line-width',
          latest.paint_line['line-width'] as StylePropertySpecification
        );
        const expected = rows.map(row => oracle.evaluate({zoom: 12}, row));
        warn.mockClear();
        const property = compileStylePropertyValue('line-width', input)!;
        expect(property.isFeatureDependent).toBe(true);
        expect(rows.map(row => property.evaluate(12, row))).toEqual(expected);
        expect(rows.map(row => property.evaluateWithGlobals({zoom: 12}, row))).toEqual(expected);
        expect(expected[1]).toBe(1);
        expect(warn).not.toHaveBeenCalled();
      }
    } finally {
      warn.mockRestore();
    }
  });

  test('uses the default color only when the required property is missing', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const color = compileStylePropertyValue('line-color', ['get', 'color'])!;
      const byLength = compileStylePropertyValue('line-color', ['case', comparison, 'red', 'blue'])!;
      expect(color.evaluate(12, feature({}))).toEqual([0, 0, 0, 1]);
      expect(color.evaluate(12, feature({color: 'red'}))).toEqual([255, 0, 0, 1]);
      expect(byLength.evaluate(12, feature({ref_length: null}))).toEqual([0, 0, 0, 1]);
      expect(byLength.evaluate(12, feature({ref_length: 7}))).toEqual([0, 0, 255, 1]);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  test('matches MapLibre on short circuits, equality, legacy filters, wrong types and nested lookups', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const features = [
        ...rows,
        feature({ref_length: '3'}),
        feature({ref_length: false}),
        feature({ref_length: 0, object: {length: 6}})
      ];
      const filters: FilterSpecification[] = [
        comparison,
        ['!', comparison],
        ['any', comparison, true],
        ['any', true, comparison],
        ['all', false, comparison],
        ['==', ['get', 'ref_length'], null],
        ['!=', ['get', 'ref_length'], 0],
        ['<=', 'ref_length', 6],
        ['>', 6, ['get', 'ref_length']],
        ['<', ['get', 'length', ['get', 'object']], 7],
        ['>=', ['coalesce', ['get', 'ref_length'], 8], 5]
      ];
      for (const filter of filters) {
        const oracle = featureFilter(filter, 'filter');
        const predicate = compileStyleFilter(filter);
        for (const row of features) {
          expect(predicate({zoom: 12}, row)).toBe(oracle.filter({zoom: 12}, row));
        }
      }
    } finally {
      warn.mockRestore();
    }
  });

  test('recompiles after a change to the lookup key', () => {
    const lookup = ['get', 'missing'];
    const filter = ['<', lookup, 6];
    expect(compileStyleFilter(filter)({}, rows[2])).toBe(false);
    lookup[1] = 'ref_length';
    expect(compileStyleFilter(filter)({}, rows[2])).toBe(true);
  });
});

describe('values of version 26 of the style specification', () => {
  const evaluate = (name: string, value: unknown, properties = {}) =>
    compileStylePropertyValue(name, value)?.evaluate(12, {type: 1, properties});

  test('an array has the results of expressions with ["semiliteral", ...]', () => {
    const offset = ['array', 'number', 2, ['semiliteral', [['get', 'x'], ['*', 2, ['get', 'y']]]]];
    expect(evaluate('text-offset', offset, {x: 1, y: 3})).toEqual([1, 6]);
    const fonts = ['array', 'string', ['semiliteral', [['get', 'font'], 'Noto Sans Regular']]];
    expect(evaluate('text-font', fonts, {font: 'Noto Sans Bold'})).toEqual([
      'Noto Sans Bold',
      'Noto Sans Regular'
    ]);
  });

  test('a function that fails at a feature gives the default value, with one warning', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const value = {
        type: 'exponential',
        property: 'x',
        stops: [
          [0, 'red'],
          [10, 'no color']
        ]
      };
      const color = compileStylePropertyValue('line-color', value)!;
      expect(color.evaluate(12, {properties: {x: 0}})).toEqual([255, 0, 0, 1]);
      expect(color.evaluate(12, {properties: {x: 5}})).toEqual([0, 0, 0, 1]);
      expect(color.evaluate(12, {properties: {x: 6}})).toEqual([0, 0, 0, 1]);
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });

  test('a warning about a value names its property, its place and the value that is used', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(evaluate('line-width', ['+', 1, ['number', ['get', 'width']]], {width: 'a'})).toBe(1);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).toBe(
        'line-width[2]: Expected value to be of type number, but found string instead. Falling back to 1.'
      );
    } finally {
      warn.mockRestore();
    }
  });

  test('a filter in both syntaxes is an expression, with a warning', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const features = [1, 2].map(rank => ({type: 2, properties: {rank}}));
      // The string "$type" is not "Point", so the first condition is true for all features.
      const filter = ['all', ['!=', '$type', 'Point'], ['==', ['get', 'rank'], 1]];
      expect(filterFeatures({features, filter})).toEqual([features[0]]);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).toMatch(/^filter\[1\]: Mixing deprecated filter syntax/);
    } finally {
      warn.mockRestore();
    }
  });

  test('a property that is undefined does not exist', () => {
    const features = [{x: undefined}, {x: null}, {}].map(properties => ({type: 1, properties}));
    expect(filterFeatures({features, filter: ['has', 'x']})).toEqual([features[1]]);
    expect(filterFeatures({features, filter: ['!has', 'x']})).toEqual([features[0], features[2]]);
  });
});
