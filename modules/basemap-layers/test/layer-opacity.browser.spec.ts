// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {
  _CustomProjectionView as CustomProjectionView,
  Deck,
  _GlobeView as GlobeView,
  MapView,
  type View
} from '@deck.gl/core';
import {CollisionFilterExtension, MaskExtension} from '@deck.gl/extensions';
import {SolidPolygonLayer} from '@deck.gl/layers';
import type {Device, Texture} from '@luma.gl/core';
import {webgl2Adapter} from '@luma.gl/core/webgl';
import {webgpuAdapter} from '@luma.gl/core/webgpu';
import {describe, expect, test} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {createBackendRenderer} from './backend-paint-tests';
import {box} from './fill-style-tests';
import {createDemTile} from './globe-tile-clip-tests';
import {
  createBasemap,
  createLine,
  defineLayerOpacityTests,
  expectDrawnOnce,
  expectNoGapsOnGlobe,
  failOnDeviceErrors,
  type OpacityView,
  type Paint,
  type TestLayer,
  ZOOM
} from './layer-opacity-tests';
import {createStableFrameWait} from './stable-frame';

// The rendering suite runs the tests of `layer-opacity-tests.ts` on WebGPU too.

declare const __TEST_DEVICE__: 'webgl' | 'webgpu';
const deviceType = typeof __TEST_DEVICE__ === 'undefined' ? 'webgl' : __TEST_DEVICE__;
const adapters = [webgl2Adapter, webgpuAdapter];
const options = {deviceType, adapters};

defineLayerOpacityTests(options);

const VIEWS: OpacityView[] = [
  {
    name: 'a pitched and turned map',
    places: [[0, 0]],
    view: () => new MapView({id: 'opacity-pitch'}),
    viewState: {longitude: 0, latitude: 0, zoom: ZOOM, pitch: 50, bearing: 30}
  },
  {
    name: 'world copies',
    places: [
      [179.4, 0],
      [-179.4, 0]
    ],
    view: () => new MapView({id: 'opacity-copies', repeat: true}),
    viewState: {longitude: 180, latitude: 0, zoom: ZOOM}
  },
  {
    name: 'a globe',
    places: [[0, 0]],
    view: () => new GlobeView({id: 'opacity-globe', resolution: 10}),
    viewState: {longitude: 0, latitude: 0, zoom: ZOOM, pitch: 30},
    props: {mode: 'globe'}
  },
  {
    name: 'a projected view',
    places: [[11.25, 48.92]],
    view: () => new CustomProjectionView({id: 'opacity-projected', crs: 'EPSG:32632'}),
    viewState: {center: [11.25, 48.92, 0], zoom: ZOOM}
  }
];

/** A line across a corner of four tiles. */
const LINE = createLine([-0.9, -0.4], [0.9, 0.4]);

const createLineLayer = (paint: Paint, features: any[] = [LINE]): TestLayer => ({
  id: 'line',
  type: 'line',
  features,
  paint: {'line-color': '#000000', 'line-width': 14, ...paint}
});

/** The red channels of the pixels of an image. */
const getRedChannels = ({data}: ImageData) => data.filter((_, index) => index % 4 === 0);

/** The number of pixels with a channel that differs by more than 3. */
function countDifferences({data: a}: ImageData, {data: b}: ImageData): number {
  const pixels = new Set<number>();
  a.forEach((value, index) => {
    if (Math.abs(value - b[index]) > 3) {
      pixels.add(index >> 2);
    }
  });
  return pixels.size;
}

/** For features that overlap nowhere, the opacity of the layer is the opacity of each feature. */
async function expectSameAsLineOpacity(draw: (paint: Paint) => Promise<ImageData>): Promise<void> {
  const empty = await draw({'line-opacity': 0});
  const expected = await draw({'line-opacity': 0.5});
  const actual = await draw({'line-layer-opacity': 0.5});
  const drawn = countDifferences(expected, empty);
  expect(drawn, 'pixels of the line').toBeGreaterThan(300);
  expect(countDifferences(actual, expected)).toBeLessThan(0.005 * drawn);
}

