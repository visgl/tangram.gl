// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {_SunLight as SunLight, getShaderAssembler, LightingEffect} from '@deck.gl/core';
import type {LayerExtension} from '@deck.gl/core';
import {MaskExtension, _TerrainExtension as TerrainExtension} from '@deck.gl/extensions';
import {PathLayer} from '@deck.gl/layers';
import {NullDevice} from '@luma.gl/core/test-utils';
import {resolveShaderPlugins} from '@luma.gl/shaders';
import {describe, expect, test} from 'vitest';
import {GlobeTileClipExtension} from '../src/globe-tile-clip-extension';
import {LineBlurExtension} from '../src/line-blur-extension';
import {LineDashExtension} from '../src/line-dash-extension';
import {LineGradientExtension} from '../src/line-gradient-extension';
import {LinePatternExtension} from '../src/line-pattern-extension';
import {GapCapOffsetExtension, LineShapeExtension, PackedPathStyleExtension} from '../src/line-shape-extension';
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

/** Assembles the WGSL of a PathLayer with these extensions and returns its vertex outputs. */
function getVertexOutputs(
  extensions: LayerExtension[],
  props: Record<string, unknown> = {},
  defaultShaderPlugins: unknown[] = []
) {
  const layer: any = Object.create(PathLayer.prototype);
  layer.props = {antialiasing: true, clipByInstance: undefined, extensions, ...props};
  layer.state = {pathTesselator: {}};
  layer.context = {
    device: {type: 'webgpu'},
    viewport: {projectionMode: 0},
    defaultShaderModules: [],
    defaultShaderPlugins
  };
  layer.getAttributeManager = () => ({attributes: {}});
  const shaders = layer.getShaders();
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

const DASH = new PackedPathStyleExtension({dash: true, dashMode: 'path'});
const OFFSET = new GapCapOffsetExtension({offset: true});
const DASH_OFFSET = new GapCapOffsetExtension({dash: true, dashMode: 'path', offset: true});
const LINE_DASH = new LineDashExtension();

/** The line paint combinations that `getBasemapLayers` can give one PathLayer. */
const LINE_STYLES: Record<string, LayerExtension[]> = {
  plain: [],
  dash: [DASH, LINE_DASH],
  offset: [OFFSET],
  'dash+offset': [DASH_OFFSET, LINE_DASH],
  gradient: ['gradient'] as any,
  'gradient+dash': [DASH, LINE_DASH, 'gradient'] as any,
  'gradient+offset': [OFFSET, 'gradient'] as any,
  pattern: ['pattern'] as any,
  'pattern+offset': [OFFSET, 'pattern'] as any
};
/** Tile clipping: none, one tile on a map or a globe, or the shared rows of a MapView batch. */
const CLIPS: Record<string, LayerExtension[]> = {
  none: [],
  clip: [new TileClipExtension()],
  'globe-clip': [new GlobeTileClipExtension()],
  'range-clip': [pathRangeClip]
};
/** Zoom paint variants. A MapView batch reads its style part from the tile input. */
const ZOOM_PAINTS: Record<string, [LayerExtension[], Record<string, unknown>]> = {
  none: [[], {}],
  base: [[new ZoomPaintExtension()], {}],
  tile: [[new ZoomPaintExtension()], {getPathTile: [0, 0, 0, 1]}],
  composite: [[new ZoomPaintExtension({composite: true})], {}],
  packed: [[new ZoomPaintExtension({composite: true, packedPath: true})], {}]
};
const BLURS: Record<string, LayerExtension> = {
  blur: new LineBlurExtension(),
  'feature-blur': new LineBlurExtension({perFeature: true})
};

const MASK = new MaskExtension();

/** deck.gl adds these plugins to every layer: terrain for `TerrainExtension`, shadows for lights. */
const TERRAIN_PLUGIN = (new TerrainExtension().getShaders as () => {plugins: unknown[]})().plugins[0];
const DEFAULT_PLUGINS: Record<string, unknown[]> = {
  terrain: [TERRAIN_PLUGIN],
  shadow: getShadowPlugins()
};

/** The plugins that a light with shadows adds to every layer. */
function getShadowPlugins(): unknown[] {
  const plugins: unknown[] = [];
  const effect = new LightingEffect({sun: new SunLight({timestamp: 0, _shadow: true} as any)});
  const deck = {_addDefaultShaderPlugin: (plugin: unknown) => plugins.push(plugin)};
  // The shadow renderer accepts a WebGL or a WebGPU device only.
  const device = Object.defineProperty(new NullDevice({}), 'type', {value: 'webgl'});
  effect.setup({device, deck} as any);
  return plugins;
}

type Case = {name: string; extensions: LayerExtension[]; props: Record<string, unknown>};

/** Orders the extensions as `getBasemapLayers` does. */
function getCases(clips = CLIPS): Case[] {
  const cases: Case[] = [];
  for (const [styleName, style] of Object.entries(LINE_STYLES)) {
    const geometry = style.filter(extension => typeof extension !== 'string');
    const gradient = (style as unknown[]).includes('gradient');
    const pattern = (style as unknown[]).includes('pattern');
    const dashed = styleName.includes('dash');
    for (const [clipName, clip] of Object.entries(clips)) {
      for (const [paintName, [zoomPaint, props]] of Object.entries(ZOOM_PAINTS)) {
        if (paintName === 'packed' && !dashed) continue;
        // `MapPathBatches` takes only solid and dashed lines with layer-constant paint and blur.
        const batch = clipName === 'range-clip';
        if ((paintName === 'tile') !== batch || (batch && !['plain', 'dash'].includes(styleName))) continue;
        for (const [blurName, blur] of Object.entries(BLURS)) {
          if (batch && blurName !== 'blur') continue;
          for (const shape of [false, true]) {
            cases.push({
              name: [styleName, clipName, paintName, blurName, shape ? 'shape' : ''].filter(Boolean).join(' '),
              extensions: [
                ...clip,
                ...geometry,
                ...zoomPaint,
                blur,
                ...(shape ? [new LineShapeExtension()] : []),
                ...(gradient ? [new LineGradientExtension()] : []),
                ...(pattern ? [new LinePatternExtension()] : [])
              ],
              props
            });
          }
        }
      }
    }
  }
  return cases;
}

/** The outputs at or past the limit, by case. */
function getOverflows(cases: Case[], defaultShaderPlugins: unknown[] = []): string[] {
  const failures: string[] = [];
  for (const {name, extensions, props} of cases) {
    const outputs = getVertexOutputs(extensions, props, defaultShaderPlugins);
    const locations = outputs.map(output => output.location);
    // Each output takes its own location.
    expect(new Set(locations).size, name).toBe(locations.length);
    const over = outputs.filter(output => output.location >= MAX_INTER_STAGE_LOCATIONS);
    if (over.length) {
      failures.push(`${name}: ${over.map(output => `${output.name}@${output.location}`).join(', ')}`);
    }
  }
  return failures;
}

describe('basemap path WGSL inter-stage variables', () => {
  test('every line style combination stays within the WebGPU location limit', () => {
    expect(getOverflows(getCases())).toEqual([]);
  });

  test('every line style combination fits with a deck.gl MaskExtension', () => {
    // An application gives `extensions` to a BasemapLayer, which gives them to each sublayer.
    const cases = getCases();
    for (const {extensions} of cases) extensions.push(MASK);
    expect(getOverflows(cases)).toEqual([]);
  });

  test.each(Object.keys(DEFAULT_PLUGINS))('every line style combination fits with the deck.gl %s plugin', name => {
    // Any line of a basemap under a deck.gl TerrainExtension layer, or a light with shadows.
    const count = (plugins: unknown[]) => getVertexOutputs([], {}, plugins).length;
    expect(count(DEFAULT_PLUGINS[name])).toBeGreaterThan(count([]));
    expect(getOverflows(getCases(), DEFAULT_PLUGINS[name])).toEqual([]);
  });

  test('the clip of a projected view adds no variable, so each line style also fits with a mask and shadows', () => {
    const projectedClip = {projected: [new ProjectedTileClipExtension()]};
    const count = ({extensions, props}: Case) => getVertexOutputs(extensions, props).length;
    expect(getCases(projectedClip).map(count)).toEqual(getCases({none: []}).map(count));
    const cases = getCases(projectedClip);
    for (const {extensions} of cases) extensions.push(MASK);
    expect(getOverflows(cases, DEFAULT_PLUGINS.shadow)).toEqual([]);
  });
});
