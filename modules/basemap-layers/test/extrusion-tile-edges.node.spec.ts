// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/* eslint-disable import/no-extraneous-dependencies */
import {_GlobeViewport as GlobeViewport} from '@deck.gl/core';
import {testLayer} from '@deck.gl/test-utils/vitest';
import {NullDevice} from '@luma.gl/core/test-utils';
import {describe, expect, test} from 'vitest';
import {
  getExtrusionRowsInTile,
  getTileBoxInLngLat,
  hideCutRoofs,
  hideCutWalls,
  type TileBox
} from '../src/extrusion-tile-edges';
import {getGeoJsonTileFeatures} from '../src/geojson-source';
import {getBasemapLayers} from '../src/index.ts';
import {getTileFeaturesInLngLat} from '../src/projected-tile-data';

const BOX: TileBox = [0, 0, 10, 20];

/** A closed ring along the sides of a rectangle. */
const rectangle = (minX: number, minY: number, maxX: number, maxY: number) =>
  [[minX, minY], [maxX, minY], [maxX, maxY], [minX, maxY], [minX, minY]];
const row = (...rings: number[][][]) => ({geometry: {coordinates: rings}});

describe('getExtrusionRowsInTile', () => {
  test.each([
    ['west', rectangle(-5, 1, -1, 4)],
    ['east', rectangle(11, 1, 15, 4)],
    ['south', rectangle(1, -5, 4, -1)],
    ['north', rectangle(1, 21, 4, 25)],
    ['a corner', rectangle(11, 21, 15, 25)]
  ])('leaves out a polygon that is completely past the edge: %s', (_edge, ring) => {
    const inside = row(rectangle(1, 1, 4, 4));
    expect(getExtrusionRowsInTile([row(ring), inside], BOX)).toEqual([inside]);
  });

  test('keeps the polygons that an edge crosses or touches', () => {
    const rows = [
      row(rectangle(-5, 1, 4, 4)),
      row(rectangle(10, 1, 15, 4)),
      // Past two edges, but not completely past one of them.
      row([[-5, 15], [5, 25], [-5, 25], [-5, 15]]),
      // The hole is past an edge, and the outer ring is not.
      row(rectangle(1, 1, 30, 4), rectangle(20, 2, 25, 3))
    ];
    expect(getExtrusionRowsInTile(rows, BOX)).toEqual(rows);
  });

  test('leaves each polygon of a source in the tiles that it touches, on a globe', async () => {
    // Four tiles of zoom level 3 meet at longitude 45 and latitude 0. A buffer is 11.25 degrees wide.
    const steps = [-12, -9, -6, -3, 0, 3, 6, 9];
    const boxes = steps.flatMap(x => steps.map(y => [x + 45.5, y + 0.5, x + 47.5, y + 2.5]));
    const crossing = [43, -2, 47, 2];
    const data = {
      type: 'FeatureCollection',
      features: [...boxes, crossing].map(([west, south, east, north], id) => ({
        type: 'Feature',
        properties: {id},
        geometry: {type: 'Polygon', coordinates: [rectangle(west, south, east, north)]}
      }))
    };
    const tileIds: number[][] = [];
    for (const [x, y] of [[4, 3], [5, 3], [4, 4], [5, 4]]) {
      const features = await getGeoJsonTileFeatures({type: 'geojson', data}, {x, y, z: 3});
      const rows = getTileFeaturesInLngLat(features, {x, y, z: 3}, 'globe');
      // The buffer of each tile has polygons of the other tiles.
      expect(rows.length).toBeGreaterThan(17);
      const rowsInTile = getExtrusionRowsInTile(rows, getTileBoxInLngLat([x, y, 3]));
      tileIds.push(rowsInTile.map(feature => feature.properties.id));
    }
    // Each tile has a quarter of the boxes, and all tiles have the polygon that crosses the edges.
    expect(tileIds.map(ids => ids.length)).toEqual([17, 17, 17, 17]);
    expect(new Set(tileIds.flat()).size).toBe(boxes.length + 1);
    expect(tileIds.every(ids => ids.includes(boxes.length))).toBe(true);
  });
});

