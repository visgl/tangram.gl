// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// MapLibre GL JS
// SPDX-License-Identifier: BSD-3-Clause
// Copyright (c) 2023, MapLibre contributors

/**
 * @license
 * Portions of this file are adapted from MapLibre GL JS v6.13.0, src/source/image_source.ts and
 * src/shaders/glsl/raster.vertex.glsl, under this license (see also THIRD-PARTY-NOTICES.md):
 *
 * Copyright (c) 2023, MapLibre contributors
 *
 * All rights reserved.
 *
 * Redistribution and use in source and binary forms, with or without modification,
 * are permitted provided that the following conditions are met:
 *
 *     * Redistributions of source code must retain the above copyright notice,
 *       this list of conditions and the following disclaimer.
 *     * Redistributions in binary form must reproduce the above copyright notice,
 *       this list of conditions and the following disclaimer in the documentation
 *       and/or other materials provided with the distribution.
 *     * Neither the name of MapLibre GL JS nor the names of its contributors
 *       may be used to endorse or promote products derived from this software
 *       without specific prior written permission.
 *
 * THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
 * "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
 * LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
 * A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT OWNER OR
 * CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL,
 * EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO,
 * PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR
 * PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF
 * LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING
 * NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
 * SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
 */

import {CompositeLayer} from '@deck.gl/core';
import type {
  CompositeLayerProps,
  DefaultProps,
  Layer,
  LayerContext,
  LayersList,
  UpdateParameters
} from '@deck.gl/core';
import type {BitmapBoundingBox, BitmapLayer} from '@deck.gl/layers';
import {ProjectedBitmapLayer} from './projected-bitmap-layer';
import {
  MAX_MERCATOR_LATITUDE,
  lngLatToMercatorWorld,
  mercatorWorldToLngLat
} from './projected-viewport';
import type {BasemapTransformRequest} from './basemap-request';
import type {LayerBlendMode} from './layer-blend';
import type {LayerGroupFilterContext} from './layer-group';
import {
  createLayerBlending,
  createLayerOpacityLayer,
  isDrawnAsWhole,
  isDrawnWithLayerOpacity,
  type LayerBlending,
  type LayerOpacityLayer
} from './layer-opacity-layer';
import {isLayerDrawn} from './layer-visibility';
import {
  defaultRasterFadeClock,
  getRasterFadeValues,
  isOnTerrain,
  type GetRasterOpacity,
  type RasterFadeClock
} from './raster-fade';
import type {BasemapLoadOptions, BasemapSource} from './style-resolver';
import {VideoTexture} from './video-texture';
import {getLayerPaintZoom} from './zoom-paint-extension';

/** A longitude and a latitude, in degrees. */
export type ImageSourceCorner = [number, number];

/**
 * The corners of an `image` or `video` source, as the style specification lists them: top left, top
 * right, bottom right and bottom left.
 */
export type ImageSourceCorners = [
  ImageSourceCorner,
  ImageSourceCorner,
  ImageSourceCorner,
  ImageSourceCorner
];

/**
 * The largest longitude of a corner, in degrees: an image may reach into the world copies on
 * either side, as in MapLibre, but no further.
 */
const MAX_CORNER_LONGITUDE = 540;

function isCorner(value: unknown): value is ImageSourceCorner {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    value.every(Number.isFinite) &&
    Math.abs(value[0]) <= MAX_CORNER_LONGITUDE &&
    Math.abs(value[1]) <= MAX_MERCATOR_LATITUDE
  );
}

/**
 * The `coordinates` of an `image` or `video` source, or null unless they are four
 * `[longitude, latitude]` corners of finite numbers, with latitudes within the Web Mercator world
 * (±85.051129°) and longitudes within ±540°.
 */
export function getImageSourceCorners(source: BasemapSource): ImageSourceCorners | null {
  const {coordinates} = source;
  return Array.isArray(coordinates) && coordinates.length === 4 && coordinates.every(isCorner)
    ? (coordinates.map(([longitude, latitude]) => [longitude, latitude]) as ImageSourceCorners)
    : null;
}

/** Whether a source is an `image` or a `video` at four corners, and not a source of tiles. */
export function isImageSource(source: BasemapSource | undefined): source is BasemapSource {
  return source?.type === 'image' || source?.type === 'video';
}

