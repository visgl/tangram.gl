// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// deck.gl-community
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {LayerExtension, project} from '@deck.gl/core';
import type {
  Accessor,
  AttributeManager,
  CompositeLayer,
  DefaultProps,
  Layer,
  LayerContext,
  UpdateParameters
} from '@deck.gl/core';
import {FillStyleExtension, type FillStyleExtensionProps} from '@deck.gl/extensions';
import type {ShaderModule, ShaderPlugin} from '@luma.gl/shaders';
import {isGlobeViewport} from './is-globe-viewport';
import {
  DEFAULT_PATTERN_FADE_DURATION,
  type PatternFadeClock,
  defaultPatternFadeClock,
  getLayerFade,
  getViewCrossfade,
  isFadeRunning
} from './pattern-crossfade';
import {
  NO_PATTERN_FADES,
  NO_PATTERN_FRAME,
  type PackedPatternFades,
  patternFrameModule
} from './pattern-frame';
import {createOutlineCoordinatesPlugin} from './fill-outline-layer';
import {
  getGlobePatternUniforms,
  GLOBE_PATTERN_UNIFORM_TYPES,
  globePatternCoordinatesPlugin
} from './globe-pattern-coordinates';
import {getPatternUnitScale, MERCATOR_WORLD_SIZE} from './projected-viewport';
import {SDF_ICON_EDGE} from './sdf-image';
import {createShaderInjectionPlugin} from './shader-injection-plugin';
import {FRAGMENT_STAGE, VERTEX_STAGE} from './shader-stages';
import {getZoomBucket, STYLE_ZOOM_STEP} from './style-accessor';
import type {CompiledStyleProperty} from './style-expression';
import {getDrawBearing, getDrawView, requestFadeFrame} from './terrain-cover';
import {hasTerrainExtension} from './terrain-layer';
import {getLayerPaintZoom, keepLastValue, type ZoomPaintExtensionProps} from './zoom-paint-extension';

/** Whether a layer's device runs the GLSL injections of these extensions. */
function isGLSLDevice(layer: Layer): boolean {
  return layer.context.device.type !== 'webgpu';
}

/** The parameters of `fillTranslate_getPosition` on a globe (see `getGlobeTranslate`). */
type GlobeTranslate = [scaleChange: number, eastFactor: number, northFactor: number];

/** Tells the shader of `FillOutlineLayer` that `fillTranslate_getPosition` is there. */
const FILL_TRANSLATE_DEFINES = {FILL_TRANSLATE: true};

/**
 * The longest way of a translation to the north or south on a globe, in units of the radius of a Web
 * Mercator map. It is from the equator to 0.1 degrees from a pole. For a longer way, the divisor of
 * `fillTranslate_getPosition` can be 0 in 32 bits.
 */
const MAX_NORTH = 7;

/**
 * `fill-translate` in common space. The offset is in pixels of a Web Mercator map at the zoom of the
 * view, x east and y south, as MapLibre GL JS applies it in tile units. On a globe, a position moves on
 * the sphere and keeps its height, and a position at a pole stays there. `getGlobeTranslatedPosition`
 * has the same formula. Only the clip-space position moves: a pattern is placed by the vertex's own
 * position, so it moves with the fill, as in MapLibre GL JS. Where each pixel places the pattern,
 * `getGlobePatternUniforms` moves it.
 *
 * `isBillboard` is 1 for a symbol that faces the viewer. Only `SymbolTranslateExtension` uses it. It
 * is in this block because WebGPU allows only 12 uniform buffers in a shader stage.
 */
export const fillTranslateModule = createShaderInjectionPlugin({
  name: 'fillTranslate',
  dependencies: [project],
  defines: FILL_TRANSLATE_DEFINES,
  vs: /* glsl */ `\
layout(std140) uniform fillTranslateUniforms {
  vec2 offset;
  vec3 globe;
  float isBillboard;
} fillTranslate;

vec4 fillTranslate_getPosition(vec4 position) {
  if (project.projectionMode == PROJECTION_MODE_GLOBE) {
    // The globe is centred at the origin with its axis along z.
    float radius = length(position.xyz);
    vec3 up = position.xyz / radius;
    float rise = up.z * fillTranslate.globe.z;
    vec3 shift = vec3(
      (fillTranslate.globe.x - rise) * up.xy + fillTranslate.globe.y * vec2(-up.y, up.x),
      fillTranslate.globe.z * dot(up.xy, up.xy)
    );
    position.xyz += shift * radius / (1.0 + rise);
  } else {
    position.xy += vec2(fillTranslate.offset.x, -fillTranslate.offset.y) / project.scale;
  }
  return position;
}

// An offset at a common position of a globe, turned with the ground to another position.
vec3 fillTranslate_turn(vec3 offset, vec3 start, vec3 end) {
  return project_get_orientation_matrix(end) * (offset * project_get_orientation_matrix(start));
}
`,
  uniformTypes: {offset: 'vec2<f32>', globe: 'vec3<f32>', isBillboard: 'f32'},
  inject: {
    'vs:DECKGL_FILTER_GL_POSITION': {
      order: -1,
      injection: /* glsl */ `
  if (fillTranslate.offset != vec2(0.0)) {
    position = project_common_position_to_clipspace(fillTranslate_getPosition(geometry.position));
  }
`
    }
  }
});

/** The WGSL uniform and common-space offset shared by fill and circle translation. */
export const fillTranslateModuleWGSL: ShaderModule = {
  name: 'fillTranslate',
  bindingLayout: [{name: 'fillTranslate', group: 0, visibility: VERTEX_STAGE}],
  dependencies: [project],
  defines: FILL_TRANSLATE_DEFINES,
  source: /* wgsl */ `\
struct FillTranslateUniforms {
  offset: vec2<f32>,
  globe: vec3<f32>,
  isBillboard: f32,
};

@group(0) @binding(auto) var<uniform> fillTranslate: FillTranslateUniforms;

// The common position moved by the offset, as the GLSL injection moves it.
fn fillTranslate_getPosition(position: vec4<f32>) -> vec4<f32> {
  if (project.projectionMode == PROJECTION_MODE_GLOBE) {
    // The globe is centred at the origin with its axis along z.
    let radius = length(position.xyz);
    let up = position.xyz / radius;
    let rise = up.z * fillTranslate.globe.z;
    let shift = vec3<f32>(
      (fillTranslate.globe.x - rise) * up.xy + fillTranslate.globe.y * vec2<f32>(-up.y, up.x),
      fillTranslate.globe.z * dot(up.xy, up.xy)
    );
    return vec4<f32>(position.xyz + shift * radius / (1.0 + rise), position.w);
  }
  let pixels = vec2<f32>(fillTranslate.offset.x, -fillTranslate.offset.y);
  return vec4<f32>(position.xy + pixels / project.scale, position.zw);
}

// An offset at a common position of a globe, turned with the ground to another position.
fn fillTranslate_turn(offset: vec3<f32>, start: vec3<f32>, end: vec3<f32>) -> vec3<f32> {
  return project_get_orientation_matrix(end) * (offset * project_get_orientation_matrix(start));
}
`,
  uniformTypes: {offset: 'vec2<f32>', globe: 'vec3<f32>', isBillboard: 'f32'}
};

/** The WGSL of `fillTranslateModule`. */
const fillTranslatePluginWGSL: ShaderPlugin = {
  name: 'fillTranslate',
  module: fillTranslateModuleWGSL,
  injections: [
    {
      stage: 'vertex',
      target: 'DECKGL_FILTER_GL_POSITION',
      order: -1,
      wgsl: /* wgsl */ `
  if (any(fillTranslate.offset != vec2<f32>(0.0))) {
    *position = project_common_position_to_clipspace(fillTranslate_getPosition(geometry.position));
  }
`
    }
  ]
};

/** The anchor of `fill-translate`. */
export type FillTranslateAnchor = 'map' | 'viewport';

