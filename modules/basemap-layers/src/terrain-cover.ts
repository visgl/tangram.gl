// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {
  LayerExtension,
  WebMercatorViewport,
  type CompositeLayer,
  type FilterContext,
  type Layer,
  type LayerContext,
  type Viewport
} from '@deck.gl/core';
import {BitmapLayer} from '@deck.gl/layers';
import type {TileIndex} from '@loaders.gl/tiles/tileset-2d';
import {isGlobeViewport} from './is-globe-viewport';
import {getStyleZoom, lngLatToMercatorWorld, MERCATOR_WORLD_SIZE} from './projected-viewport';
import {getZoomBucket} from './style-accessor';
import {isCoverPass} from './terrain-culling';
import {getZoomStepBudget} from './zoom-step-budget';

/**
 * The covers of a terrain: the textures that deck.gl's `TerrainEffect` draws the draped layers into,
 * one for each tile of the surface. deck.gl draws a cover as a map with a zoom of its own. This zoom gives the
 * size of the texture, and is not the zoom of the view: on the screen, a line of 2 pixels would
 * be 1 pixel or 16 pixels wide, with the paint of another zoom.
 *
 * Here, the draped layers draw a cover for the zoom of the view, as MapLibre GL JS does: the viewport
 * of the cover has this zoom, and a pixel ratio that gives the size of the texture.
 */

/** The view that the covers of a deck show, as it was at its last rest or its last style zoom step. */
type CoverView = {
  /** The zoom of the style. */
  zoom: number;
  /** The bearing in degrees. */
  bearing: number;
};

/**
 * The views of the covers by the `LayerManager` of their deck. deck.gl draws the covers for the first
 * view of a deck only.
 */
const coverViews = new WeakMap<object, CoverView>();

/** The parts of deck.gl's `TerrainCover` that the basemap uses. */
type TerrainCover = {
  /** Whether the next frame draws the cover again. */
  isDirty: boolean;
  /** Whether the layer of the tile is still in the deck. */
  readonly isActive: boolean;
  /** The layer of the tile that the cover belongs to. */
  targetLayer: Layer<{tile: {id: string; index: TileIndex}}>;
  /** The ids of the draped layers in the tile. */
  readonly layers: string[];
  renderViewport: Viewport | null;
};

/**
 * What the picture of a cover depends on: the parts of the view that its layers drew with. It is old
 * when the covers show another view.
 */
type CoverPicture = Partial<CoverView> & {
  /** Whether the picture is old in any view: a layer in it has other paint now. */
  isOld?: boolean;
  /** The number of frames that the cover waits with an old picture. */
  age?: number;
};

/** The pictures by deck.gl's viewports of the covers. */
const coverPictures = new WeakMap<Viewport, CoverPicture>();

/** How a layer draws in the current pass. */
export type DrawView = {
  viewport: Viewport;
  /** The pixels of the render target for each pixel of the viewport. */
  pixelRatio: number | undefined;
};

/** The parts of the draw options that `getDrawView` reads. */
type DrawOptions = {
  shaderModuleProps?: {
    project?: {viewport?: Viewport; devicePixelRatio?: number};
    terrain?: {
      dummyHeightMap?: unknown;
      terrainSkipRender?: boolean;
      isPickingCover?: boolean;
      isPicking?: boolean;
      terrainCover?: TerrainCover | null;
    };
  };
};

/** The projection modes of the viewports from `createCoverViewport`. Viewports are frozen. */
const projectionModes = new WeakMap<Viewport, number>();

/** The viewport of a cover with another zoom. */
class CoverViewport extends WebMercatorViewport {
  static displayName = 'CoverViewport';

  /**
   * That of deck.gl's viewport, and not that of this zoom: extensions of deck.gl, such as
   * `ClipExtension`, calculate positions with the first viewport, and the shader reads them.
   */
  get projectionMode(): number {
    return projectionModes.get(this) ?? super.projectionMode;
  }
}

