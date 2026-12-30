// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {Layer, LayerManager, WebMercatorViewport, type LayerExtension} from '@deck.gl/core';
import {DataFilterExtension, _TerrainExtension as TerrainExtension} from '@deck.gl/extensions';
import type {ShaderLayout} from '@luma.gl/core';
import {NullDevice} from '@luma.gl/core/test-utils';
import type {ShaderPlugin} from '@luma.gl/shaders';
import {afterEach, describe, expect, test, vi} from 'vitest';
import {getBasemapLayers} from '../src/globe-layers';
import {FRAGMENT_STAGE, VERTEX_STAGE} from '../src/shader-stages';

// The attributes of a pattern take most of the vertex inputs that each device supports. An application
// must have room for an extension of its own, such as a filter.

/** The vertex buffers that each WebGPU device supports, `maxVertexBuffers`. */
const MAX_VERTEX_BUFFERS = 8;
/** The vertex attributes that each WebGPU and WebGL 2 device supports. */
const MAX_VERTEX_ATTRIBUTES = 16;
/** The uniform buffers that each WebGPU device supports in a stage, `maxUniformBuffersPerShaderStage`. */
const MAX_UNIFORM_BUFFERS = 12;

const FEATURE = {
  type: 'Feature',
  geometry: {type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]]},
  properties: {layerName: 'land', height: 10}
};

type VertexInputs = {name: string; buffers: number; attributes: number};

let manager: LayerManager | null = null;

afterEach(() => {
  manager?.finalize();
  manager = null;
  vi.restoreAllMocks();
});

/** The names of the attributes that the vertex shader of a model reads. */
function getShaderInputs(model: any): Set<string> {
  return new Set(
    model.source
      ? model.props.shaderLayout.attributes.map((attribute: any) => attribute.name)
      : [...model.vs.matchAll(/^\s*in\s+\w+\s+(\w+)\s*;/gm)].map(match => match[1])
  );
}

/** Makes the layers that draw a style layer in one tile. */
function createTileLayers(
  styleLayer: Record<string, unknown>,
  deviceType: 'webgl' | 'webgpu',
  {mode = 'map', extensions = [], hasTerrain = false}: {
    mode?: 'map' | 'globe';
    extensions?: LayerExtension[];
    hasTerrain?: boolean;
  } = {}
): Layer[] {
  const device = new NullDevice({_cachePipelines: false});
  Object.defineProperty(device, 'type', {value: deviceType});
  if (deviceType === 'webgpu') {
    Object.defineProperty(device, 'info', {value: {...device.info, type: 'webgpu', shadingLanguage: 'wgsl'}});
    // The device cannot run the program that fills the shared buffers: the models get no attributes.
    vi.spyOn(Layer.prototype as any, 'updateAttributes').mockImplementation(() => {});
  }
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
    extensions,
    getFilterValue: () => 1,
    getFilterCategory: () => 1,
    coordinateOrigin: [0, 0, 0],
    coordinateSystem: 'cartesian',
    tile: {index: {x: 0, y: 0, z: 15}},
    // The layer of the tiles sets this property on a globe.
    ...(mode === 'globe' && {globeTile: [0, 0, 15]})
  });
  const viewport = new WebMercatorViewport({width: 100, height: 100, longitude: 0, latitude: 0, zoom: 15});
  manager = new LayerManager(device, {viewport});
  manager.setProps({
    onError: (error: Error) => {
      throw error;
    }
  });
  if (hasTerrain) {
    // The effect of a terrain adds this plugin to each layer of the deck.
    const {plugins} = (new TerrainExtension().getShaders as () => {plugins: ShaderPlugin[]})();
    manager.addDefaultShaderPlugin(plugins[0]);
  }
  manager.setLayers(layers);
  return manager.getLayers();
}

