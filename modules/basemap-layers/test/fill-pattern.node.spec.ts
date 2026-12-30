// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// deck.gl-community
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/* eslint-disable import/no-extraneous-dependencies */
import {afterEach, describe, expect, test, vi} from 'vitest';
import {getStyleSubLayers} from './geometry-layers';
import {
  MAX_PATTERN_ATLAS_SIZE,
  bleedIntoTransparentPixels,
  getCachedPatternAtlasCount,
  getFeaturesWithoutPattern,
  getFillPatternGroups,
  getFillPatternProps,
  getPatternAtlas,
  packPatternImages
} from '../src/fill-pattern';
import {
  FillPatternExtension,
  FillTranslateExtension,
  getFillTranslateOffset
} from '../src/fill-style-extensions';
import {getBasemapLayers} from '../src/globe-layers';
import type {SpriteAtlas, SpriteIconMappingEntry} from '../src/sprite';

function entry(pixelRatio = 1): SpriteIconMappingEntry {
  return {x: 0, y: 0, width: 16, height: 16, mask: false, pixelRatio};
}

const DEFAULT_SPRITE: SpriteAtlas = {
  id: 'default',
  // An image object, not a URL: deck.gl resolves a URL prop only once the layer loads it.
  image: {name: 'default image'} as any,
  mapping: {wetland: entry(2), sand: entry(2)}
};
const BASE_SPRITE: SpriteAtlas = {
  id: 'base',
  image: {name: 'base image'} as any,
  mapping: {hatched: entry(1), striped: entry(2)}
};
const SPRITES = [DEFAULT_SPRITE, BASE_SPRITE];

function polygon(properties: Record<string, unknown> = {}) {
  return {
    type: 'Feature',
    geometry: {
      type: 'Polygon',
      coordinates: [
        [
          [0, 0],
          [1, 0],
          [1, 1],
          [0, 0]
        ]
      ]
    },
    properties
  };
}

/** Renders one fill style layer for one tile and returns all its sublayers. */
function renderFills(
  paint: Record<string, unknown>,
  features: unknown[] = [polygon()],
  {
    zoom = 12,
    mode = 'map',
    spriteAtlases = SPRITES
  }: {zoom?: number; mode?: 'map' | 'globe'; spriteAtlases?: SpriteAtlas[] | null} = {}
): any[] {
  const vectorLayer: any = getBasemapLayers({
    idPrefix: 'test',
    mode,
    zoom,
    spriteAtlases,
    styleDefinition: {
      version: 8,
      sources: {
        tiles: {
          type: 'vector',
          tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']
        }
      },
      layers: [{id: 'fill', type: 'fill', source: 'tiles', paint}]
    } as any
  }).find(layer => layer.id === 'test-tiles');
  return [
    vectorLayer.props.renderSubLayers({
      id: 'test-tile',
      data: features,
      tile: {index: {x: 0, y: 0, z: Math.floor(zoom)}}
    })
  ].flat(2);
}

/** Whether the outline of a fill draws the pattern. */
function drawsPatternOutline(layer: any): boolean {
  const extension = layer.props.extensions.find((item: unknown) => item instanceof FillPatternExtension);
  return extension.isEnabled({getAttributeManager: () => ({}), state: {pathTesselator: {}}});
}

function evaluate(accessor: unknown, feature: unknown) {
  return typeof accessor === 'function' ? accessor(feature, {index: 0}) : accessor;
}

