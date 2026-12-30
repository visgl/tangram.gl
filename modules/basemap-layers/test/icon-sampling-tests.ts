// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {Deck, MapView, _GlobeView as GlobeView} from '@deck.gl/core';
import {afterEach, describe, expect, test, vi} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {MVTLabelLayer} from '../src/mvt-label-layer';
import type {BackendPaintTestOptions} from './backend-paint-tests';
import {toFixtureUrl} from './reference-render/fixtures';

/**
 * The tests of the pixels of icons, for one GPU backend. The browser suite of this module runs them
 * on WebGL, and the rendering suite on WebGL and WebGPU.
 *
 * Each frame is compared with the image of the sprite, drawn at the places of the icons. `nearest`
 * gives each pixel of the screen the nearest pixel of the image: a map at rest, with icons at the
 * size of their image. `mixed` mixes four pixels of the image: all other icons.
 */

const SIZE = 160;
const BACKGROUND = [64, 128, 192];
const TIMEOUT = 120_000;
/** The first frame of a software renderer can come late. A test waits for two scenes at most. */
const FRAME_TIMEOUT = 0.45 * TIMEOUT;

// A `geojson` source rounds places to a part of a pixel.
const MAP = {longitude: 0, latitude: 0, zoom: 12};
const GLOBE = {longitude: 0, latitude: 0, zoom: 4};

/** The places of the icons in CSS pixels. No icon is on a pixel, or in the middle of two pixels. */
const PLACES = [
  [40.125, 40.375],
  [120.625, 40.875],
  [40.875, 120.625],
  [120.375, 120.125]
];

type Sampling = 'nearest' | 'mixed';
type Picture = {width: number; height: number; data: Uint8ClampedArray};
type IconScene = {
  image: 'sign' | 'disc' | 'panel' | 'field';
  layout?: Record<string, unknown>;
  paint?: Record<string, unknown>;
  pixelRatio?: number;
  isGlobe?: boolean;
};

/** Reads an image of the sprite that a screen of `pixelRatio` uses. */
async function loadPicture(name: string, pixelRatio: number): Promise<Picture> {
  const url = toFixtureUrl(`https://sprites/icon-sampling${pixelRatio > 1 ? '@2x' : ''}`);
  const {x, y, width, height} = (await (await fetch(`${url}.json`)).json())[name];
  const sheet = await (await fetch(`${url}.png`)).blob();
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d')!;
  context.drawImage(await createImageBitmap(sheet, x, y, width, height), 0, 0);
  return context.getImageData(0, 0, width, height);
}

/** A color of an image, multiplied by its alpha. The pixels around the image are transparent. */
function getColor({width, height, data}: Picture, x: number, y: number): number[] {
  if (x < 0 || y < 0 || x >= width || y >= height) {
    return [0, 0, 0, 0];
  }
  const [red, green, blue, alpha] = data.slice((y * width + x) * 4, (y * width + x) * 4 + 4);
  return [red, green, blue, 255].map(value => (value * alpha) / 255);
}

/** Draws an image at places of the screen, in pixels, at `scale` pixels for each of its pixels. */
function drawPicture(
  picture: Picture,
  places: number[][],
  {size, scale, sampling}: {size: number; scale: number; sampling: Sampling}
): Uint8ClampedArray {
  const frame = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let color = [...BACKGROUND, 255];
      for (const [centerX, centerY] of places) {
        const column = (x + 0.5 - centerX) / scale + picture.width / 2;
        const row = (y + 0.5 - centerY) / scale + picture.height / 2;
        let icon: number[];
        if (sampling === 'nearest') {
          icon = getColor(picture, Math.floor(column), Math.floor(row));
        } else {
          const [left, top] = [Math.floor(column - 0.5), Math.floor(row - 0.5)];
          const [right, bottom] = [column - 0.5 - left, row - 0.5 - top];
          icon = [0, 0, 0, 0];
          for (const [i, j, weight] of [
            [0, 0, (1 - right) * (1 - bottom)],
            [1, 0, right * (1 - bottom)],
            [0, 1, (1 - right) * bottom],
            [1, 1, right * bottom]
          ]) {
            const corner = getColor(picture, left + i, top + j);
            icon = icon.map((value, channel) => value + weight * corner[channel]);
          }
        }
        color = color.map((value, channel) => icon[channel] + value * (1 - icon[3] / 255));
      }
      frame.set(color, (y * size + x) * 4);
    }
  }
  return frame;
}

