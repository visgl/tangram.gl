// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// deck.gl-community
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/* eslint-disable import/no-extraneous-dependencies */
import {PathStyleExtension} from '@deck.gl/extensions';
import {describe, expect, test} from 'vitest';
import {
  getBasemapLayers,
  getDashArray,
  getGapDashArray,
  getLineOffset,
  getStrokeWidth
} from '../src/globe-layers';
import {LineOffsetExtension} from '../src/line-offset-extension';

function line(properties: Record<string, unknown> = {}) {
  return {
    type: 'Feature',
    geometry: {
      type: 'LineString',
      coordinates: [
        [0, 0],
        [1, 1]
      ]
    },
    properties
  };
}

function renderLine(paint: Record<string, unknown>, features = [line()], zoom = 12): any {
  return renderLines(paint, features, zoom)[0];
}

/** Renders one line style layer for one tile and returns all its sublayers. */
function renderLines(
  paint: Record<string, unknown>,
  features = [line()],
  zoom = 12,
  layout: Record<string, unknown> = {},
  tileProps: Record<string, unknown> = {}
): any[] {
  const vectorLayer: any = getBasemapLayers({
    idPrefix: 'test',
    mode: 'map',
    zoom,
    styleDefinition: {
      version: 8,
      sources: {
        tiles: {
          type: 'vector',
          tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']
        }
      },
      layers: [{id: 'line', type: 'line', source: 'tiles', layout, paint}]
    } as any
  }).find(layer => layer.id === 'test-tiles');
  return vectorLayer.props
    .renderSubLayers({
      id: 'test-tile',
      data: features,
      tile: {index: {x: 0, y: 0, z: Math.floor(zoom)}},
      ...tileProps
    })
    .flat();
}

/** The width of each feature's stroke. */
function getWidths(layer: any): number[] {
  return layer.props.data.map((feature: any, index: number) =>
    typeof layer.props.getLineWidth === 'function'
      ? layer.props.getLineWidth(feature, {index})
      : layer.props.getLineWidth
  );
}

/** The offset and the gap of each feature, in widths of its stroke, and its blur. */
function getOffsets(layer: any): [number, number, number][] {
  return layer.props.data.map((feature: any) => layer.props.getOffset(feature));
}

function getExtensions(layer: any): any[] {
  return (layer.props.extensions || []).filter(
    (extension: any) => extension instanceof PathStyleExtension
  );
}

