// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {FilterContext, Viewport} from '@deck.gl/core';
import type {Tileset2DAdapter} from '@loaders.gl/tiles/tileset-2d';
import {tile2DDeckAdapter, TileLayer, _Tileset2D as Tileset2D} from '@deck.gl/geo-layers';
import {getAddedTileIndices} from './globe-tile-selection';
import {isGlobeViewport} from './is-globe-viewport';
import {
  DEFAULT_MAX_STRETCH,
  getProjectedTileIndices,
  getProjectedTileZoom
} from './projected-tile-selection';
import {isProjectedViewport} from './projected-viewport';
import {getTerrainFilterContext} from './terrain-culling';
import {type SourceTileBounds, filterTileIndicesByBounds} from './source-tiles';

function createBasemapTilesetAdapter(
  maxStretch: number,
  tileBounds: SourceTileBounds | null
): Tileset2DAdapter<Viewport> {
  return {
    ...tile2DDeckAdapter,
    getTileIndices(context) {
      const {viewState, extent, minZoom, maxZoom} = context;
      if (!isProjectedViewport(viewState)) {
        const selected = tile2DDeckAdapter.getTileIndices(context);
        const added = isGlobeViewport(viewState)
          ? getAddedTileIndices(viewState, selected, context, tileBounds)
          : [];
        return [...filterTileIndicesByBounds(selected, tileBounds), ...added];
      }
      const {visibleMinZoom, visibleMaxZoom} = context;
      if (viewState.zoom < (visibleMinZoom ?? -Infinity) || viewState.zoom > (visibleMaxZoom ?? Infinity)) {
        return [];
      }
      const z = getProjectedTileZoom(viewState, context);
      if (z === null) return [];
      const indices = getProjectedTileIndices(viewState, {z, extent, minZoom, maxZoom, maxStretch});
      return filterTileIndicesByBounds(indices, tileBounds);
    },
    // On a globe, the first and the last row of tiles go on to the poles. A pick there must not drop them.
    getTileCullBoundingBox(context, index) {
      const [isFirstRow, isLastRow] = [index.y <= 0, index.y >= 2 ** index.z - 1];
      const box = tile2DDeckAdapter.getTileBoundingBox(context, index);
      return (isFirstRow || isLastRow) && 'west' in box
        ? {...box, ...(isFirstRow && {north: 90}), ...(isLastRow && {south: -90})}
        : null;
    }
  };
}

type BasemapTilesetAdapter = ReturnType<typeof createBasemapTilesetAdapter>;

/**
 * The adapters of each stretch limit: one without bounds, and one for each bounds array. The
 * bounds arrays are held weakly, so an adapter is released with its source's bounds.
 */
const adapters = new Map<
  number,
  {unbounded: BasemapTilesetAdapter; bounded: WeakMap<SourceTileBounds, BasemapTilesetAdapter>}
>();

/**
 * The tile traversal of the basemap's shared tilesets: deck.gl's in a Web Mercator view, deck.gl's with the
 * tiles that it leaves out (see `getAddedTileIndices`) on a globe, and `getProjectedTileIndices` with
 * `maxStretch` (see `ProjectedTileSelectionOptions`) in a projected view. A tileset can serve views of all
 * kinds at once, so the view is tested at each traversal. With `tileBounds`, a source's `bounds` (see
 * `getSourceTileBounds`), the tiles outside them are not selected, so they are never requested. The same
 * limit and the same bounds array give the same adapter. The cache holds a bounds array weakly: pass the
 * array that `getSourceTileBounds` returns, which stays the same while the source's `bounds` do.
 */
export function getBasemapTilesetAdapter(
  maxStretch = DEFAULT_MAX_STRETCH,
  tileBounds: SourceTileBounds | null = null
): BasemapTilesetAdapter {
  let entry = adapters.get(maxStretch);
  if (!entry) {
    entry = {unbounded: createBasemapTilesetAdapter(maxStretch, null), bounded: new WeakMap()};
    adapters.set(maxStretch, entry);
  }
  if (!tileBounds) {
    return entry.unbounded;
  }
  let adapter = entry.bounded.get(tileBounds);
  if (!adapter) {
    adapter = createBasemapTilesetAdapter(maxStretch, tileBounds);
    entry.bounded.set(tileBounds, adapter);
  }
  return adapter;
}

/** `getBasemapTilesetAdapter` with the default stretch limit. */
export const basemapTilesetAdapter = getBasemapTilesetAdapter();

/** Default traversal for layers that own their DEM or flat tiles. */
export const demAdapter = basemapTilesetAdapter;

/**
 * A deck.gl `Tileset2D` that also selects Web Mercator tiles in a projected view, and the tiles that `Tileset2D`
 * leaves out on a globe. Pass it to a `TileLayer` as `TilesetClass`. In other views it selects as `Tileset2D`
 * does. With a `tileBounds` option (see `getSourceTileBounds`), the tiles outside the bounds are not selected.
 *
 * Its `minZoom` is a zoom of tiles, as the `minzoom` of a source is in MapLibre GL JS. With
 * `Tileset2D`, a `TileLayer` also compares it with the zoom of the view: at zoom 5, it draws no
 * tiles of zoom 6, unless it has an `extent`.
 */