describe('fill-pattern', () => {
  test('a pattern draws its image from the sprite, with fill-opacity as the alpha', () => {
    const [layer] = renderFills({
      'fill-pattern': 'wetland',
      'fill-opacity': 0.5
    });
    expect(layer.props.extensions.some((ext: unknown) => ext instanceof FillPatternExtension)).toBe(true);
    expect(layer.props.fillPatternAtlas).toBe(DEFAULT_SPRITE.image);
    expect(layer.props.fillPatternMapping).toBe(DEFAULT_SPRITE.mapping);
    expect(layer.props.fillPatternMask).toBe(false);
    expect(layer.props.fillPatternSizeUnits).toBe('common');
    expect(layer.props.getFillPattern).toBe('wetland');
    expect(layer.props.getFillColor).toEqual([255, 255, 255, 128]);
  });

  test('the pattern is one CSS pixel per image pixel at the integer zoom', () => {
    // A 2x image at zoom 12.75: 2 ** -12 common units per CSS pixel, halved.
    const [layer] = renderFills({'fill-pattern': 'wetland'}, [polygon()], {
      zoom: 12.75
    });
    expect(layer.props.getFillPatternScale).toBe(2 ** -12 / 2);
    const [base] = renderFills({'fill-pattern': 'base:hatched'}, [polygon()], {zoom: 13});
    expect(base.props.getFillPatternScale).toBe(2 ** -13);
  });

  test('a data-driven fill-opacity is evaluated per feature', () => {
    const features = [polygon({opacity: 0.25}), polygon({opacity: 1})];
    const [layer] = renderFills(
      {'fill-pattern': 'wetland', 'fill-opacity': ['get', 'opacity']},
      features
    );
    expect(evaluate(layer.props.getFillColor, features[0])).toEqual([255, 255, 255, 64]);
    expect(evaluate(layer.props.getFillColor, features[1])).toEqual([255, 255, 255, 255]);
  });

  test('an SDF image is a mask that fill-color colors', () => {
    const sprite = {...DEFAULT_SPRITE, mapping: {dots: {...entry(), mask: true}}};
    const features = [polygon({color: '#ff0000'}), polygon({color: '#0000ff'})];
    const paint = {'fill-pattern': 'dots', 'fill-opacity': 0.5};
    const [layer] = renderFills({...paint, 'fill-color': ['get', 'color']}, features, {
      spriteAtlases: [sprite]
    });
    expect(layer.props.fillPatternMask).toBe(true);
    expect(layer.props.fillPatternSdf).toBe(true);
    expect(evaluate(layer.props.getFillColor, features[0])).toEqual([255, 0, 0, 128]);
    expect(evaluate(layer.props.getFillColor, features[1])).toEqual([0, 0, 255, 128]);
    // The default `fill-color` is black.
    const [plain] = renderFills(paint, features, {spriteAtlases: [sprite]});
    expect(plain.props.getFillColor).toEqual([0, 0, 0, 128]);
  });

  test('only fill-pattern draws an SDF image as a mask, as in MapLibre', () => {
    const sprite = {...DEFAULT_SPRITE, mapping: {dots: {...entry(), mask: true}}};
    const perFeature = ['coalesce', ['get', 'image'], 'dots'];
    for (const [property, value, sdf] of [
      ['fill-pattern', 'dots', true],
      ['fill-pattern', perFeature, true],
      ['line-pattern', 'dots', false],
      ['line-pattern', perFeature, false],
      ['fill-extrusion-pattern', perFeature, false],
      ['background-pattern', 'dots', false]
    ] as const) {
      const styleLayer = {type: 'fill', paint: {[property]: value}};
      const [group] = getFillPatternGroups([polygon()], styleLayer, 12, [sprite], property);
      expect(group.sdf, `${property}: ${value}`).toBe(sdf);
    }
  });

  test('a missing image, or sprites still loading, draw no fill', () => {
    for (const layer of [
      ...renderFills({'fill-pattern': 'missing', 'fill-color': '#ff0000'}),
      ...renderFills({'fill-pattern': 'wetland'}, [polygon()], {
        spriteAtlases: null
      }),
      ...renderFills({'fill-pattern': 'wetland'}, [polygon()], {
        spriteAtlases: []
      })
    ]) {
      expect(layer.props.getFillColor).toEqual([0, 0, 0, 0]);
      expect(layer.props.extensions || []).toEqual([]);
    }
  });

  test('a data-driven pattern splits the features by sprite and drops missing images', () => {
    const features = [
      polygon({pattern: 'wetland'}),
      polygon({pattern: 'sand'}),
      polygon({pattern: 'missing'}),
      polygon({pattern: 'base:hatched'}),
      polygon({pattern: 'base:striped'})
    ];
    const paint = {'fill-pattern': ['get', 'pattern'], 'fill-antialias': false};
    const layers = renderFills(paint, features);
    expect(layers.map(layer => layer.id)).toEqual([
      'test-tile-"fill"-pattern-0',
      'test-tile-"fill"-pattern-1'
    ]);
    const [defaultLayer, baseLayer] = layers;
    expect(defaultLayer.props.data).toEqual([features[0], features[1]]);
    expect(defaultLayer.props.fillPatternMapping).toBe(DEFAULT_SPRITE.mapping);
    expect(
      defaultLayer.props.data.map((f: unknown) => evaluate(defaultLayer.props.getFillPattern, f))
    ).toEqual(['wetland', 'sand']);
    // The default sprite's images share a pixel ratio, so the scale is a constant.
    expect(defaultLayer.props.getFillPatternScale).toBe(2 ** -12 / 2);
    expect(baseLayer.props.data).toEqual([features[3], features[4]]);
    expect(baseLayer.props.fillPatternAtlas).toBe(BASE_SPRITE.image);
    expect(baseLayer.props.data.map((f: unknown) => evaluate(baseLayer.props.getFillPattern, f))).toEqual([
      'hatched',
      'striped'
    ]);
    // The base sprite's images do not.
    expect(baseLayer.props.data.map((f: unknown) => evaluate(baseLayer.props.getFillPatternScale, f))).toEqual(
      [2 ** -12, 2 ** -12 / 2]
    );
  });

  test('interleaved sprites draw a sublayer per run, in tile order', () => {
    const features = [
      polygon({pattern: 'wetland'}),
      polygon({pattern: 'base:hatched'}),
      polygon({pattern: 'sand'}),
      polygon({pattern: 'base:striped'})
    ];
    const paint = {'fill-pattern': ['get', 'pattern'], 'fill-antialias': false};
    const layers = renderFills(paint, features);
    expect(layers.map(layer => layer.id)).toEqual([
      'test-tile-"fill"-pattern-0',
      'test-tile-"fill"-pattern-1',
      'test-tile-"fill"-pattern-0-1',
      'test-tile-"fill"-pattern-1-1'
    ]);
    expect(layers.map(layer => layer.props.data)).toEqual(features.map(feature => [feature]));
    expect(layers.map(layer => layer.props.fillPatternAtlas)).toEqual([
      DEFAULT_SPRITE.image,
      BASE_SPRITE.image,
      DEFAULT_SPRITE.image,
      BASE_SPRITE.image
    ]);
  });

  test('interleaved sprites draw all fills, then the outline of each run with its images', () => {
    const features = [
      polygon({pattern: 'wetland'}),
      polygon({pattern: 'base:hatched'}),
      polygon({pattern: 'missing'}),
      polygon({pattern: 'sand'})
    ];
    const layers = renderFills({'fill-pattern': ['get', 'pattern']}, features);
    const runs = ['0', '1', '0-1'];
    expect(layers.map(layer => layer.id)).toEqual([
      ...runs.map(run => `test-tile-"fill"-pattern-${run}`),
      ...runs.map(run => `test-tile-"fill"-pattern-${run}-outline`)
    ]);
    const [fills, outlines] = [layers.slice(0, 3), layers.slice(3)];
    for (const layer of fills) {
      expect([layer.props.filled, layer.props.stroked]).toEqual([true, false]);
    }
    for (const layer of outlines) {
      expect([layer.props.filled, layer.props.stroked]).toEqual([false, true]);
    }
    for (const prop of ['data', 'fillPatternAtlas']) {
      expect(outlines.map(layer => layer.props[prop])).toEqual(fills.map(layer => layer.props[prop]));
    }
  });

  test('interleaved sprites draw all fills, then all outlines in tile order', () => {
    // MapLibre GL JS draws all of a fill layer's fills, then all of its outlines: a later fill
    // never covers an earlier outline.
    const features = [
      polygon({pattern: 'wetland', outline: '#ff0000'}),
      polygon({pattern: 'base:hatched', outline: '#00ff00'}),
      polygon({pattern: 'sand', outline: '#0000ff'})
    ];
    const layers = renderFills(
      {'fill-pattern': ['get', 'pattern'], 'fill-outline-color': ['get', 'outline']},
      features
    );
    expect(layers.map(layer => layer.id)).toEqual([
      'test-tile-"fill"-pattern-0',
      'test-tile-"fill"-pattern-1',
      'test-tile-"fill"-pattern-0-1',
      'test-tile-"fill"-outline'
    ]);
    const fills = layers.slice(0, 3);
    expect(fills.map(layer => [layer.props.filled, layer.props.stroked])).toEqual([
      [true, false],
      [true, false],
      [true, false]
    ]);
    const outline = layers[3];
    expect(outline.props.filled).toBe(false);
    expect(outline.props.stroked).toBe(true);
    expect(outline.props.data).toBe(features);
    expect(features.map(feature => evaluate(outline.props.getLineColor, feature))).toEqual([
      [255, 0, 0, 255],
      [0, 255, 0, 255],
      [0, 0, 255, 255]
    ]);
  });

  test('one sprite draws one sublayer of the tile features', () => {
    const features = [polygon({pattern: 'wetland'}), polygon({pattern: 'sand'})];
    const layers = renderFills({'fill-pattern': ['get', 'pattern']}, features);
    expect(layers.map(layer => layer.id)).toEqual(['test-tile-"fill"-pattern-0']);
    expect(layers[0].props.data).toEqual(features);
    const [constant] = renderFills({'fill-pattern': 'wetland'}, features);
    expect(constant.props.data).toBe(features);
  });

  test('a style edit that changes what draws the pattern makes a new sublayer', () => {
    // deck.gl initializes an extension's attributes only on a new layer: a fill or an outline that
    // keeps its id would draw the pattern without them.
    const [plain, patterned, outlined] = [
      {'fill-color': '#ff0000'},
      {'fill-pattern': 'wetland'},
      {'fill-pattern': 'wetland', 'fill-outline-color': '#ff0000'}
    ].map(paint => renderFills(paint));
    expect([patterned[0], outlined[0]].map(drawsPatternOutline)).toEqual([true, false]);
    const ids = [plain, patterned, outlined].flat().map(layer => layer.id);
    expect(ids).toHaveLength(3);
    expect(new Set(ids).size).toBe(3);
    // An edit of the zoom or of another property keeps the sublayer.
    const [edited] = renderFills({'fill-pattern': 'sand', 'fill-opacity': 0.5}, undefined, {zoom: 13});
    expect(edited.id).toBe(patterned[0].id);
  });

  test.each([
    ['on an SDF image', {'fill-color': ['get', 'color']}, {filled: true}],
    ['of the outline', {'fill-outline-color': ['get', 'color']}, {filled: false, stroked: true}]
  ])('an opacity of 0 draws nothing, also with a data-driven color %s', (_title, colors, picked) => {
    const sprite = {...DEFAULT_SPRITE, mapping: {dots: {...entry(), mask: true}}};
    const features = [polygon({color: '#ff0000'})];
    const paint = {'fill-pattern': 'dots', ...colors};
    const render = (opacity: unknown, zoom = 12) =>
      renderFills({...paint, 'fill-opacity': opacity}, features, {zoom, spriteAtlases: [sprite]});
    const isDrawn = (layer: any) => layer.filterSubLayer({layer, renderPass: 'screen', isPicking: false});
    const [invisible] = render(0);
    expect(isDrawn(invisible)).toBe(false);
    // As without a pattern, a pick finds what has a data-driven color: here the fill or its outline.
    expect(invisible.props).toMatchObject(picked);
    expect(invisible.filterSubLayer({layer: invisible, renderPass: 'picking:query', isPicking: true})).toBe(true);
    const byZoom = ['interpolate', ['linear'], ['zoom'], 12, 0, 13, 1];
    expect(render(byZoom, 11.5).map(isDrawn)).toEqual([false]);
    expect(render(byZoom, 12.5).map(isDrawn)).toEqual([true]);
    // Visible only between two zoom steps.
    const briefly = ['step', ['zoom'], 0, 12.1, 1, 12.2, 0];
    if ('stroked' in picked) expect(render(briefly, 12).map(isDrawn)).toEqual([true]);
    // MapLibre GL JS leaves out a layer whose opacity is a constant 0 only.
    expect(render(['case', ['has', 'color'], 0, 1]).map(isDrawn)).toEqual([true]);
  });

  test('the opacity and the SDF color by zoom are a tint, and the attribute stays white', () => {
    const byZoom = (from: unknown, to: unknown) => ['interpolate', ['linear'], ['zoom'], 12, from, 13, to];
    const paint = {
      'fill-pattern': ['get', 'image'],
      'fill-opacity': byZoom(0, 1),
      'fill-color': byZoom('#ff0000', '#00ff00')
    };
    const styleDefinition: any = {
      version: 8,
      sources: {tiles: {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']}},
      layers: [{id: 'fill', type: 'fill', source: 'tiles', paint}]
    };
    const spriteAtlases: SpriteAtlas[] = [
      {...DEFAULT_SPRITE, mapping: {dots: {...entry(), mask: true}}},
      {...BASE_SPRITE, mapping: {plain: entry()}}
    ];
    const data = [polygon({image: 'dots'}), polygon({image: 'base:plain'})];
    const render = (zoom: number, props = {}, styleLayerProps: any = null) => {
      const [vectorLayer]: any[] = getBasemapLayers({
        idPrefix: 'test', mode: 'map', zoom, spriteAtlases, styleDefinition, styleLayerProps
      }).slice(-1);
      const tile = {index: {x: 0, y: 0, z: 12}};
      return [vectorLayer.props.renderSubLayers({id: 'test-tile', data, tile, ...props})]
        .flat(2)
        .map((layer: any) => [layer.props.getFillColor, layer.props.fillPatternTintAtZoom]);
    };
    const [[dotsColor, dots], [plainColor, plain]] = render(12);
    expect([dotsColor, plainColor]).toEqual([[255, 255, 255, 255], [255, 255, 255, 255]]);
    const close = (values: number[]) => values.map(value => expect.closeTo(value, 2));
    expect(dots(12.4)).toEqual(close([0.6, 0.4, 0, 0.4]));
    expect(plain(12.4)).toEqual(close([1, 1, 1, 0.4]));
    // The same functions at the next zoom step, so that the sublayers do not change.
    const next = render(12.25).map(([, tint]) => tint);
    expect(next[0]).toBe(dots);
    expect(next[1]).toBe(plain);
    // A color of the application, and a highlight on WebGPU, keep the paint in attributes.
    const [styleLayer] = styleDefinition.layers;
    for (const layers of [
      render(12.5, {}, new Map([[styleLayer, {getLineColor: [0, 0, 0]}]])),
      render(12.5, {webgpuDevice: true, highlightedFeatureId: 1})
    ]) {
      // The layers of the highlight come after these.
      const [dotsLayer, plainLayer] = layers;
      expect(dotsLayer).toEqual([[128, 128, 0, 128].map(value => expect.closeTo(value, -0.5)), null]);
      expect(plainLayer).toEqual([[255, 255, 255, 128], null]);
    }
  });

  test('fill-pattern is evaluated at the integer zoom', () => {
    const paint = {'fill-pattern': ['step', ['zoom'], 'wetland', 13, 'sand']};
    expect(renderFills(paint, [polygon()], {zoom: 12.9})[0].props.getFillPattern).toBe('wetland');
    expect(renderFills(paint, [polygon()], {zoom: 13})[0].props.getFillPattern).toBe('sand');
    const dataPaint = {
      'fill-pattern': ['step', ['zoom'], ['get', 'low'], 13, ['get', 'high']]
    };
    const feature = polygon({low: 'wetland', high: 'sand'});
    const [low] = renderFills(dataPaint, [feature], {zoom: 12.9});
    expect(evaluate(low.props.getFillPattern, feature)).toBe('wetland');
    const [high] = renderFills(dataPaint, [feature], {zoom: 13.25});
    expect(evaluate(high.props.getFillPattern, feature)).toBe('sand');
  });

  test('the image expression sees the loaded sprite images', () => {
    const feature = polygon();
    const [layer] = renderFills(
      {'fill-pattern': ['coalesce', ['image', 'missing'], ['image', 'sand']]},
      [feature]
    );
    expect(evaluate(layer.props.getFillPattern, feature)).toBe('sand');
  });

  test('per-feature groups are reused while their inputs are unchanged', () => {
    const styleLayer = {paint: {'fill-pattern': ['get', 'pattern']}};
    const features = [polygon({pattern: 'wetland'}), polygon({pattern: 'base:hatched'})];
    const groups = getFillPatternGroups(features, styleLayer, 12, SPRITES);
    expect(getFillPatternGroups(features, styleLayer, 12.75, SPRITES)).toBe(groups);
    // The image depends on the sprites, so new sprites regroup the features.
    expect(getFillPatternGroups(features, styleLayer, 12, [...SPRITES])).not.toBe(groups);
    // A zoom-dependent pattern regroups at a new integer zoom only.
    const zoomLayer = {
      paint: {
        'fill-pattern': ['step', ['zoom'], ['get', 'pattern'], 13, 'sand']
      }
    };
    const zoomGroups = getFillPatternGroups(features, zoomLayer, 12, SPRITES);
    expect(getFillPatternGroups(features, zoomLayer, 12.5, SPRITES)).toBe(zoomGroups);
    expect(getFillPatternGroups(features, zoomLayer, 13, SPRITES)).not.toBe(zoomGroups);
  });

  test('a pattern keeps the outline in fill-outline-color', () => {
    const [layer] = renderFills({
      'fill-pattern': 'wetland',
      'fill-outline-color': '#ff0000'
    });
    expect(layer.props.stroked).toBe(true);
    expect(layer.props.getLineColor).toEqual([255, 0, 0, 255]);
    expect(drawsPatternOutline(layer)).toBe(false);
  });

  test('a pattern draws its own outline without fill-outline-color, as in MapLibre', () => {
    const paint = {'fill-pattern': 'wetland', 'fill-opacity': 0.4};
    const [layer] = renderFills(paint);
    expect([layer.props.filled, layer.props.stroked]).toEqual([true, true]);
    // The image gives the color, and `fill-opacity` the opacity, as in the fill.
    expect(layer.props.getLineColor).toEqual([255, 255, 255, 102]);
    expect(drawsPatternOutline(layer)).toBe(true);
    const [aliased] = renderFills({...paint, 'fill-antialias': false});
    expect([aliased.props.filled, aliased.props.stroked]).toEqual([true, false]);
    const [globe] = renderFills(paint, undefined, {mode: 'globe'});
    expect([globe.props.filled, globe.props.stroked]).toEqual([true, true]);
    expect(drawsPatternOutline(globe)).toBe(true);
  });

  test('an SDF image draws its outline in fill-color', () => {
    const [layer] = renderFills(
      {'fill-pattern': 'disc', 'fill-color': '#ff0000', 'fill-opacity': 0.4},
      undefined,
      {spriteAtlases: [{...DEFAULT_SPRITE, mapping: {disc: {...entry(), mask: true}}}]}
    );
    expect(layer.props.getLineColor).toEqual([255, 0, 0, 102]);
    expect(drawsPatternOutline(layer)).toBe(true);
  });
});

describe('fill-translate', () => {
  test('passes the offset and its anchor to the fill', () => {
    const [layer] = renderFills({
      'fill-color': '#000000',
      'fill-translate': [-2, 3]
    });
    expect(layer.props.extensions.some((ext: unknown) => ext instanceof FillTranslateExtension)).toBe(true);
    expect(layer.props.fillTranslate).toEqual([-2, 3]);
    expect(layer.props.fillTranslateAnchor).toBe('map');
    const [viewport] = renderFills({
      'fill-translate': [1, 1],
      'fill-translate-anchor': 'viewport'
    });
    expect(viewport.props.fillTranslateAnchor).toBe('viewport');
  });

  test('is evaluated at the zoom of each frame', () => {
    const paint = {
      'fill-translate': [
        'interpolate',
        ['linear'],
        ['zoom'],
        14,
        ['literal', [0, 0]],
        16,
        ['literal', [-2, -2]]
      ]
    };
    const [layer] = renderFills(paint, [polygon()], {zoom: 15});
    expect(layer.props.fillTranslateAtZoom(15.1)).toEqual([expect.closeTo(-1.1, 5), expect.closeTo(-1.1, 5)]);
  });

  test('a fill without fill-translate has no extension', () => {
    const [layer] = renderFills({'fill-color': '#000000'});
    // Its antialiasing outline is a sublayer of its own, not an extension.
    expect(layer.props.extensions || []).toEqual([]);
    expect(layer.props.fillTranslate).toBeUndefined();
  });

  test('combines with a pattern', () => {
    const [layer] = renderFills({
      'fill-pattern': 'wetland',
      'fill-translate': [1, 0]
    });
    expect(layer.props.extensions.map((ext: object) => ext.constructor)).toEqual([
      FillPatternExtension,
      FillTranslateExtension
    ]);
  });

  test('a viewport anchor turns the offset by the bearing, a map anchor does not', () => {
    expect(getFillTranslateOffset([10, 0], 'map', 90)).toEqual([10, 0]);
    // With east up on screen, screen right is south and screen down is west.
    const [x, y] = getFillTranslateOffset([10, 0], 'viewport', 90);
    expect(x).toBeCloseTo(0);
    expect(y).toBeCloseTo(10);
    const [downX, downY] = getFillTranslateOffset([0, 10], 'viewport', 90);
    expect(downX).toBeCloseTo(-10);
    expect(downY).toBeCloseTo(0);
  });
});

describe('fill extensions on WebGL and WebGPU', () => {
  const layer = (type: string) => ({context: {device: {type}}, props: {}}) as any;

  test('a patterned fill keeps its fill color, which the pattern is drawn with', () => {
    const pattern = new FillPatternExtension();
    expect(pattern.getSubLayerProps.call(layer('webgpu'), pattern).getFillColor).toBeUndefined();
    expect(pattern.getSubLayerProps.call(layer('webgl'), pattern).getFillColor).toBeUndefined();
  });

  test('a pattern on WebGPU places its pattern by a vec3 common position', () => {
    const pattern = new FillPatternExtension();
    // `isEnabled` asks for an attribute manager and a layer state.
    const shaders = pattern.getShaders.call(
      {...layer('webgpu'), state: {}, getAttributeManager: () => ({})},
      pattern
    );
    const wgsl = shaders.plugins
      .flatMap((plugin: any) => Object.entries(plugin.injections ?? {}))
      .filter(([key]: [string]) => key.startsWith('wgsl:'))
      .map(([, value]: [string, string]) => value)
      .join('\n');
    expect(wgsl).toContain('project_common_position_to_flat_continuous(geometry.position.xyz,');
    expect(wgsl).not.toContain('project_common_position_to_flat_continuous(geometry.position,');
  });

  test.each([[[1]], [[1, 2]], [[1, 1.25]], [[1, 1.5, 2]], [[2, 3]]])(
    'the common frame has a whole number of each image, with the pixel ratios %j',
    pixelRatios => {
      const pattern = new FillPatternExtension();
      const size = 20;
      const fillPatternMapping = {
        ...pixelRatios.map(pixelRatio => ({x: 0, y: 0, width: size, height: size, pixelRatio}))
      };
      const wrong: string[] = [];
      for (const drawn of pixelRatios) {
        const [width] = pattern.getCommonFrame({fillPatternMapping, getFillPatternScale: 1 / drawn})!;
        for (const pixelRatio of pixelRatios) {
          // The image that a fade starts from has half or two times its size.
          for (const scale of [0.5, 1, 2]) {
            const repeats = width / ((size / pixelRatio) * scale);
            if (Math.abs(repeats - Math.round(repeats)) > 1e-6) {
              wrong.push(`${drawn}: ${repeats} of ${pixelRatio} at ${scale}`);
            }
          }
        }
      }
      expect(wrong).toEqual([]);
    }
  );

  test('images whose sizes have no common multiple have no common frame', () => {
    const image = {x: 0, y: 0, width: 20, height: 20};
    const fillPatternMapping = {a: {...image, pixelRatio: 1}, b: {...image, pixelRatio: Math.PI}};
    const pattern = new FillPatternExtension();
    expect(pattern.getCommonFrame({fillPatternMapping, getFillPatternScale: 1})).toBeNull();
  });

  test('fill-translate adds GLSL on WebGL and WGSL on WebGPU', () => {
    const translate = new FillTranslateExtension();
    const [webgl] = translate.getShaders.call(layer('webgl')).plugins as any[];
    const [webgpu] = translate.getShaders.call(layer('webgpu')).plugins as any[];
    expect(webgl.injections[0].glsl).toContain('fillTranslate.offset');
    expect(webgpu.module.source).toContain('fn fillTranslate_getPosition');
    expect(webgpu.injections).toEqual([
      expect.objectContaining({stage: 'vertex', target: 'DECKGL_FILTER_GL_POSITION', order: -1})
    ]);
  });
});

describe('fill-pattern in the style draw order', () => {
  const square = [
    [
      [0, 0],
      [0.001, 0],
      [0.001, 0.001],
      [0, 0]
    ]
  ];
  const feature = (layerName: string, type: string, coordinates: unknown, properties = {}) => ({
    type: 'Feature',
    geometry: {type, coordinates},
    properties: {layerName, ...properties}
  });
  // Each tile has a landuse polygon with an image from each sprite.
  const content = [
    feature('water', 'Polygon', square),
    feature('building', 'Polygon', square),
    feature('landuse', 'Polygon', square, {pattern: 'wetland'}),
    feature('landuse', 'Polygon', square, {pattern: 'base:hatched'}),
    feature('road', 'LineString', square[0])
  ];
  const missing = feature('landuse', 'Polygon', square, {pattern: 'missing'});
  const WATER = {id: 'water', type: 'fill', source: 'tiles', 'source-layer': 'water'};
  const BUILDINGS = {
    id: 'building-3d',
    type: 'fill-extrusion',
    source: 'tiles',
    'source-layer': 'building',
    minzoom: 14
  };
  const LANDUSE = {
    id: 'landuse',
    type: 'fill',
    source: 'tiles',
    'source-layer': 'landuse',
    paint: {'fill-pattern': ['get', 'pattern']}
  };
  const ROADS = {id: 'roads', type: 'line', source: 'tiles', 'source-layer': 'road'};

  /** The sublayers that the tile layer draws for two loaded tiles, in draw order. */
  function renderTwoTiles(mode: 'map' | 'globe', layers: unknown[]): any[] {
    const tileLayer: any = getBasemapLayers({
      idPrefix: 'test',
      mode,
      zoom: 15,
      spriteAtlases: SPRITES,
      styleDefinition: {
        version: 8,
        sources: {tiles: {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']}},
        layers
      } as any
    }).find((layer: any) => layer.id === 'test-tiles');
    const tile = (id: string, x: number) => ({
      id,
      index: {x, y: 0, z: 15},
      bbox: {west: 0, south: 0, east: 1, north: 1},
      isLoaded: true,
      content,
      layers: null
    });
    // Just enough layer state for `TileLayer.renderLayers` to render two loaded tiles.
    tileLayer.context = {viewport: {zoom: 15, resolution: 0}};
    tileLayer.internalState = {};
    tileLayer.state = {
      tileLayers: new Map(),
      tileset: {tiles: [tile('a', 0), tile('b', 1)]}
    };
    return getStyleSubLayers(tileLayer.renderLayers());
  }

  test('the per-sprite sublayers of each tile draw in style order, after the extrusion', () => {
    const layers = renderTwoTiles('globe', [WATER, BUILDINGS, LANDUSE, ROADS]);
    expect(layers.map(layer => [layer.id, layer.props.styleLayerIndex])).toEqual([
      ['test-tiles-a-"water"', 0],
      ['test-tiles-b-"water"', 0],
      ['test-tiles-a-"building-3d"', 1],
      ['test-tiles-b-"building-3d"', 1],
      ['test-tiles-a-"landuse"-pattern-0', 2],
      ['test-tiles-a-"landuse"-pattern-1', 2],
      ['test-tiles-a-"landuse"-pattern-0-outline', 2],
      ['test-tiles-a-"landuse"-pattern-1-outline', 2],
      ['test-tiles-b-"landuse"-pattern-0', 2],
      ['test-tiles-b-"landuse"-pattern-1', 2],
      ['test-tiles-b-"landuse"-pattern-0-outline', 2],
      ['test-tiles-b-"landuse"-pattern-1-outline', 2],
      ['test-tiles-a-"roads"', 3],
      ['test-tiles-b-"roads"', 3]
    ]);
    // After the extrusion, each sprite's sublayer draws over the buildings, as the other flat layers.
    const patterned = layers.filter(layer => layer.id.includes('"landuse"'));
    for (const layer of patterned) {
      expect(layer.props.parameters).toMatchObject({
        depthCompare: 'always',
        depthWriteEnabled: false,
        cullMode: 'back'
      });
    }
    // Each sprite's sublayers draw only its own images, from the tile's shared features.
    expect(patterned.map(layer => layer.props.data)).toEqual(
      [2, 3, 2, 3, 2, 3, 2, 3].map(index => [content[index]])
    );
  });

  test('before the extrusion, the per-sprite sublayers draw without depth on a globe', () => {
    const layers = renderTwoTiles('globe', [WATER, LANDUSE, BUILDINGS, ROADS]);
    const patterned = layers.filter(layer => layer.id.includes('"landuse"'));
    expect(patterned.map(layer => layer.props.styleLayerIndex)).toEqual(Array(8).fill(1));
    for (const layer of patterned) {
      expect(layer.props.parameters).toMatchObject({depthCompare: 'always', depthWriteEnabled: false});
    }
  });

  test('a missing image keeps its outline, in style order and over the buildings', () => {
    content.splice(4, 0, missing);
    let layers: any[];
    try {
      layers = renderTwoTiles('globe', [
        WATER,
        BUILDINGS,
        {...LANDUSE, paint: {...LANDUSE.paint, 'fill-outline-color': '#ff0000'}},
        ROADS
      ]);
    } finally {
      content.splice(4, 1);
    }
    const landuse = layers.filter(layer => layer.id.includes('"landuse"'));
    expect(landuse.map(layer => layer.id)).toEqual([
      'test-tiles-a-"landuse"-pattern-0',
      'test-tiles-a-"landuse"-pattern-1',
      'test-tiles-a-"landuse"-outline',
      'test-tiles-b-"landuse"-pattern-0',
      'test-tiles-b-"landuse"-pattern-1',
      'test-tiles-b-"landuse"-outline'
    ]);
    const outlines = landuse.filter(layer => layer.id.endsWith('-outline'));
    for (const layer of outlines) {
      // The outlines of all features, after all fills, the missing image's included.
      expect(layer.props.data).toEqual([content[2], content[3], missing]);
      expect(layer.props.styleLayerIndex).toBe(2);
      expect(layer.props.parameters).toMatchObject({depthCompare: 'always', depthWriteEnabled: false});
      // No fill, only the outline.
      expect(layer.props.getFillColor).toEqual([0, 0, 0, 0]);
      expect(layer.props.stroked).toBe(true);
      expect(layer.props.getLineColor).toEqual([255, 0, 0, 255]);
    }
  });

  test('on a map, the per-sprite sublayers before an extrusion are depth-tested', () => {
    const layers = renderTwoTiles('map', [WATER, LANDUSE, BUILDINGS, ROADS]);
    const patterned = layers.filter(layer => layer.id.includes('"landuse"'));
    // The fills of two sprites, then their outlines, in each of two tiles.
    expect(patterned).toHaveLength(8);
    for (const layer of patterned) {
      expect(layer.props.parameters).toMatchObject({depthCompare: 'less-equal', depthWriteEnabled: false});
    }
  });
});

describe('missing pattern images', () => {
  test('draw their outline but no fill when other features have an image', () => {
    const features = [polygon({pattern: 'wetland'}), polygon({pattern: 'missing'})];
    const paint = {'fill-pattern': ['get', 'pattern'], 'fill-outline-color': '#ff0000'};
    const [patterned, outline] = renderFills(paint, features);
    expect(patterned.props.data).toEqual([features[0]]);
    expect(patterned.props.stroked).toBe(false);
    expect(outline.id).toBe('test-tile-"fill"-outline');
    expect(outline.props.data).toEqual(features);
    expect(outline.props.getFillColor).toEqual([0, 0, 0, 0]);
    expect(outline.props.getLineColor).toEqual([255, 0, 0, 255]);
    // The features without an image are reused while the groups are.
    const styleLayer = {paint};
    const groups = getFillPatternGroups(features, styleLayer, 12, SPRITES);
    expect(getFeaturesWithoutPattern(features, groups)).toEqual([features[1]]);
    expect(getFeaturesWithoutPattern(features, groups)).toBe(
      getFeaturesWithoutPattern(features, getFillPatternGroups(features, styleLayer, 12.5, SPRITES))
    );
  });

  test('add no layer without fill-outline-color', () => {
    const features = [polygon({pattern: 'wetland'}), polygon({pattern: 'missing'})];
    const layers = renderFills({'fill-pattern': ['get', 'pattern']}, features);
    expect(layers.map(layer => layer.id)).toEqual(['test-tile-"fill"-pattern-0']);
  });
});

describe('pattern atlases', () => {
  test('up to three images are cached per sprite; more images are kept by their group', () => {
    expect(getPatternAtlas(DEFAULT_SPRITE, ['wetland'])).toBe(
      getPatternAtlas(DEFAULT_SPRITE, ['wetland'])
    );
    // A pattern and the two images it cross-fades from.
    expect(getPatternAtlas(DEFAULT_SPRITE, ['sand', 'wetland'])).toBe(
      getPatternAtlas(DEFAULT_SPRITE, ['sand', 'wetland'])
    );
    expect(getPatternAtlas(DEFAULT_SPRITE, ['sand', 'wetland'])).not.toBe(
      getPatternAtlas(DEFAULT_SPRITE, ['wetland'])
    );
    // Larger sets of images vary from tile to tile, so they are not cached beyond their group.
    const sprite: SpriteAtlas = {
      ...DEFAULT_SPRITE,
      mapping: {a: entry(), b: entry(), c: entry(), d: entry()}
    };
    expect(getPatternAtlas(sprite, ['a', 'b', 'c', 'd'])).not.toBe(
      getPatternAtlas(sprite, ['a', 'b', 'c', 'd'])
    );
    const group = getFillPatternGroups(
      [polygon({pattern: 'wetland'}), polygon({pattern: 'sand'})],
      {paint: {'fill-pattern': ['get', 'pattern']}},
      12,
      SPRITES
    )[0];
    getFillPatternProps(group, 12);
    const atlas = group.patternAtlas;
    expect(atlas).toBeDefined();
    // A new zoom step regenerates the tile's layers from the same group and atlas.
    getFillPatternProps(group, 13);
    expect(group.patternAtlas).toBe(atlas);
  });

  test('per-feature sets of images are kept by their tile, not by the sprite', () => {
    const names = Array.from({length: 12}, (_, index) => `image-${index}`);
    const sprite: SpriteAtlas = {
      id: 'default',
      image: {name: 'many images'} as any,
      mapping: Object.fromEntries(names.map(name => [name, entry()]))
    };
    const paint = {'fill-pattern': ['get', 'pattern']};
    // 200 tiles, each with its own data-driven set of two or three images, as a pan loads them.
    const tileAtlases = Array.from({length: 200}, (_, tile) => {
      const count = 2 + (tile % 2);
      const features = Array.from({length: count}, (_, index) =>
        polygon({pattern: names[(tile * 7 + index * (1 + (tile % 5))) % names.length]})
      );
      const [group] = getFillPatternGroups(features, {paint}, 12, [sprite]);
      expect(group.names.length).toBeGreaterThanOrEqual(2);
      getFillPatternProps(group, 12);
      return group.patternAtlas;
    });
    expect(tileAtlases.every(Boolean)).toBe(true);
    // Unloaded tiles take their atlases with them: the sprite keeps none of these sets.
    expect(getCachedPatternAtlasCount(sprite)).toBe(0);
    // Two tiles with the same set of images do not share an atlas that outlives them.
    const tileFeatures = () => [polygon({pattern: names[0]}), polygon({pattern: names[1]})];
    const [first] = getFillPatternGroups(tileFeatures(), {paint}, 12, [sprite]);
    const [second] = getFillPatternGroups(tileFeatures(), {paint}, 12, [sprite]);
    getFillPatternProps(first, 12);
    getFillPatternProps(second, 12);
    expect(first.patternAtlas).not.toBe(second.patternAtlas);
    expect(getCachedPatternAtlasCount(sprite)).toBe(0);
  });

  test('a pattern that does not depend on feature data shares its atlas across tiles', () => {
    const sprite: SpriteAtlas = {
      id: 'default',
      image: {name: 'zoom images'} as any,
      mapping: {a: entry(), b: entry(), c: entry()}
    };
    // At zoom 12, the "to" image b and the zoom 13 image c; the zoom 11 image a is drawn as b, as
    // MapLibre GL JS draws it (see `getFillPatternGroups`). From zoom 13, c alone.
    const paint = {'fill-pattern': ['step', ['zoom'], 'a', 12, 'b', 13, 'c']};
    const atlasesAt = (zoom: number) =>
      Array.from({length: 50}, () => {
        const [group] = getFillPatternGroups([polygon()], {paint}, zoom, [sprite]);
        getFillPatternProps(group, zoom);
        return group.patternAtlas;
      });
    const atZoom12 = atlasesAt(12.5);
    expect(atZoom12.every(atlas => atlas === atZoom12[0])).toBe(true);
    expect(getCachedPatternAtlasCount(sprite)).toBe(1);
    const atZoom13 = atlasesAt(13.5);
    expect(atZoom13[0]).not.toBe(atZoom12[0]);
    expect(getCachedPatternAtlasCount(sprite)).toBe(2);
    // The same image at a zoom step far from the stops: the same atlas.
    expect(atlasesAt(16)[0]).toBe(atZoom13[0]);
    expect(getCachedPatternAtlasCount(sprite)).toBe(2);
  });

  describe('with a canvas', () => {
    /** The options of each `getContext` call, and the size of each `getImageData` read. */
    const contextOptions: unknown[] = [];
    const reads: number[][] = [];

    /** A 2D canvas that records how it is asked for its context and read. */
    class RecordingCanvas {
      constructor(
        readonly width: number,
        readonly height: number
      ) {}

      getContext(type: string, options?: unknown) {
        contextOptions.push(options);
        return type === '2d'
          ? {
              drawImage: () => {},
              getImageData: (_x: number, _y: number, width: number, height: number) => {
                reads.push([width, height]);
                return {width, height, data: new Uint8ClampedArray(width * height * 4)};
              }
            }
          : null;
      }
    }

    afterEach(() => {
      vi.unstubAllGlobals();
      contextOptions.length = 0;
      reads.length = 0;
    });

    test('reads the atlas back from a canvas that is kept in memory, not on the GPU', () => {
      vi.stubGlobal('OffscreenCanvas', RecordingCanvas);
      // A set of images that no other test makes, so that no cache answers.
      const atlas = getPatternAtlas(BASE_SPRITE, ['hatched', 'striped']);
      // Two images of 16 by 16 pixels in one row, each with a 1 pixel border.
      expect(reads).toEqual([[36, 18]]);
      expect(atlas.image).toMatchObject({width: 36, height: 18});
      // A GPU canvas gives its pixels back only after the GPU has drawn all earlier work, the
      // map's frames included: on a busy GPU that blocks the main thread for the whole queue.
      expect(contextOptions).toEqual([{willReadFrequently: true}]);
    });
  });

  test('packs images into rows within the texture size limit', () => {
    const sizes = Array.from({length: 128}, () => ({width: 128, height: 128}));
    const packing = packPatternImages(sizes)!;
    expect(packing.width).toBeLessThanOrEqual(MAX_PATTERN_ATLAS_SIZE);
    expect(packing.height).toBeLessThanOrEqual(MAX_PATTERN_ATLAS_SIZE);
    // Each image and its 1 pixel border lie inside the atlas and overlap no other.
    const boxes = packing.positions.map(([x, y], index) => [
      x - 1,
      y - 1,
      x + sizes[index].width + 1,
      y + sizes[index].height + 1
    ]);
    for (const [index, [left, top, right, bottom]] of boxes.entries()) {
      expect(left).toBeGreaterThanOrEqual(0);
      expect(top).toBeGreaterThanOrEqual(0);
      expect(right).toBeLessThanOrEqual(packing.width);
      expect(bottom).toBeLessThanOrEqual(packing.height);
      for (const [l, t, r, b] of boxes.slice(index + 1)) {
        expect(left >= r || right <= l || top >= b || bottom <= t).toBe(true);
      }
    }
  });

  test('packs images of mixed sizes, and gives up beyond the limit', () => {
    const sizes = [
      {width: 15, height: 15},
      {width: 64, height: 32},
      {width: 7, height: 40},
      {width: 30, height: 30}
    ];
    const packing = packPatternImages(sizes, 80)!;
    expect(packing.width).toBeLessThanOrEqual(80);
    expect(packing.positions).toHaveLength(4);
    expect(packPatternImages([{width: 100, height: 10}], 80)).toBeNull();
    expect(
      packPatternImages(
        Array.from({length: 10}, () => ({width: 38, height: 38})),
        80
      )
    ).toBeNull();
  });
});

describe('bleedIntoTransparentPixels', () => {
  test('gives transparent pixels next to visible ones their alpha-weighted color, and no alpha', () => {
    // A row of 4 pixels: opaque red, half-transparent blue, transparent, transparent.
    const data = new Uint8ClampedArray([255, 0, 0, 255, 0, 0, 255, 85, 0, 0, 0, 0, 0, 0, 0, 0]);
    bleedIntoTransparentPixels({data, width: 4, height: 1} as ImageData);
    expect(Array.from(data.slice(0, 8))).toEqual([255, 0, 0, 255, 0, 0, 255, 85]);
    // Next to the blue pixel only.
    expect(Array.from(data.slice(8, 12))).toEqual([0, 0, 255, 0]);
    // Next to transparent pixels only: unchanged.
    expect(Array.from(data.slice(12, 16))).toEqual([0, 0, 0, 0]);
  });

  test('takes no color from outside its rectangle', () => {
    // Opaque red at x = 0, then a rectangle from x = 1: transparent, opaque white.
    const data = new Uint8ClampedArray([255, 0, 0, 255, 0, 0, 0, 0, 255, 255, 255, 255]);
    bleedIntoTransparentPixels({data, width: 3, height: 1} as ImageData, [1, 0, 3, 1]);
    expect(Array.from(data.slice(4, 8))).toEqual([255, 255, 255, 0]);
  });

  test('weighs neighbors by their alpha', () => {
    // Opaque red, transparent, blue at a third of the alpha.
    const data = new Uint8ClampedArray([255, 0, 0, 255, 0, 0, 0, 0, 0, 0, 255, 85]);
    bleedIntoTransparentPixels({data, width: 3, height: 1} as ImageData);
    expect(Array.from(data.slice(4, 8))).toEqual([191, 0, 64, 0]);
  });

  test('bleeds in place, copying nothing of the image', () => {
    // An atlas makes one call per packed image: a copy of the whole atlas in each call would
    // copy 128 times 4030 x 650 pixels, 1.25 GiB, for 128 images.
    const data = new Uint8ClampedArray([255, 0, 0, 255, 0, 0, 0, 0]);
    data.slice = () => {
      throw new Error('copied the image');
    };
    bleedIntoTransparentPixels({data, width: 2, height: 1} as ImageData);
    expect(Array.from(data.subarray(4, 8))).toEqual([255, 0, 0, 0]);
  });

  test('draws as a bleed from a copy of the image taken before each rectangle', () => {
    // Bleeding writes only to transparent pixels, which weigh nothing, so no copy is needed.
    let seed = 1;
    const random = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    const [width, height] = [23, 17];
    const data = new Uint8ClampedArray(width * height * 4).map((_, i) =>
      i % 4 === 3 && random() < 0.6 ? 0 : Math.floor(random() * 256)
    );
    const expected = data.slice();
    const rectangles = Array.from({length: 12}, () => {
      const [left, top] = [Math.floor(random() * width), Math.floor(random() * height)];
      const right = left + 1 + Math.floor(random() * (width - left));
      return [left, top, right, top + 1 + Math.floor(random() * (height - top))];
    });
    rectangles.push([0, 0, width, height]);
    for (const [left, top, right, bottom] of rectangles) {
      bleedIntoTransparentPixels({data, width, height} as ImageData, [left, top, right, bottom]);
      const source = expected.slice();
      for (let y = top; y < bottom; y++) {
        for (let x = left; x < right; x++) {
          const i = (y * width + x) * 4;
          if (source[i + 3] !== 0) {
            continue;
          }
          const sum = [0, 0, 0, 0];
          for (let ny = Math.max(top, y - 1); ny <= Math.min(bottom - 1, y + 1); ny++) {
            for (let nx = Math.max(left, x - 1); nx <= Math.min(right - 1, x + 1); nx++) {
              const j = (ny * width + nx) * 4;
              for (let c = 0; c < 3; c++) {
                sum[c] += source[j + c] * source[j + 3];
              }
              sum[3] += source[j + 3];
            }
          }
          if (sum[3]) {
            for (let c = 0; c < 3; c++) {
              expected[i + c] = sum[c] / sum[3];
            }
          }
        }
      }
      expect(Array.from(data), `[${left}, ${top}, ${right}, ${bottom}]`).toEqual(
        Array.from(expected)
      );
    }
  });
});
