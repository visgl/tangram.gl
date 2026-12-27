// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/* eslint-disable import/no-extraneous-dependencies */
import {
  Layer,
  LayerManager,
  WebMercatorViewport,
  _GlobeViewport as GlobeViewport,
  type Viewport
} from '@deck.gl/core';
import {NullDevice} from '@luma.gl/core/test-utils';
import {afterEach, describe, expect, test, vi} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {setGeometryLayerDetach} from '../src/globe-layers';
import {FIXTURE_STYLE, HighlightBasemapLayer, fetchFixtureTile} from './geometry-detach-fixture';

let manager: LayerManager | null = null;

afterEach(() => {
  manager?.setLayers([]);
  manager?.finalize();
  manager = null;
  setGeometryLayerDetach(true);
});

type Scene = {mode: 'map' | 'globe'; viewport: () => Viewport};

const SCENES: Record<string, Scene> = {
  'map z14': {
    mode: 'map',
    viewport: () =>
      new WebMercatorViewport({width: 256, height: 256, longitude: 0.001, latitude: 0.001, zoom: 14})
  },
  'map z14 at pitch 40': {
    mode: 'map',
    viewport: () =>
      new WebMercatorViewport({
        width: 256,
        height: 256,
        longitude: 0.001,
        latitude: 0.001,
        zoom: 14,
        pitch: 40,
        bearing: 20
      })
  },
  globe: {
    mode: 'globe',
    viewport: () => new GlobeViewport({width: 256, height: 256, longitude: 10, latitude: 20, zoom: 2})
  }
};

/** Lets the tile requests settle, then applies the updates they asked for. */
async function settle() {
  for (let i = 0; i < 30; i++) {
    await new Promise(resolve => setTimeout(resolve, 0));
    while (manager!.needsUpdate()) {
      manager!.updateLayers();
    }
  }
}

/** Moves the view, as a deck.gl draw pass gives each layer its viewport. */
function moveTo(viewport: Viewport) {
  manager!.activateViewport(viewport);
  for (const layer of manager!.getLayers()) layer.activateViewport(viewport);
  while (manager!.needsUpdate()) {
    manager!.updateLayers();
  }
}

/** A fetch that holds the first request of `held` until `release`. */
function holdingFetch(held: RegExp) {
  let release: (() => void) | null = null;
  let heldUrl: string | null = null;
  const fetch = (url: string) => {
    if (!heldUrl && held.test(url)) {
      heldUrl = url;
      return new Promise<unknown[]>(resolve => {
        release = () => resolve(fetchFixtureTile(url));
      });
    }
    return fetchFixtureTile(url);
  };
  return {fetch, release: () => release?.(), held: () => heldUrl};
}

async function mount(
  detach: boolean,
  scene: Scene,
  fetch: (url: string) => Promise<unknown[]> = fetchFixtureTile,
  layers?: Layer[],
  onError: (error: Error, layer: Layer) => void = error => {
    throw error;
  }
) {
  setGeometryLayerDetach(detach);
  manager = new LayerManager(new NullDevice({}), {viewport: scene.viewport()});
  manager.setProps({onError});
  manager.setLayers(layers ?? [
    new BasemapLayer({
      id: 'basemap',
      mode: scene.mode,
      pickable: true,
      style: FIXTURE_STYLE as any,
      fetch
    } as any)
  ]);
  await settle();
  moveTo(scene.viewport());
  await settle();
  return manager;
}

