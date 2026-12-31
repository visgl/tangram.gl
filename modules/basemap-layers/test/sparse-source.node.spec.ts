// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {log} from '@deck.gl/core';
import {afterEach, describe, expect, test, vi} from 'vitest';
import {registerBasemapProtocol, unregisterBasemapProtocol} from '../src/basemap-protocol';
import {getBasemapLayers} from '../src/globe-layers';
import {querySourceFeaturesInTiles} from '../src/source-features';
import {SparseTileLoader} from '../src/sparse-tile-loader';
import {resolveBasemapStyle} from '../src/style-resolver';
import {encodeBoxTile} from './fixtures/mvt-test-tile';

afterEach(() => vi.restoreAllMocks());

type Index = {x: number; y: number; z: number};

/** A tile with one polygon, id 1, that covers the world to 80 degrees of latitude. */
const createTile = () => encodeBoxTile([-180, -80, 180, 80]).slice().buffer;
const notFound = () => new Response('Not found', {status: 404});

/**
 * The `getTileData` of the tileset of a vector source, on a server with the tiles of `tiles`, by
 * `z/x/y`. All other tiles are missing.
 */
function createSource(tiles: Record<string, () => Response | Promise<Response>>, source: object = {}, props: object = {}) {
  const requests: string[] = [];
  const signals: AbortSignal[] = [];
  const fetchTile = vi.fn(async (url: string, init?: RequestInit) => {
    const tile = String(url).replace(/^.*test\//, '');
    requests.push(tile);
    if (init?.signal) {
      signals.push(init.signal);
    }
    return (tiles[tile] ?? notFound)();
  });
  const definition = {type: 'vector', tiles: ['https://tiles.test/{z}/{x}/{y}'], ...source};
  const layers: any[] = getBasemapLayers({
    mode: 'map',
    zoom: 3,
    styleDefinition: {
      version: 8,
      sources: {shapes: definition},
      layers: [{id: 'fill', type: 'fill', source: 'shapes', 'source-layer': 'shapes'}]
    },
    loadOptions: {fetch: fetchTile},
    ...props
  } as any);
  const {getTileData} = layers.find(layer => layer.props.data?.opts?.getTileData).props.data.opts;
  const load = (index: Index, signal?: AbortSignal): Promise<any> =>
    getTileData({index, id: `${index.x}-${index.y}-${index.z}`, bbox: {}, signal});
  return {requests, signals, load, definition};
}

const TARGET = {x: 33, y: 21, z: 6};

describe('a tile that the server does not have', () => {
  test('is cut from the nearest ancestor of a sparse source', async () => {
    const {requests, load, definition} = createSource(
      {'3/4/2': () => new Response(createTile()), '2/2/1': () => new Response(createTile())},
      {sparse: true}
    );
    const features = await load(TARGET);
    // The requests of MapLibre GL JS: one zoom level after the other, to the first tile that exists.
    expect(requests).toEqual(['6/33/21', '5/16/10', '4/8/5', '3/4/2']);
    expect(features).toHaveLength(1);
    expect(features[0]).toMatchObject({id: 1, properties: {layerName: 'shapes'}});
    // The fixture has the polygon in the units of tile 0/0/0, so it covers tile 3/4/2 to its edges.
    const positions = features[0].geometry.coordinates.flat() as number[][];
    const buffer = 128 / 4096;
    expect(new Set(positions.map(([x]) => x))).toEqual(new Set([-buffer, 1 + buffer]));

    const tile = {index: TARGET, contentReady: true, content: features};
    const [feature] = querySourceFeaturesInTiles([tile], 'shapes', definition, {sourceLayer: 'shapes'});
    expect(feature).toMatchObject({id: 1, source: 'shapes', sourceLayer: 'shapes', tile: TARGET});
    const longitudes = (feature.geometry.coordinates as number[][][])[0].map(([longitude]) => longitude);
    expect(Math.min(...longitudes)).toBeCloseTo(((33 - buffer) / 64) * 360 - 180, 6);
    expect(Math.max(...longitudes)).toBeCloseTo(((34 + buffer) / 64) * 360 - 180, 6);
  });

  test('fails without other requests if the source is not sparse', async () => {
    for (const source of [{}, {sparse: false}]) {
      const {requests, load} = createSource({'3/4/2': () => new Response(createTile())}, source);
      await expect(load(TARGET)).rejects.toMatchObject({response: {status: 404}});
      expect(requests).toEqual(['6/33/21']);
    }
  });

  test('is empty if no ancestor exists down to the minzoom', async () => {
    const {requests, load} = createSource({}, {sparse: true, minzoom: 4});
    expect(await load(TARGET)).toBeNull();
    expect(requests).toEqual(['6/33/21', '5/16/10', '4/8/5']);
  });

  test('looks for an ancestor at most 10 zoom levels up', async () => {
    const {requests, load} = createSource({}, {sparse: true});
    expect(await load({x: 1024, y: 1024, z: 14})).toBeNull();
    expect(requests).toHaveLength(11);
    expect(requests.at(-1)).toBe('4/1/1');
  });

  test('has no data if its ancestor has none', async () => {
    for (const empty of [() => new Response(null, {status: 204}), () => new Response(new ArrayBuffer(0))]) {
      const {requests, load} = createSource({'5/16/10': empty}, {sparse: true});
      expect((await load(TARGET)) ?? []).toEqual([]);
      expect(requests).toEqual(['6/33/21', '5/16/10']);
    }
  });
});

describe('a sparse source looks for no ancestor', () => {
  test('of a tile without content: such a tile exists', async () => {
    for (const empty of [() => new Response(null, {status: 204}), () => new Response(new ArrayBuffer(0))]) {
      const {requests, load} = createSource({'6/33/21': empty}, {sparse: true});
      expect((await load(TARGET)) ?? []).toEqual([]);
      expect(requests).toEqual(['6/33/21']);
    }
  });

  test('of a tile that fails in another way than a 404', async () => {
    const {requests, load} = createSource(
      {'6/33/21': () => new Response('', {status: 500})},
      {sparse: true}
    );
    await expect(load(TARGET)).rejects.toMatchObject({response: {status: 500}});
    expect(requests).toEqual(['6/33/21']);
  });

  test('past an ancestor that fails, and it requests this ancestor again for the next tile', async () => {
    let status = 503;
    const {requests, load} = createSource(
      {'5/16/10': () => (status === 200 ? new Response(createTile()) : new Response('', {status}))},
      {sparse: true}
    );
    await expect(load(TARGET)).rejects.toMatchObject({response: {status: 503}});
    expect(requests).toEqual(['6/33/21', '5/16/10']);
    status = 200;
    expect(await load({...TARGET, x: 32})).toHaveLength(1);
    expect(requests).toEqual(['6/33/21', '5/16/10', '6/32/21', '5/16/10']);
  });
});

test('an ancestor that cannot be read is not kept', async () => {
  let bytes = new Uint8Array([26, 5]).buffer;
  const {requests, load} = createSource({'5/16/10': () => new Response(bytes)}, {sparse: true});
  await expect(load(TARGET)).rejects.toThrow();
  bytes = createTile();
  expect(await load({...TARGET, x: 32})).toHaveLength(1);
  expect(requests).toEqual(['6/33/21', '5/16/10', '6/32/21', '5/16/10']);
});

test('a tile that was missing is an ancestor after it loads', async () => {
  let hasTile = false;
  const {requests, load} = createSource(
    {'5/16/10': () => (hasTile ? new Response(createTile()) : notFound())},
    {sparse: true, minzoom: 5}
  );
  expect(await load(TARGET)).toBeNull();
  hasTile = true;
  expect(await load({x: 16, y: 10, z: 5})).toHaveLength(1);
  expect(await load(TARGET)).toHaveLength(1);
  expect(requests).toEqual(['6/33/21', '5/16/10', '5/16/10', '6/33/21', '5/16/10']);
});

test('a tile that loads while a search finds it missing is an ancestor for the next tile', async () => {
  const answers: ((response: Response) => void)[] = [];
  const {requests, load} = createSource(
    {'5/16/10': () => new Promise<Response>(resolve => answers.push(resolve))},
    {sparse: true, minzoom: 5}
  );
  const first = load(TARGET);
  await vi.waitFor(() => expect(answers).toHaveLength(1));
  const direct = load({x: 16, y: 10, z: 5});
  await vi.waitFor(() => expect(answers).toHaveLength(2));
  answers[1](new Response(createTile()));
  expect(await direct).toHaveLength(1);
  answers[0](notFound());
  expect(await first).toBeNull();
  const next = load({...TARGET, x: 32});
  await vi.waitFor(() => expect(answers).toHaveLength(3));
  answers[2](new Response(createTile()));
  expect(await next).toHaveLength(1);
  expect(requests).toHaveLength(5);
});

test('an ancestor with data stays when the source loads the same tile itself', async () => {
  const {requests, load} = createSource({'5/16/10': () => new Response(createTile())}, {sparse: true});
  await load(TARGET);
  await load({x: 16, y: 10, z: 5});
  await load({...TARGET, x: 32});
  expect(requests).toEqual(['6/33/21', '5/16/10', '5/16/10', '6/32/21']);
});

test('a kept ancestor that the server does not have any more is not an ancestor for the next tile', async () => {
  let hasTile = true;
  const {requests, load} = createSource(
    {
      '5/16/10': () => (hasTile ? new Response(createTile()) : notFound()),
      // An ancestor without data, so that the two ancestors give different features.
      '4/8/5': () => new Response(null, {status: 204})
    },
    {sparse: true}
  );
  expect(await load(TARGET)).toHaveLength(1);
  hasTile = false;
  expect((await load({x: 16, y: 10, z: 5})) ?? []).toHaveLength(0);
  const count = requests.length;
  expect(requests).toEqual(['6/33/21', '5/16/10', '5/16/10', '4/8/5']);
  // Both kept results are used: `5/16/10` is missing, and `4/8/5` is the ancestor.
  expect((await load({...TARGET, x: 32})) ?? []).toHaveLength(0);
  expect(requests.slice(count)).toEqual(['6/32/21']);
});

test('a tile that waits for an ancestor gets it, also if the source then finds this ancestor missing', async () => {
  const answers: ((response: Response) => void)[] = [];
  const {requests, load} = createSource(
    {'5/16/10': () => new Promise<Response>(resolve => answers.push(resolve))},
    {sparse: true, minzoom: 5}
  );
  const first = load(TARGET);
  await vi.waitFor(() => expect(answers).toHaveLength(1));
  const direct = load({x: 16, y: 10, z: 5});
  await vi.waitFor(() => expect(answers).toHaveLength(2));
  answers[1](notFound());
  expect(await direct).toBeNull();
  answers[0](new Response(createTile()));
  expect(await first).toHaveLength(1);
  // The answer for the tile itself stays.
  expect(await load({...TARGET, x: 32})).toBeNull();
  expect(requests).toEqual(['6/33/21', '5/16/10', '5/16/10', '6/32/21']);
});

test('features that the `fetch` of an application decoded are not cut and not kept, with one warning', async () => {
  const warn = vi.spyOn(log, 'warn').mockImplementation(() => () => {});
  const requestTile = vi.fn(async () => [{type: 'Feature'}]);
  const loader = new SparseTileLoader(0, requestTile);
  expect(await loader.load(TARGET)).toBeNull();
  expect(await loader.load({...TARGET, x: 32})).toBeNull();
  expect(requestTile).toHaveBeenCalledTimes(1);
  expect(warn).toHaveBeenCalledTimes(1);
  expect(await [...(loader as any).entries.values()].at(-1).promise).toBe('decoded');
});

describe('the missing tiles of a sparse source share their ancestors', () => {
  /** The 64 tiles of zoom 6 in tile 3/4/2. */
  const indices = Array.from({length: 64}, (_, i) => ({x: 32 + (i % 8), y: 16 + Math.floor(i / 8), z: 6}));

  test('a view of 64 missing tiles requests each ancestor one time', async () => {
    const {requests, load} = createSource({'3/4/2': () => new Response(createTile())}, {sparse: true});
    const contents = await Promise.all(indices.map(index => load(index)));
    expect(contents.every(features => features.length === 1)).toBe(true);
    // 64 tiles, then 16 + 4 + 1 ancestors. MapLibre GL JS sends 64 * 4 = 256 requests.
    expect(new Set(requests).size).toBe(requests.length);
    expect(requests).toHaveLength(64 + 16 + 4 + 1);

    // Tiles that load later find the ancestors in the cache.
    requests.length = 0;
    await load({x: 64, y: 32, z: 7});
    expect(requests).toEqual(['7/64/32']);
  });

  test('a cancelled tile does not stop the request that another tile waits for', async () => {
    let send: (response: Response) => void = () => {};
    const {requests, signals, load} = createSource(
      {'5/16/10': () => new Promise<Response>(resolve => (send = resolve))},
      {sparse: true}
    );
    const [first, second] = [new AbortController(), new AbortController()];
    const cancelled = load(TARGET, first.signal);
    const kept = load({...TARGET, x: 32}, second.signal);
    await vi.waitFor(() => expect(requests).toContain('5/16/10'));
    await new Promise(resolve => setTimeout(resolve, 10));
    first.abort();
    await expect(cancelled).rejects.toMatchObject({name: 'AbortError'});
    expect(signals.at(-1)!.aborted).toBe(false);
    send(new Response(createTile()));
    expect(await kept).toHaveLength(1);
  });

  test('an ancestor that no tile waits for is cancelled, and a later tile requests it again', async () => {
    let isAnswered = false;
    const {requests, signals, load} = createSource(
      {'5/16/10': () => (isAnswered ? new Response(createTile()) : new Promise<Response>(() => {}))},
      {sparse: true}
    );
    const controller = new AbortController();
    const cancelled = load(TARGET, controller.signal);
    await vi.waitFor(() => expect(requests).toContain('5/16/10'));
    controller.abort();
    await expect(cancelled).rejects.toMatchObject({name: 'AbortError'});
    expect(signals.at(-1)!.aborted).toBe(true);
    isAnswered = true;
    expect(await load({...TARGET, x: 32})).toHaveLength(1);
    expect(requests.filter(tile => tile === '5/16/10')).toHaveLength(2);
  });
});

test('`scheme`, `transformRequest` and a protocol apply to the requests of the ancestors', async () => {
  const tms = createSource({'5/16/21': () => new Response(createTile())}, {sparse: true, scheme: 'tms'});
  expect(await tms.load(TARGET)).toHaveLength(1);
  expect(tms.requests).toEqual(['6/33/42', '5/16/21']);

  const transformRequest = vi.fn((url: string) => ({url: url.replace('/5/16/10', '/5/16/10?key=1')}));
  const transformed = createSource(
    {'5/16/10?key=1': () => new Response(createTile())},
    {sparse: true},
    {transformRequest}
  );
  expect(await transformed.load(TARGET)).toHaveLength(1);
  expect(transformRequest.mock.calls.map(([url, type]: any) => [url, type])).toEqual([
    ['https://tiles.test/6/33/21', 'Tile'],
    ['https://tiles.test/5/16/10', 'Tile']
  ]);

  const requests: string[] = [];
  registerBasemapProtocol('sparse-test', async ({url}) => {
    requests.push(url);
    if (url !== 'sparse-test://tiles/4/8/5') {
      throw Object.assign(new Error('No tile'), {status: 404});
    }
    return {data: createTile()};
  });
  try {
    const protocol = createSource({}, {sparse: true, tiles: ['sparse-test://tiles/{z}/{x}/{y}']});
    expect(await protocol.load(TARGET)).toHaveLength(1);
    expect(requests.map(url => url.slice('sparse-test://tiles/'.length))).toEqual(['6/33/21', '5/16/10', '4/8/5']);
  } finally {
    unregisterBasemapProtocol('sparse-test');
  }
});

test('a TileJSON gives `sparse`, and the property of the source has precedence', async () => {
  const fetchJson = async () =>
    new Response(JSON.stringify({tiles: ['https://tiles.test/{z}/{x}/{y}'], sparse: true}));
  for (const [source, expected] of [[{}, true], [{sparse: false}, false], [{sparse: true}, true]] as const) {
    const style = await resolveBasemapStyle(
      {version: 8, sources: {shapes: {type: 'vector', url: 'https://tiles.test/tiles.json', ...source}}, layers: []} as any,
      {fetch: fetchJson as typeof fetch}
    );
    expect(style.sources!.shapes!.sparse).toBe(expected);
  }
});
