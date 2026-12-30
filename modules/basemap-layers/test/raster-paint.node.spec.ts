// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/* eslint-disable import/no-extraneous-dependencies */
import {describe, expect, test} from 'vitest';
import {getBasemapLayers} from '../src/index.ts';
import {RasterColorExtension, getRasterColorUniforms} from '../src/raster-color-extension.ts';
import {RasterFadeExtension} from '../src/raster-fade.ts';

const SOURCES = {
  raster: {type: 'raster', tiles: ['https://tiles.example.com/{z}/{x}/{y}.png'], tileSize: 256}
};

/** The tile layer that draws one raster style layer. */
function getRasterLayer(paint: Record<string, unknown> | undefined, zoom = 5): any {
  const layers = getBasemapLayers({
    idPrefix: 'test',
    mode: 'map',
    zoom,
    styleDefinition: {
      version: 8,
      sources: SOURCES,
      layers: [{id: 'imagery', type: 'raster', source: 'raster', ...(paint ? {paint} : {})}]
    } as any
  });
  return layers.find(layer => layer.id === 'test-imagery');
}

/**
 * The bitmap layer that a raster tile layer draws for one tile, on a device of `deviceType`. As in
 * `TileLayer.renderLayers`, the tile receives the layer's props and its sublayer props.
 */
function renderTile(
  rasterLayer: any,
  deviceType = 'webgl',
  features = ['texture-filterable-anisotropic-webgl']
): any {
  rasterLayer.context = {device: {type: deviceType, features: new Set(features)}};
  return rasterLayer.props.renderSubLayers({
    ...rasterLayer.props,
    ...rasterLayer.getSubLayerProps({id: 'tile'}),
    id: 'test-imagery-tile',
    data: null,
    tile: {index: {x: 0, y: 0, z: 5}, bbox: {west: 0, south: 0, east: 1, north: 1}}
  });
}

/** The alpha a layer draws with: deck.gl's shaders use `opacity ** (1 / 2.2)`. */
function getDrawnOpacity(layer: any): number {
  return layer.props.opacity ** (1 / 2.2);
}

describe('raster-opacity', () => {
  test('defaults to opaque', () => {
    expect(getDrawnOpacity(getRasterLayer(undefined))).toBe(1);
  });

  test('sets the opacity of the layer and of each tile', () => {
    const rasterLayer = getRasterLayer({'raster-opacity': 0.4});
    expect(getDrawnOpacity(rasterLayer)).toBeCloseTo(0.4, 10);
    expect(getDrawnOpacity(renderTile(rasterLayer))).toBeCloseTo(0.4, 10);
  });

  test('has a zoom-dependent value at the zoom of each frame', () => {
    const paint = {'raster-opacity': ['interpolate', ['linear'], ['zoom'], 4, 0, 8, 1]};
    const layer = getRasterLayer(paint, 6);
    expect(layer.props.opacity).toBe(1);
    // The zoom of the paint for a view, or a cover of a terrain, in another zoom step.
    expect(getRasterLayer(paint, 6.1).props.zoomPaintGeneration).toEqual({zoom: 6});
    expect(layer.props.extensions).toEqual([]);
    expect([4, 6.1, 9].map(zoom => layer.props.getRasterOpacity(zoom))).toEqual([
      0,
      expect.closeTo(0.525, 10),
      1
    ]);
  });
});