/** The viewport of a cover with another zoom. It shows the same box, in fewer or more pixels. */
function createCoverViewport(viewport: WebMercatorViewport, zoom: number, pixelRatio: number): Viewport {
  const {id, width, height, longitude, latitude} = viewport;
  const coverViewport = new CoverViewport({
    id,
    width: width / pixelRatio,
    height: height / pixelRatio,
    longitude,
    latitude,
    zoom,
    orthographic: true
  });
  projectionModes.set(coverViewport, viewport.projectionMode);
  return coverViewport;
}

/** How the layers draw into the covers at the zoom of the view, by deck.gl's viewports of the covers. */
const coverDrawViews = new WeakMap<Viewport, DrawView>();

function getCoverDrawView(viewport: WebMercatorViewport, zoom: number): DrawView {
  let view = coverDrawViews.get(viewport);
  if (view?.viewport.zoom !== zoom) {
    const pixelRatio = 2 ** (viewport.zoom - zoom);
    view = {viewport: createCoverViewport(viewport, zoom, pixelRatio), pixelRatio};
    coverDrawViews.set(viewport, view);
  }
  return view!;
}

/**
 * The view that a cover shows, by its viewport of deck.gl. A pick finds the picture as it is, which can
 * be older than the view of the covers.
 */
function getShownView(layerManager: object, viewport: Viewport, isPicking = false): CoverView | undefined {
  const view = coverViews.get(layerManager);
  return view && isPicking ? {...view, ...coverPictures.get(viewport)} : view;
}

/** The view that a layer shows when it draws into a cover. */
function getCoverView(layer: Layer, {shaderModuleProps}: DrawOptions): CoverView | undefined {
  const {project, terrain} = shaderModuleProps ?? {};
  // deck.gl's `TerrainEffect` skips a draped layer in all passes but those of the covers.
  const isCover =
    Boolean(terrain?.dummyHeightMap) &&
    terrain!.terrainSkipRender === false &&
    layer.state.terrainDrawMode === 'drape';
  return isCover
    ? getShownView(layer.context.layerManager, project?.viewport ?? layer.context.viewport, terrain!.isPickingCover)
    : undefined;
}

/** The record of the picture that the layers draw into a cover. */
function getPicture(viewport: Viewport): CoverPicture {
  let picture = coverPictures.get(viewport);
  if (!picture) {
    picture = {};
    coverPictures.set(viewport, picture);
  }
  return picture;
}

/** The picture that a layer draws into, or undefined in all passes but those of the covers on the screen. */
function getCoverPicture(layer: Layer, options: DrawOptions): CoverPicture | undefined {
  const {project, terrain} = options.shaderModuleProps ?? {};
  return project?.viewport && !terrain?.isPickingCover && getCoverView(layer, options)
    ? getPicture(project.viewport)
    : undefined;
}

/**
 * The viewport and the pixel ratio that a layer draws with, for its `draw` and that of its
 * extensions. In a cover of a terrain, the viewport has the zoom of the view that the cover shows.
 */
export function getDrawView(layer: Layer, options: DrawOptions): DrawView {
  const {project} = options.shaderModuleProps ?? {};
  const viewport = project?.viewport ?? layer.context.viewport;
  const view = getCoverView(layer, options);
  return view && viewport instanceof WebMercatorViewport
    ? getCoverDrawView(viewport, view.zoom)
    : {viewport, pixelRatio: project?.devicePixelRatio};
}

/** The zoom that a cover shows, for a layer that draws into it, or undefined in all other passes. */
export function getCoverZoom(layer: Layer, options: DrawOptions): number | undefined {
  return getCoverView(layer, options)?.zoom;
}

/**
 * The bearing of the view in degrees, for the `draw` of a layer with paint that is anchored to the
 * viewport. In a cover of a terrain, which has the north at its top, it is that of the view that the
 * cover shows. The layer draws its covers again when this bearing changes.
 */
