// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * Compares a style updated in place of another with MapLibre GL JS's render of the new style. The
 * `BasemapLayer` first draws the scene's background and water, and then a copy of them with a new
 * water color. The update loads nothing, and must draw what MapLibre draws from the new style.
 */

import type {Deck} from '@deck.gl/core';
import {expect, test} from 'vitest';
import type {StableFrameOptions} from '../stable-frame';
import {loadReferenceStyle} from './fixtures';
import {isTileFeatures} from '../../src/tile-features';
import {toGray} from '../../../../dev/basemap-conformance/src/metrics';
import {renderBasemapLayer, renderMapLibre} from './renderers';
import {DEFAULT_SCENES, VIEWPORT} from './scenes';

const SCENE = DEFAULT_SCENES.find(scene => scene.id === 'europe-liberty-z5.2')!;
const WATER = '#ff00ff';

/**
 * Gives the deck's basemap `style`, and reads the frame drawn once its layers have loaded, with the
 * number of resources requested in between.
 */
async function updateStyle(
  deck: Deck<any>,
  style: unknown,
  waitForStableFrame: (options: StableFrameOptions) => Promise<ImageData>
): Promise<{pixels: Uint8ClampedArray; requests: number}> {
  const requests = performance.getEntriesByType('resource').length;
  const [basemap] = deck.props.layers as any[];
  deck.setProps({layers: [basemap.clone({style})]});
  const {data: pixels} = await waitForStableFrame({frames: 4, timeout: 30_000});
  return {pixels, requests: performance.getEntriesByType('resource').length - requests};
}

function getMeanDifference(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  const {width, height} = VIEWPORT;
  const grayA = toGray(a, width, height).data;
  const grayB = toGray(b, width, height).data;
  let sum = 0;
  for (let i = 0; i < grayA.length; i++) {
    sum += Math.abs(grayA[i] - grayB[i]);
  }
  return sum / grayA.length;
}

/** The number of pixels in the new water color. */
function countWater(pixels: Uint8ClampedArray): number {
  let count = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    if (pixels[i] > 200 && pixels[i + 1] < 60 && pixels[i + 2] > 200) count++;
  }
  return count;
}

/**
 * The mean difference from MapLibre's pixels after the update, in gray levels of 255. The update
 * and a new `BasemapLayer` of the new style both measure 0.06; the old water color measures 2.6.
 */
const MAX_MEAN_DIFFERENCE = 0.5;

test('a new water color draws as MapLibre draws the new style, and loads nothing', async () => {
  // The background and the fills of the water only: the update, not the labels, is measured.
  const style = await loadReferenceStyle(SCENE.style);
  style.layers = style.layers.filter(
    (layer: {id: string}) => layer.id === 'background' || layer.id === 'water'
  );
  const updated = structuredClone(style);
  const water = updated.layers.find((layer: any) => layer.id === 'water');
  expect(water.type).toBe('fill');
  water.paint = {...water.paint, 'fill-color': WATER};
  // The final frame is measured: the change applies at once, without a paint transition.
  updated.transition = {duration: 0, delay: 0};

  const reference = await renderMapLibre(structuredClone(updated), SCENE);
  let update: {pixels: Uint8ClampedArray; requests: number} | null = null;
  const before = await renderBasemapLayer(
    structuredClone(style),
    SCENE,
    {},
    {
      onRendered: async (deck, waitForStableFrame) => {
        update = await updateStyle(deck, structuredClone(updated), waitForStableFrame);
      }
    }
  );
  expect(before.problems).toEqual([]);
  expect(countWater(before.pixels)).toBe(0);
  const {pixels, requests} = update!;
  expect(requests).toBe(0);
  // The water of the update is MapLibre's, within 5%.
  const referenceWater = countWater(reference.pixels);
  expect(referenceWater).toBeGreaterThan(5000);
  expect(Math.abs(countWater(pixels) - referenceWater)).toBeLessThan(referenceWater * 0.05);
  expect(getMeanDifference(pixels, reference.pixels)).toBeLessThan(MAX_MEAN_DIFFERENCE);
}, 120_000);

