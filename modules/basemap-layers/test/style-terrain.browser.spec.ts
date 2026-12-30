// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {Deck, log, MapView, _GlobeView as GlobeView} from '@deck.gl/core';
import {webgl2Adapter} from '@luma.gl/core/webgl';
import {afterEach, describe, expect, test} from 'vitest';
import {commands} from 'vitest/browser';
import {BasemapLayer} from '../src/basemap-layer';
import {BasemapLoadError} from '../src/basemap-error';
import {DemTileLayer} from '../src/hillshade-layer';
import {TerrainTileLayer} from '../src/terrain-layer';
import {toFixtureUrl} from './reference-render/fixtures';

// The style's `terrain` draws the basemap on a surface from a raster-dem source: a color relief of
// Mount Rainier, from the four recorded terrarium tiles that meet at the center of the view.

const env = (import.meta as any).env || {};
/** With `VITE_TERRAIN_OUTPUT=1`, each render is written to `reference-render/__output__/`. */
const OUTPUT = env.VITE_TERRAIN_OUTPUT === '1';

const SIZE = 256;
const BACKGROUND = [242, 239, 233];
const VIEW_STATE = {
  longitude: -121.81640625,
  latitude: 46.8000594467873,
  zoom: 10 + Math.log2(300 / 256),
  pitch: 0,
  bearing: 0
};
/** Pitched toward the north-west, so that the mountain hides some of the land behind it. */
const PITCHED = {...VIEW_STATE, pitch: 60, bearing: -30};

/** A lake west of the summit, a road across the view and a point on the summit of Mount Rainier. */
const SHAPES = {
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      properties: {},
      geometry: {
        type: 'Polygon',
        coordinates: [[[-121.9, 46.78], [-121.86, 46.78], [-121.86, 46.81], [-121.9, 46.81], [-121.9, 46.78]]]
      }
    },
    {
      type: 'Feature',
      properties: {},
      geometry: {type: 'LineString', coordinates: [[-121.95, 46.75], [-121.7, 46.85]]}
    },
    {type: 'Feature', properties: {}, geometry: {type: 'Point', coordinates: [-121.7603, 46.8528]}}
  ]
};

function getStyle(terrain?: object): any {
  return {
    version: 8,
    sources: {
      dem: {
        type: 'raster-dem',
        tiles: [
          toFixtureUrl('https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png')
        ],
        encoding: 'terrarium',
        tileSize: 256,
        maxzoom: 11
      },
      shapes: {type: 'geojson', data: SHAPES}
    },
    ...(terrain && {terrain}),
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': `rgb(${BACKGROUND})`}},
      {
        id: 'relief',
        type: 'color-relief',
        source: 'dem',
        paint: {
          'color-relief-color': [
            'interpolate',
            ['linear'],
            ['elevation'],
            400,
            '#0b6623',
            2000,
            '#e8d68f',
            4300,
            '#ffffff'
          ]
        }
      },
      {id: 'lake', type: 'fill', source: 'shapes', filter: ['==', '$type', 'Polygon'], paint: {'fill-color': '#1e50ff'}},
      {
        id: 'road',
        type: 'line',
        source: 'shapes',
        filter: ['==', '$type', 'LineString'],
        paint: {'line-color': '#ff0000', 'line-width': 4}
      },
      {
        id: 'summit',
        type: 'circle',
        source: 'shapes',
        filter: ['==', '$type', 'Point'],
        paint: {'circle-color': '#ff00ff', 'circle-radius': 6}
      }
    ]
  };
}

let deck: Deck<any> | null = null;
let parent: HTMLDivElement | null = null;

function release() {
  deck?.finalize();
  deck = null;
  parent?.remove();
  parent = null;
}

afterEach(release);