/** The x, the y and the height of vertices, one after the other. */
const getPositions = (vertices: number[][]) => vertices.flatMap(([x, y]) => [x, y, 0]);

describe('hideCutWalls', () => {
  /** The `vertexValid` of the vertices of rings, one after the other: 0 at the end of each ring. */
  const getVertexValid = (...rings: number[][][]) => {
    const vertexValid = rings.flatMap(ring => ring.map((_, index) => (index < ring.length - 1 ? 1 : 0)));
    hideCutWalls(getPositions(rings.flat()), vertexValid, BOX);
    return vertexValid;
  };

  test('hides the walls along a line past an edge', () => {
    // From the south-west corner: south, east, north, west.
    expect(getVertexValid(rectangle(-5, -5, 15, 25))).toEqual([0, 0, 0, 0, 0]);
    expect(getVertexValid(rectangle(2, 2, 15, 8))).toEqual([1, 0, 1, 1, 0]);
    expect(getVertexValid(rectangle(-5, 2, 8, 8))).toEqual([1, 1, 1, 0, 0]);
    expect(getVertexValid(rectangle(2, -5, 8, 8))).toEqual([0, 1, 1, 1, 0]);
    expect(getVertexValid(rectangle(2, 2, 8, 25))).toEqual([1, 1, 0, 1, 0]);
  });

  test('keeps the walls in the tile, on its edges, and at an angle to them', () => {
    expect(getVertexValid(rectangle(0, 0, 10, 20))).toEqual([1, 1, 1, 1, 0]);
    expect(getVertexValid([[12, 5], [15, 8], [12, 11], [9, 8], [12, 5]])).toEqual([1, 1, 1, 1, 0]);
  });

  test('looks at each ring', () => {
    expect(getVertexValid(rectangle(2, 2, 15, 18), rectangle(4, 4, 15, 16))).toEqual([
      1, 0, 1, 1, 0,
      1, 0, 1, 1, 0
    ]);
  });

  test('hides all walls of a hole that is completely past an edge', () => {
    const outerRing = rectangle(2, 2, 30, 18);
    /** A closed ring at an angle to the edges, from `x - 4` to `x + 4`. */
    const getDiamond = (x: number) => [[x - 4, 9], [x, 5], [x + 4, 9], [x, 13], [x - 4, 9]];
    const outerWalls = [1, 0, 1, 1, 0];
    expect(getVertexValid(outerRing, getDiamond(15))).toEqual([...outerWalls, 0, 0, 0, 0, 0]);
    expect(getVertexValid(outerRing, getDiamond(13))).toEqual([...outerWalls, 1, 1, 1, 1, 0]);
    expect(getVertexValid(outerRing, getDiamond(15), getDiamond(24), getDiamond(7))).toEqual([
      ...outerWalls,
      0, 0, 0, 0, 0,
      0, 0, 0, 0, 0,
      1, 1, 1, 1, 0
    ]);
  });

  test('keeps the walls past an edge that are a part of a ring', () => {
    // On a globe, deck.gl cuts a polygon at each 10 degrees, and there is no wall along the cut.
    const vertices = [[20, 5], [24, 9], [20, 13], [20, 5]];
    const vertexValid = [1, 1, 0, 0];
    hideCutWalls(getPositions(vertices), vertexValid, BOX);
    expect(vertexValid).toEqual([1, 1, 0, 0]);
  });
});

describe('hideCutRoofs', () => {
  test('hides the triangles on a line past an edge', () => {
    const positions = getPositions([
      // On a line east of the tile, on a line south of it, and on the west edge.
      [15, 2], [15, 5], [15, 9],
      [2, -5], [5, -5], [9, -5],
      [0, 2], [0, 5], [0, 9]
    ]);
    const indices = Uint32Array.of(0, 1, 2, 3, 4, 5, 6, 7, 8, 0, 1, 4, 3, 7, 4);
    hideCutRoofs(positions, indices, BOX);
    expect([...indices]).toEqual([0, 0, 0, 3, 3, 3, 6, 7, 8, 0, 1, 4, 3, 7, 4]);
  });
});

