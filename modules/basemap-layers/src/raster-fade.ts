// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {LayerExtension} from '@deck.gl/core';
import type {Layer, LayerProps, UpdateParameters} from '@deck.gl/core';
import type {_Tile2DHeader as Tile2DHeader} from '@deck.gl/geo-layers';
import type {ShaderPlugin} from '@luma.gl/shaders';
import {Texture} from '@luma.gl/core';
import {createShaderInjectionPlugin} from './shader-injection-plugin';
import {isLayerDrawn} from './layer-visibility';
import {ProjectedTileLayer} from './projected-tileset';
import {type CoveredCells, type RasterFade, RasterTileRefinement} from './raster-tile-refinement';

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

/** The props that `RasterFadeExtension` adds to a `BitmapLayer`. */
export type RasterFadeExtensionProps = {
  /** The clock of the fade. */
  rasterFadeClock?: RasterFadeClock;
  /** The fade of the tile; `null` draws the tile without a fade. */
  rasterFade?: RasterFade | null;
  /** The parts of the tile that are not drawn, because tiles of higher zoom levels cover them. */
  rasterCoveredCells?: CoveredCells;
};

/** The texture that a tile's `BitmapLayer` made from its image, or null if it has none now. */
function getTileTexture(tile: Tile2DHeader): Texture | null {
  const image = (tile.layers?.[0]?.props as {image?: unknown} | undefined)?.image;
  return image instanceof Texture && !image.destroyed ? image : null;
}

/** The state of the last fade that `RasterFadeExtension` drew on a layer. */
type DrawnRasterFade = {fade: RasterFade | null; isFinished: boolean};

/**
 * Draws a raster tile's `BitmapLayer` during a change of its zoom level, as MapLibre GL JS does. The
 * tile mixes with its part of the image of another tile (`rasterFade.parent`), or fades in from
 * transparent. It uses the texture of the other tile. The fade is read from the clock at each draw,
 * and the layer redraws until it ends. Both shaders mix the images before the raster color
 * adjustments.
 *
 * The tile is not drawn where the view draws a tile of a higher zoom level. MapLibre GL JS uses the
 * stencil buffer for this. So each pixel shows one tile, also of a translucent layer or image.
 */
export class RasterFadeExtension extends LayerExtension {
  static extensionName = 'RasterFadeExtension';
  static defaultProps = {
    rasterFadeClock: {type: 'function', value: defaultRasterFadeClock},
    rasterFade: {type: 'object', value: null},
    rasterCoveredCells: {type: 'array', value: [0, 0], compare: true}
  };

  getShaders(this: Layer<RasterFadeExtensionProps>) {
    return {plugins: [this.context.device.type === 'webgpu' ? rasterFadeWGSL : rasterFadePlugin]};
  }

  draw(this: Layer<RasterFadeExtensionProps & {image?: unknown}>) {
    const {rasterFade: fade = null, rasterCoveredCells, image} = this.props;
    const time = (this.props.rasterFadeClock || defaultRasterFadeClock)();
    const values = fade ? getRasterFadeValues(fade, time) : {opacity: 1, mix: 0};
    const parentTexture = fade?.parent ? getTileTexture(fade.parent.tile) : null;
    this.setShaderModuleProps({
      rasterFade: {
        parentTopLeft: fade?.parent?.topLeft ?? [0, 0],
        parentScale: fade?.parent?.scale ?? 1,
        // If the other tile left the cache, the tile shows its own image.
        parentMix: parentTexture ? values.mix : 0,
        coveredCells: rasterCoveredCells ?? [0, 0],
        opacity: values.opacity,
        // Without a parent, the tile's own texture is bound, and not sampled.
        rasterFadeParentTexture: parentTexture ?? (image as Texture)
      }
    } as any);
    const isFinished = !fade || time - fade.start >= fade.duration;
    const drawnRasterFade: DrawnRasterFade = {fade, isFinished};
    this.state.drawnRasterFade = drawnRasterFade;
    if (!isFinished) {
      this.setNeedsRedraw();
    } else if (fade?.parent) {
      // The tile layer lets go of the parent, and does not draw a tile that faded out.
      this.parent?.setNeedsUpdate();
    }
  }
}

/** Whether a layer has drawn the end of `fade`, or a layer without a fade has not drawn another one. */
function hasDrawnFade(layer: Layer, fade: RasterFade | null | undefined): boolean {
  const drawn = layer.state?.drawnRasterFade as DrawnRasterFade | undefined;
  return drawn ? drawn.isFinished && (!fade || drawn.fade === fade) : !fade;
}

/** Whether a raster tile has not drawn the end of its fade. Only a draw continues the fade. */
export function isRasterTileFading(layer: Layer): boolean {
  return !hasDrawnFade(layer, (layer.props as RasterFadeExtensionProps).rasterFade);
}

/** The props of a `RasterFadeTileLayer`. */
export type RasterFadeTileLayerProps = {
  /** `raster-fade-duration`, in milliseconds. 0 draws tiles at once. */
  rasterFadeDuration?: number;
  /** The clock the fade is measured on. Default: `performance.now`. */
  rasterFadeClock?: RasterFadeClock;
};

