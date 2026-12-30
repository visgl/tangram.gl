// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {Deck, MapView, _GlobeView as GlobeView, log} from '@deck.gl/core';
import {afterEach, describe, expect, test, vi} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import type {BackendPaintTestOptions} from './backend-paint-tests';

/**
 * Tests of labels with images in their text (`["format", ["image", ...]]`), for one GPU backend.
 * The two text sections are red and green, and the images are blue.
 */

const SIZE = 256;

type Mode = 'map' | 'globe';

/** The sprites by URL: the size of each image. `mark` is the distance field of a disc. */
const SPRITES: Record<string, Record<string, [number, number]>> = {
  'https://sprites.test/first': {bar: [24, 12], tall: [12, 36], mark: [24, 24]},
  'https://sprites.test/second': {bar: [12, 24], tall: [12, 36], mark: [24, 24]}
};

/** Draws a sprite: its images side by side, with a gap of 2 pixels. */
async function createSprite(images: Record<string, [number, number]>) {
  const canvas = new OffscreenCanvas(128, 64);
  const context = canvas.getContext('2d')!;
  const index: Record<string, object> = {};
  let x = 1;
  for (const [name, [width, height]] of Object.entries(images)) {
    index[name] = {x, y: 1, width, height, pixelRatio: 1, sdf: name === 'mark'};
    if (name === 'mark') {
      // The edge of the disc, 8 pixels from its center, has a value of 192, and 1 pixel is 1/8.
      const pixels = context.createImageData(width, height);
      for (let i = 0; i < width * height; i++) {
        const distance = Math.hypot((i % width) + 0.5 - 12, Math.floor(i / width) + 0.5 - 12) - 8;
        pixels.data.set([0, 0, 0, 192 - (distance * 255) / 8], i * 4);
      }
      context.putImageData(pixels, x, 1);
    } else {
      context.fillStyle = 'rgb(0, 0, 255)';
      context.fillRect(x, 1, width, height);
    }
    x += width + 2;
  }
  return {index, image: await canvas.convertToBlob({type: 'image/png'})};
}

const loadOptions = {
  fetch: (async (url: string) => {
    const [, sprite, extension] = String(url).match(/^(.*?)(?:@2x)?\.(json|png)$/) || [];
    if (!SPRITES[sprite]) {
      return new Response('', {status: 404});
    }
    const {index, image} = await createSprite(SPRITES[sprite]);
    return new Response(extension === 'json' ? JSON.stringify(index) : image);
  }) as typeof fetch
};

const RED = {'text-color': '#ff0000'};
const GREEN = {'text-color': '#00ff00'};
/** Two sections of text, and the image `name` between them. */
const beside = (name: unknown) => ['format', 'HHH', RED, ['image', name], {}, 'HHH', GREEN];

type SymbolOptions = {
  layout?: Record<string, unknown>;
  paint?: Record<string, unknown>;
  /** The labels: points at these latitudes and longitudes, or one line. */
  points?: {position: number[]; properties?: Record<string, unknown>}[];
  line?: number[][];
  sprite?: string;
};

/** One label along a line through the center of the view. */
const ALONG_LINE: SymbolOptions = {
  line: [[10, 30], [80, 30]],
  layout: {'symbol-placement': 'line-center'}
};

/** A style with one symbol layer. By default, it has one label at 45° east and 30° north. */
function getStyle(
  textField: unknown,
  {
    layout,
    paint,
    points = [{position: [45, 30]}],
    line,
    sprite = 'https://sprites.test/first'
  }: SymbolOptions = {}
): any {
  const features = line
    ? [{properties: {name: 'Main'}, geometry: {type: 'LineString', coordinates: line}}]
    : points.map(({position, properties = {}}) => ({
        properties,
        geometry: {type: 'Point', coordinates: position}
      }));
  return {
    version: 8,
    sprite,
    sources: {
      labels: {
        type: 'geojson',
        data: {
          type: 'FeatureCollection',
          features: features.map(feature => ({type: 'Feature', ...feature}))
        }
      }
    },
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#000000'}},
      {
        id: 'label',
        type: 'symbol',
        source: 'labels',
        layout: {'text-field': textField, 'text-size': 16, ...layout},
        paint: {'text-color': '#ff0000', ...paint}
      }
    ]
  };
}

