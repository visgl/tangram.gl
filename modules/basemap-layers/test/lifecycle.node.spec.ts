// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/* eslint-disable import/no-extraneous-dependencies */
import {afterEach, describe, expect, test, vi} from 'vitest';
import {_GlobeViewport as GlobeViewport, LayerManager, type Viewport, WebMercatorViewport} from '@deck.gl/core';
import {SolidPolygonLayer} from '@deck.gl/layers';
import {NullDevice} from '@luma.gl/core/test-utils';
import {BasemapLayer} from '../src/basemap-layer';
import {BasemapLoadError} from '../src/basemap-error';
import type {BasemapStyle} from '../src/style-resolver';

const TILEJSON_URL = 'https://tiles.example.com/streets.json';
const TILES = ['https://tiles.example.com/{z}/{x}/{y}.mvt'];

/** A promise and the function that resolves it. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => {
    resolve = done;
  });
  return {promise, resolve};
}

/** A tile `fetch` (the deck.gl prop) whose requests answer, with no features, on `release`. */
function deferredTileFetch() {
  const pending: (() => void)[] = [];
  const requested: string[] = [];
  const fetch = vi.fn((url: string) => {
    requested.push(url);
    return new Promise<unknown[]>(resolve => pending.push(() => resolve([])));
  });
  return {
    fetch,
    requested,
    release() {
      for (const resolve of pending.splice(0)) resolve();
    }
  };
}

function viewportAt(zoom: number) {
  return new WebMercatorViewport({width: 128, height: 128, longitude: 0, latitude: 0, zoom});
}

let manager: LayerManager | null = null;

afterEach(() => {
  manager?.setLayers([]);
  manager?.finalize();
  manager = null;
});

function mount(layer: BasemapLayer, viewport: Viewport = viewportAt(0)) {
  manager = new LayerManager(new NullDevice({}), {viewport});
  manager.setProps({
    onError: (error: Error) => {
      throw error;
    }
  });
  manager.setLayers([layer]);
  return manager;
}

/** Lets pending promises settle, then applies the updates they asked for. */
async function settle() {
  for (let i = 0; i < 20; i++) {
    await new Promise(resolve => setTimeout(resolve, 0));
    while (manager!.needsUpdate()) {
      manager!.updateLayers();
    }
  }
}

/** Moves the view, as a deck.gl draw pass gives each layer its viewport. */
function moveTo(layerManager: LayerManager, viewport: Viewport) {
  layerManager.activateViewport(viewport);
  for (const layer of layerManager.getLayers()) layer.activateViewport(viewport);
}

function isLoaded(): boolean {
  return manager!.getLayers({layerIds: ['basemap']})[0].isLoaded;
}

describe('BasemapLayer north-pole cap', () => {
  const waterStyle: BasemapStyle = {
    version: 8,
    sources: {tiles: {type: 'vector', tiles: TILES}},
    layers: [
      {
        id: 'water',
        type: 'fill',
        source: 'tiles',
        'source-layer': 'water',
        paint: {'fill-color': '#123456'}
      }
    ]
  };
  const globe = new GlobeViewport({width: 128, height: 128, longitude: 0, latitude: 0, zoom: 1});
  const fetch = async () => [];

  function getCap(layerManager: LayerManager) {
    return layerManager.getLayers().find(layer => layer.id === 'basemap-background-north-pole');
  }

  function getCapColor(layerManager: LayerManager) {
    const cap = getCap(layerManager);
    return cap instanceof SolidPolygonLayer ? cap.props.getFillColor : undefined;
  }

  test('has the RGB or RGBA poleColor, and is not drawn without one', async () => {
    const props = {id: 'basemap', mode: 'globe' as const, style: waterStyle, fetch};
    const layerManager = mount(new BasemapLayer({...props, poleColor: [10, 20, 30]}), globe);
    await settle();
    expect(getCapColor(layerManager)).toEqual([10, 20, 30, 255]);

    layerManager.setLayers([new BasemapLayer({...props, poleColor: [10, 20, 30, 1]})]);
    expect(getCapColor(layerManager)).toEqual([10, 20, 30, 1]);

    // The tiles go on to the pole.
    layerManager.setLayers([new BasemapLayer({...props, poleColor: null})]);
    expect(getCap(layerManager)).toBeUndefined();
    layerManager.setLayers([new BasemapLayer(props)]);
    expect(getCap(layerManager)).toBeUndefined();
  });

  test('does not draw the cap in map mode', async () => {
    const layerManager = mount(
      new BasemapLayer({id: 'basemap', mode: 'map', style: waterStyle, poleColor: [10, 20, 30], fetch})
    );
    await settle();
    expect(layerManager.getLayers().map(layer => layer.id)).toContain('basemap-tiles');
    expect(getCap(layerManager)).toBeUndefined();
  });
});

