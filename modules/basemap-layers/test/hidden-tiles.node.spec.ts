// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/* eslint-disable import/no-extraneous-dependencies */
import {GlobeView, MapView, WebMercatorViewport} from '@deck.gl/core';
import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest';
import {getBasemapLayers} from '../src/index.ts';

const STYLE: any = {
  version: 8,
  sources: {tiles: {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']}},
  layers: [{id: 'roads', type: 'line', source: 'tiles', 'source-layer': 'roads'}]
};

const FEATURES = [
  {
    type: 'Feature',
    geometry: {
      type: 'LineString',
      coordinates: [
        [0, 0],
        [1, 1]
      ]
    },
    properties: {layerName: 'roads'}
  }
];

function createTile(x: number, isVisible: boolean) {
  return {
    id: `${x}-0-12`,
    index: {x, y: 0, z: 12},
    bbox: {left: 0, top: 0, right: 1, bottom: 1},
    isVisible,
    isLoaded: true,
    content: FEATURES
  };
}

/**
 * The vector tile layer of `STYLE`, rendering `tiles` of its shared tileset, in one view that
 * shows the tiles whose `isVisible` is set.
 */
function createTileLayer(tiles: any[]) {
  const layer: any = getBasemapLayers({
    idPrefix: 'test',
    mode: 'map',
    zoom: 12,
    styleDefinition: STYLE
  }).find((l: any) => l.id === 'test-tiles');
  layer.context = {viewport: {zoom: 12}};
  const tileLayers = new Map();
  const view = {isTileVisible: (tile: any) => tile.isVisible};
  layer.state = {tileset: {tiles}, tileLayers, tilesetViews: new Map([['default', view]])};
  /** The sublayers the layer holds for `tile`. */
  const layersOf = (tile: any) => tileLayers.get(tile.id);
  const spy = vi.spyOn(layer, 'renderSubLayers');
  // The calls that generated sublayers, rather than leaving out a hidden tile.
  const renderSubLayers = {
    get calls() {
      return spy.mock.results.filter(result =>
        result.value && (!Array.isArray(result.value) || result.value.length > 0)
      ).length;
    },
    mockClear: () => spy.mockClear()
  };
  /** Renders after a `renderSubLayers` update, which clears every tile's sublayers. */
  const renderAfterUpdate = () => {
    tileLayers.clear();
    return layer.renderLayers();
  };
  return {layer, renderSubLayers, renderAfterUpdate, layersOf};
}

describe('hidden tiles', () => {
  test('prepares a loaded tile at the edge of the current zoom level before a higher tile', () => {
    const zoom = 12.36;
    let viewport = new WebMercatorViewport({
      zoom,
      longitude: 0,
      latitude: Math.atan(Math.sinh(-0.75 * Math.PI / 2048)) * 180 / Math.PI,
      width: 800,
      height: 900
    });
    const shown = {...createTile(2048, true), index: {x: 2048, y: 2048, z: 12}};
    const edge = {...createTile(2047, false), index: {x: 2047, y: 2047, z: 12}};
    const higher = {...createTile(4096, false), index: {x: 4096, y: 4097, z: 13}};
    const far = {...createTile(2046, false), index: {x: 2046, y: 2047, z: 12}};
    const pending = {...createTile(2049, false), index: {x: 2048, y: 2047, z: 12}, isLoaded: false};
    const tiles = [higher, far, pending, edge, shown];
    const {layer, renderAfterUpdate, layersOf} = createTileLayer(tiles);
    layer.context = {viewport, deck: {
      getViews: () => [new MapView({repeat: false})], getViewports: () => [viewport]
    }};
    layer.state.projectionMode = viewport.projectionMode;
    vi.spyOn(layer, 'isLoaded', 'get').mockReturnValue(true);

    vi.useFakeTimers();
    const idle = vi.fn<(callback: IdleRequestCallback) => number>(() => 1);
    vi.stubGlobal('document', {hidden: false});
    vi.stubGlobal('requestIdleCallback', idle);
    vi.stubGlobal('cancelIdleCallback', vi.fn());
    vi.spyOn(layer, 'getCurrentLayer').mockReturnValue(layer);
    const update = vi.spyOn(layer, 'setNeedsUpdate');
    try {
      renderAfterUpdate();
      expect(layersOf(edge)).toEqual([]);
      vi.advanceTimersByTime(1000);
      expect(idle).toHaveBeenCalledTimes(1);
      idle.mock.calls[0][0]({didTimeout: false, timeRemaining: () => 12});
      expect(update).toHaveBeenCalledTimes(1);
      layer.renderLayers();
      expect(layersOf(edge)).toHaveLength(1);
      expect(layersOf(edge)[0].props.data).toEqual(FEATURES);
      expect(layersOf(higher)).toEqual([]);
      expect(layersOf(pending)).toEqual([]);
      expect(layersOf(far)).toEqual([]);

      vi.advanceTimersByTime(1000);
      idle.mock.calls[1][0]({didTimeout: false, timeRemaining: () => 12});
      layer.renderLayers();
      expect(layersOf(higher)[0].props.data).toEqual(FEATURES);

      edge.isVisible = true;
      const prepared = layersOf(edge)[0];
      layer.renderLayers();
      expect(layersOf(edge)[0]).toBe(prepared);

      pending.isLoaded = true;
      layer.renderLayers();
      vi.advanceTimersByTime(1000);
      expect(idle).toHaveBeenCalledTimes(3);
      viewport = new WebMercatorViewport({zoom, bearing: 10});
      idle.mock.calls[2][0]({didTimeout: false, timeRemaining: () => 12});
      expect(update).toHaveBeenCalledTimes(2);
      expect(layersOf(pending)).toEqual([]);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  test('keep their sublayers at a zoom step and regenerate them when shown again', () => {
    const shown = createTile(0, true);
    const hidden = createTile(1, true);
    const {layer, renderSubLayers, renderAfterUpdate, layersOf} = createTileLayer([shown, hidden]);
    renderAfterUpdate();
    const hiddenLayers = layersOf(hidden);
    expect(hiddenLayers).toHaveLength(1);
    expect(renderSubLayers.calls).toBe(2);

    hidden.isVisible = false;
    renderSubLayers.mockClear();
    const drawn = renderAfterUpdate();
    // Only the shown tile regenerates; the hidden one keeps its sublayers, in the layer tree.
    expect(renderSubLayers.calls).toBe(1);
    expect(layersOf(hidden)[0]).toBe(hiddenLayers[0]);
    expect(drawn).toContain(hiddenLayers[0]);

    // Shown again without a `renderSubLayers` update, as when the view pans back.
    hidden.isVisible = true;
    renderSubLayers.mockClear();
    layer.renderLayers();
    // Regenerated; a sublayer whose props did not change keeps its instance (see
    // tile-layer-reuse.spec).
    expect(layersOf(hidden)).toHaveLength(1);
    expect(renderSubLayers.calls).toBe(1);
  });

  test('a tile hidden before it has sublayers gets them when shown', () => {
    const tile = createTile(0, false);
    const {layer, renderSubLayers, renderAfterUpdate} = createTileLayer([tile]);
    expect(renderAfterUpdate()).toEqual([]);
    expect(renderSubLayers.calls).toBe(0);

    // Shown without a `renderSubLayers` update: the tile's empty sublayers are kept.
    tile.isVisible = true;
    expect(layer.renderLayers()).toHaveLength(1);
    expect(renderSubLayers.calls).toBe(1);
  });

  test('a tile that left the tileset without an unload event drops its kept sublayers', () => {
    const tile = createTile(0, true);
    const tiles = [tile];
    const {layer, renderSubLayers, renderAfterUpdate, layersOf} = createTileLayer(tiles);
    renderAfterUpdate();
    // `reloadAll` drops the tile; deck.gl finalizes its sublayers. Later a new tile of the same id,
    // hidden, takes its place.
    tiles.length = 0;
    layer.renderLayers();
    tiles.push(createTile(0, false));
    renderSubLayers.mockClear();
    renderAfterUpdate();
    expect(renderSubLayers.calls).toBe(0);
    expect(layersOf(tiles[0])).toEqual([]);
  });

  test('a shown tile replaced by another tile of the same id gets new sublayers', () => {
    const tiles = [createTile(0, true)];
    const {layer, renderSubLayers, renderAfterUpdate, layersOf} = createTileLayer(tiles);
    renderAfterUpdate();
    // Without an unload event, and without a `renderSubLayers` update.
    tiles[0] = createTile(0, true);
    renderSubLayers.mockClear();
    layer.renderLayers();
    expect(renderSubLayers.calls).toBe(1);
    expect(layersOf(tiles[0])[0].props.tile).toBe(tiles[0]);
  });

  test('a tile replaced by another tile of the same id drops its kept sublayers', () => {
    const tiles = [createTile(0, true)];
    const {renderSubLayers, renderAfterUpdate, layersOf} = createTileLayer(tiles);
    renderAfterUpdate();
    // Between two renders, `reloadAll` drops the tile and a new, hidden one takes its id.
    tiles[0] = createTile(0, false);
    renderSubLayers.mockClear();
    renderAfterUpdate();
    expect(renderSubLayers.calls).toBe(0);
    expect(layersOf(tiles[0])).toEqual([]);
  });

  test.each([
    '_onTileLoad',
    '_onTileUnload'
  ])('a tile whose content is reloaded or evicted drops its kept sublayers (%s)', event => {
    const tile = createTile(0, true);
    const {layer, renderSubLayers, renderAfterUpdate, layersOf} = createTileLayer([tile]);
    renderAfterUpdate();
    const before = layersOf(tile);
    tile.isVisible = false;
    layer[event](tile);
    renderSubLayers.mockClear();
    renderAfterUpdate();
    // Not regenerated while hidden, and not given the sublayers of its previous content.
    expect(renderSubLayers.calls).toBe(0);
    expect(layersOf(tile)).toEqual([]);
    expect(layersOf(tile)).not.toBe(before);
  });

  test('a tile shown in any view regenerates its sublayers', () => {
    const tile = createTile(0, true);
    const {layer, renderSubLayers, renderAfterUpdate, layersOf} = createTileLayer([tile]);
    renderAfterUpdate();
    // Hidden in the first view, shown in a second one. Regenerated; a sublayer whose props did not
    // change keeps its instance (see tile-layer-reuse.spec).
    tile.isVisible = false;
    layer.state.tilesetViews.set('second', {isTileVisible: () => true});
    renderSubLayers.mockClear();
    renderAfterUpdate();
    expect(renderSubLayers.calls).toBe(1);
    expect(layersOf(tile)).toHaveLength(1);
  });

  test.each([
    ['another tileset', (state: any) => (state.tileset = {tiles: state.tileset.tiles})],
    ['a switch between a map and a globe', (state: any) => (state.geographic = !state.geographic)]
  ])('%s drops the kept sublayers', (_, change) => {
    const tile = createTile(0, true);
    const {layer, renderSubLayers, renderAfterUpdate, layersOf} = createTileLayer([tile]);
    renderAfterUpdate();
    tile.isVisible = false;
    // The vector tile layer's own update: here it only makes the change.
    const parent = Object.getPrototypeOf(Object.getPrototypeOf(layer));
    const updateState = vi.spyOn(parent, 'updateState').mockImplementation(function (this: any) {
      change(this.state);
    });
    try {
      layer.updateState({props: layer.props, oldProps: layer.props, changeFlags: {}});
    } finally {
      updateState.mockRestore();
    }
    renderSubLayers.mockClear();
    renderAfterUpdate();
    // Not handed the sublayers made for the previous tileset or view mode.
    expect(renderSubLayers.calls).toBe(0);
    expect(layersOf(tile)).toEqual([]);
  });

  /**
   * Updates the layer for a viewport of `projectionMode`, with `SharedMVTLayer`'s own update, which
   * drops every tile's sublayers when the projection mode changes. The tileset update below it does
   * nothing here.
   */
  function updateForProjectionMode(layer: any, projectionMode: number) {
    layer.context = {viewport: {zoom: 12, projectionMode}};
    const sharedMVTLayer = Object.getPrototypeOf(Object.getPrototypeOf(layer));
    const tileLayer = Object.getPrototypeOf(sharedMVTLayer);
    const updateState = vi.spyOn(tileLayer, 'updateState').mockImplementation(() => {});
    try {
      layer.updateState({props: layer.props, oldProps: layer.props, changeFlags: {}});
    } finally {
      updateState.mockRestore();
    }
  }

  // deck.gl's `PROJECTION_MODE`: WEB_MERCATOR, WEB_MERCATOR_AUTO_OFFSET, CUSTOM_GEOSPATIAL.
  const WEB_MERCATOR = 1;
  const WEB_MERCATOR_AUTO_OFFSET = 4;
  const CUSTOM_GEOSPATIAL = 3;

  test('a zoom across zoom 12 in a map view keeps every tile sublayer', () => {
    const shown = createTile(0, true);
    const hidden = createTile(1, true);
    const {layer, renderSubLayers, renderAfterUpdate, layersOf} = createTileLayer([shown, hidden]);
    updateForProjectionMode(layer, WEB_MERCATOR);
    renderAfterUpdate();
    hidden.isVisible = false;
    layer.renderLayers();
    const shownLayers = layersOf(shown);
    const hiddenLayers = layersOf(hidden);
    expect(shownLayers).toHaveLength(1);
    expect(hiddenLayers).toHaveLength(1);

    // In, across zoom 12, out again, and in again: deck.gl's map viewport changes its projection
    // mode each time.
    for (const projectionMode of [WEB_MERCATOR_AUTO_OFFSET, WEB_MERCATOR, WEB_MERCATOR_AUTO_OFFSET]) {
      renderSubLayers.mockClear();
      updateForProjectionMode(layer, projectionMode);
      const drawn = layer.renderLayers();
      // No tile is regenerated, and both tiles keep their sublayer instances in the layer tree:
      // deck.gl neither finalizes nor initializes a sublayer.
      expect(renderSubLayers.calls).toBe(0);
      expect(layersOf(shown)[0]).toBe(shownLayers[0]);
      expect(layersOf(hidden)[0]).toBe(hiddenLayers[0]);
      expect(drawn).toContain(shownLayers[0]);
      expect(drawn).toContain(hiddenLayers[0]);
    }

    // A style zoom step after the crossing still keeps the hidden tile's sublayers.
    renderSubLayers.mockClear();
    const drawn = renderAfterUpdate();
    expect(renderSubLayers.calls).toBe(1);
    expect(layersOf(hidden)[0]).toBe(hiddenLayers[0]);
    expect(drawn).toContain(hiddenLayers[0]);
  });

  test('a switch between a map view and a projected view drops the kept sublayers', () => {
    const tile = createTile(0, true);
    const {layer, renderSubLayers, renderAfterUpdate, layersOf} = createTileLayer([tile]);
    updateForProjectionMode(layer, WEB_MERCATOR_AUTO_OFFSET);
    renderAfterUpdate();
    tile.isVisible = false;
    updateForProjectionMode(layer, CUSTOM_GEOSPATIAL);
    renderSubLayers.mockClear();
    layer.renderLayers();
    // The projected view draws the tile from longitude/latitude: the map's sublayers are not kept.
    expect(renderSubLayers.calls).toBe(0);
    expect(layersOf(tile)).toEqual([]);
  });
});

/** The latitude where the map shows tile row 2048.75 of zoom 12 at the center. */
const PREPARATION_LATITUDE = (Math.atan(Math.sinh((-0.75 * Math.PI) / 2048)) * 180) / Math.PI;
/** The wait for an idle camera (see `TILE_PREPARATION_DELAY`). */
const WAIT = 250;

/** A flat 800 x 900 map view at zoom 12.36, above tile column 2048 of zoom 12. */
function createMapViewport(props: Record<string, number> = {}) {
  return new WebMercatorViewport({
    zoom: 12.36,
    longitude: 0,
    latitude: PREPARATION_LATITUDE,
    width: 800,
    height: 900,
    ...props
  });
}

function createIndexedTile(x: number, y: number, isVisible = false, content: unknown = FEATURES) {
  return {...createTile(x, isVisible), id: `${x}-${y}-12`, index: {x, y, z: 12}, content};
}

/**
 * The vector tile layer in a single MapView. The test controls the timers, the idle callbacks,
 * the page visibility, the load state and the camera.
 */
function createPreparationLayer(tiles: any[]) {
  const fixture = createTileLayer(tiles);
  const {layer} = fixture;
  const camera = {viewport: createMapViewport()};
  layer.context = {
    viewport: camera.viewport,
    deck: {getViews: () => [new MapView({repeat: false})], getViewports: () => [camera.viewport]}
  };
  layer.state.projectionMode = camera.viewport.projectionMode;
  const loaded = vi.spyOn(layer, 'isLoaded', 'get').mockReturnValue(true);
  vi.spyOn(layer, 'getCurrentLayer').mockReturnValue(layer);
  let idleRequests = 0;
  const idle = vi.fn<(callback: IdleRequestCallback) => number>(() => ++idleRequests);
  const cancelIdle = vi.fn();
  const page = {hidden: false};
  vi.stubGlobal('document', page);
  vi.stubGlobal('requestIdleCallback', idle);
  vi.stubGlobal('cancelIdleCallback', cancelIdle);
  const update = vi.spyOn(layer, 'setNeedsUpdate');
  /** Runs the last idle request, with `timeRemaining` milliseconds in the idle period. */
  const runIdle = (timeRemaining = 12) =>
    idle.mock.calls[idle.mock.calls.length - 1][0]({didTimeout: false, timeRemaining: () => timeRemaining});
  /**
   * Waits for the idle camera, runs the idle request and the update that it asks for. A camera
   * that moved during the first wait needs a second wait.
   */
  const prepareNext = () => {
    vi.advanceTimersByTime(2 * WAIT);
    runIdle();
    return layer.renderLayers();
  };
  return {...fixture, camera, loaded, idle, cancelIdle, page, update, runIdle, prepareNext};
}

describe('tile preparation', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  test('prepares at most two tiles that the view can show, and a pan releases their slots', () => {
    const shown = createIndexedTile(2048, 2048, true);
    const first = createIndexedTile(2047, 2047);
    const second = createIndexedTile(2048, 2047);
    const third = createIndexedTile(2047, 2049);
    const east = createIndexedTile(2060, 2048);
    const tiles = [shown, first, second, third, east];
    const {layer, camera, idle, update, runIdle, prepareNext, layersOf} = createPreparationLayer(tiles);
    layer.renderLayers();
    prepareNext();
    prepareNext();
    expect(layersOf(first)).toHaveLength(1);
    expect(layersOf(second)).toHaveLength(1);
    expect([...layer.state.preparedTiles]).toEqual([first, second]);

    // The third candidate finds no free slot. The preparation stops without a timer.
    vi.advanceTimersByTime(WAIT);
    expect(idle).toHaveBeenCalledTimes(3);
    runIdle();
    expect(update).toHaveBeenCalledTimes(2);
    expect(layer.state.tilePreparation).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
    layer.renderLayers();
    expect(layersOf(third)).toEqual([]);

    // After a pan the first two tiles are not candidates. They release their slots and keep
    // their sublayers in the cache.
    camera.viewport = createMapViewport({longitude: 1.0986});
    layer.renderLayers();
    prepareNext();
    expect(layersOf(east)).toHaveLength(1);
    expect([...layer.state.preparedTiles]).toEqual([east]);
    expect(layer.state.keptTileLayers.has(first.id)).toBe(true);
    expect(layersOf(first)).toHaveLength(1);

    // A released tile that leaves the tileset leaves the cache too.
    tiles.splice(tiles.indexOf(first), 1);
    layer.renderLayers();
    expect(layer.state.keptTileLayers.has(first.id)).toBe(false);
  });

  test('a prepared tile draws nothing until the view shows it', () => {
    const shown = createIndexedTile(2048, 2048, true, []);
    const edge = createIndexedTile(2047, 2047);
    const {prepareNext, layer, layersOf} = createPreparationLayer([shown, edge]);
    layer.renderLayers();
    const prepared = prepareNext();
    expect(layersOf(edge)).toHaveLength(1);
    expect(prepared.length).toBeGreaterThan(0);
    expect(prepared.map((sublayer: any) => sublayer.props.visible)).toEqual(prepared.map(() => false));

    edge.isVisible = true;
    const drawn = layer.renderLayers();
    expect(drawn.map((sublayer: any) => sublayer.id)).toEqual(prepared.map((sublayer: any) => sublayer.id));
    expect(drawn.map((sublayer: any) => sublayer.props.visible)).toEqual(drawn.map(() => true));
  });

  test('waits until the camera stops, without a tile scan while it moves', () => {
    const shown = createIndexedTile(2048, 2048, true);
    const edge = createIndexedTile(2047, 2047);
    const {layer, camera, idle, prepareNext, layersOf} = createPreparationLayer([shown, edge]);
    layer.renderLayers();
    const scan = vi.spyOn(layer, 'canPrepareTile');
    const timeout = vi.spyOn(globalThis, 'setTimeout');
    for (let step = 1; step <= 5; step++) {
      camera.viewport = createMapViewport({longitude: step * 0.001});
      layer.renderLayers();
      vi.advanceTimersByTime(WAIT / 2);
    }
    expect(scan).not.toHaveBeenCalled();
    expect(idle).not.toHaveBeenCalled();
    // Only the timer callbacks start a wait again, not each update.
    expect(timeout.mock.calls.length).toBeLessThanOrEqual(3);
    expect(vi.getTimerCount()).toBe(1);

    // The camera stopped at the last update. A wait ends between one and two delays later.
    vi.advanceTimersByTime(2 * WAIT);
    expect(idle).toHaveBeenCalledTimes(1);
    prepareNext();
    expect(layersOf(edge)).toHaveLength(1);
  });

  test('retries after a short idle period, a hidden page or a layer that loads', () => {
    const shown = createIndexedTile(2048, 2048, true);
    const edge = createIndexedTile(2047, 2047);
    const {layer, idle, update, runIdle, page, loaded, layersOf} = createPreparationLayer([shown, edge]);
    layer.renderLayers();
    vi.advanceTimersByTime(WAIT);
    // A short idle period asks for the next idle period at once.
    runIdle(1);
    expect(idle).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);

    // A hidden page and a layer that loads wait again first.
    page.hidden = true;
    runIdle();
    expect(idle).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(60_000);
    expect(idle).toHaveBeenCalledTimes(3);
    page.hidden = false;
    loaded.mockReturnValue(false);
    runIdle();
    vi.advanceTimersByTime(60_000);
    expect(idle).toHaveBeenCalledTimes(4);
    loaded.mockReturnValue(true);
    runIdle();
    expect(update).toHaveBeenCalledTimes(1);
    layer.renderLayers();
    expect(layersOf(edge)).toHaveLength(1);
  });

  test('stops after a bound of retries and starts again at the next update', () => {
    const shown = createIndexedTile(2048, 2048, true);
    const edge = createIndexedTile(2047, 2047);
    const {layer, idle, update, prepareNext, runIdle, layersOf} = createPreparationLayer([shown, edge]);
    layer.renderLayers();
    vi.advanceTimersByTime(WAIT);
    for (let retry = 0; retry <= 6; retry++) runIdle(1);
    expect(idle).toHaveBeenCalledTimes(7);
    expect(layer.state.tilePreparation).toBeUndefined();
    expect(update).not.toHaveBeenCalled();

    layer.renderLayers();
    prepareNext();
    expect(layersOf(edge)).toHaveLength(1);
  });

  test.each(['pitch', 'bearing'])('a %s change cancels the preparation', key => {
    const shown = createIndexedTile(2048, 2048, true);
    const edge = createIndexedTile(2047, 2047);
    const {layer, camera, idle, update, runIdle, layersOf} = createPreparationLayer([shown, edge]);
    layer.renderLayers();
    camera.viewport = createMapViewport({[key]: 30});
    layer.renderLayers();
    expect(layer.state.tilePreparation).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);

    // The same change between the wait and the idle period.
    camera.viewport = createMapViewport();
    layer.renderLayers();
    vi.advanceTimersByTime(WAIT);
    camera.viewport = createMapViewport({[key]: 30});
    runIdle();
    expect(idle).toHaveBeenCalledTimes(1);
    expect(update).not.toHaveBeenCalled();
    expect(layer.state.tilePreparation).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
    layer.renderLayers();
    expect(layersOf(edge)).toEqual([]);
  });

  test('a tile that unloads before its update is not prepared', () => {
    const shown = createIndexedTile(2048, 2048, true);
    const edge = createIndexedTile(2047, 2047);
    const {layer, runIdle, renderSubLayers, layersOf} = createPreparationLayer([shown, edge]);
    layer.renderLayers();
    vi.advanceTimersByTime(WAIT);
    runIdle();
    expect(layer.state.tilePreparation.ready).toBe(edge);
    layer._onTileUnload(edge);
    expect(layer.state.tilePreparation).toBeUndefined();
    renderSubLayers.mockClear();
    layer.renderLayers();
    expect(renderSubLayers.calls).toBe(0);
    expect(layersOf(edge)).toEqual([]);
  });

  test.each(['wait', 'idle request'])('finalize during the %s leaves no timer or idle callback', stage => {
    const shown = createIndexedTile(2048, 2048, true);
    const edge = createIndexedTile(2047, 2047);
    const {layer, cancelIdle} = createPreparationLayer([shown, edge]);
    layer.renderLayers();
    if (stage === 'idle request') vi.advanceTimersByTime(WAIT);
    const tileLayer = Object.getPrototypeOf(Object.getPrototypeOf(Object.getPrototypeOf(layer)));
    vi.spyOn(tileLayer, 'finalizeState').mockImplementation(() => {});
    layer.finalizeState();
    expect(vi.getTimerCount()).toBe(0);
    expect(cancelIdle).toHaveBeenCalledTimes(stage === 'idle request' ? 1 : 0);
    expect(layer.state.tilePreparation).toBeUndefined();
  });

  test.each([
    ['a style without fill or line layers', (layer: any) => {
      layer.props = Object.create(layer.props, {prepareTileGeometry: {value: false}});
    }],
    ['another source tileset', (layer: any) => updateTileLayer(layer, state => {
      state.tileset = {tiles: state.tileset.tiles};
    })],
    ['a switch between a map and a globe', (layer: any) => updateTileLayer(layer, state => {
      state.geographic = !state.geographic;
    })],
    ['a GlobeView', (layer: any) => {
      layer.context.deck.getViews = () => [new GlobeView()];
    }]
  ])('%s clears the preparation', (name, change) => {
    const shown = createIndexedTile(2048, 2048, true);
    const edge = createIndexedTile(2047, 2047);
    const next = createIndexedTile(2048, 2047);
    const {layer, prepareNext} = createPreparationLayer([shown, edge, next]);
    layer.renderLayers();
    prepareNext();
    expect([...layer.state.preparedTiles]).toEqual([edge]);
    const pending = layer.state.tilePreparation;
    const cancel = vi.spyOn(pending, 'cancel');
    change(layer);
    layer.renderLayers();
    expect(cancel).toHaveBeenCalled();
    const restarts = name.includes('tileset') || name.includes('switch');
    // A new tileset or tile geometry starts again for the new tiles. The other views and styles
    // cannot prepare tiles.
    if (restarts) {
      expect(layer.state.tilePreparation).not.toBe(pending);
      expect(layer.state.tilePreparation.ready).toBeUndefined();
    } else {
      expect(layer.state.tilePreparation).toBeUndefined();
      expect(vi.getTimerCount()).toBe(0);
    }
    // A style change keeps the hidden tile's sublayers, as at any style change.
    expect(layer.state.preparedTiles.size).toBe(name.startsWith('a style') ? 1 : 0);
  });
});

/** Runs the layer's own update, with a tile layer update that only makes `change`. */
function updateTileLayer(layer: any, change: (state: any) => void) {
  const parent = Object.getPrototypeOf(Object.getPrototypeOf(layer));
  const updateState = vi.spyOn(parent, 'updateState').mockImplementation(function (this: any) {
    change(this.state);
  });
  try {
    layer.updateState({props: layer.props, oldProps: layer.props, changeFlags: {}});
  } finally {
    updateState.mockRestore();
  }
}