/** Counts the vertex inputs of each model that draws a style layer with a filter of the application. */
function getVertexInputs(
  styleLayer: Record<string, unknown>,
  filterOptions: ConstructorParameters<typeof DataFilterExtension>[0],
  deviceType: 'webgl' | 'webgpu'
): VertexInputs[] {
  const extensions = [new DataFilterExtension(filterOptions)];
  return createTileLayers(styleLayer, deviceType, {extensions}).flatMap(layer =>
    layer.getModels().map((model, index) => {
      const names = getShaderInputs(model);
      const slots = new Set<string>();
      const layerNames = new Set<string>();
      for (const {name, attributes, byteStride = Infinity} of layer
        .getAttributeManager()!
        .getBufferLayouts(model)) {
        for (const {attribute, byteOffset} of attributes ?? [{attribute: name, byteOffset: 0}]) {
          if (names.has(attribute)) {
            layerNames.add(attribute);
            // luma.gl binds a buffer again for the attributes that start in another row of it.
            slots.add(`${name} ${Math.floor(byteOffset / byteStride)}`);
          }
        }
      }
      // The other inputs are those of the geometry, such as the corners of a wall: a buffer for each.
      const geometryNames = [...names].filter(name => !layerNames.has(name));
      return {
        name: `${layer.id} ${index}`,
        buffers: slots.size + geometryNames.length,
        attributes: names.size
      };
    })
  );
}

describe('the vertex inputs of a pattern leave room for a filter of the application', () => {
  test.each([
    {
      name: 'a fill',
      type: 'fill',
      paint: {'fill-pattern': 'dots', 'fill-translate': [3, 4]},
      filter: {filterSize: 1, categorySize: 1, fp64: true},
      // The fill and its outline
      count: 2
    },
    {
      name: 'a fill-extrusion',
      type: 'fill-extrusion',
      paint: {'fill-extrusion-pattern': 'dots', 'fill-extrusion-height': ['get', 'height']},
      filter: {filterSize: 1, fp64: true},
      // The roof and two kinds of sides, which draw the depth and then the color
      count: 3
    },
    {
      name: 'a fill-extrusion with rounded corners',
      type: 'fill-extrusion',
      layout: {'fill-extrusion-rounded-corner-distance': 5},
      paint: {'fill-extrusion-pattern': 'dots', 'fill-extrusion-height': ['get', 'height']},
      filter: {filterSize: 1, fp64: true},
      count: 3
    }
  ] as const)('of $name', ({count, filter, name: _name, ...styleLayer}) => {
    for (const deviceType of ['webgpu', 'webgl'] as const) {
      const inputs = getVertexInputs(styleLayer, filter, deviceType);
      expect(inputs).toHaveLength(count);
      for (const {name, buffers, attributes} of inputs) {
        expect(attributes, `${deviceType} attributes of ${name}`).toBeLessThanOrEqual(MAX_VERTEX_ATTRIBUTES);
        if (deviceType === 'webgpu') {
          expect(buffers, `buffers of ${name}`).toBeLessThanOrEqual(MAX_VERTEX_BUFFERS);
        }
      }
    }
  });
});

test('a pattern that moves on a globe with a terrain has at most the uniform buffers of a WebGPU stage', () => {
  const styleLayer = {type: 'fill', paint: {'fill-pattern': 'dots', 'fill-translate': [3, 4]}};
  const layers = createTileLayers(styleLayer, 'webgpu', {mode: 'globe', hasTerrain: true});
  const models: any[] = layers.flatMap(layer => layer.getModels());
  // The fill and its outline
  expect(models).toHaveLength(2);
  for (const {id, props} of models) {
    const {bindings}: ShaderLayout = props.shaderLayout;
    const buffers = bindings.filter(({type}) => type === 'uniform');
    for (const stage of [VERTEX_STAGE, FRAGMENT_STAGE]) {
      const names = buffers.filter(({visibility = stage}) => visibility & stage).map(({name}) => name);
      expect(names).toEqual(expect.arrayContaining(['terrain', 'globeTileClip', 'fillFade']));
      expect(names.length, `${id}, stage ${stage}: ${names}`).toBeLessThanOrEqual(MAX_UNIFORM_BUFFERS);
    }
  }
});
