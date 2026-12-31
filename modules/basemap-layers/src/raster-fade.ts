// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {LayerExtension} from '@deck.gl/core';
import type {
  FilterContext,
  Layer,
  LayerProps,
  LayersList,
  UpdateParameters,
  Viewport
} from '@deck.gl/core';
import {_Tile2DLayer as Tile2DLayer} from '@deck.gl/geo-layers';
import type {BitmapLayerProps} from '@deck.gl/layers';
import type {Tile2D, Tileset2D} from '@loaders.gl/tiles/tileset-2d';
import type {ShaderPlugin} from '@luma.gl/shaders';
import {type Device, type SamplerProps, Texture} from '@luma.gl/core';
import {createShaderInjectionPlugin} from './shader-injection-plugin';
import {isGlobeViewport} from './is-globe-viewport';
import type {LayerBlendMode} from './layer-blend';
import {
  createLayerBlending,
  createLayerOpacityLayer,
  isDrawnAsWhole,
  isDrawnWithLayerOpacity,
  type LayerBlending,
  LayerOpacityLayer
} from './layer-opacity-layer';
import {isLayerDrawnIn} from './layer-visibility';
import {RasterTileBitmapLayer} from './projected-bitmap-layer';
import {basemapTilesetAdapter} from './projected-tileset';
import {isProjectedViewport} from './projected-viewport';
import type {RasterColorAdjustments} from './raster-color-extension';
import {type RasterFade, RasterTileRefinement} from './raster-tile-refinement';
import {getDrawView} from './terrain-cover';
import {getTerrainFilterContext} from './terrain-culling';
import {getLayerPaintZoom} from './zoom-paint-extension';

/** Returns the current time in milliseconds. `raster-fade-duration` is measured on this clock. */
export type RasterFadeClock = () => number;

/** The default clock: `performance.now`. */
export const defaultRasterFadeClock: RasterFadeClock = () => performance.now();

/** How a tile is drawn at one moment of its fade. */
export type RasterFadeValues = {
  /** The factor of the tile's alpha. */
  opacity: number;
  /** The share of the parent's color in the tile's color, 0 to 1. */
  mix: number;
};

/**
 * How a tile is drawn at a time, as MapLibre GL JS computes it in `draw_raster`. A tile with a parent
 * stays opaque and mixes with the image of the parent (`getCrossFadeValues`): the share of the parent
 * goes from 1 to 0, and from 0 to 1 for a tile that departs. A tile without one fades in from
 * transparent (`getSelfFadeValues`). With a duration of 0, the fade is at its end.
 */
export function getRasterFadeValues(fade: RasterFade, time: number): RasterFadeValues {
  const {start, duration, parent, isDeparting} = fade;
  const progress = duration > 0 ? Math.min(1, Math.max(0, (time - start) / duration)) : 1;
  if (!parent) {
    return {opacity: progress, mix: 0};
  }
  return {opacity: 1, mix: isDeparting ? progress : 1 - progress};
}

const rasterFadePlugin = createShaderInjectionPlugin({
  name: 'rasterFade',
  fs: /* glsl */ `\
uniform sampler2D rasterFadeParentTexture;

// Without highp, an integer in a fragment shader can have 16 bits.
layout(std140) uniform rasterFadeUniforms {
  vec2 parentTopLeft;
  float parentScale;
  float parentMix;
  highp uvec2 coveredCells;
  float opacity;
} rasterFade;

// Whether the view draws a tile of a higher zoom level at a point of the image.
bool rasterFade_isPointCovered(vec2 uv) {
  ivec2 cell = clamp(ivec2(floor(uv * 8.0)), 0, 7);
  highp uint rows = cell.y < 4 ? rasterFade.coveredCells.x : rasterFade.coveredCells.y;
  return ((rows >> uint(cell.x + 8 * (cell.y % 4))) & 1u) == 1u;
}

// Also at the corners of an area around the point.
bool rasterFade_isCovered(vec2 uv, vec2 margin) {
  vec2 mirrored = vec2(margin.x, -margin.y);
  return rasterFade_isPointCovered(uv - margin) && rasterFade_isPointCovered(uv + margin) &&
    rasterFade_isPointCovered(uv - mirrored) && rasterFade_isPointCovered(uv + mirrored);
}
`,
  uniformTypes: {
    parentTopLeft: 'vec2<f32>',
    parentScale: 'f32',
    parentMix: 'f32',
    coveredCells: 'vec2<u32>',
    opacity: 'f32'
  },
  inject: {
    // Before other color filters, such as `RasterColorExtension`'s adjustments: MapLibre mixes
    // the two images, then adjusts the mixed color. `BitmapLayer` has drawn the tile's color with
    // the layer's opacity in its alpha.
    'fs:DECKGL_FILTER_COLOR': {
      order: -1,
      injection: /* glsl */ `
  if (rasterFade.parentMix > 0.0) {
    vec4 rasterFade_parent = texture(
      rasterFadeParentTexture,
      rasterFade.parentTopLeft + geometry.uv * rasterFade.parentScale
    );
    color = mix(color, vec4(rasterFade_parent.rgb, rasterFade_parent.a * layer.opacity), rasterFade.parentMix);
  }
  color.a *= rasterFade.opacity;
  if (rasterFade.coveredCells != uvec2(0u)) {
    // The edge of the other tile can cross a pixel. An opaque tile fills the rest of that pixel.
    vec2 rasterFade_margin = 0.5 * fwidth(geometry.uv);
    if (rasterFade_isCovered(geometry.uv, color.a < 1.0 ? vec2(0.0) : rasterFade_margin)) discard;
  }
`
    }
  }
});

