// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/* eslint-disable import/no-extraneous-dependencies */
import {afterEach, describe, expect, test} from 'vitest';
import {_GlobeViewport as GlobeViewport, LayerManager, WebMercatorViewport, type Viewport} from '@deck.gl/core';
import {NullDevice} from '@luma.gl/core/test-utils';
import {BasemapLayer} from '../src/basemap-layer';
import {isCircleSubLayer} from '../src/circle-layer';

/** Tiles of 512 pixels: the corner of four tiles is in the middle of the view. */
const SIZE = 1024;
const TILE_SIZE = 512;
const VIEW = {width: SIZE, height: SIZE, longitude: 0, latitude: 0, zoom: 5};
const VIEWPORT = new WebMercatorViewport(VIEW);

/** A point at a pixel of the view. */
function pointAt(pixel: number[], size: number) {
  return {
    type: 'Feature',
    properties: {size},
    geometry: {type: 'Point', coordinates: VIEWPORT.unproject(pixel)}
  };
}

/** One point in the middle of each of the four tiles. The point of the first tile has the size 30. */
const POINTS = [
  pointAt([256, 256], 30),
  pointAt([768, 256], 10),
  pointAt([256, 768], 10),
  pointAt([768, 768], 10)
];

let manager: LayerManager | null = null;

afterEach(() => {
  manager?.setLayers([]);
  manager?.finalize();
  manager = null;
});

/** The circle sublayers of the tiles in the view, by the column and row of their tile. */
async function getCircleLayers(
  paint: Record<string, unknown>,
  {
    viewport = VIEWPORT,
    features = POINTS,
    layerProps = {}
  }: {viewport?: Viewport; features?: object[]; layerProps?: Record<string, unknown>} = {}
) {
  manager = new LayerManager(new NullDevice({}), {viewport});
  manager.setLayers([
    new BasemapLayer({
      id: 'basemap',
      pickable: true,
      style: {
        version: 8,
        sources: {points: {type: 'geojson', data: {type: 'FeatureCollection', features}}},
        layers: [{id: 'circles', type: 'circle', source: 'points', paint}]
      },
      getStyleLayerProps: () => layerProps
    } as any)
  ]);
  for (let i = 0; i < 20; i++) {
    await new Promise(resolve => setTimeout(resolve, 0));
    while (manager.needsUpdate()) {
      manager.updateLayers();
    }
  }
  return new Map(
    manager
      .getLayers()
      .filter(isCircleSubLayer)
      .map(layer => {
        const {x, y} = (layer.props as any).tile.index;
        return [`${x - 15},${y - 15}`, layer] as const;
      })
  );
}

/** A size of 12 pixels at zoom 5, and of 24 at zoom 6. */
const ZOOM_SIZE = ['interpolate', ['linear'], ['zoom'], 5, 12, 6, 24];