describe('the opacity of a whole layer', () => {
  const render = createBackendRenderer(options);
  failOnDeviceErrors();

  test.each(VIEWS)('draws overlapping features once on $name', async view => {
    await expectDrawnOnce(render, view);
  });

  // Each tile draws its part of the line.
  test.each(VIEWS)('draws one line as `line-opacity` does on $name', ({places, view, viewState, props}) =>
    expectSameAsLineOpacity(paint => {
      const lines = places.map(([x, y]) => createLine([x - 0.9, y - 0.4], [x + 0.9, y + 0.4]));
      return render([createBasemap([createLineLayer(paint, lines)], props)], {
        view: view() as View,
        viewState,
        update: true
      });
    })
  );

  test.each([1, 2])('has no gaps between the tiles of a globe with %d pixels per CSS pixel', pixelRatio =>
    expectNoGapsOnGlobe(render, pixelRatio)
  );

  const MAP = {
    view: new MapView({id: 'opacity-map'}),
    viewState: {longitude: 0, latitude: 0, zoom: ZOOM},
    update: true
  };

  test('keeps a mask of its style layer', () => {
    const extensions = [new MaskExtension()];
    const getStyleLayerProps = ({type}: {type: string}) =>
      type === 'line' ? {extensions, maskId: 'west'} : null;
    return expectSameAsLineOpacity(paint => {
      const mask = new SolidPolygonLayer({
        id: 'west',
        operation: 'mask',
        data: box(-3, -3, 0, 3).geometry.coordinates,
        getPolygon: (ring: any) => ring
      });
      return render([mask, createBasemap([createLineLayer(paint)], {getStyleLayerProps})], MAP);
    });
  });

  test('keeps the collision filter of its style layer', () => {
    // The line that draws last has the lower priority.
    const features = [1, 0].map(priority => ({
      ...LINE,
      properties: {priority, color: priority ? '#ff0000' : '#0000ff'}
    }));
    const extensions = [new CollisionFilterExtension()];
    const getStyleLayerProps = ({type}: {type: string}) =>
      type === 'line'
        ? {
            extensions,
            collisionGroup: 'lines',
            getCollisionPriority: (feature: any) => feature.properties.priority
          }
        : null;
    return expectSameAsLineOpacity(paint => {
      const layer = createLineLayer({'line-color': ['get', 'color'], ...paint}, features);
      return render([createBasemap([layer], {getStyleLayerProps})], MAP);
    });
  });

  test('draws a style layer that does not change the alpha of the map', () => {
    const getStyleLayerProps = ({type}: {type: string}) =>
      type === 'line' ? {parameters: {colorMask: 0b0111}} : null;
    return expectSameAsLineOpacity(paint =>
      render([createBasemap([createLineLayer(paint)], {getStyleLayerProps})], MAP)
    );
  });

  test('takes the opacity at the zoom of each frame', async () => {
    const opacity = ['interpolate', ['linear'], ['zoom'], 5, 0, 6, 1];
    const basemap = createBasemap([createLineLayer({'line-layer-opacity': opacity})]);
    let deck: Deck<any> | undefined;
    // The style does not change, and the sublayers only at each 0.25 zoom.
    for (const [zoom, value] of [
      [5, 255],
      [5.3, 179],
      [5.45, 140],
      [6, 0]
    ]) {
      deck?.setProps({initialViewState: {...MAP.viewState, zoom}});
      const image = await render([basemap], {
        ...MAP,
        inspect: current => {
          deck = current;
        }
      });
      const channels = getRedChannels(image);
      expect(Math.abs(Math.min(...channels) - value), `zoom ${zoom}`).toBeLessThanOrEqual(3);
      const covered = channels.filter(channel => Math.abs(channel - value) <= 3);
      expect(covered.length, `zoom ${zoom}`).toBeGreaterThan(300);
    }
  });

  // At the end: a Deck that had a terrain does not draw the map of a `CollisionFilterExtension`.
  test.each(['map', 'globe'] as const)('draws the tiles once on the terrain of a %s', async mode => {
    const demTile = await createDemTile();
    const layer: TestLayer = {
      id: 'fill',
      type: 'fill',
      features: [box(-70, -70, 70, 70)],
      // The color of a pixel that two tiles draw is darker.
      paint: {'fill-color': '#000000', 'fill-opacity': 0.5, 'fill-layer-opacity': 0.5}
    };
    // A tile of the surface has the size of 16 tiles of the fill.
    const dem = {
      type: 'raster-dem',
      tiles: ['https://dem.test/{z}/{x}/{y}.png'],
      encoding: 'terrarium',
      tileSize: 256,
      maxzoom: 5
    };
    const props = {mode, sources: {dem}, loadOptions: {fetch: async () => new Response(demTile)}};
    const id = 'opacity-terrain';
    // The same Deck draws the map without its terrain too.
    for (const terrain of [{source: 'dem'}, undefined]) {
      const {data} = await render([createBasemap([layer], {...props, terrain})], {
        view: mode === 'map' ? new MapView({id}) : new GlobeView({id, resolution: 10}),
        viewState: {longitude: 22.5, latitude: 41, zoom: 7, pitch: 40, bearing: 30},
        update: true
      });
      let wrongPixels = 0;
      for (let i = 0; i < data.length; i += 4) {
        // Over white: this test is not about the background.
        const value = 255 + (data[i] - 255) * (data[i + 3] / 255);
        wrongPixels += Number(Math.abs(value - 191) > 2);
      }
      if (terrain) {
        expect(wrongPixels, 'with a terrain').toBe(0);
      } else {
        // On a map, a software GPU can miss a pixel between two tiles.
        expect(wrongPixels, 'then without it').toBeLessThan(0.002 * (data.length / 4));
      }
    }
  });
});