/** The pixels of the basemap, once every tile has loaded and two more frames are the same. */
function render(
  style: object,
  {
    mode = 'map',
    viewState = VIEW_STATE,
    moveTo,
    layer,
    basemapProps,
    ignoreDemLoad = false
  }: {
    mode?: 'map' | 'globe';
    viewState?: object;
    /** The view of the pixels, after a frame of `viewState`. */
    moveTo?: object;
    layer?: BasemapLayer;
    /** More props of the `BasemapLayer`. */
    basemapProps?: object;
    /** Do not wait for the DEM tiles, which may never load. */
    ignoreDemLoad?: boolean;
  } = {}
): Promise<Uint8ClampedArray> {
  release();
  parent = document.createElement('div');
  document.body.append(parent);
  return new Promise((resolve, reject) => {
    let settled = 0;
    let redrawPending = false;
    const isLoaded = () => {
      const layers = ((deck as any)?.layerManager?.getLayers() || []).filter(
        (layer: any) => !ignoreDemLoad || !isDemLayer(layer)
      );
      const tileLayers = layers.filter((layer: any) => layer.state?.tileset);
      // Without the DEM layers, the basemap's own loaded state is not checked: each style layer of
      // another source must have its layers.
      const hasStyleLayers =
        !ignoreDemLoad ||
        (style as any).layers
          .filter((styleLayer: any) => styleLayer.source && styleLayer.source !== 'dem')
          .every((styleLayer: any) =>
            layers.some((layer: any) => layer.id.includes(styleLayer.id))
          );
      return (
        hasStyleLayers &&
        // A tile that loaded is drawn once the layers have updated.
        !(deck as any)?.layerManager?.needsUpdate() &&
        tileLayers.length > 0 &&
        tileLayers.every((layer: any) => layer.state.tileset.selectedTiles) &&
        // The basemap waits for its DEM layers too: only the other drawn layers are checked.
        layers.every((layer: any) => (ignoreDemLoad && layer.isComposite) || layer.isLoaded)
      );
    };
    // As in `hillshade-globe.browser.spec.ts`: at most one browser frame is pending, and it draws
    // again only once every layer has loaded.
    const redrawWhenLoaded = (reason: string) => {
      if (redrawPending) {
        return;
      }
      redrawPending = true;
      const check = () =>
        window.requestAnimationFrame(() => {
          if (deck && !isLoaded()) {
            check();
            return;
          }
          redrawPending = false;
          deck?.redraw(reason);
        });
      check();
    };
    deck = new Deck({
      parent: parent!,
      width: SIZE,
      height: SIZE,
      useDevicePixels: false,
      deviceProps: {type: 'webgl', adapters: [webgl2Adapter]},
      onDeviceInitialized: device => expect(device.type).toBe('webgl'),
      views:
        mode === 'globe' ? new GlobeView({resolution: 36, id: 'view'}) : new MapView({id: 'view'}),
      viewState: viewState as any,
      layers: [
        layer?.clone({mode}) ||
          new BasemapLayer({
            id: 'basemap',
            mode,
            style: structuredClone(style) as any,
            ...basemapProps
          })
      ],
      onAfterRender: () => {
        if (!isLoaded()) {
          redrawWhenLoaded('load');
          return;
        }
        // The terrain textures are drawn in the frame after the tiles load.
        if (settled++ < 3) {
          redrawWhenLoaded('settle');
          return;
        }
        if (moveTo) {
          settled = 0;
          deck!.setProps({viewState: moveTo});
          moveTo = undefined;
          return;
        }
        const copy = document.createElement('canvas');
        copy.width = SIZE;
        copy.height = SIZE;
        const context = copy.getContext('2d')!;
        context.drawImage(deck!.getCanvas()!, 0, 0);
        resolve(context.getImageData(0, 0, SIZE, SIZE).data);
      },
      onError: error => {
        // Only the four tiles at the center are recorded. Another tile answers 404: it has no
        // data, as in the reference renders, and is flat.
        if (error instanceof BasemapLoadError && error.kind === 'tile' && error.status === 404) {
          return;
        }
        reject(error);
      }
    });
  });
}