describe('the reach of the circles of a tile', () => {
  test.each([
    {name: 'a constant size', paint: {'circle-radius': 12}, reach: 12},
    {name: 'a stroke', paint: {'circle-radius': 12, 'circle-stroke-width': 4}, reach: 16},
    {name: 'the size of the features', paint: {'circle-radius': ['get', 'size']}, reach: 30},
    {name: 'a size that changes with the zoom', paint: {'circle-radius': ZOOM_SIZE, 'circle-stroke-width': 4}, reach: 16},
    {
      // At the end of the zoom step, 5.25.
      name: 'the size of the features and the zoom',
      paint: {'circle-radius': ['interpolate', ['linear'], ['zoom'], 5, ['get', 'size'], 6, 130]},
      reach: 55
    },
    {name: 'a translation', paint: {'circle-radius': 12, 'circle-translate': [30, 40]}, reach: 62},
    {
      name: 'the scales of the application',
      paint: {'circle-radius': 12, 'circle-stroke-width': 4},
      layerProps: {radiusScale: 2, lineWidthScale: 3},
      // The stroke of 12 pixels has its middle at 28 pixels, the radius to the middle of the stroke in the style.
      reach: 34
    },
    {
      name: 'the scales of the application and a size that changes with the zoom',
      paint: {'circle-radius': ZOOM_SIZE, 'circle-stroke-width': 4},
      layerProps: {radiusScale: 2, lineWidthScale: 3},
      reach: 34
    },
    {
      name: 'a pixel offset of the application',
      paint: {'circle-radius': 12},
      layerProps: {getPixelOffset: [-30, 40]},
      reach: 62
    }
  ])('has $name', async ({paint, layerProps, reach}) => {
    const layer = (await getCircleLayers(paint, {layerProps})).get('0,0')!;
    expect(layer.getReach(VIEWPORT)).toBeCloseTo(reach, 4);
  });

  test('has the size of the zoom of the view', async () => {
    const layer = (await getCircleLayers({'circle-radius': ZOOM_SIZE, 'circle-stroke-width': 4})).get('0,0')!;
    // The same sublayer draws until zoom 5.25.
    const viewport = new WebMercatorViewport({...VIEW, zoom: 5.125});
    expect(layer.getReach(viewport)).toBeCloseTo(17.5, 4);
  });

  test('has the longest way of a translation on a globe', async () => {
    const layer = (await getCircleLayers({'circle-radius': 12, 'circle-translate': [30, 40]})).get('0,0')!;
    // A translation has the length of a Web Mercator map. A pixel of the view is half as long at latitude 60.
    const viewport = new GlobeViewport({...VIEW, latitude: 60});
    expect(layer.getReach(viewport)).toBeCloseTo(112, 4);
  });

  test('is not known for a size that is not in pixels', async () => {
    const layer = (await getCircleLayers({'circle-radius': 12})).get('0,0')!;
    expect((layer.clone({radiusUnits: 'meters'}) as typeof layer).getReach(VIEWPORT)).toBe(Infinity);
  });
});

describe('a pick of circles', () => {
  test.each([
    {name: 'in the middle of a tile', pixel: [256, 256], tiles: ['0,0']},
    {name: 'outside the reach of the next tile', pixel: [TILE_SIZE - 15, 256], tiles: ['0,0']},
    {name: 'in the reach of the next tile', pixel: [TILE_SIZE - 8, 256], tiles: ['0,0', '1,0']},
    // The circles of the first tile reach 30 pixels over its edge.
    {name: 'in the reach of a larger circle', pixel: [TILE_SIZE + 25, 256], tiles: ['0,0', '1,0']},
    {name: 'at a corner', pixel: [TILE_SIZE - 1, TILE_SIZE - 1], tiles: ['0,0', '0,1', '1,0', '1,1']}
  ])('$name reads only the tiles that can reach the pixel', async ({pixel, tiles}) => {
    const layers = await getCircleLayers({'circle-radius': ['get', 'size']});
    expect([...layers.keys()].sort()).toEqual(['0,0', '0,1', '1,0', '1,1']);
    const context = {
      viewport: VIEWPORT,
      isPicking: true,
      renderPass: 'picking:query',
      cullRect: {x: pixel[0], y: pixel[1], width: 1, height: 1}
    };
    const read = [...layers].filter(([, layer]) => (layer.parent as any).filterSubLayer({...context, layer}));
    expect(read.map(([tile]) => tile).sort()).toEqual(tiles);
  });
});

describe('a picked circle at a vertex', () => {
  test.each([
    {name: 'a map', viewport: VIEWPORT},
    {name: 'a globe', viewport: new GlobeViewport(VIEW)}
  ])('gives the feature of its tile, on $name', async ({viewport}) => {
    const coordinates = [[1, 1], [9, 10], [10, 2]];
    const features = [{type: 'Feature', id: 7, properties: {}, geometry: {type: 'LineString', coordinates}}];
    const layer = (await getCircleLayers({'circle-radius': 12}, {viewport, features})).get('1,0')!;
    const rows = layer.props.data as any[];
    expect(rows).toHaveLength(3);
    const {object} = (layer.parent as any).getPickingInfo({
      info: {picked: true, index: 0, object: rows[0]},
      mode: 'hover',
      sourceLayer: layer
    });
    expect(object.id).toBe(7);
    // The rows have the position of their circle. On a globe, their feature has more vertices.
    expect(object).not.toHaveProperty('position');
    expect(Object.getOwnPropertySymbols(object)).toEqual([]);
    expect(object.geometry.coordinates).toHaveLength(3);
    coordinates.flat().forEach((value, index) => {
      expect(object.geometry.coordinates.flat()[index]).toBeCloseTo(value, 2);
    });
  });
});
