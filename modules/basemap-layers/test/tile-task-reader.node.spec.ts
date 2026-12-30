// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * The tile worker on hand-encoded tiles: the field shapes, values and geometry that the fixture
 * tiles do not have. For each tile, the reader (see `readTaskTile`) must read the features as the
 * MVT decoder does, or throw `TaskTileReadError` so that the worker decodes the tile with the MVT
 * decoder. The worker must then select the same features as the main thread.
 */

import {afterEach, describe, expect, test, vi} from 'vitest';
import {getFillRings, MAX_FILL_RINGS} from '../src/fill-rings';
import {flattenFillPolygons, getTileFillPolygons, triangulateFillPolygons} from '../src/fill-triangles';
import {bindStyleGlobalState} from '../src/style-expression';
import {decodeTileFeatures, GEOMETRY_TYPES, type TileDecodeOptions} from '../src/tile-decode';
import {getAllTileFeatures, TileFeatures} from '../src/tile-features';
import {getTileFilterKey, TileFilters} from '../src/tile-filter';
import {getFilterPropertyKeys, processTileTask, TileTask, type TileTaskInput} from '../src/tile-task';
import {readTaskTile, TaskTileReadError} from '../src/tile-task-decode';
import {getTileTaskGroups} from '../src/tile-task-loader';

// A protocol buffer writer for the tiles of these tests.

/** A varint of the 64-bit two's complement of `value`. */
function varint(value: number | bigint): number[] {
  let rest = BigInt.asUintN(64, BigInt(value));
  const out: number[] = [];
  while (rest > 0x7fn) {
    out.push(Number(rest & 0x7fn) | 0x80);
    rest >>= 7n;
  }
  out.push(Number(rest));
  return out;
}

const fieldKey = (tag: number, wireType: number) => varint(tag * 8 + wireType);
const varintField = (tag: number, value: number | bigint) => [...fieldKey(tag, 0), ...varint(value)];
const bytesField = (tag: number, content: ArrayLike<number>) => [
  ...fieldKey(tag, 2),
  ...varint(content.length),
  ...Array.from(content)
];
const utf8 = (text: string) => Array.from(new TextEncoder().encode(text));
const zigzag = (value: number) => (value < 0 ? -2 * value - 1 : 2 * value);

/** The bytes of a little-endian float or double. */
function fixed(value: number, size: 4 | 8): number[] {
  const view = new DataView(new ArrayBuffer(size));
  if (size === 4) {
    view.setFloat32(0, value, true);
  } else {
    view.setFloat64(0, value, true);
  }
  return Array.from(new Uint8Array(view.buffer));
}

/** The value messages of a layer, by type. */
const VALUE = {
  string: (text: string) => bytesField(1, utf8(text)),
  float: (value: number) => [...fieldKey(2, 5), ...fixed(value, 4)],
  double: (value: number) => [...fieldKey(3, 1), ...fixed(value, 8)],
  int: (value: number | bigint) => varintField(4, value),
  uint: (value: number | bigint) => varintField(5, value),
  sint: (value: number) => varintField(6, zigzag(value)),
  bool: (value: boolean) => varintField(7, value ? 1 : 0)
};

/** The geometry commands of `lines` in tile units: a MoveTo, LineTos, and with `close` a ClosePath. */
function encodeLines(lines: number[][][], close = false): number[] {
  const commands: number[] = [];
  let [x, y] = [0, 0];
  for (const line of lines) {
    line.forEach(([px, py], index) => {
      if (index === 0) {
        commands.push((1 << 3) | 1);
      } else if (index === 1) {
        commands.push(((line.length - 1) << 3) | 2);
      }
      commands.push(zigzag(px - x), zigzag(py - y));
      [x, y] = [px, py];
    });
    if (close) {
      commands.push((1 << 3) | 7);
    }
  }
  return commands.flatMap(command => varint(command));
}

type FeatureSpec = {
  id?: number;
  type?: number;
  /** Pairs of a key index and a value index. */
  tags?: number[];
  geometry?: number[];
  /** Fields after the others. */
  extra?: number[];
};

function encodeFeature({id, type = 1, tags, geometry, extra = []}: FeatureSpec): number[] {
  return [
    ...(id === undefined ? [] : varintField(1, id)),
    ...(tags ? bytesField(2, tags.flatMap(tag => varint(tag))) : []),
    ...varintField(3, type),
    ...(geometry ? bytesField(4, geometry) : []),
    ...extra
  ];
}

