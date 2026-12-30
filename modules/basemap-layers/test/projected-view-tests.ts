// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {afterEach, expect, test, vi} from 'vitest';
import {Deck, _CustomProjectionView as CustomProjectionView, type Layer} from '@deck.gl/core';
import type {Adapter} from '@luma.gl/core';
import {BasemapLayer} from '../src/index';
import {setGeoJsonWorkerEnabled} from '../src/geojson-source';
import {
  CONUS_ALBERS_PROJ,
  getProjectedPixel,
  projectConusAlbers,
  projectUtm32N
} from '../../../test/projection-reference';

/**
 * The tests of `BasemapLayer` in a deck.gl `_CustomProjectionView`, for one GPU backend. The
 * browser suite of this module runs them on WebGL, and the rendering suite on WebGL and WebGPU.
 */
export type ProjectedViewTestOptions = {
  /** The backend the frames are drawn on. */
  deviceType: 'webgl' | 'webgpu';
  /** The luma.gl adapters deck.gl can create that backend with. */
  adapters: Adapter[];
  /** Keeps the last frame of a test, a PNG data URL, for inspection. */
  saveFrame?: (name: string, image: string) => Promise<void>;
};

// The software GPU of the test lanes draws these frames slowly, WebGPU most of all.
vi.setConfig({testTimeout: 120000});

const WIDTH = 512;
const HEIGHT = 384;
/** Raster tiles are drawn by the test, at this address. */
const TILE_URL = 'https://tiles.test/';
const TILE_SIZE = 256;
// math.gl renders UTM within 30 degrees of its central meridian, beyond its six-degree area of use.
const UTM_RENDERING_LONGITUDES = [-21, 39];

type Projection = {
  name: string;
  crs: string;
  project: (lngLat: number[]) => [number, number];
  /** A view center away from the central meridian, where the projection turns the map. */
  center: [number, number];
};

const PROJECTIONS: Projection[] = [
  {name: 'UTM zone 32N', crs: 'EPSG:32632', project: projectUtm32N, center: [10.5, 48]},
  {name: 'Conus Albers', crs: CONUS_ALBERS_PROJ, project: projectConusAlbers, center: [-80, 40]}
];

/** Intersects the curved UTM domain meridians with the center screen row using reference formulas. */
function getUtmDomainRowEdges(projection: Projection, view: Harness['view']): number[] {
  return UTM_RENDERING_LONGITUDES.map(longitude => {
    let south = -84;
    let north = 84;
    for (let iteration = 0; iteration < 40; iteration++) {
      const latitude = (south + north) / 2;
      const pixel = getProjectedPixel(projection.project, [longitude, latitude], view);
      if (pixel[1] > HEIGHT / 2) south = latitude;
      else north = latitude;
    }
    return getProjectedPixel(projection.project, [longitude, (south + north) / 2], view)[0];
  });
}

type Harness = {
  deck: Deck<CustomProjectionView>;
  canvas: HTMLCanvasElement;
  errors: string[];
  view: {
    center: number[];
    zoom: number;
    pitch: number;
    bearing: number;
    width: number;
    height: number;
  };
  setView: (view: {center?: number[]; zoom?: number; pitch?: number; bearing?: number}) => void;
  render: () => Promise<ImageData>;
  /** The frame `render` last read, as a PNG data URL. */
  getLastFrame: () => string | null;
  destroy: () => void;
};

/** Registers the tests of `BasemapLayer` in a projected view for one GPU backend. */
export function defineProjectedViewTests({
  deviceType: DEVICE_TYPE,
  adapters,
  saveFrame
}: ProjectedViewTestOptions): void {
let harness: Harness | undefined;
const realFetch = globalThis.fetch;

afterEach(async () => {
  try {
    expect(harness?.errors ?? []).toEqual([]);
  } finally {
    if (harness && saveFrame) {
      await saveFrame(
        expect.getState().currentTestName ?? 'basemap-projected',
        harness.getLastFrame() ?? harness.canvas.toDataURL('image/png')
      );
    }
    harness?.destroy();
    harness = undefined;
    globalThis.fetch = realFetch;
  }
});

/** Where the view starts in the canvas, and the number of device pixels for each pixel. */
type Frame = {left: number; top: number; pixelRatio: number};
const FULL_FRAME: Frame = {left: 0, top: 0, pixelRatio: 1};

/** A `BasemapLayer` in a `_CustomProjectionView`, drawn on the backend of the test lane. */
function createHarness(
  projection: Projection,
  style: Record<string, unknown>,
  zoom: number,
  center: number[] = projection.center,
  {left, top, pixelRatio}: Frame = FULL_FRAME
): Harness {
  // The tiles are cut in the page, so that a frame does not wait for a worker.
  setGeoJsonWorkerEnabled(false);
  const canvas = document.createElement('canvas');
  canvas.id = 'rendering-fixture';
  canvas.style.cssText = `position: absolute; left: 0; top: 0; width: ${WIDTH}px; height: ${HEIGHT}px;`;
  document.body.append(canvas);
  const errors: string[] = [];
  const size = {width: WIDTH - left, height: HEIGHT - top};
  const view = {center: [...center], zoom, pitch: 0, bearing: 0, ...size};
  let capture: ((image: string) => void) | null = null;
  let lastFrame: string | null = null;
  /** Frames drawn, and the count at which the last view change has been drawn. */
  let frames = 0;
  let viewFrame = 1;
  /** Keeps an error one time. A draw that fails has the same error in each frame. */
  const addError = (message: string) => {
    if (!errors.includes(message)) {
      errors.push(message);
    }
  };
  const getViewState = () => ({
    center: [view.center[0], view.center[1], 0] as [number, number, number],
    zoom: view.zoom,
    pitch: view.pitch,
    bearing: view.bearing
  });
  const deck = new Deck<CustomProjectionView>({
    canvas,
    width: WIDTH,
    height: HEIGHT,
    useDevicePixels: pixelRatio,
    // WebGPU reports a draw that it does not accept only to the `onError` of the device.
    deviceProps: {type: DEVICE_TYPE, adapters, onError: ({message}) => addError(message)},
    onDeviceInitialized: device => expect(device.type).toBe(DEVICE_TYPE),
    views: new CustomProjectionView({id: 'projected', crs: projection.crs, x: left, y: top, ...size}),
    viewState: getViewState(),
    layers: [new BasemapLayer({id: 'basemap', style: style as any, labelPlacementInterval: 0})],
    onError: error => addError(String(error?.message ?? error)),
    onAfterRender: () => {
      frames++;
      if (capture) {
        const resolve = capture;
        capture = null;
        resolve(canvas.toDataURL('image/png'));
      }
    }
  });
  const getLayer = () =>
    (deck as any).layerManager?.getLayers({layerIds: ['basemap']})[0] as BasemapLayer | undefined;
  const wait = (milliseconds: number) => new Promise(resolve => setTimeout(resolve, milliseconds));
  const start = {time: 0};
  /** Waits until the layers are loaded at several checks in a row, with nothing left to update. */
  const waitUntilLoaded = async (): Promise<void> => {
    // A tile's sublayers and labels come after its data.
    let loadedChecks = 0;
    while (loadedChecks < 6) {
      if (performance.now() - start.time > 90000) {
        const pending = ((deck as any).layerManager?.getLayers() ?? [])
          .filter((layer: any) => !layer.isLoaded)
          .map((layer: any) => layer.id);
        throw new Error(
          `The basemap did not finish loading: ${JSON.stringify({pending, redraw: deck.needsRedraw()})}`
        );
      }
      await wait(50);
      const layer = getLayer();
      const hasSubLayers = Boolean(layer?.getSubLayers().length);
      // The tiles of a new view are selected when the view is drawn.
      const isViewDrawn = frames >= viewFrame;
      // WebGPU compiles a pipeline after its layer is first drawn, and draws nothing until then.
      const pipelines = (((deck as any).layerManager?.getLayers() ?? []) as Layer[]).flatMap(
        drawn => drawn.getModels().map(model => model.pipeline)
      );
      for (const pipeline of pipelines.filter(candidate => candidate.isErrored)) {
        addError(`Pipeline ${pipeline.id} failed`);
      }
      // WebGL links a pipeline when it is first drawn, and does not report it as pending.
      const isCompiled =
        DEVICE_TYPE === 'webgl' || pipelines.every(pipeline => !pipeline.isPending);
      // A loaded tile gets its sublayers at the next update of the layers.
      const needsUpdate = Boolean((deck as any).layerManager?.needsUpdate());
      const isSettled =
        isViewDrawn && isCompiled && !needsUpdate && layer?.isLoaded && hasSubLayers;
      if (isSettled && deck.needsRedraw()) {
        loadedChecks = 0;
      } else if (isSettled) {
        // Draw once more with the compiled pipelines before the frame is read.
        loadedChecks++;
        deck.redraw('settle');
      } else {
        loadedChecks = 0;
      }
    }
  };
  const captureFrame = () =>
    new Promise<string>(resolve => {
      capture = resolve;
      deck.redraw('capture');
    });
  /** The frame of the loaded view: two frames a quarter of a second apart must be the same. */
  const render = async (): Promise<ImageData> => {
    start.time = performance.now();
    let image = '';
    for (;;) {
      await waitUntilLoaded();
      const first = await captureFrame();
      await wait(250);
      await waitUntilLoaded();
      image = await captureFrame();
      if (image === first) {
        break;
      }
    }
    lastFrame = image;
    const bitmap = await createImageBitmap(await (await realFetch(image)).blob());
    const copy = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = copy.getContext('2d')!;
    context.drawImage(bitmap, 0, 0);
    bitmap.close();
    return context.getImageData(0, 0, copy.width, copy.height);
  };
  return {
    deck,
    canvas,
    errors,
    view,
    setView: next => {
      Object.assign(view, next);
      viewFrame = frames + 1;
      deck.setProps({viewState: getViewState()});
    },
    render,
    getLastFrame: () => lastFrame,
    destroy: () => {
      deck.finalize();
      canvas.remove();
      setGeoJsonWorkerEnabled(true);
    }
  };
}

function getPixel(image: ImageData, x: number, y: number): number[] {
  const offset = (Math.round(y) * image.width + Math.round(x)) * 4;
  return [image.data[offset], image.data[offset + 1], image.data[offset + 2]];
}

/** The pixels a test accepts as one of its colors, and their center and bounds. */
function findPixels(image: ImageData, matches: (rgb: number[]) => boolean) {
  let count = 0;
  let sumX = 0;
  let sumY = 0;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      if (matches(getPixel(image, x, y))) {
        count++;
        sumX += x + 0.5;
        sumY += y + 0.5;
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x + 1);
        maxY = Math.max(maxY, y + 1);
      }
    }
  }
  return {count, center: [sumX / count, sumY / count], minX, minY, maxX, maxY};
}

