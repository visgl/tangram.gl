// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {
  _GlobeView as GlobeView,
  _LayersPass as LayersPass,
  type Deck,
  DirectionalLight,
  LightingEffect,
  MapView,
  type PickingInfo
} from '@deck.gl/core';
import {
  CollisionFilterExtension,
  MaskExtension,
  _TerrainExtension as TerrainExtension
} from '@deck.gl/extensions';
import {GeoJsonLayer, ScatterplotLayer, SolidPolygonLayer} from '@deck.gl/layers';
import {afterEach, describe, expect, test, vi} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {
  type BackendPaintTestOptions,
  SIZE,
  createBackendRenderer,
  pixel
} from './backend-paint-tests';
import {createTerrariumTile} from './terrarium-tile';

/**
 * The tests of a `BasemapLayer` that an application hides, shows or gives new event handlers after
 * its first frame, for one GPU backend. The rendering suite runs `defineHiddenBasemapTests` on WebGL
 * and WebGPU. The browser suite of this module runs `defineHiddenBasemapSceneTests` on WebGL: these
 * tests compile the shaders of all layer types, which is slow in a WebGPU software renderer.
 */

const VIEWS: ['map' | 'globe', MapView | GlobeView][] = [
  ['map', new MapView({id: 'hidden-basemap-map'})],
  ['globe', new GlobeView({id: 'hidden-basemap-globe'})]
];
/** One pixel is 360 / 2048 degrees at the center of the view. */
const VIEW_STATE = {longitude: 0, latitude: 0, zoom: 2};
const DEGREES = 360 / 2048;
const toLngLat = ([x, y]: number[]) => [(x - SIZE / 2) * DEGREES, (SIZE / 2 - y) * DEGREES];

const RASTER_COLOR = [200, 120, 250];
const RELIEF_COLOR = [120, 200, 160];
const BACKGROUND_COLOR = [240, 240, 240];

const toFeature = (type: string, coordinates: unknown) => ({
  type: 'Feature',
  id: 1,
  properties: {},
  geometry: {type, coordinates}
});
const createSource = (type: string, coordinates: unknown) => ({
  type: 'geojson',
  data: toFeature(type, coordinates)
});
const createRing = (left: number, top: number, right: number, bottom: number) =>
  [[left, top], [right, top], [right, bottom], [left, bottom], [left, top]].map(toLngLat);

/** A style with a layer of each type that draws from a source, each in its own part of the view. */
const STYLE = {
  version: 8,
  sources: {
    tiles: {type: 'vector', tiles: ['https://tiles.test/{z}/{x}/{y}.mvt']},
    // The southeast quarter of the view.
    images: {type: 'raster', tiles: ['https://images.test/{z}/{x}/{y}.png'], tileSize: 256, bounds: [1, -40, 44, -1]},
    // The southwest quarter of the view.
    dem: {
      type: 'raster-dem',
      tiles: ['https://dem.test/{z}/{x}/{y}.png'],
      encoding: 'terrarium',
      tileSize: 256,
      bounds: [-44, -40, -1, -1]
    },
    line: createSource('LineString', [[8, 58], [54, 58]].map(toLngLat)),
    circle: createSource('Point', toLngLat([24, 28])),
    heatmap: createSource('Point', toLngLat([108, 28])),
    extrusion: createSource('Polygon', [createRing(76, 52, 98, 62)]),
    symbol: createSource('Point', toLngLat([30, 100]))
  },
  layers: [
    {id: 'background', type: 'background', paint: {'background-color': `rgb(${BACKGROUND_COLOR})`}},
    // Without a fade: a raster layer that fades counts as loaded only after it was drawn.
    {id: 'raster', type: 'raster', source: 'images', paint: {'raster-fade-duration': 0}},
    {
      id: 'relief',
      type: 'color-relief',
      source: 'dem',
      paint: {
        'color-relief-color': ['interpolate', ['linear'], ['elevation'], -100, `rgb(${RELIEF_COLOR})`, 100, `rgb(${RELIEF_COLOR})`]
      }
    },
    {id: 'fill', type: 'fill', source: 'tiles', 'source-layer': 'areas', paint: {'fill-color': 'rgb(255, 0, 0)'}},
    {id: 'line', type: 'line', source: 'line', paint: {'line-color': 'rgb(0, 160, 0)', 'line-width': 8}},
    {id: 'circle', type: 'circle', source: 'circle', paint: {'circle-color': 'rgb(0, 0, 255)', 'circle-radius': 10}},
    {id: 'heatmap', type: 'heatmap', source: 'heatmap', paint: {'heatmap-radius': 14, 'heatmap-intensity': 3}},
    {
      id: 'extrusion',
      type: 'fill-extrusion',
      source: 'extrusion',
      paint: {'fill-extrusion-color': 'rgb(255, 160, 0)', 'fill-extrusion-height': 1000}
    },
    {id: 'symbol', type: 'symbol', source: 'symbol', layout: {'text-field': 'HHH', 'text-size': 24}}
  ]
};

