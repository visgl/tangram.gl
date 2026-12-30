// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {MapView, _GlobeView as GlobeView} from '@deck.gl/core';
import {ScatterplotLayer} from '@deck.gl/layers';
import {describe, expect, test} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {
  type BackendPaintTestOptions,
  SIZE,
  createBackendRenderer,
  pixel
} from './backend-paint-tests';
import {createTerrariumTile} from './terrarium-tile';

/**
 * The tests of the circles that a `circle` layer draws on a `terrain`, for one GPU backend. The browser
 * suite of this module runs them on WebGL, and the rendering suite on WebGL and WebGPU.
 *
 * A software renderer needs much time for each terrain tile and for each new Deck. So one tile covers
 * the view, a frame shows more than one circle, and a test draws its frames in one Deck.
 */

export const ZOOM = 9.5;

/** The meters and the degrees of a pixel, near the equator. */
export const METERS_PER_PIXEL = 40075016.7 / 512 / 2 ** ZOOM;
const DEGREES_PER_PIXEL = 360 / 512 / 2 ** ZOOM;

/** The zoom of the DEM. */
export const DEM_ZOOM = 10;

/** The longitude and the latitude of the middle of the view, which is the middle of a DEM tile. */
export const CENTER = 180 / 2 ** DEM_ZOOM;

/** The pixels of a DEM tile, which is 256 pixels wide in the source. */
export const DEM_SIZE = 64;

/** A place in the view, in pixels to the east and to the north of the middle. The camera is in the south. */
export type Place = [east: number, north: number];

export const getCoordinates = ([east, north]: Place) => [
  CENTER + east * DEGREES_PER_PIXEL,
  CENTER + north * DEGREES_PER_PIXEL
];

/** The height of the ground at a place, in pixels. */
export type GetHeight = (...place: Place) => number;

const LEVEL_HEIGHT = 20;

/** The responses to the requests for the tiles of a DEM. */
export function createDemFetch(getHeight: GetHeight) {
  return (url: string) => {
    const [zoom, x, y] = url.match(/\d+/g)!.map(Number);
    const tileDegrees = 360 / 2 ** zoom;
    const getPixels = (tiles: number) => (tiles * tileDegrees - CENTER) / DEGREES_PER_PIXEL;
    return createTerrariumTile(DEM_SIZE, (column, row) => {
      const east = getPixels(x + (column + 0.5) / DEM_SIZE - 2 ** zoom / 2);
      const north = getPixels(2 ** zoom / 2 - y - (row + 0.5) / DEM_SIZE);
      return getHeight(east, north) * METERS_PER_PIXEL;
    });
  };
}

type SceneOptions = {
  /** The circles of each `circle` layer, and its paint. */
  circles: {places: Place[]; paint: Record<string, unknown>}[];
  getHeight?: GetHeight;
  /** The south and the north side of a building across the view, in pixels to the north of the middle. */
  building?: [south: number, north: number];
};

let sceneCount = 0;

/**
 * Circles on a blue ground, with a green building before them in the style. The function that it
 * returns makes the layer. `isOnTop` draws the circles over all that is in front of them.
 */
function createScene({circles, getHeight = () => LEVEL_HEIGHT, building}: SceneOptions) {
  const sources: Record<string, unknown> = {
    dem: {
      type: 'raster-dem',
      tiles: ['https://dem.test/{z}/{x}/{y}.png'],
      encoding: 'terrarium',
      tileSize: 256,
      maxzoom: DEM_ZOOM
    }
  };
  const layers: unknown[] = [
    {id: 'background', type: 'background', paint: {'background-color': 'rgb(32, 64, 96)'}}
  ];
  if (building) {
    const [south, north] = building;
    const ring: Place[] = [
      [-80, south],
      [80, south],
      [80, north],
      [-80, north],
      [-80, south]
    ];
    sources.building = {
      type: 'geojson',
      data: {type: 'Polygon', coordinates: [ring.map(getCoordinates)]}
    };
    layers.push({
      id: 'building',
      type: 'fill-extrusion',
      source: 'building',
      paint: {
        'fill-extrusion-color': 'rgb(0, 160, 0)',
        'fill-extrusion-height': 40 * METERS_PER_PIXEL
      }
    });
  }
  circles.forEach(({places, paint}, index) => {
    const id = `circle-${index}`;
    const data = {type: 'MultiPoint', coordinates: places.map(getCoordinates)};
    sources[id] = {type: 'geojson', data};
    layers.push({id, type: 'circle', source: id, paint});
  });
  const scene = {
    id: `circle-terrain-${sceneCount++}`,
    loadOptions: {fetch: createDemFetch(getHeight)},
    style: {version: 8, sources, terrain: {source: 'dem'}, layers}
  };
  return ({isOnTop = false} = {}) =>
    new BasemapLayer({
      ...scene,
      getStyleLayerProps: (layer: {type: string}) =>
        isOnTop && layer.type === 'circle'
          ? {parameters: {depthCompare: 'always', depthWriteEnabled: false}}
          : null
    } as any);
}

