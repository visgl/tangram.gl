// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {DirectionalLight, getShaderAssembler, LayerManager, LightingEffect} from '@deck.gl/core';
import type {LayerExtension} from '@deck.gl/core';
import {
  DataFilterExtension,
  MaskExtension,
  _TerrainExtension as TerrainExtension
} from '@deck.gl/extensions';
import {NullDevice} from '@luma.gl/core/test-utils';
import {resolveShaderPlugins} from '@luma.gl/shaders';
import type {ShaderPlugin} from '@luma.gl/shaders';
import {describe, expect, test} from 'vitest';
import {DrapedPathLayer} from '../src/draped-geometry';
import {GlobeTileClipExtension} from '../src/globe-tile-clip-extension';
import {LineBlurExtension} from '../src/line-blur-extension';
import {LineDashExtension} from '../src/line-dash-extension';
import {LineGradientExtension} from '../src/line-gradient-extension';
import {LineOffsetExtension} from '../src/line-offset-extension';
import {LinePatternExtension} from '../src/line-pattern-extension';
import {LineRoundLimitExtension} from '../src/line-round-limit-extension';
import {LineShapeExtension} from '../src/line-shape-extension';
import {pathRangeClip} from '../src/path-range-clip';
import {ProjectedTileClipExtension} from '../src/projected-tile-clip-extension';
import {TileClipExtension} from '../src/tile-clip-extension';
import {ZoomPaintExtension} from '../src/zoom-paint-extension';

/** WebGPU guarantees 16 inter-stage locations, `maxInterStageShaderVariables`: 0 to 15. */
const MAX_INTER_STAGE_LOCATIONS = 16;
/** WebGPU and WebGL2 guarantee 16 vertex attributes. */
const MAX_VERTEX_ATTRIBUTES = 16;
/** WebGPU guarantees 12 uniform buffers in a stage, `maxUniformBuffersPerShaderStage`. */
const MAX_UNIFORM_BUFFERS = 12;

const WGSL_PLATFORM = {
  type: 'webgpu',
  shaderLanguage: 'wgsl',
  shaderLanguageVersion: 300,
  gpu: 'test',
  features: new Set()
};

/** The modules that deck.gl adds to every layer. */
const {defaultShaderModules} = new LayerManager(new NullDevice({}), {}).context;

/** Assembles the WGSL of the path layer of a basemap with these extensions. */
function assembleWGSL(
  extensions: LayerExtension[],
  props: Record<string, unknown> = {},
  defaultShaderPlugins: ShaderPlugin[] = []
): string {
  const layer: any = Object.create(DrapedPathLayer.prototype);
  layer.props = {antialiasing: true, clipByInstance: undefined, extensions, ...props};
  layer.state = {pathTesselator: {}};
  layer.context = {
    device: {type: 'webgpu'},
    viewport: {projectionMode: 0},
    defaultShaderModules,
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
  return source;
}

type ShaderVariable = {location: number; name: string};

/** The locations and names in a part of the assembled WGSL. */
function getLocations(source: string | undefined): ShaderVariable[] {
  if (!source) throw new Error('Missing a part of the shader');
  return [...source.matchAll(/@location\((\d+)\)[^:]*?(\w+)\s*:/g)].map(match => ({
    location: Number(match[1]),
    name: match[2]
  }));
}

/** The vertex outputs: the members of the struct that the vertex stage returns. */
function getVertexOutputs(source: string): ShaderVariable[] {
  const struct = /@vertex\s+fn \w+\([\s\S]*?\)\s*->\s*(\w+)/.exec(source)?.[1];
  return getLocations(new RegExp(`struct ${struct}\\s*\\{([^}]*)\\}`).exec(source)?.[1]);
}

/** The vertex attributes: PathLayer's struct, and a parameter for each input of a plugin. */
function getVertexInputs(source: string): ShaderVariable[] {
  return [
    ...getLocations(/struct Attributes\s*\{([^}]*)\}/.exec(source)?.[1]),
    ...getLocations(/@vertex\s+fn \w+\(([\s\S]*?)\)\s*->/.exec(source)?.[1])
  ];
}

/** The uniform buffers, in their order. luma.gl gives each one to both stages. */
function getUniformBuffers(source: string): ShaderVariable[] {
  return [...source.matchAll(/var<uniform>\s+(\w+)/g)].map(([, name], location) => ({location, name}));
}

const OFFSET = new LineOffsetExtension({offset: true});
const DASH = new LineDashExtension();