type LayerSpec = {
  name?: string;
  keys?: string[];
  /** Value messages (see `VALUE`). */
  values?: number[][];
  features: FeatureSpec[];
  extent?: number;
  /** Fields after the others. */
  extra?: number[];
};

function encodeLayer({name = 'shapes', keys = [], values = [], features, extent = 4096, extra = []}: LayerSpec) {
  return [
    ...varintField(15, 2),
    ...bytesField(1, utf8(name)),
    ...features.flatMap(feature => bytesField(2, encodeFeature(feature))),
    ...keys.flatMap(key => bytesField(3, utf8(key))),
    ...values.flatMap(value => bytesField(4, value)),
    ...varintField(5, extent),
    ...extra
  ];
}

function encodeTile(layers: LayerSpec[], extra: number[] = []): ArrayBuffer {
  return new Uint8Array([...layers.flatMap(layer => bytesField(3, encodeLayer(layer))), ...extra]).buffer;
}

/** A point at `x`, `y` in tile units. */
const point = (x = 100, y = 200) => encodeLines([[[x, y]]]);
/** A closed square ring at `x`, `y`: clockwise in tile units, as an exterior ring. */
const square = (x: number, y: number, size = 10) => [
  [x, y],
  [x + size, y],
  [x + size, y + size],
  [x, y + size]
];

// The tile worker and the main thread.

const INDEX = {x: 1, y: 2, z: 3};
const LOCAL: TileDecodeOptions & {shape: string} = {
  shape: 'geojson-table',
  coordinates: 'local',
  layerProperty: 'layerName',
  tileIndex: INDEX
};

/** A JSON text of features that keeps `-0`, `undefined` and the key order. */
function serialize(value: unknown): string {
  return JSON.stringify(value, (_, item) =>
    Object.is(item, -0) ? '-0' : item === undefined ? 'undefined' : typeof item === 'bigint' ? `${item}n` : item
  );
}

/** The features of the MVT decoder, or its error. */
function decode(bytes: ArrayBuffer, mvt: TileDecodeOptions): {features: any[]} | {error: unknown} {
  try {
    return {features: decodeTileFeatures(bytes.slice(0), mvt)};
  } catch (error) {
    return {error};
  }
}

/** The features of `readTaskTile` with their geometry, as the MVT decoder makes them. */
function readFeatures(bytes: ArrayBuffer, mvt: TileDecodeOptions, keys?: Set<string>): any[] {
  const tile = readTaskTile(bytes.slice(0), mvt, keys)!;
  return tile.features.map(({id, properties, sourceLayer}, index) => {
    const feature: any = {type: 'Feature', geometry: tile.getGeometry(index), properties};
    if (id !== undefined) feature.id = id;
    if (sourceLayer !== undefined) feature.sourceLayer = sourceLayer;
    return feature;
  });
}

/** Whether `run` throws `TaskTileReadError`. */
function throwsReadError(run: () => unknown): boolean {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(TaskTileReadError);
    return true;
  }
  return false;
}

/** A style layer of the source layer `shapes`. */
const styleLayer = (id: string, filter?: unknown, type = 'line'): any => ({
  id,
  type,
  source: 'tiles',
  'source-layer': 'shapes',
  ...(filter === undefined ? {} : {filter})
});

const STYLE_LAYERS = [
  styleLayer('all'),
  styleLayer('points', ['==', ['geometry-type'], 'Point']),
  styleLayer('named', ['has', 'name']),
  styleLayer('fills', ['==', ['geometry-type'], 'Polygon'], 'fill')
];

/**
 * Loads `bytes` in the tile worker, through a structured clone as a worker does, and expects the
 * features that each of `styleLayers` draws to be those of the main thread. Returns the content.
 */
