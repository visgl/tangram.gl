// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {Deck, MapView} from '@deck.gl/core';
import {webgl2Adapter} from '@luma.gl/core/webgl';
import {afterEach, describe, expect, test} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {createStableFrameWait, readFrame} from './stable-frame';
import {defineStyleTransitionTests} from './style-transition-tests';

// A paint value that a new style object changes by diff goes to its new value over the style's
// `transition`, as in MapLibre GL JS. The test sets the time of deck.gl's timeline, the clock of
// the transition, and reads the frames drawn at that time.

const WIDTH = 256;
const HEIGHT = 128;

let deck: Deck<any> | null = null;
let parent: HTMLDivElement | null = null;
/** Called with each frame that the deck draws, in `onAfterRender`. */
let onFrame: (() => void) | null = null;
// A basemap draws no sublayers until its style resolves.
const stableFrames = createStableFrameWait({getDeck: () => deck, width: WIDTH, height: HEIGHT, minLayers: 3});

afterEach(() => {
  deck?.finalize();
  deck = null;
  parent?.remove();
  parent = null;
  onFrame = null;
  stableFrames.cancel();
});

/** The left half of each tile is water. */
async function fetchTile() {
  return [
    {
      type: 'Feature',
      properties: {layerName: 'water'},
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [0, 0],
            [0.5, 0],
            [0.5, 1],
            [0, 1],
            [0, 0]
          ]
        ]
      }
    }
  ];
}