const rasterFadeWGSL: ShaderPlugin = {
  ...rasterFadePlugin,
  module: {
    ...rasterFadePlugin.module,
    name: 'rasterFade',
    source: /* wgsl */ `
struct RasterFadeUniforms {
  parentTopLeft: vec2<f32>,
  parentScale: f32,
  parentMix: f32,
  coveredCells: vec2<u32>,
  opacity: f32,
};
@group(0) @binding(auto) var<uniform> rasterFade: RasterFadeUniforms;
@group(0) @binding(auto) var rasterFadeParentTexture: texture_2d<f32>;
@group(0) @binding(auto) var rasterFadeParentTextureSampler: sampler;

// The GLSL functions above, in WGSL.
fn rasterFade_isPointCovered(uv: vec2<f32>) -> bool {
  let cell = clamp(vec2<i32>(floor(uv * 8.0)), vec2<i32>(0), vec2<i32>(7));
  let rows = select(rasterFade.coveredCells.y, rasterFade.coveredCells.x, cell.y < 4);
  return ((rows >> u32(cell.x + 8 * (cell.y % 4))) & 1u) == 1u;
}

fn rasterFade_isCovered(uv: vec2<f32>, margin: vec2<f32>) -> bool {
  let mirrored = vec2<f32>(margin.x, -margin.y);
  return rasterFade_isPointCovered(uv - margin) && rasterFade_isPointCovered(uv + margin) &&
    rasterFade_isPointCovered(uv - mirrored) && rasterFade_isPointCovered(uv + mirrored);
}
`
  },
  injections: [{
    stage: 'fragment',
    target: 'DECKGL_FILTER_COLOR',
    order: -1,
    wgsl: /* wgsl */ `
  if (rasterFade.parentMix > 0.0) {
    let parentColor = textureSample(
      rasterFadeParentTexture, rasterFadeParentTextureSampler,
      rasterFade.parentTopLeft + geometry.uv * rasterFade.parentScale
    );
    *color = mix(*color, vec4<f32>(parentColor.rgb, parentColor.a * layer.opacity), rasterFade.parentMix);
  }
  (*color).a *= rasterFade.opacity;
  if (any(rasterFade.coveredCells != vec2<u32>(0u))) {
    let rasterFade_margin = 0.5 * fwidth(geometry.uv);
    if (rasterFade_isCovered(geometry.uv, select(rasterFade_margin, vec2<f32>(0.0), (*color).a < 1.0))) {
      discard;
    }
  }
`
  }]
};

/** Gives `raster-opacity`, 0 to 1, at the zoom of a frame. */
export type GetRasterOpacity = (zoom: number) => number;

/** How the views of a deck draw the tiles of a raster layer. The sublayers of its tiles share it. */
export type RasterTileViews = {
  /** The tiles and the fades of each view, by the id of the view. */
  readonly refinements: ReadonlyMap<string, RasterTileRefinement>;
  /** Returns the texture that the layer of a tile made from its image, or null if it has none now. */
  getTexture: (tile: Tile2D) => Texture | null;
};

