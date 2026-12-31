// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/* eslint-disable import/no-extraneous-dependencies */
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {VectorTile} from '@mapbox/vector-tile';
import Pbf from 'pbf';
import {beforeAll, describe, expect, test} from 'vitest';
import {decodeTileFeatures} from '../src/tile-decode';
import {readTaskTile} from '../src/tile-task-decode';
import {TileTask} from '../src/tile-task';
import {sliceVectorTile} from '../src/vector-tile-slice';
import {encodeBoxTile} from './fixtures/mvt-test-tile';

const TILES = join(
  __dirname,
  'reference-render/fixtures/tiles.openfreemap.org/planet/20261004_113936_pt'
);

type Index = {x: number; y: number; z: number};
type Point = {x: number; y: number};
type VectorTileFeature = {
  id?: number;
  type: number;
  extent: number;
  properties: Record<string, unknown>;
  loadGeometry: () => Point[][];
};
type VectorTileLayer = {length: number; extent: number; feature: (index: number) => VectorTileFeature};


function readTile({x, y, z}: Index): ArrayBuffer {
  const bytes = readFileSync(join(TILES, `${z}/${x}/${y}.pbf`));
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

const decode = (bytes: ArrayBuffer) =>
  new VectorTile(new Pbf(new Uint8Array(bytes))) as unknown as {layers: Record<string, VectorTileLayer>};

/** The slice of a layer as MapLibre GL JS makes it (`source/vector_tile_overzoomed.ts`). */
let sliceVectorTileLayer: (layer: VectorTileLayer, ancestor: Index, target: Index) => VectorTileLayer;

beforeAll(async () => {
  const path = '../../../node_modules/maplibre-gl/src/source/vector_tile_overzoomed.ts';
  ({sliceVectorTileLayer} = await import(/* @vite-ignore */ pathToFileURL(join(__dirname, path)).href));
});

/** Twice the area of a ring. The sign is its direction. */
const getArea = (ring: number[][]) =>
  ring.reduce((sum, [x, y], i) => {
    const [nextX, nextY] = ring[(i + 1) % ring.length];
    return sum + x * nextY - nextX * y;
  }, 0);

/**
 * The lines, the rings or the points of a feature in the units in which MapLibre GL JS draws them (an
 * extent of 8192, whole numbers), without repeated positions. A ring starts at its least position.
 */
function getDrawnGeometry(feature: VectorTileFeature): number[][][] {
  const scale = 8192 / feature.extent;
  const lines = feature.loadGeometry().map(line => {
    const positions = line.map(({x, y}) => [Math.round(x * scale) + 0, Math.round(y * scale) + 0]);
    return positions.filter((position, i) => i === 0 || String(position) !== String(positions[i - 1]));
  });
  if (feature.type !== 3) {
    return feature.type === 1 ? lines : lines.filter(line => line.length > 1);
  }
  return lines
    .map(line => {
      const ring = line.slice(0, -1);
      const least = ring.reduce(
        (best, [x, y], i) => (x < ring[best][0] || (x === ring[best][0] && y < ring[best][1]) ? i : best),
        0
      );
      return [...ring.slice(least), ...ring.slice(0, least)];
    })
    // A ring without an area draws nothing.
    .filter(ring => getArea(ring) !== 0);
}

const getFeatures = (layer: VectorTileLayer | undefined) =>
  layer ? Array.from({length: layer.length}, (_, i) => layer.feature(i)) : [];

/** An ancestor, and a tile below it. */
const CASES: [Index, Index][] = [
  [{x: 1205, y: 1539, z: 12}, {x: 2411, y: 3079, z: 13}],
  [{x: 1205, y: 1539, z: 12}, {x: 4823, y: 6158, z: 14}],
  [{x: 8, y: 7, z: 4}, {x: 17, y: 15, z: 5}],
  [{x: 8, y: 7, z: 4}, {x: 68, y: 60, z: 7}],
  [{x: 0, y: 0, z: 0}, {x: 4, y: 2, z: 3}],
  [{x: 0, y: 0, z: 0}, {x: 512, y: 512, z: 10}]
];

describe('sliceVectorTile', () => {
  test.each(CASES)('cuts %o to %o as MapLibre GL JS does', (ancestor, target) => {
    const bytes = readTile(ancestor);
    const source = decode(bytes);
    const slice = decode(sliceVectorTile(bytes, {ancestor, target}));
    let count = 0;
    for (const name of Object.keys(source.layers)) {
      const getDrawn = (layer: VectorTileLayer | undefined) =>
        getFeatures(layer)
          .map(feature => {
            const {id, type, properties} = feature;
            return {id, type, properties, geometry: getDrawnGeometry(feature)};
          })
          .filter(({geometry}) => geometry.length > 0);
      const features = getDrawn(slice.layers[name]);
      expect(features, name).toEqual(getDrawn(sliceVectorTileLayer(source.layers[name], ancestor, target)));
      count += features.length;
    }
    expect(count).toBeGreaterThan(0);
  });

  test('gives a tile that the two decoders of the package read in the same way', () => {
    const [ancestor, target] = CASES[1];
    const bytes = sliceVectorTile(readTile(ancestor), {ancestor, target});
    const mvt = {coordinates: 'local' as const, tileIndex: target, layerProperty: 'layerName'};
    const features = decodeTileFeatures(bytes, mvt);
    const tile = readTaskTile(bytes, mvt)!;
    expect(features.length).toBeGreaterThan(100);
    expect(tile.features).toHaveLength(features.length);
    features.forEach((feature, i) => {
      expect(tile.features[i].id).toBe(feature.id);
      expect(tile.getGeometry(i)).toEqual(feature.geometry);
    });
  });

  test('keeps only the tables that its features use, and only the given source layers', () => {
    const [ancestor, target] = CASES[1];
    const bytes = readTile(ancestor);
    const all = sliceVectorTile(bytes, {ancestor, target});
    expect(all.byteLength).toBeLessThan(bytes.byteLength / 4);
    const water = sliceVectorTile(bytes, {ancestor, target, layers: ['water', 'no-such-layer']});
    expect(Object.keys(decode(water).layers)).toEqual(['water']);
    expect(getFeatures(decode(water).layers.water)).toHaveLength(decode(all).layers.water.length);
  });

  test('a tile without a feature has no bytes, and a tile without bytes stays empty', () => {
    // Tile 1/0/1 is south-west; the box is in the north-east.
    const bytes = encodeBoxTile([10, 10, 60, 60]).slice().buffer as ArrayBuffer;
    const ancestor = {x: 0, y: 0, z: 0};
    expect(sliceVectorTile(bytes, {ancestor, target: {x: 0, y: 1, z: 1}}).byteLength).toBe(0);
    expect(sliceVectorTile(new ArrayBuffer(0), {ancestor, target: {x: 0, y: 1, z: 1}}).byteLength).toBe(0);
  });

  test('a polygon that covers the tile covers it with its buffer', () => {
    const bytes = encodeBoxTile([-90, -60, 90, 60]).slice().buffer as ArrayBuffer;
    const slice = sliceVectorTile(bytes, {ancestor: {x: 0, y: 0, z: 0}, target: {x: 512, y: 512, z: 10}});
    const [feature] = getFeatures(decode(slice).layers.shapes);
    expect(feature.id).toBe(1);
    const [ring] = feature.loadGeometry() as Point[][];
    expect(ring).toHaveLength(5);
    expect(new Set(ring.flatMap(({x, y}) => [x, y]))).toEqual(new Set([-256, 8192 + 256]));
  });

  test('bytes that are not a vector tile fail, also in the tile worker', () => {
    const [ancestor, target] = CASES[0];
    const bytes = readTile(ancestor).slice(0, 5000);
    expect(() => sliceVectorTile(bytes, {ancestor, target})).toThrow();
    expect(TileTask.process({bytes, slice: {ancestor, target}} as any)).toEqual({error: expect.any(String)});
  });

  test('keeps a narrow polygon that the edge of the buffer cuts', () => {
    // The triangle (1600, 100), (4000, 100), (4000, 101) of tile 0/0/0.
    const triangle = encodeFeature(3, [9, 3200, 200, 18, 4800, 0, 0, 2, 15]);
    const slice = sliceVectorTile(triangle, {ancestor: {x: 0, y: 0, z: 0}, target: {x: 0, y: 0, z: 1}});
    expect(getFeatures(decode(slice).layers.a).map(getDrawnGeometry)).toEqual([
      [[[6400, 400], [8448, 400], [8448, 401]]]
    ]);
  });

  test('reads all tag fields of a feature', () => {
    const point = encodeFeature(1, [9, 200, 200], [[0, 0], [1, 1]]);
    const slice = sliceVectorTile(point, {ancestor: {x: 0, y: 0, z: 0}, target: {x: 0, y: 0, z: 1}});
    expect(getFeatures(decode(slice).layers.a)[0].properties).toEqual({k: true, l: false});
  });
});

/** A tile with one feature in the layer `a`, whose tables are `k`, `l` and `true`, `false`. */
function encodeFeature(type: number, geometry: number[], tags: number[][] = []): ArrayBuffer {
  const varints = (values: number[]) =>
    values.flatMap(value => (value < 128 ? [value] : [(value & 127) | 128, value >> 7]));
  const field = (tag: number, bytes: number[]) => [(tag << 3) | 2, ...varints([bytes.length]), ...bytes];
  const feature = [...tags.flatMap(pair => field(2, pair)), 3 << 3, type, ...field(4, varints(geometry))];
  const layer = [
    ...field(1, [97]),
    ...field(2, feature),
    ...field(3, [107]),
    ...field(3, [108]),
    ...field(4, [7 << 3, 1]),
    ...field(4, [7 << 3, 0]),
    ...[15 << 3, 2]
  ];
  return new Uint8Array(field(3, layer)).buffer;
}
