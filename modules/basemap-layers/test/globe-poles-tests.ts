// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {_GlobeView as GlobeView} from '@deck.gl/core';
import {describe, expect, test} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {
  type BackendPaintTestOptions,
  createBackendRenderer,
  expectColor,
  pixel,
  SIZE
} from './backend-paint-tests';
import {createTerrariumTile} from './terrarium-tile';

/**
 * The tests of the poles of a globe, for one GPU backend. The browser suite of this module runs them on
 * WebGL, and the rendering suite on WebGL and WebGPU.
 *
 * Web Mercator tiles end at latitude 85.05. The first and the last row of tiles go on to the poles from there.
 */

const WHITE = [255, 255, 255];
/** Red at an opacity of 0.4 on a white page. */
const TRANSLUCENT_RED = [255, 153, 153];
const [RED, GREEN, BLUE] = [[255, 0, 0], [0, 255, 0], [0, 0, 255]];

/** The longitudes of the west and the east sides of two areas. */
const AREAS = [[-60, -10], [30, 70]];
const isInArea = (longitude: number) => AREAS.some(([west, east]) => longitude > west && longitude < east);

/** The Web Mercator tile of level 0 at a longitude and a latitude, as shares of its width and height. */
const getTilePosition = ([longitude, latitude]: number[]) => [
  (longitude + 180) / 360,
  0.5 - Math.asinh(Math.tan((latitude * Math.PI) / 180)) / (2 * Math.PI)
];

