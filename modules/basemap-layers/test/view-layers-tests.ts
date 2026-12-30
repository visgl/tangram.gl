// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {_GlobeView as GlobeView, MapView} from '@deck.gl/core';
import {describe, expect, test} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {type BackendPaintTestOptions, SIZE, createBackendRenderer, pixel} from './backend-paint-tests';

// Two views of a deck with different zooms, side by side, and one basemap for each view: the form
// that the API reference shows for views with different zooms.

const WIDTH = SIZE / 2;
const PLACE = {longitude: 10.02, latitude: 10.03};
const FAR = {...PLACE, zoom: 4};
const NEAR = {...PLACE, zoom: 12};
const POINT = {type: 'Point', coordinates: [10.02, 10.03]};
const LINE = {type: 'LineString', coordinates: [[-60, 10.03], [80, 10.03]]};
const POLYGON = {type: 'Polygon', coordinates: [[[-60, -50], [80, -50], [80, 60], [-60, 60], [-60, -50]]]};
const TILE_URL = 'https://tiles.example.com/{z}/{x}/{y}.png';

const SPRITE_URL = 'https://sprites.example.com/sprite';

const byZoom = (far: unknown, near: unknown) => ['interpolate', ['linear'], ['zoom'], 4, far, 12, near];

/** The style layers of a type: one below zoom 8 and one from it, with different paint. */
type RangeTest = {
  type: string;
  geometry?: object;
  /** The paint and the layout, for the color and the opacity of the zoom range. */
  getLayer: (color: unknown, opacity: number) => Record<string, any>;
};
const RANGES = [
  {id: 'far', maxzoom: 8, color: byZoom('#ff0000', '#ffff00'), opacity: 0.9},
  {id: 'near', minzoom: 8, color: byZoom('#00ff00', '#0000ff'), opacity: 0.6}
];
const TYPES: RangeTest[] = [
  {type: 'background', getLayer: color => ({paint: {'background-color': color}})},
  {type: 'raster', getLayer: (_, opacity) => ({
    paint: {'raster-opacity': byZoom(opacity, opacity - 0.2), 'raster-fade-duration': 0}
  })},
  {type: 'fill', geometry: POLYGON, getLayer: color => ({paint: {'fill-color': color}})},
  {type: 'line', geometry: LINE, getLayer: color => ({
    paint: {'line-color': color, 'line-width': byZoom(8, 24)}
  })},
  {type: 'circle', geometry: POINT, getLayer: color => ({
    paint: {'circle-color': color, 'circle-radius': byZoom(8, 20)}
  })},
  // The labels of the two basemaps are at the same place.
  {type: 'symbol', geometry: POINT, getLayer: color => ({
    paint: {'text-color': color},
    layout: {'text-field': 'HH', 'text-size': byZoom(16, 28)}
  })}
];
/** Without it, a globe draws a dark background of its own. */
const WHITE = {id: 'white', type: 'background', paint: {'background-color': '#ffffff'}};

