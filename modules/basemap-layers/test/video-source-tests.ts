// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {MapView, _GlobeView as GlobeView, type Deck} from '@deck.gl/core';
import {afterEach, describe, expect, test, vi} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {
  type BackendPaintTestOptions,
  createBackendRenderer,
  expectColor,
  pixel,
  SIZE
} from './backend-paint-tests';
import {FIXTURE_ROOT} from './reference-render/fixtures';
import {readFrame} from './stable-frame';

/**
 * How each GPU backend draws `raster` layers over a `video` source, and what all tests of videos use.
 * `video-source.browser.spec.ts` tests how a video starts, plays, fails and ends.
 */

/**
 * A VP8 video without sound, 64 by 64 pixels. It has two pictures of four colored quadrants, and shows
 * each one for a second.
 */
export const VIDEO_URL = `${location.origin}/${FIXTURE_ROOT}/image-source/quadrants.webm`;

const RED = [201, 50, 55];
const GREEN = [74, 174, 93];
const BLUE = [51, 90, 191];
const YELLOW = [227, 201, 66];

/** The colors of the two pictures, from their top left quadrant, clockwise, as Chromium shows them. */
export const VIDEO_PICTURES = [
  [RED, GREEN, BLUE, YELLOW],
  [GREEN, BLUE, YELLOW, RED]
];

/** Corners one degree from the center: 45 pixels at zoom 5. */
const CORNERS = [
  [-1, 1],
  [1, 1],
  [1, -1],
  [-1, -1]
];

/** The most a color can differ from its picture: decoders round the colors of a video differently. */
const COLOR_TOLERANCE = 10;

/**
 * Keeps the videos that the layers create. The videos call `play` in place of their own function.
 */
export function captureVideos({play}: {play?: (video: HTMLVideoElement) => Promise<void>} = {}): HTMLVideoElement[] {
  const videos: HTMLVideoElement[] = [];
  const createElement = document.createElement.bind(document);
  vi.spyOn(document, 'createElement').mockImplementation(((name: string, options?: any) => {
    const element = createElement(name, options);
    if (element instanceof HTMLVideoElement) {
      videos.push(element);
      if (play) element.play = () => play(element);
    }
    return element;
  }) as typeof document.createElement);
  return videos;
}

/** A `play` that leaves a video at its first picture. */
export const stayPaused = () => new Promise<void>(() => {});

/** A style with a video on a white page. */
export function getVideoStyle(
  source: Record<string, unknown> = {},
  {paint = {}, ...style}: Record<string, any> = {}
): any {
  return {
    version: 8,
    ...style,
    sources: {
      ...style.sources,
      overlay: {type: 'video', urls: [VIDEO_URL], coordinates: CORNERS, ...source}
    },
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#ffffff'}},
      {id: 'overlay', type: 'raster', source: 'overlay', paint: {'raster-fade-duration': 0, ...paint}}
    ]
  };
}

/** The colors in the middle of the quadrants of a video at `CORNERS`, from the top left, clockwise. */
function getQuadrants(image: ImageData): number[][] {
  const [low, high] = [SIZE / 2 - 22, SIZE / 2 + 22];
  return [
    [low, low],
    [high, low],
    [high, high],
    [low, high]
  ].map(([x, y]) => pixel(image, x, y));
}

/** Whether a frame shows a picture of the video. */
export function isPictureShown(image: ImageData, picture: number[][]): boolean {
  return getQuadrants(image).every((color, quadrant) =>
    color.every((value, channel) => Math.abs(value - picture[quadrant][channel]) <= COLOR_TOLERANCE)
  );
}

/** The colors in the middle of the quadrants of the current frame, as a canvas gets them. */
function getCanvasColors(video: HTMLVideoElement): number[][] {
  const {videoWidth: width, videoHeight: height} = video;
  const canvas = document.createElement('canvas');
  Object.assign(canvas, {width, height});
  const context = canvas.getContext('2d')!;
  context.drawImage(video, 0, 0);
  const [low, high] = [0.25, 0.75];
  return [
    [low, low],
    [high, low],
    [high, high],
    [low, high]
  ].map(([x, y]) => [...context.getImageData(x * width, y * height, 1, 1).data]);
}

