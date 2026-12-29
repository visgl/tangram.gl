// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {describe, expect, test, vi} from 'vitest';
import {WebMercatorViewport} from '@deck.gl/core';
import {StyledMVTLayer} from '../src/globe-layers';
import {getTileFeaturesInLngLat} from '../src/projected-tile-data';
import {Tileset2D} from '@loaders.gl/tiles/tileset-2d';
import {BasemapLayer} from '../src/basemap-layer';

const source = {type: 'vector', maxzoom: 0, tiles: ['https://example.com/{z}/{x}/{y}.pbf']};
const style: any = {
  version: 8,
  sources: {
    tiles: source,
    raster: {type: 'raster', tiles: ['https://example.com/{z}/{x}/{y}.png']}
  },
  layers: [
    {id: 'water', type: 'fill', source: 'tiles', 'source-layer': 'water'},
    {id: 'raster', type: 'raster', source: 'raster'},
    {id: 'roads', type: 'line', source: 'tiles', 'source-layer': 'roads'}
  ]
};
const viewport = new WebMercatorViewport({width: 128, height: 128, zoom: 0});
function createBasemap(fetch: any) {
  const basemap = new BasemapLayer({id: 'test', style, fetch});
  basemap.initializeState();
  basemap.state.resolvedStyle = style;
  basemap.context = {viewport} as any;
  return basemap;
}

describe('basemap shared MVT tiles', () => {
  test('style runs of one source share its cache and keep it through rerenders', () => {
    const basemap = createBasemap(vi.fn());
    const [first, raster, second]: any[] = basemap.renderLayers();
    expect(first).toBeInstanceOf(StyledMVTLayer);
    expect(raster).not.toBeInstanceOf(StyledMVTLayer);
    expect(first.props.data).toBeInstanceOf(Tileset2D);
    expect(second.props.data).toBe(first.props.data);
    expect((basemap.renderLayers()[0] as any).props.data).toBe(first.props.data);
    basemap.finalizeState();
  });

  test('isolates basemap owners and finalizes only the replaced source cache', () => {
    const a = createBasemap(vi.fn());
    const b = createBasemap(vi.fn());
    const cacheA = (a.renderLayers()[0] as any).props.data;
    const cacheB = (b.renderLayers()[0] as any).props.data;
    expect(cacheA).not.toBe(cacheB);
    const finalize = vi.spyOn(cacheA, 'finalize');
    a.state.resolvedStyle = {...style, sources: {...style.sources, tiles: {...source}}};
    expect((a.renderLayers()[0] as any).props.data).not.toBe(cacheA);
    expect(finalize).toHaveBeenCalledTimes(1);
    a.finalizeState();
    b.finalizeState();
  });
});

test('loading options replace the cache, while view mode keeps it', () => {
  const first = createBasemap(vi.fn());
  const cache = (first.renderLayers()[0] as any).props.data;
  const globe = first.clone({mode: 'globe'});
  globe.state = first.state;
  globe.context = first.context;
  expect(
    (globe.renderLayers().find((layer: any) => layer.id === 'test-tiles') as any).props.data
  ).toBe(cache);
  const finalize = vi.spyOn(cache, 'finalize');
  const configured = globe.clone({loadOptions: {mvt: {layerProperty: 'sourceLayer'}}});
  configured.state = globe.state;
  configured.context = globe.context;
  expect(
    (configured.renderLayers().find((layer: any) => layer.id === 'test-tiles') as any).props.data
  ).not.toBe(cache);
  expect(finalize).toHaveBeenCalledTimes(1);
  configured.finalizeState();
});

test('clearing the style finalizes source caches immediately', () => {
  const basemap = createBasemap(vi.fn());
  const cache = (basemap.renderLayers()[0] as any).props.data;
  const finalize = vi.spyOn(cache, 'finalize');
  basemap.setState = ((state: any) => Object.assign(basemap.state, state)) as any;
  basemap.loadStyle(null, null);
  expect(finalize).toHaveBeenCalledTimes(1);
  expect(basemap.state.tilesets.size).toBe(0);
  expect(basemap.renderLayers()).toEqual([]);
  basemap.finalizeState();
  expect(finalize).toHaveBeenCalledTimes(1);
});

