// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {FirstPersonViewport, WebMercatorViewport} from '@deck.gl/core';
import {DataFilterExtension} from '@deck.gl/extensions';
import {IconLayer} from '@deck.gl/layers';
import {describe, expect, test, vi} from 'vitest';
import {LabelIconLayer} from '../src/globe-horizon-extension.ts';
import {isDrawnPixelByPixel} from '../src/icon-sampling.ts';
import {MVTLabelLayer} from '../src/mvt-label-layer.ts';
import {SdfIconExtension} from '../src/sdf-icon-extension.ts';
import {getSpriteIconMapping} from '../src/sprite.ts';
import type {SpriteAtlas} from '../src/sprite.ts';
import {StretchIconLayer} from '../src/stretch-icon-layer.ts';
import {getCompiledStyleProperty} from '../src/style-expression.ts';
import {SymbolSize} from '../src/symbol-size.ts';

const CAMERA = {width: 400, height: 300, longitude: 10, latitude: 50, zoom: 8};
const MAP = new WebMercatorViewport(CAMERA);

describe('isDrawnPixelByPixel', () => {
  test('needs images of the pixel ratio of the screen', () => {
    expect(isDrawnPixelByPixel(1, 1, MAP)).toBe(true);
    expect(isDrawnPixelByPixel(2, 2, MAP)).toBe(true);
    // The ratio of a canvas with a width in whole pixels.
    expect(isDrawnPixelByPixel(2, 1001 / 501, MAP)).toBe(true);
    expect(isDrawnPixelByPixel(2, 1.5, MAP)).toBe(false);
    expect(isDrawnPixelByPixel(2, 1, MAP)).toBe(false);
    // Images that are always mixed.
    expect(isDrawnPixelByPixel(0, 1, MAP)).toBe(false);
  });

  test('needs a view straight down on the map', () => {
    expect(isDrawnPixelByPixel(1, 1, new WebMercatorViewport({...CAMERA, bearing: 30}))).toBe(true);
    expect(isDrawnPixelByPixel(1, 1, new WebMercatorViewport({...CAMERA, pitch: 1}))).toBe(false);
    expect(isDrawnPixelByPixel(1, 1, new FirstPersonViewport({...CAMERA, pitch: 0}))).toBe(false);
  });
});

describe('LabelIconLayer shaders', () => {
  const getShaders = (
    LayerType: typeof IconLayer,
    type: 'webgl' | 'webgpu',
    {state = {}, extensions = []}: {state?: object; extensions?: SdfIconExtension[]} = {}
  ) => {
    const layer: any = new LayerType({id: 'icons', data: [], extensions});
    layer.state = state;
    layer.context = {
      device: {type},
      viewport: {},
      defaultShaderModules: [],
      defaultShaderPlugins: []
    };
    return layer.getShaders();
  };

  test('read the image without a sampler, in GLSL', () => {
    const {vs, fs} = getShaders(LabelIconLayer, 'webgl');
    expect(vs).toContain('vec2 pixelOffset = iconCorner + instanceOffsets;');
    expect(fs).toContain('vec4 texColor = iconSampling_getColor(');
    expect(fs).not.toContain('texture(');
  });

  test('read the image without a sampler, in both WGSL variants', () => {
    for (const [state, corner] of [
      [{}, 'inp.positions'],
      // Arrow columns draw the quad from the vertex index.
      [{columns: {}}, 'quadPosition']
    ] as const) {
      const {source} = getShaders(LabelIconLayer, 'webgpu', {state});
      expect(source).toContain(`let iconCorner = ${corner} / 2.0 * (iconSize + 2.0 * iconBorder);`);
      expect(source).toContain('var pixelOffset = iconCorner + inp.instanceOffsets;');
      expect(source).toContain('let texColor = iconSampling_getColor(');
      expect(source).not.toContain('textureSample(');
    }
  });

  // WebGPU guarantees 12 uniform blocks and 16 inter-stage locations. The extensions of an
  // application need some of them.
  test.each([
    ['LabelIconLayer', LabelIconLayer],
    ['StretchIconLayer', StretchIconLayer]
  ])('%s needs no uniform block and no inter-stage location more than deck.gl', (_name, LayerType) => {
    const getUse = (type: typeof IconLayer, extensions: SdfIconExtension[]) => {
      const {source, modules, plugins} = getShaders(type, 'webgpu', {extensions});
      const [, varyings] = /struct Varyings\s*\{([^}]*)\}/.exec(source)!;
      const getNames = (list: {name: string; uniformTypes?: object}[]) =>
        list.filter(({uniformTypes}) => uniformTypes).map(({name}) => name);
      return {
        blocks: [...getNames(modules), ...getNames(plugins.map(({module}: any) => module || {}))],
        extraVaryings: plugins.flatMap((plugin: any) => Object.keys(plugin.interStageVariables || {})),
        locations: [...varyings.matchAll(/@location\((\d+)\)/g)].map(match => Number(match[1]))
      };
    };
    const native = getUse(IconLayer, []);
    expect(native.blocks).toContain('icon');
    expect(native.locations).toEqual([0, 1, 2, 3, 4]);
    expect(getUse(LayerType as typeof IconLayer, [])).toEqual(native);
    // The colors of a distance field and of its halo.
    expect(getUse(LayerType as typeof IconLayer, [new SdfIconExtension()])).toEqual({
      ...native,
      locations: [...native.locations, 5, 6]
    });
  });
});

