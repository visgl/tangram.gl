// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {_CustomProjectionViewport as CustomProjectionViewport} from '@deck.gl/core';
import {projectionEngine} from '@math.gl/geospatial/projection';
import {describe, expect, test} from 'vitest';
import {getDistance, getTileEdges, ProjectedTileClipExtension} from '../src/projected-tile-clip-extension';
import {lngLatToMercatorWorld, MERCATOR_WORLD_SIZE, mercatorWorldToLngLat} from '../src/projected-viewport';
import {type CoverTile, TileCovers} from '../src/tile-covers';
import {CONUS_ALBERS_PROJ} from '../../../test/projection-reference';

const PROJECTIONS: [name: string, crs: string, center: [number, number]][] = [
  ['UTM zone 32N', 'EPSG:32632', [10.5, 48]],
  ['Conus Albers', CONUS_ALBERS_PROJ, [-80, 40]],
  ['polar stereographic', '+proj=stere +lat_0=90 +lat_ts=71 +lon_0=0 +datum=WGS84 +units=m +no_defs', [20, 75]]
];

const createViewport = async (crs: string, [longitude, latitude]: [number, number]) =>
  new CustomProjectionViewport({
    crs: await projectionEngine.getCRS(crs),
    center: [longitude, latitude, 0],
    zoom: 4,
    width: 512,
    height: 512
  });

/** The tile of a zoom level at a position. */
function getTile(lngLat: [number, number], z: number) {
  const [x, y] = lngLatToMercatorWorld(lngLat).map(value => (value / MERCATOR_WORLD_SIZE) * 2 ** z);
  return {index: {x: Math.floor(x), y: Math.floor(2 ** z - y), z}};
}

/** The edges in the uniforms of a tile: its own, and those of the drawn tiles over it. */
function getEdgeUniforms(tile: CoverTile, drawnTiles: CoverTile[], viewport: CustomProjectionViewport): unknown[] {
  let edges: unknown[] = [];
  const layer = {
    context: {device: {type: 'webgl'}, viewport},
    props: {projectedTile: tile, hasProjectedTileBuffer: true, tileCovers: new TileCovers(() => drawnTiles)},
    projectPosition: () => [0, 0, 0],
    setShaderModuleProps: ({projectedTileClip}: any) => (edges = projectedTileClip.edges)
  };
  ProjectedTileClipExtension.prototype.draw.call(layer as any, {});
  return edges;
}

describe.each(PROJECTIONS)('%s', (_name, crs, center) => {
  test.each([4, 5, 8, 14])('a tile of level %d has the points between its edges', async z => {
    const viewport = await createViewport(crs, center);
    const tile = getTile(center, z);
    const {edges, sides} = getTileEdges(tile, viewport)!;
    const size = MERCATOR_WORLD_SIZE / 2 ** z;
    const wrong: number[][] = [];
    // The tile and a quarter of its neighbors, without the edges
    const shares = Array.from({length: 31}, (_, index) => -0.24 + index * 0.05);
    for (const column of shares) {
      for (const row of shares) {
        const world = [size * (tile.index.x + column), MERCATOR_WORLD_SIZE - size * (tile.index.y + row)];
        const [x, y] = viewport.projectPosition([...mercatorWorldToLngLat(world), 0]);
        const isInside = edges.every((edge, index) => getDistance(edge, [x, y]) * sides[index] > 0);
        if (isInside !== [column, row].every(share => share > 0 && share < 1)) {
          wrong.push([column, row]);
        }
      }
    }
    expect(wrong).toEqual([]);
  });

  test('two tiles have the same numbers for the edge between them', async () => {
    const viewport = await createViewport(crs, center);
    const {x, y, z} = getTile(center, 5).index;
    const [tile, east, south] = [[x, y], [x + 1, y], [x, y + 1]].map(
      ([column, row]) => getTileEdges({index: {x: column, y: row, z}}, viewport)!
    );
    // The edges are those of the west, east, north and south.
    expect(tile.edges[1]).toEqual(east.edges[0]);
    expect(tile.sides[1]).toBe(-east.sides[0]);
    expect(tile.edges[3]).toEqual(south.edges[2]);
    expect(tile.sides[3]).toBe(-south.sides[2]);
  });

  test('a tile ends where its children start', async () => {
    const viewport = await createViewport(crs, center);
    const createTile = (index: CoverTile['index'], parent: CoverTile | null): CoverTile =>
      ({index, parent, content: [], contentState: 'ready'});
    const {x, y, z} = getTile(center, 4).index;
    const tile = createTile({x, y, z}, null);
    const children = [[0, 0], [1, 0], [0, 1]].map(([column, row]) =>
      createTile({x: 2 * x + column, y: 2 * y + row, z: z + 1}, tile)
    );
    const [own, ...edges] = [tile, ...children].map(drawn => getEdgeUniforms(drawn, [tile, ...children], viewport));
    expect(own.slice(8)).toEqual(edges.flat());
  });

  test('the world is not cut', async () => {
    const viewport = await createViewport(crs, center);
    expect(getTileEdges({index: {x: 0, y: 0, z: 0}}, viewport)).toBeNull();
  });
});

test('a tile that is not in the area of the projection is not cut', async () => {
  const viewport = await createViewport('EPSG:32632', [10.5, 48]);
  expect(getTileEdges(getTile([150, 48], 5), viewport)).toBeNull();
  // The area ends at longitude 39, in this tile.
  expect(getTileEdges(getTile([39, 48], 4), viewport)).toBeNull();
});
