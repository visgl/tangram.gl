// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * `heatmap` layers on a globe and in a projected view. On a globe the kernels lie on the sphere,
 * and the render is compared with MapLibre GL JS's globe. In a deck.gl `_CustomProjectionView`,
 * which MapLibre does not have, a kernel is drawn at the projected place of its point, with the
 * radius of MapLibre's kernel.
 */

import {afterEach, describe, expect, test} from 'vitest';
import {
  Deck,
  _CustomProjectionView as CustomProjectionView,
  _GlobeView as GlobeView,
  type Layer
} from '@deck.gl/core';
import {webgpuAdapter} from '@luma.gl/core/webgpu';
import {webgl2Adapter} from '@luma.gl/core/webgl';
import {BasemapLayer} from '../src/index';
import {setGeoJsonWorkerEnabled} from '../src/geojson-source';
import {renderMapLibre} from './reference-render/renderers';
import {VIEWPORT} from './reference-render/scenes';
import {createStableFrameWait} from './stable-frame';
import {
  CONUS_ALBERS_PROJ,
  getProjectedPixel,
  projectConusAlbers
} from '../../../test/projection-reference';

declare const __TEST_DEVICE__: 'webgl' | 'webgpu';
const deviceType = typeof __TEST_DEVICE__ === 'undefined' ? 'webgl' : __TEST_DEVICE__;
const SIZE = VIEWPORT.width;
const BACKGROUND = [0x1d, 0x27, 0x33];

let deck: Deck<any> | null = null;
let parent: HTMLDivElement | null = null;
// The basemap has resolved its style, and every tile layer has selected its tiles.
const stableFrames = createStableFrameWait({
  getDeck: () => deck,
  width: SIZE,
  background: '#ffffff',
  isReady: current => {
    const layers = (current as any).layerManager.getLayers();
    const basemap = layers.find((candidate: any) => candidate.id === 'basemap');
    const tileLayers = layers.filter((candidate: any) => candidate.state?.tileset);
    return (
      Boolean(basemap?.state?.resolvedStyle) &&
      tileLayers.length > 0 &&
      tileLayers.every((candidate: any) => candidate.state.tileset.selectedTiles)
    );
  }
});

afterEach(() => {
  deck?.finalize();
  deck = null;
  stableFrames.cancel();
  parent?.remove();
  parent = null;
});

/** Renders `layer` in `view` once its tiles are drawn, and returns the pixels on white. */
function render(layer: Layer, view: any, viewState: Record<string, unknown>) {
  parent = document.createElement('div');
  parent.style.cssText = `position: absolute; left: 0; top: 0; width: ${SIZE}px; height: ${SIZE}px;`;
  document.body.append(parent);
  return new Promise<Uint8ClampedArray>((resolve, reject) => {
    stableFrames
      .waitForStableFrame({frames: 5, timeout: 60_000})
      .then(image => resolve(image.data), reject);
    deck = new Deck({
      parent: parent!,
      width: SIZE,
      height: SIZE,
      useDevicePixels: false,
      deviceProps: {type: deviceType, adapters: [deviceType === 'webgpu' ? webgpuAdapter : webgl2Adapter]},
      onDeviceInitialized: device => expect(device.type).toBe(deviceType),
      views: view,
      initialViewState: viewState as any,
      layers: [layer],
      ...stableFrames.deckProps,
      onError: error => {
        stableFrames.cancel();
        reject(error);
      }
    });
  });
}

function isColored(pixels: Uint8ClampedArray, index: number): boolean {
  return (
    Math.abs(pixels[index] - BACKGROUND[0]) +
      Math.abs(pixels[index + 1] - BACKGROUND[1]) +
      Math.abs(pixels[index + 2] - BACKGROUND[2]) >
    6
  );
}

function getStyle(features: unknown[], paint: Record<string, unknown>, globe = false): any {
  return {
    version: 8,
    ...(globe ? {projection: {type: 'globe'}} : {}),
    sources: {points: {type: 'geojson', data: {type: 'FeatureCollection', features}}},
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#1d2733'}},
      {id: 'heatmap', type: 'heatmap', source: 'points', paint}
    ]
  };
}

function point(coordinates: number[]) {
  return {type: 'Feature', properties: {}, geometry: {type: 'Point', coordinates}};
}