/** The props that `RasterFadeExtension` adds to a `BitmapLayer`. */
export type RasterFadeExtensionProps = {
  /** The clock of the fade. */
  rasterFadeClock?: RasterFadeClock;
  /** The views of the tile; `null` draws the tile without a fade. */
  rasterTileViews?: RasterTileViews | null;
  /** Gives an opacity, 0 to 1, at the zoom of each frame, which multiplies that of the layer. */
  getRasterOpacity?: GetRasterOpacity | null;
  /** The zoom of the paint for a view in another zoom step (see `getZoomPaintZoom`). */
  zoomPaintGeneration?: {zoom: number} | null;
  /** Whether the tile has the anisotropic filter only in a pitched view (see `setPitchedFilter`). */
  hasPitchedFilter?: boolean;
};

/** The last fade that `RasterFadeExtension` drew on a layer in a view. */
type DrawnRasterFade = {fade: RasterFade | null; isFinished: boolean};

/** The state that `RasterFadeExtension` adds to a layer. */
type RasterFadeState = {
  drawnRasterFades?: Map<string, DrawnRasterFade>;
  /** Whether the last draw set the opacity of the layer to that of `getRasterOpacity`. */
  hasPaintOpacity?: boolean;
};

/**
 * Draws a raster tile's `BitmapLayer` during a change of its zoom level, as MapLibre GL JS does. The
 * tile mixes with its part of the image of another tile (`RasterFade.parent`), or fades in from
 * transparent. It uses the texture of the other tile. The fade is read from the view and the clock at
 * each draw, and the layer redraws until it ends: the views of a deck share the layer, and a tile can
 * fade in one view only. Both shaders mix the images before the raster color adjustments.
 *
 * The tile is not drawn where the view draws a tile of a higher zoom level. MapLibre GL JS uses the
 * stencil buffer for this. So each pixel shows one tile, also of a translucent layer or image.
 */
export class RasterFadeExtension extends LayerExtension {
  static extensionName = 'RasterFadeExtension';
  static defaultProps = {
    rasterFadeClock: {type: 'function', value: defaultRasterFadeClock},
    rasterTileViews: {type: 'object', value: null},
    getRasterOpacity: {type: 'function', value: null, ignore: false, optional: true},
    zoomPaintGeneration: {type: 'object', value: null, compare: 1},
    hasPitchedFilter: false
  };

  getShaders(this: Layer<RasterFadeExtensionProps>) {
    return {plugins: [this.context.device.type === 'webgpu' ? rasterFadeWGSL : rasterFadePlugin]};
  }

  draw(
    this: Layer<RasterFadeExtensionProps & {image?: unknown; tile?: Tile2D}>,
    options: Parameters<typeof getLayerPaintZoom>[1]
  ) {
    const {rasterTileViews, tile, getRasterOpacity, image, hasPitchedFilter} = this.props;
    const state = this.state as RasterFadeState;
    if (getRasterOpacity || state.hasPaintOpacity) {
      // The shader draws with `opacity ** (1 / 2.2)`, before it adds a `transparentColor`.
      const paintOpacity = getRasterOpacity?.(getLayerPaintZoom(this, options)[0]) ?? 1;
      this.setShaderModuleProps({layer: {opacity: this.props.opacity * paintOpacity ** 2.2}});
      state.hasPaintOpacity = Boolean(getRasterOpacity);
    }
    const viewId = this.context.viewport.id;
    const refinement = rasterTileViews?.refinements.get(viewId);
    const fade = (tile && refinement?.getFade(tile)) ?? null;
    const time = (this.props.rasterFadeClock || defaultRasterFadeClock)();
    const values = fade ? getRasterFadeValues(fade, time) : {opacity: 1, mix: 0};
    const parentTexture = fade?.parent ? rasterTileViews!.getTexture(fade.parent.tile) : null;
    if (hasPitchedFilter) {
      const {viewport} = getDrawView(this, options);
      for (const texture of [image, parentTexture]) {
        // A texture that the application made keeps its filters.
        if (texture instanceof Texture && !isTileContent(texture, [tile, fade?.parent?.tile])) {
          setPitchedFilter(texture, viewport);
        }
      }
    }
    this.setShaderModuleProps({
      rasterFade: {
        parentTopLeft: fade?.parent?.topLeft ?? [0, 0],
        parentScale: fade?.parent?.scale ?? 1,
        // If the other tile left the cache, the tile shows its own image.
        parentMix: parentTexture ? values.mix : 0,
        coveredCells: (tile && refinement?.getCoveredCells(tile)) ?? [0, 0],
        opacity: values.opacity,
        // Without a parent, the tile's own texture is bound, and not sampled.
        rasterFadeParentTexture: parentTexture ?? (image as Texture)
      }
    } as any);
    const isFinished = !fade || time - fade.start >= fade.duration;
    state.drawnRasterFades ??= new Map();
    state.drawnRasterFades.set(viewId, {fade, isFinished});
    for (const id of state.drawnRasterFades.keys()) {
      // The view left the deck.
      if (id !== viewId && !rasterTileViews?.refinements.has(id)) {
        state.drawnRasterFades.delete(id);
      }
    }
    if (!isFinished) {
      this.setNeedsRedraw();
    } else if (fade?.parent) {
      // The tile layer lets go of the parent, and does not draw a tile that faded out.
      this.parent?.setNeedsUpdate();
    }
  }
}