/** A value that two separate trees can compare: tiles by id, class instances by class and options. */
function normalize(value: unknown, depth = 4): unknown {
  if (value === null || typeof value !== 'object') {
    return typeof value === 'function' ? 'function' : value;
  }
  if (ArrayBuffer.isView(value)) {
    return Array.from(value as unknown as ArrayLike<number>);
  }
  if (depth === 0) {
    return '…';
  }
  if (Array.isArray(value)) {
    return value.map(item => normalize(item, depth - 1));
  }
  const object = value as Record<string, unknown>;
  if ('index' in object && 'bbox' in object && 'id' in object) {
    return `tile ${String(object.id)}`;
  }
  if (Object.getPrototypeOf(object) !== Object.prototype) {
    const name = object.constructor?.name ?? 'object';
    return 'opts' in object ? {[name]: normalize(object.opts, depth - 1)} : name;
  }
  return Object.fromEntries(
    Object.entries(object)
      .filter(([key]) => key !== '__source')
      .map(([key, item]) => [key, normalize(item, depth - 1)])
  );
}

/** The source of a GeoJsonLayer row: its feature and index in the parent's data. */
function getRowSource(row: any): unknown {
  return row?.__source
    ? {index: row.__source.index, object: normalize(row.__source.object), parent: row.__source.parent.id}
    : normalize(row);
}

/**
 * Each drawing layer by id: its class, its parents, its props and the values of its accessors on
 * each of its rows, in a form that two separate trees can compare.
 */
function describeDrawingLayers(layers: Layer[]): Map<string, unknown> {
  const result = new Map<string, unknown>();
  for (const layer of layers) {
    if (layer.isComposite) continue;
    const props = layer.props as Record<string, any>;
    const data: any[] = Array.isArray(props.data) ? props.data : [];
    const parents: string[] = [];
    for (let parent = layer.parent; parent; parent = parent.parent) {
      parents.push(`${(parent.constructor as typeof Layer).layerName}:${parent.id}`);
    }
    const values: Record<string, unknown> = {};
    for (const key of Object.keys(props).sort()) {
      const value = props[key];
      // A detached drawing layer keeps its draw index with `_offset` (see the browser test).
      if (key === '_offset') continue;
      if (key === 'data') {
        values.data = data.map(getRowSource);
      } else if (typeof value === 'function' && key.startsWith('get')) {
        values[key] = data.map((row, index) => normalize(value(row, {index, data, target: []})));
      } else {
        values[key] = normalize(value);
      }
    }
    result.set(layer.id, {
      class: (layer.constructor as typeof Layer).layerName,
      parents,
      props: values,
      models: layer.getModels().length
    });
  }
  return result;
}

/** The fields of the picked info that an app reads. */
function describePick(info: any) {
  return {
    index: info.index,
    object: info.object?.properties,
    geometry: normalize(info.object?.geometry),
    layer: info.layer?.id,
    sourceLayer: info.sourceLayer?.id,
    sourceTileSubLayer: info.sourceTileSubLayer?.id,
    tile: info.tile?.id,
    sourceTile: info.sourceTile?.id,
    featureType: info.featureType,
    basemapFeature: info.basemapFeature && {
      source: info.basemapFeature.source,
      sourceLayer: info.basemapFeature.sourceLayer,
      styleLayerId: info.basemapFeature.styleLayerId,
      properties: info.basemapFeature.properties
    }
  };
}

/**
 * The info of a pick of row `index` of `layer`, through its parents, as deck.gl's
 * `getLayerPickingInfo` makes it after a GPU pick.
 */
function pickRow(layer: Layer, index: number) {
  let info: any = {
    color: null,
    layer: null,
    index,
    picked: true,
    x: 0,
    y: 0,
    pixel: [0, 0],
    coordinate: [0, 0],
    viewport: manager!.context.viewport
  };
  for (let current: Layer | null = layer; current && info; current = current.parent as Layer | null) {
    const sourceLayer = info.layer || null;
    info.sourceLayer = sourceLayer;
    info.layer = current;
    info = current.getPickingInfo({info, mode: 'query', sourceLayer});
  }
  return describePick(info);
}

/** The picks of the first, middle and last row of each drawing layer, by layer id. */
function pickEachDrawingLayer(layers: Layer[]): Map<string, unknown> {
  const picks = new Map<string, unknown>();
  for (const layer of layers) {
    const data = (layer.props as {data?: unknown}).data;
    if (layer.isComposite || !layer.props.pickable || !Array.isArray(data) || !data.length) continue;
    const rows = [...new Set([0, Math.floor(data.length / 2), data.length - 1])];
    picks.set(layer.id, rows.map(row => pickRow(layer, row)));
  }
  return picks;
}