/** The size of the deck of the tests below, in pixels. */
const DECK_SIZE = 256;

/** A road across the middle of each tile, over water. */
const fetchTile = async () => [
  {
    type: 'Feature',
    properties: {layerName: 'water'},
    geometry: {type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]]}
  },
  {
    type: 'Feature',
    properties: {layerName: 'road'},
    geometry: {type: 'LineString', coordinates: [[0, 0.5], [1, 0.5]]}
  }
];

/** A basemap of water and roads, with a `line-layer-opacity` of the roads. */
function createRoadBasemap(opacity?: unknown): BasemapLayer {
  return new BasemapLayer({
    id: 'basemap',
    mode: 'map',
    pickable: true,
    fetch: fetchTile,
    style: {
      version: 8,
      sources: {tiles: {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']}},
      layers: [
        {
          id: 'water',
          type: 'fill',
          source: 'tiles',
          'source-layer': 'water',
          paint: {'fill-color': '#ffffff'}
        },
        {
          id: 'road',
          type: 'line',
          source: 'tiles',
          'source-layer': 'road',
          paint: {
            'line-color': '#000000',
            'line-width': 20,
            ...(opacity === undefined ? {} : {'line-layer-opacity': opacity})
          }
        }
      ]
    }
  } as any);
}

/** Opens a deck at zoom 1, whose view at longitude 90 shows only the tile 1-1-1. */
async function withDeck(
  layer: BasemapLayer,
  callback: (context: {
    deck: Deck<any>;
    device: Device;
    /** The red channel of a pixel of the next stable frame. */
    readPixel: (x: number, y: number) => Promise<number>;
  }) => Promise<void>
): Promise<void> {
  const parent = document.createElement('div');
  document.body.append(parent);
  let deck: Deck<any> | undefined;
  let device: Device | undefined;
  const wait = createStableFrameWait({getDeck: () => deck ?? null, width: DECK_SIZE, minLayers: 3});
  try {
    deck = new Deck({
      parent,
      width: DECK_SIZE,
      height: DECK_SIZE,
      useDevicePixels: false,
      deviceProps: {type: deviceType, adapters},
      onDeviceInitialized: created => {
        device = created;
        expect(device.type).toBe(deviceType);
      },
      views: new MapView({id: 'map', repeat: false}),
      initialViewState: {longitude: 90, latitude: -66.5, zoom: 1},
      layers: [layer],
      ...wait.deckProps,
      onError: error => wait.fail(error)
    });
    const readPixel = async (x: number, y: number) => {
      const image = await wait.waitForStableFrame({frames: 4, timeout: 30_000});
      return image.data[(y * DECK_SIZE + x) * 4];
    };
    await readPixel(0, 0);
    await callback({deck, device: device!, readPixel});
  } finally {
    wait.cancel();
    deck?.finalize();
    parent.remove();
  }
}

describe('the layer that draws a style layer as a whole', () => {
  test.each([0.5, 0])('leaves the features pickable with opacity %d', opacity =>
    withDeck(createRoadBasemap(opacity), async ({deck}) => {
      const middle = DECK_SIZE / 2;
      const onRoad = await deck.pickObjectAsync({x: middle, y: middle});
      expect(onRoad?.object?.properties.layerName).toBe('road');
      expect((onRoad as any)?.basemapFeature?.styleLayerId).toBe('road');
      const offRoad = await deck.pickObjectAsync({x: middle, y: middle + 40});
      expect((offRoad as any)?.basemapFeature?.styleLayerId).toBe('water');
    })
  );

  test.skipIf(deviceType === 'webgpu')('draws into a target without an alpha', () =>
    withDeck(createRoadBasemap(0.5), async ({deck, device}) => {
      const framebuffer = device.createFramebuffer({
        width: DECK_SIZE,
        height: DECK_SIZE,
        colorAttachments: ['rgb8unorm-webgl'],
        depthStencilAttachment: 'depth24plus'
      });
      deck.setProps({_framebuffer: framebuffer} as any);
      deck.redraw('test');
      // The one format that WebGL 2 can always read.
      const pixels = device.readPixelsToArrayWebGL(framebuffer, {sourceFormat: 0x1908 /* RGBA */});
      const at = (x: number, y: number) => pixels[(y * DECK_SIZE + x) * 4];
      const middle = DECK_SIZE / 2;
      expect(Math.abs(at(middle, middle) - 128), `${at(middle, middle)}`).toBeLessThanOrEqual(2);
      expect(at(middle, middle + 40)).toBe(255);
      deck.setProps({_framebuffer: null} as any);
      framebuffer.destroy();
    })
  );

  test('follows the style and releases its texture', () =>
    withDeck(createRoadBasemap(), async ({deck, device, readPixel}) => {
      const textures: Texture[] = [];
      const {createTexture} = device;
      device.createTexture = props => {
        const texture = createTexture.call(device, props);
        if (texture.id.includes('layer-opacity')) {
          textures.push(texture);
        }
        return texture;
      };
      const middle = DECK_SIZE / 2;
      expect(await readPixel(middle, middle)).toBe(0);
      expect(textures).toHaveLength(0);
      for (const [opacity, value] of [
        [0.5, 128],
        [0.2, 204],
        [0, 255],
        [0.8, 51]
      ]) {
        deck.setProps({layers: [createRoadBasemap(opacity)]});
        const pixel = await readPixel(middle, middle);
        expect(Math.abs(pixel - value), `opacity ${opacity}: ${pixel}`).toBeLessThanOrEqual(2);
      }
      // Not a new texture for each style or frame.
      expect(textures.length).toBeLessThanOrEqual(2);
      expect(textures.filter(({destroyed}) => !destroyed)).toHaveLength(1);
      deck.setProps({layers: [createRoadBasemap(1)]});
      expect(await readPixel(middle, middle)).toBe(0);
      expect(textures.filter(({destroyed}) => !destroyed)).toHaveLength(0);
    }));
});
