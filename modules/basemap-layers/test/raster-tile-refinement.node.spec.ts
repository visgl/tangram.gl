// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {describe, expect, test} from 'vitest';
import {RasterTileRefinement} from '../src/raster-tile-refinement.ts';

/** The fields of a loaders.gl tile that the refinement reads. */
type TestTile = {
  id: string;
  index: {x: number; y: number; z: number};
  parent: TestTile | null;
  children: TestTile[];
  isSettled: boolean;
  content: string | null;
};

const DURATION = 300;

/** The id of the tile `levels` zoom levels above a tile. */
function getAncestorId(id: string, levels: number): string {
  const [z, x, y] = id.split('/').map(Number);
  return `${z - levels}/${x >> levels}/${y >> levels}`;
}

/** The ids of the tiles `levels` zoom levels below a tile, row by row from the north west. */
function getDescendantIds(id: string, levels = 1): string[] {
  const [z, x, y] = id.split('/').map(Number);
  const size = 2 ** levels;
  return Array.from(
    {length: size * size},
    (_, i) => `${z + levels}/${x * size + (i % size)}/${y * size + Math.floor(i / size)}`
  );
}

/** The ids of a block of tiles of one zoom level. */
function getBlockIds(z: number, west: number, north: number, size: number): string[] {
  return Array.from(
    {length: size * size},
    (_, i) => `${z}/${west + (i % size)}/${north + Math.floor(i / size)}`
  );
}

/** The cached tiles of one layer, as a loaders.gl `Tileset2D` keeps them, a view and a clock. */
class TestTileset {
  readonly refinement = new RasterTileRefinement();
  private readonly cache = new Map<string, TestTile>();
  private selectedTiles: TestTile[] = [];
  private time = 1000;
  /** Whether the last update changed what the view draws. */
  hasChanged = false;

  constructor(duration = DURATION) {
    this.refinement.duration = duration;
    this.refinement.clock = () => this.time;
  }

  get(id: string): TestTile {
    return this.cache.get(id)!;
  }

  /** Changes the view, so that it selects these tiles. */
  select(...ids: string[]): void {
    for (const id of ids.filter(candidate => !this.cache.has(candidate))) {
      const [z, x, y] = id.split('/').map(Number);
      const tile = {id, index: {x, y, z}, parent: null, children: [], isSettled: false, content: null};
      this.cache.set(id, tile);
    }
    this.selectedTiles = [...this.cache.values()].filter(({id}) => ids.includes(id));
    for (const tile of this.cache.values()) {
      tile.children = [];
    }
    for (const tile of this.cache.values()) {
      const levels = Array.from({length: tile.index.z}, (_, i) => i + 1);
      const ancestors = levels.map(level => this.cache.get(getAncestorId(tile.id, level)));
      tile.parent = ancestors.find(Boolean) ?? null;
      tile.parent?.children.push(tile);
    }
    this.update();
  }

  /** Gives images to tiles that the view selected. */
  load(...ids: string[]): void {
    for (const id of ids) {
      Object.assign(this.get(id), {isSettled: true, content: `image ${id}`});
    }
    this.update();
  }

  /** Selects tiles that load at once. */
  show(...ids: string[]): void {
    this.select(...ids);
    this.load(...ids);
  }

  wait(milliseconds: number): void {
    this.time += milliseconds;
    this.update();
  }

  /** Removes a tile from the cache. */
  remove(id: string): void {
    this.cache.delete(id);
    this.update();
  }

  /** The tiles that the view draws. */
  getVisibleIds(): string[] {
    return [...this.cache.values()]
      .filter(tile => tile.content && this.refinement.isTileVisible(tile as any))
      .map(({id}) => id);
  }

  /** The fade of a tile in words, or null. */
  getFade(id: string): string | null {
    const fade = this.refinement.getFade(this.get(id) as any);
    const parentId = fade?.parent && (fade.parent.tile as unknown as TestTile).id;
    return fade && `${fade.isDeparting ? 'into' : 'from'} ${parentId ?? 'transparent'}`;
  }

  /** The covered cells of a tile, one text for each row from the north. */
  getCoveredRows(id: string): string[] {
    const words = this.refinement.getCoveredCells(this.get(id) as any);
    return Array.from({length: 8}, (_, row) =>
      Array.from({length: 8}, (__, column) =>
        (words[row >> 2] >>> (column + 8 * (row & 3))) & 1 ? '#' : '.'
      ).join('')
    );
  }

  private update(): void {
    this.hasChanged = this.refinement.update([...this.cache.values()] as any, this.selectedTiles as any);
  }
}

const PARENT = '3/2/1';
const CHILDREN = getDescendantIds(PARENT);