describe('LabelIconLayer: the nearest pixel', () => {
  /** Draws the frames of one view, 16 ms apart. */
  function createLayer(props: Record<string, unknown> = {}) {
    let view: WebMercatorViewport;
    const layerManager: any = {getViewports: () => [view], setNeedsRedraw: vi.fn()};
    const layer: any = new LabelIconLayer({id: 'icons', data: [], imagePixelRatio: 1, ...props});
    layer.state = {iconManager: {getTexture: () => null}};
    layer.context = {layerManager};
    const setUniforms = vi.spyOn(layer, 'setShaderModuleProps').mockReturnValue(undefined);
    let time = 0;
    return (
      zoom: number,
      layerProps: Record<string, unknown> = {},
      /** The camera of an effect. */
      effectViewport?: WebMercatorViewport
    ) => {
      time += 16;
      vi.spyOn(performance, 'now').mockReturnValue(time);
      view = new WebMercatorViewport({...CAMERA, zoom});
      layer.context.viewport = effectViewport ?? view;
      layer.props = Object.create(layer.props, Object.getOwnPropertyDescriptors(layerProps));
      layer.draw({shaderModuleProps: {project: {devicePixelRatio: 1}}});
      return (setUniforms.mock.lastCall![0] as any).icon.isNearest;
    };
  }

  test('is not for a map that zooms', () => {
    const drawFrame = createLayer();
    expect([8, 8, 8.1, 8.2, 8.3].map(zoom => drawFrame(zoom))).toEqual([1, 1, 1, 0, 0]);
  });

  test('is not for the first frame of an icon-size of 1 on a map that zooms', () => {
    const drawFrame = createLayer({imagePixelRatio: 0});
    expect([8, 8.1, 8.2].map(zoom => drawFrame(zoom))).toEqual([0, 0, 0]);
    expect(drawFrame(8.3, {imagePixelRatio: 1})).toBe(0);
  });

  test('is for icons with a size of 1 at the zoom of the view', () => {
    const layout = {'icon-size': ['interpolate', ['linear'], ['zoom'], 8, 1, 9, 2]};
    const styleLayer: any = {type: 'symbol', layout};
    const symbolSize = new SymbolSize(getCompiledStyleProperty(styleLayer, 'icon-size'), 1, 8);
    expect(createLayer({symbolSize})(8)).toBe(1);
    expect(createLayer({symbolSize})(8.1)).toBe(0);
    expect(createLayer({symbolSize: new SymbolSize(null, 1, 8)})(8.1)).toBe(1);
  });

  test('is not for icons that a soft filter of an application makes smaller', () => {
    const extensions = [new DataFilterExtension({filterSize: 1})];
    const filter = {extensions, filterRange: [0, 3], filterSoftRange: [1, 2]};
    expect(createLayer(filter)(8)).toBe(0);
    expect(createLayer({...filter, filterTransformSize: false})(8)).toBe(1);
    expect(createLayer({...filter, filterEnabled: false})(8)).toBe(1);
    expect(createLayer({...filter, filterSoftRange: null})(8)).toBe(1);
  });

  test('is not for icons that an effect draws into a texture', () => {
    const drawFrame = createLayer();
    expect(drawFrame(8)).toBe(1);
    expect(drawFrame(8, {}, new WebMercatorViewport({...CAMERA, zoom: 9}))).toBe(0);
    expect(drawFrame(8)).toBe(1);
  });
});