const isGreen = ([r, g, b]: number[]) => g > 160 && r < 96 && b < 96;
const isRed = ([r, g, b]: number[]) => r > 160 && g < 96 && b < 96;
const isWhite = ([r, g, b]: number[]) => r > 200 && g > 200 && b > 200;
const isYellow = ([r, g, b]: number[]) => r > 180 && g > 180 && b < 90;
const isBackground = ([r, g, b]: number[]) =>
  Math.abs(r - 16) < 12 && Math.abs(g - 32) < 12 && Math.abs(b - 48) < 12;

const BACKGROUND = {id: 'background', type: 'background', paint: {'background-color': '#102030'}};

function createVectorStyle(features: unknown[], layers: unknown[]) {
  return {
    version: 8,
    sources: {shapes: {type: 'geojson', data: {type: 'FeatureCollection', features}}},
    layers: [BACKGROUND, ...layers]
  };
}

/** The center of the tile of a zoom level at a position: a corner of four tiles of the next level. */
function getTileCenter(lngLat: number[], z: number): [number, number] {
  const [x, y] = getTilePixel(lngLat, 0, 0, z).map(
    pixels => (Math.floor(pixels / TILE_SIZE) + 0.5) / 2 ** z
  );
  return [360 * x - 180, (180 / Math.PI) * Math.atan(Math.sinh(Math.PI * (1 - 2 * y)))];
}

/** The area and centroid of a polygon given by its corner pixels. */
function getPolygonCentroid(corners: number[][]): {area: number; center: [number, number]} {
  let area = 0;
  let x = 0;
  let y = 0;
  corners.forEach((corner, index) => {
    const next = corners[(index + 1) % corners.length];
    const cross = corner[0] * next[1] - next[0] * corner[1];
    area += cross;
    x += (corner[0] + next[0]) * cross;
    y += (corner[1] + next[1]) * cross;
  });
  return {area: Math.abs(area) / 2, center: [x / (3 * area), y / (3 * area)]};
}