/** The URL of an `image` source, or the URLs of a `video` source: one for each of its formats. */
export function getImageSourceUrls({type, url, urls}: BasemapSource): string[] {
  const values: unknown[] = type !== 'video' ? [url] : Array.isArray(urls) ? urls : [];
  return values.filter((value): value is string => typeof value === 'string' && value.length > 0);
}

/** Whether a source is an `image` or `video` source that can draw: one with a URL and valid corners. */
export function isDrawableImageSource(source: BasemapSource | undefined): boolean {
  return (
    isImageSource(source) &&
    getImageSourceUrls(source).length > 0 &&
    getImageSourceCorners(source) !== null
  );
}

/**
 * The `bounds` of a `BitmapLayer` over the corners of an image: bottom left, top left, top right
 * and bottom right. `ImageQuadLayer` draws its own mesh, but a change of bounds rebuilds it.
 */
export function getImageSourceBounds([
  topLeft,
  topRight,
  bottomRight,
  bottomLeft
]: ImageSourceCorners): BitmapBoundingBox {
  return [bottomLeft, topLeft, topRight, bottomRight];
}

/**
 * How much a warp may foreshorten the image, as the ratio between the largest and the smallest
 * homogeneous denominator over the quad, while staying purely projective (MapLibre's value).
 */
const PROJECTIVE_FORESHORTENING = 4;

/** The foreshortening at which a warp is taken to be purely bilinear (MapLibre's value). */
const BILINEAR_FORESHORTENING = 512;

/**
 * The grid cells along each side of the mesh of a quad that is not a parallelogram. Within a cell
 * the image is mapped linearly, so the drawn image departs from the warp by a small fraction of a
 * cell: MapLibre GL JS draws a projective warp exactly, and a blended one on 16 cells.
 */
const WARP_GRID_CELLS = 32;

/** The most grid cells along each side of the mesh of an image, however large it is. */
export const MAX_IMAGE_GRID_CELLS = 256;

/**
 * How an image is warped onto its corners, as MapLibre GL JS warps it (`ImageSource` with its
 * default `auto` warp): `[perspectiveX, perspectiveY, blend]`. The first two are the perspective
 * terms of the projective mapping of the unit square onto the corners, and `blend` mixes that
 * mapping towards the bilinear one: 0 is purely projective, 1 purely bilinear. A parallelogram,
 * and a quad with no perspective view (concave, self-crossing or collinear), is warped bilinearly.
 */
export type ImageWarp = [number, number, number];

const BILINEAR_WARP: ImageWarp = [0, 0, 1];

/** The corners in Web Mercator world units, y up. */
function getWorldCorners(corners: ImageSourceCorners): [number, number][] {
  return corners.map(corner => lngLatToMercatorWorld(corner));
}

/**
 * Whether the corners form a parallelogram, which every warp maps affinely. Compared relative to
 * the size of the quad: MapLibre compares corners rounded to its tile grid.
 */
function isParallelogram([topLeft, topRight, bottomRight, bottomLeft]: [number, number][]): boolean {
  const size = Math.hypot(bottomRight[0] - topLeft[0], bottomRight[1] - topLeft[1]);
  const epsilon = size * 1e-9;
  return (
    Math.abs(topLeft[0] + bottomRight[0] - topRight[0] - bottomLeft[0]) <= epsilon &&
    Math.abs(topLeft[1] + bottomRight[1] - topRight[1] - bottomLeft[1]) <= epsilon
  );
}

/**
 * How far a warp of the given foreshortening is blended towards the bilinear one: purely
 * projective up to `PROJECTIVE_FORESHORTENING`, purely bilinear at `BILINEAR_FORESHORTENING`.
 */
function getBilinearBlend(foreshortening: number): number {
  const ramp =
    (1 - PROJECTIVE_FORESHORTENING / foreshortening) /
    (1 - PROJECTIVE_FORESHORTENING / BILINEAR_FORESHORTENING);
  return Math.max(0, ramp);
}

/**
 * The warp of an image onto its corners, with MapLibre GL JS's `calculateImageWarp`, in Web
 * Mercator space. A warp is the same in any frame that differs by an affine map, so y up gives
 * the warp of MapLibre's y-down tile space.
 */
