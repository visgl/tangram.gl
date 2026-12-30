// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {Layer, LayerManager, WebMercatorViewport, type LayerExtension} from '@deck.gl/core';
import {ClipExtension, MaskExtension} from '@deck.gl/extensions';
import {NullDevice} from '@luma.gl/core/test-utils';
import type {ShaderPlugin} from '@luma.gl/shaders';
import {afterEach, expect, test, vi} from 'vitest';
import {getBasemapLayers} from '../src/globe-layers';
import {expectUniformBuffersInLimit, getShadowPlugins, getTerrainPlugin} from './uniform-buffers';

const FEATURE = {
  type: 'Feature',
  geometry: {type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]]},
  properties: {layerName: 'land', height: 10}
};

let manager: LayerManager | null = null;

afterEach(() => {
  manager?.finalize();
  manager = null;
  vi.restoreAllMocks();
});

/** Makes the WebGPU models that draw a style layer in one tile. */
function createTileModels(
  styleLayer: Record<string, unknown>,
  mode: 'map' | 'globe',
  applicationExtensions: LayerExtension[],
  plugins: ShaderPlugin[]
): any[] {
  const device = new NullDevice({_cachePipelines: false});
  Object.defineProperty(device, 'type', {value: 'webgpu'});
  Object.defineProperty(device, 'info', {value: {...device.info, type: 'webgpu', shadingLanguage: 'wgsl'}});
  // The device cannot run the program that fills the shared buffers: the models get no attributes.
  vi.spyOn(Layer.prototype as any, 'updateAttributes').mockImplementation(() => {});
  const sprite: any = {
    id: 'default',
    image: device.createTexture({width: 16, height: 16}),
    mapping: {dots: {x: 0, y: 0, width: 16, height: 16, mask: false, pixelRatio: 1}}
  };
  const tileLayer: any = getBasemapLayers({
    idPrefix: 'test',
    mode,
    zoom: 15,
    spriteAtlases: [sprite],
    styleDefinition: {
      version: 8,
      sources: {tiles: {type: 'vector', tiles: ['https://tiles.test/{z}/{x}/{y}.mvt']}},
      layers: [{id: 'land', source: 'tiles', 'source-layer': 'land', ...styleLayer}]
    } as any
  }).find(layer => layer.id === 'test-tiles');
  const layers = tileLayer.props.renderSubLayers({
    id: 'tile',
    data: [FEATURE],
    coordinateOrigin: [0, 0, 0],
    coordinateSystem: 'cartesian',
    tile: {index: {x: 0, y: 0, z: 15}},
    // The layer of the tiles cuts them with an extension of deck.gl on a map, and with this property
    // on a globe. An extrusion draws only the polygons in its tile: this one has the place 0, 0.
    ...(mode === 'map'
      ? {extensions: [...applicationExtensions, new ClipExtension()]}
      : {extensions: applicationExtensions, globeTile: [2 ** 14, 2 ** 14 - 1, 15]})
  });
  const viewport = new WebMercatorViewport({width: 100, height: 100, longitude: 0, latitude: 0, zoom: 15});
  manager = new LayerManager(device, {viewport});
  manager.setProps({
    onError: (error: Error) => {
      throw error;
    }
  });
  for (const plugin of plugins) {
    manager.addDefaultShaderPlugin(plugin);
  }
  manager.setLayers(layers);
  return manager.getLayers().flatMap(layer => layer.getModels());
}

const STYLE_LAYERS = {
  'fill-pattern': {type: 'fill', paint: {'fill-pattern': 'dots', 'fill-translate': [3, 4]}},
  'fill-extrusion-pattern': {
    type: 'fill-extrusion',
    paint: {
      'fill-extrusion-pattern': 'dots',
      'fill-extrusion-translate': [3, 4],
      'fill-extrusion-height': ['get', 'height']
    }
  }
};

test.each([
  ['fill-pattern', 'map', 'shadows'],
  ['fill-pattern', 'map', 'a mask'],
  ['fill-pattern', 'globe', 'shadows'],
  ['fill-pattern', 'globe', 'a mask'],
  ['fill-pattern', 'globe', 'shadows and a mask'],
  ['fill-extrusion-pattern', 'map', 'shadows'],
  ['fill-extrusion-pattern', 'map', 'a mask'],
  ['fill-extrusion-pattern', 'globe', 'shadows'],
  ['fill-extrusion-pattern', 'globe', 'a mask']
] as const)(
  'a %s with a translate on a %s, with a terrain and %s, has at most the uniform buffers of WebGPU',
  (property, mode, addition) => {
    const models = createTileModels(
      STYLE_LAYERS[property],
      mode,
      addition.includes('mask') ? [new MaskExtension()] : [],
      [getTerrainPlugin(), ...(addition.includes('shadows') ? getShadowPlugins() : [])]
    );
    expect(models.length).toBeGreaterThan(1);
    const hasCovers = property === 'fill-pattern' && mode === 'globe';
    for (const model of models) {
      expectUniformBuffersInLimit(model, [
        'fill',
        'fillTranslate',
        'terrain',
        ...(addition.includes('mask') ? ['mask'] : []),
        ...(addition.includes('shadows') ? ['shadow'] : []),
        ...(hasCovers ? ['globeTileCovers'] : [])
      ]);
    }
  }
);