describe('the tiles that a raster layer draws', () => {
  test('a tile that loads shows its nearest loaded ancestor', () => {
    const tileset = new TestTileset();
    tileset.show(getAncestorId(PARENT, 1));
    tileset.select(PARENT);
    tileset.select(...CHILDREN);
    expect(tileset.getVisibleIds()).toEqual([getAncestorId(PARENT, 1)]);
  });

  test('after a zoom out, the drawn tiles stay until the new tile loads', () => {
    const tileset = new TestTileset();
    tileset.show(getAncestorId(PARENT, 1));
    tileset.show(...CHILDREN);
    tileset.select(PARENT);
    // Not the ancestor, which is in the cache and has a lower resolution.
    expect(tileset.getVisibleIds()).toEqual(CHILDREN);
  });

  test('an ancestor fills the parts that the drawn tiles do not cover', () => {
    const tileset = new TestTileset();
    const ancestor = getAncestorId(PARENT, 1);
    tileset.show(ancestor);
    tileset.show(CHILDREN[0], CHILDREN[1]);
    tileset.select(PARENT);
    expect(tileset.getVisibleIds()).toEqual([ancestor, CHILDREN[0], CHILDREN[1]]);
  });

  test('without an ancestor, the cached descendants show', () => {
    const tileset = new TestTileset();
    tileset.show(...CHILDREN);
    tileset.show('3/7/7');
    tileset.select(PARENT);
    expect(tileset.getVisibleIds()).toEqual(CHILDREN);
  });

  test('a tile that left the cache does not show', () => {
    const tileset = new TestTileset();
    tileset.show(...CHILDREN);
    tileset.show(PARENT);
    const tile = tileset.get(CHILDREN[0]) as any;
    expect(tileset.refinement.isTileVisible(tile)).toBe(true);
    tileset.remove(CHILDREN[0]);
    expect(tileset.refinement.isTileVisible(tile)).toBe(false);
    expect(tileset.getVisibleIds()).toEqual([...CHILDREN.slice(1), PARENT]);
  });

  test('an update tells whether the view must draw again', () => {
    const tileset = new TestTileset();
    tileset.show(PARENT);
    tileset.wait(DURATION);
    tileset.wait(1);
    expect(tileset.hasChanged).toBe(false);
    // A tile without an image, and then its fade, the end of the fade, and nothing.
    tileset.select(...CHILDREN);
    tileset.load(CHILDREN[0]);
    expect(tileset.hasChanged).toBe(true);
    tileset.wait(1);
    expect(tileset.hasChanged).toBe(false);
    tileset.wait(DURATION);
    expect(tileset.hasChanged).toBe(true);
    tileset.wait(1);
    expect(tileset.hasChanged).toBe(false);
  });

  test('the cache must keep the tiles that a view draws, and those that they fade from', () => {
    const tileset = new TestTileset();
    const getUsedIds = () => tileset.refinement.getUsedTiles().map(tile => (tile as any).id);
    tileset.show(PARENT);
    tileset.wait(DURATION);
    tileset.show(...CHILDREN);
    expect(new Set(getUsedIds())).toEqual(new Set([PARENT, ...CHILDREN]));
    tileset.wait(DURATION);
    expect(getUsedIds()).toEqual(CHILDREN);
  });

  test('a layer without selected tiles draws nothing', () => {
    const tileset = new TestTileset();
    tileset.show(PARENT);
    tileset.select();
    expect(tileset.getVisibleIds()).toEqual([]);
    tileset.select(PARENT);
    expect(tileset.getVisibleIds()).toEqual([PARENT]);
    expect(tileset.getFade(PARENT)).toBeNull();
  });
});