/** Whether a layer has drawn the end of `fade` in a view, or without a fade, has not drawn another one. */
function hasDrawnFade(layer: Layer, viewId: string, fade: RasterFade | null): boolean {
  const drawn = (layer.state as RasterFadeState | undefined)?.drawnRasterFades?.get(viewId);
  return drawn ? drawn.isFinished && (!fade || drawn.fade === fade) : !fade;
}

/** Whether a raster tile has not drawn the end of its fade in the current view. Only a draw continues the fade. */
export function isRasterTileFading(layer: Layer): boolean {
  const {rasterTileViews, tile} = layer.props as RasterFadeExtensionProps & {tile?: Tile2D};
  const viewId = layer.context.viewport.id;
  const fade = tile && rasterTileViews?.refinements.get(viewId)?.getFade(tile);
  return !hasDrawnFade(layer, viewId, fade ?? null);
}

/** The props of a `RasterFadeTileLayer`. */
export type RasterFadeTileLayerProps = {
  /**
   * A hidden layer selects no tiles, but keeps its tileset, its cache and its tile sublayers. A style
   * layer outside its `minzoom`/`maxzoom` is hidden, not removed: a removed tile layer loses its
   * tileset, and loads and builds all its tiles again when the zoom comes back.
   */
  hidden?: boolean;
  /** `raster-fade-duration`, in milliseconds. 0 draws tiles at once. */
  rasterFadeDuration?: number;
  /** The clock the fade is measured on. Default: `performance.now`. */
  rasterFadeClock?: RasterFadeClock;
  /** The filters of the tiles' textures. The layer adds an anisotropic filter to them. */
  textureParameters?: BitmapLayerProps['textureParameters'];
  /** Gives `raster-opacity` at the zoom of each frame. `opacity` is then not that of the paint. */
  getRasterOpacity?: GetRasterOpacity | null;
  /** The zoom of the paint for a view in another zoom step (see `getZoomPaintZoom`). */
  zoomPaintGeneration?: {zoom: number} | null;
  /** The function of `RasterColorExtension`, if the layer has this extension. */
  getRasterColorAdjustments?: ((zoom: number) => RasterColorAdjustments) | null;
  /** `raster-layer-blend`: how the tiles, drawn as one image, blend with the map below them. */
  layerBlendMode?: LayerBlendMode;
};

/** The tiles in the cache for each selected tile, as in a deck.gl `TileLayer`. */
const CACHE_SCALE = 5;

/**
 * The anisotropic filter of the raster tiles: without it, a tile that is far away on a pitched map
 * is blurred. MapLibre GL JS uses the filter at a pitch of more than 20 degrees. On a flat map
 * without a pitch, the filter changes almost no pixel, so the tiles have it at each pitch, and no
 * texture changes while the pitch does. WebGL and WebGPU lower the anisotropy to the limit of the
 * device. The linear filter between mipmaps also replaces the one that deck.gl sets for a
 * compressed image, which WebGPU does not permit here.
 */
const ANISOTROPIC_FILTER = {mipmapFilter: 'linear', maxAnisotropy: 16} as const;

