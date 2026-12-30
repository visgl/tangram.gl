// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {
  CompositeLayer,
  LayerExtension,
  LayerManager,
  WebMercatorViewport,
  _CustomProjectionViewport as CustomProjectionViewport,
  _GlobeViewport as GlobeViewport,
  type Effect,
  type Layer,
  type PreRenderOptions,
  type Viewport
} from '@deck.gl/core';
import {_TerrainExtension as TerrainExtension} from '@deck.gl/extensions';
import {ScatterplotLayer} from '@deck.gl/layers';
import {NullDevice} from '@luma.gl/core/test-utils';
import {projectionEngine} from '@math.gl/geospatial/projection';
import {afterEach, describe, expect, test} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {LOST_TERRAIN_EFFECT} from '../src/terrain-layer';

const POLYGON = {type: 'Polygon', coordinates: [[[0.2, 0.2], [0.8, 0.2], [0.8, 0.8], [0.2, 0.2]]]};
const FEATURES = [
  {type: 'Feature', id: 1, properties: {layerName: 'land', height: 10}, geometry: POLYGON},
  {
    type: 'Feature',
    id: 2,
    properties: {layerName: 'places'},
    geometry: {type: 'Point', coordinates: [0.5, 0.5]}
  }
];

/** Style layers that a terrain drapes on its surface, and style layers that it moves to its height. */
const STYLE_LAYERS = [
  {id: 'fill', type: 'fill', 'source-layer': 'land'},
  {id: 'line', type: 'line', 'source-layer': 'land'},
  {
    id: 'extrusion',
    type: 'fill-extrusion',
    'source-layer': 'land',
    paint: {'fill-extrusion-height': ['get', 'height']}
  },
  // A globe keeps the layer of a building with a constant height while its tile is hidden.
  {
    id: 'block',
    type: 'fill-extrusion',
    'source-layer': 'land',
    paint: {'fill-extrusion-height': 20}
  },
  {id: 'circle', type: 'circle', 'source-layer': 'places'},
  {id: 'heatmap', type: 'heatmap', 'source-layer': 'places'}
];

// Both styles have the same sources and the same `fetch`: new ones would make new tilesets, and with
// them new sublayers.
const SOURCES = {
  dem: {type: 'raster-dem', tiles: ['https://dem.test/{z}/{x}/{y}.png'], encoding: 'terrarium'},
  tiles: {type: 'vector', tiles: ['https://tiles.test/{z}/{x}/{y}.mvt'], maxzoom: 14}
};

/** Loads the features of each vector tile. The tiles of the elevations do not load. */
const fetchTile = (url: string) =>
  url.includes('dem') ? new Promise(() => {}) : Promise.resolve(FEATURES);

function getStyle(hasTerrain: boolean): any {
  return {
    version: 8,
    sources: SOURCES,
    ...(hasTerrain && {terrain: {source: 'dem'}}),
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#ffffff'}},
      ...STYLE_LAYERS.map(layer => ({source: 'tiles', ...layer}))
    ]
  };
}

let manager: LayerManager | null = null;
const effects = new Set<Effect>();
/** The part of a Deck that the layers of the test use. */
const deck = {
  getViewports: () => [manager!.context.viewport],
  _addDefaultEffect: (effect: Effect) => effects.add(effect)
} as any;

afterEach(() => {
  manager?.setLayers([]);
  manager?.finalize();
  manager = null;
  effects.clear();
});

/** The view of a map or a globe. */
function getViewport(mode: unknown, longitude: number): Viewport {
  const ViewportType = mode === 'globe' ? GlobeViewport : WebMercatorViewport;
  return new ViewportType({width: 128, height: 128, longitude, latitude: 0, zoom: 5});
}

/** Gives the map its new props, and returns its sublayers when their tiles have loaded. */
async function updateBasemap(
  props: Record<string, unknown>,
  longitude = 0,
  viewport = getViewport(props.mode, longitude)
): Promise<Layer[]> {
  if (!manager) {
    manager = new LayerManager(new NullDevice({}), {deck, viewport});
    manager.setProps({
      onError: (error: Error) => {
        throw error;
      }
    });
  }
  manager.setLayers([
    new BasemapLayer({
      id: 'basemap',
      fetch: fetchTile,
      ...props
    } as any)
  ]);
  // As a draw pass, which gives each layer its viewport.
  manager.activateViewport(viewport);
  for (const layer of manager.getLayers()) layer.activateViewport(viewport);
  for (let index = 0; index < 20; index++) {
    await new Promise(resolve => setTimeout(resolve, 0));
    while (manager.needsUpdate()) manager.updateLayers();
  }
  const layers = manager.getLayers();
  // A Deck runs its effects before it draws a frame.
  if (effects.has(LOST_TERRAIN_EFFECT)) LOST_TERRAIN_EFFECT.preRender({layers} as PreRenderOptions);
  return layers.filter(layer => layer.id !== 'basemap');
}