export function getImageWarp(corners: ImageSourceCorners): ImageWarp {
  const world = getWorldCorners(corners);
  if (isParallelogram(world)) {
    return BILINEAR_WARP;
  }
  const [topLeft, topRight, bottomRight, bottomLeft] = world;
  const sumX = topLeft[0] - topRight[0] + bottomRight[0] - bottomLeft[0];
  const sumY = topLeft[1] - topRight[1] + bottomRight[1] - bottomLeft[1];
  const rightX = topRight[0] - bottomRight[0];
  const rightY = topRight[1] - bottomRight[1];
  const downX = bottomLeft[0] - bottomRight[0];
  const downY = bottomLeft[1] - bottomRight[1];
  const determinant = rightX * downY - downX * rightY;
  const perspectiveX = (sumX * downY - downX * sumY) / determinant;
  const perspectiveY = (rightX * sumY - sumX * rightY) / determinant;

  // The homogeneous denominator at the corners of the unit square, one at the top left. It stays
  // finite and positive over the quad exactly while the quad is a perspective view of the image.
  const denominators = [1, 1 + perspectiveX, 1 + perspectiveX + perspectiveY, 1 + perspectiveY];
  const foreshortening = Math.max(...denominators) / Math.min(...denominators);
  const blend = getBilinearBlend(foreshortening);
  if (!(foreshortening >= 1 && foreshortening <= BILINEAR_FORESHORTENING) || blend >= 1) {
    return BILINEAR_WARP;
  }
  return [perspectiveX, perspectiveY, blend];
}

/**
 * The place of a point of the image, `u` right and `v` down from its top left corner in 0 to 1, in
 * the same units as the corners: MapLibre's raster vertex shader.
 */
export function warpImagePoint(
  [topLeft, topRight, bottomRight, bottomLeft]: [number, number][],
  [perspectiveX, perspectiveY, blend]: ImageWarp,
  u: number,
  v: number
): [number, number] {
  const point: [number, number] = [0, 0];
  const denominator = perspectiveX * u + perspectiveY * v + 1;
  for (let axis = 0; axis < 2; axis++) {
    const top = topLeft[axis] + (topRight[axis] - topLeft[axis]) * u;
    const bottom = bottomLeft[axis] + (bottomRight[axis] - bottomLeft[axis]) * u;
    const bilinear = top + (bottom - top) * v;
    const acrossTop = topRight[axis] - topLeft[axis] + perspectiveX * topRight[axis];
    const downLeft = bottomLeft[axis] - topLeft[axis] + perspectiveY * bottomLeft[axis];
    const projective = (acrossTop * u + downLeft * v + topLeft[axis]) / denominator;
    point[axis] = projective + (bilinear - projective) * blend;
  }
  return point;
}

/**
 * The grid cells along each side of the mesh of an image (see `createImageMesh`): one for a
 * parallelogram, `WARP_GRID_CELLS` for another quad, more where `subdivisionStep` asks for them,
 * and never more than `MAX_IMAGE_GRID_CELLS`.
 */
export function getImageGridCells(corners: ImageSourceCorners, subdivisionStep = 0): number {
  let cells = isParallelogram(getWorldCorners(corners)) ? 1 : WARP_GRID_CELLS;
  if (subdivisionStep > 0) {
    const longitudes = corners.map(corner => corner[0]);
    const latitudes = corners.map(corner => corner[1]);
    const span = Math.max(
      Math.max(...longitudes) - Math.min(...longitudes),
      Math.max(...latitudes) - Math.min(...latitudes)
    );
    cells = Math.max(cells, Math.ceil(span / subdivisionStep));
  }
  return Math.min(cells, MAX_IMAGE_GRID_CELLS);
}

/** A mesh of an image, as `BitmapLayer` draws it. */
export type ImageMesh = {
  /** The count of indices. */
  vertexCount: number;
  /** Longitude, latitude and 0 of each vertex. */
  positions: Float64Array;
  indices: Uint32Array;
  /** The image coordinates of each vertex, with v down. */
  texCoords: Float32Array;
};

/**
 * The mesh of an image warped onto its corners (see `getImageWarp`). A parallelogram is one cell,
 * split from its bottom left to its top right corner as MapLibre splits it; another quad is a grid
 * of `WARP_GRID_CELLS`, or of more cells where `subdivisionStep` (degrees, on a globe) asks for
 * them, up to `MAX_IMAGE_GRID_CELLS`. The vertices are placed in Web Mercator space, so the image is uniform there, as in MapLibre.
 */
