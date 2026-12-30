// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/* eslint-disable import/no-extraneous-dependencies */
import {describe, expect, test, vi} from 'vitest';
import {getStyleSubLayers} from './geometry-layers';
import {PathStyleExtension} from '@deck.gl/extensions';
import {getBasemapLayers} from '../src/index.ts';
import {isSameProps} from '../src/globe-layers';

const SOURCES = {tiles: {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']}};

const CONTENT = [
  {
    type: 'Feature',
    geometry: {
      type: 'Polygon',
      coordinates: [
        [
          [0, 0],
          [1, 0],
          [1, 1],
          [0, 0]
        ]
      ]
    },
    properties: {layerName: 'water'}
  },
  {
    type: 'Feature',
    geometry: {
      type: 'LineString',
      coordinates: [
        [0, 0],
        [1, 1]
      ]
    },
    properties: {layerName: 'road'}
  }
];

const STYLE_LAYERS = [
  {id: 'water', type: 'fill', source: 'tiles', 'source-layer': 'water'},
  // A different cap keeps the two lines in sublayers of their own.
  {
    id: 'road',
    type: 'line',
    source: 'tiles',
    'source-layer': 'road',
    paint: {'line-width': ['interpolate', ['linear'], ['zoom'], 8, 1, 10, 3]}
  },
  {
    id: 'rail',
    type: 'line',
    source: 'tiles',
    'source-layer': 'road',
    layout: {'line-cap': 'round'},
    paint: {'line-width': 2}
  },
  {
    id: 'path',
    type: 'line',
    source: 'tiles',
    'source-layer': 'road',
    paint: {
      'line-width': 2,
      'line-gap-width': ['interpolate', ['linear'], ['zoom'], 8, 1, 10, 3],
      'line-offset': ['interpolate', ['linear'], ['zoom'], 8, 1, 10, 5],
      'line-blur': ['interpolate', ['linear'], ['zoom'], 8, 0, 10, 1]
    }
  }
];

/** The style of each list of layers: a tile can wait only while the style is the same. */
const styles = new WeakMap<any[], any>();

function getStyleDefinition(styleLayers: any[], minzoom?: number): any {
  const sources = {tiles: {...SOURCES.tiles, minzoom}};
  const style = styles.get(styleLayers) ?? {version: 8, sources, layers: styleLayers};
  styles.set(styleLayers, style);
  return style;
}

function getTileLayer(zoom: number, styleLayers: any[], minzoom?: number): any {
  return getBasemapLayers({
    idPrefix: 'test',
    mode: 'map',
    zoom,
    styleDefinition: getStyleDefinition(styleLayers, minzoom)
  }).find((layer: any) => layer.id === 'test-tiles');
}

/**
 * Renders the tile layer's tiles at `zoom`, as deck.gl does after an update that regenerates
 * the tile sublayers: the tile layer is a new instance with the previous one's state.
 */
function renderAt(
  zoom: number,
  state?: any,
  styleLayers: Array<{id: string; type: string; source: string; 'source-layer': string; paint?: Record<string, unknown>; layout?: Record<string, unknown>}> = STYLE_LAYERS,
  minzoom?: number,
  deviceType: 'webgl' | 'webgpu' = 'webgl',
  /** The number of tiles that get new sublayers in a zoom step. By default, all do. */
  newTileCount?: number
) {
  const tileLayer = getTileLayer(zoom, styleLayers, minzoom);
  // The sublayers take the zoom of the style, and not that of the view (see `getBasemapLayers`).
  tileLayer.context = {viewport: {zoom: 5, resolution: 0}, device: {type: deviceType}};
  tileLayer.internalState = {};
  tileLayer.state = state ?? {
    tileLayers: new Map(),
    // One view, which shows both tiles.
    tilesetViews: new Map([['default', {isTileVisible: () => true}]]),
    tileset: {
      tiles: ['a', 'b'].map((id, x) => ({
        id,
        index: {x, y: 0, z: 8},
        bbox: {west: 0, south: 0, east: 1, north: 1},
        isLoaded: true,
        content: CONTENT
      }))
    }
  };
  if (newTileCount !== undefined) {
    let count = newTileCount;
    tileLayer.getZoomStepBudget = () => ({
      begin() {},
      charge() {},
      take: () => count-- > 0,
      onFrameEnd() {}
    });
  }
  // An update of the tile layer's triggers drops every tile's sublayers.
  tileLayer.state.tileLayers.clear();
  const layers: any[] = getStyleSubLayers(tileLayer.renderLayers());
  return {state: tileLayer.state, layers: new Map(layers.map(layer => [layer.id, layer]))};
}

describe('tile sublayers across a zoom step', () => {
  test.each(['webgl', 'webgpu'] as const)('keep their instance when their props do not change on %s', deviceType => {
    const first = renderAt(8.1, undefined, STYLE_LAYERS, undefined, deviceType);
    const second = renderAt(8.3, first.state, STYLE_LAYERS, undefined, deviceType);
    expect([...second.layers.keys()]).toEqual([...first.layers.keys()]);
    for (const [id, layer] of second.layers) {
      expect(layer, id).toBe(first.layers.get(id));
    }
    expect(second.layers.get('test-tiles-a-"road"').props.zoomPaintGeneration.zoom).toBe(8.3);
  });

  // The tiles of a zoom step can wait for a later frame: their covers then show the zoom before the step.
  test('that keep their instance draw the covers of a terrain again', () => {
    const first = renderAt(8.1);
    const getRedraw = (id: string, terrainDrawMode: string) => {
      const [drawingLayer] = first.layers.get(id).getSubLayers();
      drawingLayer.state = {terrainDrawMode};
      return vi.spyOn(drawingLayer, 'setNeedsRedraw');
    };
    const draped = getRedraw('test-tiles-a-"road"', 'drape');
    const raised = getRedraw('test-tiles-b-"road"', 'offset');
    renderAt(8.1, first.state);
    expect(draped).not.toHaveBeenCalled();
    renderAt(8.3, first.state);
    expect(draped).toHaveBeenCalledOnce();
    expect(raised).not.toHaveBeenCalled();
  });

  test.each(['webgl', 'webgpu'] as const)(
    'of a tile that waits take the zoom of the step for their paint on %s',
    deviceType => {
      const first = renderAt(8.1, undefined, STYLE_LAYERS, undefined, deviceType);
      const second = renderAt(8.3, first.state, STYLE_LAYERS, undefined, deviceType, 1);
      expect([...second.state.waitingTiles]).toEqual(['b']);
      const roads = [...second.layers].filter(([id]) => id.includes('"road"'));
      expect(roads).toHaveLength(2);
      for (const [id, {props}] of roads) {
        expect(props.zoomPaintGeneration.zoom, id).toBe(8.3);
      }
    }
  );

  test('of a tile that waits draw the covers of a terrain again once', () => {
    const first = renderAt(8.1);
    const [drawingLayer] = first.layers.get('test-tiles-b-"road"').getSubLayers();
    drawingLayer.state = {terrainDrawMode: 'drape'};
    const redraw = vi.spyOn(drawingLayer, 'setNeedsRedraw');
    const second = renderAt(8.3, first.state, STYLE_LAYERS, undefined, 'webgl', 1);
    expect([...second.state.waitingTiles]).toEqual(['b']);
    expect(redraw).toHaveBeenCalledOnce();
    // The tile does not wait any more, and keeps the layer, which already has the zoom of the step.
    const third = renderAt(8.3, first.state);
    expect(third.state.waitingTiles.size).toBe(0);
    expect(redraw).toHaveBeenCalledOnce();
  });

  test('are new when a zoom-dependent value changes, where it is a prop', () => {
    // A width that also depends on the features is an attribute, for the two steps around the zoom.
    const width = ['interpolate', ['linear'], ['zoom'], 8, ['get', 'width'], 10, 3];
    const styles = STYLE_LAYERS.map(style => style.id === 'road'
      ? {...style, paint: {'line-width': width}}
      : style);
    const first = renderAt(8.1, undefined, styles);
    const second = renderAt(8.3, first.state, styles);
    for (const [id, layer] of second.layers) {
      expect(layer === first.layers.get(id), id).toBe(!id.includes('"road"'));
    }
  });

  test('are new when a style value changes', () => {
    const first = renderAt(8.1);
    const styleLayers = STYLE_LAYERS.map(layer =>
      layer.id === 'water' ? {...layer, paint: {'fill-color': '#ff0000'}} : layer
    );
    const second = renderAt(8.3, first.state, styleLayers);
    expect(second.layers.get('test-tiles-a-"water"')).not.toBe(
      first.layers.get('test-tiles-a-"water"')
    );
    expect(second.layers.get('test-tiles-a-"rail"')).toBe(first.layers.get('test-tiles-a-"rail"'));
  });

  test("record the tile's props", () => {
    const {layers} = renderAt(8.1);
    const second = renderAt(8.3, renderAt(8.2).state);
    for (const layers_ of [layers, second.layers]) {
      for (const layer of layers_.values()) {
        expect(layer.props.tile?.id).toBe(layer.id.split('-')[2]);
      }
    }
  });
});

describe('isSameProps', () => {
  test('compares arrays, plain objects and extensions by value', () => {
    const props = () => ({
      id: 'a',
      getLineColor: [1, 2, 3, 255],
      coordinateOrigin: [1, 2, 0],
      parameters: {depthTest: true},
      updateTriggers: {getLineWidth: [12, 0.5]},
      extensions: [new PathStyleExtension({dash: true})]
    });
    expect(isSameProps(props(), props())).toBe(true);
    expect(isSameProps(props(), {...props(), getLineColor: [1, 2, 3, 254]})).toBe(false);
    expect(isSameProps(props(), {...props(), parameters: {depthTest: false}})).toBe(false);
    expect(isSameProps(props(), {...props(), updateTriggers: {getLineWidth: [12, 0.75]}})).toBe(
      false
    );
    expect(
      isSameProps(props(), {...props(), extensions: [new PathStyleExtension({offset: true})]})
    ).toBe(false);
    const {id: _, ...withoutId} = props();
    expect(isSameProps(props(), withoutId)).toBe(false);
  });

  test('compares data by identity, as deck.gl does', () => {
    const data = [{id: 1}];
    expect(isSameProps({data}, {data})).toBe(true);
    expect(isSameProps({data}, {data: [{id: 1}]})).toBe(false);
  });

  test('accepts new per-feature accessors, not other new functions', () => {
    expect(isSameProps({getLineWidth: () => 1}, {getLineWidth: () => 1})).toBe(true);
    expect(isSameProps({zoomPaint: {getValues: () => 1}}, {zoomPaint: {getValues: () => 1}})).toBe(
      false
    );
    expect(isSameProps({getLineWidth: () => 1}, {getLineWidth: 1})).toBe(false);
    expect(isSameProps({onHover: () => 1}, {onHover: () => 1})).toBe(false);
  });
});

describe('batches on WebGPU', () => {
  const ROAD = STYLE_LAYERS[1];
  const DRIVEN = {
    id: 'driven',
    type: 'line',
    source: 'tiles',
    'source-layer': 'road',
    paint: {'line-width': 2, 'line-color': ['get', 'color']}
  };
  const DASHED = {
    id: 'dashed',
    type: 'line',
    source: 'tiles',
    'source-layer': 'road',
    paint: {'line-width': 2, 'line-dasharray': [2, 2]}
  };

  test.each([
    ['a feature-driven color', DRIVEN],
    ['a dash array', DASHED]
  ])('keep a line with %s out of the batch of a line that follows the zoom', (_, other) => {
    const {layers} = renderAt(8.3, undefined, [ROAD, other], undefined, 'webgpu');
    const road = [...layers.values()].find(layer => layer.id.includes('"road"'));
    expect(road.id, 'The road draws without the other line').not.toContain(`"${other.id}"`);
    expect(road.props.zoomPaint, 'The road takes its width from the zoom paint texture').toBeTruthy();
  });
});
