// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/* eslint-disable import/no-extraneous-dependencies */
import {
  _GlobeViewport as GlobeViewport,
  LayerManager,
  WebMercatorViewport,
  type Viewport
} from '@deck.gl/core';
import {Matrix4} from '@math.gl/core/matrix';
import {NullDevice} from '@luma.gl/core/test-utils';
import {afterEach, describe, expect, test} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {isCircleSubLayer} from '../src/circle-layer';
import {getBasemapLayers, getStyleLayerPropsMap} from '../src/globe-layers';
import {mercatorWorldToLngLat} from '../src/projected-viewport';

/** Four tiles of 512 pixels meet in the middle of the view. */
const VIEW = {width: 1024, height: 1024, longitude: 0, latitude: 0, zoom: 5};

type Circle = {name: string; key: number; coordinates: number[]};

/** One circle in each tile of the view. Their keys are not in the order of the tiles. */
const CIRCLES: Circle[] = [
  {name: 'north west', key: 3, coordinates: [-4, 5]},
  {name: 'north east', key: 1, coordinates: [4, 6]},
  {name: 'south west', key: 4, coordinates: [-5, -3]},
  {name: 'south east', key: 2, coordinates: [6, -4]}
];
const SORTED_NAMES = ['north east', 'south east', 'north west', 'south west'];

let manager: LayerManager | null = null;
/** The errors of the layers, which a `LayerManager` does not throw. */
let errors: Error[] = [];

afterEach(() => {
  manager?.setLayers([]);
  manager?.finalize();
  manager = null;
  expect(errors.splice(0)).toEqual([]);
});

function getBasemap(sortKey: unknown, circles: Circle[], props: Record<string, unknown> = {}) {
  const features = circles.map(({name, key, coordinates}, index) => ({
    type: 'Feature',
    id: index,
    properties: {name, key},
    geometry: {type: 'Point', coordinates}
  }));
  return new BasemapLayer({
    id: 'basemap',
    style: {
      version: 8,
      sources: {points: {type: 'geojson', data: {type: 'FeatureCollection', features}}},
      layers: [
        {
          id: 'circles',
          type: 'circle',
          source: 'points',
          layout: sortKey === undefined ? {} : {'circle-sort-key': sortKey}
        }
      ]
    },
    ...props
  } as any);
}

/** Draws the basemap, and returns the layers with circles. */
async function getCircleLayers(basemap: BasemapLayer, viewport: Viewport = new WebMercatorViewport(VIEW)) {
  if (!manager) {
    manager = new LayerManager(new NullDevice({}), {viewport});
    manager.setProps({onError: (error: Error) => errors.push(error)} as any);
  }
  manager.activateViewport(viewport);
  manager.setLayers([basemap]);
  // As a draw pass of deck.gl gives each layer its viewport.
  for (const layer of manager.getLayers()) layer.activateViewport(viewport);
  for (let i = 0; i < 20; i++) {
    await new Promise(resolve => setTimeout(resolve, 0));
    while (manager.needsUpdate()) {
      manager.updateLayers();
    }
  }
  return manager.getLayers().filter(isCircleSubLayer);
}

const getNames = (layer: {props: any}): string[] =>
  layer.props.data.map((row: any) => row.properties.name);

/** The longitude and latitude of each circle, from the attributes of its layer. */
function getCoordinates(layer: {props: any}): number[][] {
  const {data, getPosition, coordinateSystem, coordinateOrigin, modelMatrix} = layer.props;
  return data.map((row: unknown, index: number) => {
    // The attribute has 32 bits.
    const position = getPosition(row, {index, data, target: []}).map(Math.fround);
    if (coordinateSystem === 'lnglat') return position.slice(0, 2);
    const [x, y] = new Matrix4(modelMatrix).transform([position[0], position[1], 0]);
    return mercatorWorldToLngLat([x + coordinateOrigin[0], y + coordinateOrigin[1]]);
  });
}

function expectCoordinates(layer: {props: any}, circles: Circle[]): void {
  const coordinates = getCoordinates(layer);
  getNames(layer).forEach((name, index) => {
    const circle = circles.find(candidate => candidate.name === name)!;
    // The tiles of a GeoJSON source have 8192 steps on each side.
    expect(coordinates[index][0], name).toBeCloseTo(circle.coordinates[0], 2);
    expect(coordinates[index][1], name).toBeCloseTo(circle.coordinates[1], 2);
  });
}