function expectWorkerAsMainThread(
  bytes: ArrayBuffer,
  mvt: TileDecodeOptions = LOCAL,
  styleLayers: any[] = STYLE_LAYERS,
  workerError?: string
): TileFeatures | null {
  const decoded = decode(bytes, mvt);
  const zooms = [INDEX.z, INDEX.z + 1, INDEX.z + 2];
  const input: TileTaskInput = {bytes: bytes.slice(0), mvt, groups: getTileTaskGroups(styleLayers, zooms), zooms};
  const result = structuredClone(TileTask.process(structuredClone(input)));
  if ('error' in decoded) {
    // The worker reports the decoder's error.
    expect(result).toEqual({error: (decoded.error as Error).message});
    return null;
  }
  if (workerError) {
    // The worker cannot write the decoder's features: `loadTileWithTask` decodes the tile here.
    expect(result).toEqual({error: workerError});
    return null;
  }
  if ('error' in result) {
    throw new Error(result.error);
  }
  const content = new TileFeatures(bytes.slice(0), mvt, result);
  for (const layer of styleLayers) {
    const expected = new TileFilters().createTilePass(decoded.features).filter(layer, INDEX.z + 1);
    const actual = new TileFilters().createTilePass(content).filter(layer, INDEX.z + 1);
    expect(serialize(actual), layer.id).toBe(serialize(expected));
  }
  // The worker ran all filters.
  expect((content as any).all).toBeNull();
  return content;
}

afterEach(() => {
  vi.doUnmock('@math.gl/tasks');
  vi.resetModules();
});