test('direct helper callers share decoded tiles and release the cache with the last consumer', async () => {
  const {getBasemapLayers} = await import('../src/globe-layers');
  const [first, , second]: any[] = getBasemapLayers({styleDefinition: style});
  const cache = first.props.data;
  expect(cache).toBeInstanceOf(Tileset2D);
  expect(second.props.data).toBe(cache);
  const decoded: any[] = [];
  const load = vi.fn(async () => decoded);
  cache.setOptions({getTileData: load});
  const finalize = vi.spyOn(cache, 'finalize');
  for (const layer of [first, second]) {
    layer.context = {viewport} as any;
    layer.initializeState();
    layer.setState = ((state: any) => Object.assign(layer.state, state)) as any;
    layer.updateState({changeFlags: {dataChanged: true, propsOrDataChanged: true}} as any);
  }
  await vi.waitFor(() => expect(first.isLoaded && second.isLoaded).toBe(true));
  expect(load).toHaveBeenCalledTimes(1);
  first.finalizeState();
  expect(finalize).not.toHaveBeenCalled();
  second.finalizeState();
  expect(finalize).toHaveBeenCalledTimes(1);
});

test.each(['failed', 'empty', 'populated'])('a %s vector request settles before drawing', async result => {
  const error = new Error('vector fixture');
  const features = [{
    type: 'Feature', id: 0, properties: {layerName: 'water'},
    geometry: {type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]]}
  }];
  const onError = vi.fn();
  const onTileLoad = vi.fn();
  const viewportCallback = vi.fn();
  const basemap = new BasemapLayer({id: 'test', style, onError, onTileLoad, onViewportLoad: viewportCallback});
  basemap.initializeState();
  basemap.state.resolvedStyle = style;
  basemap.context = {viewport} as any;
  const [run]: any[] = basemap.renderLayers();
  const onViewportLoad = vi.fn(run.props.onViewportLoad);
  const onTileError = vi.fn(run.props.onTileError);
  const layer = run.clone({onTileError, onViewportLoad});
  basemap.state.spriteAtlases = [];
  basemap.state.loadedToken = basemap.state.loadToken;
  vi.spyOn(basemap, 'getCurrentLayer').mockReturnValue(basemap);
  vi.spyOn(basemap, 'getSubLayers').mockReturnValue([layer]);
  const cache = layer.props.data;
  cache.setOptions({getTileData: async () => {
    if (result === 'failed') throw error;
    return result === 'empty' ? null : features;
  }});
  layer.context = {viewport};
  layer.initializeState();
  layer.setState = (state: object) => Object.assign(layer.state, state);
  const update = () => layer.updateState({changeFlags: {}});
  try {
    update();
    expect(layer.props._maxNewTilesPerFrame).toBe(Number.MAX_SAFE_INTEGER);
    expect(layer.isLoaded).toBe(false);
    expect(onViewportLoad).not.toHaveBeenCalled();
    const [tile] = cache.tiles;
    await tile.whenReady();
    update();
    expect(onViewportLoad).toHaveBeenCalledExactlyOnceWith([tile], viewport);
    await Promise.resolve();
    expect(viewportCallback).toHaveBeenCalledTimes(1);
    const [callbackTile] = viewportCallback.mock.calls[0][0];
    expect(callbackTile.id).toBe(tile.id);
    expect(callbackTile.isLoaded).toBe(result !== 'failed');
    expect(layer.getTileLoadingState()).toEqual({
      loaded: result === 'failed' ? 0 : 1, failed: result === 'failed' ? 1 : 0, pending: 0
    });
    expect(layer.isLoaded).toBe(result !== 'populated');
    const drawn = layer.renderLayers();
    expect(drawn).toHaveLength(result === 'populated' ? 1 : 0);
    if (result === 'failed') {
      expect(tile.contentState).toBe('failed');
      expect(tile.contentReady).toBe(false);
      expect(tile.error).toBe(error);
      expect(onTileError).toHaveBeenCalledExactlyOnceWith(error, tile);
      expect(onError).toHaveBeenCalledTimes(1);
      expect(onError.mock.calls[0][0]).toMatchObject({
        cause: error, kind: 'tile', sourceId: 'tiles', tile: {x: 0, y: 0, z: 0}
      });
      expect(onTileLoad).not.toHaveBeenCalled();
    } else {
      expect(tile.contentReady).toBe(true);
      expect(onTileError).not.toHaveBeenCalled();
      expect(onTileLoad).toHaveBeenCalledTimes(1);
      const header = onTileLoad.mock.calls[0][0];
      expect(header).toBe(callbackTile);
      expect(header.isLoaded).toBe(true);
      expect(header.content).toBe(tile.content);
      if (result === 'populated') {
        expect(drawn[0].props.data[0].id).toBe(0);
        vi.spyOn(drawn[0], 'isLoaded', 'get').mockReturnValue(true);
        expect(layer.isLoaded).toBe(true);
      }
      header.setNeedsReload();
      expect(tile.contentState).toBe('expired');
      expect(header.isLoaded).toBe(false);
    }
  } finally {
    layer.finalizeState();
    basemap.finalizeState();
  }
});