function countTree(layers: Layer[]) {
  const composites = layers.filter(layer => layer.isComposite).length;
  const byClass: Record<string, number> = {};
  for (const layer of layers) {
    const name = (layer.constructor as typeof Layer).layerName;
    byClass[name] = (byClass[name] ?? 0) + 1;
  }
  return {all: layers.length, composites, primitives: layers.length - composites, byClass};
}

describe('one-child geometry layers in the tree', () => {
  test.each(Object.keys(SCENES))('%s: fewer layers, the same drawing layers, props and picks', async name => {
    const scene = SCENES[name];
    const before = await mount(false, scene);
    const oldLayers = before.getLayers();
    const oldCount = countTree(oldLayers);
    const oldDrawing = describeDrawingLayers(oldLayers);
    const oldPicks = pickEachDrawingLayer(oldLayers);
    manager!.setLayers([]);
    manager!.finalize();

    const after = await mount(true, scene);
    const newLayers = after.getLayers();
    const newCount = countTree(newLayers);
    const newDrawing = describeDrawingLayers(newLayers);
    const newPicks = pickEachDrawingLayer(newLayers);

    // The fixture has the cases that keep their parent: an explicit outline and mixed geometry.
    expect(newCount.byClass.StyledGeoJsonLayer, JSON.stringify(newCount)).toBeGreaterThan(0);
    expect(oldCount.byClass.StyledGeoJsonLayer).toBeGreaterThan(newCount.byClass.StyledGeoJsonLayer);
    expect(newCount.all).toBeLessThan(oldCount.all);
    expect(newCount.primitives).toBe(oldCount.primitives);
    expect(oldCount.all - newCount.all).toBe(
      oldCount.byClass.StyledGeoJsonLayer - newCount.byClass.StyledGeoJsonLayer
    );
    // The same drawing layers, in the same order, with the same parents, props and accessors.
    expect([...newDrawing.keys()]).toEqual([...oldDrawing.keys()]);
    for (const [id, description] of oldDrawing) {
      expect(newDrawing.get(id), id).toEqual(description);
    }
    expect(oldPicks.size).toBeGreaterThan(0);
    expect([...newPicks.keys()]).toEqual([...oldPicks.keys()]);
    for (const [id, picks] of oldPicks) {
      expect(newPicks.get(id), id).toEqual(picks);
    }
  });

  test.each([true, false])('detach %s: a pan and a tile arrival keep the models of unchanged tiles', async detach => {
    const scene = SCENES['map z14'];
    const tiles = holdingFetch(/\/14\/8192\/8191\.mvt/);
    const mounted = await mount(detach, scene, tiles.fetch);
    expect(tiles.held()).not.toBeNull();
    const modelsOf = () =>
      new Map(
        mounted
          .getLayers()
          .filter(layer => !layer.isComposite)
          .map(layer => [layer.id, {layer, models: layer.getModels()}])
      );
    const before = modelsOf();
    expect(before.size).toBeGreaterThan(0);

    // A pan inside the same tiles.
    moveTo(new WebMercatorViewport({width: 256, height: 256, longitude: 0.0012, latitude: 0.0008, zoom: 14}));
    await settle();
    const panned = modelsOf();
    expect([...panned.keys()]).toEqual([...before.keys()]);
    for (const [id, {layer, models}] of before) {
      expect(panned.get(id)!.layer, id).toBe(layer);
      expect(panned.get(id)!.models, id).toEqual(models);
    }

    // The held tile arrives. Count the layer updates that it causes.
    const update = vi.spyOn(Layer.prototype, '_update');
    tiles.release();
    await settle();
    // The time that each step takes sets how many update passes the arrival needs. The basemap
    // layer updates once per pass, so the updates per pass do not change from run to run.
    const passes = update.mock.contexts.filter(layer => layer instanceof BasemapLayer).length;
    const updates = update.mock.calls.length / passes;
    update.mockRestore();
    const arrived = modelsOf();
    expect(arrived.size).toBeGreaterThan(panned.size);
    for (const [id, {models}] of panned) {
      const next = arrived.get(id);
      expect(next, id).toBeDefined();
      for (const [index, model] of models.entries()) {
        expect(next!.models[index], id).toBe(model);
      }
    }
    expect(passes).toBeGreaterThan(0);
    expect(updates).toBeGreaterThan(0);
    // The tree of each mode, for the comparison below.
    (globalThis as any).__detachUpdates ??= {};
    (globalThis as any).__detachUpdates[String(detach)] = {updates, layers: mounted.getLayers().length};
  });

  function highlightLayers(highlight: Record<string, unknown>): Layer[] {
    return [
      new HighlightBasemapLayer({
        id: 'basemap',
        mode: 'map',
        pickable: true,
        style: FIXTURE_STYLE as any,
        fetch: fetchFixtureTile,
        // deck.gl updates the hover highlight from the root layer of the pick down.
        autoHighlight: Boolean(highlight.autoHighlight),
        highlight
      } as any)
    ];
  }

  /**
   * Hovers row `row` of the layer `id`, as deck.gl does: the picking info passes up through the
   * parents, then the root layer of the pick updates its highlight (see `processPickInfo`).
   * Returns the drawing layers after the updates that the hover causes.
   */
  async function hover(id: string, row: number) {
    const picked = manager!.getLayers().find(layer => layer.id === id)!;
    let info: any = {color: [row + 1, 0, 0], layer: null, index: row, picked: true, x: 0, y: 0, pixel: [0, 0]};
    for (let current: Layer | null = picked; current && info; current = current.parent as Layer | null) {
      const sourceLayer = info.layer || null;
      info.sourceLayer = sourceLayer;
      info.layer = current;
      info = current.getPickingInfo({info, mode: 'hover', sourceLayer});
    }
    (info.layer as Layer).updateAutoHighlight(info);
    await settle();
    return describeDrawingLayers(manager!.getLayers());
  }

  /** Whether a drawing layer highlights an object. */
  function highlightsAnObject(layers: Layer[]): boolean {
    return layers.some(layer => {
      const index = (layer.props as {highlightedObjectIndex?: number | null}).highlightedObjectIndex;
      return !layer.isComposite && Number.isInteger(index) && index! >= 0;
    });
  }

  test.each([
    ['autoHighlight', {autoHighlight: true}],
    ['a highlighted feature', {highlightedFeatureId: 4}]
  ])('%s: the same drawing layers, props, picks and hover highlight', async (_, highlight) => {
    const scene = SCENES['map z14'];
    const before = await mount(false, scene, fetchFixtureTile, highlightLayers(highlight));
    const oldLayers = before.getLayers();
    const oldDrawing = describeDrawingLayers(oldLayers);
    const oldPicks = pickEachDrawingLayer(oldLayers);
    const target = [...oldPicks.keys()].find(id => id.includes('"road"'))!;
    expect(target).toBeDefined();
    const oldHover = 'autoHighlight' in highlight ? await hover(target, 0) : null;
    if (oldHover) expect(highlightsAnObject(manager!.getLayers())).toBe(true);
    const oldCount = oldLayers.length;
    manager!.setLayers([]);
    manager!.finalize();

    const after = await mount(true, scene, fetchFixtureTile, highlightLayers(highlight));
    const newLayers = after.getLayers();
    expect(newLayers.length).toBeLessThan(oldCount);
    const newDrawing = describeDrawingLayers(newLayers);
    expect([...newDrawing.keys()]).toEqual([...oldDrawing.keys()]);
    for (const [id, description] of oldDrawing) {
      expect(newDrawing.get(id), id).toEqual(description);
    }
    if (!oldHover) expect(highlightsAnObject(newLayers)).toBe(true);
    expect(pickEachDrawingLayer(newLayers)).toEqual(oldPicks);
    if (oldHover) {
      const newHover = await hover(target, 0);
      expect(highlightsAnObject(manager!.getLayers())).toBe(true);
      expect([...newHover.keys()]).toEqual([...oldHover.keys()]);
      for (const [id, description] of oldHover) {
        expect(newHover.get(id), id).toEqual(description);
      }
    }
  });

  test('a tile arrival updates fewer layers than with every parent in the tree', () => {
    const counts = (globalThis as any).__detachUpdates;
    expect(counts?.true && counts?.false).toBeTruthy();
    expect(counts.true.layers).toBeLessThan(counts.false.layers);
    expect(counts.true.updates).toBeLessThan(counts.false.updates);
  });
});