/** The ids of the layers that draw as on a terrain. */
const getTerrainLayerIds = (layers: Layer[]) =>
  layers
    .filter(layer => (layer.state as any)?.terrainDrawMode)
    .map(layer => layer.id)
    .sort();

/** The ids of the tiles of the vector source that the view shows. */
const getShownTileIds = (layers: Layer[]): string[] => {
  const {state} = layers.find(layer => layer.id === 'basemap-tiles')! as any;
  const views = [...state.tilesetViews.values()];
  return state.tileset.tiles
    .filter((tile: any) => views.some(view => view.isTileVisible(tile)))
    .map((tile: any) => tile.id)
    .sort();
};

/** The layers that draw. On a flat map, some of them do not have the same parent as on a terrain. */
const getPrimitiveLayers = (layers: Layer[]) =>
  layers.filter(layer => !(layer instanceof CompositeLayer));

const TERRAIN_STYLE = getStyle(true);
const FLAT_STYLE = getStyle(false);
const APP_TERRAIN = new TerrainExtension();

/** The terrain extension of another copy of deck.gl: the same code, but another class. */
const OTHER_TERRAIN = (() => {
  class OtherTerrainExtension extends LayerExtension {
    static extensionName = TerrainExtension.extensionName;
    static defaultProps = TerrainExtension.defaultProps;
  }
  const {constructor: _, ...methods} = Object.getOwnPropertyDescriptors(TerrainExtension.prototype);
  Object.defineProperties(OtherTerrainExtension.prototype, methods);
  return new OtherTerrainExtension();
})();

describe.each([
  {name: 'the terrain of its style', terrain: [{style: TERRAIN_STYLE}]},
  {
    name: 'a terrain extension of the app',
    terrain: [{style: FLAT_STYLE, extensions: [APP_TERRAIN]}]
  },
  // deck.gl keeps a sublayer that gets an equal extension.
  {
    name: 'both terrains',
    terrain: [{style: TERRAIN_STYLE}, {style: TERRAIN_STYLE, extensions: [APP_TERRAIN]}]
  }
])('a map that loses $name', ({terrain}) => {
  /** Draws the map with its terrains, one after the other. */
  async function drawTerrain(props: Record<string, unknown> = {}): Promise<Layer[]> {
    let layers: Layer[] = [];
    for (const terrainProps of terrain) {
      layers = await updateBasemap({...props, ...terrainProps});
    }
    return layers;
  }

  test('draws all of its layers as a flat map', async () => {
    const ids = getTerrainLayerIds(await drawTerrain());
    for (const {id} of STYLE_LAYERS) {
      expect(ids.some(layerId => layerId.includes(`"${id}"`)), id).toBe(true);
    }
    const layers = await updateBasemap({style: FLAT_STYLE});
    expect(getPrimitiveLayers(layers).length).toBeGreaterThan(STYLE_LAYERS.length);
    expect(getTerrainLayerIds(layers)).toEqual([]);
    // A new terrain gives each layer its place again.
    expect(getTerrainLayerIds(await drawTerrain())).toEqual(ids);
  });

  test('keeps the terrain of the layers that have an extension of the app', async () => {
    const point = new ScatterplotLayer({
      id: 'app-point',
      data: [{position: [0.5, 0.5]}],
      extensions: [APP_TERRAIN]
    });
    const styleLayerProps = {extensions: [new TerrainExtension()]};
    const props = {
      insertLayers: [{layers: point}],
      getStyleLayerProps: ({id}: {id: string}) =>
        id === 'background' || id === 'circle' ? styleLayerProps : null
    };
    const getAppLayerIds = (layers: Layer[]) =>
      getTerrainLayerIds(layers).filter(id => /^app-point$|-background$|"circle"-circle$/.test(id));
    const ids = getAppLayerIds(await drawTerrain(props));
    expect(ids).toEqual(expect.arrayContaining(['app-point', 'basemap-background']));
    expect(ids.length).toBeGreaterThan(2);
    expect(getTerrainLayerIds(await updateBasemap({...props, style: FLAT_STYLE}))).toEqual(ids);
    // Without the extension of the app, the layers of the style are flat too.
    expect(getTerrainLayerIds(await updateBasemap({style: FLAT_STYLE}))).toEqual([]);
  });

  test.each(['map', 'globe'])(
    'draws a tile that was hidden during the change as the rest of the %s',
    async mode => {
      const [east, west] = [60, 0];
      const onTerrain = {mode, ...terrain.at(-1)!};
      const onFlatMap = {mode, style: FLAT_STYLE};
      const layers = await drawTerrain({mode});
      const ids = getTerrainLayerIds(getPrimitiveLayers(layers));
      expect(ids.length).toBeGreaterThan(STYLE_LAYERS.length);
      const tiles = getShownTileIds(layers);
      expect(tiles.length).toBeGreaterThan(0);
      const moveEast = async () => {
        const shownTiles = getShownTileIds(await updateBasemap(onTerrain, east));
        expect(tiles.filter(id => shownTiles.includes(id))).toEqual([]);
      };
      await moveEast();
      // The map loses the terrain and gets it again before it shows the tile.
      await updateBasemap(onFlatMap, east);
      await updateBasemap(onTerrain, east);
      const onTerrainAgain = await updateBasemap(onTerrain, west);
      expect(getShownTileIds(onTerrainAgain)).toEqual(tiles);
      expect(getTerrainLayerIds(onTerrainAgain)).toEqual(expect.arrayContaining(ids));
      // Now it does not get the terrain again.
      await moveEast();
      await updateBasemap(onFlatMap, east);
      const onFlatMapAgain = await updateBasemap(onFlatMap, west);
      expect(getShownTileIds(onFlatMapAgain)).toEqual(tiles);
      expect(onFlatMapAgain.map(layer => layer.id)).toEqual(expect.arrayContaining(ids));
      expect(getTerrainLayerIds(onFlatMapAgain)).toEqual([]);
    }
  );
});

