// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// deck.gl-community
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/* eslint-disable import/no-extraneous-dependencies */
import {PathStyleExtension} from '@deck.gl/extensions';
import {describe, expect, test} from 'vitest';
import {getBasemapLayers} from '../src/globe-layers';
import {getLineDash, LineDashExtension} from '../src/line-dash-extension';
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

/** The value of an accessor for each feature. */
function getValues(layer: any, name: string): any[] {
  const accessor = layer.props[name];
  return layer.props.data.map((feature: any, index: number) =>
    typeof accessor === 'function' ? accessor(feature, {index}) : accessor
  );
}

/** The width of each feature's line. */
const getWidths = (layer: any): number[] => getValues(layer, 'getLineWidth');
/** The offset, the gap and the blur of each feature, in pixels. */
const getOffsets = (layer: any): [number, number, number][] => getValues(layer, 'getOffset');

function getExtensions(layer: any): any[] {
  return (layer.props.extensions || []).filter(
    (extension: any) => extension instanceof PathStyleExtension
  );
}

describe('line-offset and line-gap-width', () => {
  test.each([0, 4])('gives the offset of all features as a constant, with gap %i', gap => {
    const paint = {'line-offset': 1, 'line-gap-width': gap, 'line-width': 2, 'line-blur': 1};
    for (const zoom of [12, 12.25]) {
      const {getOffset, updateTriggers} = renderLine(paint, [line()], zoom).props;
      expect(getOffset).toEqual([1, gap, 1]);
      expect(updateTriggers.getOffset).toBeUndefined();
    }
  });

  test.each([
    {},
    {'line-offset': 0},
    {'line-gap-width': 0},
    {'line-offset': ['literal', 0], 'line-gap-width': 0, 'line-blur': 0}
  ])('draws a line with the paint %j as one without an offset', paint => {
    const features = [line()];
    const layer = renderLine(paint, features);
    expect(layer.props.data).toBe(features);
    expect(getExtensions(layer)).toEqual([]);
    expect(layer.props.extensions).toEqual(renderLine({}).props.extensions);
    expect(layer.props.getBlur).toBe(0);
  });

  test.each([6, -6])('gives the offset %s in pixels', offset => {
    const features = [line()];
    const paint = {'line-offset': offset, 'line-width': 3};
    const layer = renderLine(paint, features);
    expect(getOffsets(layer)).toEqual([[offset, 0, 0]]);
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
    // The shader makes the stroke.
    expect(getWidths(layer)).toEqual([2, 2]);
    expect(getOffsets(layer)).toEqual([[offset, 4, 0], [offset, 4, 0]]);
    // It draws the features of the tile, so picking reports them and their indices.
    expect(layer.props.data).toBe(features);
  });

  test('gives each feature its data-driven gap, which is not negative', () => {
    const features = [line({gap: 0}), line({gap: 4}), line({gap: -4}), line()];
    const [layer] = renderLines({'line-gap-width': ['get', 'gap'], 'line-width': 2}, features);
    expect(getWidths(layer)).toEqual([2, 2, 2, 2]);
    expect(getOffsets(layer)).toEqual([[0, 0, 0], [0, 4, 0], [0, 0, 0], [0, 0, 0]]);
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

  test('evaluates the gap and the width again when they change with zoom', () => {
    const features = [line({gap: 4})];
    const paint = {
      'line-gap-width': ['interpolate', ['linear'], ['zoom'], 10, 0, 14, ['get', 'gap']],
      'line-width': ['interpolate', ['linear'], ['zoom'], 10, 2, 14, 6]
    };
    const layers = [10, 14].map(zoom => renderLine(paint, features, zoom));
    expect(layers.flatMap(getWidths)).toEqual([2, 6]);
    expect(layers.flatMap(getOffsets)).toEqual([[0, 0, 0], [0, 4, 0]]);
    const [low, high] = layers.map(layer => layer.props.updateTriggers.getOffset);
    expect(low).not.toEqual(high);
  });

  test.each([undefined, 0])('draws one line with gap %s and a data-driven offset', gap => {
    const features = [line({offset: 6})];
    const layers = renderLines({'line-gap-width': gap, 'line-offset': ['get', 'offset']}, features);
    expect(layers).toHaveLength(1);
    expect(layers[0].props.data).toBe(features);
    expect(getOffsets(layers[0])).toEqual([[6, 0, 0]]);
  });

  test('updates the offset of all features with zoom', () => {
    const paint = {
      'line-offset': ['interpolate', ['linear'], ['zoom'], 10, 0, 14, 8],
      'line-width': 2
    };
    const layers = [10, 14].map(zoom => renderLine(paint, [line()], zoom));
    expect(layers.map(layer => layer.props.getOffset)).toEqual([[0, 0, 0], [8, 0, 0]]);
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

  test('gives the dashes the offset of their line', () => {
    const paint = {'line-dasharray': [2, 1], 'line-offset': 6};
    const {extensions} = renderLine(paint).props;
    // The dashes read the position across the line that the offset sets.
    expect(extensions).toEqual([expect.any(LineOffsetExtension), expect.any(LineDashExtension)]);
    // Shared, so that deck.gl does not see the extensions change.
    renderLine(paint).props.extensions.forEach((extension: unknown, index: number) =>
      expect(extension).toBe(extensions[index])
    );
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
    // The shader gives a line of no width no stroke.
    expect(getWidths(layer)).toEqual([0, 2]);
    expect(getOffsets(layer)).toEqual([[0, 4, 0], [0, 4, 0]]);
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
    const paint = {'line-width': 4, 'line-dasharray': [2, 1]};
    const expected = getLineDash(4, [2, 1]);
    // The stroke of the gap is 16 pixels wide, and each of its lines 4.
    for (const other of [{}, {'line-gap-width': 8}, {'line-offset': 2}]) {
      expect(renderLines({...paint, ...other}).map(layer => layer.props.getLineDash)).toEqual([expected]);
    }
  });

  test('clamps negative gaps to zero', () => {
    const features = [line()];
    const layers = renderLines({'line-gap-width': -4, 'line-offset': 2}, features);
    expect(layers).toHaveLength(1);
    expect(layers[0].props.data).toBe(features);
    expect(getOffsets(layers[0])).toEqual([[2, 0, 0]]);
  });
});