export function getDrawBearing(layer: Layer, options: DrawOptions): number {
  const view = getCoverView(layer, options);
  const picture = getCoverPicture(layer, options);
  if (view && picture) {
    picture.bearing = view.bearing;
  }
  return view ? view.bearing : getBearing(layer.context.viewport);
}

function getBearing(viewport: Viewport): number {
  return (viewport as {bearing?: number}).bearing ?? 0;
}

/** The zoom of the style in a pass, for a `filterSubLayer`. See `getDrawView`. */
export function getPassZoom(context: LayerContext, {viewport, renderPass, isPicking}: FilterContext): number {
  const view = isCoverPass(renderPass)
    ? getShownView(context.layerManager, viewport, isPicking)
    : undefined;
  if (view && !isPicking) {
    // A layer that does not show at this zoom can show at the next one.
    getPicture(viewport).zoom = view.zoom;
  }
  return view ? view.zoom : getStyleZoom(viewport);
}

/** The layers that draw: a layer itself, or its sublayers. */
function getDrawingLayers(layer: Layer): Layer[] {
  return layer.isComposite
    ? (layer as CompositeLayer).getSubLayers().flatMap(getDrawingLayers)
    : [layer];
}

/** Whether the tile `index` is in the tile `parent`, or the same. */
export function isTileInTile(index: TileIndex, parent: TileIndex): boolean {
  const levels = index.z - parent.z;
  return levels >= 0 && index.x >> levels === parent.x && index.y >> levels === parent.y;
}

/**
 * Draws a layer of the vector tile `index` into its covers again when it has the paint of another zoom
 * step, which deck.gl does not see. The covers take turns (see `TerrainCoverUpdater`): one vector tile
 * can cover the view. A cover that the view left gets its turn when it shows again.
 */
export function redrawCovers(layer: Layer, index: TileIndex): void {
  const layers = getDrawingLayers(layer).filter(({state}) => state?.terrainDrawMode === 'drape');
  const updaters = coverUpdaters.get(layer.context?.layerManager);
  if (!updaters?.size) {
    // The terrain is one of the application.
    layers.forEach(drapedLayer => drapedLayer.setNeedsRedraw());
    return;
  }
  const ids = new Set(layers.map(({id}) => id));
  for (const cover of shownCovers.get(layer.context.layerManager)?.keptCovers ?? []) {
    const picture = cover.renderViewport && coverPictures.get(cover.renderViewport);
    const {index: coverIndex} = cover.targetLayer.props.tile;
    // The tiles come first: a cover can have hundreds of layers, and a zoom step calls this for each layer.
    if (picture && !picture.isOld && (isTileInTile(index, coverIndex) || isTileInTile(coverIndex, index))) {
      picture.isOld = cover.layers.some(id => ids.has(id));
    }
  }
  updaters.forEach(updater => updater.requestNextFrame());
}

/**
 * Asks for another frame of a layer whose paint changes with the time. In a cover, the next picture
 * comes in the turn of the cover (see `TerrainCoverUpdater`): all covers can have such a layer.
 */
export function requestFadeFrame(layer: Layer, options: DrawOptions): void {
  const {layerManager} = layer.context;
  const picture = getCoverPicture(layer, options);
  if (picture) {
    picture.isOld = true;
    coverUpdaters.get(layerManager)?.forEach(updater => updater.requestNextFrame());
  } else if (layer.state.terrainDrawMode !== 'drape' || !coverViews.has(layerManager)) {
    layer.setNeedsRedraw();
  }
}

/** The layers that have the viewport of a cover during a pick, by their state, and their own viewport. */
const pickedLayers = new Map<
  {viewport?: Viewport},
  {coverViewport: Viewport; layerViewport: Viewport | undefined}
>();

/**
 * Selects the viewport of a cover for a layer until the pick is complete. deck.gl does this for a
 * picture, but not for a pick: `ClipExtension` then calculates its bounds from the center of the
 * view, and removes the layer.
 */
