// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * Checks that a fill's antialiasing outline draws every edge of a ring on the near side of a
 * globe, and no edge on its far side. A globe culls the faces that look away from the camera:
 * the strip of each outline segment must face the camera on the near side whichever way the
 * segment runs on the screen, and face away on the far side, as the fill's own triangles do.
 * On a map nothing is culled, and every edge draws too.
 *
 * The fill is transparent and its outline red, on black, so that only the outline lights pixels.
 * The tiles are made by the test: the scene has no network data.
 */

import {CompositeLayer, Deck, type Layer, MapView, _GlobeView as GlobeView} from '@deck.gl/core';
import {webgl2Adapter} from '@luma.gl/core/webgl';
import {webgpuAdapter} from '@luma.gl/core/webgpu';
import {lngLatToWorld, worldToLngLat} from '@math.gl/geospatial/web-mercator';
import {afterEach, describe, expect, test, vi} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {FillOutlineLayer} from '../src/fill-outline-layer';
import {pathRangeClip} from '../src/path-range-clip';
import {PersistentFillLayer} from '../src/persistent-fill-layer';
import {createStableFrameWait} from './stable-frame';

declare const __TEST_DEVICE__: 'webgl' | 'webgpu';
const deviceType = typeof __TEST_DEVICE__ === 'undefined' ? 'webgl' : __TEST_DEVICE__;

const SIZE = 256;

let deck: Deck<any> | null = null;
let parent: HTMLDivElement | null = null;
/** The errors of the device. WebGPU reports a shader that it does not accept only there. */
let deviceErrors: string[] = [];

function cleanup() {
  deck?.finalize();
  deck = null;
  stableFrames.cancel();
  parent?.remove();
  parent = null;
}

afterEach(() => {
  cleanup();
  const errors = deviceErrors;
  deviceErrors = [];
  expect(errors).toEqual([]);
});

const stableFrames = createStableFrameWait({
  getDeck: () => deck,
  width: SIZE,
  background: '#000000',
  minLayers: 2
});

/** A closed ring from its west, south, east and north bounds, in degrees. */
function getRing(west: number, south: number, east: number, north: number): number[][] {
  return [
    [west, south],
    [east, south],
    [east, north],
    [west, north],
    [west, south]
  ];
}

/**
 * A basemap whose vector source, up to `maxZoom`, holds `ring` as a fill with a transparent color
 * and a red outline, on a black background. A tile holds the ring only when the ring lies inside
 * it: the ring must lie inside one tile at `maxZoom`.
 */
