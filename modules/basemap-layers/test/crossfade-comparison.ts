// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * Draws one style layer with MapLibre GL JS and with the sublayers of a tile of `BasemapLayer`, at rest and
 * while its dashes or its patterns fade between two integer zooms.
 */

import {Deck, _GlobeView as GlobeView, type Layer, MapView} from '@deck.gl/core';
import {webgl2Adapter} from '@luma.gl/core/webgl';
import {webgpuAdapter} from '@luma.gl/core/webgpu';
import {Matrix4} from '@math.gl/core/matrix';
import * as maplibregl from 'maplibre-gl';
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import {afterEach, expect, vi} from 'vitest';
import {getTileFeaturesInLngLat} from '../src/projected-tile-data';
import type {SpriteAtlas} from '../src/sprite';
import {vectorTile} from './backend-paint-tests';

declare const __TEST_DEVICE__: 'webgl' | 'webgpu';
export const deviceType = typeof __TEST_DEVICE__ === 'undefined' ? 'webgl' : __TEST_DEVICE__;

// The software GPU of the test lanes draws these frames slowly.
vi.setConfig({testTimeout: 120000});
// The dependency optimizer moves the bundle that MapLibre finds its worker with.
maplibregl.setWorkerUrl(maplibreWorkerUrl);

/** The width and the height of the view, in pixels. */
export const SIZE = 256;
/** The tile of the scenes. */
const TILE = {x: 16, y: 15, z: 5};
/** The side of the tile, in pixels at its zoom. */
const TILE_SIZE = 512;

/** The longitude and the latitude of a place, which is given in pixels from the middle of the tile at zoom 5. */
export function toLngLat([x, y]: number[]): [number, number] {
  const scale = 2 ** TILE.z;
  const mercatorY = Math.PI * (1 - (2 * (TILE.y + 0.5 + y / TILE_SIZE)) / scale);
  return [
    ((TILE.x + 0.5 + x / TILE_SIZE) / scale) * 360 - 180,
    (Math.atan(Math.sinh(mercatorY)) * 180) / Math.PI
  ];
}

/** The place of a longitude and latitude in the tile: from 0 to 1, with y to the south. */
function toTilePosition([longitude, latitude]: number[]): number[] {
  const scale = 2 ** TILE.z;
  const mercatorY = Math.asinh(Math.tan((latitude * Math.PI) / 180));
  return [
    ((longitude + 180) / 360) * scale - TILE.x,
    ((1 - mercatorY / Math.PI) / 2) * scale - TILE.y
  ];
}

/** The props of the sublayers of the tile, as `BasemapLayer` draws them on a map or on a globe. */
function getTileProps(features: FadeScene['features'], isGlobe: boolean): Record<string, unknown> {
  const convert = (coordinates: any): any =>
    typeof coordinates[0] === 'number' ? toTilePosition(coordinates) : coordinates.map(convert);
  const data = features.map(({geometry, ...feature}) => ({
    ...feature,
    geometry: {type: geometry.type, coordinates: convert(geometry.coordinates)}
  }));
  const tile = {index: TILE};
  if (isGlobe) {
    return {
      tile,
      data: getTileFeaturesInLngLat(data, TILE, 'globe'),
      coordinateSystem: 'lnglat',
      globeTile: [TILE.x, TILE.y, TILE.z]
    };
  }
  const side = 512 / 2 ** TILE.z;
  return {
    tile,
    data,
    modelMatrix: new Matrix4().scale([side, -side, 1]),
    coordinateOrigin: [side * TILE.x, 512 - side * TILE.y, 0],
    coordinateSystem: 'cartesian'
  };
}

/** What to draw: a style layer of features, which are inside the tile. */
export type FadeScene = {
  layer: {type: string; layout?: Record<string, unknown>; paint?: Record<string, unknown>};
  features: {
    type: string;
    properties: Record<string, unknown>;
    geometry: {type: string; coordinates: any[]};
  }[];
  /** The images of the patterns. */
  images?: Record<string, ImageData>;
  pitch?: number;
  /** Whether the view is a globe. */
  isGlobe?: boolean;
};

let deck: Deck<any> | null = null;
let map: maplibregl.Map | null = null;
let element: HTMLElement | null = null;

function release(): void {
  deck?.finalize();
  deck = null;
  map?.remove();
  map = null;
  element?.remove();
  element = null;
}

afterEach(release);

/** The deck of the last `drawTile`. */
export function getDeck(): Deck<any> {
  return deck!;
}

const wait = (milliseconds: number) => new Promise(resolve => setTimeout(resolve, milliseconds));

/** Adds an element of the size of the view to the page. */
function addElement<T extends 'canvas' | 'div'>(name: T): HTMLElementTagNameMap[T] {
  release();
  const added = document.createElement(name);
  added.style.cssText = `position: absolute; left: 0; top: 0; width: ${SIZE}px; height: ${SIZE}px;`;
  document.body.append(added);
  element = added;
  return added;
}

/** The red, green, blue and alpha of each pixel of a canvas on white, 0 to 255. */
function getPixels(canvas: HTMLCanvasElement): Uint8ClampedArray {
  const copy = document.createElement('canvas');
  copy.width = copy.height = SIZE;
  const context = copy.getContext('2d')!;
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, SIZE, SIZE);
  context.drawImage(canvas, 0, 0);
  return context.getImageData(0, 0, SIZE, SIZE).data;
}