function selectCoverViewport({internalState}: Layer, viewport: Viewport): void {
  if (!internalState || internalState.viewport === viewport) {
    return;
  }
  if (!pickedLayers.size) {
    queueMicrotask(() => {
      for (const [state, {coverViewport, layerViewport}] of pickedLayers) {
        // The deck can draw a new view in the same task.
        if (state.viewport === coverViewport) {
          state.viewport = layerViewport;
        }
      }
      pickedLayers.clear();
    });
  }
  const picked = pickedLayers.get(internalState);
  const isInCover = picked && picked.coverViewport === internalState.viewport;
  pickedLayers.set(internalState, {
    coverViewport: viewport,
    layerViewport: isInCover ? picked.layerViewport : internalState.viewport
  });
  internalState.viewport = viewport;
}

/**
 * Gives a draped layer the viewport and the pixel ratio of `getDrawView`. Its `draw` runs before that
 * of the `ClipExtension` that a tile layer adds.
 */
export class TerrainCoverExtension extends LayerExtension {
  static extensionName = 'TerrainCoverExtension';

  draw(this: Layer, options: any): void {
    const {viewport, pixelRatio} = getDrawView(this, options);
    const {project} = options.shaderModuleProps ?? {};
    const picture = getCoverPicture(this, options);
    // An image has no size in pixels: it is the same at each zoom, if its paint is.
    const props = this.props as {getRasterOpacity?: unknown; getRasterColorAdjustments?: unknown};
    const isSameAtEachZoom =
      this instanceof BitmapLayer && !props.getRasterOpacity && !props.getRasterColorAdjustments;
    if (picture && !isSameAtEachZoom) {
      picture.zoom = coverViews.get(this.context.layerManager)!.zoom;
    }
    if (project && viewport !== project.viewport) {
      this.setShaderModuleProps({project: {...project, viewport, devicePixelRatio: pixelRatio}});
      selectCoverViewport(this, project.viewport);
    }
  }
}

/** Whether a layer shows only in the covers of a terrain, which draw it with `getDrawView`. */
export function isDrapedLayer({props, state}: Layer): boolean {
  return (
    state?.terrainDrawMode === 'drape' &&
    props.extensions.some(extension => extension instanceof TerrainCoverExtension)
  );
}

/** The last flat viewports of the draped layers, by their `internalState`. */
const flatViewports = new WeakMap<object, Viewport>();

/**
 * The viewport that a layer takes when deck.gl selects `viewport` for it. A draped layer keeps the last
 * flat one in place of that of a globe, or of a view with a `resolution`. Such a view does not show the
 * layer itself, and the covers are flat maps: the layer would calculate its geometry for the view and
 * for the covers in turn, and each time ask for another frame.
 */
export function getLayerViewport(layer: Layer, viewport: Viewport): Viewport {
  const {internalState} = layer;
  if (!internalState || !isDrapedLayer(layer)) {
    return viewport;
  }
  if (isGlobeViewport(viewport) || viewport.resolution) {
    return flatViewports.get(internalState) ?? viewport;
  }
  flatViewports.set(internalState, viewport);
  return viewport;
}

/**
 * Selects the viewport of `getLayerViewport` for a layer that has another one. Call it when the layer
 * gets a change flag: `Deck.setProps` selects the viewport of the view, and sets `viewportChanged`.
 */
export function keepLayerViewport(layer: Layer): void {
  const {internalState} = layer;
  if (internalState?.viewport) {
    internalState.viewport = getLayerViewport(layer, internalState.viewport);
  }
}

/** The covers that a deck showed in its last frame. */
type ShownCovers = {
  covers: Set<TerrainCover>;
  /** These covers, and those of earlier frames whose tiles are still in the deck. */
  keptCovers: Set<TerrainCover>;
  /** Whether the next draw starts another frame. */
  isComplete: boolean;
};