describe('raster color adjustments', () => {
  test('a layer without them draws without the color extension', () => {
    const rasterLayer = getRasterLayer({'raster-opacity': 0.5});
    expect(rasterLayer.props.extensions).toEqual([]);
  });

  test('a layer that sets them to their defaults draws without the color extension', () => {
    const rasterLayer = getRasterLayer({
      'raster-brightness-min': 0,
      'raster-brightness-max': 1,
      'raster-saturation': 0,
      'raster-contrast': 0,
      'raster-hue-rotate': 0
    });
    expect(rasterLayer.props.extensions).toEqual([]);
  });

  test('are passed to each tile with the color extension, defaults filled in', () => {
    const rasterLayer = getRasterLayer({'raster-saturation': -1, 'raster-hue-rotate': 90});
    const tile = renderTile(rasterLayer);
    // The default `raster-fade-duration` adds the fade after the color adjustments.
    expect(tile.props.extensions).toHaveLength(2);
    expect(tile.props.extensions[0]).toBeInstanceOf(RasterColorExtension);
    expect(tile.props.extensions[1]).toBeInstanceOf(RasterFadeExtension);
    expect(tile.props.rasterColorAdjustments).toEqual({
      brightnessMin: 0,
      brightnessMax: 1,
      saturation: -1,
      contrast: 0,
      hueRotate: 90
    });
  });

  test.each(['webgl', 'webgpu'])(
    'tiles blend premultiplied colors on %s, where the shader premultiplies them',
    deviceType => {
      const tile = renderTile(getRasterLayer({'raster-contrast': 0.5}), deviceType);
      expect(tile.props.parameters).toMatchObject({
        blendColorSrcFactor: 'one',
        blendColorDstFactor: 'one-minus-src-alpha',
        blendAlphaSrcFactor: 'one',
        blendAlphaDstFactor: 'one-minus-src-alpha',
        depthCompare: 'less-equal'
      });
    }
  );

  test('the extension adds GLSL on WebGL and WGSL on WebGPU', () => {
    const extension = renderTile(getRasterLayer({'raster-contrast': 0.5})).props.extensions[0];
    const getShaders = (type: string) =>
      extension.getShaders.call({context: {device: {type}}}, extension);
    const webgl = getShaders('webgl');
    const webgpu = getShaders('webgpu');
    expect(webgl.modules).toEqual(webgpu.modules);
    expect(webgl.modules[0].source).toContain('fn rasterColor_adjust');
    expect(webgl.inject['fs:DECKGL_FILTER_COLOR']).toContain('color.rgb = rasterColor_adjust');
    expect(webgpu.inject['fs:DECKGL_FILTER_COLOR']).toContain('*color = vec4<f32>(rasterColor_adjust');
  });

  test('tiles without adjustments keep the default blending', () => {
    const tile = renderTile(getRasterLayer(undefined), 'webgl');
    expect(tile.props.parameters).not.toHaveProperty('blendColorSrcFactor');
  });

  test('each adjustment is read from its own property', () => {
    const rasterLayer = getRasterLayer({
      'raster-brightness-min': 0.1,
      'raster-brightness-max': 0.9,
      'raster-saturation': 0.2,
      'raster-contrast': 0.3,
      'raster-hue-rotate': 40
    });
    expect(rasterLayer.props.rasterColorAdjustments).toEqual({
      brightnessMin: 0.1,
      brightnessMax: 0.9,
      saturation: 0.2,
      contrast: 0.3,
      hueRotate: 40
    });
  });

  test('have zoom-dependent values at the zoom of each frame', () => {
    const paint = {'raster-contrast': ['interpolate', ['linear'], ['zoom'], 0, 0, 10, 0.5]};
    const {extensions, getRasterColorAdjustments} = getRasterLayer(paint, 0).props;
    // Also where the value is the default: a zoom does not compile the shaders again.
    expect(extensions).toHaveLength(1);
    expect(getRasterColorAdjustments(4.1).contrast).toBeCloseTo(0.205);
    // The other paint can change with the zoom.
    const brighter = {'raster-opacity': paint['raster-contrast'], 'raster-contrast': 0.3};
    const layer = getRasterLayer(brighter);
    expect(layer.props.rasterColorAdjustments.contrast).toBe(0.3);
    // The same function at the next zoom step, so that the layer does not change.
    const layers = [{id: 'imagery', type: 'raster', source: 'raster', paint}];
    const styleDefinition = {version: 8, sources: SOURCES, layers} as any;
    const functions = [4, 4.25].map(
      zoom =>
        (getBasemapLayers({idPrefix: 'test', mode: 'map', zoom, styleDefinition}).at(-1) as any).props
          .getRasterColorAdjustments
    );
    expect(functions[0]).toBe(functions[1]);
  });

  // The expected values follow MapLibre GL JS's `raster_program.ts`.
  test('compute the shader uniforms as MapLibre does', () => {
    const identity = getRasterColorUniforms({
      brightnessMin: 0,
      brightnessMax: 1,
      saturation: 0,
      contrast: 0,
      hueRotate: 0
    });
    expect(identity.brightnessLow).toBe(0);
    expect(identity.brightnessHigh).toBe(1);
    expect(identity.saturationFactor).toBe(-0);
    expect(identity.contrastFactor).toBe(1);
    expect(identity.spinWeights).toEqual([1, 0, 0]);

    const adjusted = getRasterColorUniforms({
      brightnessMin: 0.2,
      brightnessMax: 0.7,
      saturation: 0.5,
      contrast: 0.5,
      hueRotate: 120
    });
    expect(adjusted.brightnessLow).toBe(0.2);
    expect(adjusted.brightnessHigh).toBe(0.7);
    expect(adjusted.saturationFactor).toBeCloseTo(1 - 1 / 0.501, 10);
    expect(adjusted.contrastFactor).toBe(2);
    // A third of a turn maps red to green, green to blue and blue to red.
    expect(adjusted.spinWeights[0]).toBeCloseTo(0, 10);
    expect(adjusted.spinWeights[1]).toBeCloseTo(0, 10);
    expect(adjusted.spinWeights[2]).toBeCloseTo(1, 10);

    const reduced = getRasterColorUniforms({
      brightnessMin: 0,
      brightnessMax: 1,
      saturation: -0.5,
      contrast: -0.5,
      hueRotate: 0
    });
    expect(reduced.saturationFactor).toBe(0.5);
    expect(reduced.contrastFactor).toBe(0.5);
  });
});