/** The largest and the mean difference of the pixels that show an icon in one of two frames. */
function compareFrames(frame: Uint8ClampedArray, expected: Uint8ClampedArray) {
  let largest = 0;
  let sum = 0;
  let count = 0;
  for (let at = 0; at < expected.length; at += 4) {
    let difference = 0;
    let isIcon = false;
    for (let channel = 0; channel < 3; channel++) {
      const [a, b] = [frame[at + channel], expected[at + channel]];
      difference = Math.max(difference, Math.abs(a - b));
      isIcon ||= [a, b].some(value => Math.abs(value - BACKGROUND[channel]) > 2);
    }
    largest = Math.max(largest, difference);
    sum += isIcon ? difference : 0;
    count += isIcon ? 1 : 0;
  }
  return {largest, mean: sum / Math.max(1, count), count};
}

function getStyle({image, layout, paint}: IconScene, coordinates: number[][]): any {
  return {
    version: 8,
    sprite: toFixtureUrl('https://sprites/icon-sampling'),
    sources: {
      points: {
        type: 'geojson',
        data: {type: 'Feature', properties: {}, geometry: {type: 'MultiPoint', coordinates}}
      }
    },
    layers: [
      {
        id: 'background',
        type: 'background',
        paint: {'background-color': `rgb(${BACKGROUND.join()})`}
      },
      {
        id: 'icons',
        type: 'symbol',
        source: 'points',
        layout: {'icon-image': image, 'icon-allow-overlap': true, ...layout},
        paint: {...paint}
      }
    ]
  };
}