export function createImageMesh(corners: ImageSourceCorners, subdivisionStep = 0): ImageMesh {
  const world = getWorldCorners(corners);
  const warp = getImageWarp(corners);
  const cells = getImageGridCells(corners, subdivisionStep);
  const side = cells + 1;
  const positions = new Float64Array(side * side * 3);
  const texCoords = new Float32Array(side * side * 2);
  const indices = new Uint32Array(cells * cells * 6);
  let index = 0;
  for (let row = 0; row < side; row++) {
    for (let column = 0; column < side; column++) {
      const vertex = row * side + column;
      const u = column / cells;
      const v = row / cells;
      positions.set(mercatorWorldToLngLat(warpImagePoint(world, warp, u, v)), vertex * 3);
      texCoords[vertex * 2] = u;
      texCoords[vertex * 2 + 1] = v;
      if (row > 0 && column > 0) {
        const bottomRight = vertex;
        const bottomLeft = vertex - 1;
        const topRight = vertex - side;
        const topLeft = vertex - side - 1;
        indices.set([topRight, topLeft, bottomLeft, topRight, bottomLeft, bottomRight], index);
        index += 6;
      }
    }
  }
  return {vertexCount: indices.length, positions, indices, texCoords};
}

/**
 * Whether the corners are listed counterclockwise on the map, which mirrors the image. Its
 * triangles then face away, and a globe, which culls back faces, must cull front faces instead, as
 * MapLibre GL JS does. Measured in Web Mercator space, as MapLibre measures it.
 */
export function hasFlippedWinding([topLeft, topRight, bottomRight]: ImageSourceCorners): boolean {
  const [x0, y0] = lngLatToMercatorWorld(topLeft);
  const [x1, y1] = lngLatToMercatorWorld(topRight);
  const [x2, y2] = lngLatToMercatorWorld(bottomRight);
  // Mercator world y is up: clockwise corners turn with a negative cross product.
  return (x1 - x0) * (y2 - y0) - (y1 - y0) * (x2 - x0) > 0;
}

/** A `BitmapLayer` that draws an image warped onto four corners (see `createImageMesh`). */
class ImageQuadLayer extends ProjectedBitmapLayer<{
  corners: ImageSourceCorners;
  getRasterOpacity?: GetRasterOpacity | null;
  zoomPaintGeneration?: {zoom: number} | null;
}> {
  static layerName = 'ImageQuadLayer';

  protected _createMesh() {
    return createImageMesh(this.props.corners, this.getSubdivisionStep()) as ReturnType<
      BitmapLayer['_createMesh']
    >;
  }

  /** Whether the image is loaded, and its fade has been drawn to its end (see `RasterFadeTileLayer`). */
  get isLoaded(): boolean {
    // An empty response gives no image, so nothing fades.
    const isFading = Boolean(this.props.image) && (this.parent as ImageSourceLayer).isFading();
    return super.isLoaded && !isFading;
  }

  draw(options: any): void {
    // deck.gl also draws the layer before its image loads.
    if (this.props.image) {
      const parent = this.parent as ImageSourceLayer;
      const fadeOpacity = parent.updateFade();
      const paintOpacity = this.props.getRasterOpacity?.(getLayerPaintZoom(this, options)[0]) ?? 1;
      // The shader draws with `opacity ** (1 / 2.2)`.
      const opacity = this.props.opacity * (fadeOpacity * paintOpacity) ** 2.2;
      this.setShaderModuleProps({layer: {opacity}});
      if (fadeOpacity < 1) {
        this.setNeedsRedraw();
      }
    }
    super.draw(options);
  }
}

/** Props of {@link ImageSourceLayer}. */
export type ImageSourceLayerProps = CompositeLayerProps & {
  /** The URL of the image, loaded with the layer's `fetch` and `loadOptions`. Not for a video. */
  image?: string;
  /** The URLs of a video in several formats: the browser plays the first one that it can play. */
  videoUrls?: string[];
  /** Changes each of `videoUrls` before the browser loads it. */
  transformRequest?: BasemapTransformRequest | null;
  /** The corners the image is drawn at (see {@link getImageSourceCorners}). */
  corners: ImageSourceCorners;
  /** The texture parameters of the image, or null for the defaults of `BitmapLayer`. */
  textureParameters?: Record<string, unknown> | null;
  /** The load options of the basemap, for the image. */
  loadOptions?: BasemapLoadOptions | null;
  /** `raster-fade-duration`, in milliseconds. 0 draws the image at once. */
  rasterFadeDuration?: number;
  /** The clock of the fade. Default: `performance.now`. */
  rasterFadeClock?: RasterFadeClock;
  /** Gives `raster-opacity` at the zoom of each frame. `opacity` is then not that of the paint. */
  getRasterOpacity?: GetRasterOpacity | null;
  /** The zoom of the paint for a view in another zoom step (see `getZoomPaintZoom`). */
  zoomPaintGeneration?: {zoom: number} | null;
  /** `raster-layer-blend`: how the image blends with the map below it. */
  layerBlendMode?: LayerBlendMode;
};