/** Whether a texture is the data of a tile, and not a texture that deck.gl made from the data. */
function isTileContent(texture: Texture, tiles: (Tile2D | undefined)[]): boolean {
  return tiles.some(tile => tile?.content === texture);
}

/** The pitch in degrees above which MapLibre GL JS uses an anisotropic filter. */
const MIN_ANISOTROPIC_PITCH = 20;

/**
 * Sets the filter of a tile that magnifies with the nearest texel, for a draw in a view on WebGL. With an
 * anisotropic filter, some drivers magnify such a texture with the linear filter. So the tile has this
 * filter only at the pitches at which MapLibre GL JS uses it. The texture stays the same.
 */
function setPitchedFilter(texture: Texture, viewport: Viewport): void {
  const {pitch = 0} = viewport as {pitch?: number};
  const maxAnisotropy = pitch > MIN_ANISOTROPIC_PITCH ? ANISOTROPIC_FILTER.maxAnisotropy : 1;
  const {props} = texture.sampler;
  if ((props.maxAnisotropy ?? 1) !== maxAnisotropy) {
    texture.setSampler({...props, maxAnisotropy});
  }
}

/**
 * Whether a tile has the anisotropic filter in a pitched view only. WebGPU makes no sampler with this
 * filter and the nearest texel. An application that sets `maxAnisotropy` keeps its value.
 */
function needsPitchedFilter(device: Device, textureParameters?: SamplerProps | null): boolean {
  const {magFilter, maxAnisotropy} = textureParameters ?? {};
  return (
    device.type === 'webgl' &&
    magFilter === 'nearest' &&
    maxAnisotropy === undefined &&
    canFilterAnisotropically(device, {...textureParameters, magFilter: 'linear'})
  );
}

/**
 * Whether a device draws an anisotropic filter with some texture parameters. With a filter that is not
 * linear, WebGPU makes no sampler, and some WebGL drivers use the linear filter in its place at each pitch.
 */
function canFilterAnisotropically(device: Device, textureParameters?: SamplerProps | null): boolean {
  const {minFilter, magFilter, mipmapFilter} = {
    minFilter: 'linear',
    magFilter: 'linear',
    mipmapFilter: 'linear',
    ...textureParameters
  };
  return (
    [minFilter, magFilter, mipmapFilter].every(filter => filter === 'linear') &&
    (device.type === 'webgpu' || device.features.has('texture-filterable-anisotropic-webgl'))
  );
}

/** The sublayer props of a tile that do not come from `renderSubLayers`. */
type TileSubLayerProps = Pick<LayerProps, 'opacity'> &
  Required<Pick<RasterFadeTileLayerProps, 'getRasterColorAdjustments' | 'zoomPaintGeneration'>> &
  Required<Pick<RasterFadeExtensionProps, 'getRasterOpacity' | 'rasterTileViews'>>;

/** The props whose change keeps the tile sublayers (see `RasterFadeTileLayer.updateState`). */
const TILE_KEEPING_PROPS = new Set([
  'opacity',
  'getRasterOpacity',
  'getRasterColorAdjustments',
  'zoomPaintGeneration',
  'hidden',
  'rasterFadeDuration',
  'layerBlendMode',
  'updateTriggers'
]);

/**
 * Whether two prop sets differ only in `keys`. Functions are skipped, as deck.gl does not
 * compare them unless a prop type asks for it, and so is `updateTriggers`, which deck.gl compares
 * itself (`changeFlags.updateTriggersChanged`). Plain objects and arrays, such as `parameters`,
 * are made again at each render with the same values, so they are compared by value.
 */
function hasOnlyChangesIn(
  props: Record<string, unknown>,
  oldProps: Record<string, unknown>,
  keys: ReadonlySet<string>
): boolean {
  for (const key of new Set([...Object.keys(props), ...Object.keys(oldProps)])) {
    if (keys.has(key)) {
      continue;
    }
    const value = props[key];
    const oldValue = oldProps[key];
    if (value === oldValue || typeof value === 'function') {
      continue;
    }
    if (!isPlainValue(value) || !isPlainValue(oldValue) || JSON.stringify(value) !== JSON.stringify(oldValue)) {
      return false;
    }
  }
  return true;
}

