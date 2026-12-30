// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {describe, expect, test} from 'vitest';
import {type CoverTile, findTileCovers, MAX_TILE_COVERS, type TileCover, TileCovers} from '../src/tile-covers';

type TileOptions = {parent?: CoverTile; contentState?: string; content?: unknown};

const createTile = (name: string, {parent, contentState = 'ready', content = []}: TileOptions = {}): CoverTile => {
  const [z, x, y] = name.split('/').map(Number);
  return {index: {x, y, z}, parent: parent ?? null, content, contentState};
};

/** A cover as `{zoom level}: {west}/{north} {width}x{height}`, in tiles of its zoom level. */
const format = ({west, north, east, south, tileSize}: TileCover) =>
  `${-Math.log2(tileSize)}: ${west / tileSize}/${north / tileSize} ` +
  `${(east - west) / tileSize}x${(south - north) / tileSize}`;

const parent = createTile('4/2/2');

describe('findTileCovers', () => {
  test('returns nothing for tiles without a drawn ancestor', () => {
    // Zoom levels can differ in one view, next to each other. The ancestor of the last tile is loaded, but not drawn.
    const tiles = [parent, createTile('5/6/6'), createTile('5/7/6', {parent: createTile('4/3/3')})];
    expect(findTileCovers(tiles)).toEqual([]);
  });

  test('joins tiles that are side by side', () => {
    const tiles = ['5/4/4', '5/5/4', '5/4/5'].map(name => createTile(name, {parent}));
    const covers = findTileCovers([parent, ...tiles]);
    expect(covers.map(format)).toEqual(['5: 4/4 2x1', '5: 4/5 1x1']);
    expect(covers.map(cover => cover.tiles)).toEqual([tiles.slice(0, 2), tiles.slice(2)]);
  });

  test('joins the tiles of a view into few boxes', () => {
    const ancestor = createTile('3/3/3');
    const names = Array.from({length: 24}, (_, index) => `8/${100 + (index % 6)}/${98 + Math.floor(index / 6)}`);
    const tiles = names.filter(name => name !== '8/102/99').map(name => createTile(name, {parent: ancestor}));
    expect(findTileCovers([ancestor, ...tiles]).map(format)).toEqual([
      '8: 100/100 6x2',
      '8: 100/98 6x1',
      '8: 103/99 3x1',
      '8: 100/99 2x1'
    ]);
  });

  test('finds the covers of each zoom level', () => {
    const child = createTile('5/4/4', {parent});
    const grandchildren = ['6/8/8', '6/10/10'].map((name, index) =>
      createTile(name, {parent: index ? parent : child})
    );
    expect(findTileCovers([parent, child, ...grandchildren]).map(format)).toEqual([
      '5: 4/4 1x1',
      '6: 8/8 1x1',
      '6: 10/10 1x1'
    ]);
  });

  test('a tile that failed does not cover its ancestor, and an empty tile does', () => {
    const failed = createTile('5/4/4', {parent, content: null, contentState: 'failed'});
    const empty = createTile('5/5/5', {parent, content: null});
    // A tile that loads again still draws its content.
    const reloading = createTile('5/5/4', {parent, contentState: 'expired'});
    expect(findTileCovers([parent, failed, empty, reloading]).map(format)).toEqual(['5: 5/4 1x2']);
  });

  test('no box has a half of the world or more', () => {
    const world = createTile('0/0/0');
    const tiles = Array.from({length: 8}, (_, x) => createTile(`3/${x}/0`, {parent: world}));
    expect(findTileCovers([world, ...tiles]).map(format)).toEqual(['3: 0/0 3x1', '3: 3/0 3x1', '3: 6/0 2x1']);
  });

  test('keeps the largest boxes past the limit', () => {
    const ancestor = createTile('0/0/0');
    const single = Array.from({length: MAX_TILE_COVERS}, (_, index) => createTile(`8/${2 * index}/0`, {parent: ancestor}));
    const pair = [createTile('8/10/9', {parent: ancestor}), createTile('8/11/9', {parent: ancestor})];
    const covers = findTileCovers([ancestor, ...single, ...pair]);
    expect(covers).toHaveLength(MAX_TILE_COVERS);
    expect(format(covers[0])).toBe('8: 10/9 2x1');
  });
});

describe('TileCovers', () => {
  test('returns the covers of a view over the tiles of a zoom level', () => {
    const child = createTile('5/4/4', {parent});
    const drawn: Record<string, readonly CoverTile[]> = {main: [parent, child], inset: [parent]};
    const covers = new TileCovers(viewId => drawn[viewId]);
    expect(covers.getCovers('main', 1 / 16).map(format)).toEqual(['5: 4/4 1x1']);
    expect(covers.getCovers('main', 1 / 32)).toEqual([]);
    expect(covers.getCovers('inset', 1 / 16)).toEqual([]);
    expect(covers.getCovers('other', 1 / 16)).toEqual([]);
    drawn.main = [child];
    expect(covers.getCovers('main', 1 / 16)).toEqual([]);
    drawn.main = [parent, child];
    expect(covers.getCovers('main', 1 / 16).map(format)).toEqual(['5: 4/4 1x1']);
  });
});
