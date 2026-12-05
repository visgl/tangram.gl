// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {Deck, MapView, type Layer} from '@deck.gl/core';
import {webgl2Adapter} from '@luma.gl/core/webgl';
import {webgpuAdapter} from '@luma.gl/core/webgpu';
import {afterEach, beforeEach, describe, expect, test} from 'vitest';
import {commands} from 'vitest/browser';
import {BasemapLayer} from '../../modules/basemap-layers/src/basemap-layer';

declare const __TEST_DEVICE__: 'webgl' | 'webgpu';

/**
 * A style's `terrain` draws the basemap on the same surface on the backend of the test lane as on
 * WebGL. Each case draws a color relief on the terrain of one synthetic DEM tile, in a pitched
 * view, on WebGL and on the lane's backend, and compares every pixel. A flat render shows that the
 * terrain changes the frame by more than the comparison accepts.
 */

const SIZE = 256;
/**
 * The DEM tile drawn by default: 256-pixel tiles of zoom 9 are drawn 256 pixels wide at map zoom 8,
 * one zoom below the tile's.
 */
const TILE = {x: 90, y: 190, z: 9};
const DEM_URL = 'https://dem.test/{z}/{x}/{y}.png';
const BACKGROUND = [128, 128, 128];
const RELIEF_COLOR = ['interpolate', ['linear'], ['elevation'], 0, '#0b6623', 2000, '#e8d68f', 6000, '#ffffff'];

/** The center of a tile, so that the tile fills the canvas. */
function getTileCenter(tile: typeof TILE): [number, number] {
  const count = 2 ** tile.z;
  const longitude = ((tile.x + 0.5) / count) * 360 - 180;
  const latitude =
    (Math.atan(Math.sinh(Math.PI * (1 - (2 * (tile.y + 0.5)) / count))) * 180) / Math.PI;
  return [longitude, latitude];
}

/** Elevations in meters: a high hill at the center of the tile, and a smaller one to the east. */
function getElevation(x: number, y: number): number {
  const hills = [
    [128, 128, 6000, 40],
    [200, 90, 3000, 20]
  ];
  let elevation = 0;
  for (const [cx, cy, height, radius] of hills) {
    elevation += height * Math.exp(-((x - cx) ** 2 + (y - cy) ** 2) / (2 * radius ** 2));
  }
  return elevation;
}

/** The DEM tile, a terrarium-encoded PNG. */
async function createDemTile(): Promise<Blob> {
  const canvas = new OffscreenCanvas(SIZE, SIZE);
  const context = canvas.getContext('2d')!;
  const image = context.createImageData(SIZE, SIZE);
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      // Terrarium: elevation = R * 256 + G + B / 256 - 32768.
      const value = getElevation(x, y) + 32768;
      const index = (y * SIZE + x) * 4;
      image.data[index] = Math.floor(value / 256);
      image.data[index + 1] = Math.floor(value) % 256;
      image.data[index + 2] = Math.floor((value - Math.floor(value)) * 256);
      image.data[index + 3] = 255;
    }
  }
  context.putImageData(image, 0, 0);
  return canvas.convertToBlob({type: 'image/png'});
}

type TerrainCase = {
  id: string;
  /** The terrain's exaggeration, or null for a style without terrain. */
  exaggeration: number | null;
  pitch: number;
  bearing: number;
  /** The DEM tile, `TILE` by default. */
  tile?: typeof TILE;
};

const CASES: TerrainCase[] = [
  {id: 'pitched 50°', exaggeration: 1, pitch: 50, bearing: 0},
  {id: 'pitched 60°, turned 40°, exaggeration 2', exaggeration: 2, pitch: 60, bearing: 40},
  // From zoom 10, the mesh positions are relative to the tile's center (`lnglat-offsets`). The
  // tile is 8 times smaller than `TILE`: so are its elevations.
  {
    id: 'zoom 12 tile, relative positions',
    exaggeration: 0.125,
    pitch: 50,
    bearing: 20,
    tile: {x: 3413, y: 1638, z: 12}
  }
];

/**
 * The most the mean color may differ from WebGL's, per channel, in 0-255, and the most the median
 * and the 99th percentile pixel may differ, as the sum of their RGB differences.
 */
const MEAN_TOLERANCE = 2;
const MEDIAN_PIXEL_TOLERANCE = 3;
const P99_PIXEL_TOLERANCE = 40;

let deck: Deck<any> | null = null;
let canvas: HTMLCanvasElement | null = null;
let errors: string[] = [];