/** The shown covers by the `LayerManager` of their deck. */
const shownCovers = new WeakMap<object, ShownCovers>();

/** Keeps the covers that the tiles of a terrain show, for `TerrainCoverUpdater`. */
export class TerrainSurfaceExtension extends LayerExtension {
  static extensionName = 'TerrainSurfaceExtension';

  draw(this: Layer, {shaderModuleProps}: DrawOptions): void {
    const {terrainCover, isPicking} = shaderModuleProps?.terrain ?? {};
    // A pick can draw a part of the view.
    if (!terrainCover || isPicking) {
      return;
    }
    const {layerManager} = this.context;
    let shown = shownCovers.get(layerManager);
    if (!shown || shown.isComplete) {
      const keptCovers = [...(shown?.keptCovers ?? [])].filter(({isActive}) => isActive);
      shown = {covers: new Set(), keptCovers: new Set(keptCovers), isComplete: false};
      shownCovers.set(layerManager, shown);
    }
    shown.covers.add(terrainCover);
    shown.keptCovers.add(terrainCover);
  }
}

/** The distance between a tile and the center of a view, on a map with a width of 1. */
export function getTileDistance(viewport: Viewport, {x, y, z}: TileIndex): number {
  const {longitude = 0, latitude = 0} = viewport as {longitude?: number; latitude?: number};
  const [centerX, centerY] = lngLatToMercatorWorld([longitude, latitude]).map(value => value / MERCATOR_WORLD_SIZE);
  const distanceX = Math.abs((x + 0.5) / 2 ** z - centerX) % 1;
  const distanceY = 1 - (y + 0.5) / 2 ** z - centerY;
  // The map repeats itself at the antimeridian.
  return Math.hypot(Math.min(distanceX, 1 - distanceX), distanceY);
}

/**
 * How many covers one frame draws because of the zoom, for a view with `count` tiles. A pitched view has
 * up to 50 tiles: with all covers in one frame, the map would stop for a moment. After 8 frames, all
 * covers are new: 0.13 seconds at 60 frames per second.
 */
export function getTilesPerFrame(count: number): number {
  return Math.ceil(count / 8);
}

/**
 * The updaters at work in each deck. A basemap that replaces another one starts before the other one
 * ends.
 */
const coverUpdaters = new WeakMap<object, Set<TerrainCoverUpdater>>();

/**
 * The time without a change of the view, in milliseconds, after which the covers are drawn again.
 * It is longer than the pause between two steps of a mouse wheel.
 */
const COVER_REST_DELAY = 200;

/**
 * Draws the covers of a deck again when their view changes. While the map zooms, the covers grow with
 * it, and change at each style zoom step, where the paint of the draped layers changes too. They get
 * the exact zoom when the map stops, as in MapLibre GL JS. While the map turns, the covers turn with
 * it: the light of a hillshade gets its direction on the screen when the map stops.
 *
 * Each frame draws some of these covers, and the others keep their old picture until their turn. A new
 * cover, or one whose layers changed, does not wait: deck.gl draws it.
 */
export class TerrainCoverUpdater {
  private viewport: Viewport | undefined;
  /** The view that the covers get when the map stops. */
  private restView: CoverView | undefined;
  private restTimer: ReturnType<typeof setTimeout> | undefined;
  private hasWaitingTiles = false;
  private isFinalized = false;

  constructor(private readonly layer: Layer) {}

