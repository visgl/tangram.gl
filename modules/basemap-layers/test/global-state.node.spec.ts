// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {describe, expect, test} from 'vitest';
import {getStyleSubLayers} from './geometry-layers';
import {BasemapLayer} from '../src/basemap-layer';
import {
  createGlobalStateCache,
  getGlobalStateValues,
  getStyleLayerGlobalStateNames,
  getStyleWithGlobalState
} from '../src/global-state';
import {getBasemapLayers} from '../src/index.ts';
import {
  bindStyleGlobalState,
  compileStyleFilter,
  compileStylePropertyValue,
  evaluateStyleLight,
  evaluateStyleSky,
  getCompiledStyleProperty
} from '../src/style-expression';
import type {QueriedTile} from '../src/source-features';

// `["global-state", name]` reads the defaults of the style's `state` and the `globalState` prop
// over them. A style layer that reads a changed value is a new object, so that it updates as a
// style updated by diff does; the other style layers keep their objects.

const square = (x: number) => ({
  type: 'Polygon',
  coordinates: [
    [
      [x, 0],
      [x + 0.2, 0],
      [x + 0.2, 0.2],
      [x, 0.2],
      [x, 0]
    ]
  ]
});

const CONTENT = [
  {type: 'Feature', id: 1, geometry: square(0), properties: {layerName: 'building', kind: 'a'}},
  {type: 'Feature', id: 2, geometry: square(0.4), properties: {layerName: 'building', kind: 'b'}},
  {
    type: 'Feature',
    id: 3,
    geometry: {
      type: 'LineString',
      coordinates: [
        [0, 0.5],
        [1, 0.5]
      ]
    },
    properties: {layerName: 'road'}
  }
];