describe('raster-resampling', () => {
  test('defaults to linear filtering', () => {
    const rasterLayer = getRasterLayer(undefined);
    expect(rasterLayer.props.textureParameters).toBeNull();
    expect(renderTile(rasterLayer).id).toBe('test-imagery-tile');
  });

  test.each(['webgl', 'webgpu'])('linear tiles have an anisotropic filter on %s', deviceType => {
    const tile = renderTile(getRasterLayer(undefined), deviceType);
    expect(tile.props.textureParameters).toEqual({mipmapFilter: 'linear', maxAnisotropy: 16});
  });

  // WebGPU makes no sampler with both, and some WebGL drivers then magnify with the linear filter.
  test.each([
    ['webgl', ['texture-filterable-anisotropic-webgl'], true],
    ['webgl', [], false],
    ['webgpu', [], false]
  ])(
    'nearest tiles start without an anisotropic filter on %s with the features %j',
    (deviceType, features, hasPitchedFilter) => {
      const tile = renderTile(getRasterLayer({'raster-resampling': 'nearest'}), deviceType, features);
      expect(tile.props.textureParameters).toEqual({magFilter: 'nearest'});
      expect(tile.props.hasPitchedFilter).toBe(hasPitchedFilter);
    }
  );

  test('nearest tiles keep the anisotropy of the application', () => {
    const textureParameters = {magFilter: 'nearest', maxAnisotropy: 4};
    const tile = renderTile(getRasterLayer(undefined).clone({textureParameters}));
    expect(tile.props.textureParameters).toEqual(textureParameters);
    expect(tile.props.hasPitchedFilter).toBe(false);
  });

  test('tiles have no anisotropic filter on a WebGL device without the extension', () => {
    expect(renderTile(getRasterLayer(undefined), 'webgl', []).props.textureParameters).toBeNull();
  });

  test.each(['webgl', 'webgpu'].flatMap(type => ['minFilter', 'mipmapFilter'].map(name => [type, name])))(
    'tiles have no anisotropic filter on %s with a %s that is not linear',
    (deviceType, name) => {
      const rasterLayer = getRasterLayer(undefined).clone({textureParameters: {[name]: 'nearest'}});
      expect(renderTile(rasterLayer, deviceType).props.textureParameters).toEqual({[name]: 'nearest'});
    }
  );

  test('tiles keep the texture parameters of the application', () => {
    const rasterLayer = getRasterLayer(undefined).clone({
      textureParameters: {maxAnisotropy: 1},
      _subLayerProps: {tile: {textureParameters: {maxAnisotropy: 4}}}
    });
    expect(renderTile(rasterLayer).props.textureParameters).toMatchObject({maxAnisotropy: 4});
    const other = rasterLayer.clone({_subLayerProps: null});
    expect(renderTile(other).props.textureParameters).toMatchObject({maxAnisotropy: 1});
    const reset = rasterLayer.clone({_subLayerProps: {tile: {textureParameters: null}}});
    expect(renderTile(reset).props.textureParameters).toMatchObject({maxAnisotropy: 16});
    // luma.gl uses `nearest` for `undefined`, and WebGPU makes no sampler with both.
    const unset = other.clone({textureParameters: {minFilter: undefined}});
    expect(renderTile(unset, 'webgpu').props.textureParameters).not.toHaveProperty('maxAnisotropy');
  });

  test('nearest magnifies each tile with the nearest texel', () => {
    const tile = renderTile(getRasterLayer({'raster-resampling': 'nearest'}));
    expect(tile.props.textureParameters).toMatchObject({magFilter: 'nearest'});
    // A texture keeps its filter, so switching filters creates a new bitmap layer.
    expect(tile.id).toBe('test-imagery-tile-nearest');
  });

  test('resampling: nearest is honoured too', () => {
    const tile = renderTile(getRasterLayer({resampling: 'nearest'}));
    expect(tile.props.textureParameters).toMatchObject({magFilter: 'nearest'});
  });

  test('follows a zoom-dependent value', () => {
    const paint = {'raster-resampling': ['step', ['zoom'], 'linear', 6, 'nearest']};
    expect(getRasterLayer(paint, 5).props.textureParameters).toBeNull();
    expect(getRasterLayer(paint, 7).props.textureParameters).toEqual({magFilter: 'nearest'});
  });
});