describe('the fades of raster tiles', () => {
  const BLOCK = getBlockIds(4, 5, 5, 3);
  const MIDDLE = BLOCK[4];

  test('tiles that load at the edge of the view fade in from transparent', () => {
    const tileset = new TestTileset();
    tileset.show(...BLOCK);
    for (const id of BLOCK) {
      expect(tileset.getFade(id), id).toBe(id === MIDDLE ? null : 'from transparent');
    }
    tileset.wait(DURATION - 1);
    expect(tileset.getFade(BLOCK[0])).toBe('from transparent');
    tileset.wait(1);
    expect(BLOCK.map(id => tileset.getFade(id))).toEqual(BLOCK.map(() => null));
  });

  test('in a view with several zoom levels, the edge is as in MapLibre GL JS', () => {
    const tileset = new TestTileset();
    // MapLibre compares the top left corners of the tiles. The corner of 2/3/1 is not the last one.
    tileset.show('2/2/0', '2/3/0', '2/2/1', '2/3/1', '3/6/4', '3/7/4');
    expect(tileset.getFade('2/3/1')).toBeNull();
    for (const id of ['2/2/0', '2/3/0', '2/2/1', '3/6/4', '3/7/4']) {
      expect(tileset.getFade(id), id).toBe('from transparent');
    }
  });

  test('a tile that was at the edge when it started to load fades in', () => {
    const tileset = new TestTileset();
    tileset.show(...BLOCK);
    tileset.select(...getBlockIds(4, 6, 5, 3));
    const late = '4/8/6';
    expect(tileset.get(late).isSettled).toBe(false);
    // The view moves on, and the tile is in its middle.
    tileset.select(...getBlockIds(4, 7, 5, 3));
    tileset.load(late);
    expect(tileset.getFade(late)).toBe('from transparent');
  });

  test('a tile from the cache shows at once', () => {
    const tileset = new TestTileset();
    tileset.show(...BLOCK);
    tileset.show(...getBlockIds(4, 9, 5, 3));
    tileset.select(...BLOCK);
    expect(BLOCK.map(id => tileset.getFade(id))).toEqual(BLOCK.map(() => null));
  });

  test('after a zoom in, tiles fade in from the ancestor that the view drew', () => {
    const tileset = new TestTileset();
    tileset.show(PARENT);
    tileset.wait(DURATION);
    tileset.select(...CHILDREN);
    tileset.load(CHILDREN[0]);
    tileset.wait(100);
    tileset.load(CHILDREN[3]);
    expect(CHILDREN.map(id => tileset.get(id).isSettled && tileset.getFade(id))).toEqual([
      `from ${PARENT}`,
      false,
      false,
      `from ${PARENT}`
    ]);
    const [first, last] = [CHILDREN[0], CHILDREN[3]].map(
      id => tileset.refinement.getFade(tileset.get(id) as any)!
    );
    expect(last.start - first.start).toBe(100);
    expect(first).toMatchObject({duration: DURATION, parent: {topLeft: [0, 0], scale: 0.5}});
    expect(last.parent).toMatchObject({topLeft: [0.5, 0.5], scale: 0.5});
  });

  test.each([
    [5, 'from 2/1/1'],
    // As in MapLibre GL JS, the ancestor is too far away.
    [6, 'from transparent']
  ])('after a zoom in by %i levels, a tile fades in %s', (levels, fade) => {
    const tileset = new TestTileset();
    tileset.show('2/1/1');
    const [descendant] = getDescendantIds('2/1/1', levels);
    tileset.show(descendant);
    expect(tileset.getFade(descendant)).toBe(fade);
  });

  test('after a zoom out, the drawn tiles fade out into the new tile, which shows at once', () => {
    const tileset = new TestTileset();
    tileset.show(...CHILDREN);
    tileset.wait(DURATION);
    tileset.show(PARENT);
    expect(tileset.getFade(PARENT)).toBeNull();
    expect(CHILDREN.map(id => tileset.getFade(id))).toEqual(CHILDREN.map(() => `into ${PARENT}`));
    const fade = tileset.refinement.getFade(tileset.get(CHILDREN[1]) as any);
    expect(fade?.parent).toMatchObject({topLeft: [0.5, 0], scale: 0.5});
    tileset.wait(DURATION - 1);
    expect(tileset.getVisibleIds()).toEqual([...CHILDREN, PARENT]);
    // The fade goes on, and does not start again at each update.
    expect(tileset.refinement.getFade(tileset.get(CHILDREN[1]) as any)).toBe(fade);
    tileset.wait(1);
    expect(tileset.getVisibleIds()).toEqual([PARENT]);
    expect(CHILDREN.map(id => tileset.getFade(id))).toEqual(CHILDREN.map(() => null));
  });

  test('grandchildren fade out if there are no children', () => {
    const tileset = new TestTileset();
    const grandchildren = getDescendantIds(PARENT, 2);
    tileset.show(...grandchildren);
    tileset.show(PARENT);
    expect(tileset.getFade(grandchildren[7])).toBe(`into ${PARENT}`);

    const mixed = new TestTileset();
    mixed.show(CHILDREN[0], ...getDescendantIds(CHILDREN[1]));
    mixed.show(PARENT);
    expect(mixed.getVisibleIds()).toEqual([CHILDREN[0], PARENT]);
  });

  test('tiles three zoom levels away disappear at once', () => {
    const tileset = new TestTileset();
    tileset.show(...getDescendantIds(PARENT, 3));
    tileset.show(PARENT);
    expect(tileset.getVisibleIds()).toEqual([PARENT]);
  });

  test('each change of the zoom starts the fades again', () => {
    const tileset = new TestTileset();
    tileset.show(...CHILDREN);
    tileset.wait(DURATION);
    tileset.show(PARENT);
    tileset.wait(DURATION);
    for (let i = 0; i < 2; i++) {
      tileset.select(...CHILDREN);
      expect(tileset.getFade(CHILDREN[0])).toBe(`from ${PARENT}`);
      tileset.wait(DURATION);
      expect(tileset.getFade(CHILDREN[0])).toBeNull();
      tileset.select(PARENT);
      expect(tileset.getFade(CHILDREN[0])).toBe(`into ${PARENT}`);
      tileset.wait(DURATION);
    }
  });

  test('a zoom that turns back in the middle of a fade starts the other fade', () => {
    const tileset = new TestTileset();
    tileset.show(...CHILDREN);
    tileset.wait(DURATION);
    tileset.show(PARENT);
    tileset.wait(DURATION / 2);
    tileset.select(...CHILDREN);
    const fade = tileset.refinement.getFade(tileset.get(CHILDREN[0]) as any);
    expect(tileset.getFade(CHILDREN[0])).toBe(`from ${PARENT}`);
    tileset.wait(DURATION / 2);
    expect(tileset.refinement.getFade(tileset.get(CHILDREN[0]) as any)).toBe(fade);
  });

  test('a new duration applies to the fades that go on', () => {
    const tileset = new TestTileset();
    tileset.show(PARENT);
    tileset.wait(DURATION);
    tileset.show(...CHILDREN);
    const {start} = tileset.refinement.getFade(tileset.get(CHILDREN[0]) as any)!;
    tileset.refinement.duration = 1000;
    tileset.wait(DURATION);
    const fade = tileset.refinement.getFade(tileset.get(CHILDREN[0]) as any);
    expect(fade).toMatchObject({start, duration: 1000});
    tileset.refinement.duration = DURATION;
    tileset.wait(0);
    expect(tileset.getFade(CHILDREN[0])).toBeNull();
  });

  test('a duration of 0 changes the tiles at once', () => {
    const tileset = new TestTileset(0);
    tileset.show(...CHILDREN);
    tileset.show(PARENT);
    expect(tileset.getVisibleIds()).toEqual([PARENT]);
    tileset.select(...CHILDREN);
    expect(CHILDREN.map(id => tileset.getFade(id))).toEqual(CHILDREN.map(() => null));
  });
});