test('the callback header follows the live state of its shared tile', async () => {
  const features = [{
    type: 'Feature', id: 0, properties: {layerName: 'water'},
    geometry: {type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]]}
  }];
  const onTileLoad = vi.fn();
  const basemap = new BasemapLayer({id: 'test', style, onTileLoad});
  basemap.initializeState();
  basemap.state.resolvedStyle = style;
  basemap.context = {viewport} as any;
  const [layer]: any[] = basemap.renderLayers();
  vi.spyOn(basemap, 'getCurrentLayer').mockReturnValue(basemap);
  vi.spyOn(basemap, 'getSubLayers').mockReturnValue([layer]);
  const cache = layer.props.data;
  let release: (value: unknown) => void = () => {};
  const load = vi.fn(async () => {
    if (load.mock.calls.length > 1) await new Promise(resolve => { release = resolve; });
    return features;
  });
  cache.setOptions({getTileData: load});
  layer.context = {viewport};
  layer.initializeState();
  layer.setState = (state: object) => Object.assign(layer.state, state);
  const update = () => layer.updateState({changeFlags: {}});
  try {
    update();
    const [tile] = cache.tiles;
    await tile.whenReady();
    update();
    const header = onTileLoad.mock.calls[0][0];
    expect(header.id).toBe(tile.id);
    expect(header.index).toEqual(tile.index);
    // A loaded tile gives its content, as a classic deck.gl header does.
    expect(header.data).toBe(tile.content);
    expect(header.isLoading).toBe(false);
    expect(header.needsReload).toBe(false);
    // The root tile has no parent and, at the source maxzoom, no children.
    expect(header.parent).toBeFalsy();
    expect(header.children).toEqual([]);
    // Abort does nothing to a tile that has loaded.
    header.abort();
    expect(tile.contentState).not.toBe('expired');
    expect(header.isLoaded).toBe(true);
    // A reload makes the header report the new request.
    header.setNeedsReload();
    expect(header.needsReload).toBe(true);
    // The next traversal of the shared cache requests the tile again.
    cache.getTile(tile.index, true);
    expect(header.isLoading).toBe(true);
    expect(header.data).toBeInstanceOf(Promise);
    // Abort while the tile loads gives the request back to the cache.
    header.abort();
    expect(header.isLoading).toBe(false);
    expect(header.needsReload).toBe(true);
    release(null);
  } finally {
    layer.finalizeState();
    basemap.finalizeState();
  }
});

test('map and globe picks keep their source and feature ID across a view switch', () => {
  const basemap = createBasemap(vi.fn());
  const [layer]: any[] = basemap.renderLayers();
  const tile = {id: '1-0-1', index: {x: 1, y: 0, z: 1}};
  const local = {id: 0, properties: {layerName: 'water'}, geometry: {type: 'Point', coordinates: [0.5, 0.5]}};
  const geographic = {...local, geometry: {type: 'Point', coordinates: [90, 66.51326044311186]}};
  const styleLayer = {id: 'water'};
  try {
    for (const projectionMode of [1, 2, 3]) {
      layer.context = {viewport: {projectionMode}};
      for (const label of [true, false]) {
        // A tile sublayer can still be drawn in the other half of a split view.
        const cartesian = label ? projectionMode === 1 : projectionMode !== 1;
        const sourceLayer = {props: label ? {styleLayer} : {
          styleLayer, tile, coordinateSystem: cartesian ? 'cartesian' : 'lnglat'
        }};
        const info = layer.getPickingInfo({
          info: {picked: true, index: 0, object: cartesian ? local : geographic, tile: label ? tile : undefined},
          mode: 'hover', sourceLayer
        });
        expect(info.tile).toBe(tile);
        expect(info.sourceTile).toBe(tile);
        expect(info.sourceTileSubLayer).toBe(sourceLayer);
        expect(info.basemapFeature).toMatchObject({id: 0, source: 'tiles', sourceLayer: 'water', styleLayerId: 'water'});
        expect(info.object.geometry.coordinates[0]).toBeCloseTo(90, 8);
        expect(info.object.geometry.coordinates[1]).toBeCloseTo(66.51326044311186, 8);
        expect(local.geometry.coordinates).toEqual([0.5, 0.5]);
      }
    }
  } finally {
    basemap.finalizeState();
  }
});