for (const projection of PROJECTIONS) {
  test(`${DEVICE_TYPE}: ${projection.name} draws a fill and a line at the projected place of each vertex`, async () => {
    const [lng, lat] = projection.center;
    // A quadrilateral off the view center, and a line under it.
    const ring = [[lng - 0.012, lat - 0.004], [lng + 0.006, lat - 0.006], [lng + 0.01, lat + 0.008],
      [lng - 0.008, lat + 0.006]];
    const road = [[lng - 0.015, lat - 0.012], [lng + 0.015, lat - 0.01]];
    harness = createHarness(projection, createVectorStyle([
      {type: 'Feature', properties: {kind: 'land'}, geometry: {type: 'Polygon', coordinates: [[...ring, ring[0]]]}},
      {type: 'Feature', properties: {kind: 'road'}, geometry: {type: 'LineString', coordinates: road}}
    ], [
      {id: 'land', type: 'fill', source: 'shapes', filter: ['==', ['get', 'kind'], 'land'],
        paint: {'fill-color': '#00ff00', 'fill-antialias': false}},
      {id: 'road', type: 'line', source: 'shapes', filter: ['==', ['get', 'kind'], 'road'],
        paint: {'line-color': '#ff0000', 'line-width': 6}}
    ]), 13);
    const image = await harness.render();
    const toPixel = (lngLat: number[]) => getProjectedPixel(projection.project, lngLat, harness!.view);

    // The fill: its center and area, and each corner to a pixel.
    const corners = ring.map(toPixel);
    const expected = getPolygonCentroid(corners);
    const fill = findPixels(image, isGreen);
    expect(Math.abs(fill.center[0] - expected.center[0])).toBeLessThan(1);
    expect(Math.abs(fill.center[1] - expected.center[1])).toBeLessThan(1);
    expect(Math.abs(fill.count - expected.area) / expected.area).toBeLessThan(0.02);
    for (const corner of corners) {
      const dx = expected.center[0] - corner[0];
      const dy = expected.center[1] - corner[1];
      const length = Math.hypot(dx, dy);
      // Along the line to the center: 2 pixels inside the corner is fill, 2 outside is not.
      const inside = [corner[0] + (dx / length) * 2, corner[1] + (dy / length) * 2];
      const outside = [corner[0] - (dx / length) * 2, corner[1] - (dy / length) * 2];
      expect(isGreen(getPixel(image, inside[0] - 0.5, inside[1] - 0.5))).toBe(true);
      expect(isGreen(getPixel(image, outside[0] - 0.5, outside[1] - 0.5))).toBe(false);
    }

    // The line: each of its pixels lies on the segment between its projected ends.
    const [from, to] = road.map(toPixel);
    const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
    const along = [(to[0] - from[0]) / length, (to[1] - from[1]) / length];
    let count = 0;
    let offsetSum = 0;
    let maxOffset = 0;
    let minAlong = Infinity;
    let maxAlong = -Infinity;
    for (let y = 0; y < image.height; y++) {
      for (let x = 0; x < image.width; x++) {
        if (isRed(getPixel(image, x, y))) {
          const dx = x + 0.5 - from[0];
          const dy = y + 0.5 - from[1];
          const offset = dx * along[1] - dy * along[0];
          count++;
          offsetSum += offset;
          maxOffset = Math.max(maxOffset, Math.abs(offset));
          minAlong = Math.min(minAlong, dx * along[0] + dy * along[1]);
          maxAlong = Math.max(maxAlong, dx * along[0] + dy * along[1]);
        }
      }
    }
    expect(count).toBeGreaterThan(length * 5);
    // The center line to half a pixel, the 6 pixel width, and both ends to a pixel.
    expect(Math.abs(offsetSum / count)).toBeLessThan(0.5);
    expect(maxOffset).toBeLessThan(4.5);
    expect(Math.abs(minAlong)).toBeLessThan(1.5);
    expect(Math.abs(maxAlong - length)).toBeLessThan(1.5);
    expect(isBackground(getPixel(image, 4, 4))).toBe(true);
  });
}

/** The pixel of a longitude/latitude in a Web Mercator tile image. */
function getTilePixel([lng, lat]: number[], x: number, y: number, z: number): [number, number] {
  const scale = 2 ** z;
  const sine = Math.sin((lat * Math.PI) / 180);
  const worldX = (lng + 180) / 360;
  const worldY = 0.5 - Math.log((1 + sine) / (1 - sine)) / (4 * Math.PI);
  return [(worldX * scale - x) * TILE_SIZE, (worldY * scale - y) * TILE_SIZE];
}

/**
 * Serves raster tiles drawn in the page: grey, with a yellow disc of `radius` meters around each
 * of `markers`. A disc drawn on several tiles joins at their edges only where each tile image is
 * drawn at its own place.
 */
function serveMarkerTiles(markers: number[][], radius: number): string[] {
  const requests: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!url.startsWith(TILE_URL)) {
      return realFetch(input, init);
    }
    requests.push(url);
    const [z, x, y] = url.slice(TILE_URL.length).replace('.png', '').split('/').map(Number);
    const tile = new OffscreenCanvas(TILE_SIZE, TILE_SIZE);
    const context = tile.getContext('2d')!;
    context.fillStyle = '#606060';
    context.fillRect(0, 0, TILE_SIZE, TILE_SIZE);
    context.fillStyle = '#ffff00';
    for (const marker of markers) {
      const [px, py] = getTilePixel(marker, x, y, z);
      // Web Mercator pixels per meter at the marker.
      const scale = (TILE_SIZE * 2 ** z) / (40075016.6855 * Math.cos((marker[1] * Math.PI) / 180));
      context.beginPath();
      context.arc(px, py, radius * scale, 0, 2 * Math.PI);
      context.fill();
    }
    return new Response(await tile.convertToBlob({type: 'image/png'}), {
      headers: {'content-type': 'image/png'}
    });
  }) as typeof fetch;
  return requests;
}

function createRasterStyle() {
  return {
    version: 8,
    sources: {imagery: {type: 'raster', tiles: [`${TILE_URL}{z}/{x}/{y}.png`], tileSize: TILE_SIZE, maxzoom: 16}},
    layers: [BACKGROUND, {id: 'imagery', type: 'raster', source: 'imagery'}]
  };
}

for (const projection of PROJECTIONS) {
  // At zoom 5 a tile spans 5 degrees of latitude: an image mapped linearly in latitude, and not
  // in Web Mercator y, lies tens of pixels from its place there.
  test.each([{zoom: 13, radius: 150}, {zoom: 5, radius: 40000}])(
    `${DEVICE_TYPE}: ${projection.name} warps raster tiles to their projected place at zoom $zoom`,
    async ({zoom, radius}) => {
      const [lng, lat] = projection.center;
      const span = 0.012 * 2 ** (13 - zoom);
      // Inside UTM zone 32N at both zooms.
      const marker = [lng + span * 0.2, lat + span * 0.6];
      const requests = serveMarkerTiles([marker], radius);
      harness = createHarness(projection, createRasterStyle(), zoom);
      const image = await harness.render();
      expect(requests.length).toBeGreaterThan(0);
      const expected = getProjectedPixel(projection.project, marker, harness.view);
      const disc = findPixels(image, isYellow);
      expect(disc.count).toBeGreaterThan(200);
      expect(Math.abs(disc.center[0] - expected[0])).toBeLessThan(1);
      expect(Math.abs(disc.center[1] - expected[1])).toBeLessThan(1);
      // Both projections cover this frame, including positions outside UTM's six-degree area of use.
      const background = findPixels(image, isBackground);
      expect(background.count).toBe(0);
    }
  );
}

test(`${DEVICE_TYPE}: UTM raster coverage stops at its rendering domain`, async () => {
  const projection = PROJECTIONS[0];
  serveMarkerTiles([], 0);
  harness = createHarness(projection, createRasterStyle(), 2);
  const image = await harness.render();
  expect(isBackground(getPixel(image, 8, HEIGHT / 2))).toBe(true);
  expect(isBackground(getPixel(image, WIDTH - 8, HEIGHT / 2))).toBe(true);
  const columns = Array.from({length: WIDTH}, (_, column) => column)
    .filter(column => !isBackground(getPixel(image, column, HEIGHT / 2)));
  const domainEdges = getUtmDomainRowEdges(projection, harness.view);
  expect(Math.abs(columns[0] - domainEdges[0])).toBeLessThan(3);
  expect(Math.abs(columns[columns.length - 1] + 1 - domainEdges[1])).toBeLessThan(3);
});

