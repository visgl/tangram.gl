// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {
  Deck,
  MapView,
  OrthographicView,
  type DeckProps,
  type Effect,
  type Layer,
  type View
} from '@deck.gl/core';
import type {Adapter} from '@luma.gl/core';
import {afterAll, afterEach, describe, expect, test, vi} from 'vitest';
import {CollisionFilterExtension, DataFilterExtension} from '@deck.gl/extensions';
import {SolidPolygonLayer} from '@deck.gl/layers';
import {BasemapLayer} from '../src/basemap-layer';
import {ZoomPaintContext} from '../src/globe-layers';
import {getBasemapLayers} from '../src/index';
import {
  DEFAULT_FILL_EXTRUSION_LIGHT,
  getFillExtrusionLightDirection
} from '../src/fill-extrusion-lighting-extension';
import type {SpriteAtlas} from '../src/sprite';

/**
 * Paint properties drawn by the shader extensions of this module, for one GPU backend. The
 * rendering suite runs them on WebGL and on WebGPU, so that both backends draw MapLibre GL JS's
 * formulas.
 */
export type BackendPaintTestOptions = {
  /** The backend the frames are drawn on. */
  deviceType: 'webgl' | 'webgpu';
  /** The luma.gl adapters deck.gl can create that backend with. */
  adapters: Adapter[];
  /** Keeps the last frame of a test, a PNG data URL, for inspection. */
  saveFrame?: (name: string, image: string) => Promise<void>;
};

// The software GPU of the test lanes draws these frames slowly, WebGPU most of all, and some tests
// draw several.
vi.setConfig({testTimeout: 300000});

/** The canvas size, in pixels. */
export const SIZE = 128;

/** A canvas filled with one color per column. */
export function createImage(columns: number[][]): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = columns.length;
  canvas.height = 1;
  const context = canvas.getContext('2d')!;
  columns.forEach(([r, g, b], x) => {
    context.fillStyle = `rgb(${r}, ${g}, ${b})`;
    context.fillRect(x, 0, 1, 1);
  });
  return canvas;
}

/** The props that a tile layer passes to each tile's sublayers. */
const TILE_PROPS = {
  pickable: false,
  visible: true,
  opacity: 1,
  modelMatrix: null,
  coordinateSystem: 'default',
  coordinateOrigin: [0, 0, 0],
  extensions: [],
  highlightedObjectIndex: -1,
  highlightColor: [0, 0, 128, 128],
  wrapLongitude: false
};

/**
 * The sublayers that a vector style layer draws for one tile of `features`. Their positions are longitudes and
 * latitudes, if `tileProps` does not have the coordinates of a tile.
 */