/** Registers the tests of one basemap for each view, for one GPU backend. */
export function defineViewLayersTests(options: BackendPaintTestOptions): void {
  const render = createBackendRenderer(options);

  /** A sprite with a striped image, or a tile whose color shows its zoom level. */
  const load = async (url: string) => {
    if (url.endsWith('.json')) {
      return Response.json({stripes: {x: 0, y: 0, width: 8, height: 8, pixelRatio: 1}});
    }
    const canvas = new OffscreenCanvas(8, 8);
    const context = canvas.getContext('2d')!;
    const isSprite = url.startsWith(SPRITE_URL);
    context.fillStyle = isSprite ? '#ff0000' : `rgb(${Number(url.split('/').at(-3)) * 15}, 40, 120)`;
    context.fillRect(0, 0, 8, 8);
    if (isSprite) {
      context.fillStyle = '#0000ff';
      context.fillRect(0, 0, 4, 8);
    }
    return new Response(await canvas.convertToBlob(), {headers: {'Content-Type': 'image/png'}});
  };

  /** Compares each view of a deck, with a basemap of its own, with this view alone in a deck. */
  async function expectAsAlone(
    views: any[],
    style: object,
    states: object[],
    previousStates: object[] | null
  ): Promise<void> {
    const getViewStates = (indices: number[], from: object[]) =>
      Object.fromEntries(indices.map(index => [views[index].id, from[index]]));
    const renderViews = (indices: number[], from?: object[] | null) =>
      render(
        indices.map(
          index =>
            new BasemapLayer({
              id: `basemap-${views[index].id}`,
              style,
              fontFamily: 'sans-serif',
              loadOptions: {fetch: load}
            } as any)
        ),
        {
          view: indices.map(index => views[index]) as any,
          viewState: getViewStates(indices, states),
          previousViewStates: from ? [getViewStates(indices, from)] : [],
          layerFilter: ({layer: {id}, viewport}) => id === `basemap-${viewport.id}`
        }
      );
    const alone = [await renderViews([0]), await renderViews([1])];
    const both = await renderViews([0, 1], previousStates);
    alone.forEach((image, index) => {
      let drawn = 0;
      let different = 0;
      for (let y = 0; y < SIZE; y++) {
        for (let x = index * WIDTH; x < (index + 1) * WIDTH; x++) {
          const expected = pixel(image, x, y);
          drawn += Number(expected.some(value => value < 250));
          different += Number(pixel(both, x, y).some((value, channel) => value !== expected[channel]));
        }
      }
      expect(drawn, `pixels drawn in the view ${views[index].id} alone`).toBeGreaterThan(20);
      expect.soft(different, `pixels of the view ${views[index].id} that differ from it alone`).toBe(0);
    });
  }

  describe.each([
    ['two maps', MapView, [FAR, NEAR], null],
    ['two maps, the near one first', MapView, [NEAR, FAR], null],
    ['a map and a globe', GlobeView, [NEAR, FAR], null],
    ['a map and a near globe', GlobeView, [FAR, NEAR], null],
    ['the first map moves', MapView, [NEAR, FAR], [FAR, FAR]],
    ['the second map moves', MapView, [FAR, NEAR], [FAR, FAR]],
    ['the globe moves', GlobeView, [FAR, NEAR], [FAR, FAR]]
  ])(`${options.deviceType}: one basemap for each view, %s`, (_, SecondView: any, states, previousStates) => {
    const views = [
      new MapView({id: 'first', width: WIDTH, repeat: false}),
      new SecondView({id: 'second', x: WIDTH, width: WIDTH, ...(SecondView === GlobeView ? {resolution: 36} : {})})
    ];

    test.each(TYPES)('$type', async ({type, geometry, getLayer}) => {
      const source = geometry
        ? {type: 'geojson', data: geometry}
        : {type: 'raster', tiles: [TILE_URL], tileSize: 256};
      const style = {
        version: 8,
        sources: type === 'background' ? {} : {data: source},
        layers: [
          WHITE,
          ...RANGES.map(({color, opacity, ...range}) => ({
            ...range,
            ...getLayer(color, opacity),
            type,
            ...(type === 'background' ? {} : {source: 'data'})
          }))
        ]
      };
      await expectAsAlone(views, style, states, previousStates);
    });
  });

  // Layers that keep a result for the bearing or the center of the view. The first map stays.
  describe(`${options.deviceType}: one basemap for each view, the second map changes`, () => {
    const views = [
      new MapView({id: 'first', width: WIDTH, repeat: false}),
      new MapView({id: 'second', x: WIDTH, width: WIDTH, repeat: false})
    ];
    const lines = {
      type: 'geojson',
      data: {type: 'LineString', coordinates: [[10, 10.03], [10.04, 10.03]]}
    };
    const points = {
      type: 'geojson',
      data: {
        type: 'FeatureCollection',
        features: [['#ff0000', 10.031], ['#0000ff', 10.029]].map(([color, latitude]) => ({
          type: 'Feature',
          properties: {color},
          geometry: {type: 'Point', coordinates: [10.02, latitude]}
        }))
      }
    };
    test.each([
      ['its bearing, with labels along a line', lines, {
        type: 'symbol',
        source: 'data',
        layout: {'symbol-placement': 'line-center', 'text-field': 'AV', 'text-size': 20}
      }, {bearing: 180}],
      ['its bearing, with an icon along a line', lines, {
        type: 'symbol',
        source: 'data',
        layout: {'symbol-placement': 'line-center', 'icon-image': 'stripes', 'icon-size': 2, 'icon-keep-upright': true}
      }, {bearing: 180}],
      ['its bearing, with symbols in the order of their places', points, {
        type: 'symbol',
        source: 'data',
        layout: {
          'text-field': 'HH',
          'text-size': 28,
          'text-allow-overlap': true,
          'symbol-z-order': 'viewport-y'
        },
        paint: {'text-color': ['get', 'color']}
      }, {bearing: 180}],
      ['its center, with a pattern of the background', lines, {
        type: 'background',
        paint: {'background-pattern': 'stripes'}
      }, {longitude: 40}]
    ])('%s', async (_, data, layer, change) => {
      const style = {
        version: 8,
        sprite: SPRITE_URL,
        sources: {data},
        layers: [WHITE, {id: 'layer', ...layer}]
      };
      await expectAsAlone(views, style, [NEAR, {...NEAR, ...change}], [NEAR, NEAR]);
    });
  });
}