/** The bounds of the ink of a color channel, and its area in pixels. */
type Ink = {left: number; top: number; right: number; bottom: number; area: number};

/** The ink of the red, the green and the blue channel in the columns from `left` to `right`. */
function getInk({data}: ImageData, left = 0, right = SIZE): Ink[] {
  return [0, 1, 2].map(channel => {
    const ink = {left: SIZE, top: SIZE, right: -1, bottom: -1, area: 0};
    for (let i = 0; i < SIZE * SIZE; i++) {
      const x = i % SIZE;
      const y = Math.floor(i / SIZE);
      const value = data[i * 4 + channel];
      if (x >= left && x < right && value) {
        ink.area += value / 255;
        if (value > 100) {
          ink.left = Math.min(ink.left, x);
          ink.top = Math.min(ink.top, y);
          ink.right = Math.max(ink.right, x);
          ink.bottom = Math.max(ink.bottom, y);
        }
      }
    }
    return ink;
  });
}

const isDrawn = (ink: Ink[]) => ink.every(({area}) => area > 20);

/** The size of the ink of the image. */
const getImageSize = ([, , blue]: Ink[]) => [
  blue.right - blue.left + 1,
  blue.bottom - blue.top + 1
];

/** Expects an image of about `width` by `height` pixels: its edges can lie between two pixels. */
function expectImageSize(ink: Ink[], width: number, height: number) {
  const size = getImageSize(ink);
  expect(Math.abs(size[0] - width)).toBeLessThanOrEqual(1);
  expect(Math.abs(size[1] - height)).toBeLessThanOrEqual(1);
}

/** Expects an image of `width` by `height` pixels between the sections, on their line. */
function expectImageBetween(ink: Ink[], width: number, height: number) {
  const [red, green, blue] = ink;
  expectImageSize(ink, width, height);
  // It is opaque: only its edges, between two pixels, are softer.
  expect(blue.area).toBeGreaterThan((width - 1) * (height - 1));
  expect(blue.left).toBeGreaterThan(red.right);
  expect(blue.right).toBeLessThan(green.left);
  expect(blue.left - red.right).toBeLessThan(8);
  expect(green.left - blue.right).toBeLessThan(8);
  // An image as high as the letters or higher ends at their baseline or below it.
  expect(blue.bottom).toBeGreaterThanOrEqual(red.bottom);
  expect(blue.bottom).toBeLessThan(red.bottom + 10);
}

/** A basemap whose labels can be picked, as an application can make them. */
class PickableBasemapLayer extends BasemapLayer {
  static layerName = 'PickableBasemapLayer';
  renderLayers(): any {
    return (super.renderLayers() as any[]).map(layer => layer?.clone({pickable: true}));
  }
}