describe('BasemapLayer polygons on a globe', () => {
  // The cells of a tile are counted and limited for the size of the cells of the tile. The `resolution`
  // of a view, here one for cells of 0.25 degrees, must not give more of them.
  test.each([
    {name: 'a view without a resolution', resolution: undefined},
    {name: 'a view with a high resolution', resolution: 1440}
  ])('have the cells of their tile, and none far outside it, in $name', async ({resolution}) => {
    const reach = 1000;
    const water = {
      type: 'Feature',
      properties: {layerName: 'water'},
      geometry: {
        type: 'Polygon',
        coordinates: [[[-reach, 0], [reach, 0], [reach, 1], [-reach, 1], [-reach, 0]]]
      }
    };
    const style: BasemapStyle = {
      version: 8,
      sources: {tiles: {type: 'vector', tiles: TILES}},
      layers: [
        {
          id: 'water',
          type: 'fill',
          source: 'tiles',
          'source-layer': 'water',
          paint: {'fill-color': '#123456'}
        }
      ]
    };
    const layerManager = mount(
      new BasemapLayer({id: 'basemap', mode: 'globe', style, fetch: async () => [water]}),
      new GlobeViewport({width: 128, height: 128, longitude: 0, latitude: 0, zoom: 3, resolution})
    );
    await settle();
    const fills = layerManager
      .getLayers()
      .filter(layer => layer instanceof SolidPolygonLayer && (layer.props as any).globeTile) as any[];
    expect(fills.length).toBeGreaterThan(0);
    for (const fill of fills) {
      const tileWidth = 360 / 2 ** fill.props.globeTile[2];
      const cellSize = fill.getSubdivisionStep();
      expect(cellSize).toBe(fill.props.globeCellSize);
      expect(cellSize).toBeGreaterThan(0);
      expect(cellSize).toBeLessThan(tileWidth / 8);
      // The cells of the tile and of the tile on each side of it. A cell has two triangles, and more
      // where the edge of the polygon has added vertices.
      const cells = ((3 * tileWidth) / cellSize) * (tileWidth / cellSize);
      expect(fill.state.polygonTesselator.vertexCount / 3).toBeLessThan(4 * cells);
    }
  });

  test('go on to the pole when a new zoom gives a fill its color', async () => {
    // Only the outline of the fill draws below zoom 2, and only its color above. The features stay the same.
    const style: BasemapStyle = {
      version: 8,
      sources: {
        area: {
          type: 'geojson',
          maxzoom: 0,
          data: {type: 'Polygon', coordinates: [[[10, 80], [40, 80], [40, 88], [10, 88], [10, 80]]]}
        }
      },
      layers: [
        {
          id: 'area',
          type: 'fill',
          source: 'area',
          paint: {
            'fill-color': ['step', ['zoom'], 'transparent', 2, 'red'],
            'fill-outline-color': ['step', ['zoom'], 'blue', 2, 'transparent']
          }
        }
      ]
    };
    const getViewport = (zoom: number) =>
      new GlobeViewport({width: 512, height: 512, longitude: 20, latitude: 84, zoom, resolution: 10});
    const layerManager = mount(new BasemapLayer({id: 'basemap', mode: 'globe', style}), getViewport(1));
    await settle();
    moveTo(layerManager, getViewport(3));
    layerManager.setLayers([new BasemapLayer({id: 'basemap', mode: 'globe', style})]);
    await settle();
    const fills = layerManager
      .getLayers()
      .filter(layer => layer instanceof SolidPolygonLayer && (layer.props as any).globeTile) as any[];
    const positions = fills.flatMap(({props}) => props.data.flatMap((row: any) => props.getPolygon(row, {}).flat()));
    expect(Math.max(...positions.map(([, latitude]: number[]) => latitude))).toBe(90);
  });
});