/** A plain object or array, which `JSON.stringify` compares by value. */
function isPlainValue(value: unknown): boolean {
  if (Array.isArray(value)) {
    return true;
  }
  if (!value || typeof value !== 'object') {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** Whether deck.gl draws a layer on a terrain. An application can have its own copy of the extension. */
export function isOnTerrain(layer: Layer): boolean {
  return layer.props.extensions.some(
    extension =>
      (extension.constructor as typeof LayerExtension).extensionName === 'TerrainExtension'
  );
}

/**
 * A deck.gl `_Tile2DLayer` of raster tiles that change into each other when the zoom changes, over
 * `rasterFadeDuration`. The views of a deck share the tiles, and each view has its own selection and
 * its own fades: a `RasterTileRefinement` selects the tiles of a view and their fades, and not the
 * `refinementStrategy` prop. `renderSubLayers` adds `RasterFadeExtension` to the tiles' layers. The
 * layer is loaded once its fades have been drawn to their end, as MapLibre GL JS is idle only then. As
 * in MapLibre GL JS, tiles do not fade on a terrain.
 */
export class RasterFadeTileLayer<DataT = any, ExtraPropsT extends {} = {}> extends Tile2DLayer<
  DataT,
  ExtraPropsT & RasterFadeTileLayerProps
> {
  static layerName = 'RasterFadeTileLayer';
  static defaultProps = {
    ...Tile2DLayer.defaultProps,
    adapter: {type: 'object', value: basemapTilesetAdapter},
    hidden: false,
    rasterFadeDuration: 0,
    layerBlendMode: 'normal',
    rasterFadeClock: {type: 'function', value: defaultRasterFadeClock},
    getRasterOpacity: {type: 'function', value: null, ignore: false, optional: true},
    zoomPaintGeneration: {type: 'object', value: null, compare: 1}
  };

  declare state: Tile2DLayer<DataT>['state'] & {
    /** The tiles and the fades of each view, by the id of the view. */
    refinements: Map<string, RasterTileRefinement>;
    /** The tileset of the tiles in `refinements`. */
    refinedTileset: Tileset2D<DataT, any> | null;
    /** Stands for `refinements` among the consumers of the tileset, which keeps their tiles. */
    refinementConsumer: symbol;
    /** `refinements` for the sublayers. The object does not change. */
    rasterTileViews: RasterTileViews;
    /** Whether the deck has a map and a globe. The tiles' sublayers were made for this. */
    isOnMapAndGlobe: boolean;
    /** The zoom of the paint, for the sublayers. */
    zoomPaintGeneration: {zoom: number} | null;
    /** The most tiles in the cache, or null before the first selection. */
    cacheSize: number | null;
    /** How the tiles draw as a whole, or null with the blend mode `normal`. */
    layerBlending: LayerBlending | null;
    /** The layer last rendered that draws the tiles as a whole. */
    layerOpacityLayer?: LayerOpacityLayer;
  };

  initializeState(): void {
    super.initializeState();
    const {state} = this;
    const refinements = new Map<string, RasterTileRefinement>();
    Object.assign(state, {
      refinements,
      refinedTileset: null,
      refinementConsumer: Symbol('raster-tile-refinement'),
      rasterTileViews: {
        refinements,
        getTexture: (tile: Tile2D) => {
          const image = (state.tileLayers.get(tile.id)?.[0]?.props as {image?: unknown} | undefined)?.image;
          return image instanceof Texture && !image.destroyed ? image : null;
        }
      },
      isOnMapAndGlobe: false,
      zoomPaintGeneration: null,
      cacheSize: null,
      layerBlending: null
    });
  }

  _getTilesetOptions() {
    const {hidden, maxCacheSize, visibleMinZoom} = this.props;
    const cacheSize = maxCacheSize ?? this.state?.cacheSize;
    return {
      ...super._getTilesetOptions(),
      ...(cacheSize ? {maxCacheSize: cacheSize} : {}),
      // No view has this zoom.
      visibleMinZoom: hidden ? Infinity : visibleMinZoom
    };
  }

  /** Adds the anisotropic filter to the textures of the tiles, where the device permits it. */
  getSubLayerProps(sublayerProps?: any): any {
    const props = super.getSubLayerProps(sublayerProps);
    // `_subLayerProps` of a tile can have `null`, for the filters of deck.gl.
    const {textureParameters = this.props.textureParameters} = props;
    const {device} = this.context;
    if (needsPitchedFilter(device, textureParameters)) {
      return {...props, hasPitchedFilter: true};
    }
    return canFilterAnisotropically(device, textureParameters)
      ? {...props, textureParameters: {...ANISOTROPIC_FILTER, ...textureParameters}}
      : props;
  }

  /**
   * A change of `opacity`, `getRasterOpacity` or `hidden` alone keeps the tiles' sublayers:
   * `getSubLayerPropsByTile` gives them the new paint, and `hidden` acts on the tile selection only.
   * A transition of the paint changes it at each frame, and deck.gl's `_Tile2DLayer` makes every tile's
   * sublayers again on any prop change: a `ProjectedBitmapLayer` then builds its mesh again, on the
   * main thread, for each tile at each frame.
   */
  updateState(params: UpdateParameters<this>): void {
    const {props, oldProps, changeFlags} = params;
    const layerBlendMode = props.layerBlendMode!;
    if ((this.state.layerBlending?.getBlendMode(0) ?? 'normal') !== layerBlendMode) {
      this.state.layerBlending = layerBlendMode === 'normal' ? null : createLayerBlending(layerBlendMode);
    }
    const isOnMapAndGlobe = this.isOnMapAndGlobe();
    if (isOnMapAndGlobe !== this.state.isOnMapAndGlobe) {
      this.state.isOnMapAndGlobe = isOnMapAndGlobe;
      this.state.tileLayers.clear();
    }
    if (
      changeFlags.propsChanged &&
      !changeFlags.dataChanged &&
      !changeFlags.updateTriggersChanged &&
      hasOnlyChangesIn(props as Record<string, unknown>, oldProps as Record<string, unknown>, TILE_KEEPING_PROPS)
    ) {
      if (props.hidden !== oldProps.hidden) {
        // The tileset takes the new option first, so that this update selects the tiles with it.
        // The tile sublayers are kept.
        this.state.tileset?.setOptions(this._getTilesetOptions(), {replace: true});
      }
      super.updateState({
        ...params,
        changeFlags: {...changeFlags, propsChanged: false, propsOrDataChanged: false}
      });
    } else {
      super.updateState(params);
    }
    this.updateRefinements();
  }

  /** Finds the tiles and the fades of each view from the tiles that the view selected. */
  private updateRefinements(): void {
    const {tileset, tilesetViews, refinements, refinementConsumer} = this.state;
    if (!tileset) {
      return;
    }
    if (tileset !== this.state.refinedTileset) {
      refinements.clear();
      tileset.attachConsumer(refinementConsumer);
      this.state.refinedTileset = tileset;
    }
    for (const viewId of refinements.keys()) {
      if (!tilesetViews.has(viewId)) {
        refinements.delete(viewId);
      }
    }
    const duration = isOnTerrain(this) ? 0 : this.props.rasterFadeDuration!;
    let hasChanged = false;
    for (const [viewId, view] of tilesetViews) {
      const refinement = refinements.get(viewId) ?? new RasterTileRefinement();
      refinements.set(viewId, refinement);
      refinement.duration = duration;
      refinement.clock = this.props.rasterFadeClock!;
      hasChanged = refinement.update(tileset.tiles, view.selectedTiles ?? []) || hasChanged;
    }
    this.updateCacheSize(tileset);
    // deck.gl keeps the tiles that its own refinement draws. A tile that fades out is not one of them.
    const usedTiles = [...refinements.values()].flatMap(refinement => refinement.getUsedTiles());
    tileset.updateConsumer(refinementConsumer, [], usedTiles);
    if (hasChanged) {
      this.setNeedsRedraw();
    }
  }

  /** The limit of the cache depends on the size of the views. A loaders.gl `Tileset2D` has a fixed one. */
  private updateCacheSize(tileset: Tileset2D<DataT, any>): void {
    const cacheSize = CACHE_SCALE * tileset.selectedTiles.length;
    if (cacheSize && cacheSize !== this.state.cacheSize && !this.props.maxCacheSize) {
      this.state.cacheSize = cacheSize;
      tileset.setOptions({maxCacheSize: cacheSize});
    }
  }

  /** Adds the layer that draws the tiles as a whole, if the layer has a blend mode. */
  renderLayers(): Layer | null | LayersList {
    const layers = super.renderLayers();
    const {layerBlending, layerOpacityLayer} = this.state;
    const tiles = layerBlending
      ? (([layers] as unknown[]).flat(Infinity).filter(Boolean) as Layer[]).filter(isDrawnAsWhole)
      : [];
    this.state.layerOpacityLayer =
      layerBlending && tiles.length > 0
        ? createLayerOpacityLayer(this, tiles, layerBlending, 0, layerOpacityLayer)
        : undefined;
    return this.state.layerOpacityLayer ? [layers, this.state.layerOpacityLayer] : layers;
  }

  /** A map and a globe need a mesh for both, and the far side of the globe must not draw. */
  renderSubLayers(props: Parameters<Tile2DLayer<DataT>['renderSubLayers']>[0]): LayersList | Layer | null {
    const layer = super.renderSubLayers(props as any);
    return this.state.isOnMapAndGlobe && layer instanceof RasterTileBitmapLayer
      ? layer.clone({isOnMapAndGlobe: true, parameters: {...layer.props.parameters, cullMode: 'back'}})
      : layer;
  }

  private isOnMapAndGlobe(): boolean {
    const viewports = this.getViewports();
    return (
      viewports.some(isGlobeViewport) &&
      !viewports.every(isGlobeViewport) &&
      // The positions of a mesh in a projected view are correct in that view only.
      !viewports.some(isProjectedViewport)
    );
  }

  /** Whether a view draws a tile, by its `RasterTileRefinement`. */
  filterSubLayer(context: FilterContext): boolean {
    const {layer, viewport} = context;
    const {layerBlending} = this.state;
    if (layerBlending && !isDrawnWithLayerOpacity(context, layerBlending, 0)) {
      return false;
    }
    if (layer instanceof LayerOpacityLayer) {
      return true;
    }
    const {tile} = layer.props as {tile?: Tile2D};
    if (!tile || !this.state.refinements.get(viewport.id)?.isTileVisible(tile)) {
      return false;
    }
    const {cullRect} = getTerrainFilterContext(context);
    // A screen corner can lie outside the projection of a projected view.
    if (!cullRect || isProjectedViewport(viewport)) {
      return true;
    }
    // For a pick, deck.gl culls a tile by its box, but only a tile that its own refinement draws.
    return (
      super.filterSubLayer({...context, cullRect}) ||
      !super.filterSubLayer({...context, cullRect: undefined})
    );
  }

  /**
   * The views of the tile and the layer's paint. The tile sublayers keep the paint that they were
   * built with, as `updateState` does not build them again for a new paint.
   */
  getSubLayerPropsByTile(): Partial<LayerProps> & TileSubLayerProps {
    const {
      opacity,
      getRasterOpacity = null,
      getRasterColorAdjustments = null,
      zoomPaintGeneration = null
    } = this.props;
    // The same object while the zoom is equal: deck.gl clones the tile's layers for another one.
    if (this.state.zoomPaintGeneration?.zoom !== zoomPaintGeneration?.zoom) {
      this.state.zoomPaintGeneration = zoomPaintGeneration;
    }
    return {
      opacity,
      getRasterOpacity,
      getRasterColorAdjustments,
      zoomPaintGeneration: this.state.zoomPaintGeneration,
      rasterTileViews: this.state.rasterTileViews
    };
  }

  /**
   * Whether the selected tiles are loaded and all fades have been drawn to their end. In a view that
   * does not draw the layer, no fade is drawn.
   */
  get isLoaded(): boolean {
    return super.isLoaded && this.getDrawnViewports().every(({id}) => this.areFadesFinished(id));
  }

  private getViewports(): Viewport[] {
    const {deck, viewport} = this.context;
    return deck?.getViewports() ?? [viewport];
  }

  /** The views in which deck.gl draws the layer. */
  private getDrawnViewports(): Viewport[] {
    return this.getViewports().filter(view => isLayerDrawnIn(this, view));
  }

  /** Whether the last draw of each tile of a view shows the end of its fade. */
  private areFadesFinished(viewId: string): boolean {
    const {refinements, tileLayers} = this.state;
    const refinement = refinements.get(viewId);
    return [...(refinement?.getVisibleTiles() ?? [])].every(tile => {
      const fade = refinement!.getFade(tile);
      return (tileLayers.get(tile.id) ?? []).every(layer => hasDrawnFade(layer, viewId, fade));
    });
  }
}