/** Registers the tests of images in the text of labels for one GPU backend. */
export function defineFormatImageTests(
  {deviceType, adapters, saveFrame}: BackendPaintTestOptions,
  modes: Mode[] = ['map', 'globe']
): void {
  let deck: Deck<any> | null = null;
  let parent: HTMLDivElement | null = null;
  let canvas: HTMLCanvasElement | null = null;
  let frame: ImageData | null = null;
  let savedFrames = 0;
  let errors: string[] = [];

  afterEach(() => {
    deck?.finalize();
    deck = null;
    parent?.remove();
    parent = null;
    frame = null;
    vi.restoreAllMocks();
    expect(errors).toEqual([]);
    errors = [];
  });

  const createLayer = (mode: Mode, style: any) =>
    new PickableBasemapLayer({
      id: 'basemap',
      mode,
      style,
      loadOptions,
      labelPlacementInterval: 0
    } as any);

  /** Creates the deck. The view is centered on the label. */
  function createDeck(mode: Mode, style: any): void {
    parent = document.createElement('div');
    document.body.append(parent);
    deck = new Deck({
      parent,
      width: SIZE,
      height: SIZE,
      useDevicePixels: false,
      deviceProps: {type: deviceType, adapters},
      onDeviceInitialized: device => expect(device.type).toBe(deviceType),
      views: mode === 'globe' ? new GlobeView({resolution: 5}) : new MapView(),
      initialViewState: {longitude: 45, latitude: 30, zoom: 2},
      layers: [createLayer(mode, style)],
      onError: error => {
        errors.push(error.message);
      },
      onAfterRender: () => {
        canvas = document.createElement('canvas');
        canvas.width = SIZE;
        canvas.height = SIZE;
        const context = canvas.getContext('2d')!;
        context.drawImage(deck!.getCanvas()!, 0, 0);
        frame = context.getImageData(0, 0, SIZE, SIZE);
      }
    });
  }

  /** Draws until `isDone` accepts the ink and the frame stays the same. Returns the last frame. */
  async function waitForFrame(isDone: (ink: Ink[]) => boolean = isDrawn): Promise<ImageData> {
    let last = '';
    let same = 0;
    for (let i = 0; i < 300; i++) {
      await new Promise(resolve => setTimeout(resolve, 50));
      if ((deck as any).layerManager) {
        deck!.redraw('read');
      }
      const ink = frame ? getInk(frame) : [];
      const key = JSON.stringify(ink);
      same = ink.length && isDone(ink) && key === last ? same + 1 : 0;
      last = key;
      if (same > 2) {
        await saveFrame?.(`format-images-${savedFrames++}`, canvas!.toDataURL());
        return frame!;
      }
    }
    throw new Error(`Timed out rendering: ${last}`);
  }

  // The glyphs and the images along a line have shaders of their own on a globe.
  test(`${deviceType}: an image in a label along a line on a globe`, async () => {
    createDeck('globe', getStyle(beside('tall'), ALONG_LINE));
    expectImageBetween(getInk(await waitForFrame()), 12, 36);
  });

  describe.each(modes)(`${deviceType}: images in the text of labels on a %s`, mode => {
    test('have a place of their own between the sections, at a point and along a line', async () => {
      createDeck(mode, getStyle(beside('bar')));
      expectImageBetween(getInk(await waitForFrame()), 24, 12);
      const line = getStyle(beside('tall'), ALONG_LINE);
      deck!.setProps({layers: [createLayer(mode, line)]});
      const ink = getInk(await waitForFrame(next => isDrawn(next) && getImageSize(next)[1] > 24));
      expectImageBetween(ink, 12, 36);
    });

    test('stay between grapheme clusters, with an accent after them', async () => {
      // Three code points and two characters before the image, and one character after it.
      const field = ['format', 'H\u0301H', RED, ['image', 'bar'], {}, '\u0301H\u0302', GREEN];
      createDeck(mode, getStyle(field));
      expectImageBetween(getInk(await waitForFrame()), 24, 12);
    });

    test('move with a variable anchor', async () => {
      const layout = {'text-variable-anchor': ['left'], 'text-radial-offset': 1};
      createDeck(mode, getStyle(beside('bar'), {layout}));
      const ink = getInk(await waitForFrame());
      expectImageBetween(ink, 24, 12);
      expect(ink[0].left).toBeGreaterThan(SIZE / 2 + 12);
    });

    test('depend on the data and on the zoom, and follow another sprite', async () => {
      const field = ['step', ['zoom'], beside(['get', 'icon']), 2.5, beside('tall')];
      const points = [{position: [45, 30], properties: {icon: 'bar'}}];
      createDeck(mode, getStyle(field, {points}));
      expectImageBetween(getInk(await waitForFrame()), 24, 12);
      const sprite = 'https://sprites.test/second';
      deck!.setProps({layers: [createLayer(mode, getStyle(field, {points, sprite}))]});
      const isHigher = (ink: Ink[]) => isDrawn(ink) && getImageSize(ink)[1] > 18;
      expectImageBetween(getInk(await waitForFrame(isHigher)), 12, 24);
      deck!.setProps({initialViewState: {longitude: 45, latitude: 30, zoom: 3}});
      const isTall = (ink: Ink[]) => isDrawn(ink) && getImageSize(ink)[1] > 30;
      expectImageBetween(getInk(await waitForFrame(isTall)), 12, 36);
    });

    test('come and go with an edit of the style', async () => {
      const plain = getStyle(['format', 'HHH', RED, 'HHH', GREEN]);
      const isPlain = ([red, green, blue]: Ink[]) => red.area > 20 && green.area > 20 && !blue.area;
      createDeck(mode, plain);
      await waitForFrame(isPlain);
      deck!.setProps({layers: [createLayer(mode, getStyle(beside('bar')))]});
      expectImageBetween(getInk(await waitForFrame()), 24, 12);
      deck!.setProps({layers: [createLayer(mode, plain)]});
      await waitForFrame(isPlain);
    });

    test('draw in labels with different halos, and a distance field in the text color', async () => {
      // The label in the middle has no halo.
      const points = [1, 0, 2].map((halo, i) => ({
        position: [30 + 15 * i, 30],
        properties: {halo, icon: i === 2 ? 'mark' : 'bar'}
      }));
      const paint = {
        'text-color': '#0000ff',
        'text-halo-width': ['get', 'halo'],
        'text-halo-color': '#808000'
      };
      createDeck(mode, getStyle(['format', ['image', ['get', 'icon']], {}], {points, paint}));
      const image = await waitForFrame(ink => ink[2].area > 400);
      const [left, middle, right] = [
        getInk(image, 0, 90),
        getInk(image, 90, 166),
        getInk(image, 166)
      ];
      expectImageSize(left, 24, 12);
      expectImageSize(middle, 24, 12);
      // A disc with a radius of 8 pixels.
      expectImageSize(right, 16, 16);
      expect(Math.abs(right[2].area / (Math.PI * 64) - 1)).toBeLessThan(0.1);
      // Images have no halo.
      expect([left, middle, right].map(ink => Math.round(ink[0].area))).toEqual([0, 0, 0]);
    });

    test('keep their colors with a text color that depends on the zoom', async () => {
      const points = ['bar', 'mark'].map((icon, i) => ({
        position: [30 + 30 * i, 30],
        properties: {icon}
      }));
      const paint = {'text-color': ['step', ['zoom'], '#00ff00', 1, 'rgba(255, 0, 0, 0.5)']};
      createDeck(mode, getStyle(['format', ['image', ['get', 'icon']], {}], {points, paint}));
      const image = await waitForFrame(ink => ink[0].area > 80 && ink[2].area > 200);
      const [bar, mark] = [getInk(image, 0, 128), getInk(image, 128)];
      expectImageSize(bar, 24, 12);
      expect(bar[2].area).toBeGreaterThan(23 * 11);
      expect(bar[0].area).toBe(0);
      // A disc with a radius of 8 pixels, in the color of the text.
      expect(Math.abs(mark[0].area / (Math.PI * 32) - 1)).toBeLessThan(0.1);
      expect([mark[1].area, mark[2].area]).toEqual([0, 0]);
    });

    test('pick their labels', async () => {
      // On a map, only the characters of a label along a line are picked, and not its box.
      createDeck(mode, getStyle(beside('tall'), ALONG_LINE));
      const [, , blue] = getInk(await waitForFrame());
      const x = (blue.left + blue.right) / 2;
      const info = await deck!.pickObjectAsync({x, y: (blue.top + blue.bottom) / 2, radius: 0});
      expect(info?.object?.properties.name).toBe('Main');
    });

    test('leave the text without a missing image, and warn one time', async () => {
      const warn = vi.spyOn(log, 'warn').mockReturnValue(() => {});
      const name = `missing-on-${mode}`;
      createDeck(mode, getStyle(beside(name)));
      const isText = ([red, green]: Ink[]) => red.area > 20 && green.area > 20;
      const [red, green, blue] = getInk(await waitForFrame(isText));
      expect(blue.area).toBe(0);
      expect(green.left - red.right).toBeLessThan(6);
      expect(warn.mock.calls.filter(([message]) => String(message).includes(name))).toHaveLength(1);
      // The layers do not update again and again.
      expect((deck as any).layerManager.needsUpdate()).toBe(false);
    });
  });
}
