// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {_Tile2DHeader as Tile2DHeader} from '@deck.gl/geo-layers';

// The tiles that a raster layer draws, and how they change into each other when the zoom changes, by
// the rules of MapLibre GL JS (`updateFadingTiles` in its `tile_manager_raster.ts`).

/** A tile's position in its pyramid. */
type TileIndex = {x: number; y: number; z: number};

/** The tile that another tile fades from or into. */
export type RasterFadeParent = {
  /** A tile of a lower zoom level, which contains the tile that fades. */
  tile: Tile2DHeader;
  /** The texture coordinates of the fading tile's top left corner in the image of `tile`. */
  topLeft: [number, number];
  /** The size of the fading tile in the image of `tile`: `2 ** -levels`. */
  scale: number;
};

/** The fade of one tile. */
export type RasterFade = {
  /** The time when the fade started, in milliseconds. */
  start: number;
  /** The `raster-fade-duration`, in milliseconds. */
  duration: number;
  /** The tile of the other image, or null for a tile that fades in from transparent. */
  parent: RasterFadeParent | null;
  /** Whether the tile fades out into `parent` (the view zoomed out). Else it fades in from it. */
  isDeparting: boolean;
};

/**
 * The parts of a tile where the view draws a tile of a higher zoom level, one bit for each of 8 x 8
 * cells: the rows from north to south, and each row from west to east. The first number has the four
 * rows in the north.
 */
export type CoveredCells = readonly [north: number, south: number];

/** The most zoom levels from a tile to the ancestor that it fades from, as in MapLibre GL JS. */
const MAX_ANCESTOR_LEVELS = 5;

/** The most zoom levels from a tile to the descendants that fade out into it, as in MapLibre GL JS. */
const MAX_DESCENDANT_LEVELS = 2;

/** The cells on each side of a tile in `CoveredCells`. */
const CELLS_PER_SIDE = 8;

const NO_COVERED_CELLS: CoveredCells = [0, 0];

function getZoom(tile: Tile2DHeader): number {
  return (tile.index as TileIndex).z;
}

/** Whether a tile has an image, or will not get one. */
function isSettled(tile: Tile2DHeader): boolean {
  return tile.isLoaded || Boolean(tile.content);
}

/** The nearest cached ancestor of a tile that passes a test. */
function findAncestor(
  tile: Tile2DHeader,
  isMatch: (ancestor: Tile2DHeader) => boolean
): Tile2DHeader | null {
  for (let ancestor = tile.parent; ancestor; ancestor = ancestor.parent) {
    if (isMatch(ancestor)) {
      return ancestor;
    }
  }
  return null;
}

/** Adds the nearest descendants that pass a test. Returns the part of the tile that they cover. */
function addDescendants(
  tile: Tile2DHeader,
  tiles: Set<Tile2DHeader>,
  isMatch: (descendant: Tile2DHeader) => boolean
): number {
  let part = 0;
  for (const child of tile.children || []) {
    if (isMatch(child)) {
      tiles.add(child);
    }
    const childPart = isMatch(child) ? 1 : addDescendants(child, tiles, isMatch);
    part += childPart * 4 ** (getZoom(tile) - getZoom(child));
  }
  return part;
}

/**
 * The tiles to draw for the selected tiles. While a selected tile loads, the tiles of higher zoom
 * levels that the view draws there stay. The nearest loaded ancestor is below them if they do not
 * cover all of the tile.
 */
function getVisibleTiles(
  selectedTiles: readonly Tile2DHeader[],
  drawnTiles: ReadonlySet<Tile2DHeader>
): Set<Tile2DHeader> {
  const visibleTiles = new Set<Tile2DHeader>();
  for (const tile of selectedTiles) {
    if (isSettled(tile)) {
      visibleTiles.add(tile);
    } else if (addDescendants(tile, visibleTiles, child => drawnTiles.has(child)) < 1) {
      const ancestor = findAncestor(tile, isSettled);
      if (ancestor) {
        visibleTiles.add(ancestor);
      } else {
        addDescendants(tile, visibleTiles, isSettled);
      }
    }
  }
  return visibleTiles;
}

/**
 * The tiles at the edges of the view: those whose top left corner is the first or the last one from
 * west to east, or from north to south, as in MapLibre GL JS.
 */