export function vectorTile(
  styleLayer: Record<string, unknown>,
  features: unknown[],
  deviceType: 'webgl' | 'webgpu',
  zoom = 5,
  mode: 'map' | 'globe' = 'map',
  spriteAtlases?: SpriteAtlas[],
  tileProps: Record<string, unknown> = {}
): any[] {
  const layers = getBasemapLayers({
    idPrefix: 'test',
    mode,
    zoom,
    spriteAtlases,
    styleDefinition: {
      version: 8,
      sources: {tiles: {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']}},
      layers: [{id: 'style', source: 'tiles', ...styleLayer}]
    } as any
  });
  const vectorLayer: any = layers.find(layer => layer.id === 'test-tiles');
  vectorLayer.context = {device: {type: deviceType}};
  return vectorLayer.props.renderSubLayers({
    ...TILE_PROPS,
    id: 'test-tiles-tile',
    data: features,
    tile: {index: {x: 0, y: 0, z: 5}},
    ...tileProps
  });
}

/** The bitmap layer that a raster style layer draws for one tile covering the whole canvas. */
export function rasterTile(
  paint: Record<string, unknown>,
  image: HTMLCanvasElement,
  deviceType: 'webgl' | 'webgpu'
) {
  const layers = getBasemapLayers({
    idPrefix: 'test',
    mode: 'map',
    zoom: 5,
    styleDefinition: {
      version: 8,
      sources: {raster: {type: 'raster', tiles: ['https://tiles.example.com/{z}/{x}/{y}.png']}},
      layers: [{id: 'imagery', type: 'raster', source: 'raster', paint}]
    } as any
  });
  const rasterLayer: any = layers.find(layer => layer.id === 'test-imagery');
  const half = SIZE / 2;
  // As in `TileLayer.renderLayers`, the tile receives the layer's props and its sublayer props.
  // Without features, no tile has an anisotropic filter, which a test on one flat tile does not need.
  rasterLayer.context = {device: {type: deviceType, features: new Set()}};
  return rasterLayer.props.renderSubLayers({
    ...rasterLayer.props,
    ...rasterLayer.getSubLayerProps({id: 'tile'}),
    id: 'test-imagery-tile',
    data: image,
    tile: {index: {x: 0, y: 0, z: 5}, bbox: {west: -half, south: -half, east: half, north: half}}
  });
}

/** A polygon that covers the whole canvas, in the view's units. */
export function fullCanvasPolygon(color: number[], id = 'background') {
  const half = SIZE / 2;
  return new SolidPolygonLayer({
    id,
    data: [
      [
        [-half, -half],
        [half, -half],
        [half, half],
        [-half, half]
      ]
    ],
    getPolygon: (d: any) => d,
    getFillColor: color as [number, number, number]
  });
}

export function pixel(image: ImageData, x: number, y: number): number[] {
  const i = (y * image.width + x) * 4;
  return [image.data[i], image.data[i + 1], image.data[i + 2]];
}

export function expectColor(actual: number[], expected: number[], tolerance = 2) {
  for (let i = 0; i < 3; i++) {
    expect(
      Math.abs(actual[i] - expected[i]),
      `channel ${i} of [${actual}] against [${expected.map(Math.round)}]`
    ).toBeLessThanOrEqual(tolerance);
  }
}

type RasterPaint = {
  opacity?: number;
  brightnessMin?: number;
  brightnessMax?: number;
  saturation?: number;
  contrast?: number;
  hueRotate?: number;
};

/**
 * An independent port of MapLibre GL JS's raster program and fragment shader: the color it draws
 * for an opaque texel of `color` (0-255), composited on a gray `background` (0-255).
 */
export function referenceRasterColor(
  color: number[],
  paint: RasterPaint,
  background = 255
): number[] {
  const {opacity = 1, brightnessMin = 0, brightnessMax = 1} = paint;
  const {saturation = 0, contrast = 0, hueRotate = 0} = paint;
  const angle = (hueRotate * Math.PI) / 180;
  const s = Math.sin(angle);
  const c = Math.cos(angle);
  const w = [(2 * c + 1) / 3, (-Math.sqrt(3) * s - c + 1) / 3, (Math.sqrt(3) * s - c + 1) / 3];
  const saturationFactor = saturation > 0 ? 1 - 1 / (1.001 - saturation) : -saturation;
  const contrastFactor = contrast > 0 ? 1 / (1 - contrast) : 1 + contrast;

  const [r, g, b] = color.map(value => value / 255);
  const dot = (x: number, y: number, z: number) => r * x + g * y + b * z;
  let rgb = [dot(w[0], w[1], w[2]), dot(w[2], w[0], w[1]), dot(w[1], w[2], w[0])];
  const average = (r + g + b) / 3;
  rgb = rgb.map(value => value + (average - value) * saturationFactor);
  rgb = rgb.map(value => (value - 0.5) * contrastFactor + 0.5);
  rgb = rgb.map(value => brightnessMin + (brightnessMax - brightnessMin) * value);
  // Premultiplied output, clamped by the framebuffer, then blended over the background.
  return rgb.map(
    value => Math.min(Math.max(value * opacity, 0), 1) * 255 + background * (1 - opacity)
  );
}

const RASTER_PROPERTY_NAMES: Record<keyof RasterPaint, string> = {
  opacity: 'raster-opacity',
  brightnessMin: 'raster-brightness-min',
  brightnessMax: 'raster-brightness-max',
  saturation: 'raster-saturation',
  contrast: 'raster-contrast',
  hueRotate: 'raster-hue-rotate'
};

/** The color of the raster test image. */
const RASTER_COLOR = [200, 80, 40];

/** The view and view state a frame is drawn with: an orthographic view of the origin by default. */
export type RenderView = {
  /** With more than one view, `viewState` has the state of each view by its id. */
  view?: View | View[];
  viewState?: Record<string, unknown>;
  /** The view states to load and draw first, one after another. Their tiles stay in the tilesets. */
  previousViewStates?: Record<string, unknown>[];
  /** The device pixels per CSS pixel: 1 by default. */
  pixelRatio?: number;
  /** Whether a layer is ready for the last frame. By default, it is when it is loaded. */
  isLayerReady?: (layer: Layer) => boolean;
  /** Replaces the layers of the last frame in the same Deck, with its view, view state and effects. */
  update?: boolean;
  /** For example a light with shadows. */
  effects?: Effect[];
  /** Selects the views in which the Deck draws a layer. */
  layerFilter?: DeckProps['layerFilter'];
  /** Reads the Deck of the stable frame, for example to pick. */
  inspect?: (deck: Deck<any>) => void | Promise<void>;
};

/** The state that the clean-up of one backend paint test reads. */
export type BackendTestResult = {
  /** The errors that deck.gl and the GPU device reported while the test drew. */
  errors: string[];
  /** The last frame that the test drew, a PNG data URL, or null. */
  frame: string | null;
  /** The name that the frame is kept under. */
  name: string;
  /** Keeps the frame for inspection. */
  saveFrame?: (name: string, image: string) => Promise<void>;
  /** Releases the layers of the test, or its Deck. */
  release: () => void;
};

/**
 * Ends one backend paint test: keeps its last frame, releases what it has drawn, and then fails
 * if there were errors. A failed save does not skip the release, and it does not hide the error
 * assertion.
 */
export async function finishBackendTest({
  errors,
  frame,
  name,
  saveFrame,
  release
}: BackendTestResult): Promise<void> {
  let saveError: unknown = null;
  try {
    if (frame && saveFrame) {
      await saveFrame(name, frame);
    }
  } catch (error) {
    saveError = error;
  } finally {
    release();
  }
  expect(errors).toEqual([]);
  if (saveError) {
    throw saveError;
  }
}

/**
 * Returns a function that draws layers on the backend of `options`, and registers the clean-up
 * of each test: the last frame is kept, and an error of deck.gl or of the GPU device fails the test.
 *
 * One Deck draws the frames of all tests. A new Deck compiles its shaders again, and the software
 * GPU of the test lanes needs some seconds for them, for a terrain more than ten. On WebGPU, its
 * device has only the vertex attributes and the locations between the shader stages that WebGPU
 * guarantees, so a layer that needs more fails here too.
 */
export function createBackendRenderer({deviceType, adapters, saveFrame}: BackendPaintTestOptions) {
  let deck: Deck<any> | null = null;
  let canvas: HTMLCanvasElement | null = null;
  let frames = 0;
  let capture: ((image: string) => void) | null = null;
  let lastFrame: string | null = null;
  let errors: string[] = [];
  /** Whether the current test has drawn a frame, which `update` can change. */
  let hasDrawn = false;

  const release = () => {
    deck?.finalize();
    deck = null;
    canvas?.remove();
    canvas = null;
  };

  /**
   * Releases the layers of the Deck now: `setProps` does it at the next frame, and deck.gl then
   * gives the state of a layer to a new layer with its id.
   */
  const releaseLayers = () => (deck as any)?.layerManager?.setLayers([]);

  /** Keeps an error of the current test one time. A draw that fails has the same error in each frame. */
  const addError = (message: string) => {
    if (!errors.includes(message)) {
      errors.push(message);
    }
  };

  afterEach(async ({task}) => {
    const frame = lastFrame;
    const frameErrors = errors;
    lastFrame = null;
    errors = [];
    hasDrawn = false;
    // A test that failed can leave its Deck in a state that other tests do not expect.
    const isFailed = task.result?.state === 'fail' || frameErrors.length > 0;
    await finishBackendTest({
      errors: frameErrors,
      frame,
      name: expect.getState().currentTestName ?? 'basemap-paint',
      saveFrame,
      release: isFailed ? release : releaseLayers
    });
  });
  afterAll(release);

  const wait = (milliseconds: number) => new Promise(resolve => setTimeout(resolve, milliseconds));

  /** Waits until the layers of `current` are ready and drawn, and returns the frame. */
  async function getStableFrame(
    current: Deck<any>,
    isLayerReady: (layer: Layer) => boolean = layer => layer.isLoaded
  ): Promise<ImageData> {
    const start = performance.now();
    const isSettled = () => {
      const drawn = ((current as any).layerManager?.getLayers() ?? []) as Layer[];
      const pipelines = drawn.flatMap(layer => layer.getModels().map(model => model.pipeline));
      for (const pipeline of pipelines.filter(candidate => candidate?.isErrored)) {
        addError(`Pipeline ${pipeline.id} failed`);
      }
      return (
        frames > 0 &&
        drawn.length > 0 &&
        drawn.every(isLayerReady) &&
        // WebGL links a pipeline when it is first drawn, and does not report it as pending.
        (deviceType === 'webgl' || pipelines.every(pipeline => !pipeline?.isPending))
      );
    };
    const captureFrame = () =>
      new Promise<string>(resolve => {
        capture = resolve;
        current.redraw('capture');
      });
    let image = '';
    for (;;) {
      if (performance.now() - start > 120000) {
        throw new Error('Timed out rendering');
      }
      await wait(50);
      if (!isSettled()) {
        continue;
      }
      const first = await captureFrame();
      await wait(100);
      image = await captureFrame();
      if (image === first) {
        break;
      }
    }
    lastFrame = image;
    const bitmap = await createImageBitmap(await (await fetch(image)).blob());
    const copy = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = copy.getContext('2d')!;
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, copy.width, copy.height);
    context.drawImage(bitmap, 0, 0);
    bitmap.close();
    return context.getImageData(0, 0, copy.width, copy.height);
  }

  function createDeck(props: Partial<DeckProps<any>>): Deck<any> {
    const target = document.createElement('canvas');
    target.style.cssText = `position: absolute; left: 0; top: 0; width: ${SIZE}px; height: ${SIZE}px;`;
    document.body.append(target);
    canvas = target;
    capture = null;
    return new Deck<any>({
      ...props,
      canvas: target,
      width: SIZE,
      height: SIZE,
      deviceProps: {
        type: deviceType,
        adapters,
        webgl: {preserveDrawingBuffer: true},
        requiredLimits: {maxVertexAttributes: 16, maxInterStageShaderVariables: 16},
        // WebGPU reports a draw that it does not accept only here. The frame then misses this draw.
        onError: ({message}: Error) => addError(message)
      } as any,
      onDeviceInitialized: device => expect(device.type).toBe(deviceType),
      onError: error => addError(String(error?.message ?? error)),
      onAfterRender: () => {
        frames++;
        if (capture) {
          const resolve = capture;
          capture = null;
          resolve(target.toDataURL('image/png'));
        }
      }
    });
  }

  /**
   * Renders layers on a white page and returns the first stable frame after they load and, on
   * WebGPU, after their pipelines compile. The layers of an earlier call are released, or with
   * `update` replaced, as an application changes its layers.
   */
  return async function render(
    layers: unknown[],
    {
      view = new OrthographicView({id: 'flat'}),
      viewState = {target: [0, 0, 0], zoom: 0},
      previousViewStates = [],
      pixelRatio = 1,
      isLayerReady,
      update = false,
      effects = [],
      layerFilter = null,
      inspect
    }: RenderView = {}
  ): Promise<ImageData> {
    const props: Partial<DeckProps<any>> = {layers: layers as any};
    if (!update || !hasDrawn) {
      releaseLayers();
      props.views = view;
      props.initialViewState = (previousViewStates[0] ?? viewState) as any;
      props.effects = effects;
      props.layerFilter = layerFilter;
      props.useDevicePixels = pixelRatio;
    }
    hasDrawn = true;
    frames = 0;
    if (deck) {
      deck.setProps(props);
    } else {
      deck = createDeck(props);
    }
    for (const nextViewState of update ? [] : [...previousViewStates, viewState].slice(1)) {
      await getStableFrame(deck);
      frames = 0;
      deck.setProps({initialViewState: nextViewState as any});
    }
    const image = await getStableFrame(deck, isLayerReady);
    await inspect?.(deck);
    return image;
  };
}

/** Registers the paint tests for one GPU backend. */
export function defineBackendPaintTests(options: BackendPaintTestOptions): void {
  const {deviceType} = options;
  const render = createBackendRenderer(options);

  const center = (image: ImageData) => pixel(image, SIZE / 2, SIZE / 2);

  describe(`${deviceType}: line images`, () => {
    async function drawLine(paint: Record<string, unknown>) {
      const feature = {
        type: 'Feature',
        properties: {geojsonvt_clip_start: 0, geojsonvt_clip_end: 1},
        geometry: {type: 'LineString', coordinates: [[-1, 0], [1, 0]]}
      };
      const sprite = new OffscreenCanvas(8, 8);
      const context = sprite.getContext('2d')!;
      context.fillStyle = 'red';
      context.fillRect(0, 0, 8, 4);
      context.fillStyle = 'lime';
      context.fillRect(0, 4, 8, 4);
      const image = await createImageBitmap(sprite);
      const layers = getBasemapLayers({
        idPrefix: 'test',
        mode: 'map',
        zoom: 6,
        spriteAtlases: [{
          id: 'default',
          image,
          mapping: {stripe: {x: 0, y: 0, width: 8, height: 8, mask: false, pixelRatio: 1}}
        }],
        styleDefinition: {
          version: 8,
          sources: {route: {type: 'geojson', data: feature, lineMetrics: true}},
          layers: [{id: 'route', type: 'line', source: 'route', paint: {'line-width': 12, ...paint}}]
        } as any
      });
      const route: any = layers.find(layer => layer.id === 'test-route');
      route.context = {device: {type: deviceType}};
      const paths = route.props.renderSubLayers({
        ...TILE_PROPS,
        id: 'test-route-tile',
        data: [feature],
        tile: {index: {x: 32, y: 32, z: 6}}
      });
      try {
        return await render(paths, {
          view: new MapView({id: 'map'}),
          viewState: {longitude: 0, latitude: 0, zoom: 6}
        });
      } finally {
        image.close();
      }
    }

    test('samples the gradient along the line', async () => {
      const image = await drawLine({
        'line-gradient': ['interpolate', ['linear'], ['line-progress'], 0, 'red', 1, 'blue']
      });
      expectColor(center(image), [127, 0, 128]);
      expect(pixel(image, 16, 64)[0]).toBeGreaterThan(180);
      expect(pixel(image, 112, 64)[2]).toBeGreaterThan(180);
    });

    test('draws the line pattern from the sprite atlas', async () => {
      const image = await drawLine({'line-pattern': 'stripe'});
      // The image spans the stroke and half a device pixel on each side.
      expectColor(pixel(image, 64, 59), [0, 255, 0]);
      expectColor(center(image), [225, 30, 0]);
      expectColor(pixel(image, 64, 68), [255, 0, 0]);
    });
  });

  describe(`${deviceType}: paint within a style zoom step`, () => {
    test('interpolates line width between the endpoints', async () => {
      const style = {
        version: 8 as const,
        sources: {tiles: {type: 'vector' as const, tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']}},
        layers: [
          {id: 'background', type: 'background' as const, paint: {'background-color': '#ffffff'}},
          {
            id: 'line',
            type: 'line' as const,
            source: 'tiles',
            'source-layer': 'lines',
            paint: {'line-color': '#000000', 'line-width': ['interpolate', ['linear'], ['zoom'], 15, 4, 16, 44]}
          }
        ]
      } satisfies NonNullable<ConstructorParameters<typeof BasemapLayer>[0]>['style'];
      /** Supplies a horizontal line in tile coordinates without fetching a resource. */
      const fetchTile = async () => [{
        type: 'Feature',
        properties: {layerName: 'lines'},
        geometry: {type: 'LineString', coordinates: [[0.05, 0.5], [0.95, 0.5]]}
      }];
      /** Measures the stroke's coverage through its center, including antialiased edges. */
      const widthAt = async (zoom: number) => {
        const image = await render(
          [new BasemapLayer({id: 'basemap', mode: 'map', style, fetch: fetchTile})],
          {
            view: new MapView({id: 'map'}),
            viewState: {
              longitude: 180 / 2 ** 15,
              latitude: -Math.atan(Math.sinh(Math.PI / 2 ** 15)) * 180 / Math.PI,
              zoom
            }
          }
        );
        let width = 0;
        for (let y = 0; y < SIZE; y++) {
          width += 1 - pixel(image, SIZE / 2, y)[0] / 255;
        }
        return width;
      };

      const start = await widthAt(15);
      const inside = await widthAt(15.1);
      const end = await widthAt(15.25);
      expect(Math.abs(start - 4)).toBeLessThan(1);
      expect(Math.abs(end - 14)).toBeLessThan(1);
      expect(Math.abs(inside - 8)).toBeLessThan(1);
    });

    test('draws the tiles of two zoom steps in one frame, each with its own paint', async () => {
      // A tile can wait some frames for the sublayers of a new step (see `ZoomStepBudget`). This view
      // has another zoom than the tiles: each tile draws at the zoom of its sublayers.
      const zoomPaintContext = new ZoomPaintContext();
      const styleDefinition = {
        version: 8,
        sources: {tiles: {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']}},
        layers: [{
          id: 'line',
          type: 'line',
          source: 'tiles',
          paint: {
            'line-color': '#000000',
            'line-width': ['interpolate', ['linear'], ['zoom'], 15, 4, 16, ['get', 'width']]
          }
        }]
      } as any;
      const createTile = (zoom: number, y: number): any[] => {
        const tileLayer: any = getBasemapLayers({idPrefix: 'test', mode: 'map', zoom, styleDefinition})
          .find(({id}) => id === 'test-tiles');
        const geometry = {type: 'LineString', coordinates: [[-50, y], [50, y]]};
        return tileLayer.props.renderSubLayers({
          ...TILE_PROPS,
          id: `tile-${zoom}`,
          data: [{type: 'Feature', properties: {width: 44}, geometry}],
          tile: {index: {x: 0, y: 0, z: 5}},
          zoomPaintContext,
          webgpuDevice: deviceType === 'webgpu'
        }).map((layer: Layer) => layer.clone({zoomPaintGeneration: {zoom}} as object));
      };
      const image = await render([
        fullCanvasPolygon([255, 255, 255]),
        ...createTile(15.05, -SIZE / 4),
        ...createTile(15.45, SIZE / 4)
      ]);
      const widths = [0, SIZE / 2].map(top =>
        Array.from({length: SIZE / 2}, (_, y) => 1 - pixel(image, SIZE / 2, top + y)[0] / 255)
          .reduce((sum, coverage) => sum + coverage)
      );
      expect(Math.abs(Math.min(...widths) - 6)).toBeLessThan(1);
      expect(Math.abs(Math.max(...widths) - 22)).toBeLessThan(1);
    });

    test('interpolates fill color and opacity at the viewport zoom', async () => {
      const layer = new BasemapLayer({
        id: 'paint',
        mode: 'map',
        style: {
          version: 8,
          sources: {tiles: {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']}},
          layers: [
            {id: 'white', type: 'background', paint: {'background-color': '#ffffff'}},
            {id: 'area', type: 'fill', source: 'tiles', 'source-layer': 'areas', paint: {
              'fill-color': ['interpolate', ['linear'], ['zoom'], 15, '#ff0000', 16, '#0000ff'],
              'fill-opacity': ['interpolate', ['linear'], ['zoom'], 15, 0.2, 16, 1],
              'fill-antialias': false
            }}
          ]
        },
        fetch: async () => [{
          type: 'Feature', properties: {layerName: 'areas'}, geometry: {
            type: 'Polygon', coordinates: [[[0, 0], [0, 1], [1, 1], [1, 0], [0, 0]]]
          }
        }]
      });
      const image = await render([layer], {
        view: new MapView({id: 'map'}),
        viewState: {longitude: 0.005, latitude: -0.005, zoom: 15.2}
      });
      // At zoom 15.2, RGB (204, 0, 51) at opacity 0.36 blends with white.
      expectColor(center(image), [237, 163, 182], 3);
    });
  });

  describe(`${deviceType}: raster color adjustments`, () => {
    const tile = (paint: Record<string, unknown>) =>
      rasterTile(paint, createImage([RASTER_COLOR]), deviceType);

    test('draws the image unchanged by default', async () => {
      expectColor(center(await render([tile({})])), RASTER_COLOR);
    });

    test('raster-saturation -1 draws gray', async () => {
      const gray = (RASTER_COLOR[0] + RASTER_COLOR[1] + RASTER_COLOR[2]) / 3;
      expectColor(center(await render([tile({'raster-saturation': -1})])), [gray, gray, gray]);
    });

    test('raster-hue-rotate 120 turns red to green, green to blue and blue to red', async () => {
      const [r, g, b] = RASTER_COLOR;
      expectColor(center(await render([tile({'raster-hue-rotate': 120})])), [b, r, g]);
    });

    test.each<[string, RasterPaint]>([
      ['brightness', {brightnessMin: 0.2, brightnessMax: 0.6}],
      ['positive saturation', {saturation: 0.6}],
      ['negative saturation', {saturation: -0.4}],
      ['positive contrast', {contrast: 0.5}],
      ['negative contrast', {contrast: -0.5}],
      ['hue rotation', {hueRotate: 47}],
      [
        'all adjustments with opacity',
        {
          opacity: 0.6,
          brightnessMin: 0.1,
          brightnessMax: 0.9,
          saturation: 0.3,
          contrast: 0.4,
          hueRotate: -70
        }
      ]
    ])('matches MapLibre for %s', async (_, paint) => {
      const style: Record<string, number> = {};
      for (const [key, value] of Object.entries(paint)) {
        style[RASTER_PROPERTY_NAMES[key as keyof RasterPaint]] = value;
      }
      expectColor(center(await render([tile(style)])), referenceRasterColor(RASTER_COLOR, paint));
    });

    test('clamps an adjusted color after applying the opacity, as MapLibre does', async () => {
      // Contrast pushes red past 1; at half opacity MapLibre still draws it nearly at full red.
      const image = await render([
        fullCanvasPolygon([0, 0, 0]),
        tile({'raster-opacity': 0.5, 'raster-contrast': 0.8})
      ]);
      expectColor(
        center(image),
        referenceRasterColor(RASTER_COLOR, {opacity: 0.5, contrast: 0.8}, 0)
      );
    });
  });

  describe(`${deviceType}: the edges of circles`, () => {
    const FILL = [200, 40, 20];
    const STROKE = [20, 60, 180];

    /** The paint of a circle: lengths in pixels, and `blur` as a part of the radius with the stroke. */
    type CirclePaint = {
      radius: number;
      stroke?: number;
      blur?: number;
      opacity?: number;
      strokeOpacity?: number;
    };

    /** The layers of a style with one circle at the center of the view, which is a pixel corner. */
    const circle = ({radius, stroke, blur, opacity, strokeOpacity}: CirclePaint) => {
      const paint = {
        'circle-color': `rgb(${FILL})`,
        'circle-radius': radius,
        'circle-opacity': opacity,
        'circle-stroke-color': `rgb(${STROKE})`,
        'circle-stroke-width': stroke,
        'circle-stroke-opacity': strokeOpacity,
        'circle-blur': blur
      };
      const point = {type: 'Feature', geometry: {type: 'Point', coordinates: [0, 0]}, properties: {}};
      return vectorTile(
        // Without the properties that are not set.
        {type: 'circle', paint: JSON.parse(JSON.stringify(paint))},
        [point],
        deviceType
      );
    };

    const smoothstep = (start: number, end: number, value: number) => {
      const t = Math.min(Math.max((value - start) / (end - start), 0), 1);
      return t * t * (3 - 2 * t);
    };

    /**
     * An independent port of MapLibre GL JS's `circle.fragment.glsl`: the color, over white, of a
     * pixel whose center is `distance` pixels from the center of the circle.
     */
    const getReferenceColor = (distance: number, paint: CirclePaint, pixelRatio: number) => {
      const {radius, stroke = 0, blur = 0, opacity = 1, strokeOpacity = 1} = paint;
      const size = radius + stroke;
      const fade = Math.max(blur, 1 / pixelRatio / size);
      const coverage = smoothstep(0, fade, 1 - distance / size);
      const strokePart = stroke < 0.01 ? 0 : smoothstep(-fade, 0, (distance - radius) / size);
      const alpha = opacity * (1 - strokePart) + strokeOpacity * strokePart;
      return [0, 1, 2].map(channel => {
        const color =
          FILL[channel] * opacity * (1 - strokePart) + STROKE[channel] * strokeOpacity * strokePart;
        return color * coverage + 255 * (1 - alpha * coverage);
      });
    };

    /**
     * How far from its place a device can draw a pixel, in device pixels: a software renderer rounds
     * both coordinates of the corners of a quad to a multiple of 1/16.
     */
    const MAX_SHIFT = Math.SQRT2 / 32;

    /** Checks pixels of a row, each `offset` device pixels from the center of the circle. */
    const expectPixels = (image: ImageData, offsets: number[], paint: CirclePaint, pixelRatio = 1) => {
      expect([image.width, image.height]).toEqual([SIZE * pixelRatio, SIZE * pixelRatio]);
      const center = (SIZE * pixelRatio) / 2;
      const different: string[] = [];
      for (const offset of offsets) {
        const actual = pixel(image, center + offset, center);
        const distance = Math.hypot(offset + 0.5, 0.5);
        const expected = [0, -MAX_SHIFT, MAX_SHIFT].map(shift =>
          getReferenceColor((distance + shift) / pixelRatio, paint, pixelRatio)
        );
        const isExpected = actual.every((value, channel) => {
          const values = expected.map(color => color[channel]);
          return value >= Math.min(...values) - 3 && value <= Math.max(...values) + 3;
        });
        if (!isExpected) {
          const place = (distance / pixelRatio).toFixed(2);
          different.push(`${place}: [${actual}], not [${expected[0].map(Math.round)}]`);
        }
      }
      expect(different).toEqual([]);
    };

    /** Checks each pixel of the row from the center of the circle to past its edge. */
    const expectCircle = (image: ImageData, paint: CirclePaint, pixelRatio = 1) => {
      const length = Math.ceil((paint.radius + (paint.stroke ?? 0) + 2) * pixelRatio);
      expectPixels(image, Array.from({length}, (_, offset) => offset), paint, pixelRatio);
    };

    const PAINTS: Record<string, CirclePaint> = {
      'a circle': {radius: 40.3},
      'a circle smaller than a pixel': {radius: 0.9},
      'a stroke': {radius: 28.4, stroke: 12.3},
      'a translucent fill and stroke': {radius: 28.4, stroke: 12.3, opacity: 0.4, strokeOpacity: 0.7},
      'a stroke without a width': {radius: 40.3, stroke: 0},
      'a stroke of 0.01 pixels': {radius: 10, stroke: 0.01, opacity: 0},
      'a stroke of less than 0.01 pixels': {radius: 10, stroke: 0.009, opacity: 0},
      'a blur': {radius: 40.3, blur: 0.25},
      'a blur of the fill and the stroke': {radius: 28.4, stroke: 12.3, blur: 0.5},
      'a blur of more than 1': {radius: 40.3, blur: 2}
    };

    describe.each([1, 2])('with %s device pixels per pixel', pixelRatio => {
      test.each(Object.keys(PAINTS))('%s has the colors of MapLibre', async name => {
        const paint = PAINTS[name];
        expectCircle(await render(circle(paint), {pixelRatio}), paint, pixelRatio);
      });
    });

    test('a style edit adds and removes a blur', async () => {
      const sharp: CirclePaint = {radius: 28.4, stroke: 12.3};
      const blurred: CirclePaint = {...sharp, blur: 0.5};
      expectCircle(await render(circle(sharp)), sharp);
      expectCircle(await render(circle(blurred), {update: true}), blurred);
      expectCircle(await render(circle(sharp), {update: true}), sharp);
    });

    test.each(['a circle', 'a translucent fill and stroke', 'a blur of the fill and the stroke'])(
      'a highlight of %s has the same edges',
      async name => {
        const color = [0, 255, 0, 255];
        const paint = PAINTS[name];
        const highlighted = await render(
          circle(paint).map(layer =>
            layer.clone({highlightedObjectIndex: 0, highlightColor: color})
          )
        );
        // An opaque highlight is a circle with its color.
        const expected = await render(
          circle({...paint, opacity: 1, strokeOpacity: 1}).map(layer =>
            layer.clone({getFillColor: color, getLineColor: color})
          ),
          {update: true}
        );
        const center = SIZE / 2;
        expectColor(pixel(highlighted, center, center), color);
        for (let offset = 0; offset < center; offset++) {
          expectColor(
            pixel(highlighted, center + offset, center),
            pixel(expected, center + offset, center)
          );
        }
      }
    );

    test.each([
      ['for the layer', 28.4, 0.5],
      ['of each feature', ['get', 'radius'], ['get', 'blur']]
    ])('a blur and a radius %s, which changes with the zoom, with two filters', async (_, radius, blur) => {
      const paint: CirclePaint = {radius: 28.4, stroke: 12.3, blur: 0.5};
      const [layer] = vectorTile(
        {
          type: 'circle',
          paint: {
            'circle-color': `rgb(${FILL})`,
            'circle-radius': ['interpolate', ['linear'], ['zoom'], 5, radius, 6, 50],
            'circle-stroke-color': `rgb(${STROKE})`,
            'circle-stroke-width': paint.stroke,
            'circle-blur': blur
          }
        },
        // The second circle is not in the view. Two circles of a feature have an attribute for their picks.
        [
          {
            type: 'Feature',
            geometry: {type: 'MultiPoint', coordinates: [[0, 0], [300, 0]]},
            properties: paint
          }
        ],
        deviceType
      );
      expectCircle(await render([layer]), paint);
      const filtered = layer.clone({
        id: 'filtered',
        extensions: [
          ...layer.props.extensions,
          new DataFilterExtension({filterSize: 1, fp64: true, categorySize: 1}),
          new CollisionFilterExtension()
        ],
        getFilterValue: 1,
        filterRange: [0, 2],
        getFilterCategory: 'shown',
        filterCategories: ['shown']
      });
      expectCircle(await render([filtered], {update: true}), paint);
    });

    test('an app can turn off the fill', async () => {
      const paint: CirclePaint = {radius: 28.9, stroke: 12.3};
      const image = await render(circle(paint).map(layer => layer.clone({filled: false})));
      // As with a transparent fill. The pixel at 28 is where the fill fades into the stroke.
      expectPixels(image, [20, 28, 34, 40], {...paint, opacity: 0});
    });

    test('a pick finds a circle up to its edge', async () => {
      const found: boolean[] = [];
      const inspect = async (deck: Deck<any>) => {
        // The centers of these pixels are 19.51 and 20.51 pixels from the center of the circle.
        for (const offset of [19, 20]) {
          const info = await deck.pickObjectAsync({x: SIZE / 2 + offset, y: SIZE / 2});
          found.push(Boolean(info));
        }
      };
      const layers = circle({radius: 20.2}).map(layer => layer.clone({pickable: true}));
      await render(layers, {inspect});
      expect(found).toEqual([true, false]);
    });
  });

  describe(`${deviceType}: fill-extrusion lighting`, () => {
    const ZOOM = 15;
    const COLOR = [192, 128, 96];
    const HEIGHT = 150;
    const SQUARE = {
      type: 'Feature',
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [-0.0003, -0.0003],
            [0.0003, -0.0003],
            [0.0003, 0.0003],
            [-0.0003, 0.0003],
            [-0.0003, -0.0003]
          ]
        ]
      },
      properties: {}
    };
    const VIEW: RenderView = {
      view: new MapView({id: 'extrusion-test'}),
      viewState: {longitude: 0, latitude: 0.0008, zoom: ZOOM, pitch: 55, bearing: 30}
    };
    const buildings = (paint: Record<string, unknown> = {}) =>
      vectorTile(
        {
          type: 'fill-extrusion',
          paint: {
            'fill-extrusion-color': `rgb(${COLOR.join(', ')})`,
            'fill-extrusion-height': HEIGHT,
            ...paint
          }
        },
        [SQUARE],
        deviceType,
        ZOOM
      );

    /** The light vector of the style spec's default light, at bearing 30. */
    const LIGHT = getFillExtrusionLightDirection(DEFAULT_FILL_EXTRUSION_LIGHT, 30);

    /** MapLibre GL JS's fill-extrusion color for a face normal and a wall gradient factor. */
    const referenceShade = (normal: number[], gradient = 1): number[] => {
      const {intensity, color: lightColor} = DEFAULT_FILL_EXTRUSION_LIGHT;
      const color = COLOR.map(value => value / 255);
      const colorValue = color[0] * 0.2126 + color[1] * 0.7152 + color[2] * 0.0722;
      const angle = Math.min(Math.max(normal.reduce((sum, n, i) => sum + n * LIGHT[i], 0), 0), 1);
      const directional =
        (1 - intensity + (Math.max(1 - colorValue + intensity, 1) - (1 - intensity)) * angle) *
        gradient;
      return color.map((value, i) => {
        const shaded = (value + 0.03) * directional * lightColor[i];
        const low = 0.3 * (1 - lightColor[i]);
        return Math.min(Math.max(shaded, low), 1) * 255;
      });
    };
    const ROOF = [0, 0, 1];
    const WALLS = [
      [1, 0, 0],
      [-1, 0, 0],
      [0, 1, 0],
      [0, -1, 0]
    ];

    /** The colors that cover at least `share` of the pixels that are not white. */
    const getFaceColors = (image: ImageData, share = 0.05): number[][] => {
      const counts = new Map<number, number>();
      let total = 0;
      for (let i = 0; i < image.data.length; i += 4) {
        const [r, g, b] = [image.data[i], image.data[i + 1], image.data[i + 2]];
        if (r + g + b < 750) {
          const key = (r << 16) | (g << 8) | b;
          counts.set(key, (counts.get(key) || 0) + 1);
          total++;
        }
      }
      return [...counts]
        .filter(([, count]) => count >= share * total)
        .map(([key]) => [key >> 16, (key >> 8) & 255, key & 255]);
    };
    const isNear = (a: number[], b: number[], tolerance = 2) =>
      a.every((value, i) => Math.abs(value - b[i]) <= tolerance);

    test('shades the roof and walls as MapLibre does, without the vertical gradient', async () => {
      const image = await render(buildings({'fill-extrusion-vertical-gradient': false}), VIEW);
      const expected = [ROOF, ...WALLS].map(normal => referenceShade(normal));
      const faces = getFaceColors(image);
      const message = JSON.stringify({faces, expected: expected.map(c => c.map(Math.round))});
      // The roof and two walls face the camera.
      expect(faces.length, message).toBeGreaterThanOrEqual(3);
      for (const face of faces) {
        expect(
          expected.some(color => isNear(face, color)),
          message
        ).toBe(true);
      }
      expect(
        faces.some(face => isNear(face, referenceShade(ROOF))),
        message
      ).toBe(true);
    });

    test('darkens the walls toward the ground as MapLibre does', async () => {
      const image = await render(buildings(), VIEW);
      // A wall's gradient factor runs from clamp(0, mix(0.7, 0.98, 0.5), 1) = 0.84 at the ground to
      // 1 at the top, for a building on the ground 150 m high.
      const colors = new Set<string>();
      for (let i = 0; i < image.data.length; i += 4) {
        colors.add(`${image.data[i]},${image.data[i + 1]},${image.data[i + 2]}`);
      }
      const isDrawn = (expected: number[], tolerance: number) =>
        [...colors].some(color => isNear(color.split(',').map(Number), expected, tolerance));
      const walls = WALLS.filter(normal => isDrawn(referenceShade(normal), 2));
      const message = JSON.stringify({
        walls,
        bottoms: walls.map(normal => referenceShade(normal, 0.84).map(Math.round))
      });
      // Two walls face the camera. Each shades from its top color down to its bottom color.
      expect(walls.length, message).toBe(2);
      for (const normal of walls) {
        expect(isDrawn(referenceShade(normal, 0.84), 3), message).toBe(true);
      }
    });
  });
}
