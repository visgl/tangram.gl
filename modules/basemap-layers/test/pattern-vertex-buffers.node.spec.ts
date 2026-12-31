// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {
  DirectionalLight,
  Layer,
  type LayerExtension,
  LayerManager,
  LightingEffect,
  WebMercatorViewport
} from '@deck.gl/core';
import {
  ClipExtension,
  DataFilterExtension,
  MaskExtension,
  _TerrainExtension as TerrainExtension
} from '@deck.gl/extensions';
import type {ShaderLayout} from '@luma.gl/core';
import {NullDevice} from '@luma.gl/core/test-utils';
import type {ShaderPlugin} from '@luma.gl/shaders';
import {afterEach, describe, expect, test, vi} from 'vitest';
import {getBasemapLayers} from '../src/globe-layers';
import {FRAGMENT_STAGE, VERTEX_STAGE} from '../src/shader-stages';

// The attributes of a pattern take most of the vertex inputs that each device supports, and its
// variables a part of the locations between the shaders. An application must have room for an extension
// of its own, such as a filter.

/** The vertex buffers that each WebGPU device supports, `maxVertexBuffers`. */
const MAX_VERTEX_BUFFERS = 8;
/** The vertex attributes that each WebGPU and WebGL 2 device supports. */
const MAX_VERTEX_ATTRIBUTES = 16;
/** The locations between the shaders that each WebGPU device supports, `maxInterStageShaderVariables`. */
const MAX_INTER_STAGE_LOCATIONS = 16;
/** The varyings that each WebGL 2 device supports, `MAX_VARYING_VECTORS`. */
const MAX_VARYINGS = 15;
/** The uniform buffers that each WebGPU device supports in a stage, `maxUniformBuffersPerShaderStage`. */
const MAX_UNIFORM_BUFFERS = 12;

const FEATURE = {
  type: 'Feature',
  geometry: {type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]]},
  properties: {layerName: 'land', height: 10}
};

type ShaderInterface = {
  name: string;
  buffers: number;
  attributes: number;
  /** The variables that the vertex shader gives to the fragment shader. */
  variables: string[];
  /** The uniform buffers of the vertex shader and of the fragment shader, on WebGPU. */
  uniformBuffers: string[][];
};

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

/** The names of the uniform buffers that a model gives to the WGSL shader of each stage. */
function getUniformBuffers(model: any): string[][] {
  const {bindings = []}: Partial<ShaderLayout> = model.props.shaderLayout ?? {};
  const buffers = bindings.filter(({type}) => type === 'uniform');
  return [VERTEX_STAGE, FRAGMENT_STAGE].map(stage =>
    buffers.filter(({visibility = stage}) => visibility & stage).map(({name}) => name)
  );
}

/** The names of the variables with a location in the struct that the WGSL vertex shader returns. */
function getVertexOutputs(source: string | null | undefined): string[] {
  const struct = source && /@vertex\s+fn \w+\([\s\S]*?\)\s*->\s*(\w+)/.exec(source)?.[1];
  const members = struct && new RegExp(`struct ${struct}\\s*\\{([^}]*)\\}`).exec(source)?.[1];
  return [...(members || '').matchAll(/@location\((\d+)\)[^:]*?(\w+)\s*:/g)].map(match => match[2]);
}

/** The names of the varyings of a GLSL vertex shader. */
function getVaryings(vs: string): string[] {
  const names = [...vs.matchAll(/^\s*(?:flat\s+)?out\s+\w+\s+(\w+)\s*;/gm)].map(match => match[1]);
  return [...new Set(names)];
}

/** The plugin that a terrain adds to every layer of a deck. */
function getTerrainPlugins(): ShaderPlugin[] {
  return [...(new TerrainExtension().getShaders as () => {plugins: ShaderPlugin[]})().plugins];
}

/** The plugins that a terrain and a light with shadows add to every layer of a deck. */
function getDefaultPlugins(): ShaderPlugin[] {
  const plugins = getTerrainPlugins();
  const light = new DirectionalLight({direction: [0, 0, -1], castShadows: true});
  new LightingEffect({light}).setup({
    // The shadows need the type of a real device.
    device: Object.defineProperty(new NullDevice({}), 'type', {value: 'webgl'}),
    deck: {_addDefaultShaderPlugin: (plugin: ShaderPlugin) => plugins.push(plugin)}
  } as any);
  return plugins;
}

/**
 * Describes the shaders of each model that draws a style layer with extensions of the application, and
 * with plugins that a deck adds to every layer.
 */
function getShaderInterfaces(
  styleLayer: Record<string, unknown>,
  extensions: LayerExtension[],
  deviceType: 'webgl' | 'webgpu',
  defaultPlugins: ShaderPlugin[] = []
): ShaderInterface[] {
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
    mode: 'map',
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
    tile: {index: {x: 0, y: 0, z: 15}}
  });
  const viewport = new WebMercatorViewport({width: 100, height: 100, longitude: 0, latitude: 0, zoom: 15});
  manager = new LayerManager(device, {viewport});
  for (const plugin of defaultPlugins) {
    manager.addDefaultShaderPlugin(plugin);
  }
  manager.setProps({
    onError: (error: Error) => {
      throw error;
    }
  });
  manager.setLayers(layers);
  return manager.getLayers().flatMap(layer =>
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
        attributes: names.size,
        variables: model.source ? getVertexOutputs(model.source) : getVaryings(model.vs),
        uniformBuffers: getUniformBuffers(model)
      };
    })
  );
}