test('a picked feature has the geometry of its tile, without the changes for a view', () => {
  const basemap = createBasemap(vi.fn());
  const [layer]: any[] = basemap.renderLayers();
  // A line across the tile, and into the buffer at the antimeridian. A globe and a projected view add
  // vertices to it, and a projected view cuts it.
  const feature = {
    type: 'Feature',
    properties: {layerName: 'roads'},
    geometry: {type: 'LineString', coordinates: [[-0.1, 0.5], [1, 0.5]]}
  };
  const tile = {id: '0-1-2', index: {x: 0, y: 1, z: 2}, content: [feature]};
  const styleLayer = {id: 'roads'};
  try {
    for (const [projectionMode, view] of [[2, 'globe'], [3, 'projected']] as const) {
      layer.context = {viewport: {projectionMode}};
      const [converted] = getTileFeaturesInLngLat(tile.content, tile.index, view);
      expect(converted.geometry.coordinates.length).toBeGreaterThan(16);
      const info = layer.getPickingInfo({
        info: {picked: true, index: 0, object: converted},
        mode: 'hover',
        sourceLayer: {props: {styleLayer, tile, coordinateSystem: 'lnglat'}}
      });
      const {coordinates} = info.object.geometry;
      expect(coordinates.map(([longitude]: number[]) => longitude)).toEqual([-189, -90]);
      expect(info.basemapFeature).toMatchObject({sourceLayer: 'roads', styleLayerId: 'roads'});
    }
  } finally {
    basemap.finalizeState();
  }
});

test('the current style run receives load and unload events from the shared cache', async () => {
  const basemap = createBasemap(vi.fn());
  const [run]: any[] = basemap.renderLayers();
  const firstLoad = vi.fn();
  const first = run.clone({onTileLoad: firstLoad});
  const cache = first.props.data;
  cache.setOptions({getTileData: async () => []});
  first.context = {viewport};
  first.initializeState();
  first.setState = (state: object) => Object.assign(first.state, state);
  first.updateState({changeFlags: {}});
  const onTileLoad = vi.fn();
  const onTileUnload = vi.fn();
  const current = first.clone({onTileLoad, onTileUnload});
  current.state = first.state;
  current.context = first.context;
  vi.spyOn(first, 'getCurrentLayer').mockReturnValue(current);
  try {
    const [selected] = cache.tiles;
    await selected.whenReady();
    expect(firstLoad).not.toHaveBeenCalled();
    expect(onTileLoad).toHaveBeenCalledExactlyOnceWith(selected);
    const unused = cache.getTile({x: 0, y: 0, z: 1}, true);
    await unused.whenReady();
    cache.prepareTiles();
    current.renderLayers();
    expect(current.state.keptTiles.get(unused.id)).toBe(unused);
    cache.reloadAll();
    expect(onTileUnload).toHaveBeenCalledExactlyOnceWith(unused);
    expect(current.state.keptTiles.has(unused.id)).toBe(false);
    expect(current.state.tileLayers.has(unused.id)).toBe(false);
    expect(selected.needsReload).toBe(true);
  } finally {
    current.finalizeState();
    basemap.finalizeState();
  }
});

test('hover matches the same ID and source layer across tiles', () => {
  const basemap = createBasemap(vi.fn());
  const [layer]: any[] = basemap.renderLayers();
  layer.context = {viewport};
  layer.initializeState();
  layer.setState = (state: object) => Object.assign(layer.state, state);
  const water = {id: 0, properties: {layerName: 'water'}};
  const roads = {id: 0, properties: {layerName: 'roads'}};
  const tile = {content: [roads, water]};
  try {
    layer._updateAutoHighlight({object: water});
    expect(layer.getSubLayerPropsByTile(tile).highlightedObjectIndex).toBe(1);
    expect(layer.getSubLayerPropsByTile(tile, {props: {data: [water]}}).highlightedObjectIndex).toBe(0);
    layer._updateAutoHighlight({object: null});
    expect(layer.getSubLayerPropsByTile(tile).highlightedObjectIndex).toBe(-1);
  } finally {
    layer.finalizeState();
    basemap.finalizeState();
  }
});