/** The place of each style layer of `STYLE` in the view that a pick can find. */
const FEATURES: Record<string, [number, number]> = {
  fill: [85, 28],
  line: [30, 58],
  circle: [24, 28],
  symbol: [30, 100]
};

/** An area in tile coordinates. Of the tiles of the view, only the northeast one shows it. */
const TILE_FEATURE = {
  type: 'Feature',
  id: 1,
  properties: {layerName: 'areas'},
  geometry: {type: 'Polygon', coordinates: [[[0.02, 0.9], [0.06, 0.9], [0.06, 0.96], [0.02, 0.96], [0.02, 0.9]]]}
};

/** The feature of a layer that the application inserts, at a free place of the view. */
const INSERTED_FEATURE = toFeature('Polygon', [createRing(60, 4, 72, 16)]);

/** Props that load the tiles of `STYLE`, and the URLs that they loaded. */
function createTileLoader(): {requests: string[]; props: Record<string, unknown>} {
  const requests: string[] = [];
  const loadTile = async (url: string) => {
    requests.push(url);
    if (!url.startsWith('https://images.test/')) {
      return [TILE_FEATURE];
    }
    const canvas = new OffscreenCanvas(4, 4);
    const context = canvas.getContext('2d')!;
    context.fillStyle = `rgb(${RASTER_COLOR})`;
    context.fillRect(0, 0, 4, 4);
    return canvas.transferToImageBitmap();
  };
  const loadDemTile = async (url: string) => {
    requests.push(url);
    return createTerrariumTile();
  };
  return {requests, props: {fetch: loadTile, loadOptions: {fetch: loadDemTile}}};
}

function countPixels(image: ImageData, isCounted: (color: number[]) => boolean, [left, top, right, bottom] = [0, 0, SIZE, SIZE]) {
  let count = 0;
  for (let y = top; y < bottom; y++) {
    for (let x = left; x < right; x++) {
      count += Number(isCounted(pixel(image, x, y)));
    }
  }
  return count;
}

/** The number of pixels that are not the white page. */
const countDrawnPixels = (image: ImageData) => countPixels(image, color => color.some(value => value < 250));

const countDifferentPixels = (image: ImageData, other: ImageData) => {
  let count = 0;
  for (let index = 0; index < image.data.length; index += 4) {
    count += Number([0, 1, 2].some(channel => image.data[index + channel] !== other.data[index + channel]));
  }
  return count;
};

/** A place and the color of the inserted layer, and of the layers of `STYLE` with one color. */
const COLORS: Record<string, [[number, number], number[]]> = {
  background: [[4, 4], BACKGROUND_COLOR],
  raster: [[120, 120], RASTER_COLOR],
  relief: [[4, 120], RELIEF_COLOR],
  fill: [FEATURES.fill, [255, 0, 0]],
  line: [FEATURES.line, [0, 160, 0]],
  circle: [FEATURES.circle, [0, 0, 255]],
  inserted: [[66, 10], [0, 90, 90]]
};

/** Expects that these layers of `COLORS` draw in their part of the view. */
function expectColors(image: ImageData, ids: string[]): void {
  for (const id of ids) {
    const [[x, y], color] = COLORS[id];
    const difference = Math.max(...pixel(image, x, y).map((value, channel) => Math.abs(value - color[channel])));
    expect(difference, `color of ${id}`).toBeLessThan(6);
  }
}

/** Expects that the inserted layer and each layer of `STYLE` draw in their part of the view. */
function expectAllStyleLayers(image: ImageData): void {
  expectColors(image, Object.keys(COLORS));
  const isNotBackground = (color: number[]) => color.some((value, channel) => Math.abs(value - BACKGROUND_COLOR[channel]) > 30);
  expect(countPixels(image, isNotBackground, [98, 18, 118, 38]), 'heatmap').toBeGreaterThan(50);
  expect(countPixels(image, isNotBackground, [78, 54, 96, 60]), 'extrusion').toBeGreaterThan(50);
  expect(countPixels(image, color => color.every(value => value < 90), [4, 86, 56, 114]), 'symbol').toBeGreaterThan(20);
}