const RED = 'rgb(255, 0, 0)';
const MAGENTA = 'rgb(255, 0, 255)';

/** The number of the red and of the magenta pixels of a frame, in the columns around `x`. */
function countCircles(image: ImageData, x: number, reach: number): {red: number; magenta: number} {
  const counts = {red: 0, magenta: 0};
  for (let row = 0; row < SIZE; row++) {
    for (let column = Math.max(x - reach, 0); column < Math.min(x + reach, SIZE); column++) {
      const [red, green, blue] = pixel(image, column, row);
      if (red > 150 && green < 50) {
        counts[blue < 128 ? 'red' : 'magenta']++;
      }
    }
  }
  return counts;
}

/** The part of a circle that a test must see for a complete circle: a few pixels of the edge can change. */
const COMPLETE = 0.98;

/** Registers the tests of circles on a terrain for one GPU backend. */
export function defineCircleTerrainTests(options: BackendPaintTestOptions): void {
  const {deviceType} = options;
  const render = createBackendRenderer(options);
  const viewState = {longitude: CENTER, latitude: CENTER, zoom: ZOOM, pitch: 40, bearing: 0};
  const map = new MapView({id: 'circle-terrain-map'});
  const globe = new GlobeView({id: 'circle-terrain-globe'});
  const flat = new MapView({id: 'circle-terrain-flat', orthographic: true});

  /** The pixel of a place at the height of level ground. */
  const project = (view: MapView | GlobeView, place: Place) =>
    view
      .makeViewport({width: SIZE, height: SIZE, viewState})!
      .project([...getCoordinates(place), LEVEL_HEIGHT * METERS_PER_PIXEL])
      .map(Math.floor);

  /** Red circles that face the viewer, and magenta circles on the ground. */
  const createCircles = (facing: Place[], onGround: Place[]): SceneOptions['circles'] => [
    {places: facing, paint: {'circle-color': RED, 'circle-radius': 9}},
    {
      places: onGround,
      paint: {'circle-color': MAGENTA, 'circle-radius': 9, 'circle-pitch-alignment': 'map'}
    }
  ];

  // The depth bias of the ground becomes larger with each layer before the basemap. A frame on a globe
  // needs more time, so it has only the larger bias.
  describe.each<[string, MapView | GlobeView, number[]]>([
    ['map', map, [0, 4]],
    ['map without a perspective', flat, [0, 4]],
    ['globe', globe, [4]]
  ])(`${deviceType}: circles on a terrain on a %s`, (_mode, view, layersBefore) => {
    test('are complete on level ground and on slopes', async () => {
      const grounds: [string, number][] = [
        ['on a slope that faces the camera', -36],
        ['on level ground', 0],
        ['on a slope that turns away from the camera', 36]
      ];
      const getHeight: GetHeight = (east, north) =>
        40 - Math.sign(Math.round(east / 36)) * 0.25 * Math.max(-60, Math.min(60, north));
      const getRow = (north: number) => grounds.map(([, east]): Place => [east, north]);
      const circles = createCircles(getRow(14), getRow(-14));
      const createBasemap = createScene({circles, getHeight});
      const onTop = await render([createBasemap({isOnTop: true})], {view, viewState});
      for (const count of layersBefore) {
        const ids = Array.from({length: count}, (_, index) => `empty-${index}`);
        const empty = ids.map(id => new ScatterplotLayer({id, data: []}));
        const image = await render([...empty, createBasemap()], {update: true});
        for (const [ground, east] of grounds) {
          const [x] = project(view, [east, 0]);
          const complete = countCircles(onTop, x, 20);
          expect(complete.red, `pixels on top, facing the viewer ${ground}`).toBeGreaterThan(200);
          expect(complete.magenta, `pixels on top, flat ${ground}`).toBeGreaterThan(100);
          const drawn = countCircles(image, x, 20);
          const place = `${ground}, after ${count} layers`;
          const [redPart, magentaPart] = [
            drawn.red / complete.red,
            drawn.magenta / complete.magenta
          ];
          expect(redPart, `part of a circle that faces the viewer ${place}`).toBeGreaterThan(
            COMPLETE
          );
          expect(magentaPart, `part of a flat circle ${place}`).toBeGreaterThan(COMPLETE);
        }
      }
    });

    test('are not visible behind a mountain', async () => {
      const circles = createCircles([[-20, 0]], [[20, 0]]);
      const level = await render([createScene({circles, getHeight: () => 10})()], {view, viewState});
      const complete = countCircles(level, SIZE / 2, SIZE / 2);
      expect(complete.red, 'pixels without the mountain, facing the viewer').toBeGreaterThan(200);
      expect(complete.magenta, 'pixels without the mountain, flat').toBeGreaterThan(100);
      const getHeight: GetHeight = (_east, north) => Math.max(10, 80 - 2 * Math.abs(north + 40));
      const image = await render([createScene({circles, getHeight})()], {update: true});
      expect(countCircles(image, SIZE / 2, SIZE / 2)).toEqual({red: 0, magenta: 0});
    });

    test('move by their circle-translate', async () => {
      const circles = createCircles([[-45, 0]], [[15, 0]]).map(({places, paint}) => ({
        places,
        paint: {...paint, 'circle-translate': [30, 0]}
      }));
      const image = await render([createScene({circles})()], {view, viewState});
      const [oldRed, newRed, oldMagenta, newMagenta] = [-45, -15, 15, 45].map(east =>
        countCircles(image, project(view, [east, 0])[0], 12)
      );
      expect([oldRed, oldMagenta], 'pixels at the old places').toEqual([
        {red: 0, magenta: 0},
        {red: 0, magenta: 0}
      ]);
      expect(newRed.red, 'pixels at the new place, facing the viewer').toBeGreaterThan(200);
      expect(newMagenta.magenta, 'pixels at the new place, flat').toBeGreaterThan(100);
    });
  });

  test.each<[string, MapView | GlobeView]>([
    ['map', map],
    ['globe', globe]
  ])(`${deviceType}: circles on a terrain on a %s draw over a building before them`, async (_mode, view) => {
    // Behind the building, and in front of it.
    const circles = createCircles([[-30, 14], [40, -12]], [[4, 14]]);
    const createBasemap = createScene({circles, building: [0, 4]});
    const onTop = await render([createBasemap({isOnTop: true})], {view, viewState});
    const image = await render([createBasemap()], {update: true});
    const [complete, drawn] = [onTop, image].map(frame => countCircles(frame, SIZE / 2, SIZE / 2));
    expect(complete.red, 'pixels on top, facing the viewer').toBeGreaterThan(400);
    expect(complete.magenta, 'pixels on top, flat').toBeGreaterThan(100);
    expect(drawn.red / complete.red, 'part of the circles that face the viewer').toBeGreaterThan(COMPLETE);
    expect(drawn.magenta / complete.magenta, 'part of the flat circle').toBeGreaterThan(COMPLETE);
  });

  test(`${deviceType}: a circle nearer than the near plane of a map is not visible`, async () => {
    const above = {...viewState, pitch: 0};
    const viewport = map.makeViewport({width: SIZE, height: SIZE, viewState: above})!;
    // The distance of the camera from sea level, in pixels.
    const cameraHeight = viewport.cameraPosition[2] * viewport.scale;
    const circles = createCircles([[0, 0]], []);
    const [far, near] = [0.5, 0.96].map(part =>
      createScene({circles, getHeight: () => part * cameraHeight})
    );
    const middle = await render([far()], {view: map, viewState: above});
    const count = countCircles(middle, SIZE / 2, SIZE / 2).red;
    expect(count, 'pixels at half of the height').toBeGreaterThan(200);
    // The near plane is at 1 / 15 of the distance from the camera to sea level.
    const close = await render([near()], {update: true});
    expect(countCircles(close, SIZE / 2, SIZE / 2).red, 'pixels close to the camera').toBe(0);
  });
}
