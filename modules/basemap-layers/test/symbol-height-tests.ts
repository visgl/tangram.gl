// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {
  _CustomProjectionView as CustomProjectionView,
  _GlobeView as GlobeView,
  MapView,
  type View,
  WebMercatorViewport
} from '@deck.gl/core';
import {describe, expect, test} from 'vitest';
import {BasemapLayer, type BasemapLayerProps} from '../src/basemap-layer';
import {SymbolTranslateExtension} from '../src/fill-style-extensions';
import {GlobeHorizonExtension, LabelIconLayer} from '../src/globe-horizon-extension';
import {type BackendPaintTestOptions, createBackendRenderer, SIZE} from './backend-paint-tests';

/**
 * The tests of `symbol-height-offset` and `symbol-height-anchor`, for one GPU backend. The browser
 * suite of this module runs them on WebGL, and the rendering suite on WebGL and WebGPU, without the
 * tests on a terrain.
 */

type ViewCase = {
  name: string;
  /** The point below the symbol, and the center of the view. */
  position: [number, number];
  /** A height, in meters, that moves the symbol by about 30 pixels. */
  height: number;
  view: () => View;
  viewState: Record<string, unknown>;
  props?: Partial<BasemapLayerProps>;
};

const VIEWS: ViewCase[] = [
  {
    name: 'a pitched map',
    position: [0.001, 45.001],
    height: 60,
    view: () => new MapView({id: 'height-map'}),
    viewState: {zoom: 15, pitch: 60, bearing: 30}
  },
  {
    name: 'a pitched globe',
    position: [1, 45],
    height: 80_000,
    view: () => new GlobeView({id: 'height-globe', resolution: 10}),
    viewState: {zoom: 5, pitch: 50, bearing: 30},
    props: {mode: 'globe'}
  },
  {
    name: 'a pitched projected view',
    position: [9.001, 45.001],
    height: 60,
    view: () => new CustomProjectionView({id: 'height-projected', crs: 'EPSG:32632'}),
    viewState: {zoom: 15, pitch: 60, bearing: 30, center: [9.001, 45.001, 0]}
  }
];

const ICON = {'icon-image': 'black', 'icon-allow-overlap': true};
const TEXT = {'text-field': 'X', 'text-size': 24, 'text-allow-overlap': true};

/** The elevation of the ground in the tests with a terrain, in meters. */
const GROUND = 40;

/** A sprite of one black square, and DEM tiles of flat ground at `GROUND` meters. */
async function fetchAsset(url: string | URL | Request): Promise<Response> {
  if (String(url).endsWith('.json')) {
    return Response.json({black: {x: 0, y: 0, width: 16, height: 16, pixelRatio: 1}});
  }
  const isTile = String(url).startsWith('https://dem.test/');
  const size = isTile ? 256 : 16;
  const canvas = new OffscreenCanvas(size, size);
  const context = canvas.getContext('2d')!;
  // Terrarium: elevation = red * 256 + green + blue / 256 - 32768.
  context.fillStyle = isTile ? `rgb(128, ${GROUND}, 0)` : 'black';
  context.fillRect(0, 0, size, size);
  return new Response(await canvas.convertToBlob({type: 'image/png'}));
}

/** A white basemap with one black symbol. */
function createSymbol(
  position: [number, number],
  layout: Record<string, unknown>,
  {
    props,
    hasTerrain = false,
    properties = {},
    paint
  }: {
    props?: Partial<BasemapLayerProps>;
    hasTerrain?: boolean;
    /** The properties of the point. */
    properties?: Record<string, unknown>;
    paint?: Record<string, unknown>;
  } = {}
) {
  return new BasemapLayer({
    id: 'basemap',
    mode: 'map',
    pickable: true,
    fontFamily: 'sans-serif',
    labelFadeDuration: 0,
    loadOptions: {fetch: fetchAsset},
    style: {
      version: 8,
      sprite: 'https://example.com/sprite',
      sources: {
        point: {
          type: 'geojson',
          data: {
            type: 'Feature',
            id: 7,
            properties,
            geometry: {type: 'Point', coordinates: position}
          }
        },
        ...(hasTerrain && {
          dem: {
            type: 'raster-dem',
            tiles: ['https://dem.test/{z}/{x}/{y}.png'],
            encoding: 'terrarium',
            tileSize: 256,
            maxzoom: 14
          }
        })
      },
      ...(hasTerrain && {terrain: {source: 'dem'}}),
      layers: [
        {id: 'background', type: 'background', paint: {'background-color': '#ffffff'}},
        {
          id: 'symbol',
          type: 'symbol',
          source: 'point',
          layout,
          paint: {'text-color': '#000000', ...paint}
        }
      ]
    },
    ...props
  } as BasemapLayerProps);
}