describe('readTaskTile on hand-encoded tiles', () => {
  test('reads all value types as the MVT decoder does', () => {
    const values = [
      VALUE.string('road'),
      // Not ASCII, shorter than 12 bytes: the decoder's own UTF-8 code.
      VALUE.string('Straße'),
      // 12 bytes or more: `TextDecoder`.
      VALUE.string('Hauptstraße Nord'),
      VALUE.float(1.5),
      VALUE.double(-2.25),
      VALUE.double(-0),
      VALUE.double(0),
      VALUE.int(-3),
      VALUE.int(2 ** 40),
      VALUE.uint(2 ** 33 + 1),
      VALUE.uint(200),
      VALUE.sint(-70000),
      VALUE.sint(5),
      VALUE.bool(true),
      VALUE.bool(false),
      // A value message with no value field.
      []
    ];
    const keys = values.map((_, index) => `k${index}`);
    const bytes = encodeTile([
      {
        keys: [...keys, 'name'],
        values,
        features: [
          {id: 7, tags: keys.flatMap((_, index) => [index, index]), geometry: point()},
          {tags: [keys.length, 0], geometry: point(5, 6)}
        ]
      }
    ]);
    const decoded = decode(bytes, LOCAL);
    if ('error' in decoded) throw decoded.error;
    expect(serialize(readFeatures(bytes, LOCAL))).toBe(serialize(decoded.features));
    expect(decoded.features[0].properties).toMatchObject({k1: 'Straße', k3: 1.5, k8: 2 ** 40, k9: 2 ** 33 + 1});
    expect(Object.is(decoded.features[0].properties.k5, -0)).toBe(true);
    expectWorkerAsMainThread(bytes);
  });

  test('skips the unknown fields of the tile, its layers and its features', () => {
    // An unknown field of each wire type: varint, fixed64, length-delimited and fixed32.
    const unknown = (tag: number) => [
      ...varintField(tag, 300),
      ...fieldKey(tag, 1),
      ...fixed(1, 8),
      ...bytesField(tag, [1, 2, 3]),
      ...fieldKey(tag, 5),
      ...fixed(1, 4)
    ];
    const bytes = encodeTile(
      [
        {
          keys: ['name'],
          values: [VALUE.string('a')],
          features: [{id: 1, tags: [0, 0], geometry: point(), extra: unknown(9)}],
          extra: unknown(11)
        }
      ],
      unknown(7)
    );
    // With the source layer name on each feature.
    const mvt = {...LOCAL, sourceLayer: true};
    const decoded = decode(bytes, mvt);
    if ('error' in decoded) throw decoded.error;
    expect(decoded.features).toMatchObject([{sourceLayer: 'shapes'}]);
    expect(serialize(readFeatures(bytes, mvt))).toBe(serialize(decoded.features));
    expectWorkerAsMainThread(bytes, mvt);
  });

  test('reads a tile that ends too early as the MVT decoder does', () => {
    const bytes = encodeTile([
      {
        keys: ['name', 'rank'],
        values: [VALUE.string('a'), VALUE.uint(300), VALUE.double(0.5)],
        features: [
          {id: 1, tags: [0, 0, 1, 1], geometry: point()},
          {id: 300, type: 2, tags: [1, 2], geometry: encodeLines([[[0, 0], [100, 200], [4000, 3000]]])},
          {id: 3, type: 3, geometry: encodeLines([square(0, 0, 100)], true)}
        ]
      }
    ]);
    for (let length = 0; length < bytes.byteLength; length++) {
      expectWorkerAsMainThread(bytes.slice(0, length));
    }
    // The last geometry of the tile ends before the y of its point.
    const geometry = point().slice(0, 3);
    const end = bytesField(3, [...bytesField(1, utf8('shapes')), ...bytesField(2, encodeFeature({geometry}))]);
    const partial = new Uint8Array(end).buffer;
    expect(decode(partial, LOCAL)).toHaveProperty('error');
    expectWorkerAsMainThread(partial);
  });

  test('reads the polygons and the lines of the geometry as the MVT decoder does', () => {
    const outer = square(0, 0, 100);
    const hole = [...square(10, 10, 20)].reverse();
    // A ring with no area: the decoder drops it.
    const flat = [
      [200, 0],
      [210, 0],
      [220, 0]
    ];
    const bytes = encodeTile([
      {
        features: [
          {type: 3, geometry: encodeLines([outer, hole, flat, square(300, 300)], true)},
          {type: 3, geometry: encodeLines([square(400, 400)], true)},
          {type: 2, geometry: encodeLines([outer])},
          {type: 2, geometry: encodeLines([outer, square(500, 500)])},
          {type: 1, geometry: encodeLines([[[1, 2]], [[3, 4]]])}
        ]
      }
    ]);
    const decoded = decode(bytes, LOCAL);
    if ('error' in decoded) throw decoded.error;
    expect(decoded.features.map(({geometry}: any) => geometry.type)).toEqual([
      'MultiPolygon',
      'Polygon',
      'LineString',
      'MultiLineString',
      'MultiPoint'
    ]);
    expect(serialize(readFeatures(bytes, LOCAL))).toBe(serialize(decoded.features));
    const tile = readTaskTile(bytes.slice(0), LOCAL)!;
    const types = tile.features.map((_, index) => GEOMETRY_TYPES[tile.writeGeometry(index, [] as number[], [] as number[])]);
    expect(types).toEqual(decoded.features.map(({geometry}: any) => geometry.type));
    expectWorkerAsMainThread(bytes);
  });

  test.each([
    ['a known tile field of another wire type', encodeTile([], varintField(3, 1))],
    [
      'a known layer field of another wire type',
      encodeTile([{features: [{geometry: point()}], extra: bytesField(5, [1])}])
    ],
    [
      'a known feature field of another wire type',
      encodeTile([{features: [{geometry: point(), extra: bytesField(1, [1])}]}])
    ],
    ['an unknown value field', encodeTile([{keys: ['a'], values: [varintField(8, 1)], features: [{tags: [0, 0], geometry: point()}]}])],
    ['a feature tag out of range', encodeTile([{keys: ['a'], values: [VALUE.uint(1)], features: [{tags: [0, 1], geometry: point()}]}])],
    ['a feature of an unknown type', encodeTile([{features: [{type: 4, geometry: point()}]}])],
    ['a short string that is not UTF-8', encodeTile([{keys: [], features: [{geometry: point()}], extra: bytesField(3, [0x61, 0xff])}])],
    ['a varint of more than 10 bytes', encodeTile([{features: [{geometry: point()}], extra: [...fieldKey(15, 0), ...Array(10).fill(0xff), 1]}])],
    ['a field that ends after the tile', new Uint8Array([...bytesField(3, encodeLayer({features: [{geometry: point()}]})), ...fieldKey(9, 1), 1, 2]).buffer],
    ['an unknown wire type', encodeTile([], fieldKey(9, 3))]
  ])('leaves %s to the MVT decoder', (_, bytes) => {
    expect(throwsReadError(() => readTaskTile(bytes.slice(0), LOCAL))).toBe(true);
    expectWorkerAsMainThread(bytes);
  });

  test.each([
    ['a feature without geometry', {features: [{}, {geometry: point()}]}, undefined],
    [
      'a point without positions',
      {features: [{geometry: varint((1 << 3) | 7)}, {geometry: point()}]},
      // The decoder makes a point of no numbers, which the worker's columns cannot hold.
      'A tile feature has a position that is not two numbers'
    ],
    ['an unknown geometry command', {features: [{type: 2, geometry: varint((1 << 3) | 3)}]}, undefined],
    [
      'more than one tags field',
      {keys: ['name'], values: [VALUE.string('a')], features: [{tags: [0, 0], geometry: point(), extra: bytesField(2, [0, 0])}]},
      undefined
    ]
  ])('leaves the geometry and properties of %s to the MVT decoder', (_, layer, workerError) => {
    const bytes = encodeTile([layer as LayerSpec]);
    const tile = readTaskTile(bytes.slice(0), LOCAL)!;
    // The features read; the geometry or properties of the first one do not.
    expect(tile.features.length).toBe(layer.features.length);
    expect(
      throwsReadError(() => {
        tile.getGeometry(0);
        tile.writeGeometry(0, [] as number[], [] as number[]);
        tile.writeProperties(0, [] as number[]);
      })
    ).toBe(true);
    expectWorkerAsMainThread(bytes, LOCAL, STYLE_LAYERS, workerError);
  });

  test('keeps a `__proto__` key as a property, as the MVT decoder does', () => {
    const bytes = encodeTile([
      {keys: ['__proto__', 'name'], values: [VALUE.string('a')], features: [{tags: [0, 0, 1, 0], geometry: point()}]}
    ]);
    const decoded = decode(bytes, LOCAL);
    if ('error' in decoded) throw decoded.error;
    const [feature] = readFeatures(bytes, LOCAL);
    expect(Object.keys(feature.properties)).toEqual(Object.keys(decoded.features[0].properties));
    expect(Object.getPrototypeOf(feature.properties)).toBe(Object.prototype);
    expect(serialize([feature])).toBe(serialize(decoded.features));
    expectWorkerAsMainThread(bytes);
  });

  test('leaves the features in longitude/latitude to the MVT decoder', () => {
    const bytes = encodeTile([
      {
        keys: ['name', 'height'],
        values: [VALUE.string('a'), VALUE.double(-0), VALUE.double(0)],
        features: [
          {id: 3, tags: [0, 0, 1, 1], geometry: point()},
          {id: 4, tags: [1, 2], type: 3, geometry: encodeLines([square(0, 0, 100)], true)},
          {type: 2, tags: [0, 0], geometry: encodeLines([square(0, 0, 50), square(60, 60)])}
        ]
      }
    ]);
    const wgs84 = {...LOCAL, coordinates: 'wgs84' as const};
    expect(readTaskTile(bytes.slice(0), wgs84)).toBeNull();
    const content = expectWorkerAsMainThread(bytes, wgs84)!;
    // `-0` and `0` stay two values.
    const [first, second] = new TileFilters().createTilePass(content).filter(STYLE_LAYERS[0], INDEX.z + 1);
    expect(Object.is(first.properties.height, -0)).toBe(true);
    expect(Object.is(second.properties.height, 0)).toBe(true);
  });
});