const defaultProps: DefaultProps<ImageSourceLayerProps> = {
  image: '',
  videoUrls: {type: 'array', value: [], compare: true},
  transformRequest: {type: 'function', value: null, optional: true},
  corners: {
    type: 'array',
    value: [
      [0, 0],
      [0, 0],
      [0, 0],
      [0, 0]
    ],
    // The corners are arrays.
    compare: 2
  },
  rasterFadeDuration: 0,
  layerBlendMode: 'normal',
  rasterFadeClock: {type: 'function', value: defaultRasterFadeClock},
  getRasterOpacity: {type: 'function', value: null, ignore: false, optional: true},
  zoomPaintGeneration: {type: 'object', value: null, compare: 1},
  textureParameters: {type: 'object', value: null, compare: true},
  // Another object loads an image that failed again.
  loadOptions: {type: 'object', value: null, compare: false}
};

/**
 * Draws a `raster` style layer over an `image` or `video` source: one image, or the current frame of
 * a video, warped onto four corners, as MapLibre GL JS draws it. A video plays while the layer shows
 * it. The layer's extensions (`RasterColorExtension`) pass to the image, as they pass to each tile
 * of a raster tile layer.
 */
export class ImageSourceLayer extends CompositeLayer<Required<ImageSourceLayerProps>> {
  static layerName = 'ImageSourceLayer';
  static defaultProps: DefaultProps = defaultProps;

  declare state: {
    /** The bounds of the last bitmap. */
    bounds?: BitmapBoundingBox;
    /** The video of the source, or null for an image and for a layer that is not shown. */
    video: VideoTexture | null;
    /** Whether the layer was shown at its last update. */
    isShown: boolean;
    /** Whether the image failed to load. */
    isImageFailed: boolean;
    /** How many times an image of the layer failed to load. */
    imageFailureCount: number;
    /** The time of the first draw of an image. */
    fadeStart?: number;
    /** Whether a draw of an image showed the end of the fade. */
    isFadeFinished?: boolean;
    /** How the image blends with the map, or null with the blend mode `normal`. */
    layerBlending?: LayerBlending | null;
    /** The layer last rendered that blends the image with the map. */
    layerOpacityLayer?: LayerOpacityLayer;
  };

  /** An image or a video that failed counts as loaded, as in MapLibre GL JS. */
  get isLoaded(): boolean {
    // deck.gl counts a prop that failed to load as loading.
    return (
      Boolean(this.state?.isImageFailed) ||
      (super.isLoaded && this.state.video?.isLoaded !== false)
    );
  }

  initializeState(): void {
    this.state = {video: null, isShown: true, isImageFailed: false, imageFailureCount: 0};
  }

  shouldUpdateState(params: UpdateParameters<this>): boolean {
    // No prop of this layer changes when an application hides or shows the whole basemap.
    return super.shouldUpdateState(params) || this.isShown() !== this.state.isShown;
  }

  updateState({props, oldProps}: UpdateParameters<this>): void {
    const {image, loadOptions, transformRequest, textureParameters, layerBlendMode} = props;
    if (layerBlendMode !== oldProps.layerBlendMode) {
      this.state.layerBlending = layerBlendMode === 'normal' ? null : createLayerBlending(layerBlendMode);
    }
    const isShown = this.isShown();
    const urls = isShown ? props.videoUrls : [];
    // An image that failed loads again with another URL, or with the options of another request.
    const isSameImage = image === oldProps.image && loadOptions === oldProps.loadOptions;
    let {video} = this.state;
    if (urls.length > 0) {
      video ??= new VideoTexture(this.context.device, {
        onFrame: () => {
          // The bitmap has the same texture as before.
          for (const layer of this.getSubLayers()) {
            layer.setNeedsRedraw();
            // Tells `TerrainExtension` to drape the new frame. A deck with `_animate` does not.
            layer.getNeedsRedraw();
          }
        },
        onUpdateNeeded: () => this.setNeedsUpdate(),
        onError: error => this.getCurrentLayer()?.raiseError(error, '')
      });
    } else {
      video?.destroy();
      video = null;
    }
    this.setState({video, isShown, isImageFailed: isSameImage && this.state.isImageFailed});
    video?.setSource({urls, transformRequest});
    video?.update(textureParameters);
  }

