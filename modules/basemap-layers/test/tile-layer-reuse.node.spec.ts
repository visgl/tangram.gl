// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/* eslint-disable import/no-extraneous-dependencies */
import {describe, expect, test} from 'vitest';
import {MapView} from '@deck.gl/core';
import {PathStyleExtension} from '@deck.gl/extensions';
import {getBasemapLayers} from '../src/index.ts';
import {isSameProps} from '../src/globe-layers';
import {getZoomPaintOffset, ZOOM_PAINT_LINE_COLOR_ROW} from '../src/zoom-paint-extension';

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
    paint: {'line-width': 2, 'line-gap-width': 1}
  }
];

function getTileLayer(zoom: number, styleLayers: any[], minzoom?: number): any {
  const sources = {tiles: {...SOURCES.tiles, minzoom}};
  return getBasemapLayers({
    idPrefix: 'test',
    mode: 'map',
    zoom,
    styleDefinition: {version: 8, sources, layers: styleLayers} as any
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
  mapView = false
) {
  const tileLayer = getTileLayer(zoom, styleLayers, minzoom);
  tileLayer.context = {viewport: {zoom, resolution: 0}, device: {type: deviceType},
    ...(mapView ? {deck: {getViews: () => [new MapView({repeat: false})]}} : {})};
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
  if (mapView) tileLayer.state.projectionMode = 1;
  // An update of the tile layer's triggers drops every tile's sublayers.
  tileLayer.state.tileLayers.clear();
  const layers: any[] = tileLayer.renderLayers();
  return {state: tileLayer.state, layers: new Map(layers.map(layer => [layer.id, layer]))};
}

describe('tile sublayers across a zoom step', () => {
  test('solid MapView line groups match by their last style and keep the current paint and rows', () => {
    const line = STYLE_LAYERS[1];
    const styles = [
      {...line, id: 'first', paint: {'line-color': '#ff0000'}},
      {...line, id: 'middle', minzoom: 8.2, paint: {'line-color': '#00ff00'}},
      {...line, id: 'last', paint: {'line-color': '#0000ff'}}
    ];
    const first = renderAt(8.1, undefined, styles, undefined, 'webgl', true);
    const before = first.state.tileLayers.get('a')[0];
    const second = renderAt(8.3, first.state, styles, undefined, 'webgl', true);
    const after = second.state.tileLayers.get('a')[0];
    expect(after.id).toBe(before.id);
    expect(second.state.tileLayers.get('b')[0].id).not.toBe(after.id);
    expect(before.props.styleLayerIds).toEqual(['first', 'last']);
    expect(after.props.styleLayerIds).toEqual(['first', 'middle', 'last']);
    expect(after.props.data).toEqual([CONTENT[1], CONTENT[1], CONTENT[1]]);
    expect(after.props.data).not.toBe(before.props.data);
    expect([...after.props.styleLayerParts]).toEqual([0, 1, 2]);
    const rgbaAt = (layer: typeof after, zoom: number, part: number) => {
      const offset = getZoomPaintOffset(ZOOM_PAINT_LINE_COLOR_ROW, part);
      return [...layer.props.zoomPaint.getValues(zoom).slice(offset, offset + 4)];
    };
    expect(rgbaAt(before, 8.1, 1)).toEqual([0, 0, 1, 1]);
    expect(rgbaAt(after, 8.3, 1)).toEqual([0, 1, 0, 1]);
    expect(rgbaAt(after, 8.3, 2)).toEqual([0, 0, 1, 1]);

    const dashed = styles.map(style => style.id === 'middle'
      ? {...style, paint: {...style.paint, 'line-dasharray': [2, 1]}} : style);
    const third = renderAt(8.3, second.state, dashed, undefined, 'webgl', true);
    const rail = third.state.tileLayers.get('a')[0];
    expect(rail.id).not.toBe(after.id);
    expect(rail.props.styleLayerIds).toEqual(['first', 'middle', 'last']);
    expect(rail.props.getDashArray(CONTENT[1], {index: 1, data: rail.props.data})).toEqual([6, -1]);
  });

  test.each(['webgl', 'webgpu'] as const)('keep their instance when their props do not change on %s', deviceType => {
    const first = renderAt(8.1, undefined, STYLE_LAYERS, undefined, deviceType);
    const second = renderAt(8.3, first.state, STYLE_LAYERS, undefined, deviceType);
    expect([...second.layers.keys()]).toEqual([...first.layers.keys()]);
    for (const [id, layer] of second.layers) {
      expect(layer, id).toBe(first.layers.get(id));
    }
    expect(second.layers.get('test-tiles-a-"road"').props.zoomPaintGeneration.zoom).toBe(8.3);
  });

  test('are new when a zoom-dependent value changes, where it is a prop', () => {
    // Offset lines evaluate width into attributes because it also sets the offset geometry.
    const styles = STYLE_LAYERS.map(style => style.id === 'road'
      ? {...style, paint: {...style.paint, 'line-offset': 2}}
      : style);
    const first = renderAt(8.1, undefined, styles);
    const second = renderAt(8.3, first.state, styles);
    for (const [id, layer] of second.layers) {
      // Only the zoom-dependent road width changes from 8 to 8.25.
      expect(layer === first.layers.get(id), id).toBe(!id.includes('"road"'));
    }
  });

  test('keep both sides of a line with a gap', () => {
    const first = renderAt(8.1);
    const second = renderAt(8.3, first.state);
    const gapIds = [...second.layers.keys()].filter(id => id.endsWith('-gap'));
    expect(gapIds).toEqual(['test-tiles-a-"path"-gap', 'test-tiles-b-"path"-gap']);
    for (const id of gapIds) {
      expect(second.layers.get(id)).toBe(first.layers.get(id));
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