/** Registers the tests that hide and show a basemap with these layers of `STYLE` in each view. */
function defineVisibilityTests(
  render: ReturnType<typeof createBackendRenderer>,
  layers: typeof STYLE.layers,
  expectLayers: (image: ImageData) => void
): void {
  const style = {...STYLE, layers};
  // The tiles regenerate when this function changes.
  const getTranslucentRasterProps = ({id}: {id: string}) => (id === 'raster' ? {opacity: 0.5} : null);
  /** Returns a function that draws the basemap, with a new inserted layer each time. */
  const createBasemapRenderer = (mode: string, view: MapView | GlobeView) => {
    const {requests, props} = createTileLoader();
    const renderBasemap = (visible: boolean, {update = true, isTranslucent = false} = {}) => {
      const inserted = new GeoJsonLayer({
        id: 'inserted',
        data: INSERTED_FEATURE,
        stroked: false,
        getFillColor: [0, 90, 90]
      } as any);
      const basemap = new BasemapLayer({
        id: 'basemap',
        mode,
        style,
        fontFamily: 'sans-serif',
        visible,
        getStyleLayerProps: isTranslucent ? getTranslucentRasterProps : null,
        insertLayers: [{layers: [inserted]}],
        ...props
      } as any);
      return render([basemap], {view, viewState: VIEW_STATE, update});
    };
    return {requests, renderBasemap};
  };

  test.each(VIEWS)('draws nothing with `visible: false`, and then the same tiles again, on a %s', async (mode, view) => {
    const {requests, renderBasemap} = createBasemapRenderer(mode, view);
    const first = await renderBasemap(true, {update: false});
    expectLayers(first);
    const requestCount = requests.length;
    expect(requestCount).toBeGreaterThan(0);
    expect(countDrawnPixels(await renderBasemap(false)), 'pixels of the hidden basemap').toBe(0);
    expect(countDifferentPixels(await renderBasemap(true), first)).toBe(0);
    expect(requests.length, 'number of tile requests').toBe(requestCount);
  });

  test.each(VIEWS)('draws all of a basemap that starts with `visible: false`, on a %s', async (mode, view) => {
    const {requests, renderBasemap} = createBasemapRenderer(mode, view);
    const hidden = await renderBasemap(false, {update: false, isTranslucent: true});
    expect(countDrawnPixels(hidden), 'pixels of the hidden basemap').toBe(0);
    const requestCount = requests.length;
    expect(requestCount).toBeGreaterThan(0);
    // An update of the hidden basemap.
    await renderBasemap(false);
    expectLayers(await renderBasemap(true));
    expect(requests.length, 'number of tile requests').toBe(requestCount);
  });
}

/** Registers the short tests of a hidden basemap for one GPU backend. */
export function defineHiddenBasemapTests(options: BackendPaintTestOptions): void {
  const render = createBackendRenderer(options);

  describe(`${options.deviceType}: a basemap that changes after its first frame`, () => {
    const ids = ['background', 'raster', 'fill'];
    defineVisibilityTests(render, STYLE.layers.filter(({id}) => ids.includes(id)), image => expectColors(image, [...ids, 'inserted']));
  });
}

