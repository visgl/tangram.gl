// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {
  DirectionalLight,
  getShaderAssembler,
  LayerExtension,
  LayerManager,
  LightingEffect
} from '@deck.gl/core';
import {
  BrushingExtension,
  ClipExtension,
  CollisionFilterExtension,
  DataFilterExtension,
  FillStyleExtension,
  MaskExtension,
  PathStyleExtension,
  _TerrainExtension as TerrainExtension
} from '@deck.gl/extensions';
import {NullDevice} from '@luma.gl/core/test-utils';
import {resolveShaderPlugins} from '@luma.gl/shaders';
import type {ShaderModule, ShaderPlugin} from '@luma.gl/shaders';
import {describe, expect, test} from 'vitest';
import {DrapedPathLayer} from '../src/draped-geometry';
import {
  countExtensionAttributes,
  getBasemapLayers,
  getStyleLayerPropsMap,
  ZoomPaintContext
} from '../src/globe-layers';
import {FillTranslateExtension} from '../src/fill-style-extensions';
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
import {expectUniformBuffersInLimit} from './uniform-buffers';

/** WebGPU guarantees 16 inter-stage locations, `maxInterStageShaderVariables`: 0 to 15. */
const MAX_INTER_STAGE_LOCATIONS = 16;
/** WebGPU and WebGL2 guarantee 16 vertex attributes. */
const MAX_VERTEX_ATTRIBUTES = 16;

const WGSL_PLATFORM = {
  type: 'webgpu',
  shaderLanguage: 'wgsl',
  shaderLanguageVersion: 300,
  gpu: 'test',
  features: new Set()
};

/** The modules that deck.gl adds to every layer. */
const {defaultShaderModules} = new LayerManager(new NullDevice({}), {}).context;

/** Assembles the shader of the path layer of a basemap with these extensions, on WebGPU. */
function assembleShader(
  extensions: LayerExtension[],
  props: Record<string, unknown> = {},
  defaultShaderPlugins: ShaderPlugin[] = []
): {source: string; modules: ShaderModule[]} {
  const layer: any = Object.create(DrapedPathLayer.prototype);
  layer.props = {antialiasing: true, clipByInstance: undefined, extensions, ...props};
  layer.state = {pathTesselator: {}};
  layer.context = {
    device: {type: 'webgpu', limits: {maxVertexAttributes: MAX_VERTEX_ATTRIBUTES}},
    viewport: {projectionMode: 0},
    defaultShaderModules,
    defaultShaderPlugins
  };
  layer.getAttributeManager = () => ({attributes: {}, getAttributes: () => ({})});
  const shaders = layer.getShaders();
  const plugins = resolveShaderPlugins(shaders.plugins, 'wgsl');
  const modules = [...shaders.modules, ...plugins.modules];
  const {source} = (getShaderAssembler('wgsl') as any).assembleWGSLShader({
    platformInfo: WGSL_PLATFORM,
    source: shaders.source,
    modules,
    defines: {...plugins.defines, ...shaders.defines},
    pluginInjectionTargets: plugins.injectionTargets,
    pluginInjections: plugins.injections,
    pluginVertexInputs: plugins.vertexInputs,
    pluginInterStageVariables: plugins.interStageVariables
  });
  return {source, modules};
}

