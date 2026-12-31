// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/* eslint-disable import/no-extraneous-dependencies */
import {log} from '@deck.gl/core';
import {describe, expect, test, vi} from 'vitest';
import {ExtrusionDepthExtension, shouldDrawDepthFirst} from '../src/extrusion-depth-extension';
import {FillExtrusionLightingExtension} from '../src/fill-extrusion-lighting-extension';
import {
  FILL_EXTRUSION_PATTERN_HEIGHT_SCALE,
  FillExtrusionPatternExtension,
  getWallDistances
} from '../src/fill-extrusion-pattern-extension';
import {FillPatternExtension} from '../src/fill-style-extensions';
import {getBasemapLayers} from '../src/globe-layers';
import type {SpriteAtlas, SpriteIconMappingEntry} from '../src/sprite';

function entry(pixelRatio = 1): SpriteIconMappingEntry {
  return {x: 0, y: 0, width: 16, height: 16, mask: false, pixelRatio};
}

const DEFAULT_SPRITE: SpriteAtlas = {
  id: 'default',
  image: {name: 'default image'} as any,
  mapping: {bricks: entry(2), tiles: entry(1)}
};
const BASE_SPRITE: SpriteAtlas = {
  id: 'base',
  image: {name: 'base image'} as any,
  mapping: {glass: entry(1)}
};
const SPRITES = [DEFAULT_SPRITE, BASE_SPRITE];