function release() {
  deck?.finalize();
  deck = null;
  canvas?.remove();
  canvas = null;
}

beforeEach(() => commands.startRenderingDiagnostics());
afterEach(async () => {
  try {
    expect(errors).toEqual([]);
    // Also no `Illegal parameter` of luma.gl: the tile layers' parameters are valid on WebGPU.
    expect(await commands.renderingDiagnostics()).toEqual([]);
  } finally {
    errors = [];
    release();
  }
});

const wait = (milliseconds: number) => new Promise(resolve => setTimeout(resolve, milliseconds));

/**
 * Draws a color relief on the terrain of the DEM tile on `deviceType`, and returns the first frame
 * that stays the same after the tile has loaded and, on WebGPU, after the pipelines compile.
 */
async function render(
  deviceType: 'webgl' | 'webgpu',
  demTile: Blob,
  {exaggeration, pitch, bearing, tile = TILE}: TerrainCase
): Promise<ImageData> {
  release();
  const fetches: string[] = [];
  const tileUrl = DEM_URL.replace('{z}', String(tile.z))
    .replace('{x}', String(tile.x))
    .replace('{y}', String(tile.y));
  // Tiles other than the case's tile are empty: tiles without data.
  const fetchTile = async (url: string) => {
    fetches.push(url);
    return new Response(url === tileUrl ? demTile : new Blob([]));
  };
  const style = {
    version: 8,
    sources: {
      dem: {type: 'raster-dem', tiles: [DEM_URL], encoding: 'terrarium', tileSize: 256, maxzoom: tile.z}
    },
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': `rgb(${BACKGROUND})`}},
      {id: 'relief', type: 'color-relief', source: 'dem', paint: {'color-relief-color': RELIEF_COLOR}}
    ],
    ...(exaggeration === null ? {} : {terrain: {source: 'dem', exaggeration}})
  };
  const [longitude, latitude] = getTileCenter(tile);
  canvas = document.createElement('canvas');
  canvas.style.cssText = `position: absolute; left: 0; top: 0; width: ${SIZE}px; height: ${SIZE}px;`;
  document.body.append(canvas);
  const target = canvas;
  let frames = 0;
  let drawnOn = '';
  let capture: ((image: string) => void) | null = null;
  const current = new Deck<any>({
    canvas,
    width: SIZE,
    height: SIZE,
    useDevicePixels: false,
    deviceProps: {
      type: deviceType,
      adapters: [webgl2Adapter, webgpuAdapter],
      webgl: {preserveDrawingBuffer: true}
    } as any,
    views: new MapView({id: 'map'}),
    viewState: {longitude, latitude, zoom: tile.z - 1, pitch, bearing},
    layers: [
      new BasemapLayer({id: 'basemap', mode: 'map', style: style as any, loadOptions: {fetch: fetchTile}})
    ],
    onDeviceInitialized: device => {
      drawnOn = device.type;
    },
    onError: error => {
      errors.push(String(error?.message ?? error));
    },
    onAfterRender: () => {
      frames++;
      if (capture) {
        const resolve = capture;
        capture = null;
        resolve(target.toDataURL('image/png'));
      }
    }
  });
  deck = current;

  const isSettled = () => {
    const drawn = ((current as any).layerManager?.getLayers() ?? []) as Layer[];
    const pipelines = drawn.flatMap(layer => layer.getModels().map(model => model.pipeline));
    for (const pipeline of pipelines.filter(candidate => (candidate as any)?.isErrored)) {
      const message = `Pipeline ${pipeline.id} failed`;
      if (!errors.includes(message)) {
        errors.push(message);
      }
    }
    return (
      frames > 0 &&
      fetches.includes(tileUrl) &&
      drawn.some(layer => layer.id === 'basemap-relief') &&
      (exaggeration === null || drawn.some(layer => layer.id === 'basemap:terrain')) &&
      drawn.every(layer => layer.isLoaded) &&
      // WebGL links a pipeline when it is first drawn, and does not report it as pending.
      (deviceType === 'webgl' || pipelines.every(pipeline => !(pipeline as any)?.isPending))
    );
  };
  const captureFrame = () =>
    new Promise<string>(resolve => {
      capture = resolve;
      current.redraw('capture');
    });

  const start = performance.now();
  let image = '';
  for (;;) {
    if (performance.now() - start > 120_000) {
      throw new Error(`Timed out rendering on ${deviceType}`);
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
  expect(drawnOn, 'backend drawn on').toBe(deviceType);
  const bitmap = await createImageBitmap(await (await fetch(image)).blob());
  const copy = new OffscreenCanvas(bitmap.width, bitmap.height);
  const context = copy.getContext('2d')!;
  context.drawImage(bitmap, 0, 0);
  bitmap.close();
  return context.getImageData(0, 0, copy.width, copy.height);
}

/** The mean RGB of each frame, and the median and 99th percentile summed RGB differences. */
function compare(reference: ImageData, candidate: ImageData) {
  const sums = [0, 0, 0, 0, 0, 0];
  const differences: number[] = [];
  let shaded = 0;
  for (let index = 0; index < reference.data.length; index += 4) {
    let difference = 0;
    let fromBackground = 0;
    for (let channel = 0; channel < 3; channel++) {
      sums[channel] += reference.data[index + channel];
      sums[channel + 3] += candidate.data[index + channel];
      difference += Math.abs(reference.data[index + channel] - candidate.data[index + channel]);
      fromBackground += Math.abs(reference.data[index + channel] - BACKGROUND[channel]);
    }
    differences.push(difference);
    if (fromBackground > 12) {
      shaded++;
    }
  }
  const count = differences.length;
  differences.sort((a, b) => a - b);
  return {
    reference: sums.slice(0, 3).map(sum => sum / count),
    candidate: sums.slice(3).map(sum => sum / count),
    shadedShare: shaded / count,
    medianDifference: differences[Math.floor(count / 2)],
    p99Difference: differences[Math.floor(count * 0.99)],
    maxDifference: differences[count - 1]
  };
}

/** WebGL's frame, the lane's frame and their difference, amplified 8 times, side by side. */
async function saveComparison(id: string, reference: ImageData, candidate: ImageData) {
  const sheet = new OffscreenCanvas(SIZE * 3, SIZE);
  const context = sheet.getContext('2d')!;
  context.putImageData(reference, 0, 0);
  context.putImageData(candidate, SIZE, 0);
  const difference = new ImageData(SIZE, SIZE);
  for (let index = 0; index < reference.data.length; index += 4) {
    for (let channel = 0; channel < 3; channel++) {
      difference.data[index + channel] =
        Math.abs(reference.data[index + channel] - candidate.data[index + channel]) * 8;
    }
    difference.data[index + 3] = 255;
  }
  context.putImageData(difference, SIZE * 2, 0);
  const blob = await sheet.convertToBlob({type: 'image/png'});
  const url = await new Promise<string>(resolve => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.readAsDataURL(blob);
  });
  await commands.saveRenderingArtifact(`terrain-${id.replace(/[^a-z0-9]+/gi, '-')}`, url);
}