/** The props of `FillTranslateExtension`. */
export type FillTranslateExtensionProps = {
  /** `fill-translate`: the offset in pixels, x right and y down. */
  fillTranslate?: [number, number];
  /** Gives the offset at the zoom of each frame, in place of `fillTranslate`. */
  fillTranslateAtZoom?: ((zoom: number) => [number, number]) | null;
  /** The zooms at which `fillTranslateAtZoom` has its largest offsets (see `CompiledStyleProperty`). */
  fillTranslateZoomStops?: readonly number[];
  /** `fill-translate-anchor`: `'map'` turns the offset with the map, `'viewport'` keeps it on screen. */
  fillTranslateAnchor?: FillTranslateAnchor;
};

/**
 * Returns the ground offset of `fill-translate` in pixels, x east and y south, at a map bearing in
 * degrees. A `'viewport'` offset is turned by the bearing, so it keeps its direction on screen,
 * as in MapLibre GL JS.
 */
export function getFillTranslateOffset(
  translate: readonly [number, number],
  anchor: FillTranslateAnchor,
  bearing: number
): [number, number] {
  const [x, y] = translate;
  if (anchor !== 'viewport' || !bearing) {
    return [x, y];
  }
  const angle = (bearing * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return [x * cos - y * sin, x * sin + y * cos];
}

const translateFunctions = new WeakMap<CompiledStyleProperty, (zoom: number) => [number, number]>();

/** The offset of a `*-translate` property as a function of the zoom, which stays the same for a property. */
function getTranslateFunction(property: CompiledStyleProperty): (zoom: number) => [number, number] {
  let getTranslate = translateFunctions.get(property);
  if (!getTranslate) {
    getTranslate = keepLastValue(zoom => property.evaluate(zoom) as [number, number]);
    translateFunctions.set(property, getTranslate);
  }
  return getTranslate;
}

/**
 * The offset of a `*-translate` property for `FillTranslateExtension`: a function if it depends on the
 * zoom, or else a value. The function stays the same while the property does.
 */
export function getFillTranslateProps(
  property: CompiledStyleProperty | null
): Omit<FillTranslateExtensionProps, 'fillTranslateAnchor'> {
  return property?.isZoomDependent
    ? {
        fillTranslateAtZoom: getTranslateFunction(property),
        fillTranslateZoomStops: property.zoomStops
      }
    : {fillTranslate: (property?.evaluate(0) as [number, number] | undefined) ?? [0, 0]};
}

/** The offset of `FillTranslateExtension` at a zoom, before the turn for a `'viewport'` anchor. */
export function getFillTranslateAtZoom(
  {fillTranslate, fillTranslateAtZoom}: FillTranslateExtensionProps,
  zoom: number
): [number, number] {
  return fillTranslateAtZoom?.(zoom) ?? fillTranslate ?? [0, 0];
}

/** Whether an offset is not 0 at some zoom in the zoom step of `zoom`. */
export function isTranslated(props: FillTranslateExtensionProps, zoom: number): boolean {
  const bucket = getZoomBucket(zoom);
  const nextBucket = bucket + STYLE_ZOOM_STEP;
  const stops = props.fillTranslateZoomStops?.filter(stop => stop > bucket && stop < nextBucket) ?? [];
  // Just before the next step: the value of a `step` expression can change there.
  return [bucket, ...stops, nextBucket - 1e-6].some(zoomInStep =>
    getFillTranslateAtZoom(props, zoomInStep).some(offset => offset !== 0)
  );
}

/**
 * The offset by which `FillTranslateExtension` moves a layer in a draw, in pixels, x east and y south.
 * It is 0 for a layer without the extension.
 */
export function getDrawTranslateOffset(
  layer: Layer<FillTranslateExtensionProps & ZoomPaintExtensionProps>,
  options: Parameters<typeof getDrawView>[1]
): [number, number] {
  const {fillTranslateAnchor = 'map'} = layer.props;
  const translate = getFillTranslateAtZoom(layer.props, getLayerPaintZoom(layer, options)[0]);
  // Only this anchor needs the bearing: a cover of a terrain draws again when the bearing changes.
  const bearing = fillTranslateAnchor === 'viewport' ? getDrawBearing(layer, options) : 0;
  return getFillTranslateOffset(translate, fillTranslateAnchor, bearing);
}

/** The part of a tile that deck.gl reads to find the covers of a terrain that a layer shows in. */
type TileBounds = {boundingBox: [number[], number[]]};

/** The latest box of the moved content of each tile. */
const translatedTiles = new WeakMap<TileBounds, TileBounds & {distance: number}>();

/**
 * The box of a tile with content that moves by `distance` pixels in any direction. A tile has 512
 * pixels at its own zoom level, and is not shown with less than 256 pixels once the view is loaded.
 */
function getTranslatedTile(tile: TileBounds, distance: number): TileBounds {
  let translated = translatedTiles.get(tile);
  if (translated?.distance !== distance) {
    const [min, max] = tile.boundingBox;
    const margins = min.map((value, axis) => ((max[axis] - value) * distance) / 256);
    const boundingBox: TileBounds['boundingBox'] = [
      min.map((value, axis) => value - margins[axis]),
      max.map((value, axis) => value + margins[axis])
    ];
    translated = {boundingBox, distance};
    translatedTiles.set(tile, translated);
  }
  return translated!;
}

/**
 * The largest distance in pixels that a sublayer moves by, at all zooms: a sublayer stays the same at
 * the next zoom steps.
 */
function getTranslateDistance(props: FillTranslateExtensionProps): number {
  const zooms = props.fillTranslateZoomStops ?? [0];
  const translates = zooms.map(zoom => getFillTranslateAtZoom(props, Math.max(0, zoom)));
  return Math.max(...translates.map(([x, y]) => Math.hypot(x, y)));
}

/** The way on a Web Mercator map that a fill moves on a globe, east and north, in radians of longitude. */
function getMercatorTranslate([x, y]: readonly [number, number], zoom: number): [number, number] {
  // A Web Mercator map is 512 pixels wide at zoom 0, for the 2 pi radians around the globe.
  const radiansPerPixel = (2 * Math.PI) / (512 * 2 ** zoom);
  return [x * radiansPerPixel, Math.max(-MAX_NORTH, Math.min(MAX_NORTH, -y * radiansPerPixel))];
}

/**
 * What `fillTranslate_getPosition` needs of an offset in pixels, x east and y south, on a globe at a
 * zoom. A shader has 32 bits for a number: these values are exact for a small offset too, so the only
 * error in the shader is the rounding of the position.
 */
function getGlobeTranslate(offset: readonly [number, number], zoom: number): GlobeTranslate {
  const [east, north] = getMercatorTranslate(offset, zoom);
  return [Math.cos(east) / Math.cosh(north) - 1, Math.sin(east) / Math.cosh(north), Math.tanh(north)];
}

/**
 * The common-space position on a globe that the shaders move `position` to, for an offset in pixels, x
 * east and y south, at a zoom.
 *
 * On a Web Mercator map, the offset adds `east` to the longitude and `north` to `atanh(sin(latitude))`.
 * The addition theorem of `tanh` gives the sine and the cosine of the new latitude without an inverse
 * function.
 */
export function getGlobeTranslatedPosition(
  [x, y, z]: readonly number[],
  offset: readonly [number, number],
  zoom: number
): [number, number, number] {
  const [scaleChange, eastFactor, northFactor] = getGlobeTranslate(offset, zoom);
  const radius = Math.hypot(x, y, z);
  const rise = (z / radius) * northFactor;
  const across = scaleChange - rise;
  const factor = 1 / (1 + rise);
  return [
    x + (across * x - eastFactor * y) * factor,
    y + (across * y + eastFactor * x) * factor,
    z + ((northFactor * (x * x + y * y)) / radius) * factor
  ];
}

/**
 * Offsets a fill and its outline by `fill-translate` pixels, anchored to the map or to the
 * viewport by `fill-translate-anchor`, on WebGL and WebGPU.
 *
 * Added to a `GeoJsonLayer`, it reaches the polygon fill and outline sublayers.
 */
export class FillTranslateExtension extends LayerExtension {
  static extensionName = 'FillTranslateExtension';
  static defaultProps = {
    fillTranslate: {type: 'array', value: [0, 0], compare: true},
    fillTranslateAtZoom: {type: 'function', value: null, ignore: false, optional: true},
    zoomPaintGeneration: {type: 'object', value: null},
    fillTranslateAnchor: 'map'
  };

  getShaders(this: Layer) {
    return {plugins: [isGLSLDevice(this) ? fillTranslateModule : fillTranslatePluginWGSL]};
  }

  /** The sublayers also show in the covers of a terrain that their content moves into. */
  getSubLayerProps(this: CompositeLayer<FillTranslateExtensionProps>, extension: this) {
    const {tile, ...props} = this.props as FillTranslateExtensionProps &
      ZoomPaintExtensionProps & {tile?: Partial<TileBounds>};
    return {
      ...LayerExtension.prototype.getSubLayerProps.call(this, extension),
      ...(tile?.boundingBox && {
        tile: getTranslatedTile(tile as TileBounds, getTranslateDistance(props))
      })
    };
  }

  draw(this: Layer<FillTranslateExtensionProps & ZoomPaintExtensionProps>, options: any) {
    const offset = getDrawTranslateOffset(this, options);
    // The view of the pass: the cover of a terrain has a flat one.
    const {viewport} = getDrawView(this, options);
    const globe = isGlobeViewport(viewport) ? getGlobeTranslate(offset, viewport.zoom) : [0, 0, 0];
    this.setShaderModuleProps({fillTranslate: {offset, globe}});
  }
}

/** Tells `GlobeHorizonExtension` and `withGlobeHorizonWGSL` to test the moved anchor of a symbol. */
const SYMBOL_TRANSLATE_DEFINES = {SYMBOL_TRANSLATE: true};

/**
 * Runs after deck.gl's terrain, which adds the height of the ground to `geometry.position` and calculates
 * the clip-space position again from it: moves this position too. `geometry.position` does not change,
 * because the clip at the edges of a tile and a pattern read it. In WGSL, the terrain keeps the
 * translation.
 */
const terrainTranslateModule = createShaderInjectionPlugin({
  name: 'terrainTranslate',
  dependencies: [project],
  inject: {
    'vs:DECKGL_FILTER_GL_POSITION': {
      order: 1,
      injection: /* glsl */ `
  if (terrain.mode == TERRAIN_MODE_USE_HEIGHT_MAP && fillTranslate.offset != vec2(0.0)) {
    position = project_common_position_to_clipspace(fillTranslate_getPosition(geometry.position));
  }
`
    }
  }
});

/**
 * `fill-extrusion-translate` with its anchor: the offset of `FillTranslateExtension`. On a terrain, the
 * extrusion keeps the height of the ground at its original place, as in MapLibre GL JS.
 */
export class ExtrusionTranslateExtension extends FillTranslateExtension {
  static extensionName = 'ExtrusionTranslateExtension';

  getShaders(this: Layer) {
    if (!isGLSLDevice(this)) {
      return {plugins: [fillTranslatePluginWGSL]};
    }
    const isOnTerrain = hasTerrainExtension(this.props.extensions);
    return {plugins: isOnTerrain ? [fillTranslateModule, terrainTranslateModule] : [fillTranslateModule]};
  }
}

/**
 * After `fillTranslateModule` (both `order: -1`, in that order, before the label placement and
 * globe horizon tests hide a quad): gives the translated anchor to the injections after it. On a
 * terrain, deck.gl calculates the clip-space position again, from `geometry.position`. Labels have no
 * depth test, so they do not get deck.gl's depth adjustment of billboards on a globe (see
 * `GlobeHorizonExtension`).
 */
const symbolTranslateGlobeModule = createShaderInjectionPlugin({
  name: 'symbolTranslateGlobe',
  dependencies: [project],
  defines: SYMBOL_TRANSLATE_DEFINES,
  inject: {
    'vs:DECKGL_FILTER_GL_POSITION': {
      order: -1,
      injection: /* glsl */ `
  if (fillTranslate.offset != vec2(0.0)) {
    geometry.position = fillTranslate_getPosition(geometry.position);
  }
`
    }
  }
});

/** The WGSL position hook receives the full glyph or icon vertex, including its quad offset. */
const symbolTranslatePluginWGSL: ShaderPlugin = {
  name: 'symbolTranslateGlobe',
  module: {
    name: 'symbolTranslateGlobe',
    dependencies: [fillTranslateModuleWGSL],
    defines: SYMBOL_TRANSLATE_DEFINES
  },
  injections: [{
    stage: 'vertex',
    target: 'DECKGL_FILTER_GL_POSITION',
    order: -1,
    wgsl: /* wgsl */ `
  // The vertices that the shader hid, of clipped glyphs or beyond the horizon, have these positions.
  let symbolTranslate_isHidden = (*position).w == 0.0 || all(*position == vec4<f32>(0.0, 0.0, 2.0, 1.0));
  if (any(fillTranslate.offset != vec2<f32>(0.0)) && !symbolTranslate_isHidden) {
    let anchor = geometry.position;
    let moved = fillTranslate_getPosition(anchor);
    let oldClip = project_common_position_to_clipspace(anchor);
    let newClip = project_common_position_to_clipspace(moved);
    // Keep the offset of each corner.
    *position += newClip - oldClip;
  }
`
  }]
};

/**
 * `text-translate` and `icon-translate` with their anchors for the label sublayers (`IconLayer`,
 * and through `TextLayer` its character and background layers): the offset of
 * `FillTranslateExtension`, which moves a symbol's anchor on the ground, turned with the map or
 * with the viewport, as MapLibre GL JS moves it in tile units. Billboards keep their pixel offsets
 * on screen around the moved anchor. The WGSL position hook moves the completed quad by the
 * difference between its old and new anchors in clip space.
 */
export class SymbolTranslateExtension extends FillTranslateExtension {
  static extensionName = 'SymbolTranslateExtension';

  getShaders(this: Layer) {
    return {plugins: isGLSLDevice(this) ? [fillTranslateModule, symbolTranslateGlobeModule] : [symbolTranslatePluginWGSL]};
  }

  draw(this: Layer<FillTranslateExtensionProps & {billboard?: boolean}>, options: any) {
    FillTranslateExtension.prototype.draw.call(this, options);
    this.setShaderModuleProps({
      fillTranslate: {isBillboard: this.props.billboard === false ? 0 : 1}
    });
  }
}

/** Whether `text-translate` or `icon-translate` moves the symbols that a layer draws. */
export function hasSymbolTranslate(layer: Layer): boolean {
  return layer.props.extensions.some(extension => extension instanceof SymbolTranslateExtension);
}

/**
 * deck.gl 10.0.0-alpha.1's WGSL pattern places the pattern with
 * `project_common_position_to_flat_continuous(geometry.position, ...)`, which takes a `vec3<f32>`,
 * so its vertex shader does not compile. This copy of its plugin passes `geometry.position.xyz`.
 * Where the call is already correct, the plugin is returned unchanged.
 */
const BROKEN_FLAT_POSITION = 'project_common_position_to_flat_continuous(geometry.position,';
const FIXED_FLAT_POSITION = 'project_common_position_to_flat_continuous(geometry.position.xyz,';

function fixFlatPosition(plugin: ShaderPlugin): ShaderPlugin {
  const {injections} = plugin;
  if (!injections || Array.isArray(injections)) {
    return plugin;
  }
  const key = 'wgsl:vs:DECKGL_FILTER_GL_POSITION';
  if (!injections[key]?.includes(BROKEN_FLAT_POSITION)) {
    return plugin;
  }
  return {
    ...plugin,
    injections: {
      ...injections,
      [key]: injections[key].replaceAll(BROKEN_FLAT_POSITION, FIXED_FLAT_POSITION)
    }
  };
}

/** The attribute of deck.gl's pattern with the color behind the image. A basemap has none there. */
const BACKGROUND_COLOR_ATTRIBUTE = 'fillPatternBackgroundColors';

/** What deck.gl's pattern sends to the fragment shader, and an image does not need. */
const UNUSED_PATTERN_VARIABLES = new Set([
  'fill_backgroundColor',
  // Only procedural patterns read these.
  'fill_patternOffsets',
  'fill_patternCoordinateScale',
  'fill_patternParams0',
  'fill_patternParams1'
]);

/**
 * Makes variables between the stages variables of each shader, 0 in the fragment shader at first. In WGSL
 * a private variable without a value is 0 too.
 */
function omitInterStageVariables(plugin: ShaderPlugin, isOmitted: (name: string) => boolean): ShaderPlugin {
  const {module, interStageVariables} = plugin;
  if (!module) {
    return plugin;
  }
  const variables = Object.entries(interStageVariables ?? {});
  const omitDeclarations = (shader: string | undefined, getValue: (type: string) => string) =>
    shader?.replace(/^(?:flat )?(?:in|out) (\w+) (\w+);$/gm, (declaration, type, name) =>
      isOmitted(name) ? `${type} ${name}${getValue(type)};` : declaration
    );
  const declarations = variables
    .filter(([name]) => isOmitted(name))
    .map(([name, {type}]) => `var<private> ${name}: ${type};`);
  return {
    ...plugin,
    module: {
      ...module,
      vs: omitDeclarations(module.vs, () => ''),
      fs: omitDeclarations(module.fs, type => ` = ${type}(0.0)`),
      source: module.source && [...declarations, module.source].join('\n')
    },
    interStageVariables:
      interStageVariables && Object.fromEntries(variables.filter(([name]) => !isOmitted(name)))
  };
}

/**
 * Makes attributes variables of the vertex shader, which are 0 at first. In GLSL, the module declares the
 * attributes. In WGSL, the plugin does.
 */
function omitVertexInputs(plugin: ShaderPlugin, isOmitted: (name: string) => boolean): ShaderPlugin {
  const {module, vertexInputs} = plugin;
  if (!module) {
    return plugin;
  }
  const inputs = Object.entries(vertexInputs ?? {});
  const declarations = inputs
    .filter(([name]) => isOmitted(name))
    .map(([name, type]) => `var<private> ${name}: ${type};`);
  return {
    ...plugin,
    module: {
      ...module,
      vs: module.vs?.replace(/^in (\w+) (\w+);$/gm, (declaration, type, name) =>
        isOmitted(name) ? `${type} ${name} = ${type}(0.0);` : declaration
      ),
      source: module.source && [...declarations, module.source].join('\n')
    },
    vertexInputs:
      vertexInputs && Object.fromEntries(inputs.filter(([name]) => !isOmitted(name)))
  };
}

/**
 * Draws the pattern in a projected view in the size that it has on the Web Mercator map of the same
 * scale. The layers of the basemap give the size in common units of that map. The common units of a
 * projected view have another size.
 */
function scaleInProjectedViews(plugin: ShaderPlugin): ShaderPlugin {
  const {module} = plugin;
  const getUniforms = module?.getUniforms as ((props?: any, uniforms?: any) => any) | undefined;
  if (!module || !getUniforms) {
    return plugin;
  }
  return {
    ...plugin,
    module: {
      ...module,
      getUniforms: (props?: any, previousUniforms?: any) => {
        const scale = props?.project ? getPatternUnitScale(props.project.viewport) : 1;
        if (scale === 1) {
          return getUniforms(props, previousUniforms);
        }
        // The size that the origin is reduced by changes in the same way.
        const frame = props.fillPatternCommonFrame as [number, number] | null;
        const fillPatternCommonFrame = frame && frame.map(size => size * scale);
        const uniforms = getUniforms({...props, fillPatternCommonFrame}, previousUniforms);
        return {...uniforms, patternUnitScale: uniforms.patternUnitScale * scale};
      }
    }
  };
}

/**
 * The uniforms of the cross-fade: the scale and the share of `getLayerFade`, whether the images are
 * distance fields, and the color that multiplies the pattern.
 */
const FADE_UNIFORM_TYPES = {
  fadeFromScale: 'f32',
  fadeShare: 'f32',
  patternSdf: 'i32',
  patternTint: 'vec4<f32>'
} as const;

/** The tint of a pattern without `fillPatternTintAtZoom`. */
const NO_TINT = [1, 1, 1, 1];

/** The GLSL types of the uniforms that `addPatternUniforms` adds. An integer is a switch. */
const GLSL_UNIFORM_TYPES = {
  f32: 'float',
  i32: 'bool',
  'vec2<f32>': 'vec2',
  'vec3<f32>': 'vec3',
  'vec4<f32>': 'vec4'
} as const;

/**
 * Adds uniforms to the block of deck.gl's pattern, with their values in the prop `added`. A block of their
 * own would be one more uniform buffer. WebGPU guarantees 12 for a shader stage, and a building with a
 * pattern, a filter and a terrain has no room for one more.
 */
function addPatternUniforms(
  plugin: ShaderPlugin,
  uniformTypes: Readonly<Record<string, keyof typeof GLSL_UNIFORM_TYPES>>
): ShaderPlugin {
  const {module} = plugin;
  const getUniforms = module?.getUniforms as ((props?: any, uniforms?: any) => any) | undefined;
  if (!module || !getUniforms) {
    return plugin;
  }
  const fields = Object.entries(uniformTypes);
  const declarations = fields.map(([name, type]) => `  ${GLSL_UNIFORM_TYPES[type]} ${name};\n`).join('');
  const addToBlock = (shader?: string) => shader?.replace('} fill;', `${declarations}} fill;`);
  return {
    ...plugin,
    module: {
      ...module,
      vs: addToBlock(module.vs),
      fs: addToBlock(module.fs),
      source: module.source?.replace(
        /struct FillUniforms \{[^}]*/,
        block => `${block}${fields.map(([name, type]) => `  ${name}: ${type},\n`).join('')}`
      ),
      uniformTypes: {...module.uniformTypes, ...uniformTypes},
      getUniforms: (props?: any, previousUniforms?: any) => ({
        ...getUniforms(props, previousUniforms),
        ...props?.added
      })
    }
  };
}

const imagePatternPlugins = new WeakMap<ShaderPlugin, ShaderPlugin>();

/**
 * deck.gl's pattern plugin as this extension, which draws only images, uses it: without what an image
 * does not need. The color behind the image is transparent. A device guarantees 16 vertex attributes, and
 * WebGPU 16 inter-stage locations: the outline of a fill, with the cross-fade, a terrain, shadows and a
 * filter of the application, needs them.
 */
function getImagePatternPlugin(plugin: ShaderPlugin): ShaderPlugin {
  let result = imagePatternPlugins.get(plugin);
  if (!result) {
    result = omitInterStageVariables(
      omitVertexInputs(
        addPatternUniforms(scaleInProjectedViews(fixFlatPosition(plugin)), FADE_UNIFORM_TYPES),
        name => name === BACKGROUND_COLOR_ATTRIBUTE
      ),
      name => UNUSED_PATTERN_VARIABLES.has(name)
    );
    imagePatternPlugins.set(plugin, result);
  }
  return result;
}

/**
 * Tells luma.gl which stage reads these blocks of deck.gl in a layer with a pattern, on WebGPU (see
 * `shader-stages.ts`). With a terrain and the shadows of a light, such a layer has up to 14 blocks.
 */
function createPatternStagesPlugin(layer: Layer): ShaderPlugin {
  const {clipByInstance} = layer.props as {clipByInstance?: boolean};
  return {
    name: 'patternStages',
    module: {
      name: 'patternStages',
      bindingLayout: [
        // The vertex shader computes the light of a polygon.
        {name: 'solidPolygon', group: 0, visibility: VERTEX_STAGE},
        {name: 'gouraudMaterial', group: 3, visibility: VERTEX_STAGE},
        {name: 'shadow', group: 2, visibility: FRAGMENT_STAGE},
        // With `clipByInstance`, the vertex shader cuts, not the fragment shader.
        ...(clipByInstance ? [] : [{name: 'clip', group: 2, visibility: FRAGMENT_STAGE}])
      ]
    }
  };
}

/** The coordinates of the images. An outline, an extrusion and `perPixel` have them in another way. */
const PATTERN_COORDINATES = ['fill_uv', 'fillFade_uv'];
const pluginsWithoutCoordinates = new WeakMap<ShaderPlugin, ShaderPlugin>();

/**
 * A plugin of a pattern that does not send the coordinates to the fragment shader: another plugin does
 * (see `createOutlineCoordinatesPlugin` and `globePatternCoordinatesPlugin`).
 */
function omitCoordinates(plugin: ShaderPlugin): ShaderPlugin {
  let result = pluginsWithoutCoordinates.get(plugin);
  if (!result) {
    result = omitInterStageVariables(plugin, name => PATTERN_COORDINATES.includes(name));
    pluginsWithoutCoordinates.set(plugin, result);
  }
  return result;
}

const globePatternPlugins = new WeakMap<ShaderPlugin, ShaderPlugin>();

/** A plugin of a pattern that `globePatternCoordinatesPlugin` places. */
function getGlobePatternPlugin(plugin: ShaderPlugin): ShaderPlugin {
  let result = globePatternPlugins.get(plugin);
  if (!result) {
    result = addPatternUniforms(omitCoordinates(plugin), GLOBE_PATTERN_UNIFORM_TYPES);
    globePatternPlugins.set(plugin, result);
  }
  return result;
}

/** Where the edge of the shape is in a distance field, and the least half width of that edge. */
const SDF_EDGE = SDF_ICON_EDGE.toFixed(2);
const SDF_MIN_HALF_WIDTH = (1 / 255 / 16).toFixed(8);

/**
 * The cross-fade of an image pattern between integer zooms (see `pattern-crossfade.ts`), after
 * MapLibre GL JS's `fill_pattern` shaders: the "from" image is sampled next to the "to" image that
 * `FillStyleExtension` samples, and the two are mixed, premultiplied, by `fill.fadeShare`. The "from"
 * image is placed as the "to" image is, at its own size times `fill.fadeFromScale`. It runs after
 * `FillStyleExtension` places the "to" image (`order: 3`), and mixes directly after that draws the "to"
 * image (see `fillFadeBasePlugin`), so that it keeps what other extensions do to the color.
 *
 * It also turns the distances of an SDF image into the coverage of its shape, as those shaders do
 * (`u_sdf_pattern`): `FillStyleExtension` draws the image as a mask, with the distance as alpha.
 *
 * What needs screen-space derivatives is read at the start of the fragment shader, before other
 * extensions (`order: -100`): derivatives are not defined next to a fragment that a mask or the
 * layer, such as `FillOutlineLayer`, already discarded.
 */
const fillFadeModule: ShaderPlugin = {
  name: 'fillFade',
  module: {
    name: 'fillFade',
    dependencies: [project],
    vs: /* glsl */ `\
in vec4 fillPatternFadeInFrames;
in vec4 fillPatternFadeOutFrames;
in vec4 fillPatternFadeTransforms;
out vec2 fillFade_uv;
out vec4 fillFade_bounds;

/** The size of the "to" image as a share of the "from" image, and the row offset of the "from" image. */
vec2 fillFade_sizeRatio = vec2(0.0);
float fillFade_rowOffset = 0.0;
`,
    fs: /* glsl */ `\
in vec2 fillFade_uv;
in vec4 fillFade_bounds;

/** The color of the fill, which the pattern is drawn with. */
vec4 fillFade_baseColor;
/** The coverage of the "to" image's shape, for an SDF image. */
float fillFade_toCoverage;
/** The color of the "from" image, with the coverage of its shape as alpha for an SDF image. */
vec4 fillFade_from;

float fillFade_getCoverage(float field) {
  float halfWidth = max(fwidth(field) * 0.5, ${SDF_MIN_HALF_WIDTH});
  return smoothstep(${SDF_EDGE} - halfWidth, ${SDF_EDGE} + halfWidth, field);
}
`
  },
  injections: [
    {
      stage: 'vertex',
      target: 'DECKGL_FILTER_GL_POSITION',
      order: 3,
      glsl: /* glsl */ `
  if (fill.fadeShare < 1.0 && fill.patternEnabled && !fill.procedural) {
    bool fillFade_zoomIn = fill.fadeFromScale > 1.0;
    vec4 fillFade_frame = fillFade_zoomIn ? fillPatternFadeInFrames : fillPatternFadeOutFrames;
    // The "from" image's size relative to the "to" image's scale, and its row offset.
    vec2 fillFade_transform = fillFade_zoomIn
      ? fillPatternFadeTransforms.xz
      : fillPatternFadeTransforms.yw;
    vec2 fillFade_toFrame = fill.patternUnitScale * fillPatternScales * fillPatternFrames.zw;
    vec2 fillFade_fromFrame = fill.patternUnitScale * fillPatternScales * fillFade_transform.x *
      fill.fadeFromScale * fillFade_frame.zw;
    fillFade_sizeRatio = fillFade_toFrame / fillFade_fromFrame;
    fillFade_rowOffset = fillFade_transform.y;
    // The "to" image's coordinates, in repeats of the "from" image.
    fillFade_uv = (fill_uv - fillPatternOffsets) * fillFade_sizeRatio;
    if (project.projectionMode != PROJECTION_MODE_GLOBE) {
      // On a map, FillStyleExtension drops multiples of the "to" image's size from the origin:
      // restore the part of them that is not a multiple of the "from" image's size.
      vec2 fillFade_dropped = fill.uvCoordinateOrigin - mod(fill.uvCoordinateOrigin, fillFade_toFrame);
      vec2 fillFade_shift = mod(fillFade_dropped, fillFade_fromFrame) / fillFade_fromFrame;
      fillFade_shift.y *= fill.flipY ? 1.0 : -1.0;
      fillFade_uv += fillFade_shift;
    }
    fillFade_uv.y += fillFade_rowOffset;
    fillFade_bounds = fillFade_frame / vec4(fill.patternTextureSize, fill.patternTextureSize);
  }
`
    },
    {
      stage: 'fragment',
      target: '#main-start',
      order: -100,
      glsl: /* glsl */ `
  if (fill.patternSdf && fill.patternEnabled && !fill.procedural) {
    vec4 fillFade_toGrad = fill_patternBounds.zwzw * vec4(dFdx(fill_uv), dFdy(fill_uv));
    fillFade_toCoverage = fillFade_getCoverage(textureGrad(
      fill_patternTexture, fill_patternBounds.xy + fill_patternBounds.zw * fract(fill_uv),
      fillFade_toGrad.xy, fillFade_toGrad.zw
    ).a);
  }
  if (fill.fadeShare < 1.0 && fill.patternEnabled && !fill.procedural) {
    vec4 fillFade_fromGrad = fillFade_bounds.zwzw * vec4(dFdx(fillFade_uv), dFdy(fillFade_uv));
    fillFade_from = textureGrad(
      fill_patternTexture, fillFade_bounds.xy + fillFade_bounds.zw * fract(fillFade_uv),
      fillFade_fromGrad.xy, fillFade_fromGrad.zw
    );
    if (fill.patternSdf) {
      fillFade_from.a = fillFade_getCoverage(fillFade_from.a);
    }
  }
`
    },
    {
      stage: 'fragment',
      target: 'DECKGL_FILTER_COLOR',
      glsl: /* glsl */ `
  if (fill.patternSdf && fill.patternEnabled && !fill.procedural) {
    // FillStyleExtension multiplied the alpha by the distance.
    color.a = fillFade_baseColor.a * fillFade_toCoverage;
  }
  if (fill.fadeShare < 1.0 && fill.patternEnabled && !fill.procedural) {
    vec3 fillFade_fromColor = fill.patternSdf ? fillFade_baseColor.rgb : fillFade_from.rgb;
    // Mixed premultiplied, as MapLibre GL JS mixes its premultiplied images.
    float fillFade_fromAlpha = fillFade_baseColor.a * fillFade_from.a;
    float fillFade_alpha = mix(fillFade_fromAlpha, color.a, fill.fadeShare);
    vec3 fillFade_rgb = mix(fillFade_fromColor * fillFade_fromAlpha, color.rgb * color.a, fill.fadeShare);
    color = vec4(fillFade_alpha > 0.0 ? fillFade_rgb / fillFade_alpha : color.rgb, fillFade_alpha);
  }
  color *= fill.patternTint;
`
    }
  ]
};

/**
 * Keeps the color that `FillStyleExtension` draws the pattern with. That extension's plugin and
 * then `fillFadeModule` follow it in the list of plugins, with the same `order`, so that no other
 * extension's code comes between the three.
 */
const fillFadeBasePlugin: ShaderPlugin = {
  name: 'fillFadeBase',
  injections: [
    {
      stage: 'fragment',
      target: 'DECKGL_FILTER_COLOR',
      glsl: /* glsl */ `
  fillFade_baseColor = color;
`
    }
  ]
};

// Sample the previous image before any fragment discard. The fill plugin applies
// the layer opacity and the background to the mixed image.
const fillFadeWGSL: ShaderPlugin = {
  name: 'fillFade',
  module: {
    name: 'fillFade',
    source: /* wgsl */ `
// The size of the "to" image as a share of the "from" image, and the row offset of the "from" image.
var<private> fillFade_sizeRatio: vec2<f32>;
var<private> fillFade_rowOffset: f32;

fn fillFade_getCoverage(field: f32) -> f32 {
  let halfWidth = max(fwidth(field) * 0.5, ${SDF_MIN_HALF_WIDTH});
  return smoothstep(${SDF_EDGE} - halfWidth, ${SDF_EDGE} + halfWidth, field);
}
`
  },
  vertexInputs: {
    fillPatternFadeInFrames: 'vec4<f32>',
    fillPatternFadeOutFrames: 'vec4<f32>',
    fillPatternFadeTransforms: 'vec4<f32>'
  },
  interStageVariables: {
    fillFade_uv: {type: 'vec2<f32>'},
    fillFade_bounds: {type: 'vec4<f32>'}
  },
  injections: {
    'wgsl:vs:DECKGL_FILTER_GL_POSITION': /* wgsl */ `
if (fill.fadeShare < 1.0 && fill.patternEnabled != 0) {
  let zoomIn = fill.fadeFromScale > 1.0;
  let previous = select(fillPatternFadeOutFrames, fillPatternFadeInFrames, zoomIn);
  let transform = select(fillPatternFadeTransforms.yw, fillPatternFadeTransforms.xz, zoomIn);
  let scale = fill.patternUnitScale * fillPatternScales;
  let toSize = scale * fillPatternFrames.zw;
  let fromSize = scale * transform.x * fill.fadeFromScale * previous.zw;
  fillFade_sizeRatio = toSize / fromSize;
  fillFade_rowOffset = transform.y;
  fillFade_uv = (fill_uv - fillPatternOffsets) * fillFade_sizeRatio;
  if (project.projectionMode != PROJECTION_MODE_GLOBE &&
      project.projectionMode != PROJECTION_MODE_GLOBE_METER_OFFSETS) {
    // Restore the part of the origin that is not a multiple of the previous frame.
    let dropped = toSize * floor(fill.uvCoordinateOrigin / toSize);
    fillFade_uv += fract(dropped / fromSize) * vec2<f32>(1.0, select(-1.0, 1.0, fill.flipY != 0));
  }
  fillFade_uv.y += fillFade_rowOffset;
  fillFade_bounds = previous / vec4<f32>(fill.patternTextureSize, fill.patternTextureSize);
}
`,
    'wgsl:fs:#main-start': /* wgsl */ `
if (fill.patternSdf != 0 && fill.patternEnabled != 0) {
  // Drawn as a mask: the fill plugin takes the color of the fill.
  fill_sampledPattern.a = fillFade_getCoverage(fill_sampledPattern.a);
}
if (fill.fadeShare < 1.0 && fill.patternEnabled != 0) {
  let uv = fillFade_bounds.xy + fillFade_bounds.zw * fract(fillFade_uv);
  var previous = textureSampleGrad(
    fill_patternTexture, fill_patternTextureSampler, uv,
    fillFade_bounds.zw * dpdx(fillFade_uv), fillFade_bounds.zw * dpdy(fillFade_uv)
  );
  if (fill.patternSdf != 0) {
    previous.a = fillFade_getCoverage(previous.a);
  }
  let current = fill_sampledPattern;
  let alpha = mix(previous.a, current.a, fill.fadeShare);
  let rgb = mix(previous.rgb * previous.a, current.rgb * current.a, fill.fadeShare);
  fill_sampledPattern = vec4<f32>(select(current.rgb, rgb / alpha, alpha > 0.0), alpha);
}
`,
    'wgsl:fs:DECKGL_FILTER_COLOR': /* wgsl */ `
*color *= fill.patternTint;
`
  }
};

const [outlineCoordinatesPlugin, outlineFadeCoordinatesPlugin] =
  PATTERN_COORDINATES.map(createOutlineCoordinatesPlugin);

/** The attributes that `packedPatternPlugin` replaces. */
const UNPACKED_ATTRIBUTES = [
  'fillPatternFrames',
  'fillPatternScales',
  'fillPatternOffsets',
  'fillPatternFadeInFrames',
  'fillPatternFadeOutFrames'
];

/** Sends the coordinates, and moves a feature without an image out of the view. */
const finishVertex = (position: string, vec4: string) => `
  packedFillPattern_coordinates = ${vec4}(${PATTERN_COORDINATES});
  if (fillPatternFrames.w <= 0.0) {
    ${position} = ${vec4}(0.0, 0.0, 2.0, 1.0);
  }
`;
const RECEIVE_COORDINATES = `
  ${PATTERN_COORDINATES[0]} = packedFillPattern_coordinates.xy;
  ${PATTERN_COORDINATES[1]} = packedFillPattern_coordinates.zw;
`;

/**
 * Reads the values of a pattern from two attributes (see `getExtrusionPatternProps`), and sends the
 * coordinates of its two images to the fragment shader in one variable. An extrusion with a filter, a
 * clip, a mask, a terrain and shadows then uses the 16 attributes and the 16 locations of a device.
 */
const packedPatternPlugin: ShaderPlugin = {
  name: 'packedFillPattern',
  module: patternFrameModule,
  vertexInputs: {packedFillPatterns: 'vec4<f32>', packedFillPatternFades: 'vec4<f32>'},
  interStageVariables: {packedFillPattern_coordinates: {type: 'vec4<f32>'}},
  injections: [
    {
      stage: 'vertex',
      target: '#main-start',
      glsl: /* glsl */ `
  fillPatternFrames = patternFrame_unpack(packedFillPatterns.xy);
  fillPatternScales = packedFillPatterns.z;
  fillPatternOffsets = vec2(0.0, packedFillPatterns.w);
  fillPatternFadeInFrames = patternFrame_unpack(packedFillPatternFades.xy);
  fillPatternFadeOutFrames = patternFrame_unpack(packedFillPatternFades.zw);
`,
      wgsl: /* wgsl */ `
  fillPatternFrames = patternFrame_unpack(packedFillPatterns.xy);
  fillPatternScales = packedFillPatterns.z;
  fillPatternOffsets = vec2<f32>(0.0, packedFillPatterns.w);
  fillPatternFadeInFrames = patternFrame_unpack(packedFillPatternFades.xy);
  fillPatternFadeOutFrames = patternFrame_unpack(packedFillPatternFades.zw);
`
    },
    {
      stage: 'vertex',
      target: 'DECKGL_FILTER_GL_POSITION',
      // After the extensions, which set the coordinates at order 4 at the latest.
      order: 5,
      glsl: finishVertex('position', 'vec4'),
      wgsl: finishVertex('*position', 'vec4<f32>')
    },
    // Before the extensions read the coordinates.
    {
      stage: 'fragment',
      target: '#main-start',
      order: -200,
      glsl: RECEIVE_COORDINATES,
      wgsl: RECEIVE_COORDINATES
    }
  ]
};

const packedPatternPlugins = new WeakMap<ShaderPlugin, ShaderPlugin>();

/** A plugin of a pattern that takes its values from `packedPatternPlugin`. */
function getPackedPatternPlugin(plugin: ShaderPlugin): ShaderPlugin {
  let result = packedPatternPlugins.get(plugin);
  if (!result) {
    result = omitInterStageVariables(
      omitVertexInputs(plugin, name => UNPACKED_ATTRIBUTES.includes(name)),
      name => PATTERN_COORDINATES.includes(name)
    );
    packedPatternPlugins.set(plugin, result);
  }
  return result;
}

/** The vertex buffer that the attributes of a pattern share on WebGPU. */
export const FILL_PATTERN_BUFFER_GROUP = 'fill-pattern';

/**
 * Puts the attributes that `FillStyleExtension` (deck.gl `fill-style-extension.ts`) has added to a
 * layer in one vertex buffer. A WebGPU device must support only 8 of them: with a buffer for each
 * attribute, the outline of a fill leaves none for other extensions.
 */
function groupPatternAttributes(attributeManager: AttributeManager): void {
  const bufferGroup = FILL_PATTERN_BUFFER_GROUP;
  const attributes: Parameters<AttributeManager['add']>[0] = {
    fillPatternFrames: {
      size: 4,
      stepMode: 'dynamic',
      accessor: 'getFillPattern',
      // The frame lookup, bound to the layer.
      transform: attributeManager.attributes.fillPatternFrames.settings.transform,
      bufferGroup
    },
    fillPatternScales: {
      size: 1,
      stepMode: 'dynamic',
      accessor: 'getFillPatternScale',
      defaultValue: 1,
      bufferGroup
    },
    fillPatternOffsets: {
      size: 2,
      stepMode: 'dynamic',
      accessor: 'getFillPatternOffset',
      bufferGroup
    }
  };
  attributeManager.remove(Object.keys(attributes));
  attributeManager.add(attributes);
}

/** The attributes of a pattern in a `packed` extension, on WebGPU in one vertex buffer. */
const PACKED_ATTRIBUTES: Parameters<AttributeManager['add']>[0] = Object.fromEntries(
  Object.entries({
    packedFillPatterns: 'getPackedFillPattern',
    packedFillPatternFades: 'getPackedFillPatternFades',
    fillPatternFadeTransforms: 'getFillPatternFadeTransform'
  }).map(([name, accessor]) => [
    name,
    {size: 4, stepMode: 'dynamic', accessor, bufferGroup: FILL_PATTERN_BUFFER_GROUP}
  ])
);

/** The props of `FillPatternExtension`'s cross-fade, besides `FillStyleExtension`'s. */
export type FillPatternFadeProps<DataT = any> = {
  /** The integer zoom of the images. Default: that of the view. */
  fillPatternZoom?: number | null;
  /** The image a view that zoomed in fades from; none turns the cross-fade off. */
  getFillPatternFadeIn?: string | ((object: DataT) => string) | null;
  /** The image a view that zoomed out fades from. */
  getFillPatternFadeOut?: string | ((object: DataT) => string) | null;
  /**
   * `[zoomIn, zoomOut, zoomInOffset, zoomOutOffset]`: each "from" image's size relative to the
   * pattern scale of `getFillPatternScale`, and its vertical offset, in its own repeats.
   */
  getFillPatternFadeTransform?:
    | readonly [number, number, number, number]
    | ((object: DataT) => readonly [number, number, number, number]);
  /**
   * `[position, size, scale, offset]`: the image (see `packPatternFrame`), its `getFillPatternScale`, and
   * its vertical `getFillPatternOffset`. A `packed` extension reads it.
   */
  getPackedFillPattern?: Accessor<DataT, readonly number[]>;
  /** The images of `getFillPatternFadeIn` and `getFillPatternFadeOut`. A `packed` extension reads it. */
  getPackedFillPatternFades?: Accessor<DataT, PackedPatternFades>;
  /** The fade duration in milliseconds, as MapLibre GL JS's `fadeDuration`. 0 fades at once. */
  fillPatternFadeDuration?: number;
  /** The clock the fade is measured on. Default: `performance.now`. */
  fillPatternFadeClock?: PatternFadeClock;
  /**
   * Whether the images are distance fields: the fill color draws the shape, whose edge is where
   * the alpha channel is 0.75. Use it with `fillPatternMask`.
   */
  fillPatternSdf?: boolean;
  /**
   * Gives a color in 0-1 at the zoom of each frame, which multiplies the pattern. It is for a paint
   * that changes with the zoom.
   */
  fillPatternTintAtZoom?: ((zoom: number) => number[]) | null;
};

/** The options of `FillPatternExtension`. */
export type FillPatternExtensionOptions = {
  /**
   * Whether the pattern takes three vertex attributes (default `false`), not six. The walls of an
   * extrusion have no room for more: WebGL 2 guarantees 16. The images are then those of
   * `getPackedFillPattern` and `getPackedFillPatternFades`.
   */
  packed?: boolean;
  /**
   * Whether the outline of a fill, a `FillOutlineLayer`, draws the pattern too (default `false`),
   * as in MapLibre GL JS for a fill without `fill-outline-color`.
   */
  outline?: boolean;
  /**
   * Whether to place the pattern on a globe by the point of the sphere at each pixel, not at each
   * vertex (default `false`): for polygons whose flat parts are far below the sphere, or near a pole.
   * An outline keeps the places at its vertices: on WebGPU, it has no free variable between the stages.
   */
  perPixel?: boolean;
};

/** The largest result of `getFrameMultiple`. */
const MAX_FRAME_MULTIPLE = 1024;

/**
 * How many common frames of `FillStyleExtension` have a whole number of each image in them. One frame has
 * that for the images with the pixel ratio of the drawn one. The other images have another size, and the
 * image that a fade starts from has half or two times its size. `null`: no number of frames has it.
 */
function getFrameMultiple(pixelRatios: number[]): number | null {
  const repeats = pixelRatios.flatMap(drawn => pixelRatios.map(ratio => ratio / drawn / 2));
  for (let multiple = 1; multiple <= MAX_FRAME_MULTIPLE; multiple++) {
    if (repeats.every(count => Math.abs(count * multiple - Math.round(count * multiple)) < 1e-6)) {
      return multiple;
    }
  }
  return null;
}

/**
 * `FillStyleExtension` with image patterns, on WebGL and WebGPU. On a globe, deck.gl places the
 * pattern by the Web Mercator position of each vertex. With `perPixel`, `globePatternCoordinatesPlugin`
 * places it by the position of each pixel. The pattern cross-fades between integer zooms with the
 * "from" images of `getFillPatternFadeIn` and `getFillPatternFadeOut`, as in MapLibre GL JS (see
 * `pattern-crossfade.ts`).
 */
export class FillPatternExtension extends FillStyleExtension {
  static extensionName = 'FillPatternExtension';
  static defaultProps: DefaultProps<
    FillStyleExtensionProps & FillPatternFadeProps & ZoomPaintExtensionProps
  > = {
    ...FillStyleExtension.defaultProps,
    getFillPatternFadeIn: {type: 'accessor', value: null},
    getFillPatternFadeOut: {type: 'accessor', value: null},
    getFillPatternFadeTransform: {type: 'accessor', value: [1, 1, 0, 0]},
    getPackedFillPattern: {type: 'accessor', value: [...NO_PATTERN_FRAME, 1, 0]},
    getPackedFillPatternFades: {type: 'accessor', value: NO_PATTERN_FADES},
    fillPatternZoom: null,
    fillPatternFadeDuration: DEFAULT_PATTERN_FADE_DURATION,
    fillPatternFadeClock: {type: 'function', value: defaultPatternFadeClock},
    fillPatternSdf: false,
    fillPatternTintAtZoom: {type: 'function', value: null, ignore: false, optional: true},
    zoomPaintGeneration: {type: 'object', value: null}
  };

  /** Whether the pattern takes three vertex attributes. */
  readonly packed: boolean;
  /** Whether the outline of a fill draws the pattern too. */
  readonly outline: boolean;
  /** Whether each pixel places the pattern on a globe. */
  readonly perPixel: boolean;

  constructor({packed = false, outline = false, perPixel = false}: FillPatternExtensionOptions = {}) {
    super({pattern: true});
    this.packed = packed;
    this.outline = outline;
    this.perPixel = perPixel;
    // Compared by `equals`, so that layers whose shaders differ have extensions that differ.
    Object.assign(this.opts, {packed, outline, perPixel});
  }

  /** `FillStyleExtension` leaves a layer of paths, which draws outlines, without the pattern. */
  isEnabled(layer: Layer<any>): boolean {
    return super.isEnabled(layer) || this.isPatternedOutline(layer);
  }

  /** Whether the layer is a fill's outline, which draws the pattern too. */
  private isPatternedOutline(layer: Layer): boolean {
    return this.outline && layer.getAttributeManager() !== null && 'pathTesselator' in layer.state;
  }

  /** Whether each pixel of this layer places the pattern. */
  private isPlacedPerPixel(layer: Layer): boolean {
    return this.perPixel && !this.isPatternedOutline(layer);
  }

  /** The uniforms that place the pattern at each pixel. */
  private getGlobeUniforms(layer: Layer<any>, params: any) {
    // The view of the pass: the cover of a terrain has a flat one.
    const {viewport} = getDrawView(layer, params);
    const [east, north] = getMercatorTranslate(getDrawTranslateOffset(layer, params), viewport.zoom);
    const frame = layer.state.commonFrame as [number, number] | null;
    return getGlobePatternUniforms(viewport, frame, [
      (east * MERCATOR_WORLD_SIZE) / (2 * Math.PI),
      (north * MERCATOR_WORLD_SIZE) / (2 * Math.PI)
    ]);
  }

  getShaders(this: Layer, extension: this): any {
    const shaders = super.getShaders.call(this, extension);
    if (!shaders) {
      return shaders;
    }
    const patternPlugins = ((shaders.plugins ?? []) as ShaderPlugin[]).map(getImagePatternPlugin);
    const plugins = isGLSLDevice(this)
      ? [fillFadeBasePlugin, ...patternPlugins, fillFadeModule]
      : [...patternPlugins, fillFadeWGSL, createPatternStagesPlugin(this)];
    if (extension.packed) {
      return {...shaders, plugins: [packedPatternPlugin, ...plugins.map(getPackedPatternPlugin)]};
    }
    if (extension.isPlacedPerPixel(this)) {
      return {...shaders, plugins: [...plugins.map(getGlobePatternPlugin), globePatternCoordinatesPlugin]};
    }
    if (!extension.isPatternedOutline(this)) {
      return {...shaders, plugins};
    }
    return {
      ...shaders,
      plugins: [
        ...plugins.map(omitCoordinates),
        outlineCoordinatesPlugin,
        outlineFadeCoordinatesPlugin
      ]
    };
  }

  initializeState(this: Layer, context: LayerContext, extension: this): void {
    super.initializeState.call(this as any, context, extension);
    if (!extension.isEnabled(this)) {
      return;
    }
    const attributeManager = this.getAttributeManager()!;
    attributeManager.remove([BACKGROUND_COLOR_ATTRIBUTE]);
    if (extension.packed) {
      attributeManager.remove(UNPACKED_ATTRIBUTES);
      attributeManager.add(PACKED_ATTRIBUTES);
      return;
    }
    if (!isGLSLDevice(this)) {
      groupPatternAttributes(attributeManager);
    }
    const getPatternFrame = extension.getPatternFrame.bind(this as any);
    attributeManager.add({
      fillPatternFadeInFrames: {
        size: 4,
        stepMode: 'dynamic',
        bufferGroup: 'fillFade',
        accessor: 'getFillPatternFadeIn',
        transform: getPatternFrame
      },
      fillPatternFadeOutFrames: {
        size: 4,
        stepMode: 'dynamic',
        bufferGroup: 'fillFade',
        accessor: 'getFillPatternFadeOut',
        transform: getPatternFrame
      },
      fillPatternFadeTransforms: {
        size: 4,
        stepMode: 'dynamic',
        bufferGroup: 'fillFade',
        accessor: 'getFillPatternFadeTransform',
        defaultValue: [1, 1, 0, 0]
      }
    });
  }

  updateState(this: Layer, params: UpdateParameters<Layer>, extension: this): void {
    super.updateState.call(this as any, params, extension);
    const {props, oldProps} = params as any;
    if (
      extension.isEnabled(this) &&
      props.fillPatternMapping &&
      props.fillPatternMapping !== oldProps.fillPatternMapping
    ) {
      for (const accessor of extension.packed
        ? ['getPackedFillPattern', 'getPackedFillPatternFades']
        : ['getFillPatternFadeIn', 'getFillPatternFadeOut']) {
        this.getAttributeManager()!.invalidate(accessor);
      }
    }
  }

  /**
   * The size that the origin is reduced by. The cross-fade's "from" images are twice or half the
   * "to" image's size, so the size is doubled: a multiple of both. deck.gl gives the size for
   * images with the pixel ratio of the "to" image. An image with another ratio has another size.
   */
  getCommonFrame(props: any): [number, number] | null {
    const frame = super.getCommonFrame(props);
    if (!frame) {
      return null;
    }
    const images: {pixelRatio?: number}[] = Object.values(props.fillPatternMapping);
    const multiple = getFrameMultiple([...new Set(images.map(({pixelRatio = 1}) => pixelRatio))]);
    return multiple === null ? null : [frame[0] * multiple, frame[1] * multiple];
  }

  // `Layer<any>`: TypeScript 5.9 does not let a method ask for more props than its base.
  draw(this: Layer<any>, params: any, extension: this): void {
    super.draw.call(this, params, extension);
    if (!extension.isEnabled(this)) {
      return;
    }
    const props: FillPatternFadeProps & ZoomPaintExtensionProps = this.props;
    const now = (props.fillPatternFadeClock || defaultPatternFadeClock)();
    const {zoom, ...crossfade} = getViewCrossfade(
      this,
      params,
      now,
      props.fillPatternFadeDuration
    );
    const patternZoom = props.fillPatternZoom ?? Math.floor(zoom);
    const {fromScale, share} = getLayerFade(zoom, patternZoom, crossfade);
    const hasFade = Boolean(props.getFillPatternFadeIn);
    // Added to the uniforms that `FillStyleExtension` has just set.
    const added = {
      fadeFromScale: fromScale,
      fadeShare: hasFade ? share : 1,
      patternSdf: Boolean(props.fillPatternSdf),
      patternTint: props.fillPatternTintAtZoom?.(getLayerPaintZoom(this, params)[0]) ?? NO_TINT,
      ...(extension.isPlacedPerPixel(this) && extension.getGlobeUniforms(this, params))
    };
    this.setShaderModuleProps({fill: {added}} as any);
    if (hasFade && isFadeRunning(crossfade)) {
      requestFadeFrame(this, params);
    }
  }
}