function building(properties: Record<string, unknown> = {}) {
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

/** Renders one fill-extrusion style layer for one tile and returns its sublayers. */
function renderExtrusions(
  paint: Record<string, unknown>,
  features: unknown[] = [building()],
  {
    zoom = 15,
    spriteAtlases = SPRITES,
    extrusionLighting
  }: {zoom?: number; spriteAtlases?: SpriteAtlas[] | null; extrusionLighting?: 'style' | 'deck'} = {}
): any[] {
  const vectorLayer: any = getBasemapLayers({
    idPrefix: 'test',
    mode: 'map',
    zoom,
    spriteAtlases,
    extrusionLighting,
    styleDefinition: {
      version: 8,
      sources: {tiles: {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']}},
      layers: [
        {
          id: 'building',
          type: 'fill-extrusion',
          source: 'tiles',
          paint: {'fill-extrusion-height': 20, ...paint}
        }
      ]
    } as any
  }).find(layer => layer.id === 'test-tiles');
  return [
    vectorLayer.props.renderSubLayers({
      ...vectorLayer.props,
      id: 'test-tile',
      data: features,
      tile: {index: {x: 0, y: 0, z: Math.floor(zoom)}}
    })
  ]
    .flat(2)
    .filter(Boolean);
}

function extensionTypes(layer: any): unknown[] {
  return layer.props.extensions.map((extension: object) => extension.constructor);
}

describe('fill-extrusion-pattern', () => {
  test('draws the image from the sprite on the roofs and walls, shaded by the light', () => {
    const [layer] = renderExtrusions({
      'fill-extrusion-pattern': 'bricks',
      'fill-extrusion-color': '#ff0000',
      'fill-extrusion-opacity': 0.5
    });
    // The pattern comes before the light, which shades it in the fragment stage on WebGPU.
    expect(extensionTypes(layer)).toEqual([
      ExtrusionDepthExtension,
      FillPatternExtension,
      FillExtrusionLightingExtension,
      FillExtrusionPatternExtension
    ]);
    expect(layer.props.extruded).toBe(true);
    expect(layer.props.fillPatternAtlas).toBe(DEFAULT_SPRITE.image);
    expect(layer.props.fillPatternMapping).toBe(DEFAULT_SPRITE.mapping);
    expect(layer.props.fillPatternMask).toBe(false);
    expect(layer.props.fillPatternSizeUnits).toBe('common');
    expect(layer.props.getFillPattern).toBe('bricks');
    // The image replaces fill-extrusion-color; the opacity is the layer's, as for solid colors.
    expect(layer.props.getFillColor).toEqual([255, 255, 255, 255]);
    expect(layer.props.opacity ** (1 / 2.2)).toBeCloseTo(0.5, 6);
  });

  test('the pattern is one CSS pixel per image pixel at the integer zoom', () => {
    const [layer] = renderExtrusions({'fill-extrusion-pattern': 'bricks'}, [building()], {
      zoom: 15.6
    });
    expect(layer.props.getFillPatternScale).toBe(2 ** -15 / 2);
  });

  test('packs the image and the images that it fades from in two attributes', () => {
    const image = (x: number, pixelRatio = 1) => ({...entry(pixelRatio), x, height: 24});
    const feature = building({below: 'a', own: 'b', above: 'c'});
    const getPacked = (pattern: unknown, positionOfC = 32) => {
      const mapping = {a: image(0), b: image(16, 2), c: image(positionOfC)};
      const [layer] = renderExtrusions({'fill-extrusion-pattern': pattern}, [feature], {
        zoom: 15.6,
        spriteAtlases: [{...DEFAULT_SPRITE, mapping}]
      });
      const {props} = layer;
      expect(props.fillPatternZoom).toBe(15);
      return [
        props.getPackedFillPattern, props.getPackedFillPatternFades, props.getFillPatternFadeTransform
      ].map(value => (typeof value === 'function' ? value(props.data[0]) : value));
    };
    const size = 15 + 4096 * 23;
    // The scale of `b`, and its rows from the top of the world to the bottom: 2 ** 25 / 24 repeats.
    const oneThird = expect.closeTo(1 / 3, 6);
    const twoThirds = expect.closeTo(2 / 3, 6);
    const own = [16, size, 2 ** -15 / 2, oneThird];
    // The sizes of the other images for the scale of `b`, and their rows.
    expect(getPacked('b')).toEqual([own, [16, size, 16, size], [1, 1, twoThirds, twoThirds]]);
    const perFeature = [
      'step', ['zoom'], ['get', 'below'], 15, ['get', 'own'], 16, ['get', 'above']
    ];
    expect(getPacked(perFeature)).toEqual([own, [0, size, 32, size], [2, 2, oneThird, oneThird]]);
    // Two numbers cannot hold the place of an image that is past 4,096 pixels: `b` replaces it.
    const warn = vi.spyOn(log, 'warn').mockReturnValue(() => {});
    expect(getPacked(perFeature, 4096)).toEqual([
      own, [0, size, 16, size], [2, 1, oneThird, twoThirds]
    ]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('The fill-extrusion-pattern "c"'));
    warn.mockRestore();
    // MapLibre GL JS has no image of the zoom below for a pattern that depends only on the zoom.
    expect(getPacked(['step', ['zoom'], 'a', 15, 'b', 16, 'c'])).toEqual([
      own, [16, size, 32, size], [1, 2, twoThirds, oneThird]
    ]);
  });

  test('a missing image, or sprites still loading, draw nothing', () => {
    expect(renderExtrusions({'fill-extrusion-pattern': 'missing'})).toEqual([]);
    expect(
      renderExtrusions({'fill-extrusion-pattern': 'bricks'}, [building()], {spriteAtlases: null})
    ).toEqual([]);
  });

  test('a data-driven pattern finds the image of a building above the ground', () => {
    const [layer] = renderExtrusions(
      {'fill-extrusion-pattern': ['get', 'kind'], 'fill-extrusion-base': 5},
      [building({kind: 'bricks'})]
    );
    const [raised] = layer.props.data;
    expect(layer.props.getFillPattern(raised)).toBe('bricks');
    expect(layer.props.fillPatternMapping[layer.props.getFillPattern(raised)].pixelRatio).toBe(2);
  });

  test('a building above the ground takes the images of its feature without a new evaluation', () => {
    let reads = 0;
    const properties = {
      get kind() {
        reads++;
        return 'bricks';
      }
    };
    const pattern = ['step', ['zoom'], 'tiles', 15, ['get', 'kind'], 16, 'tiles'];
    const [{props}] = renderExtrusions(
      {'fill-extrusion-pattern': pattern, 'fill-extrusion-base': 5},
      [building(properties)]
    );
    const readsOfGroups = reads;
    expect(readsOfGroups).toBeGreaterThan(0);
    const [raised] = props.data;
    expect(raised.geometry.coordinates[0][0]).toEqual([0, 0, 5]);
    expect(props.getFillPattern(raised)).toBe('bricks');
    // The images have different pixel ratios, so the scale is an accessor too.
    expect(props.getFillPatternScale(raised)).toBe(2 ** -15 / 2);
    for (const name of ['getFillPatternFadeIn', 'getFillPatternFadeOut']) {
      if (typeof props[name] === 'function') {
        expect(props[name](raised)).toBe('tiles');
      }
    }
    expect(reads).toBe(readsOfGroups);
  });

  test('a new pattern on the same style layer replaces the images of the features', () => {
    const features = [building({kind: 'bricks', next: 'tiles'})];
    const styleLayer: any = {
      id: 'building',
      type: 'fill-extrusion',
      source: 'tiles',
      paint: {'fill-extrusion-height': 20, 'fill-extrusion-pattern': ['get', 'kind']}
    };
    const render = () => {
      const vectorLayer: any = getBasemapLayers({
        idPrefix: 'test',
        mode: 'map',
        zoom: 15,
        spriteAtlases: SPRITES,
        styleDefinition: {
          version: 8,
          sources: {tiles: {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']}},
          layers: [styleLayer]
        } as any
      }).find(layer => layer.id === 'test-tiles');
      const sublayers = vectorLayer.props.renderSubLayers({
        ...vectorLayer.props,
        id: 'test-tile',
        data: features,
        tile: {index: {x: 0, y: 0, z: 15}}
      });
      return [sublayers].flat(2).filter(Boolean)[0];
    };
    const first = render();
    expect(first.props.getFillPattern(first.props.data[0])).toBe('bricks');
    styleLayer.paint = {
      'fill-extrusion-height': 20,
      'fill-extrusion-base': 9,
      'fill-extrusion-pattern': ['get', 'next']
    };
    const second = render();
    expect(second.props.data[0].geometry.coordinates[0][0]).toEqual([0, 0, 9]);
    expect(second.props.getFillPattern(second.props.data[0])).toBe('tiles');
  });

  test('a data-driven pattern draws one sublayer per sprite', () => {
    const features = [
      building({pattern: 'bricks'}),
      building({pattern: 'base:glass'}),
      building({pattern: 'missing'}),
      building({pattern: 'tiles'})
    ];
    const layers = renderExtrusions({'fill-extrusion-pattern': ['get', 'pattern']}, features);
    expect(layers.map(layer => layer.id)).toEqual([
      'test-tile-"building"-pattern-0',
      'test-tile-"building"-pattern-1'
    ]);
    expect(layers[0].props.data).toEqual([features[0], features[3]]);
    expect(layers[1].props.data).toEqual([features[1]]);
    // One building can hide another one with an image of another sprite.
    expect(layers.map(layer => layer.props.extrusionGroup)).toEqual(['building', 'building']);
  });

  test('a pattern and an opacity below 1 color only the closest surface, as in MapLibre', () => {
    const draw = (paint: Record<string, unknown>, props = {}) => {
      const layer = renderExtrusions(paint)[0].clone(props);
      return {depthFirst: shouldDrawDepthFirst(layer), cullMode: layer.props.parameters.cullMode};
    };
    const closestSurface = {depthFirst: true, cullMode: 'back'};
    expect(draw({'fill-extrusion-pattern': 'bricks'})).toEqual(closestSurface);
    expect(draw({'fill-extrusion-opacity': 0.9})).toEqual(closestSurface);
    // The depth test alone gives the closest surface of opaque extrusions.
    expect(draw({})).toEqual({depthFirst: false, cullMode: 'none'});
    // An application can set the opacity of the sublayers with `getStyleLayerProps`.
    expect(draw({}, {opacity: 0.5}).depthFirst).toBe(true);
    // The id of a style layer can be an empty string.
    expect(draw({'fill-extrusion-opacity': 0.9}, {extrusionGroup: ''}).depthFirst).toBe(true);
  });

  test('an opacity for each feature is the alpha of its color, below the opacity of the layer', () => {
    const opacity = ['get', 'opacity'];
    const features = [0, 0.001, 0.5, 1, undefined, 7].map(value => building({opacity: value}));
    const getProps = (paint: Record<string, unknown>) =>
      renderExtrusions({'fill-extrusion-opacity': opacity, ...paint}, features)[0].props;
    const getColors = (props: any) => props.data.map(props.getFillColor);
    const alphas = [0, 1, 128, 255, 255, 255];
    const plain = getProps({'fill-extrusion-color': 'rgba(255, 0, 0, 0.2)'});
    expect(getColors(plain)).toEqual(alphas.map(alpha => [255, 0, 0, alpha]));
    expect(plain.opacity).toBe(1);
    expect(plain.parameters.cullMode).toBe('back');
    expect(plain.isExtrusionTranslucent).toBe(true);
    expect(getColors(getProps({'fill-extrusion-pattern': 'bricks'}))).toEqual(
      alphas.map(alpha => [255, 255, 255, alpha])
    );
    // The light multiplies white by a color that depends on the zoom.
    const byZoom = ['interpolate', ['linear'], ['zoom'], 15, '#000000', 16, '#ffffff'];
    const tinted = getProps({'fill-extrusion-color': byZoom});
    expect(tinted.data.map(tinted.getFillColor)[2].slice(3)).toEqual([128]);
    expect(tinted.updateTriggers.getFillColor).toContain('opacity');
  });

  test('only an opacity for each feature adds a shader to the depth pass', () => {
    const getPlugins = (paint: Record<string, unknown>) => {
      const [extension] = renderExtrusions(paint)[0].props.extensions;
      return extension.getShaders.call({state: {polygonTesselator: {}}}, extension);
    };
    expect(getPlugins({'fill-extrusion-opacity': 0.5})).toBeNull();
    const byZoom = ['interpolate', ['linear'], ['zoom'], 15, 0, 16, 1];
    expect(getPlugins({'fill-extrusion-opacity': byZoom})).toBeNull();
    expect(getPlugins({'fill-extrusion-opacity': ['get', 'opacity']}).plugins).toHaveLength(1);
  });

  test('a patterned extrusion has an id of its own, also with one sprite', () => {
    // deck.gl initializes an extension's attributes only on a new layer: a style that adds a
    // pattern to an extrusion must not hand the pattern to the extrusion's earlier sublayer.
    const [plain] = renderExtrusions({'fill-extrusion-color': '#ff0000'});
    const patterned = renderExtrusions({'fill-extrusion-pattern': 'bricks'});
    expect(patterned.length).toBeGreaterThan(0);
    for (const layer of patterned) {
      expect(layer.id).not.toBe(plain.id);
    }
    expect(patterned.map(layer => layer.id)).toContain('test-tile-"building"-pattern-0');
  });

  test('an extrusion without a pattern keeps its color and extensions', () => {
    const [layer] = renderExtrusions({'fill-extrusion-color': '#ff0000'});
    expect(extensionTypes(layer)).toEqual([
      ExtrusionDepthExtension,
      FillExtrusionLightingExtension
    ]);
    expect(layer.props.getFillColor).toEqual([255, 0, 0, 255]);
  });

  test('a changed opacity keeps the extensions, so deck.gl keeps the attributes', () => {
    const [opaque] = renderExtrusions({});
    const [translucent] = renderExtrusions({'fill-extrusion-opacity': 0.5});
    expect(translucent.id).toBe(opaque.id);
    expect(translucent.props.extensions).toEqual(opaque.props.extensions);
  });
});

describe('getWallDistances', () => {
  const flat = (positions: ArrayLike<number>, index: number) => [
    positions[index * 3],
    positions[index * 3 + 1]
  ];
  // A closed rectangle with sides of 0.5 and 0.25, then a second ring: a line and back, with a length of 0.125.
  const RINGS = [
    [0.25, 0.25, 0], [0.75, 0.25, 0], [0.75, 0.5, 0], [0.25, 0.5, 0], [0.25, 0.25, 0],
    [0.5, 0.25, 5], [0.625, 0.25, 5], [0.5, 0.25, 5]
  ].flat();
  const RINGS_VALID = [1, 1, 1, 1, 0, 1, 1, 0];

  test('measures the walls of a ring one after the other, each one from its end, as MapLibre does', () => {
    const expected = [0.5, 0, 0.75, 0.5, 1.25, 0.75, 1.5, 1.25, 0, 0, 0.125, 0, 0.25, 0.125, 0, 0];
    expect([...getWallDistances(RINGS, RINGS_VALID, [0, 8], flat, flat)]).toEqual(expected);
    // The same rings as two polygons.
    expect([...getWallDistances(RINGS, RINGS_VALID, [0, 5, 8], flat, flat)]).toEqual(expected);
  });

  test('measures the walls of a tile on a map from the last to the first', () => {
    // In the coordinates of a tile, y goes to the south, and the rings turn against those of MapLibre.
    const distances = getWallDistances(RINGS, RINGS_VALID, [0, 8], flat, null);
    expect([...distances]).toEqual([
      1, 1.5, 0.75, 1, 0.25, 0.75, 0, 0.25, 0, 0, 0.125, 0.25, 0, 0.125, 0, 0
    ]);
  });

  test('gives no length to a wall where a tile was cut, as MapLibre does', () => {
    const positions = [
      [0.5, 0.25, 0], [1.25, 0.25, 0], [1.25, 0.5, 0], [0.5, 0.5, 0], [0.5, 0.25, 0]
    ].flat();
    // On a map, from its place outside the tile.
    const onMap = getWallDistances(positions, [1, 1, 1, 1, 0], [0, 5], flat, null);
    expect([...onMap]).toEqual([1, 1.75, 1, 1, 0.25, 1, 0, 0.25, 0, 0]);
    // A wall that is not drawn does not start the ring again.
    const notDrawn = getWallDistances(positions, [1, 0, 1, 1, 0], [0, 5], flat, flat);
    expect([...notDrawn]).toEqual([0.75, 0, 0.75, 0.75, 1.5, 0.75, 1.75, 1.5, 0, 0]);
  });

  test('measures a wall across the antimeridian the short way round', () => {
    // On a globe, positions are measured in Web Mercator from their longitude, which jumps from
    // 180 to -180: x from 512 to 0 common units.
    const positions = [511.5, 0, 0, 0.5, 0, 0, 0.5, 1, 0, 511.5, 1, 0, 511.5, 0, 0];
    expect([...getWallDistances(positions, [1, 1, 1, 1, 0], [0, 5], flat, flat)]).toEqual([
      1, 0, 2, 1, 3, 2, 4, 3, 0, 0
    ]);
    // The equal parts of a wall stay together there.
    const parts = [511.5, 0, 0, 0, 0, 0, 0.5, 0, 0, 0.5, 2, 0, 511.5, 0, 0];
    const distances = getWallDistances(parts, [1, 1, 1, 1, 0], [0, 5], flat, flat);
    expect([...distances].slice(0, 6)).toEqual([1, 0.5, 0.5, 0, 3, 1]);
  });

  test('measures the equal parts of a wall together, on a globe and in a projected view', () => {
    // One wall in three parts, then a wall that goes straight on but has another length, then a corner.
    const positions = [
      [0, 0, 0], [2, 0, 0], [4, 0, 0], [6, 0, 0], [7, 0, 0], [7, 4, 0], [0, 0, 0]
    ].flat();
    const distances = getWallDistances(positions, [1, 1, 1, 1, 1, 1, 0], [0, 7], flat, flat);
    expect([...distances].slice(0, 10)).toEqual([6, 4, 4, 2, 2, 0, 7, 6, 11, 7]);
  });

  test('reads only the vertices in use of a pooled buffer', () => {
    // deck.gl reuses typed arrays: past the vertices in use, a buffer holds older values.
    const positions = [0, 0, 0, 3, 0, 0, 0, 0, 0, 1e9, 1e9, 0];
    const vertexValid = [1, 1, 0, 1];
    const project = (values: ArrayLike<number>, index: number) => {
      if (values[index * 3] > 1e6) {
        throw new Error('invalid latitude');
      }
      return flat(values, index);
    };
    expect([...getWallDistances(positions, vertexValid, [0, 3], project, null)]).toEqual([
      3, 6, 0, 3, 0, 0
    ]);
  });

  test('handles no positions', () => {
    expect(getWallDistances([], [], [0], flat, null)).toEqual(new Float32Array(0));
  });
});

describe('FillExtrusionPatternExtension', () => {
  const extension = new FillExtrusionPatternExtension();
  const layerOn = (type: string, extruded = true): any => ({
    context: {device: {type}},
    state: {polygonTesselator: {}},
    props: {extruded}
  });

  test('applies to extruded polygons only', () => {
    expect(extension.isEnabled(layerOn('webgl'))).toBe(true);
    expect(extension.isEnabled(layerOn('webgpu'))).toBe(true);
    expect(extension.isEnabled(layerOn('webgl', false))).toBe(false);
  });

  test('adds GLSL on WebGL and WGSL on WebGPU, and the pattern shading of the light', () => {
    const webgl = extension.getShaders.call(layerOn('webgl'), extension);
    const webgpu = extension.getShaders.call(layerOn('webgpu'), extension);
    expect(webgl.defines).toEqual({FILL_EXTRUSION_PATTERN: 1});
    expect(webgpu.defines).toEqual({FILL_EXTRUSION_PATTERN: 1});
    for (const {plugins} of [webgl, webgpu]) {
      expect(plugins[0].vertexInputs).toEqual({fillExtrusionPatternDistances: 'vec2<f32>'});
    }
    const scale = FILL_EXTRUSION_PATTERN_HEIGHT_SCALE.toExponential();
    for (const [plugin, language] of [
      [webgl.plugins[0], 'glsl'],
      [webgpu.plugins[0], 'wgsl']
    ]) {
      const source = plugin.injections.map((injection: any) => injection[language]).join('');
      expect(source).toContain(`fillExtrusionPattern_height * ${scale}`);
    }
  });
});

describe("fill-extrusion-pattern with extrusionLighting: 'deck'", () => {
  test('keeps the style light, which shades the pattern, and casts shadows', () => {
    const [layer] = renderExtrusions({'fill-extrusion-pattern': 'bricks'}, [building()], {
      extrusionLighting: 'deck'
    });
    expect(extensionTypes(layer)).toContain(FillExtrusionLightingExtension);
    expect(layer.props.shadowEnabled).toBe(true);
  });
});
