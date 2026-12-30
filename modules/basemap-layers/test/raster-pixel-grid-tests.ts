// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {
  Deck,
  LayerExtension,
  MapView,
  WebMercatorViewport,
  _GlobeView as GlobeView
} from '@deck.gl/core';
import type {Layer} from '@deck.gl/core';
import {ClipExtension, MaskExtension} from '@deck.gl/extensions';
import {SolidPolygonLayer} from '@deck.gl/layers';
import {afterEach, describe, expect, test, vi} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {ProjectedBitmapLayer} from '../src/projected-bitmap-layer';
import type {BackendPaintTestOptions} from './backend-paint-tests';

/**
 * The tests of the images of a map on the pixel grid, for one GPU backend. The browser suite of this
 * module runs them on WebGL, and the rendering suite on WebGL and WebGPU.
 *
 * The images have black lines of one pixel on white. At the zoom of the map, a pixel of an image has
 * the size of a pixel of the screen. So the lines are black if the image is on the pixels, and gray
 * if it is between them.
 */

const SIZE = 128;
const TILE_SIZE = 256;
const TIMEOUT = 120_000;
/** The first frame of a software renderer can come late. A test waits for three scenes at most. */
const REST_TIMEOUT = 0.3 * TIMEOUT;

/** deck.gl projects positions with 32 bits here. The error is largest at this zoom. */
const ZOOM = 11;
/** The size of the world at this zoom, in pixels. */
const WORLD_SIZE = 512 * 2 ** ZOOM;
/** The corner of four tiles, in pixels from the top left corner of the world. */
const CORNER = [2146 * TILE_SIZE, 1387 * TILE_SIZE];
/** The center of the map. All corners of the tiles are on pixels then. */
const CENTER = [CORNER[0] + 20, CORNER[1] - 12];

/** How far the center moves in pixels. The corners of the tiles are between two pixels then. */
const OFFSETS = [
  [0.3, -0.4],
  [-0.45, 0.2]
];

const URL_START = 'https://tiles.test/';
const BLACK_LINES = ['interpolate', ['linear'], ['elevation'], 0, '#ffffff', 100, '#000000'];

type SceneType = 'raster' | 'hillshade' | 'color-relief' | 'image' | 'warped image';
type View = {longitude: number; latitude: number; zoom: number; bearing?: number; pitch?: number};
type SceneOptions = {
  /** The views of the deck, side by side. By default, one view fills the canvas. */
  views?: (MapView | GlobeView)[];
  viewState?: View | Record<string, View>;
  size?: readonly number[];
  /** Props of the basemap. */
  props?: Record<string, unknown>;
  /** Paint properties of the layer of the images. */
  paint?: Record<string, unknown>;
  /** Properties of the source of the images. */
  source?: Record<string, unknown>;
  /** Layers before the basemap. */
  layers?: Layer[];
  /** Whether the style has a terrain. It is flat. */
  hasTerrain?: boolean;
  /** The color of a tile. By default, a tile has lines. A tile without a color does not load. */
  getTileColor?: (z: number, x: number, y: number) => string | null;
};

/** The longitude and the latitude of a place, in pixels from the top left corner of the world. */
function toLngLat([x, y]: number[], worldSize = WORLD_SIZE): [number, number] {
  const latitude = Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / worldSize)));
  return [(x / worldSize) * 360 - 180, (latitude * 180) / Math.PI];
}

/** The view whose center is `offset` pixels from `CENTER`. */
function getView([x, y]: readonly number[] = [0, 0], view: Partial<View> = {}): View {
  const [longitude, latitude] = toLngLat([CENTER[0] + x, CENTER[1] + y]);
  return {longitude, latitude, zoom: ZOOM, ...view};
}

/** Whether a pixel of an image is on a line. */
function isLine(x: number, y: number): boolean {
  return x % 8 === 0 || y % 8 === 3;
}