async function writeOutput(name: string, pixels: Uint8ClampedArray) {
  if (!OUTPUT) {
    return;
  }
  const canvas = document.createElement('canvas');
  canvas.width = SIZE;
  canvas.height = SIZE;
  canvas.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(pixels), SIZE, SIZE), 0, 0);
  await commands.writeFile(
    `modules/basemap-layers/test/reference-render/__output__/terrain-${name}.png`,
    canvas.toDataURL('image/png').split(',')[1],
    'base64'
  );
}

/** The share of pixels whose summed RGB differences are more than `threshold`. */
function changedShare(a: Uint8ClampedArray, b: Uint8ClampedArray, threshold = 24): number {
  let changed = 0;
  for (let index = 0; index < a.length; index += 4) {
    let difference = 0;
    for (let channel = 0; channel < 3; channel++) {
      difference += Math.abs(a[index + channel] - b[index + channel]);
    }
    if (difference > threshold) {
      changed++;
    }
  }
  return changed / (a.length / 4);
}

/** The share of pixels that are the clear color: no surface was drawn there. */
function clearShare(pixels: Uint8ClampedArray): number {
  let clear = 0;
  for (let index = 0; index < pixels.length; index += 4) {
    if (pixels[index + 3] === 0) {
      clear++;
    }
  }
  return clear / (pixels.length / 4);
}

/** The number of pixels within 40 (summed RGB) of `color`. */
function countColor(pixels: Uint8ClampedArray, color: number[]): number {
  let count = 0;
  for (let index = 0; index < pixels.length; index += 4) {
    let difference = 0;
    for (let channel = 0; channel < 3; channel++) {
      difference += Math.abs(pixels[index + channel] - color[channel]);
    }
    if (difference < 40) {
      count++;
    }
  }
  return count;
}

/** The lake and the road are draped on the surface. */
function expectDrapedShapes(pixels: Uint8ClampedArray) {
  expect(countColor(pixels, [30, 80, 255]), 'lake pixels').toBeGreaterThan(50);
  expect(countColor(pixels, [255, 0, 0]), 'road pixels').toBeGreaterThan(20);
}

/**
 * A layer of DEM tiles (terrain, hillshade or color relief), or one of its tile layers. A flat tile
 * of the terrain, which needs no DEM tile, is not one. No test here divides a DEM tile.
 */
function isDemLayer(layer: any): boolean {
  if (layer.id.includes(':terrain-view-')) {
    return false;
  }
  for (let current = layer; current; current = current.parent) {
    if (current instanceof DemTileLayer) {
      return true;
    }
  }
  return false;
}

function getTerrainLayers(): any[] {
  const layers = (deck as any)?.layerManager?.getLayers() || [];
  return layers.filter((layer: any) => layer instanceof TerrainTileLayer);
}

/**
 * A basemap whose terrain is pickable, as when an app or a test clones each of the basemap's tile
 * layers with `pickable: true` (see `ProbeBasemapLayer` in `reference-render/renderers.ts`).
 */
class PickableTerrainBasemapLayer extends BasemapLayer {
  static layerName = 'PickableTerrainBasemapLayer';

  renderLayers(): any {
    return (super.renderLayers() as any[]).map(layer =>
      layer instanceof TerrainTileLayer ? layer.clone({pickable: true}) : layer
    );
  }
}

/** The messages that deck.gl logs as errors while `callback` runs. */
function recordLogErrors(callback: () => void): string[] {
  const errors: string[] = [];
  // deck.gl's log keeps the console methods of when it loaded: its own method is recorded.
  const {error} = log;
  log.error = (...args: any[]) => {
    errors.push(String(args[0]));
    return error.apply(log, args as any);
  };
  try {
    callback();
  } finally {
    log.error = error;
  }
  return errors;
}