/** Rounded corners, an opacity for each feature, and dark walls near the ground. */
const FULL_BUILDING = {
  type: 'fill-extrusion',
  layout: {'fill-extrusion-rounded-corner-distance': 5},
  paint: {
    'fill-extrusion-pattern': 'dots',
    'fill-extrusion-height': ['get', 'height'],
    'fill-extrusion-opacity': ['get', 'opacity'],
    'fill-extrusion-ambient-occlusion-wall-intensity': 0.5
  }
} as const;

describe('the shaders of a pattern leave room for the extensions of an application', () => {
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
      name: 'a building',
      type: 'fill-extrusion',
      paint: {'fill-extrusion-pattern': 'dots', 'fill-extrusion-height': ['get', 'height']},
      filter: {filterSize: 1, fp64: true},
      // The roof and two kinds of sides, which draw the depth and then the color
      count: 3
    },
    {
      name: 'a building with rounded corners',
      type: 'fill-extrusion',
      layout: {'fill-extrusion-rounded-corner-distance': 5},
      paint: {'fill-extrusion-pattern': 'dots', 'fill-extrusion-height': ['get', 'height']},
      filter: {filterSize: 1, fp64: true},
      count: 3
    },
    {
      name: 'a building with all that the style can add',
      ...FULL_BUILDING,
      filter: {filterSize: 1, fp64: true},
      count: 3
    }
  ] as const)('of $name: the vertex inputs of a filter', ({count, filter, name: _name, ...styleLayer}) => {
    for (const deviceType of ['webgpu', 'webgl'] as const) {
      const extensions = [new DataFilterExtension(filter)];
      const shaders = getShaderInterfaces(styleLayer, extensions, deviceType);
      expect(shaders).toHaveLength(count);
      for (const {name, buffers, attributes, variables} of shaders) {
        expect(attributes, `${deviceType} attributes of ${name}`).toBeLessThanOrEqual(MAX_VERTEX_ATTRIBUTES);
        if (deviceType === 'webgpu') {
          expect(buffers, `buffers of ${name}`).toBeLessThanOrEqual(MAX_VERTEX_BUFFERS);
        }
        const limit = deviceType === 'webgpu' ? MAX_INTER_STAGE_LOCATIONS : MAX_VARYINGS;
        expect(variables.length, `${deviceType}, ${name}: ${variables}`).toBeLessThanOrEqual(limit);
      }
    }
  });

  const BUILDING = {
    type: 'fill-extrusion',
    paint: {'fill-extrusion-pattern': 'dots', 'fill-extrusion-height': ['get', 'height']}
  };
  const MOVED_BUILDING = {...BUILDING, paint: {...BUILDING.paint, 'fill-extrusion-translate': [3, 4]}};
  const createFilter = () => new DataFilterExtension({filterSize: 1, categorySize: 1});

  /** Tests the uniform buffers of each stage of each model. */
  function expectUniformBuffers(shaders: ShaderInterface[], expected: string[]) {
    for (const {name, uniformBuffers} of shaders) {
      for (const names of uniformBuffers) {
        expect(names, name).toEqual(expect.arrayContaining(expected));
        expect(names.length, `${name}: ${names}`).toBeLessThanOrEqual(MAX_UNIFORM_BUFFERS);
      }
    }
  }

  test.each([
    ['a moved building: the uniform buffers of a clip and a filter', MOVED_BUILDING, false],
    ['a building: the uniform buffers of a terrain and shadows', BUILDING, true],
    ['a building with all options: the uniform buffers of a clip and a filter', FULL_BUILDING, false],
    ['a building with all options: the uniform buffers of a terrain and shadows', FULL_BUILDING, true]
  ])('of %s', (_name, styleLayer, hasTerrain) => {
    const extensions = hasTerrain ? [] : [new ClipExtension(), createFilter()];
    const plugins = hasTerrain ? getDefaultPlugins() : [];
    const shaders = getShaderInterfaces(styleLayer, extensions, 'webgpu', plugins);
    // The roof and two kinds of sides, which draw the depth and then the color
    expect(shaders).toHaveLength(3);
    expectUniformBuffers(shaders, ['fill']);
  });

  test.each([
    ['a building', MOVED_BUILDING],
    ['a building with all options', FULL_BUILDING]
  ])('of %s: the locations of a clip, a mask, a filter, a terrain and shadows', (_name, styleLayer) => {
    const extensions = [new ClipExtension(), new MaskExtension(), createFilter()];
    const shaders = getShaderInterfaces(styleLayer, extensions, 'webgpu', getDefaultPlugins());
    // The roof and two kinds of sides, which draw the depth and then the color
    expect(shaders).toHaveLength(3);
    for (const {name, variables} of shaders) {
      expect(variables, name).toEqual(
        expect.arrayContaining(['packedFillPattern_coordinates', 'deckShadowMap_position'])
      );
      expect(variables.length, `${name}: ${variables}`).toBeLessThanOrEqual(MAX_INTER_STAGE_LOCATIONS);
    }
  });
});