/** An image of lines, or a terrarium DEM whose lines are 100 meters high. */
async function createLines(isDem: boolean): Promise<Blob> {
  const canvas = new OffscreenCanvas(TILE_SIZE, TILE_SIZE);
  const context = canvas.getContext('2d')!;
  const image = context.createImageData(TILE_SIZE, TILE_SIZE);
  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const line = isLine(x, y);
      const color = isDem ? [128, line ? 100 : 0, 0] : Array(3).fill(line ? 0 : 255);
      image.data.set([...color, 255], (y * TILE_SIZE + x) * 4);
    }
  }
  context.putImageData(image, 0, 0);
  return canvas.convertToBlob({type: 'image/png'});
}

async function createColor(color: string): Promise<Blob> {
  const canvas = new OffscreenCanvas(8, 8);
  const context = canvas.getContext('2d')!;
  context.fillStyle = color;
  context.fillRect(0, 0, 8, 8);
  return canvas.convertToBlob({type: 'image/png'});
}

function getStyle(type: SceneType, paint?: Record<string, unknown>): any {
  const [left, top] = [CORNER[0] - TILE_SIZE / 2, CORNER[1] - TILE_SIZE / 2];
  const corners = [
    [left, top],
    [left + TILE_SIZE, top],
    [left + TILE_SIZE, top + TILE_SIZE],
    [left, top + TILE_SIZE]
  ];
  if (type === 'warped image') {
    // Not a parallelogram.
    corners[2] = [left + TILE_SIZE + 40, top + TILE_SIZE + 60];
  }
  const tiles = [`${URL_START}{z}/{x}/{y}.png`];
  const isDem = type === 'hillshade' || type === 'color-relief';
  const paints: Record<string, object> = {
    // The slopes of the lines, without a shift of the light.
    hillshade: {'hillshade-exaggeration': 1, 'hillshade-illumination-anchor': 'map'},
    'color-relief': {'color-relief-color': BLACK_LINES}
  };
  return {
    version: 8,
    sources: {
      images: isDem
        ? {type: 'raster-dem', tiles, tileSize: TILE_SIZE, encoding: 'terrarium'}
        : type === 'raster'
          ? {type: 'raster', tiles, tileSize: TILE_SIZE}
          : {type: 'image', url: `${URL_START}image.png`, coordinates: corners.map(corner => toLngLat(corner))}
    },
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#0000ff'}},
      {id: 'images', type: isDem ? type : 'raster', source: 'images', paint: paint ?? paints[type] ?? {}}
    ]
  };
}

/** An extension that reads the place of a vertex, and draws nothing outside of its bounds. */
class PlaceExtension extends LayerExtension<{bounds: number[]}> {
  static extensionName = 'PlaceExtension';

  getShaders(this: Layer, {opts}: PlaceExtension): any {
    const [west, south, east, north] = opts.bounds;
    // The bounds in common space.
    const [left, bottom, right, top] = [[west, south], [east, north]].flatMap(place =>
      this.context.viewport.projectPosition(place).slice(0, 2).map(value => value.toFixed(6))
    );
    const isOutside = `place.x < ${left} || place.x > ${right} || place.y < ${bottom} || place.y > ${top}`;
    return {
      plugins: [
        {
          name: 'place',
          interStageVariables: {place: {type: 'vec2<f32>'}},
          injections: {
            'glsl:vs:DECKGL_FILTER_GL_POSITION': 'place = geometry.position.xy;',
            'glsl:fs:DECKGL_FILTER_COLOR': `if (${isOutside}) discard;`,
            'wgsl:vs:DECKGL_FILTER_GL_POSITION': 'place = geometry.position.xy;',
            'wgsl:fs:DECKGL_FILTER_COLOR': `if (${isOutside}) { discard; }`
          }
        }
      ]
    };
  }
}

/** The lines on the screen, if the images are `offset` pixels from the place of the map. */
function drawLines(
  view: View,
  [width, height]: readonly number[],
  [offsetX, offsetY]: readonly number[] = [0, 0]
): Uint8ClampedArray {
  const viewport = new WebMercatorViewport({width, height, ...view});
  const frame = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [commonX, commonY] = viewport.projectPosition(viewport.unproject([x + 0.5, y + 0.5]));
      const column = Math.floor(commonX * viewport.scale + offsetX);
      const row = Math.floor((512 - commonY) * viewport.scale + offsetY);
      const value = isLine(column % TILE_SIZE, row % TILE_SIZE) ? 0 : 255;
      frame.set([value, value, value, 255], (y * width + x) * 4);
    }
  }
  return frame;
}