describe('circles of more than one tile with a sort key', () => {
  test.each([
    {name: 'a map', viewport: new WebMercatorViewport(VIEW)},
    {name: 'a globe', viewport: new GlobeViewport({...VIEW, zoom: 5})}
  ])('are in one layer, in the order of the key, on $name', async ({viewport}) => {
    const layers = await getCircleLayers(getBasemap(['get', 'key'], CIRCLES), viewport);
    expect(layers).toHaveLength(1);
    expect(getNames(layers[0])).toEqual(SORTED_NAMES);
    expectCoordinates(layers[0], CIRCLES);
  });

  test.each([
    ['without a key', undefined, {}],
    ['with one key for the layer', 3, {}],
    ['with a key for each zoom', ['step', ['zoom'], 1, 10, 2], {}],
    // The positions of an application are for the rows of a tile.
    [
      'with positions of the application',
      ['get', 'key'],
      {getStyleLayerProps: () => ({getPosition: [0.5, 0.5]})}
    ]
  ])('are in a layer for each tile %s', async (_, sortKey, props) => {
    expect(await getCircleLayers(getBasemap(sortKey, CIRCLES, props))).toHaveLength(4);
  });

  test('are in one layer when the tiles have more than one zoom level', async () => {
    // A pitched view draws larger tiles at the horizon.
    const viewport = new WebMercatorViewport({...VIEW, zoom: 8, pitch: 70});
    const circles = [0, 1, 2, 3, 4, 5, 6, 7].map(index => ({
      name: `${index}`,
      key: (index * 3) % 8,
      coordinates: [index / 4 - 0.9, 0.2 + 3 * index]
    }));
    const layers = await getCircleLayers(getBasemap(['get', 'key'], circles), viewport);
    expect(layers).toHaveLength(1);
    expect(getNames(layers[0])).toEqual(['0', '3', '6', '1', '4', '7', '2', '5']);
    expectCoordinates(layers[0], circles);
    const {data, getRowTile} = layers[0].props as any;
    const levels = data.map((_: unknown, index: number) => getRowTile(index).index.z);
    expect(new Set(levels).size).toBeGreaterThan(1);
  });

  test('draw a circle in the buffer of a tile once', async () => {
    const circles = [...CIRCLES, {name: 'edge', key: 0, coordinates: [0.01, 5]}];
    const [layer] = await getCircleLayers(getBasemap(['get', 'key'], circles));
    expect(getNames(layer)).toEqual(['edge', ...SORTED_NAMES]);
  });

  test('with the same key have the order of the tiles of MapLibre GL JS', async () => {
    const [layer] = await getCircleLayers(getBasemap(['*', 0, ['get', 'key']], CIRCLES));
    expect(getNames(layer)).toEqual(['north west', 'north east', 'south west', 'south east']);
  });

  test('keep their data until a tile comes or goes', async () => {
    const basemap = getBasemap(['get', 'key'], CIRCLES);
    const [first] = await getCircleLayers(basemap);
    const moved = await getCircleLayers(basemap, new WebMercatorViewport({...VIEW, longitude: 0.1}));
    expect(moved).toEqual([first]);
    // Only the two tiles to the east.
    const [east] = await getCircleLayers(
      basemap,
      new WebMercatorViewport({...VIEW, width: 512, longitude: 5.7})
    );
    expect(getNames(east)).toEqual(['north east', 'south east']);
    expectCoordinates(east, CIRCLES);
  });

  test('take a new paint and a new key', async () => {
    const [first] = await getCircleLayers(getBasemap(['get', 'key'], CIRCLES));
    const paint = {getStyleLayerProps: () => ({getRadius: 9})};
    const [second] = await getCircleLayers(getBasemap(['get', 'key'], CIRCLES, paint));
    expect(second.props.getRadius).toBe(9);
    expect(getNames(second)).toEqual(getNames(first));
    const [reversed] = await getCircleLayers(getBasemap(['-', ['get', 'key']], CIRCLES));
    expect(getNames(reversed)).toEqual([...SORTED_NAMES].reverse());
  });

  test('evaluate their paint when their tile comes, and with a new trigger', async () => {
    const names: string[] = [];
    const getRadius = ({properties}: any) => {
      names.push(properties.name);
      return 10 * properties.key;
    };
    const basemap = getBasemap(['get', 'key'], CIRCLES);
    const withTriggers = (updateTriggers: Record<string, unknown>) =>
      basemap.clone({getStyleLayerProps: () => ({getRadius, updateTriggers})} as any);
    const getDrawnRadii = async (...args: Parameters<typeof getCircleLayers>) => {
      names.length = 0;
      const [layer] = await getCircleLayers(...args);
      const {value} = (layer as any).getAttributeManager().getAttributes().instanceRadius;
      return [...value.slice(0, getNames(layer).length)];
    };
    // The two tiles to the east, and then all tiles.
    const east = new WebMercatorViewport({...VIEW, width: 512, longitude: 5.7});
    expect(await getDrawnRadii(withTriggers({getRadius: 'first'}), east)).toEqual([10, 20]);
    expect([...names].sort()).toEqual(['north east', 'south east']);
    expect(await getDrawnRadii(withTriggers({getRadius: 'first'}))).toEqual([10, 20, 30, 40]);
    expect([...names].sort()).toEqual(['north west', 'south west']);
    for (const updateTriggers of [{getRadius: 'second'}, {getRadius: 'second', all: 1}]) {
      expect(await getDrawnRadii(withTriggers(updateTriggers))).toEqual([10, 20, 30, 40]);
      expect(new Set(names)).toEqual(new Set(SORTED_NAMES));
    }
  });

  test('are in two layers where the ends of the map meet: a position has 32 bits', async () => {
    const circles = [
      {name: 'west end', key: 1, coordinates: [-179.9999, 0.0001]},
      {name: 'east end', key: 2, coordinates: [179.9999, 0.0001]}
    ];
    const viewport = new WebMercatorViewport({...VIEW, longitude: 180, zoom: 14, repeat: true});
    const layers = await getCircleLayers(getBasemap(['get', 'key'], circles), viewport);
    expect(layers.map(getNames).flat().sort()).toEqual(['east end', 'west end']);
    // One step of a tile is 0.0000027 degrees.
    for (const [longitude] of layers.flatMap(getCoordinates)) {
      expect(Math.abs(longitude)).toBeCloseTo(179.9999, 5);
    }
  });

  /**
   * A tile with a circle for each entry of `circles`, which has the properties of the feature. `coordinates`
   * are the shares of the tile: a circle is in the middle by default.
   */
  const getTile = ([x, y, z]: number[], circles: Record<string, unknown>[]): any => ({
    id: `${x}-${y}-${z}`,
    index: {x, y, z},
    isLoaded: true,
    content: circles.map(({coordinates = [0.5, 0.5], ...properties}) => ({
      type: 'Feature',
      id: properties.id,
      geometry: {type: 'Point', coordinates},
      properties: {layerName: 'poi', ...properties}
    }))
  });

  /** A style with a circle layer for each entry of `layers`, which has properties of the layer. */
  const getStyle = (layers: Record<string, unknown>[] = [{}]): any => ({
    version: 8,
    sources: {tiles: {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']}},
    layers: layers.map((layer, index) => ({
      id: `circles-${index}`,
      type: 'circle',
      source: 'tiles',
      'source-layer': 'poi',
      layout: {'circle-sort-key': ['get', 'key']},
      ...layer
    }))
  });

  /** The layer of the source, with the tiles and the state of a test. */
  const getRun = (
    tiles: any[],
    {style = getStyle(), zoom = 1, state = {}, styleLayerProps = null}: Record<string, any> = {}
  ): any => {
    const [run]: any[] = getBasemapLayers({
      idPrefix: 'test',
      mode: 'map',
      zoom,
      styleDefinition: style,
      styleLayerProps: getStyleLayerPropsMap(style, () => styleLayerProps)
    }).filter((layer: any) => layer.id.startsWith('test-tiles'));
    run.context = {viewport: {zoom}};
    run.internalState = {};
    const view = {isTileVisible: () => true, visibleTiles: tiles};
    run.state = {tileLayers: new Map(), tilesetViews: new Map([['view', view]]), tileset: {tiles}, ...state};
    return run;
  };
  const drawCircles = (run: any): any[] => run.renderLayers().flat().filter(isCircleSubLayer);

  test('have a layer for each view, with the circles of the tiles that the view draws', () => {
    const left = getTile([0, 0, 1], [{name: 'left', key: 2}]);
    const right = getTile([1, 0, 1], [{name: 'right', key: 1}]);
    const tilesetViews = new Map([
      ['left', {isTileVisible: (tile: any) => tile === left}],
      ['both', {isTileVisible: () => true}]
    ]);
    const run = getRun([left, right], {state: {tilesetViews}});
    run.renderLayers();
    const layers = drawCircles(run);
    expect(layers.map(getNames)).toEqual([['left'], ['right', 'left']]);
    const drawnIn = (id: string) => layers.map(layer => run.filterSubLayer({layer, viewport: {id}}));
    expect(drawnIn('left')).toEqual([true, false]);
    expect(drawnIn('both')).toEqual([false, true]);
  });

  test('of a tile do not draw where the view draws a tile of a higher zoom level', () => {
    // The parent tile draws while the siblings of the child load.
    const parent = getTile([0, 0, 1], [
      {name: 'below the child', key: 1, coordinates: [0.4, 0.3]},
      {name: 'on the edge', key: 2, coordinates: [0.5, 0.3]},
      {name: 'below the sibling', key: 3, coordinates: [0.7, 0.3]},
      {name: 'south of the sibling', key: 4, coordinates: [0.7, 0.5]}
    ]);
    const child = {...getTile([0, 0, 2], [{name: 'in the child', key: 5}]), parent};
    const run = getRun([parent, child]);
    expect(drawCircles(run).map(getNames)).toEqual([
      ['on the edge', 'below the sibling', 'south of the sibling', 'in the child']
    ]);
    // The sibling to the east has loaded. It has no circles.
    const sibling = {...getTile([1, 0, 2], []), contentState: 'ready', parent};
    run.state.tileset.tiles = [parent, child, sibling];
    run.state.tilesetViews.get('view').visibleTiles = run.state.tileset.tiles;
    expect(drawCircles(run).map(getNames)).toEqual([['south of the sibling', 'in the child']]);
  });

  test('of a tile that waits for a new zoom step have the keys of that step', () => {
    const tiles = [
      getTile([0, 0, 6], [{name: 'first', key: 1}]),
      getTile([1, 0, 6], [{name: 'second', key: 2}])
    ];
    // With the keys of two zoom steps, the key of the first circle is 11, and that of the second is 2.
    const key = ['step', ['zoom'], ['get', 'key'], 6, ['+', 10, ['get', 'key']]];
    const style = getStyle([{layout: {'circle-sort-key': key}}]);
    const {state} = getRun(tiles);
    for (const zoom of [5.9, 6]) {
      // As deck.gl does when an update trigger changes.
      state.tileLayers.clear();
      const run = getRun(tiles, {style, zoom, state});
      // Only the first tile gets new layers in the frame of the new zoom step.
      let count = 1;
      run.getZoomStepBudget = () => ({
        begin() {},
        charge() {},
        take: () => count-- > 0,
        onFrameEnd() {}
      });
      expect(drawCircles(run).map(getNames)).toEqual([['first', 'second']]);
      Object.assign(state, run.state);
    }
    expect([...state.waitingTiles]).toEqual([tiles[1].id]);
  });

  test('highlight the circle of the tile under the pointer', () => {
    // A feature with circles in two tiles.
    const tiles = [0, 1].map(x => getTile([x, 0, 1], [{id: 7, name: `${x}`, key: x}]));
    const highlighted = tiles.map(hoveredTile => {
      const state = {hoveredFeatureId: 7, hoveredFeatureLayerName: 'poi', hoveredTile};
      const [{props}] = drawCircles(getRun(tiles, {state}));
      return props.data[props.highlightedObjectIndex].properties.name;
    });
    expect(highlighted).toEqual(['0', '1']);
  });

  test('with columns of the application are in a layer for each tile', () => {
    const tiles = [0, 1].map(x => getTile([x, 0, 1], [{name: `${x}`, key: x}]));
    // deck.gl recognizes an Arrow vector by these members.
    const getRadius = {length: 1, type: {typeId: 3}, data: [], get: () => 4};
    const layers = drawCircles(getRun(tiles, {styleLayerProps: {getRadius}}));
    expect(layers.map(getNames)).toEqual([['0'], ['1']]);
  });
});