/** The number of pixels of a square of a GeoJSON source, in yellow. */
function countSquare(pixels: Uint8ClampedArray): number {
  let count = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    if (pixels[i] > 200 && pixels[i + 1] > 200 && pixels[i + 2] < 60) count++;
  }
  return count;
}

/** The water of a vector source and a square of a GeoJSON source, with the same filter. */
async function loadFilteredStyle(filter: boolean): Promise<any> {
  const style = await loadReferenceStyle(SCENE.style);
  style.layers = style.layers.filter(({id}: {id: string}) => id === 'background' || id === 'water');
  const water = style.layers.find(({id}: any) => id === 'water');
  water.filter = filter;
  water.paint = {'fill-color': WATER};
  const [lng, lat] = SCENE.center;
  const [west, south, east, north] = [lng - 2, lat - 2, lng + 2, lat + 2];
  style.sources.square = {
    type: 'geojson',
    data: {
      type: 'Polygon',
      coordinates: [[[west, south], [east, south], [east, north], [west, north], [west, south]]]
    }
  };
  style.layers.push({
    id: 'square',
    type: 'fill',
    source: 'square',
    filter,
    paint: {'fill-color': '#ffff00'}
  });
  return style;
}

test.each([
  {filter: true, thread: 'a worker'},
  {filter: false, thread: 'a worker'},
  {filter: true, thread: 'the main thread'},
  {filter: false, thread: 'the main thread'}
])(
  'a filter of $filter, new or after the other value, draws as in MapLibre with filters in $thread',
  async ({filter, thread}) => {
    const reference = await renderMapLibre(await loadFilteredStyle(filter), SCENE);
    const counts = [countWater(reference.pixels), countSquare(reference.pixels)];
    for (const count of counts) {
      if (filter) expect(count).toBeGreaterThan(2000);
      else expect(count).toBe(0);
    }
    // The tile worker filters the vector tiles, but not those of an application with `onTileLoad`.
    // The `loadOptions` replace the `mvt.workerUrl` of `renderBasemapLayer`, whose worker only decodes.
    const isInWorker = thread === 'a worker';
    const props = isInWorker
      ? {loadOptions: {}}
      : {loadOptions: {core: {worker: false}}, onTileLoad: () => {}};
    const next = await loadFilteredStyle(filter);
    const other = await loadFilteredStyle(!filter);
    for (const style of [next, other]) {
      style.transition = {duration: 0, delay: 0};
    }
    let update: Uint8ClampedArray | null = null;
    const first = await renderBasemapLayer(structuredClone(next), SCENE, props);
    const before = await renderBasemapLayer(
      other,
      SCENE,
      props,
      {
        onRendered: async (deck, waitForStableFrame) => {
          const [basemap] = (deck as any).layerManager.getLayers();
          const {tilesets, resolvedStyle} = basemap.state;
          const {tiles} = tilesets.get(resolvedStyle.sources.openmaptiles);
          const contents = tiles.filter((tile: any) => tile.content).map(({content}: any) => content);
          expect(contents.length).toBeGreaterThan(0);
          expect(contents.every((content: any) => isTileFeatures(content) === isInWorker)).toBe(true);
          update = (await updateStyle(deck, structuredClone(next), waitForStableFrame)).pixels;
        }
      }
    );
    expect([...first.problems, ...before.problems]).toEqual([]);
    expect(countWater(before.pixels) > 0).toBe(!filter);
    expect(countSquare(before.pixels) > 0).toBe(!filter);
    for (const pixels of [first.pixels, update!]) {
      expect(getMeanDifference(pixels, reference.pixels)).toBeLessThan(MAX_MEAN_DIFFERENCE);
      [countWater(pixels), countSquare(pixels)].forEach((count, index) =>
        expect(Math.abs(count - counts[index])).toBeLessThanOrEqual(counts[index] * 0.05)
      );
    }
  },
  120_000
);
