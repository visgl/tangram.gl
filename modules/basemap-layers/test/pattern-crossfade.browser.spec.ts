// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {Deck, type Layer, MapView, _GlobeView as GlobeView} from '@deck.gl/core';
import type {Device} from '@luma.gl/core';
import {webgpuAdapter} from '@luma.gl/core/webgpu';
import {webgl2Adapter} from '@luma.gl/core/webgl';
import {afterEach, describe, expect, test} from 'vitest';
import {getBasemapLayers} from '../src/index';
import type {SpriteAtlas} from '../src/sprite';
import {pixel, SIZE} from './backend-paint-tests';
import {box, CENTER, createQuadrantSprite, fillTile} from './fill-style-tests';

declare const __TEST_DEVICE__: 'webgl' | 'webgpu';
const deviceType = typeof __TEST_DEVICE__ === 'undefined' ? 'webgl' : __TEST_DEVICE__;

/** A sprite of solid 8 x 8 images: red, blue and green. */
async function createSolidSprite(): Promise<SpriteAtlas> {
  const colors = {red: 'rgb(255, 0, 0)', blue: 'rgb(0, 0, 255)', green: 'rgb(0, 255, 0)'};
  const canvas = new OffscreenCanvas(24, 8);
  const context = canvas.getContext('2d')!;
  const mapping: SpriteAtlas['mapping'] = {};
  Object.entries(colors).forEach(([name, color], index) => {
    context.fillStyle = color;
    context.fillRect(index * 8, 0, 8, 8);
    mapping[name] = {x: index * 8, y: 0, width: 8, height: 8, mask: false, pixelRatio: 1};
  });
  return {id: 'default', image: await createImageBitmap(canvas), mapping};
}

/** Red below zoom 5, blue from 5 and green from 6. */
const STEPPED_PATTERN = ['step', ['zoom'], 'red', 5, 'blue', 6, 'green'];
const WORLD = [box(-170, -80, 170, 80)];

/** Every layer in a nested list of layers, with `props` added. */
function withProps(layers: unknown, props: Record<string, unknown>): Layer[] {
  return ([layers].flat(Infinity) as (Layer | null)[])
    .filter((layer): layer is Layer => Boolean(layer))
    .map(layer => layer.clone(props));
}

/** The layers of a style of one `background` layer with `background-pattern`. */
function backgroundLayers(
  pattern: unknown,
  zoom: number,
  spriteAtlases: SpriteAtlas[],
  mode: 'map' | 'globe'
) {
  return getBasemapLayers({
    idPrefix: 'test',
    mode,
    zoom,
    spriteAtlases,
    styleDefinition: {
      version: 8,
      sources: {},
      layers: [{id: 'background', type: 'background', paint: {'background-pattern': pattern}}]
    } as any
  });
}

let deck: Deck<any> | null = null;
let canvas: HTMLCanvasElement | null = null;

function release(): void {
  deck?.finalize();
  deck = null;
  canvas?.remove();
  canvas = null;
}

afterEach(release);

const wait = (milliseconds: number) => new Promise(resolve => setTimeout(resolve, milliseconds));

/**
 * Draws a `fill-pattern` (by default red, blue and green in steps) or a `background-pattern` at each
 * zoom of `zooms` in turn, in one deck, and returns the pixels of the last frame. The fade clock stands still at `now`, so the last view draws the
 * cross-fade as it is just after the view crossed an integer zoom.
 */