test('a map with a terrain draws all of its layers flat when its view becomes a projected one', async () => {
  const longitude = 9;
  const ids = getTerrainLayerIds(await updateBasemap({style: TERRAIN_STYLE}, longitude));
  // The zoom counts the meters of the projection. This view is as wide as that of the map.
  const projected = new CustomProjectionViewport({
    crs: await projectionEngine.getCRS('EPSG:32632'),
    center: [longitude, 0, 0],
    zoom: -11,
    width: 128,
    height: 128
  });
  const layers = await updateBasemap({style: TERRAIN_STYLE}, longitude, projected);
  // deck.gl keeps the state of a layer that keeps its id.
  expect(getPrimitiveLayers(layers).filter(({id}) => ids.includes(id)).length).toBeGreaterThan(
    STYLE_LAYERS.length
  );
  expect(getTerrainLayerIds(layers)).toEqual([]);
});

test('a style layer loses the terrain that only the app gave it', async () => {
  const getStyleLayerProps = ({id}: {id: string}) => (id === 'fill' ? {extensions: [APP_TERRAIN]} : null);
  const ids = getTerrainLayerIds(await updateBasemap({style: FLAT_STYLE, getStyleLayerProps}));
  expect(ids.length).toBeGreaterThan(0);
  expect(ids.filter(id => !id.includes('"fill"'))).toEqual([]);
  expect(getTerrainLayerIds(await updateBasemap({style: FLAT_STYLE}))).toEqual([]);
});

test('layers keep the terrain extension of another copy of deck.gl', async () => {
  const props = {style: FLAT_STYLE, extensions: [OTHER_TERRAIN]};
  await updateBasemap({style: TERRAIN_STYLE});
  const ids = getTerrainLayerIds(await updateBasemap(props));
  for (const {id} of STYLE_LAYERS) {
    expect(ids.some(layerId => layerId.includes(`"${id}"`)), id).toBe(true);
  }
});

test('layers keep a new terrain while a pick still has their old instances', async () => {
  const ids = getTerrainLayerIds(await updateBasemap({style: TERRAIN_STYLE}));
  const oldLayers = await updateBasemap({style: FLAT_STYLE});
  const layers = await updateBasemap({style: TERRAIN_STYLE});
  LOST_TERRAIN_EFFECT.preRender({layers: oldLayers} as PreRenderOptions);
  expect(getTerrainLayerIds(layers)).toEqual(ids);
});

test('the background keeps its place when it gets an equal extension of the app', async () => {
  const getStyleLayerProps = ({id}: {id: string}) =>
    id === 'background' ? {extensions: [APP_TERRAIN]} : null;
  await updateBasemap({style: TERRAIN_STYLE});
  const layers = await updateBasemap({style: FLAT_STYLE, getStyleLayerProps});
  expect(getTerrainLayerIds(layers)).toEqual(['basemap-background']);
});