/** A terrarium PNG tile of 256 pixels at one elevation. */
async function getFlatTerrariumTile(elevation: number): Promise<Blob> {
  const value = elevation + 32768;
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const context = canvas.getContext('2d')!;
  context.fillStyle = `rgb(${Math.floor(value / 256)}, ${Math.floor(value) % 256}, 0)`;
  context.fillRect(0, 0, 256, 256);
  return new Promise(resolve => canvas.toBlob(blob => resolve(blob!), 'image/png'));
}

/** The pixel nearest the center of the pixels within 40 (summed RGB) of `color`. */
function findColor(pixels: Uint8ClampedArray, color: number[]): [number, number] | null {
  const found: [number, number][] = [];
  for (let index = 0; index < pixels.length; index += 4) {
    let difference = 0;
    for (let channel = 0; channel < 3; channel++) {
      difference += Math.abs(pixels[index + channel] - color[channel]);
    }
    if (difference < 40) {
      found.push([(index / 4) % SIZE, Math.floor(index / 4 / SIZE)]);
    }
  }
  if (!found.length) {
    return null;
  }
  const x = found.reduce((sum, [px]) => sum + px, 0) / found.length;
  const y = found.reduce((sum, [, py]) => sum + py, 0) / found.length;
  let best = found[0];
  for (const pixel of found) {
    if (Math.hypot(pixel[0] - x, pixel[1] - y) < Math.hypot(best[0] - x, best[1] - y)) {
      best = pixel;
    }
  }
  return best;
}