/** A style of a white background and the water in `water`. */
function createStyle(water: string): any {
  return {
    version: 8,
    transition: {duration: 1000, delay: 0},
    sources: {tiles: {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']}},
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#ffffff'}},
      {id: 'water', type: 'fill', source: 'tiles', 'source-layer': 'water', paint: {'fill-color': water}}
    ]
  };
}

/** A red point near each corner of each tile: the corners at the middle of the view show. */
async function fetchPointTile() {
  return [0.95, 0.05].flatMap(x =>
    [0.95, 0.05].map(y => ({
      type: 'Feature',
      properties: {layerName: 'places', color: '#ff0000'},
      geometry: {type: 'Point', coordinates: [x, y]}
    }))
  );
}

/** A white background and a circle in the color of each point, with `opacity`. */
function createCircleLayer(opacity: number): BasemapLayer {
  const style = {
    version: 8,
    transition: {duration: 1000, delay: 0},
    sources: {tiles: {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']}},
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#ffffff'}},
      {
        id: 'places',
        type: 'circle',
        source: 'tiles',
        'source-layer': 'places',
        paint: {'circle-color': ['get', 'color'], 'circle-radius': 12, 'circle-opacity': opacity}
      }
    ]
  };
  return new BasemapLayer({id: 'basemap', mode: 'map', fetch: fetchPointTile, style} as any);
}

function createLayer(water: string): BasemapLayer {
  return new BasemapLayer({id: 'basemap', mode: 'map', fetch: fetchTile, style: createStyle(water)} as any);
}

function createDeck(layer: BasemapLayer): void {
  parent = document.createElement('div');
  document.body.append(parent);
  deck = new Deck({
    parent,
    width: WIDTH,
    height: HEIGHT,
    useDevicePixels: false,
    deviceProps: {type: 'webgl', adapters: [webgl2Adapter]},
    onDeviceInitialized: device => expect(device.type).toBe('webgl'),
    views: new MapView({id: 'map'}),
    viewState: {longitude: 0, latitude: 0, zoom: 1, pitch: 0, bearing: 0} as any,
    layers: [layer],
    ...stableFrames.deckProps,
    onAfterRender: () => {
      stableFrames.deckProps.onAfterRender();
      onFrame?.();
    },
    onError: error => {
      stableFrames.fail(error);
    }
  });
}

/** The timeline of the deck, which deck.gl's transitions read their time from. */
function getTimeline(): any {
  return (deck as any).layerManager.context.timeline;
}

/**
 * The second frame drawn from now. The timeline is paused: the transition keeps the layers
 * updating at each frame, and each frame is drawn at the time of the timeline.
 */
function frameAtTimelineTime(): Promise<ImageData> {
  return new Promise(resolve => {
    let frames = 0;
    onFrame = () => {
      if (++frames === 2) {
        onFrame = null;
        resolve(readFrame(deck!, WIDTH, HEIGHT));
      }
    };
  });
}

/** The data of each drawn layer, by layer id. */
function getDrawnData(): Map<string, unknown> {
  const layers = (deck as any).layerManager.getLayers();
  return new Map(
    layers
      .filter((layer: any) => !layer.isComposite && layer.id.includes('water'))
      .map((layer: any) => [layer.id, layer.props.data])
  );
}

/** The number of pixels within `tolerance` of `[r, g, b]`. */
function countColor(image: ImageData, [r, g, b]: number[], tolerance = 8): number {
  let count = 0;
  for (let i = 0; i < image.data.length; i += 4) {
    if (
      Math.abs(image.data[i] - r) <= tolerance &&
      Math.abs(image.data[i + 1] - g) <= tolerance &&
      Math.abs(image.data[i + 2] - b) <= tolerance
    ) {
      count++;
    }
  }
  return count;
}

/**
 * The frame drawn once the style, the tiles and any transition are done: a ready frame (no layer
 * update pending, every layer loaded) the same as the two ready frames before it. On CI, a test
 * that runs in the same page at the same time can hold the main thread for seconds, and the deck
 * then draws a frame only every few seconds: the wait asks for few frames, and has time for them.
 */
function settledFrame(): Promise<ImageData> {
  return stableFrames.waitForStableFrame({
    frames: 2,
    isSame: (a, b) => a.data.every((value, i) => value === b.data[i]),
    timeout: 50_000
  });
}

const RED = [255, 0, 0];
const PURPLE = [128, 0, 128];
const BLUE = [0, 0, 255];

describe('paint transitions in the browser', () => {
  test('a changed fill color goes to its new value over the style transition', async () => {
    createDeck(createLayer('#ff0000'));
    const first = await settledFrame();
    const water = countColor(first, RED);
    expect(water).toBeGreaterThan(1000);

    const timeline = getTimeline();
    timeline.pause();
    const start = timeline.getTime();
    deck!.setProps({layers: [createLayer('#0000ff')]});
    expect(countColor(await frameAtTimelineTime(), RED)).toBe(water);

    // Half of the duration is half of the way on the ease-in-out curve.
    timeline.setTime(start + 500);
    const middle = await frameAtTimelineTime();
    expect(countColor(middle, PURPLE)).toBeCloseTo(water, -2);
    expect(countColor(middle, RED)).toBe(0);
    const middleData = getDrawnData();
    expect(middleData.size).toBeGreaterThan(0);

    timeline.setTime(start + 1000);
    const last = await settledFrame();
    expect(countColor(last, BLUE)).toBeCloseTo(water, -2);
    expect((deck as any).layerManager.needsUpdate()).toBeFalsy();
    // The frames of the transition keep the features of the water: they are not drawn again.
    const lastData = getDrawnData();
    expect([...lastData.keys()]).toEqual([...middleData.keys()]);
    for (const [id, data] of lastData) {
      expect(data).toBe(middleData.get(id));
    }
  }, 120_000);

  test('a changed opacity changes the colors of circles with a per-feature color', async () => {
    createDeck(createCircleLayer(1));
    const first = await settledFrame();
    const circles = countColor(first, RED);
    expect(circles).toBeGreaterThan(100);

    const timeline = getTimeline();
    timeline.pause();
    const start = timeline.getTime();
    deck!.setProps({layers: [createCircleLayer(0.2)]});
    await frameAtTimelineTime();

    // The edges of the circles are antialiased, and an edge pixel of a pale circle is near the color of
    // the circle. The tolerance follows the opacity, so that each count has the same edge pixels.
    // Half of the way from an opacity of 1 to 0.2 is 0.6: red at 0.6 over white.
    timeline.setTime(start + 500);
    const middle = await frameAtTimelineTime();
    expect(countColor(middle, [255, 102, 102], 8 * 0.6)).toBeCloseTo(circles, -2);
    expect(countColor(middle, RED)).toBe(0);

    // Red at 0.2 over white.
    timeline.setTime(start + 1000);
    const last = await settledFrame();
    expect(countColor(last, [255, 204, 204], 8 * 0.2)).toBeCloseTo(circles, -2);
    expect(countColor(last, RED)).toBe(0);
  }, 120_000);
});

// The rendering suite runs these tests on WebGL and WebGPU too.
defineStyleTransitionTests({deviceType: 'webgl', adapters: [webgl2Adapter]});
