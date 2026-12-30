// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// While a tile loads, a view draws its nearest loaded ancestor in its place. That ancestor is also below
// the loaded tiles next to it, so a translucent feature would be drawn twice there. MapLibre GL JS draws
// each pixel of a fill or a line from the tile of the highest zoom level: it writes the tiles into the
// stencil buffer, the highest level last. This module finds the parts of the world where a view draws a
// tile over another one, its covers. The shaders of the lower tile leave these parts out.

/** The most covers of a view. The uniforms of the shaders have space for this number. */
export const MAX_TILE_COVERS = 32;

/** The properties of a loaders.gl tile that this module reads. */
export type CoverTile = {
  index: {x: number; y: number; z: number};
  /** The nearest ancestor in the cache. */
  parent: CoverTile | null;
  content: unknown;
  contentState: string;
};

/**
 * A rectangle in the world, as shares of its width from its northwest corner. The edges of tiles have no
 * rounding errors in these units.
 */
export type WorldBox = {west: number; north: number; east: number; south: number};

/** One or more tiles of one zoom level, side by side, that a view draws over a tile of a lower level. */
export type TileCover = WorldBox & {
  tiles: readonly CoverTile[];
  /** The width of one of the tiles, as a share of the width of the world. */
  tileSize: number;
};

const NO_COVERS: readonly TileCover[] = [];

/** Whether a view draws an ancestor of a tile too. */
function hasDrawnAncestor(tile: CoverTile, drawn: ReadonlySet<CoverTile>): boolean {
  for (let {parent} = tile; parent; {parent} = parent) {
    if (drawn.has(parent)) {
      return true;
    }
  }
  return false;
}

/** Joins the tiles of one zoom level that are side by side: first those of a row, then equal rows. */
function joinTiles(tiles: readonly CoverTile[], z: number): TileCover[] {
  const count = 2 ** z;
  const rows: {x: number; y: number; width: number; height: number; tiles: CoverTile[]}[] = [];
  const sorted = [...tiles].sort((a, b) => a.index.y - b.index.y || a.index.x - b.index.x);
  for (const tile of sorted) {
    const {x, y} = tile.index;
    const last = rows[rows.length - 1];
    // On a globe, two meridians enclose a part of the sphere only if it is less than a half of it.
    if (last && last.y === y && last.x + last.width === x && 2 * (last.width + 1) < count) {
      last.width++;
      last.tiles.push(tile);
    } else {
      rows.push({x, y, width: 1, height: 1, tiles: [tile]});
    }
  }
  const boxes: typeof rows = [];
  for (const row of rows.sort((a, b) => a.x - b.x || a.width - b.width || a.y - b.y)) {
    const last = boxes[boxes.length - 1];
    if (last && last.x === row.x && last.width === row.width && last.y + last.height === row.y) {
      last.height++;
      last.tiles.push(...row.tiles);
    } else {
      boxes.push(row);
    }
  }
  return boxes.map(box => ({
    west: box.x / count,
    north: box.y / count,
    east: (box.x + box.width) / count,
    south: (box.y + box.height) / count,
    tiles: box.tiles,
    tileSize: 1 / count
  }));
}

const getArea = ({west, north, east, south}: WorldBox) => (east - west) * (south - north);

/**
 * The covers among the tiles that a view draws. A tile that did not load draws nothing, so its ancestor
 * stays visible there. An empty tile covers its ancestor.
 */
export function findTileCovers(tiles: readonly CoverTile[]): readonly TileCover[] {
  const drawn = new Set(tiles);
  const levels = new Map<number, CoverTile[]>();
  for (const tile of tiles) {
    if ((tile.content || tile.contentState === 'ready') && hasDrawnAncestor(tile, drawn)) {
      const {z} = tile.index;
      const level = levels.get(z);
      if (level) {
        level.push(tile);
      } else {
        levels.set(z, [tile]);
      }
    }
  }
  if (!levels.size) {
    return NO_COVERS;
  }
  // The smallest covers of a view with too many are left out: the lower tile shows through there.
  return [...levels]
    .flatMap(([z, level]) => joinTiles(level, z))
    .sort((a, b) => getArea(b) - getArea(a))
    .slice(0, MAX_TILE_COVERS);
}

/**
 * The covers of each view of a tile layer. The sublayers of all tiles share one object, and ask for the
 * covers when they draw: so the props of a sublayer do not change while the tiles around it load.
 */
export class TileCovers {
  /** The covers for each list of drawn tiles. */
  private readonly covers = new WeakMap<readonly CoverTile[], readonly TileCover[]>();

  /** `getDrawnTiles` returns the tiles that a view draws: a new list each time that they change. */
  constructor(
    private readonly getDrawnTiles: (viewId: string) => readonly CoverTile[] | undefined
  ) {}

  /** The covers over the tiles of a view that are wider than `tileSize`, a share of the world. */
  getCovers(viewId: string, tileSize = 1): readonly TileCover[] {
    const tiles = this.getDrawnTiles(viewId);
    if (!tiles) {
      return NO_COVERS;
    }
    let covers = this.covers.get(tiles);
    if (!covers) {
      covers = findTileCovers(tiles);
      this.covers.set(tiles, covers);
    }
    return covers.length ? covers.filter(cover => cover.tileSize < tileSize) : NO_COVERS;
  }
}
