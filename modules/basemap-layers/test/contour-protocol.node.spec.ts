// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/* eslint-disable import/no-extraneous-dependencies */
import {MVTLoader} from '@loaders.gl/tiles/mvt';
import {VectorTile} from '@mapbox/vector-tile';
import mlcontour from 'maplibre-contour';
import Pbf from 'pbf';
import {afterEach, describe, expect, test, vi} from 'vitest';
import {
  DEFAULT_MVT_FETCH,
  getBasemapLayerFetch,
  isBasemapProtocolUrl,
  registerBasemapProtocol,
  unregisterBasemapProtocol
} from '../src/basemap-protocol';
import type {BasemapProtocolHandler} from '../src/basemap-protocol';

const DEM_URL = 'dem://{z}/{x}/{y}';
const TILE = '10/500/300';

/** A loader that returns the tile bytes, so the test decodes the MVT itself. */
const RAW_LOADER = {
  name: 'Raw tile bytes',
  id: 'raw',
  module: 'test',
  version: '0',
  extensions: ['pbf'],
  mimeTypes: ['application/x-protobuf'],
  binary: true,
  tests: [() => true],
  options: {},
  parse: async (arrayBuffer: ArrayBuffer) => arrayBuffer
};

/** A layer stub for the layer fetch, as in basemap-protocol.node.spec.ts, with RAW_LOADER. */
const LAYER_STUB = {props: {loaders: [RAW_LOADER]}, getLoadOptions: () => null} as any;

type DemSourceInstance = InstanceType<typeof mlcontour.DemSource>;

const sources: DemSourceInstance[] = [];

afterEach(() => {
  for (const demSource of sources.splice(0)) {
    unregisterBasemapProtocol(demSource.contourProtocolId);
    unregisterBasemapProtocol(demSource.sharedDemProtocolId);
  }
});

/**
 * Creates a maplibre-contour DEM source on the main thread, with a synthetic DEM in place of
 * fetched and decoded image tiles, and connects it to BasemapLayer's protocol registry.
 */
function makeDemSource(options: {
  id?: string;
  elevation: (column: number) => number;
  getTile?: (url: string, abortController: AbortController) => Promise<{data: Blob}>;
  addProtocol?: (scheme: string, handler: unknown) => void;
}): DemSourceInstance {
  const demSource = new mlcontour.DemSource({
    url: DEM_URL,
    encoding: 'terrarium',
    maxzoom: 12,
    worker: false,
    id: options.id
  });
  demSource.manager = new mlcontour.LocalDemManager({
    demUrlPattern: DEM_URL,
    cacheSize: 16,
    encoding: 'terrarium',
    maxzoom: 12,
    timeoutMs: 10000,
    getTile: options.getTile ?? (async () => ({data: new Blob([])})),
    decodeImage: async () => {
      const data = new Float32Array(256 * 256);
      for (let row = 0; row < 256; row++) {
        for (let column = 0; column < 256; column++) {
          data[row * 256 + column] = options.elevation(column);
        }
      }
      return {width: 256, height: 256, data};
    }
  });
  // The setup of the docs: maplibre-contour types its handlers for MapLibre GL JS.
  demSource.setupMaplibre({
    addProtocol:
      options.addProtocol ??
      ((scheme, handler) =>
        registerBasemapProtocol(scheme, handler as unknown as BasemapProtocolHandler))
  });
  sources.push(demSource);
  return demSource;
}

/** Returns the contour tile URL of `TILE`, with 100 m minor and 500 m major lines. */
function getContourUrl(demSource: DemSourceInstance): string {
  return demSource
    .contourProtocolUrl({
      thresholds: {10: [100, 500]},
      elevationKey: 'ele',
      levelKey: 'level',
      contourLayer: 'contours'
    })
    .replace('{z}/{x}/{y}', TILE);
}

/** Loads a URL with the layer fetch that BasemapLayer gives its vector tile layers. */
function loadVectorTile(url: string, signal?: AbortSignal): Promise<unknown> {
  const layerFetch = getBasemapLayerFetch(DEFAULT_MVT_FETCH, 'arrayBuffer');
  return layerFetch(url, {propName: 'data', layer: LAYER_STUB, signal}) as Promise<unknown>;
}

/** Decodes the `contours` layer features of MVT bytes. */
function getContourFeatures(bytes: unknown): Record<string, unknown>[] {
  const buffer = bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : (bytes as Uint8Array);
  const layers = new VectorTile(new Pbf(buffer)).layers as Record<
    string,
    {length: number; feature: (index: number) => {properties: Record<string, unknown>}}
  >;
  const layer = layers.contours;
  const features: Record<string, unknown>[] = [];
  for (let index = 0; index < (layer?.length ?? 0); index++) {
    features.push(layer.feature(index).properties);
  }
  return features;
}