describe('style terrain', () => {
  test('draws the basemap on the terrain surface', async () => {
    const flat = await render(getStyle(), {viewState: PITCHED});
    await writeOutput('flat', flat);
    const terrain = await render(getStyle({source: 'dem', exaggeration: 1.5}), {
      viewState: PITCHED
    });
    await writeOutput('map', terrain);
    expect(getTerrainLayers()).toHaveLength(1);
    // The basemap covers the view: the surface shows the draped layers.
    expect(clearShare(terrain)).toBeLessThan(0.02);
    // The relief moves the colors on screen: the mountain rises toward the camera.
    expect(changedShare(flat, terrain)).toBeGreaterThan(0.2);
    expectDrapedShapes(terrain);
  }, 120_000);

  test('exaggeration 0 draws as the flat map', async () => {
    const flat = await render(getStyle(), {viewState: PITCHED});
    const terrain = await render(getStyle({source: 'dem', exaggeration: 0}), {viewState: PITCHED});
    await writeOutput('exaggeration-0', terrain);
    expect(getTerrainLayers()).toHaveLength(1);
    // Only texture resampling differs: the draped layers are drawn into a texture of each tile.
    expect(changedShare(flat, terrain, 48)).toBeLessThan(0.05);
  }, 120_000);

  test('draws on a globe', async () => {
    const flat = await render(getStyle(), {mode: 'globe', viewState: PITCHED});
    await writeOutput('globe-flat', flat);
    const terrain = await render(getStyle({source: 'dem', exaggeration: 1.5}), {
      mode: 'globe',
      viewState: PITCHED
    });
    await writeOutput('globe', terrain);
    expect(getTerrainLayers()).toHaveLength(1);
    expect(changedShare(flat, terrain)).toBeGreaterThan(0.2);
    expectDrapedShapes(terrain);
  }, 120_000);

  test('draws a layer with `line-layer-opacity` in the textures of the surface', async () => {
    const drawRoad = (paint: object, view: object = {viewState: PITCHED}) => {
      const style = getStyle({source: 'dem', exaggeration: 1.5});
      const road = style.layers.find(({id}: {id: string}) => id === 'road');
      Object.assign(road.paint, {'line-width': 12, ...paint});
      return render(style, view);
    };
    const without = await drawRoad({'line-opacity': 0});
    const expected = await drawRoad({'line-opacity': 0.5});
    const actual = await drawRoad({'line-layer-opacity': 0.5});
    await writeOutput('layer-opacity', actual);
    // The road crosses nothing: it is as a road whose features have the opacity.
    const road = changedShare(without, expected);
    expect(road).toBeGreaterThan(0.01);
    expect(changedShare(actual, expected)).toBeLessThan(0.01 * road);
    // The textures of the surface draw at another zoom than the screen. They take the opacity at
    // the zoom of the tiles, which stays 10 here, and so does the screen.
    const move = {viewState: {...PITCHED, zoom: 10}, moveTo: PITCHED};
    const moved = await drawRoad({'line-opacity': 0.5}, move);
    const step = await drawRoad({'line-layer-opacity': ['step', ['zoom'], 0.5, 10.1, 1]}, move);
    expect(changedShare(step, moved), 'step to 1').toBeLessThan(0.01 * road);
  }, 120_000);

  test('a pickable terrain does not write a non-existent layer into the picking buffer', async () => {
    const style = getStyle({source: 'dem', exaggeration: 1.5});
    const layer = new PickableTerrainBasemapLayer({
      id: 'basemap',
      pickable: true,
      style: structuredClone(style)
    });
    await render(style, {viewState: PITCHED, layer});
    expect(getTerrainLayers()[0]?.props.pickable).toBe(true);
    let picked: any[] = [];
    const errors = recordLogErrors(() => {
      picked = deck!.pickObjects({x: 0, y: 0, width: SIZE, height: SIZE});
    });
    // Each pixel of the surface without a draped feature held the alpha 255 of no layer.
    expect(errors).toEqual([]);
    // The draped features are still picked.
    const types = new Set(picked.map(info => info.object?.geometry?.type));
    expect(types).toContain('Polygon');
    expect(types).toContain('LineString');
  }, 120_000);

  test('draws the basemap flat where no DEM tile is loaded yet', async () => {
    // The DEM tiles never load: MapLibre GL JS draws the map flat until they do.
    const style = getStyle({source: 'dem', exaggeration: 1.5});
    const pixels = await render(style, {
      viewState: PITCHED,
      ignoreDemLoad: true,
      basemapProps: {loadOptions: {fetch: () => new Promise(() => {})}}
    });
    await writeOutput('dem-pending', pixels);
    expect(clearShare(pixels)).toBeLessThan(0.02);
    expectDrapedShapes(pixels);
  }, 120_000);

  test('draws the basemap flat on a globe where no DEM tile is loaded yet', async () => {
    const style = getStyle({source: 'dem', exaggeration: 1.5});
    const pixels = await render(style, {
      mode: 'globe',
      viewState: PITCHED,
      ignoreDemLoad: true,
      basemapProps: {loadOptions: {fetch: () => new Promise(() => {})}}
    });
    await writeOutput('globe-dem-pending', pixels);
    expect(clearShare(pixels)).toBeLessThan(0.02);
    expectDrapedShapes(pixels);
  }, 120_000);

  test('draws the basemap flat below the minzoom of the DEM source', async () => {
    const style = getStyle({source: 'dem', exaggeration: 1.5});
    style.sources.dem.minzoom = 13;
    const pixels = await render(style, {viewState: PITCHED, ignoreDemLoad: true});
    await writeOutput('dem-minzoom', pixels);
    expect(clearShare(pixels)).toBeLessThan(0.02);
    expectDrapedShapes(pixels);
  }, 120_000);

  test('draws the basemap flat outside the bounds of the DEM source', async () => {
    const style = getStyle({source: 'dem', exaggeration: 1.5});
    style.sources.dem.bounds = [0, 0, 1, 1];
    const pixels = await render(style, {viewState: PITCHED, ignoreDemLoad: true});
    await writeOutput('dem-bounds', pixels);
    expect(clearShare(pixels)).toBeLessThan(0.02);
    expectDrapedShapes(pixels);
  }, 120_000);

  test('the skirts close the gaps between tiles of very different heights', async () => {
    // A checkerboard of plateaus at 2000 m and tiles without data, which are flat at 0 m.
    const plateau = await getFlatTerrariumTile(2000);
    const fetch = async (url: string) => {
      const match = /\/(\d+)\/(\d+)\/(\d+)\.png/.exec(String(url));
      return match && (Number(match[2]) + Number(match[3])) % 2 === 0
        ? new Response(plateau, {headers: {'Content-Type': 'image/png'}})
        : new Response(null, {status: 404});
    };
    const pixels = await render(getStyle({source: 'dem'}), {
      viewState: PITCHED,
      basemapProps: {loadOptions: {fetch}}
    });
    await writeOutput('skirts', pixels);
    expect(clearShare(pixels)).toBeLessThan(0.02);
  }, 120_000);

  test('reports the picked point on the pitched terrain, not at elevation 0', async () => {
    const style = getStyle({source: 'dem', exaggeration: 1.5});
    const layer = new BasemapLayer({id: 'basemap', pickable: true, style: structuredClone(style)});
    const pixels = await render(style, {viewState: PITCHED, layer});
    const lake = findColor(pixels, [30, 80, 255]);
    expect(lake).toBeTruthy();
    const info = deck!.pickObject({x: lake![0], y: lake![1], radius: 0});
    expect(info?.object?.geometry?.type).toBe('Polygon');
    // deck.gl unprojects the pixel at elevation 0, west of the lake: the ray meets the ground there
    // only below the raised surface.
    const [longitude, latitude, elevation] = info!.coordinate as number[];
    expect(longitude).toBeGreaterThan(-121.905);
    expect(longitude).toBeLessThan(-121.855);
    expect(latitude).toBeGreaterThan(46.775);
    expect(latitude).toBeLessThan(46.815);
    expect(elevation).toBeGreaterThan(500);
  }, 120_000);

  // Each synchronous pick draws and reads the picking buffer. Check alternate rows in separate
  // tests so that software rendering can cover the full grid within the time limit.
  test.each([0, 3])('picks the draped lake and road on pitched terrain from row %i', async firstRow => {
    const style = getStyle({source: 'dem', exaggeration: 1.5});
    const layer = new BasemapLayer({id: 'basemap', pickable: true, style: structuredClone(style)});
    const pixels = await render(style, {viewState: PITCHED, layer});
    // Together the two tests sample every third pixel in each direction.
    const samples: {x: number; y: number; type: string}[] = [];
    for (let y = firstRow; y < SIZE; y += 6) {
      for (let x = 0; x < SIZE; x += 3) {
        const index = (y * SIZE + x) * 4;
        const [red, green, blue] = [pixels[index], pixels[index + 1], pixels[index + 2]];
        if (blue > 200 && red < 100 && green < 140) {
          samples.push({x, y, type: 'Polygon'});
        } else if (red > 200 && green < 80 && blue < 80) {
          samples.push({x, y, type: 'LineString'});
        }
      }
    }
    expect(samples.filter(sample => sample.type === 'Polygon').length).toBeGreaterThan(20);
    expect(samples.filter(sample => sample.type === 'LineString').length).toBeGreaterThan(10);
    let hits = {Polygon: 0, LineString: 0};
    const errors = recordLogErrors(() => {
      hits = {Polygon: 0, LineString: 0};
      for (const {x, y, type} of samples) {
        const info = deck!.pickObject({x, y, radius: 0});
        if (info?.object?.geometry?.type === type) {
          hits[type as keyof typeof hits]++;
        }
      }
    });
    // deck.gl culls a tile by its box at elevation 0: most of these pixels picked nothing.
    for (const type of ['Polygon', 'LineString'] as const) {
      const count = samples.filter(sample => sample.type === type).length;
      expect(hits[type] / count).toBeGreaterThanOrEqual(0.95);
    }
    expect(errors.filter(error => error.includes('non-existent layer'))).toEqual([]);
  }, 120_000);
});