describe('TileTask on hand-encoded tiles', () => {
  test('triangulates a polygon with more rings than a fill draws as the main thread does', () => {
    // One outer ring with more holes than `MAX_FILL_RINGS`: the fill keeps the largest rings.
    const holes = Array.from({length: MAX_FILL_RINGS + 10}, (_, i) =>
      [...square(10 + (i % 40) * 50, 10 + Math.floor(i / 40) * 50, 20 + (i % 7))].reverse()
    );
    const bytes = encodeTile([{features: [{type: 3, geometry: encodeLines([square(0, 0, 4000), ...holes], true)}]}]);
    const fill = styleLayer('fill', undefined, 'fill');
    const content = expectWorkerAsMainThread(bytes, LOCAL, [fill])!;
    const decoded = decodeTileFeatures(bytes.slice(0), LOCAL);
    const polygons = getTileFillPolygons(decoded, null);
    expect(getFillRings(decoded[0].geometry.coordinates)).toHaveLength(MAX_FILL_RINGS);
    const expected = triangulateFillPolygons(flattenFillPolygons(polygons));
    const {fills} = (content as any).parts[0].result;
    expect(Array.from(fills.triangles.indices)).toEqual(Array.from(expected.indices));
    expect(Array.from(fills.triangles.positions)).toEqual(Array.from(expected.positions));
  });

  test('keeps selecting the features after it drops the filters it kept', () => {
    const bytes = encodeTile([
      {
        keys: ['rank'],
        values: Array.from({length: 4}, (_, i) => VALUE.uint(i)),
        features: Array.from({length: 4}, (_, i) => ({tags: [0, i], geometry: point(i, i)}))
      }
    ]);
    // More filter groups than the worker keeps (2000), in two tiles.
    const layers = Array.from({length: 2100}, (_, i) => styleLayer(`rank-${i}`, ['==', ['get', 'rank'], i]));
    for (const part of [layers.slice(0, 1100), [...layers.slice(0, 4), ...layers.slice(1000)]]) {
      const result = processTileTask({bytes: bytes.slice(0), mvt: LOCAL, groups: getTileTaskGroups(part), zooms: [INDEX.z]});
      if ('error' in result) throw new Error(result.error);
      expect(result.selections).toHaveLength(part.length);
      expect(result.selections.map(({selections}) => selections[0].length)).toEqual(
        part.map(({filter}) => (filter[2] < 4 ? 1 : 0))
      );
    }
    expectWorkerAsMainThread(bytes, LOCAL, layers.slice(0, 8));
  });
});