async function renderZooms(
  zooms: number[],
  now: number,
  pattern: unknown = STEPPED_PATTERN,
  sprite?: SpriteAtlas,
  {
    type = 'fill',
    paint = {},
    mode = 'map',
    longitude = 0
  }: {
    type?: 'fill' | 'fill-extrusion' | 'background';
    paint?: Record<string, unknown>;
    mode?: 'map' | 'globe';
    longitude?: number;
  } = {}
): Promise<ImageData> {
  release();
  const spriteAtlases = [sprite ?? (await createSolidSprite())];
  const layersAt = (zoom: number) =>
    withProps(
      type === 'background'
        ? backgroundLayers(pattern, zoom, spriteAtlases, mode)
        : fillTile({...paint, [`${type}-pattern`]: pattern}, WORLD, {zoom, spriteAtlases, type}),
      {fillPatternFadeClock: () => now}
    );
  canvas = document.createElement('canvas');
  canvas.style.cssText = `position: absolute; left: 0; top: 0; width: ${SIZE}px; height: ${SIZE}px;`;
  document.body.append(canvas);
  let frames = 0;
  const copy = document.createElement('canvas');
  copy.width = copy.height = SIZE;
  const context = copy.getContext('2d')!;
  // Each frame replaces the one before, also where it is transparent.
  context.globalCompositeOperation = 'copy';
  const viewStateAt = (zoom: number) => ({longitude, latitude: 0, zoom, bearing: 0, pitch: 0});
  const current = new Deck({
    canvas,
    width: SIZE,
    height: SIZE,
    useDevicePixels: false,
    deviceProps: {type: deviceType, adapters: [deviceType === 'webgpu' ? webgpuAdapter : webgl2Adapter], webgl: {preserveDrawingBuffer: true}},
    onDeviceInitialized: (device: Device) => expect(device.type).toBe(deviceType),
    views: new (mode === 'map' ? MapView : GlobeView)({id: 'crossfade'}),
    viewState: viewStateAt(zooms[0]),
    layers: layersAt(zooms[0]),
    onAfterRender: () => {
      context.drawImage(canvas!, 0, 0);
      frames++;
    }
  } as any);
  deck = current;
  const settle = async () => {
    const start = performance.now();
    for (;;) {
      expect(performance.now() - start).toBeLessThan(60000);
      await wait(50);
      const drawn = ((current as any).layerManager?.getLayers() ?? []) as Layer[];
      if (frames > 0 && drawn.length > 0 && drawn.every(layer => layer.isLoaded)) {
        // Two more frames, so that the atlas texture, which loads asynchronously, is drawn.
        const after = frames + 2;
        while (frames < after) {
          current.redraw('settle');
          await wait(20);
        }
        return;
      }
    }
  };
  await settle();
  for (const zoom of zooms.slice(1)) {
    current.setProps({viewState: viewStateAt(zoom), layers: layersAt(zoom)});
    frames = 0;
    await settle();
  }
  return context.getImageData(0, 0, SIZE, SIZE);
}

function expectColorNear(actual: number[], expected: number[], tolerance = 3) {
  for (let i = 0; i < 3; i++) {
    expect(Math.abs(actual[i] - expected[i]), `${actual} vs ${expected}`).toBeLessThanOrEqual(
      tolerance
    );
  }
}