describe('BasemapLayer isLoaded and lifecycle callbacks', () => {
  test('is not loaded while the style loads, nor while its tiles load', async () => {
    const tileJson = deferred<unknown>();
    const tiles = deferredTileFetch();
    const onStyleLoad = vi.fn();
    const onTileLoad = vi.fn();
    const onViewportLoad = vi.fn();
    const style = {
      version: 8,
      sources: {streets: {type: 'vector', url: TILEJSON_URL}},
      layers: [
        {id: 'water', type: 'fill', source: 'streets', 'source-layer': 'water'},
        // Splits the source's style layers into two tile sublayers that share its tiles.
        {id: 'land', type: 'background', paint: {'background-color': '#ffffff'}},
        {id: 'roads', type: 'line', source: 'streets', 'source-layer': 'roads'}
      ]
    };
    const fetchJson = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: () => tileJson.promise
    }));
    mount(
      new BasemapLayer({
        id: 'basemap',
        style: style as any,
        loadOptions: {fetch: fetchJson},
        fetch: tiles.fetch,
        onStyleLoad,
        onTileLoad,
        onViewportLoad
      } as any)
    );

    await settle();
    expect(fetchJson).toHaveBeenCalledWith(TILEJSON_URL, undefined);
    expect(isLoaded()).toBe(false);
    expect(onStyleLoad).not.toHaveBeenCalled();

    tileJson.resolve({tiles: TILES, maxzoom: 0});
    await settle();
    expect(onStyleLoad).toHaveBeenCalledTimes(1);
    expect(onStyleLoad.mock.calls[0][0].sources.streets.tiles).toEqual(TILES);
    expect(tiles.requested.length).toBeGreaterThan(0);
    expect(isLoaded()).toBe(false);
    expect(onViewportLoad).not.toHaveBeenCalled();

    const basemap = manager!.getLayers({layerIds: ['basemap']})[0] as BasemapLayer;
    expect(basemap.getSubLayers().map(layer => layer.id)).toEqual([
      'basemap-streets',
      'basemap-land',
      'basemap-streets-"roads"'
    ]);

    tiles.release();
    await settle();
    expect(isLoaded()).toBe(true);
    // The two style layers share the tiles of their source: each tile is reported once.
    expect(onTileLoad).toHaveBeenCalledTimes(tiles.requested.length);
    expect(onViewportLoad).toHaveBeenCalledTimes(1);
    expect(onViewportLoad.mock.calls[0][0]).toHaveLength(tiles.requested.length);
  });

  test('is not loaded before the sublayers of the style exist, or while sprites load', async () => {
    const sprite = deferred<void>();
    const onError = vi.fn((_error: BasemapLoadError) => true);
    const fetchSprite = vi.fn(async () => {
      await sprite.promise;
      return {ok: false, status: 404, json: async () => ({})};
    });
    const background = {id: 'land', type: 'background', paint: {'background-color': '#ffffff'}};
    const layerManager = mount(
      new BasemapLayer({
        id: 'basemap',
        style: {version: 8, sources: {}, layers: [background]} as any,
        loadOptions: {fetch: fetchSprite}
      } as any)
    );
    // The style resolves, but its sublayers are generated in the next update.
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(isLoaded()).toBe(false);
    await settle();
    expect(isLoaded()).toBe(true);

    layerManager.setLayers([
      new BasemapLayer({
        id: 'basemap',
        style: {
          version: 8,
          sprite: 'https://sprites.example.com/sprite',
          sources: {},
          layers: [background]
        } as any,
        onError,
        loadOptions: {fetch: fetchSprite}
      } as any)
    ]);
    await settle();
    expect(fetchSprite).toHaveBeenCalled();
    expect(isLoaded()).toBe(false);
    // A sprite that fails to load counts as loaded.
    sprite.resolve();
    await settle();
    expect(isLoaded()).toBe(true);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0][0]).toBeInstanceOf(BasemapLoadError);
    expect(onError.mock.calls[0][0]).toMatchObject({kind: 'sprite'});
  });

  test('an error in onStyleLoad keeps the style and goes to onError', async () => {
    const error = new Error('app callback');
    const onError = vi.fn(() => true);
    const background = {id: 'land', type: 'background', paint: {'background-color': '#ffffff'}};
    mount(
      new BasemapLayer({
        id: 'basemap',
        style: {version: 8, sources: {}, layers: [background]} as any,
        onStyleLoad: () => {
          throw error;
        },
        onError
      } as any)
    );
    await settle();
    const basemap = manager!.getLayers({layerIds: ['basemap']})[0] as BasemapLayer;
    expect(basemap.state.resolvedStyle).not.toBe(null);
    expect(basemap.getSubLayers().map(layer => layer.id)).toEqual(['basemap-land']);
    expect(onError).toHaveBeenCalledTimes(1);
    expect((onError.mock.calls[0] as unknown[])[0]).toMatchObject({cause: error});
  });

  test('does not report a viewport that selects no tiles', async () => {
    const tiles = deferredTileFetch();
    const onViewportLoad = vi.fn();
    const style = {
      version: 8,
      // No tile exists below zoom 4, and the source has no extent: zoom 0 selects no tiles.
      sources: {streets: {type: 'vector', tiles: TILES, minzoom: 4, maxzoom: 4}},
      layers: [{id: 'roads', type: 'line', source: 'streets', 'source-layer': 'roads'}]
    };
    const layerManager = mount(
      new BasemapLayer({
        id: 'basemap',
        style: style as any,
        fetch: tiles.fetch,
        onViewportLoad
      } as any)
    );
    await settle();
    expect(tiles.requested).toEqual([]);
    expect(isLoaded()).toBe(true);
    expect(onViewportLoad).not.toHaveBeenCalled();

    moveTo(layerManager, viewportAt(4.5));
    await settle();
    tiles.release();
    await settle();
    expect(tiles.requested.length).toBeGreaterThan(0);
    expect(onViewportLoad).toHaveBeenCalledTimes(1);
    expect(onViewportLoad.mock.calls[0][0].length).toBeGreaterThan(0);
  });
});