/** The box around the dark pixels, `[x1, y1, x2, y2]`, or null when none are drawn. */
function getBox({data, width, height}: ImageData): number[] | null {
  const box = [Infinity, Infinity, -Infinity, -Infinity];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (data[i] + data[i + 1] + data[i + 2] < 384) {
        box[0] = Math.min(box[0], x);
        box[1] = Math.min(box[1], y);
        box[2] = Math.max(box[2], x + 1);
        box[3] = Math.max(box[3], y + 1);
      }
    }
  }
  return box[0] < Infinity ? box : null;
}

/** The center of `getBox`. */
function getCenter(image: ImageData): [number, number] | null {
  const box = getBox(image);
  return box && [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
}

/** A small globe seen from above longitude 0 on the equator. */
function getGlobeView(orthographic: boolean) {
  return {
    view: new GlobeView({id: 'height-globe', resolution: 10, orthographic} as any),
    viewState: {longitude: 0, latitude: 0, zoom: -1, minZoom: -1}
  };
}

/** The most pixels between the drawn center of an icon and the place of its height. */
const ICON_TOLERANCE = 2;
/** For text: the center of a glyph depends on the font. */
const TEXT_TOLERANCE = 6;

/** Returns a function that draws one symbol, and compares its place with a height above its point. */
function createSymbolCheck(render: ReturnType<typeof createBackendRenderer>) {
  return async function expectSymbolAt(
    height: number,
    {
      layout = {},
      viewCase,
      hasTerrain,
      isPicked = true,
      tolerance = ICON_TOLERANCE,
      layer,
      update
    }: {
      layout?: Record<string, unknown>;
      viewCase: ViewCase;
      hasTerrain?: boolean;
      /** Whether to pick the symbol at its place too. */
      isPicked?: boolean;
      tolerance?: number;
      /** The basemap to draw in place of one with `layout`. */
      layer?: BasemapLayer;
      /** Replaces the basemap of the last frame in the same Deck. */
      update?: boolean;
    }
  ) {
    const {position, view, viewState, props} = viewCase;
    const [longitude, latitude] = position;
    let expected = [0, 0];
    let ground = [0, 0];
    let picked: unknown = null;
    const basemap = layer ?? createSymbol(position, layout, {props, hasTerrain});
    const image = await render([basemap], {
      view: view(),
      viewState: {longitude, latitude, ...viewState},
      update,
      inspect: async deck => {
        const viewport = deck.getViewports()[0];
        expected = viewport.project([...position, height]);
        ground = viewport.project([...position, 0]);
        const [x, y] = expected;
        picked = isPicked && (await deck.pickObjectAsync({x, y, radius: 1}))?.object?.id;
      }
    });
    const center = getCenter(image);
    const message = JSON.stringify({center, expected, ground});
    expect(center, message).not.toBeNull();
    const [x, y] = center!;
    expect(Math.hypot(x - expected[0], y - expected[1]), message).toBeLessThan(tolerance);
    expect(picked, message).toBe(isPicked && 7);
    return Math.hypot(expected[0] - ground[0], expected[1] - ground[1]);
  };
}

/** Registers the `symbol-height-offset` tests for one GPU backend. */
export function defineSymbolHeightTests(options: BackendPaintTestOptions): void {
  const {deviceType} = options;
  const render = createBackendRenderer(options);
  const expectSymbolAt = createSymbolCheck(render);

  /** The center of a symbol on the globe of `getGlobeView`. A test draws in one Deck. */
  async function drawOnGlobe(
    position: [number, number],
    layout: Record<string, unknown>,
    {paint, orthographic = false}: {paint?: Record<string, unknown>; orthographic?: boolean} = {}
  ) {
    const symbol = createSymbol(position, layout, {props: {mode: 'globe'}, paint});
    return getCenter(await render([symbol], {...getGlobeView(orthographic), update: true}));
  }

  describe(`${deviceType}: symbol-height-offset`, () => {
    test.each(
      VIEWS.flatMap(viewCase => [
        {name: `an icon on ${viewCase.name}`, viewCase, layout: ICON},
        {name: `text on ${viewCase.name}`, viewCase, layout: TEXT}
      ])
    )('draws and picks $name at its height', async ({viewCase, layout}) => {
      const {height} = viewCase;
      const raised = {...layout, 'symbol-height-offset': height};
      // A software renderer needs seconds to compile the pipelines that pick text on WebGPU. A test
      // with a terrain picks text.
      const isPicked = deviceType === 'webgl' || layout === ICON;
      const tolerance = layout === ICON ? ICON_TOLERANCE : TEXT_TOLERANCE;
      const options = {layout: raised, viewCase, isPicked, tolerance};
      expect(await expectSymbolAt(height, options)).toBeGreaterThan(20);
    });

    test('draws a symbol below the ground in a view that reaches it', async () => {
      // The symbol is not at the center of the view, so its height moves it on the screen.
      const position: [number, number] = [0.003, 45.002];
      const height = -200;
      const layout = {...ICON, 'symbol-height-offset': height};
      const viewCase = {
        ...VIEWS[0],
        position,
        view: () => new MapView({id: 'height-map', minimumElevation: 2 * height}),
        viewState: {longitude: 0.001, latitude: 45.001, zoom: 15}
      };
      expect(await expectSymbolAt(height, {layout, viewCase})).toBeGreaterThan(5);
    });

    // The equator is an edge between tiles, below the bottom of the screen. The symbol is over the
    // tile on its south side, which has no ground on the screen.
    test.each([
      {name: 'from the style', zoom: 15, height: 100, offset: 100},
      {name: 'from the feature', zoom: 11, height: 1600, offset: ['get', 'height']}
    ])(
      'draws a symbol while the ground below it is under the screen, with a height $name',
      async ({zoom, height, offset}) => {
        const degrees = 2 ** (15 - zoom);
        const position: [number, number] = [0.001, -0.0001 * degrees];
        let bottom = 0;
        const draw = (layout: Record<string, unknown>) =>
          render([createSymbol(position, layout, {properties: {height}})], {
            view: new MapView({id: 'height-map'}),
            viewState: {longitude: 0.001, latitude: 0.0021 * degrees, zoom, pitch: 60},
            inspect: deck => {
              bottom = deck.getViewports()[0].project([...position, 0])[1];
            }
          });
        expect(getCenter(await draw(ICON))).toBeNull();
        expect(bottom).toBeGreaterThan(SIZE + 8);
        expect(getCenter(await draw({...ICON, 'symbol-height-offset': offset}))).not.toBeNull();
      }
    );

    test('draws all of a symbol in the map plane that the near plane goes through', async () => {
      const viewState = {longitude: 0, latitude: 0, zoom: 15, pitch: 60};
      const viewport = new WebMercatorViewport({...viewState, width: SIZE, height: SIZE});
      // In the center of the screen. The near plane is at 1/15 of the distance to the ground there.
      const ground = viewport.projectPosition([0, 0, 0]);
      const [x, y, height] = viewport.unprojectPosition(
        (viewport.cameraPosition as number[]).map(
          (value, axis) => value + (ground[axis] - value) * 0.07
        ) as [number, number, number]
      );
      const symbol = createSymbol([x, y], {
        ...ICON,
        'icon-size': 0.5,
        'icon-rotation-alignment': 'map',
        'symbol-height-offset': height
      });
      const image = await render([symbol], {view: new MapView({id: 'height-map'}), viewState});
      const [, top, , bottom] = getBox(image)!;
      // The south of the icon is in front of the plane, which leaves 5 pixels below the anchor.
      expect(SIZE / 2 - top).toBeGreaterThan(10);
      expect(bottom - SIZE / 2).toBeGreaterThan(14);
    });

    test('shows a raised symbol past the horizon of a globe, until the globe hides it', async () => {
      const draw = (longitude: number, height: number, layout: Record<string, unknown> = {}) =>
        drawOnGlobe([longitude, 0], {...ICON, ...layout, 'symbol-height-offset': height});
      // The horizon is 80 degrees east of the center. At 2,000 km above the surface, a symbol shows
      // for 40 degrees more.
      const height = 2_000_000;
      expect(await draw(100, 0), 'on the ground').toBeNull();
      expect(await draw(100, height), 'past the horizon').not.toBeNull();
      expect(await draw(140, height), 'behind the globe').toBeNull();
      // As in MapLibre GL JS, a flat symbol does not show past the horizon.
      const flat = {'icon-pitch-alignment': 'map'};
      expect(await draw(60, height, flat), 'flat').not.toBeNull();
      expect(await draw(100, height, flat), 'flat past the horizon').toBeNull();
    });

    // The placement hides a symbol too, but not in each frame.
    test.each([
      {name: 'a globe', orthographic: false, horizon: 80},
      {name: 'an orthographic globe', orthographic: true, horizon: 90}
    ])('hides a symbol past the horizon of $name in the shader', async ({orthographic, horizon}) => {
      const draw = async (longitude: number, height: number, translate?: [number, number]) => {
        const icon = new LabelIconLayer({
          id: translate ? 'moved-icon' : 'icon',
          data: [0],
          extensions: [
            new GlobeHorizonExtension(),
            ...(translate ? [new SymbolTranslateExtension()] : [])
          ],
          fillTranslate: translate,
          iconAtlas: {data: new Uint8Array(1024).fill(255), width: 16, height: 16} as any,
          iconMapping: {black: {x: 0, y: 0, width: 16, height: 16, mask: true}},
          getIcon: () => 'black',
          getColor: [0, 0, 0],
          getSize: 16,
          getPosition: [longitude, 0, height],
          parameters: {depthCompare: 'always'}
        });
        return getCenter(await render([icon], {...getGlobeView(orthographic), update: true}));
      };
      // As in MapLibre GL JS, a symbol below the ground shows with the ground above it.
      for (const height of [0, -1_200_000]) {
        expect(await draw(horizon - 1, height), `inside at ${height}`).not.toBeNull();
        expect(await draw(horizon + 1, height), `past at ${height}`).toBeNull();
      }
      // Raised by 2,000 km, a symbol shows for 40 degrees more.
      expect(await draw(horizon + 38, 2_000_000), 'raised').not.toBeNull();
      expect(await draw(horizon + 43, 2_000_000), 'raised and past').toBeNull();
      // 10 pixels are 14 degrees.
      expect(await draw(horizon - 1, 0, [-10, 0]), 'moved to the center').not.toBeNull();
      expect(await draw(horizon - 1, 0, [10, 0]), 'moved over the horizon').toBeNull();
    });

    test('draws a flat symbol on a globe as large as the map at its height', async () => {
      // In the center of an orthographic view, only the size shows a height.
      const getWidth = async (longitude: number, height: number, translate = 0) => {
        const layout = {...ICON, 'icon-pitch-alignment': 'map', 'symbol-height-offset': height};
        const paint = {'icon-translate': [translate, 0]};
        const symbol = createSymbol([longitude, 0], layout, {paint, props: {mode: 'globe'}});
        const box = getBox(await render([symbol], {...getGlobeView(true), update: true}));
        return box && box[2] - box[0];
      };
      const width = await getWidth(0, 0);
      expect(width).toBeGreaterThan(10);
      // The mean radius of the earth: the map is two times as large at this height.
      const ratio = (await getWidth(0, 6_371_009))! / width!;
      expect(ratio).toBeGreaterThan(1.8);
      expect(ratio).toBeLessThan(2.2);
      expect(await getWidth(110, 2_000_000), 'past the horizon').toBeNull();
      // 40 pixels turn the ground by about 45 degrees. The icon keeps its size on the ground.
      const moved = (await getWidth(0, 0, 40))! / width!;
      expect(moved).toBeGreaterThan(0.5);
      expect(moved).toBeLessThan(0.85);
    });

    test('shows a translated symbol on the visible half of an orthographic globe', async () => {
      const paint = {'icon-translate': [1, 0]};
      const draw = (longitude: number) => drawOnGlobe([longitude, 0], ICON, {paint, orthographic: true});
      expect(await draw(85), 'on the visible half').not.toBeNull();
      expect(await draw(95), 'on the other half').toBeNull();
    });
  });
}

/**
 * Registers the tests with a terrain for one GPU backend. They are apart: on the software renderer,
 * the first frame with a terrain is slow on WebGPU.
 */
export function defineSymbolHeightTerrainTests(options: BackendPaintTestOptions): void {
  const {deviceType} = options;
  const render = createBackendRenderer(options);
  const expectSymbolAt = createSymbolCheck(render);

  describe(`${deviceType}: symbol-height-offset on a terrain`, () => {
    test.each([
      {name: 'an icon', symbol: ICON, tolerance: ICON_TOLERANCE},
      {name: 'text', symbol: TEXT, tolerance: TEXT_TOLERANCE}
    ])('measures the height of $name from the terrain or from sea level', async options => {
      const {symbol, tolerance} = options;
      const [viewCase] = VIEWS;
      // The style changes its anchor on the terrain.
      for (const [anchor, height] of [['ground', GROUND + 30], ['absolute', 30]] as const) {
        const layout = {...symbol, 'symbol-height-offset': 30, 'symbol-height-anchor': anchor};
        await expectSymbolAt(height, {layout, viewCase, tolerance, hasTerrain: true, update: true});
      }
    });

    test('draws a symbol below the surface of a terrain that is high enough', async () => {
      const layout = {...ICON, 'symbol-height-offset': -35};
      const getViewCase = (zoom: number) => ({
        ...VIEWS[0],
        viewState: {longitude: 0.0007, latitude: 45.0007, zoom}
      });
      const draw = async (zoom: number, hasTerrain: boolean) => {
        const {position, view, viewState} = getViewCase(zoom);
        const symbol = createSymbol(position, layout, {hasTerrain});
        return getCenter(await render([symbol], {view: view(), viewState}));
      };
      // The view reaches less than 35 meters below sea level.
      expect(await draw(12, false), 'below sea level').toBeNull();
      await expectSymbolAt(GROUND - 35, {layout, viewCase: getViewCase(12), hasTerrain: true});
      // Near the ground, the same symbol is too far behind it. MapLibre GL JS hides it too.
      expect(await draw(15, true), 'far behind the ground').toBeNull();
    });

    test.each(['ground', 'absolute'])(
      'takes a symbol off a terrain that the style had, with the anchor %s',
      async anchor => {
        const [viewCase] = VIEWS;
        const layout = {...ICON, 'symbol-height-offset': 30};
        const onTerrain = createSymbol(viewCase.position, layout, {hasTerrain: true});
        // The sources stay, so deck.gl keeps the layers of the basemap and their state.
        const style = onTerrain.props.style as any;
        const [background, symbol] = style.layers;
        const anchored = {...symbol, layout: {...layout, 'symbol-height-anchor': anchor}};
        const layer = onTerrain.clone({
          style: {...style, terrain: undefined, layers: [background, anchored]}
        });
        await expectSymbolAt(GROUND + 30, {layer: onTerrain, viewCase});
        await expectSymbolAt(30, {layer, viewCase, update: true});
      }
    );
  });
}