describe( `${deviceType}: pattern cross-fade`, () => {
  test('zooming in to 5.4 mixes the zoom 4 image (60%) into the zoom 5 image (40%)', async () => {
    // Red again from zoom 6: MapLibre GL JS's tile atlas holds red (see `getFillPatternGroups`).
    const image = await renderZooms([4.9, 5.4], 1000, ['step', ['zoom'], 'red', 5, 'blue', 6, 'red']);
    // t = 0.4: 0.6 red + 0.4 blue.
    expectColorNear(pixel(image, CENTER, CENTER), [153, 0, 102]);
    expectColorNear(pixel(image, 10, 20), [153, 0, 102]);
  });

  test('zooming in, a zoom 4 image that MapLibre has no atlas entry for draws as the zoom 5 image', async () => {
    // MapLibre GL JS draws blue at two sizes: no red.
    const image = await renderZooms([4.9, 5.4], 1000);
    expectColorNear(pixel(image, CENTER, CENTER), [0, 0, 255]);
    expectColorNear(pixel(image, 10, 20), [0, 0, 255]);
  });

  test('zooming out to 5.4 mixes the zoom 6 image (40%) into the zoom 5 image (60%)', async () => {
    const image = await renderZooms([6.2, 5.4], 1000);
    // t = 0.6: 0.4 green + 0.6 blue.
    expectColorNear(pixel(image, CENTER, CENTER), [0, 102, 153]);
  });

  test.each(['fill', 'fill-extrusion'] as const)(
    '%s: a zoom 5 image that the sprite does not have draws as the zoom 6 image',
    async type => {
      const pattern = ['step', ['zoom'], 'red', 5, 'missing', 6, 'green'];
      for (const zooms of [[5.4], [6.2, 5.4]]) {
        const image = await renderZooms(zooms, 1000, pattern, undefined, {type});
        expectColorNear(pixel(image, CENTER, CENTER), [0, 255, 0]);
        expectColorNear(pixel(image, 10, 20), [0, 255, 0]);
      }
    }
  );

  test.each([
    {type: 'fill', mode: 'map'},
    {type: 'background', mode: 'map'},
    {type: 'background', mode: 'globe'}
  ] as const)(
    'zooming in, the "from" image of a $type on a $mode is drawn at twice its size, anchored to the world',
    async ({type, mode}) => {
      // 16 px quadrants at zoom 5, scaled by 2 ** 0.4 at zoom 5.4: the "to" image repeats every
      // 21.1 px, the "from" image every 42.2 px, both from the world's center.
      const sprite = await createQuadrantSprite(8);
      const image = await renderZooms([4.9, 5.4], 1000, 'quadrants', sprite, {type, mode});
      // Red in both.
      expectColorNear(pixel(image, CENTER + 3, CENTER + 3), [255, 0, 0]);
      // Blue in the "to" image, red in the "from" image: 0.4 blue + 0.6 red.
      expectColorNear(pixel(image, CENTER + 13, CENTER + 3), [153, 0, 102]);
      // Red in the "to" image, blue in the "from" image.
      expectColorNear(pixel(image, CENTER + 25, CENTER + 3), [102, 0, 153]);
    }
  );

  test.each([
    // deck.gl measures the image of a fill from the center of the view from zoom 12.
    {type: 'fill', mode: 'map', zoom: 13},
    {type: 'background', mode: 'globe', zoom: 5}
  ] as const)(
    'the "from" image of a $type on a $mode keeps its place when its pixel ratio is another one',
    async ({type, mode, zoom}) => {
      // The "from" image repeats every 42.2 px, and the "to" image every 10.6 px.
      const {image, mapping} = await createQuadrantSprite(8);
      const sprite: SpriteAtlas = {
        id: 'default',
        image,
        mapping: {coarse: mapping.quadrants, fine: {...mapping.quadrants, pixelRatio: 2}}
      };
      // Coarse again at the next zoom: MapLibre GL JS's tile atlas holds it (see
      // `getFillPatternGroups`).
      const pattern = ['step', ['zoom'], 'coarse', zoom, 'fine', zoom + 1, 'coarse'];
      // The center of the view is at three quarters of a repeat of the "from" image, and between two
      // repeats of the "to" image.
      const longitude = (0.75 * 360) / 2 ** (zoom + 4);
      const zooms = [zoom - 0.1, zoom + 0.4];
      const pixels = await renderZooms(zooms, 1000, pattern, sprite, {type, mode, longitude});
      // Red in the "to" image, blue in the "from" image.
      expectColorNear(pixel(pixels, CENTER + 2, CENTER + 2), [102, 0, 153]);
    }
  );

  test('SDF images cross-fade the coverage of their shapes', async () => {
    const image = new ImageData(16, 8);
    for (let index = 0; index < 128; index++) {
      // Inside of the shape on the left, and half the distance to its edge on the right.
      image.data[index * 4 + 3] = index % 16 < 8 ? 255 : 96;
    }
    const entry = {y: 0, width: 8, height: 8, mask: true, pixelRatio: 1};
    const sprite: SpriteAtlas = {
      id: 'default',
      image: await createImageBitmap(image),
      mapping: {full: {x: 0, ...entry}, empty: {x: 8, ...entry}}
    };
    const pattern = ['step', ['zoom'], 'full', 5, 'empty', 6, 'full'];
    const paint = {'fill-color': 'rgb(255, 0, 0)'};
    const getAlpha = async (zooms: number[]) => {
      const pixels = await renderZooms(zooms, 1000, pattern, sprite, {paint});
      return pixels.data[(CENTER * SIZE + CENTER) * 4 + 3];
    };
    expect(await getAlpha([4.9])).toBe(255);
    expect(await getAlpha([5.4])).toBe(0);
    // Zooming in, 0.6 of the shape at zoom 4; zooming out, 0.4 of the shape at zoom 6.
    expect(Math.abs((await getAlpha([4.9, 5.4])) - 153)).toBeLessThanOrEqual(2);
    expect(Math.abs((await getAlpha([6.2, 5.4])) - 102)).toBeLessThanOrEqual(2);
  });

  test('background-pattern cross-fades the same way', async () => {
    const options = {type: 'background'} as const;
    const zoomIn = await renderZooms([4.9, 5.4], 1000, STEPPED_PATTERN, undefined, options);
    expectColorNear(pixel(zoomIn, CENTER, CENTER), [153, 0, 102]);
    const zoomOut = await renderZooms([6.2, 5.4], 1000, STEPPED_PATTERN, undefined, options);
    expectColorNear(pixel(zoomOut, CENTER, CENTER), [0, 102, 153]);
  });

  test('after the fade duration, only the zoom 5 image shows', async () => {
    // A first draw has no fade: its view crossed no integer zoom, as at time 0 (MapLibre GL JS).
    const image = await renderZooms([5.4], 1000);
    expectColorNear(pixel(image, CENTER, CENTER), [0, 0, 255]);
  });
});