describe('the parts of a raster tile under other tiles', () => {
  const EMPTY = Array(8).fill('........');

  test('after a zoom in, an ancestor shows only where its descendants are not loaded', () => {
    const tileset = new TestTileset();
    tileset.show(PARENT);
    expect(tileset.getCoveredRows(PARENT)).toEqual(EMPTY);
    tileset.select(...CHILDREN);
    tileset.load(CHILDREN[0], CHILDREN[1], CHILDREN[2]);
    const cells = tileset.refinement.getCoveredCells(tileset.get(PARENT) as any);
    expect(tileset.getCoveredRows(PARENT)).toEqual([
      ...Array(4).fill('########'),
      ...Array(4).fill('####....')
    ]);
    tileset.wait(1);
    expect(tileset.refinement.getCoveredCells(tileset.get(PARENT) as any)).toBe(cells);
  });

  test('after a zoom out, the new tile shows only where no drawn tile fades out', () => {
    const tileset = new TestTileset();
    tileset.show(CHILDREN[3]);
    tileset.show(PARENT);
    expect(tileset.getCoveredRows(PARENT)).toEqual([
      ...Array(4).fill('........'),
      ...Array(4).fill('....####')
    ]);
    tileset.wait(DURATION);
    expect(tileset.getCoveredRows(PARENT)).toEqual(EMPTY);
  });

  test('tiles three zoom levels away cover one cell', () => {
    const tileset = new TestTileset(0);
    const descendants = getDescendantIds(PARENT, 3);
    tileset.show(PARENT);
    tileset.select(...descendants);
    tileset.load(descendants[0], descendants[8 * 5 + 6]);
    const expected = [...EMPTY];
    expected[0] = '#.......';
    expected[5] = '......#.';
    expect(tileset.getCoveredRows(PARENT)).toEqual(expected);
  });

  test('smaller tiles cover a cell together', () => {
    const tileset = new TestTileset(0);
    const cell = getDescendantIds(PARENT, 3)[8 * 7 + 7];
    const parts = getDescendantIds(cell);
    tileset.show(PARENT);
    tileset.select(...parts);
    tileset.load(...parts.slice(0, 3));
    expect(tileset.getCoveredRows(PARENT)).toEqual(EMPTY);
    tileset.select(...parts, CHILDREN[0]);
    tileset.load(parts[3]);
    expect(tileset.getCoveredRows(PARENT)).toEqual([...EMPTY.slice(0, 7), '.......#']);
  });
});