/** The largest difference between two frames, 0 to 255. */
function getDifference(frame: Uint8ClampedArray, expected: Uint8ClampedArray): number {
  expect(frame.length).toBe(expected.length);
  return frame.reduce((most, value, at) => Math.max(most, Math.abs(value - expected[at])), 0);
}

/** The number of pixels of a color that is not near `colors`. */
function countOtherPixels(frame: Uint8ClampedArray, colors: number[][]): number {
  let count = 0;
  for (let at = 0; at < frame.length; at += 4) {
    const isKnown = colors.some(color =>
      color.every((value, channel) => Math.abs(value - frame[at + channel]) <= 2)
    );
    count += isKnown ? 0 : 1;
  }
  return count;
}

/** The rows of a pitched map with the far tiles. */
const FAR_ROWS = SIZE / 4;
/** The contrast of the lines in these rows is 40 with an anisotropic filter, and 15 without it. */
const MIN_FAR_CONTRAST = 28;

/** The mean difference between two pixels side by side, 0 to 255. */
function getContrast(frame: Uint8ClampedArray): number {
  let sum = 0;
  for (let at = 4; at < frame.length; at += 4) {
    sum += Math.abs(frame[at] - frame[at - 4]);
  }
  return sum / (frame.length / 4);
}

const BLACK = [0, 0, 0];
const WHITE = [255, 255, 255];