const STYLE: any = {
  version: 8,
  state: {kind: {default: 'a'}, color: {default: '#0000ff'}, roads: {default: 'visible'}},
  sources: {tiles: {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']}},
  layers: [
    {
      id: 'building',
      type: 'fill',
      source: 'tiles',
      'source-layer': 'building',
      filter: ['==', ['get', 'kind'], ['global-state', 'kind']],
      paint: {
        // Data-driven, so that the color is an accessor of the sublayer.
        'fill-color': [
          'case',
          ['has', 'kind'],
          ['to-color', ['global-state', 'color']],
          '#000000'
        ],
        'fill-antialias': false
      }
    },
    {
      id: 'road',
      type: 'line',
      source: 'tiles',
      'source-layer': 'road',
      layout: {visibility: ['global-state', 'roads']},
      paint: {'line-color': '#00ff00', 'line-width': 2}
    },
    {
      id: 'road-casing',
      type: 'line',
      source: 'tiles',
      'source-layer': 'road',
      paint: {'line-color': ['literal', ['global-state', 'not-read']], 'line-width': 4}
    }
  ]
};

describe('global state values', () => {
  test("are the style's state defaults, with globalState over them", () => {
    expect(getGlobalStateValues(STYLE)).toEqual({kind: 'a', color: '#0000ff', roads: 'visible'});
    expect(getGlobalStateValues(STYLE, {kind: 'b', extra: 1})).toEqual({
      kind: 'b',
      color: '#0000ff',
      roads: 'visible',
      extra: 1
    });
  });

  test('take the default for a null or undefined value, as setGlobalStateProperty(name, null)', () => {
    expect(getGlobalStateValues(STYLE, {kind: null, color: undefined}).kind).toBe('a');
    expect(getGlobalStateValues(STYLE, {kind: null, color: undefined}).color).toBe('#0000ff');
    expect(getGlobalStateValues(null, {kind: null})).toEqual({});
  });
});

describe('global-state expressions', () => {
  test('read the given state in paint and layout values', () => {
    const color = compileStylePropertyValue('fill-color', ['to-color', ['global-state', 'c']], {
      c: '#ff0000'
    });
    expect(color?.evaluate(4)).toEqual([255, 0, 0, 1]);
    const width = compileStylePropertyValue(
      'line-width',
      ['interpolate', ['linear'], ['zoom'], 0, 1, 10, ['global-state', 'w']],
      {w: 11}
    );
    expect(width?.isZoomDependent).toBe(true);
    expect(width?.evaluate(10)).toBe(11);
  });

  test('evaluate to null without a state, so the property takes its default', () => {
    expect(compileStylePropertyValue('line-width', ['global-state', 'w'])?.evaluate(4)).toBe(1);
    expect(compileStylePropertyValue('line-width', ['global-state', 'w'], {})?.evaluate(4)).toBe(1);
  });

  test('read the state bound to a style layer object', () => {
    const layer = {id: 'a', type: 'line', paint: {'line-width': ['global-state', 'w']}};
    const bound = {...layer};
    bindStyleGlobalState(bound, {w: 7});
    expect(getCompiledStyleProperty(layer, 'line-width')?.evaluate(4)).toBe(1);
    expect(getCompiledStyleProperty(bound, 'line-width')?.evaluate(4)).toBe(7);
  });

  test('read the state bound to a filter array', () => {
    const filter = ['==', ['get', 'kind'], ['global-state', 'kind']];
    const bound = [...filter];
    bindStyleGlobalState(bound, {kind: 'b'});
    const feature = {type: 3, properties: {kind: 'b'}};
    expect(compileStyleFilter(filter)({zoom: 4}, feature)).toBe(false);
    expect(compileStyleFilter(bound)({zoom: 4}, feature)).toBe(true);
  });
});

describe('a style with global state', () => {
  test('lists the names each style layer reads, but not those in literals', () => {
    expect(getStyleLayerGlobalStateNames(STYLE.layers[0])).toEqual(['color', 'kind']);
    expect(getStyleLayerGlobalStateNames(STYLE.layers[1])).toEqual(['roads']);
    expect(getStyleLayerGlobalStateNames(STYLE.layers[2])).toEqual([]);
  });

  test('lists the names in the items of a semiliteral, whose first item is not an operator', () => {
    const items = ['literal', ['global-state', 'kind']];
    const layer = {...STYLE.layers[2], filter: ['in', ['get', 'kind'], ['semiliteral', items]]};
    expect(getStyleLayerGlobalStateNames(layer)).toEqual(['kind']);
  });

  test('makes a new object only of the style layers that read a changed value', () => {
    const cache = createGlobalStateCache();
    const first = getStyleWithGlobalState(STYLE, null, cache);
    expect(first).not.toBe(STYLE);
    expect(first.layers[0]).not.toBe(STYLE.layers[0]);
    expect(first.layers[2]).toBe(STYLE.layers[2]);
    // A new object with the same values, or a value that no style layer reads, changes nothing.
    expect(getStyleWithGlobalState(STYLE, {kind: 'a'}, cache)).toBe(first);
    expect(getStyleWithGlobalState(STYLE, {other: 1}, cache)).toBe(first);

    const second = getStyleWithGlobalState(STYLE, {kind: 'b'}, cache);
    expect(second).not.toBe(first);
    expect(second.layers[0]).not.toBe(first.layers[0]);
    expect(second.layers[1]).toBe(first.layers[1]);
    expect(second.layers[2]).toBe(first.layers[2]);
    const feature = {type: 3, properties: {kind: 'b'}};
    expect(
      getCompiledStyleProperty(second.layers[0], 'fill-color')?.evaluate(4, feature)
    ).toEqual([0, 0, 255, 1]);
  });

  test('evaluates an expression visibility to visible or none', () => {
    const cache = createGlobalStateCache();
    expect(getStyleWithGlobalState(STYLE, null, cache).layers[1].layout?.visibility).toBe(
      'visible'
    );
    expect(
      getStyleWithGlobalState(STYLE, {roads: 'none'}, cache).layers[1].layout?.visibility
    ).toBe('none');
    // The input style is not changed.
    expect(STYLE.layers[1].layout.visibility).toEqual(['global-state', 'roads']);
  });

  test('is the style itself when it does not read the global state', () => {
    const style = {...STYLE, light: {intensity: 0.4}, sky: {}, layers: [STYLE.layers[2]]};
    expect(getStyleWithGlobalState(style, {kind: 'b'}, createGlobalStateCache())).toBe(style);
  });

  test('gives the state to light and sky, and makes a new object only of the one that reads it', () => {
    const style = {
      ...STYLE,
      light: {position: ['global-state', 'sun'], color: ['global-state', 'color']},
      sky: {'sky-color': ['interpolate', ['linear'], ['zoom'], 0, ['global-state', 'color'], 10, '#000000']}
    };
    const cache = createGlobalStateCache();
    const first = getStyleWithGlobalState(style, {sun: [1, 90, 45]}, cache);
    expect(evaluateStyleLight(first.light, 5)).toMatchObject({
      position: [1, 90, 45],
      color: [0, 0, 255, 1]
    });
    expect(evaluateStyleSky(first.sky, 5)['sky-color']).toEqual([0, 0, 127.5, 1]);
    // The style itself does not read a state.
    expect(evaluateStyleLight(style.light, 5).position).toEqual([1.15, 210, 30]);

    expect(getStyleWithGlobalState(style, {sun: [1, 90, 45], other: 1}, cache)).toBe(first);
    const second = getStyleWithGlobalState(style, {sun: [1, 180, 45]}, cache);
    expect(second.sky).toBe(first.sky);
    expect(evaluateStyleLight(second.light, 5).position).toEqual([1, 180, 45]);
    expect(evaluateStyleLight(first.light, 5).position).toEqual([1, 90, 45]);
  });
});

function getTileLayer(styleDefinition: any): any {
  return getBasemapLayers({idPrefix: 'test', mode: 'map', zoom: 8.1, styleDefinition}).find(
    (layer: any) => layer.id === 'test-tiles'
  );
}

/** Renders one tile of the tile layer, as deck.gl does after an update of its triggers. */
function render(tileLayer: any, state?: any) {
  tileLayer.context = {viewport: {zoom: 8.1, resolution: 0}, device: {type: 'webgl'}};
  tileLayer.internalState = {};
  tileLayer.state = state ?? {
    tileLayers: new Map(),
    tilesetViews: new Map([['default', {isTileVisible: () => true}]]),
    tileset: {
      tiles: [
        {
          id: 'a',
          index: {x: 0, y: 0, z: 8},
          bbox: {west: 0, south: 0, east: 1, north: 1},
          isLoaded: true,
          content: CONTENT
        }
      ]
    }
  };
  tileLayer.state.tileLayers.clear();
  const layers: any[] = getStyleSubLayers(tileLayer.renderLayers());
  return {state: tileLayer.state, layers};
}

/** The sublayer that draws a style layer: its own, or a batch of style layers. */
function findSubLayer(layers: any[], styleLayerId: string): any {
  return layers.find(layer =>
    [JSON.parse(layer.id.replace(/^test-tiles-a-|-circle$/g, ''))].flat().includes(styleLayerId)
  );
}

/** An accessor's value for a feature of a sublayer. */
function getAccessorValue(layer: any, accessor: string, feature: unknown): unknown {
  const value = layer.props[accessor];
  return typeof value === 'function' ? value(feature, {index: 0}) : value;
}

describe('a change of global state in the tiles', () => {
  test('filters the loaded tile features again, and keeps the other sublayers', () => {
    const cache = createGlobalStateCache();
    const first = render(getTileLayer(getStyleWithGlobalState(STYLE, null, cache)));
    const second = render(
      getTileLayer(getStyleWithGlobalState(STYLE, {kind: 'b', color: '#ff0000'}, cache)),
      first.state
    );
    const before = findSubLayer(first.layers, 'building');
    const after = findSubLayer(second.layers, 'building');
    expect(before.props.data.map((feature: any) => feature.id)).toEqual([1]);
    expect(after.props.data.map((feature: any) => feature.id)).toEqual([2]);
    expect(getAccessorValue(before, 'getFillColor', CONTENT[0])).toEqual([0, 0, 255, 255]);
    expect(getAccessorValue(after, 'getFillColor', CONTENT[1])).toEqual([255, 0, 0, 255]);
    // The tile content is the same: it is filtered again, not loaded again.
    expect(second.state.tileset.tiles[0].content).toBe(CONTENT);
    // The roads do not read a changed value, and keep their sublayer.
    expect(findSubLayer(second.layers, 'road-casing')).toBe(
      findSubLayer(first.layers, 'road-casing')
    );
  });

  test('hides a style layer whose visibility reads the state', () => {
    const cache = createGlobalStateCache();
    const shown = render(getTileLayer(getStyleWithGlobalState(STYLE, null, cache)));
    expect(findSubLayer(shown.layers, 'road')).toBeTruthy();
    const hidden = render(getTileLayer(getStyleWithGlobalState(STYLE, {roads: 'none'}, cache)));
    expect(findSubLayer(hidden.layers, 'road')).toBeUndefined();
    expect(findSubLayer(hidden.layers, 'road-casing')).toBeTruthy();
  });
});

describe('BasemapLayer', () => {
  function point(kind: string) {
    return {
      type: 'Feature',
      properties: {layerName: 'place', kind},
      geometry: {type: 'Point', coordinates: [0.5, 0.5]}
    };
  }

  test('reads the global state in the filter of querySourceFeatures', () => {
    const carto = {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']};
    const visibleTiles: QueriedTile[] = [
      {index: {x: 0, y: 0, z: 0}, contentReady: true, content: [point('a'), point('b')]}
    ];
    const query = (globalState: Record<string, unknown> | null) => {
      const layer = new BasemapLayer({id: 'basemap', style: null, globalState} as any);
      layer.initializeState();
      layer.state.resolvedStyle = {
        version: 8,
        state: {kind: {default: 'a'}},
        sources: {carto},
        layers: []
      } as any;
      layer.state.tilesets.set(carto, {visibleTiles} as any);
      return layer
        .querySourceFeatures('carto', {
          sourceLayer: 'place',
          filter: ['==', ['get', 'kind'], ['global-state', 'kind']]
        })
        .map(feature => feature.properties.kind);
    };
    expect(query(null)).toEqual(['a']);
    expect(query({kind: 'b'})).toEqual(['b']);
  });
});

describe('a change of global state without a filter that reads it', () => {
  // Without a filter that reads the global state, the tile features of a style layer are the same
  // array before and after the change: only the update triggers make deck.gl compute the
  // attributes again.
  const point = {
    type: 'Feature',
    id: 4,
    geometry: {type: 'Point', coordinates: [0.5, 0.5]},
    properties: {layerName: 'poi', kind: 'a'}
  };
  const content = [...CONTENT, point];
  const color = ['case', ['has', 'kind'], ['to-color', ['global-state', 'color']], '#000000'];
  const style: any = {
    version: 8,
    state: {color: {default: '#0000ff'}, height: {default: 10}},
    sources: STYLE.sources,
    layers: [
      {id: 'fill', type: 'fill', source: 'tiles', 'source-layer': 'building', paint: {'fill-color': color}},
      {
        id: 'line',
        type: 'line',
        source: 'tiles',
        'source-layer': 'road',
        paint: {
          'line-color': ['case', ['has', 'layerName'], ['to-color', ['global-state', 'color']], '#000000'],
          'line-width': 2
        }
      },
      {id: 'circle', type: 'circle', source: 'tiles', 'source-layer': 'poi', paint: {'circle-color': color}},
      {
        id: 'extrusion',
        type: 'fill-extrusion',
        source: 'tiles',
        'source-layer': 'building',
        paint: {
          'fill-extrusion-color': '#888888',
          'fill-extrusion-height': ['case', ['has', 'kind'], ['global-state', 'height'], 0]
        }
      }
    ]
  };

  function renderWith(globalState: Record<string, unknown> | null, cache: any, state?: any) {
    const tileLayer = getTileLayer(getStyleWithGlobalState(style, globalState, cache));
    const result = render(tileLayer, state);
    if (!state) {
      result.state.tileset.tiles[0].content = content;
      result.state.tileLayers.clear();
      return {state: result.state, layers: getStyleSubLayers(tileLayer.renderLayers())};
    }
    return result;
  }

  test.each([
    ['fill', 'getFillColor', CONTENT[0]],
    ['line', 'getLineColor', CONTENT[2]],
    ['circle', 'getFillColor', point],
    ['extrusion', 'getElevation', CONTENT[0]]
  ])('computes the %s accessor %s again', (styleLayerId, accessor, feature) => {
    const cache = createGlobalStateCache();
    const first = renderWith(null, cache);
    const second = renderWith({color: '#ff0000', height: 20}, cache, first.state);
    const before = findSubLayer(first.layers, styleLayerId);
    const after = findSubLayer(second.layers, styleLayerId);
    expect(after.props.data).toBe(before.props.data);
    expect(getAccessorValue(after, accessor, feature)).not.toEqual(
      getAccessorValue(before, accessor, feature)
    );
    expect(after.props.updateTriggers[accessor]).not.toEqual(
      before.props.updateTriggers[accessor]
    );
    // The same state again keeps the trigger.
    const third = renderWith({color: '#ff0000', height: 20}, cache, second.state);
    expect(findSubLayer(third.layers, styleLayerId).props.updateTriggers[accessor]).toEqual(
      after.props.updateTriggers[accessor]
    );
  });
});

describe('a style layer edited in place', () => {
  test('filters with the edited filter, which reads the global state', () => {
    const style = structuredClone(STYLE);
    const cache = createGlobalStateCache();
    const first = render(getTileLayer(getStyleWithGlobalState(style, null, cache)));
    expect(findSubLayer(first.layers, 'building').props.data.map((f: any) => f.id)).toEqual([1]);
    style.layers[0].filter[0] = '!=';
    const second = render(getTileLayer(getStyleWithGlobalState(style, null, cache)), first.state);
    expect(findSubLayer(second.layers, 'building').props.data.map((f: any) => f.id)).toEqual([2]);
  });

  test('reads the global state in a value that reads it after the edit', () => {
    const style = structuredClone(STYLE);
    const cache = createGlobalStateCache();
    expect(getStyleWithGlobalState(style, {w: 9}, cache).layers[2]).toBe(style.layers[2]);
    style.layers[2].paint['line-width'] = ['global-state', 'w'];
    const casing = getStyleWithGlobalState(style, {w: 9}, cache).layers[2];
    expect(getCompiledStyleProperty(casing, 'line-width')?.evaluate(4)).toBe(9);
  });

  test('takes an edited layout value next to an expression visibility', () => {
    const style = structuredClone(STYLE);
    const cache = createGlobalStateCache();
    getStyleWithGlobalState(style, null, cache);
    style.layers[1].layout['line-cap'] = 'round';
    expect(getStyleWithGlobalState(style, null, cache).layers[1].layout?.['line-cap']).toBe(
      'round'
    );
  });
});

describe('values of the global state', () => {
  test('that JSON writes the same are not the same', () => {
    const style = {
      version: 8,
      sources: STYLE.sources,
      layers: [
        {
          id: 'road',
          type: 'line',
          source: 'tiles',
          'source-layer': 'road',
          paint: {'line-width': ['coalesce', ['global-state', 'w'], 3]}
        }
      ]
    } as any;
    const cache = createGlobalStateCache();
    const width = (globalState: Record<string, unknown> | null) =>
      getCompiledStyleProperty(
        getStyleWithGlobalState(style, globalState, cache).layers[0],
        'line-width'
      )?.evaluate(4);
    expect(width({w: Infinity})).toBe(Infinity);
    expect(width(null)).toBe(3);
    // A value edited in place is read again.
    const list = [1];
    const listStyle = structuredClone(style);
    listStyle.layers[0].paint['line-width'] = ['at', 0, ['global-state', 'list']];
    const listCache = createGlobalStateCache();
    const at = () =>
      getCompiledStyleProperty(
        getStyleWithGlobalState(listStyle, {list}, listCache).layers[0],
        'line-width'
      )?.evaluate(4);
    expect(at()).toBe(1);
    list[0] = 5;
    expect(at()).toBe(5);
  });
});