test(`${DEVICE_TYPE}: UTM zone 32N draws a raster source from the zoom at which its tiles have the minzoom`, async () => {
  const requests = serveMarkerTiles([], 0);
  const style = createRasterStyle();
  Object.assign(style.sources.imagery, {minzoom: 13});
  // At latitude 48, zoom 12.2 of the view is zoom 11.62 of a Web Mercator map of the same scale. Its
  // tiles of 256 pixels have the zoom 13.
  harness = createHarness(PROJECTIONS[0], style, 12.2);
  let image = await harness.render();
  expect(findPixels(image, isBackground).count).toBe(0);
  const zooms = requests.map(url => url.slice(TILE_URL.length).split('/')[0]);
  expect([...new Set(zooms)]).toEqual(['13']);
  // Zoom 11.9 of the view is zoom 11.32 of that map. The zoom of its tiles is 12.
  harness.setView({zoom: 11.9});
  image = await harness.render();
  expect(findPixels(image, isBackground).count).toBe(WIDTH * HEIGHT);
});

/** The direction of the long axis of a set of pixels, in degrees counter-clockwise from screen x. */
function getPixelAxisAngle(image: ImageData, matches: (rgb: number[]) => boolean): number {
  const {count, center} = findPixels(image, matches);
  let xx = 0;
  let yy = 0;
  let xy = 0;
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      if (matches(getPixel(image, x, y))) {
        const dx = x + 0.5 - center[0];
        // Screen y points down.
        const dy = -(y + 0.5 - center[1]);
        xx += dx * dx;
        yy += dy * dy;
        xy += dx * dy;
      }
    }
  }
  return (Math.atan2((2 * xy) / count, (xx - yy) / count) * 90) / Math.PI;
}

for (const projection of PROJECTIONS) {
  test(`${DEVICE_TYPE}: ${projection.name} draws point labels upright at their projected place`, async () => {
    const [lng, lat] = projection.center;
    const place = [lng + 0.006, lat - 0.004];
    harness = createHarness(projection, createVectorStyle([
      {type: 'Feature', properties: {name: 'HHHHHH'}, geometry: {type: 'Point', coordinates: place}}
    ], [
      {id: 'place', type: 'symbol', source: 'shapes',
        layout: {'text-field': ['get', 'name'], 'text-size': 24, 'text-allow-overlap': true},
        paint: {'text-color': '#ffffff'}}
    ]), 13);
    const image = await harness.render();
    const expected = getProjectedPixel(projection.project, place, harness.view);
    const label = findPixels(image, isWhite);
    expect(label.count).toBeGreaterThan(300);
    // Centered on the anchor, to the rounding of the glyph boxes.
    expect(Math.abs((label.minX + label.maxX) / 2 - expected[0])).toBeLessThan(3);
    expect(Math.abs((label.minY + label.maxY) / 2 - expected[1])).toBeLessThan(4);
    // Upright: as tall as its capitals, and level. Turned with the map by the convergence of
    // the conic projection, 10 degrees here, the text is 14 pixels taller.
    expect(label.maxY - label.minY).toBeLessThan(22);
    expect(label.maxX - label.minX).toBeGreaterThan(3 * (label.maxY - label.minY));
    expect(Math.abs(getPixelAxisAngle(image, isWhite))).toBeLessThan(1);
  });

  test(`${DEVICE_TYPE}: ${projection.name} turns labels along a line to the projected line`, async () => {
    const [lng, lat] = projection.center;
    // A line along a parallel: level in Web Mercator, turned by the convergence in the view.
    const road = [[lng - 0.02, lat + 0.004], [lng + 0.02, lat + 0.004]];
    harness = createHarness(projection, createVectorStyle([
      {type: 'Feature', properties: {name: 'HHHHHHHH'}, geometry: {type: 'LineString', coordinates: road}}
    ], [
      {id: 'road-name', type: 'symbol', source: 'shapes',
        layout: {'symbol-placement': 'line-center', 'text-field': ['get', 'name'], 'text-size': 22,
          'text-allow-overlap': true},
        paint: {'text-color': '#ffffff'}}
    ]), 13);
    const image = await harness.render();
    const [from, to] = road.map(point => getProjectedPixel(projection.project, point, harness!.view));
    const expectedAngle = (Math.atan2(-(to[1] - from[1]), to[0] - from[0]) * 180) / Math.PI;
    // The convergence where the views are centered: 1.1 degrees in UTM, 9.6 in the conic.
    expect(Math.abs(expectedAngle)).toBeGreaterThan(1);
    const label = findPixels(image, isWhite);
    expect(label.count).toBeGreaterThan(300);
    expect(Math.abs(getPixelAxisAngle(image, isWhite) - expectedAngle)).toBeLessThan(0.75);
    // On the line, at its middle. Across the line the text is centered to its glyph boxes. Along
    // the line its place also depends on the advances of the font of the platform.
    const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
    const along = [(to[0] - from[0]) / length, (to[1] - from[1]) / length];
    const dx = label.center[0] - (from[0] + to[0]) / 2;
    const dy = label.center[1] - (from[1] + to[1]) / 2;
    expect(Math.abs(dx * along[1] - dy * along[0])).toBeLessThan(2.5);
    expect(Math.abs(dx * along[0] + dy * along[1])).toBeLessThan(8);
  });

  test(`${DEVICE_TYPE}: ${projection.name} keeps drawing from street zoom out past the bounds of the projection`, {timeout: 180000}, async () => {
    const [lng, lat] = projection.center;
    // Two degrees across: inside UTM zone 32N.
    const ring = [[lng - 1, lat - 1], [lng + 0.4, lat - 1], [lng + 0.4, lat + 1], [lng - 1, lat + 1]];
    harness = createHarness(projection, createVectorStyle([
      {type: 'Feature', properties: {}, geometry: {type: 'Polygon', coordinates: [[...ring, ring[0]]]}}
    ], [{id: 'land', type: 'fill', source: 'shapes', paint: {'fill-color': '#00ff00', 'fill-antialias': false}}]), 15);
    for (const zoom of [15, 11, 8, 6, 4, 2, 0, -2, -4]) {
      harness.setView({zoom});
      const image = await harness.render();
      expect(harness.errors).toEqual([]);
      const viewport = harness.deck.getViewports()[0];
      expect(viewport.zoom).toBe(zoom);
      expect(viewport.project([lng, lat]).every(Number.isFinite)).toBe(true);
      expect(viewport.unproject([WIDTH / 2, HEIGHT / 2]).every(Number.isFinite)).toBe(true);
      // Every pixel is drawn: the fill or the background.
      const fill = findPixels(image, isGreen);
      const background = findPixels(image, isBackground);
      expect(fill.count + background.count).toBeGreaterThan(WIDTH * HEIGHT * 0.995);
      const corners = ring.map(point => getProjectedPixel(projection.project, point, harness!.view));
      const expected = getPolygonCentroid(corners);
      const isOnScreen = corners.every(([x, y]) => x > 2 && x < WIDTH - 2 && y > 2 && y < HEIGHT - 2);
      if (zoom >= 11) {
        // Inside the polygon: all fill.
        expect(fill.count).toBe(WIDTH * HEIGHT);
      } else if (isOnScreen && expected.area > 12) {
        // The whole polygon, at its place. Its edges are chords of parallels and meridians, a
        // fraction of a pixel from them at these zooms.
        expect(Math.abs(fill.center[0] - expected.center[0])).toBeLessThan(1);
        expect(Math.abs(fill.center[1] - expected.center[1])).toBeLessThan(1);
        expect(Math.abs(fill.count - expected.area)).toBeLessThan(Math.max(8, expected.area * 0.03));
      } else if (expected.area < 0.25) {
        // Smaller than a pixel: the background alone, not a blank or a smeared frame.
        expect(background.count).toBeGreaterThan(WIDTH * HEIGHT - 4);
      }
    }
  });
}