/** Registers the tests of images on the pixel grid for one GPU backend. */
export function defineRasterPixelGridTests({
  deviceType,
  adapters,
  saveFrame
}: BackendPaintTestOptions): void {
  let deck: Deck<any> | null = null;
  let parent: HTMLDivElement | null = null;
  let frame: Uint8ClampedArray | null = null;
  let frameCount = 0;
  /** The time of the last view that a test draws. */
  let now = 0;
  const errors: Error[] = [];

  afterEach(() => {
    vi.restoreAllMocks();
    deck?.finalize();
    deck = null;
    parent?.remove();
    parent = null;
    frame = null;
    frameCount = 0;
    now = 0;
    errors.length = 0;
  });

  /** Draws a scene. The deck draws a frame only when it needs one. */
  async function draw(
    type: SceneType,
    {
      views = [new MapView({id: 'map', repeat: true})],
      viewState = getView(),
      size: [width, height] = [SIZE, SIZE],
      props,
      paint,
      source,
      layers = [],
      hasTerrain,
      getTileColor
    }: SceneOptions = {}
  ): Promise<void> {
    const style = getStyle(type, paint);
    Object.assign(style.sources.images, source);
    if (hasTerrain) {
      const tiles = [`${URL_START}elevation/{z}/{x}/{y}.png`];
      style.sources.elevation = {type: 'raster-dem', tiles, tileSize: 256, encoding: 'terrarium'};
      style.terrain = {source: 'elevation'};
    }
    const lines = await createLines(type === 'hillshade' || type === 'color-relief');
    const fetchImage = async (url: string | URL | Request): Promise<Response> => {
      const [z, x, y] = String(url).split('/').slice(-3).map(Number.parseFloat);
      const isElevation = String(url).includes('elevation');
      const color = isElevation ? 'rgb(128, 0, 0)' : getTileColor?.(z, x, y);
      if (color === null) {
        return new Promise(() => {});
      }
      return new Response(color ? await createColor(color) : lines, {
        headers: {'Content-Type': 'image/png'}
      });
    };
    parent = document.createElement('div');
    document.body.append(parent);
    deck = new Deck({
      parent,
      width,
      height,
      useDevicePixels: false,
      deviceProps: {type: deviceType, adapters},
      onDeviceInitialized: device => expect(device.type).toBe(deviceType),
      views,
      initialViewState: viewState as any,
      layers: [
        ...layers,
        new BasemapLayer({
          id: 'basemap',
          style,
          loadOptions: {fetch: fetchImage},
          ...props
        } as any)
      ],
      onError: error => {
        errors.push(error);
      },
      onAfterRender: () => {
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext('2d')!;
        context.drawImage(deck!.getCanvas()!, 0, 0);
        frame = context.getImageData(0, 0, width, height).data;
        frameCount++;
      }
    });
  }

  /**
   * Waits until the deck draws the images of `count` layers, and draws no more frames for `delay`
   * milliseconds.
   */
  async function waitForRest(count: number, delay = 300): Promise<Uint8ClampedArray> {
    const end = Date.now() + REST_TIMEOUT;
    let lastCount = -1;
    while (Date.now() < end) {
      expect(errors).toEqual([]);
      const layers: any[] = (deck as any)?.layerManager?.getLayers() ?? [];
      const images = layers.filter(layer => layer.props.image && layer.state.model);
      // A tile that fades in asks for the next frame. This frame can come late.
      const isDrawn =
        images.length >= count && images.every(layer => layer.isLoaded) && !deck!.needsRedraw();
      if (isDrawn && lastCount === frameCount) {
        return frame!;
      }
      lastCount = isDrawn ? frameCount : -1;
      await new Promise(resolve => setTimeout(resolve, delay));
    }
    throw new Error(`The deck does not rest after ${frameCount} frames`);
  }

  /**
   * Draws another view at once, `delay` milliseconds after the last one on a clock of the test. So a
   * frame of a slow computer is not too late for a motion.
   */
  function drawView(viewState: View | Record<string, View>, delay: number): Uint8ClampedArray {
    now = (now || performance.now()) + delay;
    const clock = vi.spyOn(performance, 'now').mockReturnValue(now);
    deck!.setProps({initialViewState: viewState as any});
    deck!.redraw('test');
    clock.mockRestore();
    return frame!;
  }

  const getLayers = (): any[] => (deck as any)?.layerManager?.getLayers() ?? [];

  async function save(name: string): Promise<void> {
    await saveFrame?.(
      `raster-pixel-grid-${name.replaceAll(' ', '-')}`,
      (deck!.getCanvas() as HTMLCanvasElement).toDataURL()
    );
  }

  describe(`${deviceType}: images on the pixel grid`, () => {
    test.each([
      {type: 'raster', count: 4, limit: 2},
      {type: 'hillshade', count: 4, limit: 2},
      {type: 'color-relief', count: 4, limit: 2},
      {type: 'image', count: 1, limit: 2},
      // deck.gl projects the grid of a warped image.
      {type: 'warped image', count: 1, limit: 16}
    ] as const)(
      '$type: a map at rest draws the same pixels at a part of a pixel',
      async ({type, count, limit}) => {
        await draw(type);
        const expected = await waitForRest(count);
        const lines = drawLines(getView(), [SIZE, SIZE]);
        if (type === 'hillshade' || type === 'warped image') {
          expect(countOtherPixels(expected, [[...expected.slice(0, 3)]])).toBeGreaterThan(1000);
        } else {
          expect(getDifference(expected, lines), 'on the pixels').toBeLessThanOrEqual(limit);
        }
        for (const offset of OFFSETS) {
          // One change of the view is a jump, and not a motion.
          const drawn = drawView(getView(offset), 1000);
          expect(getDifference(drawn, expected), `${offset}`).toBeLessThanOrEqual(limit);
        }
        await save(type);
      },
      TIMEOUT
    );

    test.each([
      {resampling: 'linear', isAnisotropic: true},
      // WebGPU does not permit an anisotropic filter with the nearest texel.
      {resampling: 'nearest', isAnisotropic: deviceType === 'webgl'}
    ])(
      '$resampling: the far tiles of a pitched map are sharp: $isAnisotropic',
      async ({resampling, isAnisotropic}) => {
        const viewState = getView([0, 0], {pitch: 55});
        await draw('raster', {viewState, paint: {'raster-resampling': resampling}});
        const drawn = await waitForRest(4);
        expect(countOtherPixels(drawn, [[0, 0, 255]]), 'pixels of tiles').toBe(SIZE * SIZE);
        const contrast = getContrast(drawn.subarray(0, FAR_ROWS * SIZE * 4));
        await save(`pitch ${resampling}`);
        if (isAnisotropic) {
          expect(contrast).toBeGreaterThan(MIN_FAR_CONTRAST);
        } else {
          expect(contrast).toBeLessThan(MIN_FAR_CONTRAST);
        }
      },
      TIMEOUT
    );

    test(
      'the filter of nearest tiles changes at a pitch of 20 degrees, and the textures stay',
      async () => {
        await draw('raster', {paint: {'raster-resampling': 'nearest'}});
        const flat = await waitForRest(4);
        const getTiles = () => getLayers().filter(layer => layer.id.endsWith('-nearest'));
        const getTextures = () => new Map(getTiles().map(({id, props}) => [id, props.image]));
        const textures = getTextures();
        expect(textures.size).toBeGreaterThan(0);
        const getMaxAnisotropy = () => [
          ...new Set([...textures.values()].map(({sampler}) => sampler.props.maxAnisotropy ?? 1))
        ];
        for (const [pitch, maxAnisotropy] of [[20, 1], [21, 16], [20, 1], [0, 1]]) {
          drawView(getView([0, 0], {pitch}), 1000);
          expect(getMaxAnisotropy(), `${pitch}`).toEqual([deviceType === 'webgl' ? maxAnisotropy : 1]);
          for (const [id, texture] of textures) {
            expect(texture.sampler.props, id).toMatchObject({magFilter: 'nearest', minFilter: 'linear'});
            expect(getTextures().get(id), id).toBe(texture);
            expect(texture.destroyed, id).toBe(false);
          }
        }
        // The nearest texels are there again.
        expect(getDifference(await waitForRest(4), flat)).toBeLessThanOrEqual(1);
        expect(errors).toEqual([]);
      },
      TIMEOUT
    );

    test(
      'the images follow a map that moves, and lie on the pixels again when it rests',
      async () => {
        await draw('raster');
        const expected = await waitForRest(4);
        const isGray = (view: View) => countOtherPixels(drawView(view, 16), [BLACK, WHITE]) > 1000;
        const motions = {
          pan: [0.1, 0.2, 0.3, 0.4].map(x => isGray(getView([x, x]))),
          turn: [0.02, 0.01].map(bearing => isGray(getView([0.4, 0.4], {bearing}))),
          zoom: [ZOOM + 0.002, ZOOM].map(zoom => isGray(getView([0.4, 0.4], {zoom})))
        };
        // The first change can be a jump.
        expect(motions).toEqual({
          pan: [false, true, true, true],
          turn: [true, true],
          zoom: [true, true]
        });
        const lastFrame = frameCount;
        const drawn = await waitForRest(4);
        expect(getDifference(drawn, expected)).toBeLessThanOrEqual(2);
        // The deck draws the view again, and one more frame when the view rests.
        expect(frameCount - lastFrame).toBeLessThanOrEqual(2);
      },
      TIMEOUT
    );

    test.each([
      [0, 127, 126],
      [90, 128, 128],
      [90, 126, 127],
      [180, 127, 127],
      [270, 128, 127]
    ])(
      'the lines are black with a bearing of %i on a map of %i by %i pixels',
      async (bearing, ...size) => {
        const view = getView(OFFSETS[0], {bearing});
        await draw('raster', {viewState: view, size});
        const drawn = await waitForRest(4);
        // The formula of MapLibre GL JS can take the next pixel, and not the nearest one.
        const differences = [-1, 0, 1].flatMap(x =>
          [-1, 0, 1].map(y => getDifference(drawn, drawLines(view, size, [x, y])))
        );
        expect(Math.min(...differences)).toBeLessThanOrEqual(2);
      },
      TIMEOUT
    );

    test(
      'two views have their own place on the pixel grid',
      async () => {
        const half = SIZE / 2;
        const viewState = {left: getView(OFFSETS[0]), right: getView([0.4, 0.4])};
        const views = [
          new MapView({id: 'left', x: 0, width: half}),
          new MapView({id: 'right', x: half, width: half})
        ];
        await draw('raster', {views, viewState});
        const getHalves = (pixels: Uint8ClampedArray) =>
          [0, half].map(left => pixels.filter((_, at) => ((at / 4) & half) === left));
        const lines = drawLines(getView(), [half, SIZE]);
        for (const pixels of getHalves(await waitForRest(4))) {
          expect(getDifference(pixels, lines)).toBeLessThanOrEqual(2);
        }
        // Only the right view moves.
        for (const x of [0.41, 0.42, 0.43]) {
          drawView({...viewState, right: getView([x, 0.4])}, 16);
        }
        const [left, right] = getHalves(frame!);
        expect(getDifference(left, lines)).toBeLessThanOrEqual(2);
        expect(countOtherPixels(right, [BLACK, WHITE])).toBeGreaterThan(500);
      },
      TIMEOUT
    );

    test(
      'tiles of two zoom levels have no gap, and join on a pixel',
      async () => {
        // Half of the tiles of the second zoom never load. Their parents stay.
        const getTileColor = (z: number, x: number) =>
          z <= 11 ? '#ff0000' : x % 2 ? null : '#00ff00';
        await draw('raster', {viewState: getView([0, 0], {zoom: ZOOM - 1}), getTileColor});
        await waitForRest(2);
        drawView(getView(), 1000);
        await waitForRest(4);
        const getGreen = (pixels: Uint8ClampedArray) => pixels.filter((_, at) => at % 4 === 1);
        const green = getGreen(frame!);
        expect(new Set(green), 'one color for each tile').toEqual(new Set([0, 255]));
        for (const offset of OFFSETS) {
          const drawn = drawView(getView(offset), 1000);
          expect(countOtherPixels(drawn, [[255, 0, 0], [0, 255, 0]]), `${offset}`).toBe(0);
          expect(getGreen(drawn)).toEqual(green);
        }
      },
      TIMEOUT
    );

    test(
      'tiles have no gap between them at each zoom, bearing and pitch',
      async () => {
        const getTileColor = () => '#ffffff';
        await draw('raster', {viewState: getView([0, 0], {zoom: ZOOM + 0.4}), getTileColor});
        await waitForRest(4);
        const gaps: Record<string, number> = {};
        for (const zoom of [ZOOM - 0.4, ZOOM + 0.13]) {
          for (const [bearing, pitch] of [[0, 0], [30, 0], [-77, 0], [30, 50]]) {
            drawView(getView(OFFSETS[0], {zoom, bearing, pitch}), 1000);
            const drawn = await waitForRest(4, 50);
            gaps[`${zoom}, ${bearing}, ${pitch}`] = countOtherPixels(drawn, [WHITE]);
          }
        }
        expect(Object.entries(gaps).filter(([, count]) => count > 0)).toEqual([]);
      },
      TIMEOUT
    );

    test.each([
      {surface: 'map', zoom: ZOOM, isMoved: true},
      {surface: 'globe', zoom: 3, isMoved: false},
      // The images are drawn into a texture for the terrain, with another camera. The backend makes
      // no difference here, and a terrain is slow on WebGPU in a software renderer.
      ...(deviceType === 'webgl'
        ? [{surface: 'texture of a terrain', zoom: ZOOM, isMoved: false}]
        : [])
    ])(
      'the images of a $surface at rest move to the grid: $isMoved',
      async ({surface, zoom, isMoved}) => {
        const hasTerrain = surface.includes('terrain');
        const draws: boolean[] = [];
        const {setShaderModuleProps} = ProjectedBitmapLayer.prototype;
        vi.spyOn(ProjectedBitmapLayer.prototype, 'setShaderModuleProps').mockImplementation(
          function (this: ProjectedBitmapLayer, ...[props]) {
            const isInView = this.context.viewport.width === SIZE;
            if (props.pixelGrid && isInView !== hasTerrain) {
              const {shift} = props.pixelGrid as {shift: number[]};
              draws.push(shift.some(value => value !== 0));
            }
            setShaderModuleProps.call(this, props);
          }
        );
        await draw('raster', {
          views: surface === 'globe' ? [new GlobeView({id: 'globe'})] : undefined,
          // The middle of a tile, so that a terrain has one tile.
          viewState: getView([-148.3, -116.4], {zoom}),
          hasTerrain
        });
        await waitForRest(1);
        expect(new Set(draws)).toEqual(new Set([isMoved]));
      },
      TIMEOUT
    );

    test.runIf(deviceType === 'webgpu')(
      'the uniforms of the grid and of the raster colors are in one stage only',
      async () => {
        await draw('raster', {paint: {'raster-saturation': -0.5}});
        await waitForRest(4);
        const layers: any[] = (deck as any).layerManager.getLayers();
        const {model} = layers.find(layer => layer instanceof ProjectedBitmapLayer)!.state;
        const {bindings} = model!.pipeline.shaderLayout;
        // A device can have a limit of 12 uniform blocks in a stage. The extensions of deck.gl and
        // its shadows need 5 of them, and those of an application more.
        const getBlocks = (stage: number) =>
          bindings
            .filter(({type, visibility = stage}) => type === 'uniform' && visibility & stage)
            .map(({name}) => name)
            .filter(name => name === 'pixelGrid' || name === 'rasterColor');
        expect({vertex: getBlocks(1), fragment: getBlocks(2)}).toEqual({
          vertex: ['pixelGrid'],
          fragment: ['rasterColor']
        });
      },
      TIMEOUT
    );

    const getClipProps = (clipBounds: number[]) => ({
      extensions: [new ClipExtension()],
      clipBounds
    });
    const getMaskProps = () => ({extensions: [new MaskExtension()], maskId: 'mask'});
    const getPlaceProps = (bounds: number[]) => ({extensions: [new PlaceExtension({bounds})]});

    test.each([
      {name: 'a clip', zoom: 8, getProps: getClipProps},
      {name: 'a mask', zoom: 8, getProps: getMaskProps},
      {name: 'an extension', zoom: 8, getProps: getPlaceProps},
      // The corners of the tile are far from the map. The vertex shader has an error of 5 pixels.
      {name: 'a clip of a large tile', zoom: 17, getProps: getClipProps}
    ])(
      '$name ends the images at its place on the map',
      async ({zoom, getProps}) => {
        const worldSize = 512 * 2 ** zoom;
        // In one tile of zoom 8.
        const middle = [0.5028, 0.1123].map(value => Math.round(value * worldSize));
        const toPlace = ([x, y]: number[]) => toLngLat([middle[0] + x, middle[1] + y], worldSize);
        const getFarView = (offset: number[]): View => {
          const [longitude, latitude] = toPlace(offset);
          return {longitude, latitude, zoom};
        };
        // The edges are at 0.4 and 0.6 of a pixel.
        const bounds = [...toPlace([-24.4, 24.6]), ...toPlace([24.6, -24.4])];
        const [west, south, east, north] = bounds;
        const mask = new SolidPolygonLayer({
          id: 'mask',
          operation: 'mask',
          data: [[[west, south], [east, south], [east, north], [west, north]]],
          getPolygon: (polygon: number[][]) => polygon as any
        });
        await draw('raster', {
          viewState: getFarView([0, 0]),
          getTileColor: () => '#ffffff',
          source: {maxzoom: 8},
          layers: [mask],
          props: getProps(bounds)
        });
        await waitForRest(1);
        // The background is blue. deck.gl draws its edges with an error of 2 pixels at a large zoom.
        const getColors = (pixels: Uint8ClampedArray) =>
          zoom === 8 ? pixels : pixels.filter((_, at) => at % 4 === 0);
        for (const offset of [[0, 0], ...OFFSETS]) {
          const drawn = drawView(getFarView(offset), 1000);
          const [left, top, right, bottom] = [-24.4, -24.4, 24.6, 24.6].map(
            (edge, i) => SIZE / 2 + edge - offset[i % 2]
          );
          // White in the edges, and nothing outside.
          const expected = drawn.map((_, at) => {
            const [x, y] = [((at >> 2) % SIZE) + 0.5, Math.floor((at >> 2) / SIZE) + 0.5];
            return x > left && x < right && y > top && y < bottom ? 255 : 0;
          });
          expect(getDifference(getColors(drawn), getColors(expected)), `${offset}`).toBeLessThanOrEqual(2);
        }
      },
      TIMEOUT
    );
  });
}