  finalizeState(context: LayerContext): void {
    super.finalizeState(context);
    this.state.video?.destroy();
  }

  /** Whether deck.gl draws the layer: it and the layers above it are `visible`. */
  private isShown(): boolean {
    let layer: Layer | null = this;
    while (layer?.props.visible) {
      layer = layer.parent;
    }
    return !layer;
  }

  /** The image draws on its own, or through the layer that blends it with the map. */
  filterSubLayer(context: LayerGroupFilterContext): boolean {
    const {layerBlending} = this.state;
    return !layerBlending || isDrawnWithLayerOpacity(context, layerBlending, 0);
  }

  renderLayers(): Layer | LayersList | null {
    const {corners, getRasterOpacity, zoomPaintGeneration, textureParameters, loadOptions} = this.props;
    const {video, isImageFailed, imageFailureCount, layerBlending, layerOpacityLayer} = this.state;
    this.state.layerOpacityLayer = undefined;
    const image = video ? video.texture : this.props.image;
    // A bitmap whose image failed would count as loading, and another filter would load it again.
    if (!image || isImageFailed) {
      return null;
    }
    // Not one id for both: when a video becomes an image, the bitmap would draw its last texture until
    // the image is loaded, and the texture of the video is destroyed. A new id after a failure: deck.gl
    // does not load a URL again for the same bitmap, which is still there while `onError` runs.
    const imageId = imageFailureCount > 0 ? `image-${imageFailureCount}` : 'image';
    const subLayerProps = this.getSubLayerProps({id: video ? 'video' : imageId});
    // Set by `RasterColorExtension` where its shader runs, which outputs premultiplied colors.
    const blendParameters = subLayerProps.rasterColorBlendParameters as object | null | undefined;
    // New bounds build the mesh of the bitmap again, so equal bounds stay the same array.
    const bounds = getImageSourceBounds(corners);
    if (JSON.stringify(bounds) !== JSON.stringify(this.state.bounds)) {
      this.state.bounds = bounds;
    }
    const quad = new ImageQuadLayer({
      ...subLayerProps,
      // A texture keeps the filter it was created with, so a filter change needs a new layer.
      id: textureParameters ? `${subLayerProps.id}-filtered` : subLayerProps.id,
      ...(loadOptions ? {loadOptions} : {}),
      image,
      corners,
      getRasterOpacity,
      zoomPaintGeneration,
      bounds: this.state.bounds,
      textureParameters,
      // The bitmap loads the image. Its other errors, such as one of a draw, go to the deck.
      onError: (error: Error) => {
        if (!error.message.startsWith('loading image')) return false;
        this.setState({isImageFailed: true, imageFailureCount: this.state.imageFailureCount + 1});
        this.raiseError(error.cause as Error, '');
        return true;
      },
      parameters: blendParameters
        ? {...subLayerProps.parameters, ...blendParameters}
        : subLayerProps.parameters
    } as any);
    if (!layerBlending || !isDrawnAsWhole(quad)) {
      return quad;
    }
    const whole = createLayerOpacityLayer(this, [quad], layerBlending, 0, layerOpacityLayer);
    this.state.layerOpacityLayer = whole;
    return [quad, whole];
  }

  /**
   * Returns the opacity of the fade for a draw of the image. The fade starts at the first draw. As in
   * MapLibre GL JS, a new image or a new duration does not start it again. New corners do not start it
   * again either: MapLibre GL JS does this if they are in another tile.
   */
  updateFade(): number {
    if (this.state.isFadeFinished) {
      return 1;
    }
    const time = this.props.rasterFadeClock();
    this.state.fadeStart ??= time;
    const fade = {
      start: this.state.fadeStart,
      duration: this.getFadeDuration(),
      parent: null,
      isDeparting: false
    };
    const {opacity} = getRasterFadeValues(fade, time);
    this.state.isFadeFinished = opacity === 1;
    return opacity;
  }

  /** Whether deck.gl draws the layer, and has not drawn the end of its fade yet. */
  isFading(): boolean {
    return this.getFadeDuration() > 0 && !this.state.isFadeFinished && isLayerDrawn(this);
  }

  private getFadeDuration(): number {
    return isOnTerrain(this) ? 0 : this.props.rasterFadeDuration;
  }
}