/** Whether a pixel is outside the globe, where the page is white, or at most two pixels from there. */
function isAtGlobeEdge(pixels: Uint8ClampedArray, index: number): boolean {
  const x = (index / 4) % SIZE;
  const y = Math.floor(index / 4 / SIZE);
  for (let row = Math.max(0, y - 2); row <= Math.min(SIZE - 1, y + 2); row++) {
    for (let column = Math.max(0, x - 2); column <= Math.min(SIZE - 1, x + 2); column++) {
      const start = (row * SIZE + column) * 4;
      if (pixels[start] + pixels[start + 1] + pixels[start + 2] === 3 * 255) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Renders `features` on MapLibre GL JS's globe and on deck.gl's. Of the pixels that either renderer
 * colors, returns the number, the share that both color, and the differences in increasing order.
 * The edge of MapLibre GL JS's globe is left out, because it draws that without antialiasing.
 */
async function compareGlobes(
  features: unknown[],
  paint: Record<string, unknown>,
  {latitude, zoom}: {latitude: number; zoom: number}
) {
  const style = getStyle(features, paint, true);
  const scene = {id: 'heatmap-globe', style: 'ofm-positron', center: [0, latitude], zoom};
  const reference = (await renderMapLibre(structuredClone(style), scene as any)).pixels;
  const candidate = await render(
    new BasemapLayer({id: 'basemap', style: structuredClone(style), mode: 'globe'}),
    new GlobeView({resolution: 10} as any),
    {longitude: 0, latitude, zoom}
  );
  let both = 0;
  const differences: number[] = [];
  for (let index = 0; index < reference.length; index += 4) {
    if (isAtGlobeEdge(reference, index)) {
      continue;
    }
    const inReference = isColored(reference, index);
    const inCandidate = isColored(candidate, index);
    if (inReference && inCandidate) {
      both++;
    }
    if (inReference || inCandidate) {
      differences.push(
        [0, 1, 2].reduce(
          (sum, channel) => sum + Math.abs(reference[index + channel] - candidate[index + channel]),
          0
        )
      );
    }
  }
  differences.sort((a, b) => a - b);
  return {colored: differences.length, bothShare: both / differences.length, differences};
}

/**
 * Allows a rounding difference in 99% of the pixels that either renderer colors: at most 2 of 765 on
 * a GPU, and 4 with a software renderer.
 */
function expectSameHeatmap({colored, bothShare, differences}: Awaited<ReturnType<typeof compareGlobes>>) {
  expect(colored, 'pixels either renderer colors').toBeGreaterThan(10_000);
  expect(bothShare, 'share of colored pixels both color').toBeGreaterThan(0.999);
  expect(differences[Math.floor(colored * 0.99)], '99th percentile difference').toBeLessThanOrEqual(6);
}

describe('heatmap on a globe', () => {
  // MapLibre scales the kernels of a globe by the view center's latitude.
  test.each([0, 50])('draws on the sphere as MapLibre GL JS does, centered at latitude %d', async latitude => {
    // Two clusters of points at the view center and one off it, where the sphere is turned.
    const features = [];
    for (let index = 0; index < 60; index++) {
      const angle = index * 2.39996;
      const distance = 3 * Math.sqrt(index / 60);
      features.push(point([distance * Math.cos(angle) - 4, distance * Math.sin(angle) + 2 + latitude]));
      if (index % 3 === 0) {
        features.push(point([distance * Math.cos(angle) + 22, distance * Math.sin(angle) - 18 + latitude]));
      }
    }
    const comparison = await compareGlobes(
      features,
      {'heatmap-radius': 25, 'heatmap-intensity': 0.4},
      {latitude, zoom: 2.5}
    );
    expectSameHeatmap(comparison);
  }, 120_000);

  test('hides the points behind the globe, as MapLibre GL JS does', async () => {
    // The whole globe is in the view, with points at the same distance from each other on it.
    const features = Array.from({length: 150}, (_, index) =>
      point([
        ((index * 137.50776) % 360) - 180,
        (Math.asin((2 * index + 1) / 150 - 1) * 180) / Math.PI
      ])
    );
    const comparison = await compareGlobes(
      features,
      {'heatmap-radius': 20, 'heatmap-intensity': 1},
      {latitude: 0, zoom: 1}
    );
    expectSameHeatmap(comparison);
  }, 120_000);
});

describe('heatmap in a projected view', () => {
  test('draws a kernel at the projected place of its point', async () => {
    setGeoJsonWorkerEnabled(false);
    const center = [-80, 40];
    const lngLat = [-79.97, 40.01];
    const radius = 20;
    // Colored where the density is at least 0.01: a disc of radius 0.908 * `heatmap-radius`.
    const style = getStyle([point(lngLat)], {
      'heatmap-radius': radius,
      'heatmap-color': ['step', ['heatmap-density'], 'rgba(0, 0, 0, 0)', 0.01, '#ff0000']
    });
    const view = {center, zoom: 9, width: SIZE, height: SIZE};
    const pixels = await render(
      new BasemapLayer({id: 'basemap', style}),
      new CustomProjectionView({id: 'projected', crs: CONUS_ALBERS_PROJ} as any),
      {center: [center[0], center[1], 0], zoom: view.zoom}
    );
    let count = 0;
    let sumX = 0;
    let sumY = 0;
    for (let y = 0; y < SIZE; y++) {
      for (let x = 0; x < SIZE; x++) {
        const index = (y * SIZE + x) * 4;
        if (pixels[index] > 200 && pixels[index + 1] < 60) {
          count++;
          sumX += x + 0.5;
          sumY += y + 0.5;
        }
      }
    }
    const [expectedX, expectedY] = getProjectedPixel(projectConusAlbers, lngLat, view);
    const expectedArea = Math.PI * (radius * Math.sqrt(Math.log(0.3989422804014327 / 0.01) / 4.5)) ** 2;
    expect(Math.abs(count - expectedArea) / expectedArea).toBeLessThan(0.1);
    expect(Math.abs(sumX / count - expectedX)).toBeLessThan(1.5);
    expect(Math.abs(sumY / count - expectedY)).toBeLessThan(1.5);
  }, 120_000);
});