describe('BasemapLayer onAttributionChange', () => {
  /** Tiles that never load: the attributions do not wait for tiles. */
  const neverFetch = () => new Promise(() => {});

  function styleWith(sources: Record<string, unknown>, layers: unknown[]) {
    return {version: 8, sources, layers} as any;
  }

  test('reports the attribution of the drawn sources, again when the style changes', async () => {
    const onAttributionChange = vi.fn();
    const first = styleWith(
      {
        streets: {type: 'vector', tiles: TILES, attribution: '© Streets'},
        // Each attribution is reported once, and one that another contains is not.
        roads: {type: 'vector', tiles: TILES, attribution: '© Streets'},
        partial: {type: 'vector', tiles: TILES, attribution: 'Streets'},
        // A source that no shown layer draws is not reported.
        hidden: {type: 'vector', tiles: TILES, attribution: '© Hidden'},
        unused: {type: 'vector', tiles: TILES, attribution: '© Unused'}
      },
      [
        {id: 'a', type: 'line', source: 'streets', 'source-layer': 'roads'},
        {id: 'b', type: 'line', source: 'roads', 'source-layer': 'roads'},
        {id: 'c', type: 'line', source: 'partial', 'source-layer': 'roads'},
        {
          id: 'd',
          type: 'line',
          source: 'hidden',
          'source-layer': 'roads',
          layout: {visibility: 'none'}
        }
      ]
    );
    const second = styleWith(
      {terrain: {type: 'raster', tiles: TILES, attribution: '© Terrain'}},
      [{id: 'terrain', type: 'raster', source: 'terrain'}]
    );
    const layerManager = mount(
      new BasemapLayer({id: 'basemap', style: first, fetch: neverFetch, onAttributionChange} as any)
    );
    await settle();
    expect(onAttributionChange.mock.calls).toEqual([[['© Streets']]]);

    layerManager.setLayers([
      new BasemapLayer({
        id: 'basemap',
        style: second,
        fetch: neverFetch,
        onAttributionChange
      } as any)
    ]);
    await settle();
    expect(onAttributionChange.mock.calls).toEqual([[['© Streets']], [['© Terrain']]]);

    // With labels off, a source that only symbol layers draw is not drawn.
    const labelled = styleWith(
      {
        terrain: {type: 'raster', tiles: TILES, attribution: '© Terrain'},
        places: {type: 'vector', tiles: TILES, attribution: '© Places'},
        // A source drawn only by hidden layers is not reported.
        heat: {type: 'geojson', data: {type: 'FeatureCollection', features: []}, attribution: '© Heat'},
        shapes: {type: 'geojson', data: {type: 'FeatureCollection', features: []}, attribution: '© Shapes'}
      },
      [
        {id: 'terrain', type: 'raster', source: 'terrain'},
        {id: 'places', type: 'symbol', source: 'places', 'source-layer': 'places'},
        {id: 'heat', type: 'heatmap', source: 'heat', layout: {visibility: 'none'}},
        {id: 'shapes', type: 'fill', source: 'shapes'}
      ]
    );
    const props = {id: 'basemap', style: labelled, fetch: neverFetch, onAttributionChange};
    layerManager.setLayers([new BasemapLayer(props as any)]);
    await settle();
    expect(onAttributionChange.mock.calls.at(-1)).toEqual([['© Terrain', '© Places', '© Shapes']]);
    layerManager.setLayers([
      new BasemapLayer({...props, globe: {config: {labels: false}}} as any)
    ]);
    await settle();
    expect(onAttributionChange.mock.calls.at(-1)).toEqual([['© Terrain', '© Shapes']]);
    onAttributionChange.mockClear();

    layerManager.setLayers([
      new BasemapLayer({id: 'basemap', style: null, onAttributionChange} as any)
    ]);
    await settle();
    expect(onAttributionChange.mock.calls).toEqual([[[]]]);
  });

  test('reads a visibility that reads the global state, as the layers are drawn', async () => {
    const onAttributionChange = vi.fn();
    const style = {
      ...styleWith({roads: {type: 'vector', tiles: TILES, attribution: '© Roads'}}, [
        {
          id: 'roads',
          type: 'line',
          source: 'roads',
          'source-layer': 'roads',
          layout: {visibility: ['global-state', 'roads']}
        }
      ]),
      state: {roads: {default: 'none'}}
    };
    const props = {id: 'basemap', style, fetch: neverFetch, onAttributionChange};
    const layerManager = mount(new BasemapLayer(props as any));
    await settle();
    // The hidden layer draws no source: the attributions stay empty.
    expect(onAttributionChange.mock.calls).toEqual([]);
    layerManager.setLayers([new BasemapLayer({...props, globalState: {roads: 'visible'}} as any)]);
    await settle();
    expect(onAttributionChange.mock.calls).toEqual([[['© Roads']]]);
  });
});

