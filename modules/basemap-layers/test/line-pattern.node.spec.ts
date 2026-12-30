// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {afterEach, describe, expect, test, vi} from 'vitest';
import {log} from '@deck.gl/core';
import {getBasemapLayers} from '../src/globe-layers';
import {LineDashExtension} from '../src/line-dash-extension';
import {LineGradientExtension} from '../src/line-gradient-extension';
import {LinePatternExtension} from '../src/line-pattern-extension';
import {NO_PATTERN_FADES} from '../src/pattern-frame';
import type {SpriteAtlas, SpriteIconMappingEntry} from '../src/sprite';

afterEach(() => {
  vi.restoreAllMocks();
});

function entry(pixelRatio = 1): SpriteIconMappingEntry {
  return {x: 0, y: 0, width: 16, height: 8, mask: false, pixelRatio};
}

const DEFAULT_SPRITE: SpriteAtlas = {
  id: 'default',
  // An image object, not a URL: deck.gl resolves a URL prop only once the layer loads it.
  image: {name: 'default image'} as any,
  mapping: {arrow: entry(2), dots: entry(2)}
};
const BASE_SPRITE: SpriteAtlas = {
  id: 'base',
  image: {name: 'base image'} as any,
  mapping: {rail: entry(1)}
};
const SPRITES = [DEFAULT_SPRITE, BASE_SPRITE];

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