/** Registers the tests of the poles of a globe for one GPU backend. */
export function defineGlobePolesTests(options: BackendPaintTestOptions): void {
  const {deviceType} = options;
  const render = createBackendRenderer(options);
  const view = new GlobeView({id: 'poles', resolution: 10});

  /** Draws a style on a white page, and returns the image, the layer and the viewport. */
  async function draw(
    style: {sources?: object; layers: object[]; terrain?: object},
    viewState: {longitude: number; latitude: number; zoom: number},
    {tile, props}: {tile?: () => Promise<Response>; props?: object} = {}
  ) {
    const basemap = new BasemapLayer({
      id: 'basemap',
      mode: 'globe',
      pickable: true,
      loadOptions: {fetch: tile ?? (() => createTerrariumTile())},
      style: {
        version: 8,
        ...style,
        sources: {
          dem: {type: 'raster-dem', tiles: ['https://dem.test/{z}/{x}/{y}.png'], encoding: 'terrarium', maxzoom: 0},
          ...style.sources
        },
        layers: [
          {id: 'background', type: 'background', paint: {'background-color': '#ffffff'}},
          ...style.layers
        ]
      },
      ...props
    } as any);
    const image = await render([basemap], {view, viewState});
    return {image, basemap, viewport: view.makeViewport({viewState, width: SIZE, height: SIZE})!};
  }

  /**
   * Expects the color of `getColor` in each pixel of the globe, except in `limit` pixels at most. The pixels
   * at an edge between two colors, up to 2 pixels from it, are not tested.
   */
  function expectPixels(
    {image, viewport}: Pick<Awaited<ReturnType<typeof draw>>, 'image' | 'viewport'>,
    getColor: (longitude: number, latitude: number) => number[],
    // The cover of a terrain has fewer pixels than the screen: some pixels farther from an edge are blurred.
    limit = SIZE ** 2 * 0.002
  ) {
    const colors = new Map<string, number[]>();
    const getExpected = (x: number, y: number) => {
      const key = `${x}/${y}`;
      const color = colors.get(key) ?? getColor(...(viewport.unproject([x + 0.5, y + 0.5]) as [number, number]));
      colors.set(key, color);
      return color;
    };
    const steps = [-2, -1, 0, 1, 2];
    const wrong: string[] = [];
    let tested = 0;
    for (let y = 2; y < SIZE - 2; y++) {
      for (let x = 2; x < SIZE - 2; x++) {
        const expected = getExpected(x, y);
        if (steps.some(dx => steps.some(dy => getExpected(x + dx, y + dy) !== expected))) continue;
        tested++;
        const actual = pixel(image, x, y);
        if (actual.some((value, channel) => Math.abs(value - expected[channel]) > 3)) {
          wrong.push(`${x}, ${y}: ${actual}`);
        }
      }
    }
    expect(tested).toBeGreaterThan(SIZE ** 2 * 0.7);
    expect(wrong.length, `wrong pixels: ${wrong.slice(0, 5).join('; ')}`).toBeLessThanOrEqual(limit);
  }

  describe.each([['north', 1], ['south', -1]] as const)(`${deviceType}: the %s pole of a globe`, (_name, side) => {
    /** The areas go from latitude 60 to 88. The tiles have no part of them past 85.05. */
    const data = {
      type: 'MultiPolygon',
      coordinates: AREAS.map(([west, east]) => [
        [[west, 60], [east, 60], [east, 88], [west, 88], [west, 60]].map(([x, y]) => [x, side * y])
      ])
    };
    // On a globe, the outline of the fill draws the edge of the world, as in MapLibre GL JS. On a terrain, it
    // would color the pole.
    const getStyle = (hasTerrain: boolean) => ({
      sources: {data: {type: 'geojson', data}},
      layers: [
        {
          id: 'area',
          type: 'fill',
          source: 'data',
          paint: {'fill-color': '#ff0000', 'fill-opacity': 0.4, 'fill-antialias': hasTerrain}
        }
      ],
      ...(hasTerrain && {terrain: {source: 'dem'}})
    });
    const getFillColor = (longitude: number, latitude: number) =>
      isInArea(longitude) && side * latitude > 60 ? TRANSLUCENT_RED : WHITE;
    /** The circle of latitude 85.05 has a radius of 34 pixels here. */
    const WIDE = {longitude: 20, latitude: side * 84, zoom: -1};

    test.each([
      ['on a globe', WIDE, false],
      ['on a terrain', WIDE, true],
      // deck.gl does not select each of the tiles that show here.
      ['in a view that shows nothing else', {longitude: 45, latitude: side * 89, zoom: 1.5}, false]
    ])('a translucent fill goes on to the pole, with one color: %s', async (_case, viewState, hasTerrain) => {
      const result = await draw(getStyle(hasTerrain), viewState);
      expectPixels(result, getFillColor);
      const {basemap, viewport} = result;
      for (const longitude of [50, 10, -40]) {
        const [x, y] = viewport.project([longitude, side * 89]).map(Math.floor);
        const info = await (basemap as any).context.deck.pickObjectAsync({x, y});
        expect(Boolean(info?.object), `a pick at longitude ${longitude}`).toBe(isInArea(longitude));
      }
    });

    test('a tile image goes on to the pole with the pixels of its edge', async () => {
      const image = new OffscreenCanvas(64, 64);
      const context = image.getContext('2d')!;
      // A band along the north and the south edge, which changes its color at longitude 0. The two bands
      // have the colors in another order.
      for (const [color, ...rectangle] of [
        ['#00ff00', 0, 0, 64, 64],
        ['#ff0000', 0, 0, 32, 5],
        ['#0000ff', 32, 0, 32, 5],
        ['#0000ff', 0, 59, 32, 5],
        ['#ff0000', 32, 59, 32, 5]
      ] as [string, number, number, number, number][]) {
        context.fillStyle = color;
        context.fillRect(...rectangle);
      }
      const png = await image.convertToBlob();
      const style = {
        sources: {tiles: {type: 'raster', tiles: ['https://raster.test/{z}/{x}/{y}.png'], tileSize: 256}},
        layers: [
          {
            id: 'image',
            type: 'raster',
            source: 'tiles',
            paint: {'raster-fade-duration': 0, 'raster-resampling': 'nearest'}
          }
        ]
      };
      const result = await draw(style, WIDE, {tile: async () => new Response(png)});
      expectPixels(result, (longitude, latitude) => {
        const [x, y] = getTilePosition([longitude, side * latitude]);
        return y > 5 / 64 ? GREEN : x < 0.5 === side > 0 ? RED : BLUE;
      });
    });

    test('a terrain has no hole at the pole near the ground', async () => {
      const world = [[-180, -90], [180, -90], [180, 90], [-180, 90], [-180, -90]];
      const style = {
        sources: {data: {type: 'geojson', data: {type: 'Polygon', coordinates: [world]}}},
        layers: [{id: 'world', type: 'fill', source: 'data', paint: {'fill-color': '#ff0000'}}],
        terrain: {source: 'dem'}
      };
      expectPixels(await draw(style, {longitude: 20, latitude: side * 90, zoom: 11.9}), () => RED, 0);
    });
  });

  test.each([
    ['on a globe', {}],
    ['on a terrain', {terrain: {source: 'dem'}}]
  ])(`${deviceType}: a poleColor covers the north pole: %s`, async (_name, style) => {
    const world = [[-180, -90], [180, -90], [180, 90], [-180, 90], [-180, -90]];
    const {image, viewport} = await draw(
      {
        ...style,
        sources: {data: {type: 'geojson', data: {type: 'Polygon', coordinates: [world]}}},
        layers: [{id: 'world', type: 'fill', source: 'data', paint: {'fill-color': '#ff0000'}}]
      },
      {longitude: 20, latitude: 84, zoom: -1},
      {props: {poleColor: [0, 0, 255]}}
    );
    for (const [latitude, color] of [[84, RED], [86, BLUE], [90, BLUE]] as const) {
      const [x, y] = viewport.project([20, latitude]).map(Math.floor);
      expectColor(pixel(image, x, y), color);
    }
  });
}