export class ProjectedTileset2D<DataT = any, ViewStateT = Viewport> extends Tileset2D<
  DataT,
  ViewStateT
> {
  private selectionViewport: Viewport | null = null;

  /**
   * The zoom of the view below which a `TileLayer` draws nothing. Here, there is no such zoom,
   * because `getTileIndices` compares the `minZoom` with the zoom of the tiles. A view at zoom 5
   * draws the tiles of 256 pixels of zoom 6. In a projected view, the zoom of the view also has
   * another scale than that of a Web Mercator map.
   */
  get unroundedMinZoom(): undefined {
    return undefined;
  }

  getTileIndices(
    options: Parameters<Tileset2D<DataT, ViewStateT>['getTileIndices']>[0]
  ): ReturnType<Tileset2D<DataT, ViewStateT>['getTileIndices']> {
    const {tileBounds, hidden} = this.opts as {tileBounds?: SourceTileBounds | null; hidden?: boolean};
    // A hidden layer selects no tile, so none loads or draws. The cache keeps the loaded tiles.
    return filterTileIndicesByBounds(hidden ? [] : this.getViewTileIndices(options), tileBounds);
  }

  /** The tiles that cover the view, before the `tileBounds` are applied. */
  private getViewTileIndices(
    options: Parameters<Tileset2D<DataT, ViewStateT>['getTileIndices']>[0]
  ) {
    const {viewport} = options;
    this.selectionViewport = viewport || null;
    const {tileSize, zoomOffset, extent, visibleMinZoom, visibleMaxZoom} = this.opts;
    if (!viewport || !isProjectedViewport(viewport)) {
      const selected = super.getTileIndices(options);
      if (!viewport || !isGlobeViewport(viewport)) return selected;
      const {tileBounds} = this.opts as {tileBounds?: SourceTileBounds | null};
      const globeOptions = {...options, tileSize, zoomOffset, extent, visibleMinZoom, visibleMaxZoom};
      return [...selected, ...getAddedTileIndices(viewport, selected, globeOptions, tileBounds)];
    }
    const {maxStretch} = this.opts as {maxStretch?: number};
    const z = getProjectedTileZoom(viewport, {
      tileSize,
      zoomOffset,
      minZoom: options.minZoom,
      maxZoom: options.maxZoom,
      extent
    });
    return z === null
      ? []
      : getProjectedTileIndices(viewport, {
          z,
          extent,
          minZoom: options.minZoom,
          maxZoom: options.maxZoom,
          maxStretch
        });
  }

  /**
   * `Tileset2D` culls tiles outside the longitude/latitude box of the screen corners. In a
   * projected view a corner can lie outside the projection, without a longitude and latitude, and
   * the selection has tested each tile against the screen already. On a globe, the first and the last row
   * of tiles go on to the poles, outside of their boxes.
   */
  isTileVisible(...parameters: Parameters<Tileset2D<DataT, ViewStateT>['isTileVisible']>): boolean {
    const [{index}] = parameters;
    const viewport = this.selectionViewport;
    const isAtPole = index.y <= 0 || index.y >= 2 ** index.z - 1;
    if (viewport && (isProjectedViewport(viewport) || (isAtPole && isGlobeViewport(viewport)))) {
      return super.isTileVisible(parameters[0]);
    }
    return super.isTileVisible(...parameters);
  }
}

/**
 * A deck.gl `TileLayer` that hands its `maxStretch` (see `ProjectedTileSelectionOptions`) and its
 * `tileBounds` (see `getSourceTileBounds`) to a `ProjectedTileset2D`, its `TilesetClass`.
 */
export class ProjectedTileLayer<DataT = any, ExtraPropsT extends {} = {}> extends TileLayer<
  DataT,
  ExtraPropsT & {maxStretch?: number; tileBounds?: SourceTileBounds | null; hidden?: boolean}
> {
  static layerName = 'ProjectedTileLayer';
  static defaultProps = {
    TilesetClass: ProjectedTileset2D,
    maxStretch: DEFAULT_MAX_STRETCH,
    tileBounds: null,
    // A hidden layer selects no tiles, but keeps its tileset, its cache and its tile sublayers.
    // A style layer outside its `minzoom`/`maxzoom` is hidden, not removed: a removed tile layer
    // loses its tileset, and loads and builds all its tiles again when the zoom comes back.
    hidden: false
  };

  _getTilesetOptions() {
    return {
      ...super._getTilesetOptions(),
      maxStretch: this.props.maxStretch,
      tileBounds: this.props.tileBounds,
      hidden: this.props.hidden
    };
  }

  filterSubLayer(context: FilterContext): boolean {
    return super.filterSubLayer(getTerrainFilterContext(context));
  }
}