function getEdgeTiles(tiles: readonly Tile2DHeader[]): Set<Tile2DHeader> {
  // In shares of the world, because a globe has tiles of several zoom levels.
  const corners = tiles.map(tile => {
    const {x, y, z} = tile.index as TileIndex;
    return [x * 2 ** -z, y * 2 ** -z];
  });
  const limits = [0, 1].map(axis => {
    const values = corners.map(corner => corner[axis]);
    return [Math.min(...values), Math.max(...values)];
  });
  return new Set(
    tiles.filter((_, i) => corners[i].some((value, axis) => limits[axis].includes(value)))
  );
}

/** The part of the image of `parent` that covers a tile. */
function getRasterFadeParent(tile: Tile2DHeader, parent: Tile2DHeader): RasterFadeParent {
  const {x, y, z} = tile.index as TileIndex;
  const scale = 2 ** (getZoom(parent) - z);
  return {tile: parent, topLeft: [(x * scale) % 1, (y * scale) % 1], scale};
}

/** Adds the part of each cell of `lowerTile` that a tile of a higher zoom level covers. */
function addCoveredParts(parts: number[], tile: Tile2DHeader, lowerTile: Tile2DHeader): void {
  const {x, y, z} = tile.index as TileIndex;
  const lower = lowerTile.index as TileIndex;
  const scale = 2 ** (z - lower.z);
  // The size of the tile in cells: less than 1 for a tile more than three zoom levels higher.
  const size = CELLS_PER_SIDE / scale;
  const west = (x - lower.x * scale) * size;
  const north = (y - lower.y * scale) * size;
  for (let row = Math.floor(north); row < north + size; row++) {
    for (let column = Math.floor(west); column < west + size; column++) {
      parts[row * CELLS_PER_SIDE + column] += Math.min(1, size * size);
    }
  }
}

/**
 * Selects the tiles that a raster tile layer draws, starts their fades, and finds the parts where they
 * cover each other. `update` is a `refinementStrategy` of a deck.gl `Tileset2D`, which calls it at each
 * update for one view: a `TileLayer` has the tiles of one view.
 */
export class RasterTileRefinement {
  /** The `raster-fade-duration`, in milliseconds. 0 draws tiles at once. */
  duration = 0;
  /** Returns the time of the fades, in milliseconds. */
  clock: () => number = () => performance.now();

  /** The tiles whose images the view draws since the last update. */
  private drawnTiles: ReadonlySet<Tile2DHeader> = new Set();
  private fades: ReadonlyMap<Tile2DHeader, RasterFade> = new Map();
  /** The selected tiles without an image that are, or were, at the edge of the view. */
  private loadingEdgeTiles: ReadonlySet<Tile2DHeader> = new Set();
  private readonly coveredCells = new WeakMap<Tile2DHeader, CoveredCells>();

  /** Sets `isVisible` of all cached tiles from their `isSelected`. */
  update(tiles: readonly Tile2DHeader[]): void {
    const selectedTiles = tiles.filter(tile => tile.isSelected);
    const visibleTiles = getVisibleTiles(selectedTiles, this.drawnTiles);
    this.fades =
      this.duration > 0 ? this.getFades(tiles, selectedTiles, visibleTiles) : new Map();
    for (const tile of this.drawnTiles) {
      // A tile that left the cache stays in the render list of deck.gl for some time.
      tile.isVisible = false;
    }
    for (const tile of tiles) {
      tile.isVisible = visibleTiles.has(tile) || this.fades.has(tile);
    }
    this.drawnTiles = new Set(tiles.filter(tile => tile.isVisible && tile.content));
    const edgeTiles = getEdgeTiles(selectedTiles);
    this.loadingEdgeTiles = new Set(
      selectedTiles.filter(
        tile => !tile.content && (edgeTiles.has(tile) || this.loadingEdgeTiles.has(tile))
      )
    );
    this.updateCoveredCells();
  }

  /** The fade of a tile, until the first update after its end. */
  getFade(tile: Tile2DHeader): RasterFade | null {
    return this.fades.get(tile) ?? null;
  }

  /** The parts of a tile that other tiles cover. The object stays the same while they do. */
  getCoveredCells(tile: Tile2DHeader): CoveredCells {
    return this.coveredCells.get(tile) ?? NO_COVERED_CELLS;
  }