describe('getFilterPropertyKeys', () => {
  const group = (filter: unknown) => ({key: JSON.stringify(filter), filter, fill: false});

  test('reads the strings of the objects of a filter', () => {
    expect(getFilterPropertyKeys([group(['==', ['get', 'class'], ['literal', {a: 'b'}]])])).toEqual(
      new Set(['==', 'get', 'class', 'literal', 'b'])
    );
    expect(getFilterPropertyKeys([group(['in', 'class', 1, null, true])])).toEqual(new Set(['in', 'class']));
  });

  test('is null when one filter of the groups can read any key', () => {
    expect(getFilterPropertyKeys([group(['has', 'name']), group(['==', ['get', 'a', ['properties']], 1])])).toBeNull();
    expect(getFilterPropertyKeys([group(['has', 'name']), group(['get', {key: ['properties']}])])).toBeNull();
    expect(getFilterPropertyKeys([group(['has', ['get', 'key']])])).toBeNull();
  });

  test('reads all properties for a filter that reads a computed key, as the main thread does', () => {
    const bytes = encodeTile([
      {
        keys: ['kind', 'road', 'river'],
        values: [VALUE.string('road'), VALUE.string('river'), VALUE.bool(true)],
        features: [
          {tags: [0, 0, 1, 2], geometry: point()},
          {tags: [0, 1, 2, 2], geometry: point()},
          {tags: [0, 1], geometry: point()}
        ]
      }
    ]);
    const computed = styleLayer('computed', ['to-boolean', ['get', ['get', 'kind']]]);
    expect(getFilterPropertyKeys(getTileTaskGroups([computed]))).toBeNull();
    const content = expectWorkerAsMainThread(bytes, LOCAL, [computed])!;
    expect(new TileFilters().createTilePass(content).filter(computed, INDEX.z + 1)).toHaveLength(2);
  });
});

describe('getTileTaskGroups', () => {
  test('leaves a filter whose global state cannot be sent to a worker to the main thread', () => {
    const state: any = {roadClass: 'minor'};
    state.self = state;
    const filter = ['==', ['get', 'class'], ['global-state', 'roadClass']];
    const layer = styleLayer('state', filter);
    bindStyleGlobalState(filter, state);
    expect(getTileFilterKey(layer, JSON.stringify(filter))).toBeUndefined();
    expect(getTileTaskGroups([layer, styleLayer('all')])).toHaveLength(1);
  });
});

describe('getAllTileFeatures', () => {
  test('is null for a tile content that is not features', () => {
    expect(getAllTileFeatures(null)).toBeNull();
    expect(getAllTileFeatures({})).toBeNull();
    const features = [{type: 'Feature'}];
    expect(getAllTileFeatures(features)).toBe(features);
  });
});

describe('tile-task-worker', () => {
  test('starts the tile task in the worker', async () => {
    const initializeTaskWorker = vi.fn(async () => {});
    vi.doMock('@math.gl/tasks', () => ({initializeTaskWorker}));
    await import('../src/tile-task-worker');
    const task = await import('../src/tile-task');
    expect(initializeTaskWorker).toHaveBeenCalledWith(task.TileTask);
  });
});