describe('the extrusions of a tile on a globe', () => {
  // This tile goes from longitude 0 to 45.
  const [x, y, z] = [4, 3, 3];
  const getBuilding = (west: number, east: number) => ({
    type: 'Feature',
    properties: {layerName: 'building'},
    geometry: {type: 'Polygon', coordinates: [rectangle(west, 21, east, 24)]}
  });
  const [inside, outside] = [getBuilding(11, 14), getBuilding(46, 48)];

  /** The triangles of the roofs after updates of the tile. `diff` has the rows of a partial update. */
  function getRoofs(updates: {features: unknown[]; diff?: {startRow: number; endRow: number}[]}[]): number[] {
    const sourceLayer: any = getBasemapLayers({
      idPrefix: 'test',
      mode: 'globe',
      zoom: z,
      styleDefinition: {
        version: 8,
        sources: {tiles: {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']}},
        layers: [
          {
            id: 'buildings',
            type: 'fill-extrusion',
            source: 'tiles',
            'source-layer': 'building',
            paint: {'fill-extrusion-height': 1000}
          }
        ]
      } as any
    }).find(layer => layer.id === 'test-tiles');
    const [layer] = sourceLayer.props
      .renderSubLayers({
        id: 'test-tiles-tile',
        data: updates[0].features,
        tile: {index: {x, y, z}},
        globeTile: [x, y, z],
        coordinateOrigin: [0, 0, 0],
        coordinateSystem: 'lnglat'
      })
      .flat(3);
    let roofs: number[] = [];
    const device = new NullDevice({_cachePipelines: false});
    Object.defineProperty(device, 'type', {value: 'webgl'});
    try {
      testLayer({
        Layer: layer.constructor,
        device,
        viewport: new GlobeViewport({width: 256, height: 256, longitude: 20, latitude: 20, zoom: z}),
        draw: false,
        onError: error => {
          throw error;
        },
        testCases: updates.map(({features: data, diff}, index) => ({
          title: `update ${index}`,
          ...(index === 0
            ? {props: {...layer.props, data}}
            : {updateProps: {data, _dataDiff: diff && (() => diff)}}),
          onAfterUpdate: ({subLayers: [polygons]}: {subLayers: any[]}) => {
            const {indices} = polygons.getAttributeManager().getAttributes();
            roofs = Array.from(indices.value as Uint32Array).slice(0, polygons.state.polygonTesselator.vertexCount);
          }
        }))
      });
    } finally {
      device.destroy();
    }
    return roofs;
  }

  test('draws no polygon that is only in the buffer', () => {
    const roofs = getRoofs([{features: [inside]}]);
    expect(roofs).toHaveLength(6);
    expect(getRoofs([{features: [outside, inside]}])).toEqual(roofs);
  });

  test('draws all polygons after a partial update that moves one of them into the tile', () => {
    const moved = getBuilding(31, 34);
    const roofs = getRoofs([
      {features: [outside, inside]},
      {features: [moved, inside], diff: [{startRow: 0, endRow: 1}]}
    ]);
    expect(roofs).toHaveLength(12);
    expect(roofs).toEqual(getRoofs([{features: [moved, inside]}]));
  });
});

describe('getTileBoxInLngLat', () => {
  test.each([
    [4, 3, 3],
    [17, 11, 5],
    [1070, 712, 11]
  ])('is equal to the converted corners of tile %d, %d of level %d', (x, y, z) => {
    const geometry = {type: 'LineString', coordinates: [[0, 0], [1, 1]]};
    const feature = {type: 'Feature', properties: {}, geometry};
    const [diagonal] = getTileFeaturesInLngLat([feature], {x, y, z}, null);
    const [[west, north], [east, south]] = diagonal.geometry.coordinates;
    expect(getTileBoxInLngLat([x, y, z])).toEqual([west, south, east, north]);
  });

  test('goes on to the poles in the first and the last row', () => {
    const [west, south, east, north] = getTileBoxInLngLat([0, 0, 1]);
    expect([west, east, north]).toEqual([-180, 0, Infinity]);
    expect(south).toBeCloseTo(0, 10);
    expect(getTileBoxInLngLat([1, 1, 1])[1]).toBe(-Infinity);
    expect(getTileBoxInLngLat([0, 0, 0])).toEqual([-180, -Infinity, 180, Infinity]);
  });
});