/** Serves the requests under `TILE_URL` from the page: `respond` gets the path after it. */
function serveFiles(respond: (path: string) => Promise<Response> | Response | null): string[] {
  const requests: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!url.startsWith(TILE_URL)) {
      return realFetch(input, init);
    }
    requests.push(url);
    return (await respond(url.slice(TILE_URL.length))) ?? new Response(null, {status: 404});
  }) as typeof fetch;
  return requests;
}

function createRedImage(): OffscreenCanvas {
  const image = new OffscreenCanvas(8, 8);
  const context = image.getContext('2d')!;
  context.fillStyle = '#ff0000';
  context.fillRect(0, 0, 8, 8);
  return image;
}

async function toPngResponse(canvas: OffscreenCanvas): Promise<Response> {
  return new Response(await canvas.convertToBlob({type: 'image/png'}), {
    headers: {'content-type': 'image/png'}
  });
}

/** Style layers that draw a translucent red over the background, one time for each pixel. */
const EDGE_STYLE_LAYERS = {
  fill: {type: 'fill', paint: {'fill-color': '#ff0000', 'fill-opacity': 0.5}},
  line: {type: 'line', paint: {'line-color': '#ff0000', 'line-opacity': 0.5, 'line-width': 12}},
  circle: {type: 'circle', paint: {'circle-color': '#ff0000', 'circle-opacity': 0.5, 'circle-radius': 8}},
  // With a pattern, only the nearest surface of the extrusions is visible.
  'fill-extrusion': {
    type: 'fill-extrusion',
    paint: {
      'fill-extrusion-pattern': 'red',
      'fill-extrusion-opacity': 0.5,
      'fill-extrusion-vertical-gradient': false,
      'fill-extrusion-height': ['get', 'height']
    }
  }
};

/** Draws a style layer over the corner of four tiles. Its features go on in the buffers of the tiles. */
async function renderTileCorner(
  projection: Projection,
  type: keyof typeof EDGE_STYLE_LAYERS,
  {level, source, frame = FULL_FRAME, ...view}: {
    level: number;
    pitch?: number;
    bearing?: number;
    source?: Record<string, unknown>;
    frame?: Frame;
  }
) {
  const corner = getTileCenter(projection.center, level - 1);
  /** The size of a tile, in degrees of longitude. */
  const size = 360 / 2 ** level;
  /** The position at a distance from the corner, in tiles. */
  const getPosition = (x: number, y: number) => [
    corner[0] + x * size,
    corner[1] + y * size * Math.cos((corner[1] * Math.PI) / 180)
  ];
  const getBox = (y: number, width: number, height: number) =>
    [[-1, -1], [1, -1], [1, 1], [-1, 1], [-1, -1]].map(([left, bottom]) =>
      getPosition((left * width) / 2, y + (bottom * height) / 2)
    );
  const steps = [-3, -2, -1, 0, 1, 2, 3];
  // Those in the middle row and column are on the edges of the tiles.
  const positions = steps.flatMap(row => steps.map(column => getPosition(column / 14, row / 14)));
  const geometries = {
    fill: [{type: 'Polygon', coordinates: [getBox(0, 2.9, 2.9)]}],
    line: steps.map(row => ({
      type: 'LineString',
      coordinates: [-4, ...steps, 4].map(column => getPosition(column / 14, row / 14))
    })),
    circle: positions.map(coordinates => ({type: 'Point', coordinates})),
    'fill-extrusion': steps.map(row => ({type: 'Polygon', coordinates: [getBox(row / 6, 0.8, 0.06)]}))
  };
  serveFiles(path =>
    path.endsWith('.json')
      ? Response.json({red: {x: 0, y: 0, width: 8, height: 8, pixelRatio: 1}})
      : toPngResponse(createRedImage())
  );
  const style = createVectorStyle(
    geometries[type].map(geometry => ({type: 'Feature', properties: {height: size * 5000}, geometry})),
    [{id: 'red', source: 'shapes', ...EDGE_STYLE_LAYERS[type]}]
  );
  Object.assign(style.sources.shapes, source);
  Object.assign(style, {sprite: `${TILE_URL}sprite`, light: {intensity: 0}});
  harness?.destroy();
  harness = createHarness(projection, style, level + 0.7, corner, frame);
  harness.setView(view);
  const image = await harness.render();
  const getColor = (position: number[]) => {
    const [x, y] = getProjectedPixel(projection.project, position, harness!.view);
    return getPixel(image, (frame.left + x) * frame.pixelRatio, (frame.top + y) * frame.pixelRatio);
  };
  return {image, getColors: () => positions.map(getColor)};
}

/**
 * The number of pixels whose red is not between those of the pixels around them in another image. The
 * positions in a larger tile have larger steps, so an outline can move by a part of a pixel.
 */
function countOutliers(image: ImageData, expected: ImageData): number {
  let count = 0;
  for (let y = 1; y < image.height - 1; y++) {
    for (let x = 1; x < image.width - 1; x++) {
      const [red] = getPixel(image, x, y);
      const reds = [-1, 0, 1].flatMap(row =>
        [-1, 0, 1].map(column => getPixel(expected, x + column, y + row)[0])
      );
      if (red < Math.min(...reds) - 4 || red > Math.max(...reds) + 4) {
        count++;
      }
    }
  }
  return count;
}

/** Whether one layer of `EDGE_STYLE_LAYERS` is above the background. */
const isSingle = ([red]: number[]) => Math.abs(red - 136) < 4;

for (const projection of PROJECTIONS) {
  test.each([
    // The edges of these tiles are curves.
    {level: 5},
    {level: 12},
    {level: 12, pitch: 50, bearing: 25}
  ])(`${DEVICE_TYPE}: ${projection.name} draws each pixel of a translucent fill once: %o`, async view => {
    const {image} = await renderTileCorner(projection, 'fill', view);
    expect(findPixels(image, color => !isSingle(color)).count).toBe(0);
  });

  test.each([
    {type: 'line'},
    {type: 'circle'},
    {type: 'line', frame: {left: 41, top: 11, pixelRatio: 1.5}}
  ] as const)(`${DEVICE_TYPE}: ${projection.name} draws each pixel of a translucent layer once: %o`, async ({type, ...view}) => {
    const {image, getColors} = await renderTileCorner(projection, type, {level: 5, ...view});
    expect(getColors().filter(color => !isSingle(color))).toEqual([]);
    // On a software renderer, the triangles at the end of a line can draw a pixel twice, also in one tile.
    expect(findPixels(image, ([red]) => red > 140).count).toBeLessThan(5);
  });

  test(`${DEVICE_TYPE}: ${projection.name} draws extrusions with a pattern at the edges of tiles as one tile does`, async () => {
    const view = {level: 12, pitch: 40};
    const {image: expected} = await renderTileCorner(projection, 'fill-extrusion', {
      ...view,
      source: {maxzoom: 11}
    });
    const {image} = await renderTileCorner(projection, 'fill-extrusion', view);
    expect(findPixels(expected, isBackground).count).toBeLessThan(WIDTH * HEIGHT * 0.5);
    // A few pixels have two tiles: the extrusions overlap by a small part of a pixel, against gaps.
    expect(countOutliers(image, expected)).toBeLessThan(20);
  });
}