/** Renders one line style layer for one tile and returns all its sublayers. */
function renderLines(
  paint: Record<string, unknown>,
  features: unknown[] = [line()],
  {
    zoom = 12,
    spriteAtlases = SPRITES,
    source = {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']}
  }: {zoom?: number; spriteAtlases?: SpriteAtlas[] | null; source?: Record<string, unknown>} = {},
  layout?: Record<string, unknown>
): any[] {
  const vectorLayer: any = getBasemapLayers({
    idPrefix: 'test',
    mode: 'map',
    zoom,
    spriteAtlases,
    styleDefinition: {
      version: 8,
      sources: {tiles: source},
      layers: [{id: 'line', type: 'line', source: 'tiles', paint, ...(layout ? {layout} : {})}]
    } as any
  }).find(layer => layer.id === 'test-tiles');
  return [
    vectorLayer.props.renderSubLayers({
      id: 'test-tile',
      data: features,
      tile: {index: {x: 0, y: 0, z: Math.floor(zoom)}}
    })
  ]
    .flat(2)
    .filter(Boolean);
}

function evaluate(accessor: unknown, feature: unknown) {
  return typeof accessor === 'function' ? accessor(feature, {index: 0}) : accessor;
}

const hasExtension = (layer: any, type: new (...args: any[]) => unknown) =>
  layer.props.extensions.some((extension: unknown) => extension instanceof type);

describe('line-pattern', () => {
  test('draws its image from the sprite, in white at line-opacity', () => {
    const [layer] = renderLines({
      'line-pattern': 'arrow',
      'line-color': '#ff0000',
      'line-opacity': 0.5
    });
    expect(hasExtension(layer, LinePatternExtension)).toBe(true);
    expect(layer.props.linePatternAtlas).toBe(DEFAULT_SPRITE.image);
    expect(layer.props.linePatternMapping).toBe(DEFAULT_SPRITE.mapping);
    expect(layer.props.getLinePattern).toBe('arrow');
    expect(layer.props.getLineColor).toEqual([255, 255, 255, 128]);
    expect(layer.props.textureParameters).toMatchObject({mipmapFilter: 'none'});
  });

  test('uses the line pattern shader on WebGPU', () => {
    const extension = new LinePatternExtension();
    const path = {
      context: {device: {type: 'webgpu', limits: {maxVertexAttributes: 16}}},
      state: {pathTesselator: {}},
      getAttributeManager: () => ({getAttributes: () => ({})})
    } as any;
    const shaders = extension.getShaders.call(path, extension);
    expect(shaders?.plugins?.map((plugin: any) => plugin.name)).toEqual(['lineSegment', 'linePattern']);
  });

  test('measures repeats at the integer zoom, in the line-width at that zoom', () => {
    const width = ['interpolate', ['linear'], ['zoom'], 12, 4, 13, 8];
    const [layer] = renderLines({'line-pattern': 'arrow', 'line-width': width}, [line()], {
      zoom: 12.75
    });
    expect(layer.props.linePatternZoom).toBe(12);
    // MapLibre's `floorwidth`: the image is 4 pixels high along the line, drawn 7 wide.
    expect(evaluate(layer.props.getLinePatternWidth, line())).toBe(4);
    expect(evaluate(layer.props.getLineWidth, line())).toBe(7);
  });

  test('fades from the images of the integer zooms below and above', () => {
    const image = (x: number): SpriteIconMappingEntry => ({...entry(), x});
    const sprite = {...DEFAULT_SPRITE, mapping: {a: image(0), b: image(16), c: image(32)}};
    const getFades = (pattern: unknown, paint: Record<string, unknown> = {}) => {
      const [layer] = renderLines(
        {'line-pattern': pattern, ...paint},
        [line({below: 'a', own: 'b', above: 'c'})],
        {zoom: 12.5, spriteAtlases: [sprite]}
      );
      const {data, extensions, getLinePatternFades, updateTriggers} = layer.props;
      expect(updateTriggers.getLinePatternFades).toBe(12);
      return {
        fades: evaluate(getLinePatternFades, data[0]),
        perFeature: extensions.find((item: unknown) => item instanceof LinePatternExtension).opts
          .perFeatureFade
      };
    };
    // The place and the size of `a` and of `c` (see `packPatternFrame`).
    const others = [0, 15 + 4096 * 7, 32, 15 + 4096 * 7];
    const own = {fades: NO_PATTERN_FADES, perFeature: false};
    const stepped = ['step', ['zoom'], 'a', 12, 'b', 13, 'c'];
    const steppedByFeature = [
      'step', ['zoom'], ['get', 'below'], 12, ['get', 'own'], 13, ['get', 'above']
    ];
    expect(getFades('b')).toEqual(own);
    expect(getFades(['get', 'own'])).toEqual(own);
    expect(getFades(stepped)).toEqual({fades: others, perFeature: false});
    expect(getFades(steppedByFeature)).toEqual({fades: others, perFeature: true});
    for (const paint of [{'line-offset': 2}, {'line-gap-width': 4}, {'line-blur': ['get', 'blur']}]) {
      expect(getFades(stepped, paint)).toEqual({fades: others, perFeature: false});
      expect(getFades(steppedByFeature, paint)).toEqual({fades: others, perFeature: true});
    }
  });

  test('takes the largest reach of the zoom steps for the vertices near sharp corners', () => {
    const getReach = (paint: Record<string, unknown>, zoom: number) => {
      const [layer] = renderLines({'line-pattern': 'arrow', ...paint}, [line({width: 41})], {zoom});
      return evaluate(layer.props.getLineReach, line({width: 41}));
    };
    expect(getReach({'line-width': 6, 'line-offset': -2}, 12.75)).toBe(5);
    expect(getReach({'line-width': 6, 'line-gap-width': 8}, 12.75)).toBe(10);
    // Half the width at zoom 13, 41, in pixels at zoom 12.
    for (const width of [41, ['get', 'width']]) {
      const paint = {'line-width': ['interpolate', ['linear'], ['zoom'], 12, 1, 13, width]};
      expect(getReach(paint, 12)).toBeCloseTo(20.5 / 2, 6);
      expect(getReach(paint, 12.75)).toBeCloseTo(20.5 / 2, 6);
    }
    // A gap that starts after zoom 12 draws the width at both of its sides at once.
    const opening = {'line-width': 64, 'line-gap-width': ['interpolate', ['linear'], ['zoom'], 12, 0, 13, 4]};
    expect(getReach(opening, 12)).toBeCloseTo(64, 6);
    // The width at zoom 12 is the largest one.
    const thinner = ['interpolate', ['linear'], ['zoom'], 12, 8, 13, 4];
    expect(getReach({'line-width': thinner}, 12.5)).toBe(4);
  });

  test('evaluates the image and the width per feature', () => {
    const features = [line({image: 'arrow', width: 3}), line({image: 'dots', width: 6})];
    const [layer] = renderLines(
      {'line-pattern': ['get', 'image'], 'line-width': ['get', 'width']},
      features
    );
    expect(features.map(feature => evaluate(layer.props.getLinePattern, feature))).toEqual([
      'arrow',
      'dots'
    ]);
    expect(features.map(feature => evaluate(layer.props.getLinePatternWidth, feature))).toEqual([
      3, 6
    ]);
    expect(features.map(feature => evaluate(layer.props.getLineReach, feature))).toEqual([1.5, 3]);
    expect(layer.props.updateTriggers.getLineReach).toBeDefined();
  });

  test('draws a sublayer per sprite, and nothing for a missing image or while sprites load', () => {
    vi.spyOn(log, 'warn').mockReturnValue(() => {});
    const features = [
      line({image: 'arrow'}),
      line({image: 'base:rail'}),
      line({image: 'missing'})
    ];
    const layers = renderLines({'line-pattern': ['get', 'image']}, features);
    expect(layers.map(layer => layer.props.linePatternAtlas)).toEqual([
      DEFAULT_SPRITE.image,
      BASE_SPRITE.image
    ]);
    expect(layers.map(layer => layer.props.data.length)).toEqual([1, 1]);
    expect(new Set(layers.map(layer => layer.id)).size).toBe(2);
    expect(renderLines({'line-pattern': 'arrow'}, [line()], {spriteAtlases: null})).toEqual([]);
    expect(renderLines({'line-pattern': 'missing'})).toEqual([]);
  });

  test('keeps the line-sort-key order across sprites, a sublayer per run of one sprite', () => {
    const features = [
      line({image: 'dots', key: 3}),
      line({image: 'base:rail', key: 2}),
      line({image: 'arrow', key: 1})
    ];
    const layers = renderLines(
      {'line-pattern': ['get', 'image']},
      features,
      {},
      {'line-sort-key': ['get', 'key']}
    );
    expect(
      layers.map(layer => layer.props.data.map((feature: any) => feature.properties.key))
    ).toEqual([[1], [2], [3]]);
    expect(layers.map(layer => layer.props.linePatternAtlas)).toEqual([
      DEFAULT_SPRITE.image,
      BASE_SPRITE.image,
      DEFAULT_SPRITE.image
    ]);
    expect(new Set(layers.map(layer => layer.id)).size).toBe(3);
    // The runs of one sprite share its pattern atlas.
    expect(layers[0].props.linePatternMapping).toBe(layers[2].props.linePatternMapping);
  });

  test('draws without dashes, and replaces a gradient, as MapLibre', () => {
    const [layer] = renderLines(
      {'line-pattern': 'arrow', 'line-dasharray': [2, 1], 'line-gradient': '#00ff00'},
      [line()],
      {
        source: {
          type: 'geojson',
          data: {type: 'FeatureCollection', features: []},
          lineMetrics: true
        }
      }
    );
    expect(hasExtension(layer, LineDashExtension)).toBe(false);
    expect(hasExtension(layer, LineGradientExtension)).toBe(false);
    expect(layer.props.getLineDash).toBeUndefined();
    expect(layer.props.lineGradientImage).toBeUndefined();
  });

  test('names the width of a feature in its update trigger', () => {
    const getTrigger = (width: unknown) =>
      renderLines({'line-pattern': 'arrow', 'line-width': width})[0].props.updateTriggers
        .getLinePatternWidth;
    expect(getTrigger(['get', 'a'])).not.toEqual(getTrigger(['get', 'b']));
  });

  test('keeps a per-feature blur, with and without an offset', () => {
    const paint = {'line-pattern': 'arrow', 'line-width': 1, 'line-blur': ['get', 'blur']};
    const [plain] = renderLines(paint);
    expect(hasExtension(plain, LinePatternExtension)).toBe(true);
    expect(evaluate(plain.props.getBlur, line({blur: 3}))).toBe(3);
    const [offset] = renderLines({...paint, 'line-offset': 2});
    expect(hasExtension(offset, LinePatternExtension)).toBe(true);
    expect(evaluate(offset.props.getOffset, line({blur: 3}))).toEqual([2, 0, 3]);
  });
});