/** Counts how often the color changes in a row of pixels, from the red to the green quadrant. */
export function countColors(image: ImageData): number {
  const colors = Array.from({length: SIZE}, (_, x) => String(pixel(image, x, SIZE / 4)));
  return colors.filter((color, x) => x > 0 && color !== colors[x - 1]).length;
}

/** Waits for a frame that the deck draws on its own, for 10 seconds at most. */
export function waitForFrame(deck: Deck<any>, isExpected: (image: ImageData) => boolean): Promise<void> {
  const {onAfterRender} = deck.props;
  return new Promise((resolve, reject) => {
    let frameCount = 0;
    const end = () => {
      clearTimeout(timer);
      deck.setProps({onAfterRender});
    };
    const timer = setTimeout(() => {
      end();
      reject(new Error(`None of ${frameCount} frames shows the expected picture`));
    }, 10_000);
    deck.setProps({
      onAfterRender: () => {
        frameCount++;
        if (isExpected(readFrame(deck, SIZE))) {
          end();
          resolve();
        }
      }
    });
  });
}

/** Registers the video source tests for one GPU backend. */
export function defineVideoSourceTests(options: BackendPaintTestOptions): void {
  const render = createBackendRenderer(options);

  describe(`${options.deviceType}: a video source`, () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    // One Deck for all: a new one compiles its shaders again.
    test('shows each picture at its corners, with each filter, on a map and on a globe', async () => {
      const videos = captureVideos({play: stayPaused});
      let deck!: Deck<any>;
      const viewState = {longitude: 0, latitude: 0, zoom: 5};
      const image = await render([new BasemapLayer({id: 'map', style: getVideoStyle()})], {
        view: new MapView({id: 'map'}),
        viewState,
        inspect: current => {
          deck = current;
        }
      });
      // Browsers decode the colors in their own ways, but all layers and canvases show the same.
      const canvasColors = getCanvasColors(videos[0]);
      getQuadrants(image).forEach((color, quadrant) => {
        expectColor(color, VIDEO_PICTURES[0][quadrant], COLOR_TOLERANCE);
        expectColor(color, canvasColors[quadrant], 1);
      });
      expectColor(pixel(image, 10, SIZE / 2), [255, 255, 255]);
      videos[0].currentTime = 1.5;
      await waitForFrame(deck, frame => isPictureShown(frame, VIDEO_PICTURES[1]));

      // Another filter needs another texture. One pixel of the video is 6 pixels wide at zoom 7.
      let linearCount = 0;
      const linearFrame = waitForFrame(deck, frame => {
        linearCount = countColors(frame);
        return pixel(frame, 0, SIZE / 4)[1] < 250;
      });
      deck.setProps({initialViewState: {...viewState, zoom: 7}});
      await linearFrame;
      const nearestFrame = waitForFrame(
        deck,
        frame => countColors(frame) > 0 && countColors(frame) < linearCount / 2
      );
      const nearestStyle = getVideoStyle({}, {paint: {'raster-resampling': 'nearest'}});
      deck.setProps({layers: [new BasemapLayer({id: 'map', style: nearestStyle})]});
      await nearestFrame;

      const globeFrame = waitForFrame(deck, frame => isPictureShown(frame, VIDEO_PICTURES[1]));
      deck.setProps({
        views: new GlobeView({id: 'globe', resolution: 10}),
        initialViewState: viewState,
        // A basemap with another id would open its style again, and a video of its own.
        layers: [new BasemapLayer({id: 'map', mode: 'globe', style: getVideoStyle()})]
      });
      await globeFrame;
      videos[0].currentTime = 0.5;
      await waitForFrame(deck, frame => isPictureShown(frame, VIDEO_PICTURES[0]));
      expect(videos).toHaveLength(1);
    });
  });
}