for (const projection of PROJECTIONS) {
  test(`${DEVICE_TYPE}: ${projection.name} turns icons along a line to the projected line`, async () => {
    const [lng, lat] = projection.center;
    // A sprite with one image: a bar four times as long as it is high.
    const requests = serveFiles(path => {
      if (path.startsWith('sprite') && path.endsWith('.json')) {
        return Response.json({bar: {x: 0, y: 0, width: 48, height: 12, pixelRatio: 1}});
      }
      if (path.startsWith('sprite') && path.endsWith('.png')) {
        const sprite = new OffscreenCanvas(48, 12);
        const context = sprite.getContext('2d')!;
        context.fillStyle = '#ffff00';
        context.fillRect(0, 0, 48, 12);
        return toPngResponse(sprite);
      }
      return null;
    });
    const road = [[lng - 0.02, lat - 0.004], [lng + 0.02, lat - 0.004]];
    harness = createHarness(projection, {
      ...createVectorStyle([
        {type: 'Feature', properties: {}, geometry: {type: 'LineString', coordinates: road}}
      ], [
        {id: 'road-shield', type: 'symbol', source: 'shapes',
          layout: {'symbol-placement': 'line-center', 'icon-image': 'bar',
            'icon-rotation-alignment': 'map', 'icon-allow-overlap': true}}
      ]),
      sprite: `${TILE_URL}sprite`
    }, 13);
    const image = await harness.render();
    expect(requests.some(url => url.endsWith('.png'))).toBe(true);
    const [from, to] = road.map(point => getProjectedPixel(projection.project, point, harness!.view));
    const expectedAngle = (Math.atan2(-(to[1] - from[1]), to[0] - from[0]) * 180) / Math.PI;
    const icon = findPixels(image, isYellow);
    // The bar, 48 by 12 pixels, at the middle of the line and along it.
    expect(icon.count).toBeGreaterThan(400);
    expect(icon.count).toBeLessThan(700);
    expect(Math.abs(getPixelAxisAngle(image, isYellow) - expectedAngle)).toBeLessThan(1);
    expect(Math.abs(icon.center[0] - (from[0] + to[0]) / 2)).toBeLessThan(2);
    expect(Math.abs(icon.center[1] - (from[1] + to[1]) / 2)).toBeLessThan(2);
  });
}

/** Serves a sprite of two images, 16 pixels wide and high: red and green columns, and rows. */
function serveStripes(): void {
  serveFiles(path => {
    if (path.startsWith('sprite') && path.endsWith('.json')) {
      const size = {y: 0, width: 16, height: 16, pixelRatio: 1};
      return Response.json({columns: {x: 0, ...size}, rows: {x: 16, ...size}});
    }
    if (path.startsWith('sprite') && path.endsWith('.png')) {
      const sprite = new OffscreenCanvas(32, 16);
      const context = sprite.getContext('2d')!;
      context.fillStyle = '#ff0000';
      context.fillRect(0, 0, 32, 16);
      context.fillStyle = '#00ff00';
      context.fillRect(8, 0, 8, 16);
      context.fillRect(16, 8, 16, 8);
      return toPngResponse(sprite);
    }
    return null;
  });
}

/**
 * The distances from one pixel at which red stripes start on the way to another pixel, after at least
 * 3 pixels of green: a line shows one pixel of the next repeat at each end of its image.
 */
function findRedStripes(image: ImageData, from: number[], to: number[]): number[] {
  const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
  const starts: number[] = [];
  let greenLength = 0;
  for (let distance = 0; distance <= length; distance += 0.25) {
    const [x, y] = from.map((start, axis) => start + ((to[axis] - start) * distance) / length);
    const [red, green] = getPixel(image, x - 0.5, y - 0.5);
    if (red > green && greenLength >= 3) {
      starts.push(distance);
    }
    greenLength = red > green ? 0 : greenLength + 0.25;
  }
  return starts;
}

/** The length of one repeat of a pattern, in pixels, from the starts of its red stripes. */
function getRepeatLength(starts: number[]): number {
  return (starts[starts.length - 1] - starts[0]) / (starts.length - 1);
}