describe('maplibre-contour through registerBasemapProtocol', () => {
  test('maplibre-contour registers its schemes through registerBasemapProtocol', () => {
    const demSource = makeDemSource({id: 'contour-schemes', elevation: column => column * 10});
    expect(isBasemapProtocolUrl(getContourUrl(demSource))).toBe(true);
    expect(isBasemapProtocolUrl(demSource.sharedDemProtocolUrl)).toBe(true);
  });

  test('a contour tile loads through the layer fetch with ele and level', async () => {
    const demSource = makeDemSource({id: 'contour-slope', elevation: column => column * 10});
    const features = getContourFeatures(await loadVectorTile(getContourUrl(demSource)));
    expect(features.length).toBeGreaterThan(0);
    for (const properties of features) {
      const elevation = properties.ele as number;
      expect(typeof elevation).toBe('number');
      expect(elevation % 100).toBe(0);
      expect(properties.level).toBe(elevation % 500 === 0 ? 1 : 0);
    }
  });

  test('a flat DEM gives a contour tile without lines', async () => {
    const demSource = makeDemSource({id: 'contour-flat', elevation: () => 0});
    const bytes = await loadVectorTile(getContourUrl(demSource));
    // maplibre-contour returns an MVT without line features, which loads as a tile with no data.
    expect(bytes).toBeInstanceOf(ArrayBuffer);
    expect(getContourFeatures(bytes)).toEqual([]);
  });

  test('aborting a contour tile aborts the maplibre-contour request', async () => {
    const controllers: AbortController[] = [];
    const demSource = makeDemSource({
      id: 'contour-abort',
      elevation: column => column * 10,
      getTile: (_, abortController) => {
        controllers.push(abortController);
        return new Promise(() => {});
      }
    });
    const tile = new AbortController();
    const request = loadVectorTile(getContourUrl(demSource), tile.signal);
    await vi.waitFor(() => expect(controllers.length).toBeGreaterThan(0));
    tile.abort();
    await expect(request).rejects.toMatchObject({name: 'AbortError'});
    await vi.waitFor(() => expect(controllers.every(controller => controller.signal.aborted)).toBe(true));
  });

  test('two DEM sources register different schemes', async () => {
    // Without an id, as on most pages, maplibre-contour gives each source its own prefix.
    const first = makeDemSource({elevation: column => column * 10});
    const second = makeDemSource({elevation: column => 1000 + column * 5});
    expect(first.contourProtocolId).not.toBe(second.contourProtocolId);
    // The first DEM rises from 0 m and the second from 1000 m, so a swapped scheme changes the lowest line.
    const lowest = [];
    for (const demSource of [first, second]) {
      const features = getContourFeatures(await loadVectorTile(getContourUrl(demSource)));
      expect(features.length).toBeGreaterThan(0);
      lowest.push(Math.min(...features.map(properties => properties.ele as number)));
    }
    expect(lowest).toEqual([100, 1100]);
  });

  test('MVTLoader decodes a contour tile into lines with ele and level', async () => {
    const demSource = makeDemSource({id: 'contour-mvt', elevation: column => column * 10});
    const layerFetch = getBasemapLayerFetch(DEFAULT_MVT_FETCH, 'arrayBuffer');
    // The load options that MVTLayer gives its fetch.
    const layer = {
      props: {loaders: [MVTLoader]},
      getLoadOptions: () => ({core: {mimeType: 'application/x-protobuf', worker: false}})
    } as any;
    // MVTLoader returns a GeoArrow table: one row per line, with ele, level and a geometry column.
    const table = (await layerFetch(getContourUrl(demSource), {propName: 'data', layer})) as {
      numRows: number;
      getChild: (name: string) => {toArray: () => ArrayLike<unknown>} | null;
    };
    expect(table.numRows).toBeGreaterThan(0);
    const elevations = Array.from(table.getChild('ele')?.toArray() ?? []) as number[];
    const levels = Array.from(table.getChild('level')?.toArray() ?? []) as number[];
    expect(elevations).toHaveLength(table.numRows);
    for (const [index, elevation] of elevations.entries()) {
      expect(elevation % 100).toBe(0);
      expect(levels[index]).toBe(elevation % 500 === 0 ? 1 : 0);
    }
    expect(table.getChild('geometry')).not.toBeNull();
  });
});