/** Assembles the WGSL of the path layer of a basemap with these extensions. */
function assembleWGSL(...options: Parameters<typeof assembleShader>): string {
  return assembleShader(...options).source;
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

/** The uniform buffers, with the shader stages that their modules give them. */
function getUniformBuffers(source: string, modules: ShaderModule[]) {
  const visibilities = new Map<string, number | undefined>();
  const addModules = (added: readonly ShaderModule[]) => {
    for (const {bindingLayout = [], dependencies = []} of added) {
      for (const {name, visibility} of bindingLayout) visibilities.set(name, visibility);
      addModules(dependencies);
    }
  };
  addModules(modules);
  return [...source.matchAll(/var<uniform>\s+(\w+)/g)].map(([, name]) => ({
    type: 'uniform',
    name,
    visibility: visibilities.get(name)
  }));
}

const OFFSET = new LineOffsetExtension({offset: true});
const DASH = new LineDashExtension();
/** Each feature fades from an image of its own. */
const FADING_PATTERN = new LinePatternExtension({perFeatureFade: true});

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
  'pattern+offset': [OFFSET, 'pattern'] as any,
  'fading-pattern': ['fading-pattern'] as any,
  'fading-pattern+offset': [OFFSET, 'fading-pattern'] as any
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
  single: [[new ZoomPaintExtension({singleStyle: true})], {}],
  composite: [[new ZoomPaintExtension({composite: true})], {}]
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
const TRANSLATE = new FillTranslateExtension();
const CATEGORY_FILTER = new DataFilterExtension({filterSize: 1, categorySize: 1});
const DOUBLE_FILTER = new DataFilterExtension({filterSize: 1, categorySize: 1, fp64: true});

/** An extension of an application, with two vertex attributes. */
class PairExtension extends LayerExtension {
  static extensionName = 'PairExtension';

  initializeState() {}

  getShaders() {
    return {plugins: [{name: 'pair', vertexInputs: {first: 'f32' as const, second: 'f32' as const}}]};
  }
}

/** An extension of an application that only changes the shader. */
class TintExtension extends LayerExtension {
  static extensionName = 'TintExtension';
}

type Case = {
  name: string;
  extensions: LayerExtension[];
  props: Record<string, unknown>;
  /** The number of vertex attributes besides those of `PathLayer`. */
  attributes: number;
};

type LinePaint = Record<string, unknown>;

/** The WGSL of each path layer that `getBasemapLayers` makes for the lines of a tile. */
function getTileShaders(
  paints: LinePaint[],
  webgpuDevice: boolean,
  {shared = [], own}: {shared?: LayerExtension[]; own?: LayerExtension[]}
): string[] {
  const styleDefinition: any = {
    version: 8,
    sources: {
      lines: {type: 'geojson', lineMetrics: true, data: {type: 'FeatureCollection', features: []}}
    },
    layers: paints.map((paint, index) => ({id: `line-${index}`, type: 'line', source: 'lines', paint}))
  };
  const tileLayer: any = getBasemapLayers({
    idPrefix: 'test',
    zoom: 12,
    styleDefinition,
    spriteAtlases: [{
      id: 'default',
      image: {name: 'image'} as any,
      mapping: {arrow: {x: 0, y: 0, width: 16, height: 8, mask: false, pixelRatio: 1}}
    }],
    styleLayerProps: own && getStyleLayerPropsMap(styleDefinition, () => ({extensions: own}))
  }).find(layer => layer.id === 'test-lines');
  const geometry = {type: 'LineString', coordinates: [[0, 0], [1, 1]]};
  const sublayers: any[] = tileLayer.props.renderSubLayers({
    id: 'tile',
    data: [{type: 'Feature', geometry, properties: {value: 1}}],
    tile: {index: {x: 0, y: 0, z: 12}},
    zoomPaintContext: new ZoomPaintContext(),
    webgpuDevice,
    extensions: [new ClipExtension(), ...shared]
  }).flat().filter(Boolean);
  return sublayers.map(({props}) => assembleWGSL(props.extensions));
}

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
    const fading = (style as unknown[]).includes('fading-pattern');
    const pattern = fading || (style as unknown[]).includes('pattern');
    const dashed = styleName.includes('dash');
    const offset = styleName.includes('offset');
    for (const [clipName, clip] of Object.entries(clips)) {
      for (const [paintName, [zoomPaint, props]] of Object.entries(zoomPaints)) {
        // `MapPathBatches` takes only solid and dashed lines with layer-constant paint and blur.
        const batch = clipName === 'range-clip';
        if ((paintName === 'tile') !== batch) continue;
        for (const [blurName, blur] of Object.entries(blurs)) {
          if (offset && blurName !== 'blur') continue;
          const featureBlur = blurName === 'feature-blur';
          const single = offset || gradient || pattern || featureBlur;
          if (batch && single) continue;
          // A line that draws alone needs no style part.
          if (paintName === (single ? 'base' : 'single')) continue;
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
                ...(pattern ? [fading ? FADING_PATTERN : new LinePatternExtension()] : [])
              ],
              props,
              attributes: [
                dashed, offset || featureBlur, gradient || pattern, fading,
                ['base', 'tile', 'composite'].includes(paintName)
              ].filter(Boolean).length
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

  test('every line style combination has a known number of vertex attributes', () => {
    const base = getVertexInputs(assembleWGSL([], {})).length;
    for (const {name, extensions, props, attributes} of getCases()) {
      expect(getVertexInputs(assembleWGSL(extensions, props)), name).toHaveLength(base + attributes);
    }
  });

  test.each<[string, LayerExtension[], number]>([
    ['the vertex attribute limit', [], 3],
    ['this limit with a filter of the application', [FILTER], 2],
    ['this limit with a filter that has values and categories', [CATEGORY_FILTER], 1]
  ])('the line style combinations stay within %s', (_name, extensions, attributes) => {
    // `getBasemapLayers` gives a line the paint of one step if its paint of two steps does not fit.
    const cases = getCases().filter(line => line.attributes <= attributes);
    for (const line of cases) line.extensions.push(...extensions);
    expect(getOverflows(cases, getVertexInputs, MAX_VERTEX_ATTRIBUTES)).toEqual([]);
  });

  test.each<[string, LayerExtension[], number]>([
    ['no extension', [], 0],
    ['a filter', [FILTER], 1],
    ['a filter that has values and categories', [CATEGORY_FILTER], 2],
    ['a filter that has 64-bit values and categories', [DOUBLE_FILTER], 3],
    ['an extension of the application', [new PairExtension()], 2]
  ])('the lines of a tile stay within the vertex attribute limit with %s', (_name, extensions, needed) => {
    const byZoom = (value: unknown) => ['interpolate', ['linear'], ['zoom'], 10, 1, 14, value];
    const value = ['get', 'value'];
    /** The values that take a vertex attribute of a line, each with the number that it takes. */
    const sides: [LinePaint, number][] = [
      [{}, 0], [{'line-blur': 1}, 0], [{'line-blur': value}, 1], [{'line-offset': byZoom(value)}, 1]
    ];
    const images: [LinePaint, number][] = [
      [{}, 0],
      [{'line-gradient': ['interpolate', ['linear'], ['line-progress'], 0, '#f00', 1, '#00f']}, 1],
      [{'line-pattern': 'arrow'}, 1]
    ];
    const dashes: [LinePaint, number][] = [[{}, 0], [{'line-dasharray': [2, 1]}, 1]];
    const lines = sides.flatMap(([side, sideCount]) =>
      images.flatMap(([image, imageCount]) =>
        dashes.flatMap(([dash, dashCount]) =>
          [2, byZoom(4), value, byZoom(value)].map(width => ({
            paint: {'line-width': width, ...side, ...image, ...dash},
            // A pattern draws without dashes.
            count: sideCount + imageCount + (image['line-pattern'] ? 0 : dashCount)
          }))
        )
      )
    ).filter(({count}) => count + needed <= 3);
    const failures: string[] = [];
    const solid = {'line-width': byZoom(4)};
    for (const {paint} of lines) {
      for (const webgpu of [false, true]) {
        for (const paints of [[paint], [paint, solid], [solid, paint], [paint, paint]]) {
          for (const place of needed ? ['shared', 'own'] : ['shared']) {
            for (const shader of getTileShaders(paints, webgpu, {[place]: extensions})) {
              const count = getVertexInputs(shader).length;
              if (count > MAX_VERTEX_ATTRIBUTES) {
                failures.push(`${count}: ${JSON.stringify(paints)}, ${place}, webgpu: ${webgpu}`);
              }
            }
          }
        }
      }
    }
    expect(lines.length).toBeGreaterThan(0);
    expect(failures).toEqual([]);
  });

  test('a line with a pattern leaves a vertex attribute for the filter of an application', () => {
    const {pattern, 'pattern+offset': offsetPattern, 'fading-pattern': fading} = LINE_STYLES;
    const {none} = ZOOM_PAINTS;
    const cases = [
      ...getCases({pattern, 'pattern+offset': offsetPattern}, BLURS, {none}),
      ...getCases({'fading-pattern': fading}, {blur: BLURS.blur}, {none})
    ];
    for (const line of cases) line.extensions.push(FILTER);
    expect(getOverflows(cases, getVertexInputs, MAX_VERTEX_ATTRIBUTES)).toEqual([]);
  });

  test.each<[string, LayerExtension]>([
    ['a clip', new ClipExtension()],
    ['a mask', MASK],
    ['a terrain', new TerrainExtension()],
    ['a brush', new BrushingExtension()],
    ['a collision filter', new CollisionFilterExtension()],
    ['the patterns of fills', new FillStyleExtension({pattern: true})],
    ['a filter', FILTER],
    ['a filter of categories', new DataFilterExtension({filterSize: 0, categorySize: 1})],
    ['a filter of 64-bit values and categories', DOUBLE_FILTER],
    ['a filter that counts', new DataFilterExtension({filterSize: 1, countItems: true})],
    ['dashes', new PathStyleExtension({dash: true})],
    ['dashes along the path, and an offset', new PathStyleExtension({highPrecisionDash: true, offset: true})],
    ['an extension with a state', new PairExtension()],
    ['an extension without a state', new TintExtension()]
  ])('counts the vertex attributes of %s', (_name, extension) => {
    const [base, count] = [[], [extension]].map(
      extensions => getVertexInputs(assembleWGSL(extensions)).length
    );
    expect(countExtensionAttributes([extension])).toBe(count - base);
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

  test('dashes of the application leave locations for a mask, a terrain and shadows', () => {
    const {dash, 'gradient+dash': gradient, pattern} = LINE_STYLES;
    // On a globe, a gradient with dashes of the style too can need 17.
    const {none, clip, 'range-clip': range} = CLIPS;
    const clips = {none, clip, 'range-clip': range};
    const cases = getCases({dash, 'gradient+dash': gradient, pattern}, BLURS, ZOOM_PAINTS, clips);
    for (const line of cases) line.extensions.push(MASK, new PathStyleExtension({dash: true}));
    const plugins = [...TERRAIN, ...SHADOWS];
    expect(getOverflows(cases, getVertexOutputs, MAX_INTER_STAGE_LOCATIONS, plugins)).toEqual([]);
  });

  test('every line style combination with all of these stays within the uniform buffer limit', () => {
    for (const {name, extensions, props} of getCases()) {
      const {source, modules} = assembleShader(
        [...extensions, TRANSLATE, MASK, FILTER], props, [...TERRAIN, ...SHADOWS]
      );
      const shaderLayout: any = {bindings: getUniformBuffers(source, modules)};
      expectUniformBuffersInLimit({id: name, source, props: {shaderLayout}}, [
        'fillTranslate',
        'mask',
        'dataFilter',
        'terrain',
        'shadow',
        // `LineOffsetExtension` takes the blur from its attributes.
        ...(name.includes('offset') ? [] : ['lineBlur'])
      ]);
    }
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