function basemap(ring: number[][], mode: 'map' | 'globe', maxZoom: number) {
  const fetch = async (url: string) => {
    const [z, x, y] = url
      .match(/(\d+)\/(\d+)\/(\d+)\.mvt/)!
      .slice(1)
      .map(Number);
    const scale = 2 ** z;
    const local = ring.map(position => {
      const [worldX, worldY] = lngLatToWorld(position as [number, number]);
      return [(worldX / 512) * scale - x, (1 - worldY / 512) * scale - y];
    });
    const inside = local.every(([u, v]) => u >= 0 && u <= 1 && v >= 0 && v <= 1);
    return inside
      ? [{type: 'Feature', properties: {layerName: 'shape'}, geometry: {type: 'Polygon', coordinates: [local]}}]
      : [];
  };
  return new BasemapLayer({
    id: 'basemap',
    mode,
    fetch,
    style: {
      version: 8,
      sources: {
        tiles: {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt'], maxzoom: maxZoom}
      },
      layers: [
        {id: 'background', type: 'background', paint: {'background-color': '#000000'}},
        {
          id: 'shape',
          type: 'fill',
          source: 'tiles',
          'source-layer': 'shape',
          paint: {'fill-color': 'rgba(0, 0, 0, 0)', 'fill-outline-color': '#ff0000'}
        }
      ]
    } as any
  });
}

/** A frame, and the deck's projection of a longitude and latitude to CSS pixels from the top left. */
type Frame = {image: ImageData; project: (position: number[]) => number[]};

async function render(
  layer: unknown,
  view: unknown,
  viewState: {longitude: number; latitude: number; zoom: number; pitch?: number; bearing?: number}
): Promise<Frame> {
  cleanup();
  parent = document.createElement('div');
  document.body.append(parent);
  // CI runs this file with coverage and other files in parallel. There a render can take more
  // than 20 s with nothing left to load. Keep the limit below the 60 s test limit.
  const frame = stableFrames.waitForStableFrame({frames: 5, timeout: 45_000});
  deck = new Deck({
    parent,
    width: SIZE,
    height: SIZE,
    useDevicePixels: false,
    deviceProps: {
      type: deviceType,
      adapters: [deviceType === 'webgpu' ? webgpuAdapter : webgl2Adapter],
      onError: ({message}: Error) => deviceErrors.push(message)
    } as any,
    onDeviceInitialized: device => expect(device.type).toBe(deviceType),
    views: view as any,
    viewState: {pitch: 0, bearing: 0, ...viewState} as any,
    layers: (Array.isArray(layer) ? layer : [layer]) as any,
    ...stableFrames.deckProps,
    onError: error => {
      throw error;
    }
  });
  const image = await frame;
  const viewport = deck.getViewports()[0];
  return {image, project: position => viewport.project(position)};
}

/** Whether a red pixel lies within `radius` pixels of the CSS position. */
function isRedNear(image: ImageData, [x, y]: number[], radius = 2): boolean {
  for (let row = Math.round(y) - radius; row <= Math.round(y) + radius; row++) {
    for (let column = Math.round(x) - radius; column <= Math.round(x) + radius; column++) {
      if (row < 0 || column < 0 || row >= image.height || column >= image.width) {
        continue;
      }
      const index = (row * image.width + column) * 4;
      if (image.data[index] > 60 && image.data[index + 1] < 40) {
        return true;
      }
    }
  }
  return false;
}

/** The number of red pixels of the frame. */
function countRed(image: ImageData): number {
  let count = 0;
  for (let index = 0; index < image.data.length; index += 4) {
    count += Number(image.data[index] > 60 && image.data[index + 1] < 40);
  }
  return count;
}

/** The share of points between `from` and `to`, away from both ends, with a red pixel near. */
function getDrawnShare(frame: Frame, from: number[], to: number[]): number {
  const samples = 40;
  let drawn = 0;
  for (let sample = 0; sample < samples; sample++) {
    // From 10% to 90% of the edge: the corners are left out.
    const t = 0.1 + (0.8 * sample) / (samples - 1);
    const position = [from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t];
    drawn += Number(isRedNear(frame.image, frame.project(position)));
  }
  return drawn / samples;
}

/** The share of each edge of the ring, south, east, north and west, that is drawn. */
function getEdgeShares(frame: Frame, ring: number[][]): Record<string, number> {
  const names = ['south', 'east', 'north', 'west'];
  return Object.fromEntries(
    names.map((name, index) => [name, getDrawnShare(frame, ring[index], ring[index + 1])])
  );
}

/** A square of 6 degrees inside the z4 tile 8/7, which spans 0 to 22.5 east and 0 to 21.9 north. */
const NEAR_RING = getRing(1, 1, 7, 7);
const NEAR_VIEW = {longitude: 4, latitude: 4, zoom: 4};

describe("a fill's outline", () => {
  test('draws every edge of a ring on the near side of a globe', async () => {
    const frame = await render(
      basemap(NEAR_RING, 'globe', 4),
      new GlobeView({id: 'globe', resolution: 10}),
      NEAR_VIEW
    );
    const shares = getEdgeShares(frame, NEAR_RING);
    for (const [edge, share] of Object.entries(shares)) {
      expect(share, `${edge} edge: ${JSON.stringify(shares)}`).toBeGreaterThan(0.95);
    }
  }, 60_000);

  test('keeps an explicit outline with its tile fill at a pitched map seam', async () => {
    const viewState = {longitude: 0, latitude: 0, zoom: 4.6, pitch: 40, bearing: 20};
    const makeLayer = (outlineColor = '#ff0000') => new BasemapLayer({
      id: 'basemap',
      mode: 'map',
      fetch: async () => [{
        type: 'Feature',
        properties: {layerName: 'land'},
        geometry: {type: 'Polygon', coordinates: [getRing(0, 0, 1, 1)]}
      }],
      style: {
        version: 8,
        sources: {tiles: {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']}},
        layers: [{
          id: 'park',
          type: 'fill',
          source: 'tiles',
          'source-layer': 'land',
          paint: {'fill-color': '#d8e8c8', 'fill-opacity': 0.7, 'fill-outline-color': outlineColor}
        }]
      }
    });

    // Repetition selects the per-tile renderer. The camera sees only one world.
    const reference = await render(makeLayer(), new MapView({id: 'map', repeat: true}), viewState);
    if (deviceType === 'webgpu') {
      // The green fill shows through the antialiased edge. Isolate the red channel of the stroke.
      const black = await render(makeLayer('#000000'), new MapView({id: 'map', repeat: true}), viewState);
      expect(reference.image.data.some((value, i) => i % 4 === 0 && value - black.image.data[i] > 60)).toBe(true);
    } else {
      expect(countRed(reference.image)).toBeGreaterThan(0);
    }
    const layer = makeLayer();
    const map = await render(layer, new MapView({id: 'map', repeat: false}), viewState);
    const leaves = (item: Layer): Layer[] =>
      item instanceof CompositeLayer ? item.getSubLayers().flatMap(leaves) : [item];
    const layers = leaves(layer);
    expect(layers.filter(item => item instanceof FillOutlineLayer).length).toBeGreaterThan(1);
    expect(layers.some(item => item instanceof PersistentFillLayer)).toBe(false);
    let difference = 0;
    for (let i = 0; i < map.image.data.length; i++) {
      difference = Math.max(difference, Math.abs(map.image.data[i] - reference.image.data[i]));
    }
    expect(difference).toBeLessThanOrEqual(2);
  }, 60_000);

  test('uploads all segments when new data needs larger buffers', async () => {
    const makeLayer = (id: string, count: number) => new FillOutlineLayer({
      id,
      // The corners are whole numbers: each position is a 32-bit float.
      data: Array.from({length: count}, (_, index) => getRing(2 * index - 9, -4, 2 * index - 8, 4)),
      getPath: (ring: number[][]) => ring,
      getColor: [255, 0, 0],
      getWidth: 1
    });
    // The frame wait needs two layers: the first one does not change.
    const makeLayers = (count: number) => [makeLayer('first', 1), makeLayer('outline', count)];
    const view = new MapView({id: 'map', repeat: false});
    const viewState = {longitude: 0, latitude: 0, zoom: 3.5};
    const reference = await render(makeLayers(9), view, viewState);
    await render(makeLayers(5), view, viewState);
    // Fewer than two times the segments: the new values without their low part fit the old buffer.
    const grown = stableFrames.waitForStableFrame({frames: 5, timeout: 45_000});
    deck!.setProps({layers: makeLayers(9)});
    const image = await grown;
    expect(countRed(reference.image)).toBeGreaterThan(0);
    expect(countRed(image)).toBe(countRed(reference.image));
  }, 60_000);

  test.runIf(deviceType === 'webgl')('shares one WebGL program for tile outlines and batched outlines', async () => {
    const layer = new BasemapLayer({
      id: 'basemap',
      mode: 'map',
      pickable: true,
      fetch: async () => [{
        type: 'Feature',
        properties: {layerName: 'land'},
        geometry: {type: 'Polygon', coordinates: [getRing(0, 0, 1, 1)]}
      }],
      style: {
        version: 8,
        sources: {tiles: {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']}},
        layers: [
          {
            id: 'park', type: 'fill', source: 'tiles', 'source-layer': 'land',
            paint: {'fill-color': '#d8e8c8', 'fill-outline-color': '#ff0000'}
          },
          {
            id: 'water', type: 'fill', source: 'tiles', 'source-layer': 'land',
            paint: {'fill-color': '#9ebdff'}
          }
        ]
      }
    });
    await render(layer, new MapView({id: 'map', repeat: false}),
      {longitude: 0, latitude: 0, zoom: 4.6, pitch: 40, bearing: 20});
    const outlines = (item: Layer): FillOutlineLayer[] => item instanceof CompositeLayer
      ? item.getSubLayers().flatMap(outlines)
      : item instanceof FillOutlineLayer ? [item] : [];
    const strokes = outlines(layer);
    expect(strokes.some(item => item.id.includes('"park"-polygons-stroke-outline'))).toBe(true);
    expect(strokes.some(item => item.id.includes('-map-outline-'))).toBe(true);
    expect(strokes.some(item => item.id.includes('-pick-polygons-stroke-outline'))).toBe(true);
    const programs = strokes.flatMap(item => item.getModels().map(model => model.pipeline.handle));
    expect(programs).toHaveLength(strokes.length);
    expect(programs[0]).toBeTruthy();
    expect(new Set(programs).size).toBe(1);
  }, 60_000);

  test('picks the same tile on both sides of a tilted implicit outline', async () => {
    const draw = async (repeat: boolean, id: string) => {
      const layer = new BasemapLayer({
        id: 'basemap',
        mode: 'map',
        pickable: true,
        fetch: async (url: string) => [{
          type: 'Feature',
          properties: {layerName: 'land', owner: url},
          geometry: {type: 'Polygon', coordinates: [getRing(0, 0, 1, 1)]}
        }],
        style: {
          version: 8,
          sources: {tiles: {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']}},
          layers: [{
            id, type: 'fill', source: 'tiles', 'source-layer': 'land',
            paint: {'fill-color': '#9ebdff'}
          }]
        }
      });
      const {image} = await render(layer, new MapView({id: 'map', repeat}),
        {longitude: 0, latitude: 0, zoom: 4.6, pitch: 40, bearing: 20});
      const owners: string[] = [];
      for (const x of [64, 126, 127, 128, 129, 192]) {
        const hit = await deck!.pickObjectAsync({x, y: 128});
        owners.push(hit?.object?.properties?.owner);
      }
      const count = (item: Layer): number => item instanceof CompositeLayer
        ? item.getSubLayers().reduce((n, child) => n + count(child), 0)
        : Number(item instanceof FillOutlineLayer && !item.props.pickable);
      const shared = count(layer);
      if (!repeat && id === 'water') {
        // Move the tile set into the cache and back. The original tile outlines must
        // still be restricted to the picking pass on return.
        for (const zoom of [5.6, 4.6]) {
          deck!.setProps({viewState: {longitude: 0, latitude: 0, zoom, pitch: 40, bearing: 20}});
          await stableFrames.waitForStableFrame({frames: 4, timeout: 15_000});
        }
        const spy = vi.spyOn(FillOutlineLayer.prototype, 'draw');
        try {
          deck!.redraw('check returned outline draws');
          expect(spy).toHaveBeenCalledTimes(1);
        } finally {
          spy.mockRestore();
        }
        const again = [];
        for (const x of [64, 126, 127, 128, 129, 192]) {
          const hit = await deck!.pickObjectAsync({x, y: 128});
          again.push(hit?.object?.properties?.owner);
        }
        expect(again).toEqual(owners);
      }
      return {owners, image, shared};
    };
    const tile = await draw(true, 'water');
    const reference = await draw(false, 'lake');
    const batch = await draw(false, 'water');
    expect(tile.owners.every(Boolean)).toBe(true);
    expect(new Set(tile.owners).size).toBeGreaterThan(1);
    expect(reference.owners).toEqual(tile.owners);
    expect(batch.owners).toEqual(tile.owners);
    expect(reference.shared).toBe(0);
    expect(batch.shared).toBe(1);
    let difference = 0;
    for (let i = 0; i < batch.image.data.length; i++) {
      const value = batch.image.data[i];
      difference = Math.max(difference, Math.abs(value - tile.image.data[i]),
        Math.abs(value - reference.image.data[i]));
    }
    expect(difference).toBeLessThanOrEqual(2);
  }, 60_000);

  test.each([0, 60])('draws the shared outline of several tiles as one outline per tile at pitch %d', async pitch => {
    const getDiamond = (x: number, y: number, radius: number) =>
      [[x, y - radius], [x + radius, y], [x, y + radius], [x - radius, y], [x, y - radius]];
    // One diamond in the tile, and one around each of its corners, which the edges of the tiles cut.
    const diamonds = [[0.5, 0.5, 0.2], [0, 0, 0.3], [1, 0, 0.3], [0, 1, 0.3], [1, 1, 0.3]];
    const getOutlines = (item: Layer): Layer[] => item instanceof CompositeLayer
      ? item.getSubLayers().flatMap(getOutlines)
      : item instanceof FillOutlineLayer && item.id.includes('-map-outline-') ? [item] : [];
    const makeLayer = (id: string) => new BasemapLayer({
      id: 'basemap',
      mode: 'map',
      fetch: async () => diamonds.map(([x, y, radius]) => ({
        type: 'Feature',
        properties: {layerName: 'land'},
        geometry: {type: 'Polygon', coordinates: [getDiamond(x, y, radius)]}
      })),
      style: {
        version: 8,
        sources: {tiles: {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']}},
        layers: [{id, type: 'fill', source: 'tiles', 'source-layer': 'land', paint: {'fill-color': '#ff0000'}}]
      }
    });
    const view = new MapView({id: 'map', repeat: false});
    const start = {longitude: 0, latitude: 0, zoom: 4.6, pitch, bearing: 20};
    // The view leaves some tiles: the shared outline hides their paths.
    const end = {...start, longitude: 24, latitude: 10};
    const getDifference = (a: ImageData, b: ImageData) =>
      a.data.reduce((most, value, index) => Math.max(most, Math.abs(value - b.data[index])), 0);

    // The basemap shares the outline of `water`, but not that of `lake`.
    const references = [(await render(makeLayer('lake'), view, start)).image];
    references.push((await render(makeLayer('lake'), view, end)).image);
    const layer = makeLayer('water');
    const {image} = await render(layer, view, start);
    expect(getOutlines(layer)).toHaveLength(1);
    expect(getDifference(image, references[0])).toBeLessThanOrEqual(2);

    const moved = stableFrames.waitForStableFrame({frames: 5, afterFrames: 2, timeout: 15_000});
    deck!.setProps({viewState: end});
    expect(getDifference(await moved, references[1])).toBeLessThanOrEqual(2);
  }, 60_000);

  test('cuts each path of a shared outline at its tile and its covers, and hides paths', async () => {
    // Two tiles of zoom 4, side by side. A tile of zoom 5 covers the east half of the first one.
    const size = 512 / 2 ** 4;
    const cover = {west: 0.5 + 1 / 32, north: 0.5, east: 0.5 + 1 / 16, south: 0.5 + 1 / 16};
    // The latitude in the tile, and the tile: [style part, offset x, offset y, whether it is visible].
    const paths = [
      {y: 0.25, tile: [0, 0, 0, 1]},
      {y: 0.5, tile: [0, size, 0, 1]},
      {y: 0.75, tile: [0, 0, 0, 0]}
    ];
    const layer = new FillOutlineLayer({
      id: 'outline',
      data: paths,
      getPath: ({y}: (typeof paths)[number]) => [[-0.2, y], [1.2, y]] as any,
      getPathTile: ({tile}: (typeof paths)[number]) => tile,
      getColor: [255, 0, 0],
      getWidth: 1,
      widthUnits: 'pixels',
      coordinateSystem: 'cartesian',
      coordinateOrigin: [256, 256, 0],
      modelMatrix: [size, 0, 0, 0, 0, -size, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      clipBounds: [0, 0, 1, 1],
      tileCovers: {getCovers: () => [cover]},
      extensions: [pathRangeClip]
    } as any);
    // The frame wait needs two layers.
    const empty = new FillOutlineLayer({id: 'empty', data: []});
    // A tile is 96 pixels wide, and the edge between the tiles is at pixel 128.
    const [longitude, latitude] = worldToLngLat([256 + size, 256 - size / 2]);
    const {image} = await render([layer, empty], new MapView({id: 'map', repeat: false}), {
      longitude, latitude, zoom: Math.log2(3)
    });
    /** The first and the last red column of the pixel rows near a latitude in the tile. */
    const getSpan = (y: number) => {
      const row = Math.round(SIZE / 2 + (y - 0.5) * 96);
      const columns: number[] = [];
      for (let index = (row - 2) * SIZE; index < (row + 3) * SIZE; index++) {
        if (image.data[index * 4] > 60) columns.push(index % SIZE);
      }
      return columns.length ? [Math.min(...columns), Math.max(...columns)] : null;
    };
    expect(paths.map(({y}) => getSpan(y))).toEqual([[32, 79], [128, 223], null]);
  }, 60_000);

  test('draws every edge of a ring on a map', async () => {
    const frame = await render(basemap(NEAR_RING, 'map', 4), new MapView({id: 'map'}), NEAR_VIEW);
    const shares = getEdgeShares(frame, NEAR_RING);
    for (const [edge, share] of Object.entries(shares)) {
      expect(share, `${edge} edge: ${JSON.stringify(shares)}`).toBeGreaterThan(0.95);
    }
  }, 60_000);

  test('draws no edge on the far side of a globe', async () => {
    // The same square, seen from its antipode: it lies right behind the center of the globe, in
    // a tile that the view loads at zoom 0.
    const frame = await render(basemap(NEAR_RING, 'globe', 0), new GlobeView({id: 'globe', resolution: 10}), {
      longitude: -176,
      latitude: -4,
      zoom: 0.5
    });
    const shares = getEdgeShares(frame, NEAR_RING);
    expect(countRed(frame.image), JSON.stringify(shares)).toBe(0);
  }, 60_000);

  test('draws the near part of a ring that crosses the horizon, and not its far part', async () => {
    // Seen from (20, 20), the horizon of the globe is less than 90 degrees of longitude away. The
    // ring spans 60 to 150 degrees east of the view, in edges of at most 6 degrees: outlines are
    // straight between their vertices. Its west edge, and the west of its north and south edges,
    // are on the near side. Its east edge, and the east of its north and south edges, are on the
    // far side, where they project onto the disc of the globe near where points 30 to 50 degrees
    // east of the view would, away from any part of the near side. The west edge runs south on
    // the screen, the east edge north.
    const south = 15;
    const north = 21;
    const longitudes = Array.from({length: 19}, (_, index) => 80 + index * 5);
    const ring = [
      ...longitudes.map(longitude => [longitude, south]),
      ...[...longitudes].reverse().map(longitude => [longitude, north]),
      [80, south]
    ];
    const frame = await render(basemap(ring, 'globe', 1), new GlobeView({id: 'globe', resolution: 10}), {
      longitude: 20,
      latitude: 20,
      zoom: 0.5
    });
    const shares = {
      west: getDrawnShare(frame, [80, north], [80, south]),
      nearNorth: getDrawnShare(frame, [80, north], [90, north]),
      nearSouth: getDrawnShare(frame, [80, south], [90, south]),
      east: getDrawnShare(frame, [170, south], [170, north]),
      farNorth: getDrawnShare(frame, [150, north], [170, north]),
      farSouth: getDrawnShare(frame, [150, south], [170, south])
    };
    const message = JSON.stringify(shares);
    expect(shares.west, message).toBeGreaterThan(0.95);
    expect(shares.nearNorth, message).toBeGreaterThan(0.95);
    expect(shares.nearSouth, message).toBeGreaterThan(0.95);
    expect(shares.east, message).toBe(0);
    expect(shares.farNorth, message).toBe(0);
    expect(shares.farSouth, message).toBe(0);
  }, 60_000);
});