describe(`${__TEST_DEVICE__}: style terrain`, () => {
  let demTile: Blob;
  beforeEach(async () => {
    demTile ??= await createDemTile();
  });

  test.each(CASES)(
    '$id draws as on WebGL',
    async terrainCase => {
      const reference = await render('webgl', demTile, terrainCase);
      const candidate =
        __TEST_DEVICE__ === 'webgl' ? reference : await render(__TEST_DEVICE__, demTile, terrainCase);
      const colors = compare(reference, candidate);
      await saveComparison(terrainCase.id, reference, candidate);
      // The relief covers most of the frame, so that an empty frame cannot match it.
      expect(colors.shadedShare, 'share of drawn pixels').toBeGreaterThan(0.5);
      for (let channel = 0; channel < 3; channel++) {
        const offset = Math.abs(colors.candidate[channel] - colors.reference[channel]);
        expect(offset, `mean ${'RGB'[channel]} offset from WebGL`).toBeLessThanOrEqual(
          MEAN_TOLERANCE
        );
      }
      expect(colors.medianDifference, JSON.stringify(colors)).toBeLessThanOrEqual(
        MEDIAN_PIXEL_TOLERANCE
      );
      expect(colors.p99Difference, JSON.stringify(colors)).toBeLessThanOrEqual(P99_PIXEL_TOLERANCE);
      // The flat map differs by more than the comparison accepts: the terrain is drawn.
      const flat = await render('webgl', demTile, {...terrainCase, exaggeration: null});
      const contrast = compare(reference, flat);
      expect(contrast.p99Difference, `flat: ${JSON.stringify(contrast)}`).toBeGreaterThan(
        P99_PIXEL_TOLERANCE
      );
    },
    300_000
  );
});