describe('geometry layers that stay in the tree', () => {
  /** The layers of a basemap and the layers that reported an error, with each layer in the tree. */
  async function mountCollectingErrors(detach: boolean, props: Record<string, unknown>) {
    const errors: string[] = [];
    const layers = [
      new BasemapLayer({id: 'basemap', mode: 'map', style: FIXTURE_STYLE as any, fetch: fetchFixtureTile, ...props} as any)
    ];
    const mounted = await mount(detach, SCENES['map z14'], fetchFixtureTile, layers, (error, layer) => {
      errors.push(`${layer.id}: ${error.message}`);
    });
    const tree = mounted.getLayers();
    return {
      errors: [...new Set(errors)],
      tree,
      drawing: tree.filter(layer => !layer.isComposite).map(layer => layer.id)
    };
  }

  test('a line pattern from a sprite URL keeps its parent, which loads the URL', async () => {
    // Without `createImageBitmap`, as in Node, the sprite image stays a URL (see `loadSpriteImage`).
    vi.stubGlobal('fetch', async (url: string) =>
      String(url) === 'https://sprites.example.com/sprite.json'
        ? new Response(JSON.stringify({arrow: {x: 0, y: 0, width: 16, height: 8, pixelRatio: 1}}))
        : Promise.reject(new Error(`no network: ${url}`))
    );
    try {
      const style = {
        ...FIXTURE_STYLE,
        sprite: 'https://sprites.example.com/sprite',
        layers: [
          {id: 'road', type: 'line', source: 'tiles', 'source-layer': 'road', paint: {'line-width': 4, 'line-pattern': 'arrow'}}
        ]
      };
      const {tree, errors} = await mountCollectingErrors(true, {style});
      const roads = tree.filter(layer => !layer.isComposite && layer.id.includes('"road"'));
      expect(roads.length).toBeGreaterThan(0);
      for (const road of roads) {
        // The parent is in the tree: its internal state loads the URL, then makes the texture.
        expect(tree, road.id).toContain(road.parent);
      }
      expect(errors.some(error => error.includes('loading linePatternAtlas'))).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test('a geometry layer that throws in its update fails alone, as in the tree', async () => {
    // deck.gl's GeoJSON parser throws for a GeometryCollection without geometries.
    const fetch = async (url: string) => [
      ...((await fetchFixtureTile(url)) as unknown[]),
      {type: 'Feature', id: 99, properties: {layerName: 'road'}, geometry: {type: 'GeometryCollection'}}
    ];
    const before = await mountCollectingErrors(false, {fetch});
    manager!.setLayers([]);
    manager!.finalize();
    const after = await mountCollectingErrors(true, {fetch});
    expect(before.errors.length).toBeGreaterThan(0);
    expect(before.errors.every(error => error.includes('StyledGeoJsonLayer'))).toBe(true);
    // The order of the errors follows the frames in which the tiles arrive, which depend on time.
    expect([...after.errors].sort()).toEqual([...before.errors].sort());
    expect(after.drawing).toEqual(before.drawing);
    expect(after.drawing.length).toBeGreaterThan(10);
  });
});