/** Registers the tests of a hidden basemap with all layer types for one GPU backend. */
export function defineHiddenBasemapSceneTests(options: BackendPaintTestOptions): void {
  const render = createBackendRenderer(options);

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe(`${options.deviceType}: a basemap that changes after its first frame`, () => {
    defineVisibilityTests(render, STYLE.layers, expectAllStyleLayers);

    test.each(VIEWS)('calls its present event handlers on a %s', async (mode, view) => {
      const {props} = createTileLoader();
      let calls: {handlers: string; type: string; info: PickingInfo}[] = [];
      const createBasemap = (handlers: string) => {
        const getHandler = (type: string) => (info: PickingInfo) => {
          calls.push({handlers, type, info});
        };
        return new BasemapLayer({
          id: 'basemap',
          mode,
          style: STYLE,
          fontFamily: 'sans-serif',
          pickable: true,
          onHover: getHandler('hover'),
          onClick: getHandler('click'),
          ...props
        } as any);
      };
      await render([createBasemap('first')], {view, viewState: VIEW_STATE});
      const basemap = createBasemap('second');
      const inspect = async (deck: Deck<any>) => {
        for (const [id, [x, y]] of Object.entries(FEATURES)) {
          calls = [];
          // The handlers of deck.gl's event manager. The next frame picks for `onHover`.
          const event = {offsetCenter: {x, y}, rootElement: (deck as any).getCanvas()};
          (deck as any)._onPointerMove({...event, type: 'pointermove', leftButton: false, rightButton: false});
          await vi.waitFor(() => expect(calls).toHaveLength(1), {timeout: 30_000});
          (deck as any)._onPointerDown({...event, type: 'pointerdown'});
          (deck as any)._onEvent({...event, type: 'click'});
          await vi.waitFor(() => expect(calls).toHaveLength(2), {timeout: 30_000});
          expect(calls.map(({handlers, type}) => `${handlers} ${type}`), id).toEqual(['second hover', 'second click']);
          for (const {info} of calls) {
            expect((info as any).basemapFeature?.styleLayerId).toBe(id);
            expect(info.layer === basemap, `layer of a picked ${id}`).toBe(true);
          }
        }
      };
      await render([basemap], {update: true, inspect});
    });

    test('is in no pass of deck.gl with `visible: false`', async () => {
      const [x, y] = [87, 57];
      const style = {...STYLE, layers: STYLE.layers.filter(({id}) => id === 'extrusion')};
      const collision = {extensions: [new CollisionFilterExtension()], collisionEnabled: true};
      const area = {data: [createRing(0, 0, SIZE, SIZE)], getPolygon: (ring: number[][]) => ring};
      // deck.gl has a mask pass and a terrain pass only for layers with these extensions.
      const other = new ScatterplotLayer({
        id: 'other',
        data: [0],
        getPosition: () => [0, 0],
        extensions: [new MaskExtension(), new TerrainExtension()],
        // deck.gl finds a mask by the id of its top layer.
        maskId: 'basemap',
        shadowEnabled: false
      } as any);
      const view = {view: VIEWS[0][1], viewState: VIEW_STATE};
      const light = new DirectionalLight({direction: [-1, -3, -2], intensity: 1});
      (light as any).shadow = true;
      // Before the basemap, so that its shaders compile one time.
      const setEffects = (effects: LightingEffect[]) => (deck: Deck<any>) => deck.setProps({effects});
      await render([other], {...view, inspect: setEffects([new LightingEffect({light})])});

      // The same objects in each update, so that only `visible` changes.
      const props = {
        id: 'basemap',
        style,
        pickable: true,
        extrusionLighting: 'deck',
        getStyleLayerProps: () => collision,
        insertLayers: [
          {
            layers: [
              new SolidPolygonLayer({id: 'mask', operation: 'mask', ...area} as any),
              new SolidPolygonLayer({id: 'terrain', operation: 'terrain', ...area} as any)
            ]
          }
        ]
      };
      const shouldDrawLayer = vi.spyOn(LayersPass.prototype as any, '_shouldDrawLayer');
      /** Shows or hides the basemap, picks it, and returns the passes that drew one of its layers. */
      const getPasses = async (visible: boolean) => {
        shouldDrawLayer.mockClear();
        const basemap = new BasemapLayer({...props, visible} as any);
        await render([basemap, other], {update: true, inspect: deck => deck.pickObjectAsync({x, y}) as Promise<any>});
        const passes = shouldDrawLayer.mock.calls.flatMap(([layer, context]: any, index) =>
          layer.id !== 'other' && shouldDrawLayer.mock.results[index].value ? [context.renderPass] : []
        );
        return [...new Set(passes)].sort();
      };
      expect(await getPasses(true)).toEqual([
        'collision',
        'mask',
        'picking:query',
        'screen',
        'shadow',
        'terrain-height-map'
      ]);
      expect(await getPasses(false)).toEqual([]);
      // The next test uses the same Deck.
      await render([other], {update: true, inspect: setEffects([])});
    });

    test('draws no terrain of the style with `visible: false`', async () => {
      const loadOptions = {fetch: () => createTerrariumTile(32, column => column * 100)};
      const style = {
        version: 8,
        sources: {
          dem: {type: 'raster-dem', tiles: ['https://dem.test/{z}/{x}/{y}.png'], encoding: 'terrarium', tileSize: 256, maxzoom: 9},
          area: {type: 'geojson', data: toFeature('Polygon', [[[-0.1, -0.1], [0.1, -0.1], [0.1, 0.1], [-0.1, 0.1], [-0.1, -0.1]]])}
        },
        terrain: {source: 'dem'},
        layers: [
          {id: 'background', type: 'background', paint: {'background-color': 'rgb(32, 64, 96)'}},
          {id: 'fill', type: 'fill', source: 'area', paint: {'fill-color': 'rgb(255, 0, 0)'}}
        ]
      };
      const renderBasemap = (visible: boolean, update = true) =>
        render([new BasemapLayer({id: 'basemap', style, loadOptions, visible} as any)], {
          view: VIEWS[0][1],
          viewState: {longitude: 0, latitude: 0, zoom: 9, pitch: 45},
          update
        });
      const first = await renderBasemap(true, false);
      expect(countPixels(first, ([red, green]) => red > 200 && green < 60)).toBeGreaterThan(1000);
      expect(countDrawnPixels(await renderBasemap(false)), 'pixels of the hidden basemap').toBe(0);
      expect(countDifferentPixels(await renderBasemap(true), first)).toBe(0);
    });

    test('gives the places of its labels to another basemap with `visible: false`', async () => {
      // Two labels, one 4 pixels beside the other. The label of the upper basemap comes first.
      const createBasemap = (id: string, x: number, color: string, visible: boolean) =>
        new BasemapLayer({
          id,
          fontFamily: 'sans-serif',
          visible,
          style: {
            version: 8,
            sources: {symbol: createSource('Point', toLngLat([x, 100]))},
            layers: [
              {
                id: 'symbol',
                type: 'symbol',
                source: 'symbol',
                layout: {'text-field': 'HHH', 'text-size': 24},
                paint: {'text-color': color}
              }
            ]
          }
        } as any);
      const renderBasemaps = (isUpperVisible: boolean) =>
        render(
          [
            createBasemap('lower', 34, 'rgb(255, 0, 0)', true),
            createBasemap('upper', 30, 'rgb(0, 0, 255)', isUpperVisible)
          ],
          {view: VIEWS[0][1], viewState: VIEW_STATE, update: true}
        );
      const countLabels = (image: ImageData) => ({
        lower: countPixels(image, ([red, , blue]) => red > 200 && blue < 60) > 20,
        upper: countPixels(image, ([red, , blue]) => blue > 200 && red < 60) > 20
      });
      expect(countLabels(await renderBasemaps(true))).toEqual({lower: false, upper: true});
      expect(countLabels(await renderBasemaps(false))).toEqual({lower: true, upper: false});
    });

    test('hides an inserted layer that moves to a hidden basemap', async () => {
      // The last basemap is hidden. The inserted layer is a new instance with equal props each time.
      const renderBasemaps = (insertedInto: string) => {
        const inserted = new GeoJsonLayer({id: 'inserted', data: INSERTED_FEATURE, getFillColor: [0, 90, 90]} as any);
        const layers = ['first', 'last'].map(
          id =>
            new BasemapLayer({
              id,
              style: {version: 8, sources: {}, layers: []},
              visible: id === 'first',
              insertLayers: id === insertedInto ? [{layers: [inserted]}] : []
            } as any)
        );
        return render(layers, {view: VIEWS[0][1], viewState: VIEW_STATE, update: true});
      };
      expect(countDrawnPixels(await renderBasemaps('first'))).toBeGreaterThan(50);
      expect(countDrawnPixels(await renderBasemaps('last'))).toBe(0);
      expect(countDrawnPixels(await renderBasemaps('first'))).toBeGreaterThan(50);
    });

    test('calls the present event handlers of an inserted layer', async () => {
      const calls: {handlers: string; layer: unknown}[] = [];
      const createInserted = (handlers: string) =>
        new GeoJsonLayer({
          id: 'inserted',
          data: STYLE.sources.circle.data as any,
          pickable: true,
          pointRadiusUnits: 'pixels',
          getPointRadius: 10,
          onHover: (info: PickingInfo) => {
            calls.push({handlers, layer: info.layer});
          }
        });
      const renderInserted = (inserted: GeoJsonLayer, inspect?: (deck: Deck<any>) => Promise<void>) =>
        render(
          [new BasemapLayer({id: 'basemap', style: {...STYLE, sources: {}, layers: []}, insertLayers: [{layers: inserted}]} as any)],
          {view: VIEWS[0][1], viewState: VIEW_STATE, update: true, inspect}
        );
      await renderInserted(createInserted('first'));
      const inserted = createInserted('second');
      await renderInserted(inserted, async deck => {
        const [x, y] = FEATURES.circle;
        const event = {offsetCenter: {x, y}, rootElement: (deck as any).getCanvas()};
        (deck as any)._onPointerMove({...event, type: 'pointermove', leftButton: false, rightButton: false});
        await vi.waitFor(() => expect(calls).toHaveLength(1), {timeout: 30_000});
      });
      expect(calls[0].handlers).toBe('second');
      expect(calls[0].layer === inserted).toBe(true);
    });
  });
}