/**
 * Draws the scene with MapLibre GL JS at each zoom in turn, and returns the pixels of the last view. The
 * fade in time takes so long that this view shows it as it is just after the view crossed an integer
 * zoom. A `fadeDuration` of 0 shows the view after the fade.
 */
export async function drawMapLibre(
  {layer, features, images = {}, pitch = 0, isGlobe = false}: FadeScene,
  zooms: number[],
  fadeDuration = 1e12
): Promise<Uint8ClampedArray> {
  const current = new maplibregl.Map({
    container: addElement('div'),
    style: {
      version: 8,
      projection: {type: isGlobe ? 'globe' : 'mercator'},
      sources: {scene: {type: 'geojson', data: {type: 'FeatureCollection', features}}},
      layers: [{id: 'scene', source: 'scene', ...layer}]
    } as any,
    center: toLngLat([0, 0]),
    zoom: zooms[0],
    pitch,
    pixelRatio: 1,
    fadeDuration,
    interactive: false,
    attributionControl: false,
    canvasContextAttributes: {preserveDrawingBuffer: true}
  });
  map = current;
  current.setMissingStyleImageResolver(id => {
    current.addImage(id, images[id]);
  });
  await new Promise(resolve => current.once('idle', resolve));
  for (const zoom of zooms.slice(1)) {
    current.jumpTo({zoom});
    // The map is not idle during a fade.
    for (let frames = 0; frames < 5; ) {
      current.triggerRepaint();
      await new Promise(resolve => current.once('render', resolve));
      frames += current.areTilesLoaded() ? 1 : 0;
    }
  }
  return getPixels(current.getCanvas());
}

/** Puts images next to each other in a sprite. */
async function createSprite(images: Record<string, ImageData>): Promise<SpriteAtlas> {
  const entries = Object.entries(images);
  const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
  const canvas = new OffscreenCanvas(
    sum(entries.map(([, {width}]) => width)),
    Math.max(...entries.map(([, {height}]) => height))
  );
  const context = canvas.getContext('2d')!;
  const mapping: SpriteAtlas['mapping'] = {};
  let x = 0;
  for (const [name, image] of entries) {
    const {width, height} = image;
    context.putImageData(image, x, 0);
    mapping[name] = {x, y: 0, width, height, mask: false, pixelRatio: 1};
    x += width;
  }
  return {id: 'default', image: await createImageBitmap(canvas), mapping};
}

/** A view of the tile: its zoom, the time in milliseconds, and the zoom of its sublayers if another. */
export type TileView = {zoom: number; now?: number; tileZoom?: number};

/**
 * Draws the scene with the sublayers of a tile of `BasemapLayer` in each view in turn, and returns the pixels
 * of the last view.
 */
export async function drawTile(
  {layer: styleLayer, features, images, pitch = 0, isGlobe = false}: FadeScene,
  views: TileView[]
): Promise<Uint8ClampedArray> {
  let time = 0;
  const getTime = () => time;
  const clocks = {
    lineDashFadeClock: getTime,
    linePatternFadeClock: getTime,
    fillPatternFadeClock: getTime
  };
  const sprites = images && [await createSprite(images)];
  const tileProps = getTileProps(features, isGlobe);
  const getLayers = ({zoom, tileZoom = zoom}: TileView) => {
    const mode = isGlobe ? 'globe' : 'map';
    const style = {id: 'scene', ...styleLayer};
    return vectorTile(style, features, deviceType, tileZoom, mode, sprites, tileProps)
      .flat(Infinity)
      .filter(Boolean)
      .map((layer: Layer) => layer.clone({...clocks, pickable: true} as any));
  };
  const [longitude, latitude] = toLngLat([0, 0]);
  const getViewState = ({zoom}: TileView) => ({longitude, latitude, zoom, pitch});
  const canvas = addElement('canvas');
  let frames = 0;
  let pixels: Uint8ClampedArray = new Uint8ClampedArray();
  const current = new Deck({
    canvas,
    width: SIZE,
    height: SIZE,
    useDevicePixels: false,
    deviceProps: {
      type: deviceType,
      adapters: [webgl2Adapter, webgpuAdapter],
      webgl: {preserveDrawingBuffer: true}
    },
    onDeviceInitialized: device => expect(device.type).toBe(deviceType),
    views: isGlobe ? new GlobeView({id: 'scene'}) : new MapView({id: 'scene'}),
    viewState: getViewState(views[0]),
    layers: getLayers(views[0]),
    onError: error => {
      throw error;
    },
    onAfterRender: () => {
      frames++;
      pixels = getPixels(canvas);
    }
  });
  deck = current;
  for (const view of views) {
    time = view.now ?? 0;
    current.setProps({viewState: getViewState(view), layers: getLayers(view)});
    frames = 0;
    // The view can draw some frames before its layers and their pipelines are ready.
    for (let count = 0; count === 0 || frames < 3 || !pixels.some(value => value < 55); count++) {
      expect(count, 'frames without a dark pixel').toBeLessThan(1000);
      current.redraw('fade');
      await wait(20);
    }
  }
  return pixels;
}

/** The sum of the differences between two frames, as a part of the ink of the first one. */
export function getDifference(expected: Uint8ClampedArray, actual: Uint8ClampedArray): number {
  let ink = 0;
  let difference = 0;
  for (let index = 0; index < expected.length; index++) {
    ink += 255 - expected[index];
    difference += Math.abs(expected[index] - actual[index]);
  }
  expect(ink).toBeGreaterThan(3 * 255 * SIZE);
  return difference / ink;
}