for (const projection of PROJECTIONS) {
  const [lng, lat] = projection.center;
  /** A polygon that fills the view at zoom 12.5. */
  const area = {
    type: 'Polygon',
    coordinates: [[[lng - 0.2, lat - 0.2], [lng + 0.2, lat - 0.2], [lng + 0.2, lat + 0.2],
      [lng - 0.2, lat + 0.2], [lng - 0.2, lat - 0.2]]]
  };
  const road = {type: 'LineString', coordinates: [[lng - 0.03, lat], [lng + 0.03, lat]]};
  // At 48 degrees, a Web Mercator map of the scale of zoom 12.5 has the zoom 12.5 + log2(cos(48)) = 11.92.
  const mercatorZoom = 12.5 + Math.log2(Math.cos((lat * Math.PI) / 180));
  const repeatLength = 16 * 2 ** (mercatorZoom - Math.floor(mercatorZoom));

  // The pattern of a line starts at the line, and the others start at the origin of the projection: their
  // size changes in steps, so that they do not slide over the map.
  test.each([
    {title: 'a background', type: 'background', geometry: area, paint: {'background-pattern': 'columns'}, tolerance: 0.055},
    {title: 'a fill', type: 'fill', geometry: area, paint: {'fill-pattern': 'columns'}, tolerance: 0.055},
    {
      title: 'a roof', type: 'fill-extrusion', geometry: area,
      paint: {'fill-extrusion-pattern': 'columns', 'fill-extrusion-height': 1}, tolerance: 0.055
    },
    {title: 'a line', type: 'line', geometry: road, paint: {'line-pattern': 'columns', 'line-width': 16}, tolerance: 0.015}
  ])(
    `${DEVICE_TYPE}: ${projection.name} draws the pattern of $title in the size of the Web Mercator map of the same scale`,
    async ({type, geometry, paint, tolerance}) => {
      serveStripes();
      harness = createHarness(projection, {
        ...createVectorStyle(
          [{type: 'Feature', properties: {}, geometry}],
          [{id: 'pattern', type, ...(type === 'background' ? {} : {source: 'shapes'}), paint}]
        ),
        sprite: `${TILE_URL}sprite`
      }, 12.5);
      const image = await harness.render();
      const [from, to] = type === 'line'
        ? [[lng - 0.028, lat], [lng + 0.028, lat]].map(point => getProjectedPixel(projection.project, point, harness!.view))
        : [[4, HEIGHT / 2], [WIDTH - 4, HEIGHT / 2]];
      const starts = findRedStripes(image, from, to);
      expect(starts.length).toBeGreaterThan(6);
      expect(Math.abs(getRepeatLength(starts) / repeatLength - 1)).toBeLessThan(tolerance);
    }
  );

  test.each(['background', 'fill'])(
    `${DEVICE_TYPE}: ${projection.name} keeps the pattern of a %s at its place while the map moves`,
    async type => {
      serveStripes();
      harness = createHarness(projection, {
        ...createVectorStyle(
          [{type: 'Feature', properties: {}, geometry: area}],
          [{id: 'pattern', type, ...(type === 'background' ? {} : {source: 'shapes'}), paint: {[`${type}-pattern`]: 'rows'}}]
        ),
        sprite: `${TILE_URL}sprite`
      }, 12.5);
      /** The distance of the center of the first view from the row above it, in repeats. */
      const getPhase = async () => {
        const image = await harness!.render();
        const [x, y] = getProjectedPixel(projection.project, projection.center, harness!.view);
        const starts = findRedStripes(image, [x, 4], [x, HEIGHT - 4]);
        const phase = (y - 4 - starts[0]) / getRepeatLength(starts);
        return phase - Math.floor(phase);
      };
      const phase = await getPhase();
      for (const move of [0.002, 0.005]) {
        harness.setView({center: [lng, lat + move]});
        const change = (await getPhase()) - phase;
        expect(Math.abs(change - Math.round(change)), `${move} degrees to the north`).toBeLessThan(0.05);
      }
    }
  );

  test.each(['columns', 'rows'])(
    `${DEVICE_TYPE}: ${projection.name} draws the pattern of a wall in the size of the Web Mercator map of the same scale: %s`,
    async pattern => {
      const worldSize = 512 * 2 ** Math.floor(mercatorZoom);
      // MapLibre GL JS draws a wall of 65,536 / 2^z meters one pixel high: this one has 4 repeats.
      const height = (4 * 16 * 65536) / 2 ** Math.floor(mercatorZoom);
      // Inside one tile, in its middle: the pattern starts again in each tile.
      const tileWidth = 360 / 2 ** Math.floor(mercatorZoom);
      const middle = (Math.floor((lng + 180) / tileWidth) + 0.5) * tileWidth - 180;
      const [west, east, north] = [middle - 0.035, middle + 0.035, lat + 0.001];
      const wall = {
        type: 'Polygon',
        coordinates: [[[west, lat], [east, lat], [east, north], [west, north], [west, lat]]]
      };
      const style = createVectorStyle(
        [{type: 'Feature', properties: {}, geometry: wall}],
        [{id: 'pattern', type: 'fill-extrusion', source: 'shapes',
          paint: {'fill-extrusion-pattern': pattern, 'fill-extrusion-height': height}}]
      );
      Object.assign(style.sources.shapes, {buffer: 0});
      serveStripes();
      harness = createHarness(projection, {...style, sprite: `${TILE_URL}sprite`}, 12.5, [middle, lat]);
      harness.setView({pitch: 60});
      const image = await harness.render();
      const [viewport] = harness.deck.getViewports();
      if (pattern === 'rows') {
        const [base, top] = [0, height].map(elevation => viewport.project([middle, lat, elevation]));
        expect(findRedStripes(image, base, top)).toHaveLength(4);
      } else {
        const ends = [middle - 0.03, middle + 0.03].map(x => viewport.project([x, lat, height / 2]));
        const starts = findRedStripes(image, ends[0], ends[1]);
        const length = Math.hypot(ends[1][0] - ends[0][0], ends[1][1] - ends[0][1]);
        const repeats = ((0.06 / 360) * worldSize) / 16;
        expect(Math.abs(length / getRepeatLength(starts) / repeats - 1)).toBeLessThan(0.055);
      }
    }
  );
}

test(`${DEVICE_TYPE}: UTM zone 32N shows style layers by the zoom of the Web Mercator map of the same scale`, async () => {
  const projection = PROJECTIONS[0];
  const [lng, lat] = projection.center;
  const ring = [[lng - 0.02, lat - 0.02], [lng + 0.02, lat - 0.02], [lng + 0.02, lat + 0.02],
    [lng - 0.02, lat + 0.02]];
  // One polygon in two style layers: yellow below zoom 12, green from zoom 12.
  harness = createHarness(projection, createVectorStyle([
    {type: 'Feature', properties: {}, geometry: {type: 'Polygon', coordinates: [[...ring, ring[0]]]}}
  ], [
    {id: 'far', type: 'fill', source: 'shapes', maxzoom: 12, paint: {'fill-color': '#ffff00'}},
    {id: 'near', type: 'fill', source: 'shapes', minzoom: 12, paint: {'fill-color': '#00ff00'}}
  ]), 12.5);
  // At latitude 48 a Web Mercator map of this scale has the zoom 12.5 + log2(cos(48)) = 11.92.
  let image = await harness.render();
  expect(findPixels(image, isYellow).count).toBeGreaterThan(5000);
  expect(findPixels(image, isGreen).count).toBe(0);
  // Zoom 12.7 of the view is zoom 12.12 of that map.
  harness.setView({zoom: 12.7});
  image = await harness.render();
  expect(findPixels(image, isGreen).count).toBeGreaterThan(5000);
  expect(findPixels(image, isYellow).count).toBe(0);
});

