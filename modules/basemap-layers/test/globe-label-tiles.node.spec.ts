// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {_GlobeViewport as GlobeViewport} from '@deck.gl/core';
import {describe, expect, test} from 'vitest';
import {type LabelTile, MVTLabelLayer} from '../src/mvt-label-layer';
import {getTileFeaturesInLngLat} from '../src/projected-tile-data';

type TileIndex = {x: number; y: number; z: number};

/** The points of the grid on each axis of the world: all edges of the tiles of zoom 0 to 4 have some. */
const GRID = 32;
/** The width of the buffer of a tile, as a share of its side: that of a GeoJSON source. */
const BUFFER = 0.25;

/** The labels of a tile: those of the points in the tile and in its buffer, in tile-local coordinates. */
function createTile(index: TileIndex): LabelTile {
  const features: any[] = [];
  const scale = 2 ** index.z;
  for (let i = -GRID; i <= 2 * GRID; i++) {
    for (let j = 0; j <= GRID; j++) {
      const position = [(i / GRID) * scale - index.x, (j / GRID) * scale - index.y];
      if (position.every(value => value >= -BUFFER && value <= 1 + BUFFER)) {
        // A point east or west of the world is a copy of the same point.
        const name = `${(i + GRID) % GRID}/${j}`;
        const geometry = {type: 'Point', coordinates: position};
        features.push({type: 'Feature', properties: {name}, geometry});
      }
    }
  }
  return {
    index,
    features: getTileFeaturesInLngLat(features, index, 'globe'),
    tileBoundingBox: getBoundingBox(index)
  };
}

/** The bounding box of a tile, as deck.gl calculates it. */
function getBoundingBox({x, y, z}: TileIndex): {west: number; south: number; east: number; north: number} {
  const getLatitude = (row: number) =>
    (180 / Math.PI) * Math.atan(Math.sinh(Math.PI - (2 * Math.PI * row) / 2 ** z));
  const getLongitude = (column: number) => (column / 2 ** z) * 360 - 180;
  return {
    west: getLongitude(x),
    south: getLatitude(y + 1),
    east: getLongitude(x + 1),
    north: getLatitude(y)
  };
}

/** The labels of a tile: those of one feature in world coordinates, from 0 to 1. */
function createFeatureTile(index: TileIndex, type: string, coordinates: number[][]): LabelTile {
  const {x, y, z} = index;
  const vertices = coordinates.map(([worldX, worldY]) => [worldX * 2 ** z - x, worldY * 2 ** z - y]);
  const feature = {
    type: 'Feature',
    properties: {name: 'edge'},
    geometry: {type, coordinates: type === 'Polygon' ? [vertices] : vertices}
  };
  // A tile has only the features that reach into it or its buffer.
  const hasFeature = [0, 1].every(
    axis =>
      Math.max(...vertices.map(vertex => vertex[axis])) >= -BUFFER &&
      Math.min(...vertices.map(vertex => vertex[axis])) <= 1 + BUFFER
  );
  return {
    index,
    features: getTileFeaturesInLngLat(hasFeature ? [feature] : [], index, 'globe'),
    tileBoundingBox: getBoundingBox(index),
    tileZoom: z
  };
}

/** The tiles of a zoom level. */
function getTileIndices(z: number): TileIndex[] {
  const size = 2 ** z;
  return Array.from({length: size * size}, (_, i) => ({x: i % size, y: Math.floor(i / size), z}));
}

const getChildren = ({x, y, z}: TileIndex): TileIndex[] =>
  [0, 1, 2, 3].map(i => ({x: 2 * x + (i % 2), y: 2 * y + Math.floor(i / 2), z: z + 1}));

/** The rows of the labels that a globe draws. */
function getLabelRows(tiles: LabelTile[], layout: Record<string, unknown> = {}): any[] {
  const state: Record<string, any> = {};
  const layer = new MVTLabelLayer({
    id: 'labels',
    config: {labels: true},
    zoom: 2,
    styleLayer: {layout: {'text-field': '{name}', ...layout}},
    tiles
  } as any);
  (layer as any).context = {viewport: new GlobeViewport({width: 512, height: 512, zoom: 2})};
  (layer as any).state = state;
  (layer as any).setState = (partial: Record<string, any>) => Object.assign(state, partial);
  layer.updateState({changeFlags: {}} as any);
  return state.labelData;
}

/** The names of the points that a globe labels, sorted. */
function getLabelNames(tiles: LabelTile[], layout?: Record<string, unknown>): string[] {
  return getLabelRows(tiles, layout)
    .map(row => row.__source.object.properties.name)
    .sort();
}