describe('BasemapLayer style edits', () => {
  const SOURCES = {
    raster: {type: 'raster', tiles: ['https://tiles.example.com/raster/{z}/{x}/{y}.png']},
    dem: {type: 'raster-dem', tiles: ['https://tiles.example.com/dem/{z}/{x}/{y}.png']},
    image: {
      type: 'image',
      url: 'https://tiles.example.com/image.png',
      coordinates: [[-9, 9], [9, 9], [9, -9], [-9, -9]]
    }
  };
  const BACKGROUND = {type: 'background', paint: {'background-color': '#ffffff'}};

  const createBasemap = (layers: Record<string, unknown>[]) =>
    new BasemapLayer({
      id: 'basemap',
      mode: 'map',
      fetch: async () => null,
      style: {version: 8, sources: SOURCES, layers}
    } as any);

  /** The layers of the tree now. deck.gl moves the state of a layer to the layer that replaces it. */
  const describeLayers = () =>
    manager!.getLayers().map(layer => ({id: layer.id, class: layer.constructor}));

  /** Draws the layers of a style and then other layers, and describes the layers of both. */
  async function edit(before: Record<string, unknown>[], after: Record<string, unknown>[]) {
    const layerManager = mount(createBasemap(before));
    await settle();
    const layers = describeLayers();
    layerManager.setLayers([createBasemap(after)]);
    await settle();
    return [layers, describeLayers()];
  }

  // deck.gl gives a new layer the state of the layer that had its id, also of another class.
  test.each([
    ['goes', []],
    ['stays', [{...BACKGROUND, id: 'land-1'}]]
  ])('gives no layer the id of another class when the layer "land-1" %s', async (_, others) => {
    const [layers, edited] = await edit(
      [{id: 'land', type: 'raster', source: 'raster'}, {...BACKGROUND, id: 'land-1'}],
      [{id: 'land', type: 'hillshade', source: 'dem'}, ...others]
    );
    const classes = new Map(layers.map(layer => [layer.id, layer.class]));
    expect(edited).toHaveLength(2 + others.length);
    expect(new Set(edited.map(layer => layer.id)).size).toBe(edited.length);
    for (const layer of edited) {
      expect([undefined, layer.class], layer.id).toContain(classes.get(layer.id));
    }
  });

  // An image source draws a layer whose id ends in `-image`.
  test('gives no layer the id of a layer that another one draws', async () => {
    const [, edited] = await edit(
      [{...BACKGROUND, id: 'land'}, {id: 'land-image', type: 'raster', source: 'raster'}],
      [{id: 'land', type: 'raster', source: 'image'}, {...BACKGROUND, id: 'land-image'}]
    );
    expect(edited).toHaveLength(4);
    expect(new Set(edited.map(layer => layer.id)).size).toBe(edited.length);
  });
});