/** The sublayer props of one tile that do not come from `renderSubLayers`. */
type TileSubLayerProps = Pick<LayerProps, 'opacity'> &
  Required<Pick<RasterFadeExtensionProps, 'rasterFade' | 'rasterCoveredCells'>>;

/** The props whose change keeps the tile sublayers (see `RasterFadeTileLayer.updateState`). */
const TILE_KEEPING_PROPS = new Set(['opacity', 'hidden', 'rasterFadeDuration', 'updateTriggers']);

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
 * A `ProjectedTileLayer` of raster tiles that change into each other when the zoom changes, over
 * `rasterFadeDuration`. `RasterTileRefinement` selects the tiles and their fades, and not the
 * `refinementStrategy` prop. `renderSubLayers` adds `RasterFadeExtension` to the tiles' layers. The
 * layer is loaded once its fades have been drawn to their end, as MapLibre GL JS is idle only then. As
 * in MapLibre GL JS, tiles do not fade on a terrain.
 */
export class RasterFadeTileLayer<DataT = any, ExtraPropsT extends {} = {}> extends ProjectedTileLayer<
  DataT,
  ExtraPropsT & RasterFadeTileLayerProps
> {
  static layerName = 'RasterFadeTileLayer';
  static defaultProps = {
    ...ProjectedTileLayer.defaultProps,
    rasterFadeDuration: 0,
    rasterFadeClock: {type: 'function', value: defaultRasterFadeClock}
  };

  declare state: ProjectedTileLayer<DataT, ExtraPropsT & RasterFadeTileLayerProps>['state'] & {
    refinement: RasterTileRefinement;
    /** The last props that each tile's sublayers took (see `getSubLayerPropsByTile`). */
    tileSubLayerProps: WeakMap<Tile2DHeader, TileSubLayerProps>;
  };

  initializeState(): void {
    super.initializeState();
    this.state.refinement = new RasterTileRefinement();
    this.state.tileSubLayerProps = new WeakMap();
  }

  _getTilesetOptions() {
    const {refinement} = this.state;
    return {
      ...super._getTilesetOptions(),
      refinementStrategy: (tiles: Tile2DHeader[]) => refinement.update(tiles)
    };
  }

  /**
   * A change of `opacity` or `hidden` alone keeps the tiles' sublayers: `getSubLayerPropsByTile`
   * gives them the new opacity, and `hidden` acts on the tile selection only. A zoom-dependent
   * `raster-opacity` changes at each frame of a zoom, and deck.gl's `TileLayer` makes every
   * tile's sublayers again on any prop change: a `ProjectedBitmapLayer` then builds its mesh
   * again, on the main thread, for each tile at each frame.
   */
  updateState(params: UpdateParameters<this>): void {
    const {props, oldProps, changeFlags} = params;
    this.state.refinement.clock = props.rasterFadeClock!;
    this.state.refinement.duration = isOnTerrain(this) ? 0 : props.rasterFadeDuration!;
    if (
      changeFlags.propsChanged &&
      !changeFlags.dataChanged &&
      !changeFlags.updateTriggersChanged &&
      hasOnlyChangesIn(props as Record<string, unknown>, oldProps as Record<string, unknown>, TILE_KEEPING_PROPS)
    ) {
      if (props.hidden !== oldProps.hidden) {
        // The tileset takes the new option first, so that this update selects the tiles with it.
        // The tile sublayers are kept.
        this.state.tileset?.setOptions(this._getTilesetOptions());
      }
      super.updateState({
        ...params,
        changeFlags: {...changeFlags, propsChanged: false, propsOrDataChanged: false}
      });
      return;
    }
    super.updateState(params);
  }

  /**
   * The tile's fade, its covered parts and the layer's opacity. The tile sublayers keep the opacity
   * that they were built with, as `updateState` does not build them again for a new opacity. The same
   * object is returned while nothing changes, so that `TileLayer` does not clone the tile's layers at
   * every render.
   */
  getSubLayerPropsByTile(tile: Tile2DHeader): Partial<LayerProps> | null {
    if (!tile.content) {
      return null;
    }
    const {refinement, tileSubLayerProps} = this.state;
    const {opacity} = this.props;
    const rasterFade = refinement.getFade(tile);
    const rasterCoveredCells = refinement.getCoveredCells(tile);
    let props = tileSubLayerProps.get(tile);
    if (
      props?.opacity !== opacity ||
      props.rasterFade !== rasterFade ||
      props.rasterCoveredCells !== rasterCoveredCells
    ) {
      props = {opacity, rasterFade, rasterCoveredCells};
      tileSubLayerProps.set(tile, props);
    }
    return props;
  }

  /**
   * Whether the selected tiles are loaded and all fades have been drawn to their end. A layer that
   * deck.gl does not draw is loaded with its tiles.
   */
  get isLoaded(): boolean {
    return (
      super.isLoaded &&
      (!isLayerDrawn(this) ||
        this.state.tileset!.tiles.every(tile => !tile.isVisible || this.isFadeFinished(tile)))
    );
  }

  /** Whether the last draw of a tile shows the end of its fade. A tile without layers is not drawn. */
  private isFadeFinished(tile: Tile2DHeader): boolean {
    const fade = this.state.refinement.getFade(tile);
    return (tile.layers || []).every(layer => hasDrawnFade(layer, fade));
  }
}