/** The line paint combinations that `getBasemapLayers` can give one PathLayer. */
const LINE_STYLES: Record<string, LayerExtension[]> = {
  plain: [],
  dash: [DASH],
  offset: [OFFSET],
  'dash+offset': [OFFSET, DASH],
  gradient: ['gradient'] as any,
  'gradient+dash': [DASH, 'gradient'] as any,
  'gradient+offset': [OFFSET, 'gradient'] as any,
  'gradient+dash+offset': [OFFSET, DASH, 'gradient'] as any,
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
/** The fade of a line without an offset. The offset carries the blur of the other lines. */
const BLURS: Record<string, LayerExtension> = {
  blur: new LineBlurExtension(),
  'feature-blur': new LineBlurExtension({perFeature: true})
};

/** The plugins that deck.gl adds to every layer for a light with shadows. */
function getShadowPlugins(): ShaderPlugin[] {
  const plugins: ShaderPlugin[] = [];
  const light = new DirectionalLight({direction: [0, 0, -1], castShadows: true});
  const effect = new LightingEffect({light});
  const deck = {_addDefaultShaderPlugin: (plugin: ShaderPlugin) => plugins.push(plugin)};
  // The shadows need the type of a real device.
  const device = Object.defineProperty(new NullDevice({}), 'type', {value: 'webgl'});
  effect.setup({device, deck} as any);
  return plugins;
}

/** An application gives a mask to the basemap. The other two add a plugin to every layer. */
const MASK = new MaskExtension();
const TERRAIN = (new TerrainExtension().getShaders as () => {plugins: ShaderPlugin[]})().plugins;
const SHADOWS = getShadowPlugins();
/** An application can also filter the features of the basemap. */
const FILTER = new DataFilterExtension({filterSize: 1});

type Case = {name: string; extensions: LayerExtension[]; props: Record<string, unknown>};

/** Orders the extensions as `getBasemapLayers` does. */
function getCases(
  styles = LINE_STYLES,
  blurs = BLURS,
  zoomPaints = ZOOM_PAINTS,
  clips = CLIPS
): Case[] {
  const cases: Case[] = [];
  for (const [styleName, style] of Object.entries(styles)) {
    const geometry = style.filter(extension => typeof extension !== 'string');
    const gradient = (style as unknown[]).includes('gradient');
    const pattern = (style as unknown[]).includes('pattern');
    const dashed = styleName.includes('dash');
    const offset = styleName.includes('offset');
    for (const [clipName, clip] of Object.entries(clips)) {
      for (const [paintName, [zoomPaint, props]] of Object.entries(zoomPaints)) {
        if (paintName === 'packed' && !dashed) continue;
        // `MapPathBatches` takes only solid and dashed lines with layer-constant paint and blur.
        const batch = clipName === 'range-clip';
        if ((paintName === 'tile') !== batch || (batch && !['plain', 'dash'].includes(styleName))) continue;
        for (const [blurName, blur] of Object.entries(blurs)) {
          if ((batch || offset) && blurName !== 'blur') continue;
          for (const shape of [false, true]) {
            // A line with an offset has the round limit in its own shader.
            const roundLimit = shape && !styleName.includes('offset');
            cases.push({
              name: [styleName, clipName, paintName, offset ? '' : blurName, shape ? 'shape' : '']
                .filter(Boolean).join(' '),
              extensions: [
                ...clip,
                ...geometry,
                ...zoomPaint,
                ...(offset ? [] : [blur]),
                ...(shape ? [new LineShapeExtension()] : []),
                ...(roundLimit ? [new LineRoundLimitExtension()] : []),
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

/** The variables at or past a limit of their locations, by case. */
function getOverflows(
  cases: Case[],
  getVariables: (source: string) => ShaderVariable[],
  limit: number,
  defaultShaderPlugins: ShaderPlugin[] = []
): string[] {
  const failures: string[] = [];
  for (const {name, extensions, props} of cases) {
    const variables = getVariables(assembleWGSL(extensions, props, defaultShaderPlugins));
    const locations = variables.map(variable => variable.location);
    // Each variable takes its own location.
    expect(locations.length, name).toBeGreaterThan(0);
    expect(new Set(locations).size, name).toBe(locations.length);
    const over = variables.filter(variable => variable.location >= limit);
    if (over.length) {
      failures.push(`${name}: ${over.map(variable => `${variable.name}@${variable.location}`).join(', ')}`);
    }
  }
  return failures;
}

describe('basemap path WGSL locations', () => {
  test('every line style combination stays within the WebGPU location limit', () => {
    expect(getOverflows(getCases(), getVertexOutputs, MAX_INTER_STAGE_LOCATIONS)).toEqual([]);
  });

  test('every line style combination stays within the vertex attribute limit', () => {
    // `getBasemapLayers` gives `ZoomPaintExtension` only to solid and dashed lines without a blur,
    // and packs the zoom paint of the dashed ones.
    const {none, composite: _composite, ...dashedZoomPaints} = ZOOM_PAINTS;
    const {blur} = BLURS;
    const cases = [
      ...getCases(LINE_STYLES, BLURS, {none}),
      ...getCases({plain: LINE_STYLES.plain}, {blur}),
      ...getCases({dash: LINE_STYLES.dash}, {blur}, dashedZoomPaints)
    ];
    expect(getOverflows(cases, getVertexInputs, MAX_VERTEX_ATTRIBUTES)).toEqual([]);
  });

  test('a line with a pattern leaves a vertex attribute for the filter of an application', () => {
    const {pattern, 'pattern+offset': offsetPattern} = LINE_STYLES;
    const cases = getCases({pattern, 'pattern+offset': offsetPattern}, BLURS, {none: ZOOM_PAINTS.none});
    for (const line of cases) line.extensions.push(FILTER);
    expect(getOverflows(cases, getVertexInputs, MAX_VERTEX_ATTRIBUTES)).toEqual([]);
  });

  test('dashed lines leave a vertex attribute for a filter of the application', () => {
    // A gradient takes it if the line also has an offset, a gap or the blur of each feature.
    const {dash, 'dash+offset': offset, 'gradient+dash': gradient} = LINE_STYLES;
    const {none, packed, tile} = ZOOM_PAINTS;
    const {blur} = BLURS;
    const cases = [
      ...getCases({dash, 'dash+offset': offset}, BLURS, {none}),
      ...getCases({'gradient+dash': gradient}, {blur}, {none}),
      ...getCases({dash}, {blur}, {packed, tile})
    ];
    for (const line of cases) line.extensions.push(FILTER);
    expect(getOverflows(cases, getVertexInputs, MAX_VERTEX_ATTRIBUTES)).toEqual([]);
  });

  test.each<[string, LayerExtension[], ShaderPlugin[]]>([
    ['a mask', [MASK], []],
    ['a terrain', [], TERRAIN],
    ['a light with shadows', [], SHADOWS]
  ])('every line style combination leaves locations for %s', (_name, extensions, plugins) => {
    // The other zoom paints of a path take no location. The next test has them too.
    const {none, tile} = ZOOM_PAINTS;
    const cases = getCases(LINE_STYLES, BLURS, {none, tile});
    const [{extensions: first, props}] = cases;
    const getSource = (...rest: Parameters<typeof assembleWGSL>) => getVertexOutputs(assembleWGSL(...rest));
    expect(getSource([...first, ...extensions], props, plugins).length).toBeGreaterThan(
      getSource(first, props).length
    );
    for (const line of cases) line.extensions.push(...extensions);
    expect(getOverflows(cases, getVertexOutputs, MAX_INTER_STAGE_LOCATIONS, plugins)).toEqual([]);
  });

  test('every line style combination leaves locations for all three and a filter together', () => {
    const cases = getCases();
    for (const line of cases) line.extensions.push(MASK, FILTER);
    const plugins = [...TERRAIN, ...SHADOWS];
    expect(getOverflows(cases, getVertexOutputs, MAX_INTER_STAGE_LOCATIONS, plugins)).toEqual([]);
  });

  test('every line style combination with all of these stays within the uniform buffer limit', () => {
    // On a globe, the clip of a tile has a uniform buffer too: a line with dashes or a pattern has 13.
    const cases = getCases().filter(
      ({name}) => !/^(dash|gradient\+dash|pattern) globe-clip /.test(name)
    );
    for (const line of cases) line.extensions.push(MASK, FILTER);
    const plugins = [...TERRAIN, ...SHADOWS];
    expect(getOverflows(cases, getUniformBuffers, MAX_UNIFORM_BUFFERS, plugins)).toEqual([]);
  });

  test('the variables of the path shader of deck.gl share the vectors of the extensions', () => {
    const {'gradient+dash+offset': all, 'pattern+offset': pattern} = LINE_STYLES;
    for (const {name, extensions, props} of getCases({all, pattern})) {
      const outputs = getVertexOutputs(assembleWGSL(extensions, props));
      expect(outputs.filter(output => !output.name.startsWith('packedVariables_')), name).toEqual([]);
    }
  });

  test('the clip of a projected view adds no variable, so each line style also fits with a mask and shadows', () => {
    const projectedClip = {projected: [new ProjectedTileClipExtension()]};
    const getClippedCases = (clips: Record<string, LayerExtension[]>) =>
      getCases(LINE_STYLES, BLURS, ZOOM_PAINTS, clips);
    const count = ({extensions, props}: Case) => getVertexOutputs(assembleWGSL(extensions, props)).length;
    expect(getClippedCases(projectedClip).map(count)).toEqual(getClippedCases({none: []}).map(count));
    const cases = getClippedCases(projectedClip);
    for (const {extensions} of cases) extensions.push(MASK);
    expect(getOverflows(cases, getVertexOutputs, MAX_INTER_STAGE_LOCATIONS, SHADOWS)).toEqual([]);
  });
});
