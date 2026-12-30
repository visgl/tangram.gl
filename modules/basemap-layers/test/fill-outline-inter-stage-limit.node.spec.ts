// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {DirectionalLight, getShaderAssembler, LightingEffect} from '@deck.gl/core';
import type {EffectContext, LayerExtension} from '@deck.gl/core';
import {
  DataFilterExtension,
  MaskExtension,
  _TerrainExtension as TerrainExtension
} from '@deck.gl/extensions';
import {SolidPolygonLayer} from '@deck.gl/layers';
import {NullDevice} from '@luma.gl/core/test-utils';
import {resolveShaderPlugins} from '@luma.gl/shaders';
import {expect, test} from 'vitest';
import {FillOutlineLayer} from '../src/fill-outline-layer';
import {FillPatternExtension, FillTranslateExtension} from '../src/fill-style-extensions';
import {GlobeTileClipExtension} from '../src/globe-tile-clip-extension';
import {pathRangeClip} from '../src/path-range-clip';
import {ProjectedTileClipExtension} from '../src/projected-tile-clip-extension';
import {TileClipExtension} from '../src/tile-clip-extension';
import {ZoomPaintExtension} from '../src/zoom-paint-extension';

/** WebGPU guarantees 16 inter-stage locations, `maxInterStageShaderVariables`: 0 to 15. */
const MAX_INTER_STAGE_LOCATIONS = 16;

const WGSL_PLATFORM = {
  type: 'webgpu',
  shaderLanguage: 'wgsl',
  shaderLanguageVersion: 300,
  gpu: 'test',
  features: new Set()
};

/** Assembles the WGSL of a layer with these extensions and returns its vertex outputs. */
function getVertexOutputs(
  Layer: typeof FillOutlineLayer | typeof SolidPolygonLayer,
  extensions: LayerExtension[],
  defaultShaderPlugins: unknown[],
  props: Record<string, unknown> = {}
) {
  const layer: any = Object.create(Layer.prototype);
  layer.props = {antialiasing: true, clipByInstance: undefined, extensions, ...props};
  layer.state = Layer === FillOutlineLayer ? {pathTesselator: {}} : {polygonTesselator: {}};
  layer.context = {
    device: {type: 'webgpu'},
    viewport: {projectionMode: 0},
    defaultShaderModules: [],
    defaultShaderPlugins
  };
  layer.getAttributeManager = () => ({attributes: {}});
  const shaders = layer.getShaders('top');
  const plugins = resolveShaderPlugins(shaders.plugins, 'wgsl');
  const {source} = (getShaderAssembler('wgsl') as any).assembleWGSLShader({
    platformInfo: WGSL_PLATFORM,
    source: shaders.source,
    modules: [...shaders.modules, ...plugins.modules],
    defines: {...plugins.defines, ...shaders.defines},
    pluginInjectionTargets: plugins.injectionTargets,
    pluginInjections: plugins.injections,
    pluginVertexInputs: plugins.vertexInputs,
    pluginInterStageVariables: plugins.interStageVariables
  });
  const varyings = /struct Varyings\s*\{([^}]*)\}/.exec(source)?.[1];
  if (!varyings) throw new Error('Missing the Varyings struct');
  return [...varyings.matchAll(/@location\((\d+)\)[^:]*?(\w+)\s*:/g)].map(match => ({
    location: Number(match[1]),
    name: match[2]
  }));
}

/** The plugins that the shadows of a light add to every layer of a deck. */
function getShadowPlugins(): unknown[] {
  const plugins: unknown[] = [];
  const effect = new LightingEffect({
    light: new DirectionalLight({direction: [0, 0, -1], castShadows: true})
  });
  effect.setup({
    // The shadow renderer accepts only a WebGPU or a WebGL device.
    device: Object.create(new NullDevice({}), {type: {value: 'webgpu'}}),
    deck: {_addDefaultShaderPlugin: (plugin: unknown) => plugins.push(plugin)}
  } as unknown as EffectContext);
  return plugins;
}

/** deck.gl adds these plugins to every layer: terrain for `TerrainExtension`, shadows for lights. */
const DEFAULT_PLUGINS = [
  (new TerrainExtension().getShaders as () => {plugins: unknown[]})().plugins[0],
  ...getShadowPlugins()
];

test.each([
  ['clip', new TileClipExtension()],
  ['globe clip', new GlobeTileClipExtension()],
  ['projected clip', new ProjectedTileClipExtension()]
])(
  'the outline of a fill draws its pattern within the limit, with a %s, a terrain, shadows, a mask and a filter',
  (_name, clip) => {
    const extensions = [
      clip,
      // The extensions of an application
      new MaskExtension(),
      new DataFilterExtension({filterSize: 1}),
      new FillPatternExtension({outline: true}),
      new FillTranslateExtension()
    ];
    const outputs = getVertexOutputs(FillOutlineLayer, extensions, DEFAULT_PLUGINS);
    const names = outputs.map(output => output.name);
    expect(names).toEqual(
      expect.arrayContaining(['fill_uvOnLine', 'fillFade_uvOnLine', 'deckShadowMap_position'])
    );
    expect(names).not.toContain('fill_uv');
    const locations = outputs.map(output => output.location);
    expect(Math.max(...locations)).toBeLessThan(MAX_INTER_STAGE_LOCATIONS);
  }
);

test.each([
  ['colors that change with the zoom', [new ZoomPaintExtension()], {zoomPaint: {}}],
  ['constant colors', [], {}]
])('the shared outline of several tiles draws %s within the limit, with a terrain, shadows, a mask and a filter', (_name, paint, props) => {
  const extensions = [
    pathRangeClip,
    ...paint,
    new MaskExtension(),
    new DataFilterExtension({filterSize: 1}),
    new FillTranslateExtension()
  ];
  const outputs = getVertexOutputs(FillOutlineLayer, extensions, DEFAULT_PLUGINS, {
    getPathTile: [0, 0, 0, 1],
    ...props
  });
  const names = outputs.map(output => output.name);
  expect(names).toEqual(
    expect.arrayContaining(['fillOutline_clipPosition', 'fillOutline_clipPerspective', 'deckShadowMap_position'])
  );
  // The fragment shader gets the coordinates from these two, not from the variable of the clip.
  expect(names).not.toContain('clip_commonPosition');
  const locations = outputs.map(output => output.location);
  expect(Math.max(...locations)).toBeLessThan(MAX_INTER_STAGE_LOCATIONS);
});

test.each([
  ['the background', []],
  ['a fill', [new GlobeTileClipExtension()]]
])('%s of a globe draws its pattern within the limit, with a terrain, shadows, a mask and a filter', (_name, clip) => {
  const extensions = [
    ...clip,
    new MaskExtension(),
    new DataFilterExtension({filterSize: 1}),
    new FillPatternExtension({perPixel: true, outline: true}),
    new FillTranslateExtension()
  ];
  const outputs = getVertexOutputs(SolidPolygonLayer, extensions, DEFAULT_PLUGINS);
  const names = outputs.map(output => output.name);
  expect(names).toEqual(
    expect.arrayContaining(['globePattern_position', 'globePattern_to', 'globePattern_from'])
  );
  expect(names).not.toContain('fill_uv');
  expect(names).not.toContain('fillFade_uv');
  const locations = outputs.map(output => output.location);
  expect(Math.max(...locations)).toBeLessThan(MAX_INTER_STAGE_LOCATIONS);
});