/** All points, without those on the south edge of the world: they are in no tile, as in MapLibre GL JS. */
const ALL_NAMES = Array.from({length: GRID * GRID}, (_, i) => `${i % GRID}/${Math.floor(i / GRID)}`).sort();

describe('the labels of the tiles of a globe', () => {
  test.each([0, 1, 2, 3])('a point in the buffers of tiles of zoom %i has one label', z => {
    expect(getLabelNames(getTileIndices(z).map(index => createTile(index)))).toEqual(ALL_NAMES);
  });

  test('a point has one label where tiles of several zooms meet', () => {
    // A globe draws tiles of lower zooms far from the center of the view.
    const [first, ...others] = getTileIndices(1);
    const [child, ...children] = getChildren(first);
    const indices = [...others, ...children, ...getChildren(child)];
    expect(getLabelNames(indices.map(index => createTile(index)))).toEqual(ALL_NAMES);
  });

  test('a point has one label while a parent tile waits for its children', () => {
    for (const child of getChildren({x: 0, y: 0, z: 1})) {
      const indices = [...getTileIndices(1), child];
      expect(getLabelNames(indices.map(index => createTile(index)))).toEqual(ALL_NAMES);
    }
  });

  test('each point of a feature is labelled by its own tile', () => {
    // Two points near the edge of two tiles, which are in the buffers of both.
    const points = [[0.49, 0.3], [0.51, 0.3]];
    const tiles = getTileIndices(2).map(index => createFeatureTile(index, 'MultiPoint', points));
    const longitudes = getLabelRows(tiles).map(row => row.position[0]);
    expect(longitudes).toHaveLength(2);
    expect(Math.min(...longitudes)).toBeCloseTo(-3.6);
    expect(Math.max(...longitudes)).toBeCloseTo(3.6);
  });

  test('a point with several variable anchors has one label for each of them', () => {
    const tiles = getTileIndices(2).map(index => createTile(index));
    const names = getLabelNames(tiles, {'text-variable-anchor': ['top', 'bottom']});
    expect(names).toEqual([...ALL_NAMES, ...ALL_NAMES].sort());
  });

  test.each(['line', 'line-center'])('a line on the edge of two tiles has its labels with %s', placement => {
    const getNames = (coordinates: number[][]) =>
      getLabelNames(
        getTileIndices(2).map(index => createFeatureTile(index, 'LineString', coordinates)),
        {'symbol-placement': placement}
      );
    // The equator and two more edges, and the same lines inside the tiles south of them.
    for (const y of [0.25, 0.5, 0.75]) {
      const names = getNames([[0.1, y], [0.9, y]]);
      expect(names, `${y}`).not.toHaveLength(0);
      expect(names, `${y}`).toEqual(getNames([[0.1, y + 0.001], [0.9, y + 0.001]]));
    }
    // A meridian, and the same line inside the tiles east of it.
    const meridian = getNames([[0.5, 0.3], [0.5, 0.45]]);
    expect(meridian).not.toHaveLength(0);
    expect(meridian).toEqual(getNames([[0.501, 0.3], [0.501, 0.45]]));
  });

  test('a polygon whose label is on the edge of two tiles has one label', () => {
    const square = [[-1, -1], [1, -1], [1, 1], [-1, 1], [-1, -1]];
    for (const [x, y] of [[0.625, 0.5], [0.5, 0.375], [0.5, 0.25], [0.5, 0.5]]) {
      const ring = square.map(([dx, dy]) => [x + dx * 0.005, y + dy * 0.005]);
      const tiles = getTileIndices(2).map(index => createFeatureTile(index, 'Polygon', ring));
      expect(getLabelNames(tiles), `${x}, ${y}`).toEqual(['edge']);
    }
  });

  test('a point on an edge has one label at deep zooms', () => {
    // The conversion to longitude and latitude rounds these positions to either side of the edge.
    for (const z of [5, 8, 11, 14, 20]) {
      const corners = [0.13, 0.37, 0.71, 0.93].map(share => Math.floor(share * 2 ** z));
      for (const x of corners) {
        for (const y of corners) {
          const around = [
            {x: x - 1, y: y - 1, z},
            {x, y: y - 1, z},
            {x: x - 1, y, z},
            {x, y, z}
          ];
          const tiles = around.map(index =>
            createFeatureTile(index, 'MultiPoint', [[x / 2 ** z, y / 2 ** z]])
          );
          expect(getLabelNames(tiles), `${z}/${x}/${y}`).toEqual(['edge']);
        }
      }
    }
  });
});