describe('MVTLabelLayer: the pixel ratio of the images', () => {
  const ATLAS: SpriteAtlas = {
    id: 'default',
    image: 'https://example.com/sprite.png',
    mapping: getSpriteIconMapping({
      normal: {x: 0, y: 0, width: 8, height: 8, pixelRatio: 1},
      fine: {x: 8, y: 0, width: 16, height: 16, pixelRatio: 2}
    } as any)
  };
  const OTHER_ATLAS: SpriteAtlas = {
    id: 'other',
    image: 'https://example.com/other.png',
    mapping: ATLAS.mapping
  };

  /** The pixel ratio for which the icons are drawn pixel by pixel at zoom 8, or 0. */
  function getImagePixelRatio(layout: Record<string, unknown>, images = ['fine']): number {
    const layer: any = new MVTLabelLayer({
      id: 'labels',
      config: {labels: true},
      styleLayer: {layout: {'icon-image': ['get', 'image'], ...layout}, paint: {}},
      zoom: 8,
      spriteAtlases: [ATLAS, OTHER_ATLAS]
    } as any);
    layer.state = {
      labelData: images.map((image, index) => ({
        position: [100, 0],
        __source: {
          object: {geometry: {type: 'Point', coordinates: [100, 0]}, properties: {image, one: 1}},
          index
        }
      }))
    };
    layer.context = {viewport: {}} as any;
    layer.internalState = {subLayers: []} as any;
    const [icons] = layer.renderIconLayers();
    const {imagePixelRatio, symbolSize} = icons.props;
    return symbolSize.getLayerSize(8) === 1 ? imagePixelRatio : 0;
  }

  const byZoom = (size: number) => ['interpolate', ['linear'], ['zoom'], 6, 0, 8, size];

  test('is that of the images of the layer, if they all have the same', () => {
    expect(getImagePixelRatio({}, ['normal', 'normal'])).toBe(1);
    expect(getImagePixelRatio({}, ['fine', 'fine'])).toBe(2);
    expect(getImagePixelRatio({}, ['fine', 'normal'])).toBe(0);
    // The missing image is not drawn.
    expect(getImagePixelRatio({}, ['fine', 'missing'])).toBe(2);
  });

  test('is that of the images of all sprites', () => {
    expect(getImagePixelRatio({}, ['fine', 'other:fine'])).toBe(2);
    expect(getImagePixelRatio({}, ['fine', 'other:normal'])).toBe(0);
  });

  test.each<[string, Record<string, unknown>, number]>([
    ['icon-size 1', {'icon-size': 1}, 2],
    ['icon-size 0.8', {'icon-size': 0.8}, 0],
    ['an icon-size of the zoom that is 1 now', {'icon-size': byZoom(1)}, 2],
    ['an icon-size of the zoom that is not 1 now', {'icon-size': byZoom(1.1)}, 0],
    ['an icon-size of the feature', {'icon-size': ['get', 'one']}, 0],
    ['icon-rotate 0', {'icon-rotate': 0}, 2],
    ['icon-rotate 10', {'icon-rotate': 10}, 0],
    ['an icon-rotate of the feature', {'icon-rotate': ['-', ['get', 'one'], 1]}, 0],
    ['icons in the plane of the map', {'icon-rotation-alignment': 'map'}, 0],
    [
      'icons that turn with the map and face the viewer',
      {'icon-rotation-alignment': 'map', 'icon-pitch-alignment': 'viewport'},
      2
    ]
  ])('%s', (_name, layout, expected) => {
    expect(getImagePixelRatio(layout)).toBe(expected);
  });
});