  /** Compares the view of the covers with the current one. Call it at each update of the terrain layer. */
  update(): void {
    const {layerManager} = this.layer.context;
    const [viewport] = layerManager?.getViewports() ?? [];
    const coverView = coverViews.get(layerManager);
    // An update can have another cause, such as a new tile.
    if (!viewport?.isGeospatial || (coverView && this.viewport?.equals(viewport))) {
      return;
    }
    this.viewport = viewport;
    if (!coverUpdaters.has(layerManager)) {
      coverUpdaters.set(layerManager, new Set());
    }
    coverUpdaters.get(layerManager)!.add(this);
    clearTimeout(this.restTimer);
    this.restView = undefined;
    const view = {zoom: getStyleZoom(viewport), bearing: getBearing(viewport)};
    if (!coverView || getZoomBucket(coverView.zoom) !== getZoomBucket(view.zoom)) {
      coverViews.set(layerManager, view);
    } else if (coverView.zoom !== view.zoom || coverView.bearing !== view.bearing) {
      this.restView = view;
      // The next view of a map that moves comes after this frame, which can take longer than the delay.
      getZoomStepBudget(this.layer.context).onFrameEnd(this.startRestTimer);
    }
  }

  /**
   * Draws some of the old covers in this frame: those that wait longest, and of these the closest to
   * the center of the view. Call it after `update`. The covers of the tiles `waitingTileIds` stay as
   * they are: other tiles take their place in one of the next frames.
   */
  redrawOldCovers(waitingTileIds: ReadonlySet<string>): void {
    const shown = shownCovers.get(this.layer.context.layerManager);
    this.hasWaitingTiles = waitingTileIds.size > 0;
    if (shown && this.viewport) {
      shown.isComplete = true;
      const covers = this.getOldCovers().filter(({tile}) => !waitingTileIds.has(tile.id));
      for (const {picture} of covers) {
        picture.age = (picture.age ?? 0) + 1;
      }
      const getDistance = ({tile}: {tile: {index: TileIndex}}) => getTileDistance(this.viewport!, tile.index);
      covers.sort((a, b) => b.picture.age! - a.picture.age! || getDistance(a) - getDistance(b));
      for (const {cover} of covers.slice(0, getTilesPerFrame(shown.covers.size))) {
        cover.isDirty = true;
        // The draw of the layers makes another one.
        coverPictures.delete(cover.renderViewport!);
      }
    }
    this.requestNextFrame();
  }

  /** Asks for a frame after the current one, if a cover or a tile still waits then. */
  requestNextFrame(): void {
    getZoomStepBudget(this.layer.context).onFrameEnd(this.updateWaitingLayer);
  }

  finalize(): void {
    const {layerManager} = this.layer.context;
    this.isFinalized = true;
    clearTimeout(this.restTimer);
    this.restView = undefined;
    const updaters = coverUpdaters.get(layerManager);
    updaters?.delete(this);
    if (!updaters?.size) {
      coverViews.delete(layerManager);
      shownCovers.delete(layerManager);
    }
  }

  /** The shown covers with an old picture. deck.gl draws a dirty cover in any case. */
  private getOldCovers() {
    const {layerManager} = this.layer.context;
    const view = coverViews.get(layerManager);
    return [...(shownCovers.get(layerManager)?.covers ?? [])].flatMap(cover => {
      const picture = cover.renderViewport && coverPictures.get(cover.renderViewport);
      const {tile} = cover.targetLayer.props;
      return view && picture && cover.isActive && !cover.isDirty && isOldPicture(picture, view)
        ? [{cover, picture, tile}]
        : [];
    });
  }

  private readonly startRestTimer = (): void => {
    clearTimeout(this.restTimer);
    const {restView: view} = this;
    if (view) {
      this.restTimer = setTimeout(() => {
        coverViews.set(this.layer.context.layerManager, view);
        this.updateWaitingLayer();
      }, COVER_REST_DELAY);
    }
  };

  private readonly updateWaitingLayer = (): void => {
    if (!this.isFinalized && (this.hasWaitingTiles || this.getOldCovers().length > 0)) {
      this.layer.getCurrentLayer()?.setNeedsUpdate();
    }
  };
}

function isOldPicture({zoom, bearing, isOld}: CoverPicture, view: CoverView): boolean {
  return (
    Boolean(isOld) ||
    (zoom !== undefined && zoom !== view.zoom) ||
    (bearing !== undefined && bearing !== view.bearing)
  );
}