if (DEVICE_TYPE === 'webgl') {
  // Terrarium elevation tiles of a plane that rises to the east, without exceeding the encoding range.
  const serveEastwardSlope = (longitudeOrigin = 4, metersPerDegree = 1500) =>
    serveFiles(path => {
      const [z, x] = path.replace('.png', '').split('/').map(Number);
      const tile = new OffscreenCanvas(TILE_SIZE, TILE_SIZE);
      const context = tile.getContext('2d')!;
      const pixels = context.createImageData(TILE_SIZE, TILE_SIZE);
      for (let column = 0; column < TILE_SIZE; column++) {
        const longitude = ((x + column / TILE_SIZE) / 2 ** z) * 360 - 180;
        const elevation = 32768 + Math.max(0, Math.min(30000, (longitude - longitudeOrigin) * metersPerDegree));
        for (let row = 0; row < TILE_SIZE; row++) {
          const offset = (row * TILE_SIZE + column) * 4;
          pixels.data[offset] = Math.floor(elevation / 256);
          pixels.data[offset + 1] = Math.floor(elevation) % 256;
          pixels.data[offset + 2] = Math.floor((elevation % 1) * 256);
          pixels.data[offset + 3] = 255;
        }
      }
      context.putImageData(pixels, 0, 0);
      return toPngResponse(tile);
    });

  // Hillshade and color-relief layers are drawn on WebGL only.
  test(`${DEVICE_TYPE}: UTM zone 32N draws a hillshade on the tiles of the zone`, async () => {
    const projection = PROJECTIONS[0];
    // A visible gradient across the whole 60-degree domain, staying below Terrarium's 32,767 m ceiling.
    const requests = serveEastwardSlope(-23, 480);
    harness = createHarness(projection, {
      version: 8,
      sources: {
        dem: {type: 'raster-dem', tiles: [`${TILE_URL}{z}/{x}/{y}.png`], tileSize: TILE_SIZE,
          encoding: 'terrarium', maxzoom: 10}
      },
      layers: [
        BACKGROUND,
        {id: 'relief', type: 'hillshade', source: 'dem',
          paint: {'hillshade-shadow-color': '#ff0000', 'hillshade-highlight-color': '#ff0000',
            'hillshade-accent-color': '#ff0000', 'hillshade-exaggeration': 1}}
      ]
    }, 2);
    const image = await harness.render();
    expect(requests.length).toBeGreaterThan(0);
    // The slope is shaded across the rendering domain, not just the six-degree area of use.
    const isShaded = ([r, g, b]: number[]) => r > 60 && r > g + 30 && r > b + 20;
    const shaded = findPixels(image, isShaded);
    const zoneEdges = getUtmDomainRowEdges(projection, harness.view);
    expect(isShaded(getPixel(image, (zoneEdges[0] + zoneEdges[1]) / 2, HEIGHT / 2))).toBe(true);
    expect(shaded.count).toBeGreaterThan((zoneEdges[1] - zoneEdges[0]) * HEIGHT * 0.8);
    // Each tile image lies in the zone: its west and east edges, at the middle row, to 3 pixels.
    const row = Math.round(HEIGHT / 2);
    const columns = Array.from({length: WIDTH}, (_, x) => x).filter(x => isShaded(getPixel(image, x, row)));
    expect(Math.abs(columns[0] - zoneEdges[0])).toBeLessThan(3);
    expect(Math.abs(columns[columns.length - 1] + 1 - zoneEdges[1])).toBeLessThan(3);
    // Outside the zone the background shows.
    expect(isBackground(getPixel(image, 8, HEIGHT / 2))).toBe(true);
    expect(isBackground(getPixel(image, WIDTH - 8, HEIGHT / 2))).toBe(true);
  });

  /**
   * The mean shade, in red, at the center of an equirectangular view of a sphere of `radius`
   * at the scale of zoom 6 on the Earth, over a plane that rises to the east by `slope` meters
   * for each meter of ground of that sphere.
   */
  const renderSlopeShade = async (radius: number, slope: number): Promise<number> => {
    const requests = serveFiles(path => {
      const [z, x] = path.replace('.png', '').split('/').map(Number);
      const tile = new OffscreenCanvas(TILE_SIZE, TILE_SIZE);
      const context = tile.getContext('2d')!;
      const pixels = context.createImageData(TILE_SIZE, TILE_SIZE);
      for (let column = 0; column < TILE_SIZE; column++) {
        const longitude = ((x + (column + 0.5) / TILE_SIZE) / 2 ** z) * 360 - 180;
        const ground = (radius * Math.max(-6, Math.min(6, longitude)) * Math.PI) / 180;
        const elevation = 32768 + slope * ground;
        for (let row = 0; row < TILE_SIZE; row++) {
          const offset = (row * TILE_SIZE + column) * 4;
          pixels.data[offset] = Math.floor(elevation / 256);
          pixels.data[offset + 1] = Math.floor(elevation) % 256;
          pixels.data[offset + 2] = Math.floor((elevation % 1) * 256);
          pixels.data[offset + 3] = 255;
        }
      }
      context.putImageData(pixels, 0, 0);
      return toPngResponse(tile);
    });
    const sphere: Projection = {
      name: `sphere R=${radius}`,
      crs: `+proj=eqc +R=${radius} +units=m +no_defs`,
      project: ([lng, lat]) => [(radius * lng * Math.PI) / 180, (radius * lat * Math.PI) / 180],
      center: [0, 0]
    };
    harness = createHarness(sphere, {
      version: 8,
      sources: {
        dem: {type: 'raster-dem', tiles: [`${TILE_URL}{z}/{x}/{y}.png`], tileSize: TILE_SIZE,
          encoding: 'terrarium', maxzoom: 10}
      },
      layers: [
        BACKGROUND,
        {id: 'relief', type: 'hillshade', source: 'dem',
          paint: {'hillshade-shadow-color': '#ff0000', 'hillshade-highlight-color': '#ff0000',
            'hillshade-accent-color': '#ff0000', 'hillshade-exaggeration': 1}}
      ]
    }, 6 + Math.log2(6378137 / radius));
    const image = await harness.render();
    expect(requests.length).toBeGreaterThan(0);
    expect(harness.errors).toEqual([]);
    let sum = 0;
    let count = 0;
    for (let y = HEIGHT / 2 - 40; y < HEIGHT / 2 + 40; y++) {
      for (let x = WIDTH / 2 - 40; x < WIDTH / 2 + 40; x++) {
        sum += getPixel(image, x, y)[0];
        count++;
      }
    }
    harness.destroy();
    harness = undefined;
    globalThis.fetch = realFetch;
    return sum / count;
  };

  test(`${DEVICE_TYPE}: a hillshade shades a slope by the radius of the sphere of the CRS`, async () => {
    const earth = await renderSlopeShade(6378137, 0.05);
    // The Moon: the same slope, on a sphere 3.67 times smaller, at the same degrees per pixel.
    const moon = await renderSlopeShade(1737400, 0.05);
    expect(earth).toBeGreaterThan(30);
    expect(Math.abs(moon - earth)).toBeLessThan(3);
  });

  test(`${DEVICE_TYPE}: UTM zone 32N colors the elevations of the zone by a ramp`, async () => {
    const projection = PROJECTIONS[0];
    const requests = serveEastwardSlope();
    harness = createHarness(projection, {
      version: 8,
      sources: {
        dem: {type: 'raster-dem', tiles: [`${TILE_URL}{z}/{x}/{y}.png`], tileSize: TILE_SIZE,
          encoding: 'terrarium', maxzoom: 10}
      },
      layers: [
        BACKGROUND,
        {id: 'relief', type: 'color-relief', source: 'dem',
          paint: {'color-relief-color':
            ['interpolate', ['linear'], ['elevation'], 0, '#0000ff', 12000, '#ff0000']}}
      ]
    }, 2);
    const image = await harness.render();
    expect(requests.length).toBeGreaterThan(0);
    // At 9°E the plane is 7500 meters high: 5/8 of the way from blue to red.
    const middle = getProjectedPixel(projection.project, [9, 48], harness.view);
    const [r, g, b] = getPixel(image, middle[0], middle[1]);
    expect(Math.abs(r - 159)).toBeLessThanOrEqual(8);
    expect(g).toBeLessThanOrEqual(2);
    expect(Math.abs(b - 96)).toBeLessThanOrEqual(8);
    // Red grows to the east across the zone.
    const west = getProjectedPixel(projection.project, [7, 48], harness.view);
    const east = getProjectedPixel(projection.project, [11, 48], harness.view);
    expect(getPixel(image, east[0], east[1])[0]).toBeGreaterThan(getPixel(image, west[0], west[1])[0] + 60);
    // Outside the zone the background shows.
    expect(isBackground(getPixel(image, 8, HEIGHT / 2))).toBe(true);
    expect(isBackground(getPixel(image, WIDTH - 8, HEIGHT / 2))).toBe(true);
  });
}
}