describe('line-offset and line-gap-width', () => {
  test.each([0, 4])('keeps the WebGL offset trigger stable across zoom steps with gap %i', gap => {
    const features = [line()];
    const paint = {'line-offset': 1, 'line-gap-width': gap, 'line-width': 2, 'line-blur': 1};
    const triggers = (zoom: number, changes = {}) =>
      renderLines({...paint, ...changes}, features, zoom, {'line-cap': 'round'}).map(layer => {
        const [extension] = getExtensions(layer);
        layer.context = {device: {type: 'webgl'}};
        layer.state = {binary: false};
        return extension.getSubLayerProps.call(layer, extension).updateTriggers.getOffset;
      });

    const before = triggers(12);
    const after = triggers(12.25);
    expect(before).toHaveLength(1);
    // deck.gl compares only the first level of each trigger.
    before.forEach((trigger, index) => {
      expect(after[index]).toHaveLength(trigger.length);
      trigger.forEach((value: unknown, i: number) => expect(after[index][i]).toBe(value));
    });
    for (const key of Object.keys(paint)) {
      expect(triggers(12.25, {[key]: 6})).not.toEqual(before);
    }
  });

  test('leaves data and extensions unchanged without offset paint', () => {
    const features = [line()];
    const layer = renderLine({}, features);
    expect(layer.props.data).toBe(features);
    expect(getExtensions(layer)).toEqual([]);
  });

  test.each([6, -6])('converts offset %s to line widths', offset => {
    const features = [line()];
    const paint = {'line-offset': offset, 'line-width': 3};
    const layer = renderLine(paint, features);
    expect(getOffsets(layer)).toEqual([[offset / 3, 0, 0]]);
    expect(layer.props.data).toBe(features);
    expect(getExtensions(layer)).toHaveLength(1);
    expect(getExtensions(layer)[0]).toBeInstanceOf(LineOffsetExtension);
    expect(getExtensions(layer)[0].opts.offset).toBe(true);
    expect(getExtensions(layer)[0]).toBe(getExtensions(renderLine(paint))[0]);
  });

  test.each([0, 2])('draws a gap and its two lines as one stroke with offset %s', offset => {
    const features = [line(), line()];
    const layers = renderLines(
      {'line-gap-width': 4, 'line-width': 2, 'line-offset': offset},
      features
    );
    expect(layers).toHaveLength(1);
    const [layer] = layers;
    expect(getWidths(layer)).toEqual([8, 8]);
    expect(getOffsets(layer)).toEqual([[offset / 8, 0.5, 0], [offset / 8, 0.5, 0]]);
    // It draws the features of the tile, so picking reports them and their indices.
    expect(layer.props.data).toBe(features);
  });

  test('widens only features with a positive data-driven gap', () => {
    const features = [line({gap: 0}), line({gap: 4})];
    const [layer] = renderLines({'line-gap-width': ['get', 'gap'], 'line-width': 2}, features);
    expect(getWidths(layer)).toEqual([2, 8]);
    expect(getOffsets(layer)).toEqual([[0, 0, 0], [0, 0.5, 0]]);
    expect(layer.props.data).toBe(features);
  });

  test.each([
    ['constant', 4],
    ['zoom-dependent', ['interpolate', ['linear'], ['zoom'], 10, 2, 16, 8]],
    ['data-driven', ['get', 'gap']]
  ])('keeps the tile data across zoom steps with a %s gap', (_, gap) => {
    const features = [line({gap: 4})];
    const paint = {'line-gap-width': gap, 'line-width': 2};
    const layers = [12, 12.25, 12.5, 13].flatMap(zoom => renderLines(paint, features, zoom));
    expect(layers).toHaveLength(4);
    for (const layer of layers) {
      expect(layer.props.data).toBe(features);
    }
  });

  test.each([
    ['a data-driven gap', {
      'line-gap-width': ['interpolate', ['linear'], ['zoom'], 10, 0, 14, ['get', 'gap']],
      'line-width': 2
    }, [2, 8], [[0, 0, 0], [0, 0.5, 0]]],
    ['a zoom-dependent width', {
      'line-gap-width': ['get', 'gap'],
      'line-width': ['interpolate', ['linear'], ['zoom'], 10, 2, 14, 6]
    }, [8, 16], [[0, 0.5, 0], [0, 0.25, 0]]]
  ])('re-evaluates the stroke when %s changes with zoom', (_, paint, widths, offsets) => {
    const features = [line({gap: 4})];
    const [low] = renderLines(paint, features, 10);
    const [high] = renderLines(paint, features, 14);
    expect([low, high].flatMap(getWidths)).toEqual(widths);
    expect([low, high].flatMap(getOffsets)).toEqual(offsets);
    for (const accessor of ['getLineWidth', 'getOffset']) {
      expect(low.props.updateTriggers[accessor]).not.toEqual(high.props.updateTriggers[accessor]);
    }
  });

  test.each([undefined, 0])('draws one line with gap %s and a data-driven offset', gap => {
    const features = [line({offset: 6})];
    const layers = renderLines({'line-gap-width': gap, 'line-offset': ['get', 'offset']}, features);
    expect(layers).toHaveLength(1);
    expect(layers[0].props.data).toBe(features);
    expect(getOffsets(layers[0])).toEqual([[6, 0, 0]]);
  });

  test('updates constant offsets and triggers with zoom', () => {
    const paint = {
      'line-offset': ['interpolate', ['linear'], ['zoom'], 10, 0, 14, 8],
      'line-width': 2
    };
    const low = renderLine(paint, [line()], 10);
    const high = renderLine(paint, [line()], 14);
    expect(getOffsets(low)).toEqual([[0, 0, 0]]);
    expect(getOffsets(high)).toEqual([[4, 0, 0]]);
    expect(low.props.updateTriggers.getOffset).not.toEqual(high.props.updateTriggers.getOffset);
  });

  test('updates data-driven offsets with zoom', () => {
    const paint = {
      'line-offset': [
        'interpolate',
        ['linear'],
        ['zoom'],
        10,
        ['get', 'offset'],
        14,
        ['*', 2, ['get', 'offset']]
      ]
    };
    const features = [line({offset: 3})];
    const low = renderLine(paint, features, 10);
    const high = renderLine(paint, features, 14);
    expect(getOffsets(low)).toEqual([[3, 0, 0]]);
    expect(getOffsets(high)).toEqual([[6, 0, 0]]);
    expect(low.props.updateTriggers.getOffset).toMatch(/^10\|/);
    expect(high.props.updateTriggers.getOffset).toMatch(/^14\|/);
  });

  test('combines dashes and offsets in one stable extension', () => {
    const paint = {'line-dasharray': [2, 1], 'line-offset': 6};
    const extensions = getExtensions(renderLine(paint));
    expect(extensions).toHaveLength(1);
    expect(extensions[0].opts).toMatchObject({
      dash: true,
      offset: true,
      dashMode: 'path'
    });
    expect(extensions[0]).toBe(getExtensions(renderLine(paint))[0]);
  });

  test.each([0, -2])('draws nothing for width %s', width => {
    const layers = renderLines({
      'line-offset': 6,
      'line-gap-width': 4,
      'line-width': width
    });
    expect(layers.filter(Boolean)).toEqual([]);
  });

  test('draws nothing for a feature of no width in a gap', () => {
    const features = [line({width: 0}), line({width: 2})];
    const [layer] = renderLines({'line-gap-width': 4, 'line-width': ['get', 'width']}, features);
    expect(getWidths(layer)).toEqual([0, 8]);
    expect(getOffsets(layer)).toEqual([[0, 0, 0], [0, 0.5, 0]]);
  });

  test.each([false, true])('draws the caps of a gap with its stroke (webgpuDevice %s)', webgpuDevice => {
    for (const paint of [{}, {'line-dasharray': [2, 1]}]) {
      const layers = renderLines(
        {'line-gap-width': 4, 'line-width': 2, ...paint},
        [line()],
        12,
        {'line-cap': 'round'},
        {webgpuDevice}
      );
      expect(layers.map(layer => layer.props.lineCapRounded)).toEqual([true]);
    }
  });

  test('gives the offset the blur of each feature, in place of a blur extension', () => {
    const features = [line({blur: 3}), line({blur: -1})];
    const [layer] = renderLines({'line-offset': 2, 'line-blur': ['get', 'blur']}, features);
    expect(getOffsets(layer)).toEqual([[2, 0, 3], [2, 0, 0]]);
    expect(layer.props.lineAntialiasing).toBe(true);
    expect(layer.props.getBlur).toBeUndefined();
    expect(layer.props.extensions).toHaveLength(1);
  });

  test('keeps the dash lengths of a gap in line-widths', () => {
    // The stroke is 16 pixels wide and the line 4, so the 6-half-width period is 6 * 4 / 16.
    const paint = {'line-width': 4, 'line-gap-width': 8, 'line-dasharray': [2, 1]};
    const encoded = getDashArray([2, 1]);
    const rowMarker = encoded[1];
    expect(renderLines(paint).map(layer => layer.props.getDashArray)).toEqual([[1.5, rowMarker]]);
    // Without a gap the stroke is the line.
    const [plain] = renderLines({'line-width': 4, 'line-offset': 2, 'line-dasharray': [2, 1]});
    expect(plain.props.getDashArray).toEqual(encoded);

    // Per feature, with the triggers of both parts.
    const features = [line({gap: 8}), line({gap: 0})];
    const perFeature = {
      ...paint,
      'line-gap-width': ['get', 'gap'],
      'line-width': ['interpolate', ['linear'], ['zoom'], 10, 2, 14, 4]
    };
    const [low] = renderLines(perFeature, features, 10);
    const [high] = renderLines(perFeature, features, 14);
    expect(features.map(low.props.getDashArray)).toEqual([[1, rowMarker], encoded]);
    expect(features.map(high.props.getDashArray)).toEqual([[1.5, rowMarker], encoded]);
    expect(high.props.updateTriggers.getDashArray).not.toEqual(
      low.props.updateTriggers.getDashArray
    );
  });

  test('clamps negative gaps to zero', () => {
    const features = [line()];
    const layers = renderLines({'line-gap-width': -4, 'line-offset': 2}, features);
    expect(layers).toHaveLength(1);
    expect(layers[0].props.data).toBe(features);
    expect(getOffsets(layers[0])).toEqual([[2, 0, 0]]);
  });
});