/** Registers the tests of the pixels of icons for one GPU backend. */
export function defineIconSamplingTests({
  deviceType,
  adapters,
  saveFrame
}: BackendPaintTestOptions): void {
  let deck: Deck<any> | null = null;
  let parent: HTMLDivElement | null = null;
  let frame: Uint8ClampedArray | null = null;
  const errors: Error[] = [];

  function removeDeck(): void {
    deck?.finalize();
    deck = null;
    parent?.remove();
    parent = null;
    frame = null;
  }

  afterEach(() => {
    vi.restoreAllMocks();
    removeDeck();
    errors.length = 0;
    delete (window as any).devicePixelRatio;
  });

  /** Draws icons. The deck draws a frame only when it needs one. */
  function draw(scene: IconScene): void {
    removeDeck();
    const {pixelRatio = 1, isGlobe} = scene;
    Object.defineProperty(window, 'devicePixelRatio', {value: pixelRatio, configurable: true});
    const view = isGlobe ? new GlobeView({resolution: 5}) : new MapView();
    const viewState = isGlobe ? GLOBE : MAP;
    const viewport = view.makeViewport({width: SIZE, height: SIZE, viewState})!;
    const coordinates = PLACES.map(place => viewport.unproject(place));
    parent = document.createElement('div');
    document.body.append(parent);
    deck = new Deck({
      parent,
      width: SIZE,
      height: SIZE,
      useDevicePixels: pixelRatio === 1 ? false : pixelRatio,
      deviceProps: {type: deviceType, adapters},
      onDeviceInitialized: device => expect(device.type).toBe(deviceType),
      views: view,
      initialViewState: viewState,
      layers: [new BasemapLayer({id: 'basemap', style: getStyle(scene, coordinates)})],
      onError: error => {
        errors.push(error);
      },
      onAfterRender: () => {
        const canvas = document.createElement('canvas');
        canvas.width = SIZE * pixelRatio;
        canvas.height = SIZE * pixelRatio;
        const context = canvas.getContext('2d')!;
        context.drawImage(deck!.getCanvas()!, 0, 0);
        frame = context.getImageData(0, 0, canvas.width, canvas.height).data;
      }
    });
  }

  /** Waits for a frame that `isExpected`. `describeFrame` is for the message of an error. */
  async function waitForFrame(
    isExpected: (pixels: Uint8ClampedArray) => boolean,
    describeFrame: (pixels: Uint8ClampedArray) => unknown
  ): Promise<Uint8ClampedArray> {
    const end = Date.now() + FRAME_TIMEOUT;
    while (Date.now() < end) {
      expect(errors).toEqual([]);
      if (frame && isExpected(frame)) {
        return frame;
      }
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw new Error(`No such frame. The last frame: ${JSON.stringify(frame && describeFrame(frame))}`);
  }

  /** Waits until the frames show the icons with `sampling`, and stay so. */
  async function expectIcons(
    picture: Picture,
    sampling: Sampling,
    {scale = 1, pixelRatio = 1} = {}
  ): Promise<void> {
    const expected = drawPicture(
      picture,
      PLACES.map(place => place.map(value => value * pixelRatio)),
      {size: SIZE * pixelRatio, scale, sampling}
    );
    const compare = (pixels: Uint8ClampedArray) => compareFrames(pixels, expected);
    // The GPU of the test lanes rounds the weights of a mix.
    const limit = sampling === 'nearest' ? 1 : 8;
    const isExpected = (pixels: Uint8ClampedArray) => {
      const {largest, mean, count} = compare(pixels);
      return count > 0 && largest <= limit && mean <= 3;
    };
    await waitForFrame(isExpected, compare);
    await new Promise(resolve => setTimeout(resolve, 150));
    expect(isExpected(frame!), JSON.stringify(compare(frame!))).toBe(true);
  }

  async function save(name: string): Promise<void> {
    await saveFrame?.(`icon-sampling-${name}`, (deck!.getCanvas() as HTMLCanvasElement).toDataURL());
  }

  describe(`${deviceType}: the pixels of icons`, () => {
    test.each([
      {image: 'sign', pixelRatio: 1},
      {image: 'disc', pixelRatio: 1},
      {image: 'sign', pixelRatio: 2}
    ] as const)(
      'the pixels of "$image" at rest, pixel ratio $pixelRatio',
      async ({image, pixelRatio}) => {
        draw({image, pixelRatio});
        await expectIcons(await loadPicture(image, pixelRatio), 'nearest', {pixelRatio});
        await save(`${image}-${pixelRatio}`);
      },
      TIMEOUT
    );

    test(
      'the pixels of an icon on a globe at rest',
      async () => {
        draw({image: 'sign', isGlobe: true});
        await expectIcons(await loadPicture('sign', 1), 'nearest');
      },
      TIMEOUT
    );

    test.each([
      {name: 'of a screen with a pixel ratio of 1.5', pixelRatio: 1.5, size: 1, scale: 0.75},
      {name: 'with an icon-size of 0.8', pixelRatio: 1, size: 0.8, scale: 0.8}
    ])(
      'mixes the pixels of icons $name',
      async ({pixelRatio, size, scale}) => {
        for (const image of ['sign', 'disc'] as const) {
          draw({image, pixelRatio, layout: {'icon-size': size}});
          await expectIcons(await loadPicture(image, pixelRatio), 'mixed', {pixelRatio, scale});
        }
      },
      TIMEOUT
    );

    test(
      'keeps the pixels while the map moves and after a jump, and mixes them while it zooms',
      async () => {
        const picture = await loadPicture('sign', 1);
        draw({image: 'sign'});
        await expectIcons(picture, 'nearest');
        const isMixed = (pixels: Uint8ClampedArray) => {
          // The sign has two colors. A mix with the background or of both is another color.
          const {data} = picture;
          const colors = [BACKGROUND, data.slice(4, 7), data.slice((picture.width + 1) * 4)];
          for (let at = 0; at < pixels.length; at += 4) {
            const isColor = colors.some(color =>
              [0, 1, 2].every(channel => Math.abs(color[channel] - pixels[at + channel]) <= 1)
            );
            if (!isColor) return true;
          }
          return false;
        };
        // Draws another view at once, 16 ms after the last one on a clock of the test. So a frame of
        // a slow computer is not too late for a motion.
        let now = performance.now();
        const drawView = (viewState: Record<string, number>) => {
          now += 16;
          const clock = vi.spyOn(performance, 'now').mockReturnValue(now);
          deck!.setProps({initialViewState: {...MAP, ...viewState}});
          deck!.redraw('test');
          clock.mockRestore();
          return isMixed(frame!);
        };
        // A pan: the center of the map moves by a part of a pixel.
        const degrees = 360 / (512 * 2 ** MAP.zoom);
        const pan = [1, 2, 3, 4].map(i => drawView({longitude: i * 0.3 * degrees}));
        const [jump, ...zoom] = [11.98, 11.981, 11.982, 11.982].map(value => drawView({zoom: value}));
        expect({pan, jump, zoom}).toEqual({
          pan: [false, false, false, false],
          jump: false,
          zoom: [true, true, true]
        });
        // The map draws one more frame when it rests.
        await waitForFrame(pixels => !isMixed(pixels), isMixed);
        await save('after-zoom');
      },
      TIMEOUT
    );

    test.each(['nearest', 'mixed'] as const)(
      'draws the parts of an icon fitted to text without a gap, %s',
      async sampling => {
        if (sampling === 'mixed') {
          // As while the map zooms.
          vi.spyOn(MVTLabelLayer.prototype, 'getImagePixelRatio').mockReturnValue(0);
        }
        draw({
          image: 'panel',
          layout: {
            'text-field': 'Ab',
            'text-size': 12,
            'text-allow-overlap': true,
            'icon-text-fit': 'both',
            'icon-text-fit-padding': [2, 3, 2, 3]
          },
          paint: {'text-opacity': 0}
        });
        const isExpected = (pixels: Uint8ClampedArray) => {
          const panels = getPanels(pixels);
          return (
            panels.length === PLACES.length &&
            panels.every(
              ({inner, mixed}) => inner === 0 && (mixed === 0) === (sampling === 'nearest')
            )
          );
        };
        await waitForFrame(isExpected, getPanels);
        await new Promise(resolve => setTimeout(resolve, 150));
        expect(isExpected(frame!), JSON.stringify(getPanels(frame!))).toBe(true);
        await save(`panel-${sampling}`);
      },
      TIMEOUT
    );

    test(
      'keeps the place of a distance field between two pixels',
      async () => {
        draw({image: 'field', paint: {'icon-color': '#ffffff'}});
        await waitForFrame(
          pixels =>
            getMiddles(pixels).every((middle, index) =>
              middle.every((value, axis) => Math.abs(value - PLACES[index][axis]) < 0.1)
            ),
          getMiddles
        );
        await save('field');
      },
      TIMEOUT
    );
  });
}

/** The quarter of the frame around each icon. */
function getQuarters(): {left: number; top: number}[] {
  return PLACES.map(([x, y]) => ({
    left: x < SIZE / 2 ? 0 : SIZE / 2,
    top: y < SIZE / 2 ? 0 : SIZE / 2
  }));
}

/** The middle of the white pixels around each icon. */
function getMiddles(pixels: Uint8ClampedArray): number[][] {
  return getQuarters().map(({left, top}) => {
    const sums = [0, 0, 0];
    for (let y = top; y < top + SIZE / 2; y++) {
      for (let x = left; x < left + SIZE / 2; x++) {
        const white = (pixels[(y * SIZE + x) * 4] - BACKGROUND[0]) / (255 - BACKGROUND[0]);
        sums[0] += white * (x + 0.5);
        sums[1] += white * (y + 0.5);
        sums[2] += white;
      }
    }
    return [sums[0] / sums[2], sums[1] / sums[2]];
  });
}

/**
 * The panels in a frame: the number of pixels inside the edge that are not white (`inner`), and of
 * pixels that have none of the colors of the image and of the background (`mixed`).
 */
function getPanels(pixels: Uint8ClampedArray): {inner: number; mixed: number}[] {
  const colors = {white: [255, 255, 255], dark: [32, 48, 64], background: BACKGROUND};
  const isColor = (name: keyof typeof colors, x: number, y: number) =>
    colors[name].every(
      (value, channel) => Math.abs(value - pixels[(y * SIZE + x) * 4 + channel]) <= 1
    );
  return getQuarters().flatMap(({left, top}) => {
    const box = [Infinity, Infinity, -Infinity, -Infinity];
    let mixed = 0;
    for (let y = top; y < top + SIZE / 2; y++) {
      for (let x = left; x < left + SIZE / 2; x++) {
        if (!isColor('background', x, y)) {
          box[0] = Math.min(box[0], x);
          box[1] = Math.min(box[1], y);
          box[2] = Math.max(box[2], x);
          box[3] = Math.max(box[3], y);
          mixed += !isColor('dark', x, y) && !isColor('white', x, y) ? 1 : 0;
        }
      }
    }
    if (box[2] < box[0]) {
      return [];
    }
    let inner = 0;
    for (let y = box[1] + 3; y <= box[3] - 3; y++) {
      for (let x = box[0] + 3; x <= box[2] - 3; x++) {
        inner += isColor('white', x, y) ? 0 : 1;
      }
    }
    return [{inner, mixed}];
  });
}
