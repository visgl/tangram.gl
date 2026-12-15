// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// deck.gl-community
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {Deck, _GlobeView as GlobeView, MapView, OrthographicView} from '@deck.gl/core';
import {webgl2Adapter} from '@luma.gl/core/webgl';
import {afterEach, describe, expect, test} from 'vitest';
import {getBasemapLayers} from '../src/index';

const SIZE = 128;
const CENTER = SIZE / 2;

let deck: Deck<any> | null = null;
let parent: HTMLDivElement | null = null;

afterEach(() => {
  deck?.finalize();
  deck = null;
  parent?.remove();
  parent = null;
});

/** The circle sublayer that a circle style layer draws for one point at the canvas center. */
function circleTile(paint: Record<string, unknown>, globeTileX?: number) {
  const layers = getBasemapLayers({
    idPrefix: 'test',
    mode: globeTileX === undefined ? 'map' : 'globe',
    zoom: 5,
    styleDefinition: {
      version: 8,
      sources: {tiles: {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']}},
      layers: [{id: 'points', type: 'circle', source: 'tiles', paint}]
    } as any
  });
  const vectorLayer: any = layers.find(layer => layer.id === 'test-tiles');
  // The props that the tile layer passes to each tile.
  const [sublayer] = vectorLayer.props.renderSubLayers({
    pickable: false,
    visible: true,
    opacity: 1,
    modelMatrix: null,
    coordinateSystem: 'default',
    coordinateOrigin: [0, 0, 0],
    extensions: [],
    highlightedObjectIndex: -1,
    highlightColor: [0, 0, 128, 128],
    wrapLongitude: false,
    id: `test-tiles-tile-${globeTileX ?? 'map'}`,
    data: [{type: 'Feature', geometry: {type: 'Point', coordinates: [0, 0]}, properties: {}}],
    tile: globeTileX === undefined ? {index: {x: 0, y: 0, z: 5}} : {
      index: {x: globeTileX, y: 16, z: 5},
      bbox: {west: (globeTileX - 16) * 11.25, east: (globeTileX - 15) * 11.25, north: 0, south: -11.1784}
    }
  });
  return sublayer;
}

/**
 * Renders layers on a white canvas and returns the first frame drawn after they load.
 *
 * The test timeout bounds the wait. Concurrent browser test files share one GPU process, so a
 * shorter limit here times out on a busy CI runner while the layers still load.
 */
function render(layers: unknown[], map: {bearing: number; globe?: boolean} | null = null) {
  parent = document.createElement('div');
  document.body.append(parent);
  return new Promise<ImageData>((resolve, reject) => {
    deck = new Deck({
      parent,
      width: SIZE,
      height: SIZE,
      useDevicePixels: false,
      deviceProps: {type: 'webgl', adapters: [webgl2Adapter]},
      onDeviceInitialized: device => expect(device.type).toBe('webgl'),
      // `circle-translate` is in pixels on the map's ground, so it is tested on a map.
      views: map?.globe ? new GlobeView() : map ? new MapView({id: 'map'}) : new OrthographicView({id: 'flat'}),
      initialViewState: map
        ? {longitude: 0, latitude: 0, zoom: 5, bearing: map.bearing}
        : {target: [0, 0, 0], zoom: 0},
      layers: layers as any,
      onAfterRender: () => {
        const loaded = (deck as any)?.layerManager?.getLayers() || [];
        if (!loaded.length || loaded.some((layer: any) => !layer.isLoaded)) {
          // Draw again in the next frame, so that the wait never depends on a frame that deck draws
          // by itself.
          window.requestAnimationFrame(() => deck?.redraw('load'));
          return;
        }
        const copy = document.createElement('canvas');
        copy.width = SIZE;
        copy.height = SIZE;
        const context = copy.getContext('2d')!;
        context.fillStyle = '#ffffff';
        context.fillRect(0, 0, SIZE, SIZE);
        context.drawImage(deck!.getCanvas()!, 0, 0);
        resolve(context.getImageData(0, 0, SIZE, SIZE));
      },
      onError: error => {
        reject(error);
      }
    });
  });
}

function pixel(image: ImageData, x: number, y: number): number[] {
  const i = (y * SIZE + x) * 4;
  return [image.data[i], image.data[i + 1], image.data[i + 2]];
}

function expectColor(actual: number[], expected: number[], tolerance = 2) {
  for (let i = 0; i < 3; i++) {
    expect(Math.abs(actual[i] - expected[i])).toBeLessThanOrEqual(tolerance);
  }
}

const RED = [255, 0, 0];
const BLUE = [0, 0, 255];
const WHITE = [255, 255, 255];

describe('circle layers in the browser', () => {
  test('draws the stroke outside circle-radius', async () => {
    const image = await render([
      circleTile({
        'circle-radius': 20,
        'circle-color': '#ff0000',
        'circle-stroke-width': 8,
        'circle-stroke-color': '#0000ff'
      })
    ]);
    expectColor(pixel(image, CENTER, CENTER), RED);
    // Inside the radius: fill.
    expectColor(pixel(image, CENTER + 17, CENTER), RED);
    // The middle of the stroke, at radius + width / 2.
    expectColor(pixel(image, CENTER + 24, CENTER), BLUE);
    // Past radius + width: background.
    expectColor(pixel(image, CENTER + 31, CENTER), WHITE);
  });

  test('circle-blur fades the outer fraction of the circle', async () => {
    const image = await render([
      circleTile({'circle-radius': 40, 'circle-color': '#000000', 'circle-blur': 0.5})
    ]);
    const red = (x: number) => pixel(image, CENTER + x, CENTER)[0];
    // Inside 1 - blur of the radius: opaque.
    expect(red(10)).toBeLessThanOrEqual(2);
    // Halfway through the blur, smoothstep gives half the alpha.
    expect(Math.abs(red(30) - 128)).toBeLessThanOrEqual(12);
    // The alpha keeps falling toward the edge.
    expect(red(36)).toBeGreaterThan(red(30));
    expect(red(30)).toBeGreaterThan(red(24));
    // Without blur, the same point is opaque.
    deck?.finalize();
    deck = null;
    parent?.remove();
    const sharp = await render([circleTile({'circle-radius': 40, 'circle-color': '#000000'})]);
    expect(pixel(sharp, CENTER + 30, CENTER)[0]).toBeLessThanOrEqual(2);
  });

  test('a positive circle-translate y moves the circle down the screen', async () => {
    const image = await render(
      [circleTile({'circle-radius': 6, 'circle-color': '#ff0000', 'circle-translate': [0, 30]})],
      {bearing: 0}
    );
    expectColor(pixel(image, CENTER, CENTER + 30), RED);
    expectColor(pixel(image, CENTER, CENTER), WHITE);
    expectColor(pixel(image, CENTER, CENTER - 30), WHITE);
  });

  test('on a map turned 90 degrees, a map anchor turns the offset and a viewport anchor does not', async () => {
    const paint = {'circle-radius': 6, 'circle-color': '#ff0000', 'circle-translate': [0, 30]};
    // With east up on screen, south is to the right: a map offset of 30 px south is 30 px right.
    const map = await render([circleTile(paint)], {bearing: 90});
    expectColor(pixel(map, CENTER + 30, CENTER), RED);
    expectColor(pixel(map, CENTER, CENTER + 30), WHITE);
    deck?.finalize();
    deck = null;
    parent?.remove();
    const viewport = await render(
      [circleTile({...paint, 'circle-translate-anchor': 'viewport'})],
      {bearing: 90}
    );
    expectColor(pixel(viewport, CENTER, CENTER + 30), RED);
    expectColor(pixel(viewport, CENTER + 30, CENTER), WHITE);
  });
});

test('a translucent circle on a shared globe tile edge draws once', async () => {
  const paint = {'circle-color': '#ff0000', 'circle-opacity': 0.5, 'circle-radius': 10};
  const layers = [circleTile(paint, 15), circleTile(paint, 16)].filter(Boolean);
  const image = await render(layers, {bearing: 0, globe: true});
  // On white, one coat of half-transparent red leaves 127 green. Two leave 63.
  expectColor(pixel(image, CENTER, CENTER), [255, 127, 127]);
});