describe('getStrokeWidth', () => {
  test.each([
    [3, 0, 3],
    [2, 4, 8],
    [2, -4, 2],
    [0, 4, 0],
    [-2, 4, -2]
  ])('gives a line of %s with a gap of %s a stroke of %s', (width, gap, expected) => {
    expect(getStrokeWidth(width, gap)).toBe(expected);
  });
});

describe('getLineOffset', () => {
  test.each([
    [6, 0, 3, 0, [2, 0, 0]],
    [-6, 0, 3, 1, [-2, 0, 1]],
    [0, 4, 2, 0, [0, 0.5, 0]],
    [2, 4, 2, 5, [0.25, 0.5, 5]],
    [2, -4, 2, 0, [1, 0, 0]],
    [6, 4, 0, 2, [0, 0, 2]],
    [6, 4, -2, 0, [0, 0, 0]]
  ])('converts (%s, %s, %s, %s) to %s', (offset, gap, width, blur, expected) => {
    expect(getLineOffset(offset, gap, width, blur)).toEqual(expected);
  });
});

describe('getGapDashArray', () => {
  // The two lines are each a quarter of the stroke.
  const offset = {value: [0, 0.5, 0] as [number, number, number]};

  test('scales constants', () => {
    expect(getGapDashArray({value: [4, 2]}, offset)).toEqual({value: [1, 0.5]});
    const value = getDashArray([2, 1]);
    expect(getGapDashArray({value}, offset)).toEqual({value: [1.5, value[1]]});
    expect(getGapDashArray({value}, {value: [1, 0, 0]})).toEqual({value});
  });

  test('keeps the triggers of both parts', () => {
    const {value, updateTrigger} = getGapDashArray(
      {value: [4, 2]},
      {value: feature => [0, Number(feature.properties?.gap), 0], updateTrigger: 12}
    );
    expect(typeof value === 'function' && value(line({gap: 0.5}))).toEqual([1, 0.5]);
    expect(typeof value === 'function' && value(line({gap: 0}))).toEqual([4, 2]);
    expect(updateTrigger).toEqual([4, 2, 12]);
  });
});