  /** The fades that go on at this time, and the fades that start now. */
  private getFades(
    tiles: readonly Tile2DHeader[],
    selectedTiles: readonly Tile2DHeader[],
    visibleTiles: ReadonlySet<Tile2DHeader>
  ): Map<Tile2DHeader, RasterFade> {
    const departingTiles = this.getDepartingTiles(tiles, visibleTiles);
    const newTiles = new Set(departingTiles.values());
    const start = this.clock();
    const {duration} = this;
    const fades = new Map<Tile2DHeader, RasterFade>();
    const addFade = (tile: Tile2DHeader, fade: RasterFade) => {
      if (start - fade.start < duration) {
        fades.set(tile, fade.duration === duration ? fade : {...fade, duration});
      }
    };
    for (const [tile, newTile] of departingTiles) {
      const last = this.fades.get(tile);
      const isRunning = last?.isDeparting && last.parent?.tile === newTile;
      const parent = getRasterFadeParent(tile, newTile);
      addFade(tile, isRunning ? last : {start, duration, parent, isDeparting: true});
    }
    for (const tile of selectedTiles.filter(({content}) => content)) {
      const last = this.fades.get(tile);
      if (this.drawnTiles.has(tile) && !last?.isDeparting) {
        // A tile that the view draws already goes on.
        if (last) {
          addFade(tile, last);
        }
        continue;
      }
      const ancestor = findAncestor(tile, candidate => this.drawnTiles.has(candidate));
      if (ancestor && getZoom(tile) - getZoom(ancestor) <= MAX_ANCESTOR_LEVELS) {
        const parent = getRasterFadeParent(tile, ancestor);
        addFade(tile, {start, duration, parent, isDeparting: false});
      } else if (this.loadingEdgeTiles.has(tile) && !newTiles.has(tile)) {
        addFade(tile, {start, duration, parent: null, isDeparting: false});
      }
    }
    return fades;
  }

  /**
   * The tiles that the view drew and does not need any more, because a tile of a lower zoom level has
   * loaded, each with that tile. They are the children of the new tile, or its grandchildren if the
   * view drew no children.
   */
  private getDepartingTiles(
    tiles: readonly Tile2DHeader[],
    visibleTiles: ReadonlySet<Tile2DHeader>
  ): Map<Tile2DHeader, Tile2DHeader> {
    const departingTiles = new Map<Tile2DHeader, Tile2DHeader>();
    /** The zoom levels from each new tile to the nearest tiles that the view drew. */
    const nearestLevels = new Map<Tile2DHeader, number>();
    const lastTiles = tiles.filter(tile => this.drawnTiles.has(tile) && !visibleTiles.has(tile));
    for (const tile of lastTiles.sort((a, b) => getZoom(a) - getZoom(b))) {
      const newTile = findAncestor(tile, ancestor => ancestor.isSelected);
      if (newTile?.content) {
        const levels = getZoom(tile) - getZoom(newTile);
        nearestLevels.set(newTile, nearestLevels.get(newTile) ?? levels);
        if (levels <= MAX_DESCENDANT_LEVELS && levels === nearestLevels.get(newTile)) {
          departingTiles.set(tile, newTile);
        }
      }
    }
    return departingTiles;
  }

  private updateCoveredCells(): void {
    /** The part of each cell that other tiles cover, for the tiles below other tiles. */
    const coveredParts = new Map<Tile2DHeader, number[]>();
    for (const tile of this.drawnTiles) {
      const lowerTile = findAncestor(tile, ancestor => this.drawnTiles.has(ancestor));
      if (lowerTile) {
        const parts = coveredParts.get(lowerTile) ?? new Array<number>(CELLS_PER_SIDE ** 2).fill(0);
        coveredParts.set(lowerTile, parts);
        addCoveredParts(parts, tile, lowerTile);
      }
    }
    for (const tile of this.drawnTiles) {
      const cells: [number, number] = [0, 0];
      coveredParts.get(tile)?.forEach((part, cell) => {
        if (part >= 1) {
          cells[cell >> 5] += 2 ** (cell & 31);
        }
      });
      const lastCells = this.getCoveredCells(tile);
      if (cells.some((rows, i) => rows !== lastCells[i])) {
        this.coveredCells.set(tile, cells);
      }
    }
  }
}
