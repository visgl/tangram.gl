// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {AttributeManager, Deck, Layer, MapView} from '@deck.gl/core';
import type {Device} from '@luma.gl/core';
import {webgl2Adapter} from '@luma.gl/core/webgl';
import {webgpuAdapter} from '@luma.gl/core/webgpu';
import {Model} from '@luma.gl/engine';
import {afterEach, expect, test} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {triangulateTileFills} from '../src/fill-worker';
import {MapPathBatches} from '../src/map-path-batches';
import {createStableFrameWait} from './stable-frame';
import {createWorkCounter, type WorkCounter} from './work-counter';
import BUDGETS from './work-counts.json';

// Counts the work of the basemap along a short route over a small generated city: a cold load, a
// rest, a pan that keeps the same tiles, a zoom to the next level and a tilt. The test finds work
// that a change adds, not slower work. Fixed rules say what must never happen. Budgets in
// `work-counts.json` are upper limits for each device and step. A change that raises a count must
// change that file, so that the change shows in review.
//
// The number of tiles in one frame follows from the time that the frame before took (see
// `TileResultQueue`). Each frame with new tiles also updates the layers that the tiles share. The
// budgets of the zoom step are for one tile per frame, the most work.
// In the cold step, the center tile often draws one frame before the others. On WebGPU, the text of
// the other tiles then makes compute shaders and font atlas mipmaps in that second frame too: up to
// 27 shaders, not 22. The budget is for the two frames.

declare const __TEST_DEVICE__: 'webgl' | 'webgpu';
const deviceType = typeof __TEST_DEVICE__ === 'undefined' ? 'webgl' : __TEST_DEVICE__;

const WIDTH = 384;
const HEIGHT = 384;
/** The frames of the rest and the pan steps. */
const FRAMES = 30;
/** Degrees of longitude for one pixel at zoom 4, the pan of one frame. */
const PAN_STEP = 360 / (256 * 2 ** 4);

let deck: Deck<any> | null = null;
let parent: HTMLDivElement | null = null;
let counter: WorkCounter | null = null;
const stableFrames = createStableFrameWait({
  getDeck: () => deck,
  width: WIDTH,
  height: HEIGHT,
  minLayers: 2
});

afterEach(() => {
  stableFrames.cancel();
  deck?.finalize();
  deck = null;
  parent?.remove();
  parent = null;
  counter?.restore();
  counter = null;
});

const ring = (x0: number, y0: number, x1: number, y1: number) => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
  [x0, y0]
];

const LAND_KINDS = ['park', 'forest', 'grass', 'residential', 'industrial', 'water'];
const ROAD_CLASSES = ['motorway', 'primary', 'secondary', 'street', 'path'];

// Tiles that arrive in different frames make the counts of a step change from run to run. The
// fetch holds each reply until no new request has come for `RELEASE_DELAY` ms, and then gives all
// held replies together.
const RELEASE_DELAY = 20;
let heldReplies: (() => void)[] = [];
let releaseTimer: number | undefined;

function holdReply(): Promise<void> {
  return new Promise(resolve => {
    heldReplies.push(resolve);
    window.clearTimeout(releaseTimer);
    releaseTimer = window.setTimeout(() => {
      const replies = heldReplies;
      heldReplies = [];
      for (const reply of replies) reply();
    }, RELEASE_DELAY);
  });
}

/** The features of a tile of the city, in tile-local coordinates. The same tile gives the same features. */
async function fetchTile(url: string) {
  await holdReply();
  const [z, x, y] = url
    .match(/(\d+)\/(\d+)\/(\d+)\.mvt/)!
    .slice(1)
    .map(Number);
  const land = LAND_KINDS.map((kind, index) => {
    const column = index % 3;
    const row = Math.floor(index / 3);
    const x0 = 0.05 + column * 0.31;
    const y0 = 0.05 + row * 0.46;
    return {
      type: 'Feature',
      properties: {layerName: 'landuse', kind},
      geometry: {type: 'Polygon', coordinates: [ring(x0, y0, x0 + 0.27, y0 + 0.4)]}
    };
  });
  const roads = ROAD_CLASSES.flatMap((kind, index) => {
    const v = 0.1 + index * 0.18;
    return [
      {
        type: 'Feature',
        properties: {layerName: 'transportation', class: kind, rank: index},
        geometry: {type: 'LineString', coordinates: [[-0.05, v], [1.05, v]]}
      },
      {
        type: 'Feature',
        properties: {layerName: 'transportation', class: kind, rank: index},
        geometry: {type: 'LineString', coordinates: [[v, -0.05], [v, 1.05]]}
      }
    ];
  });
  const buildings = [0.2, 0.45, 0.7].map((v, index) => ({
    type: 'Feature',
    properties: {layerName: 'building', height: 50_000 * (index + 1)},
    geometry: {type: 'Polygon', coordinates: [ring(v, 0.55, v + 0.1, 0.65)]}
  }));
  const place = {
    type: 'Feature',
    properties: {layerName: 'place', name: `C${z}${x}${y}`},
    geometry: {type: 'Point', coordinates: [0.5, 0.3]}
  };
  return [...land, ...roads, ...buildings, place];
}

/** About 30 style layers: fills with and without outlines, cased lines, a dashed line, extrusions and labels. */
function cityStyle() {
  const fills = LAND_KINDS.map((kind, index) => ({
    id: `landuse-${kind}`,
    type: 'fill',
    'source-layer': 'landuse',
    filter: ['==', ['get', 'kind'], kind],
    paint: {
      'fill-color': ['#88cc77', '#336633', '#aadd88', '#ddccbb', '#ccbbcc', '#6699dd'][index],
      ...(index % 2 ? {'fill-antialias': false} : {'fill-outline-color': '#555555'})
    }
  }));
  const water = {
    id: 'water-shade',
    type: 'fill',
    'source-layer': 'landuse',
    filter: ['==', ['get', 'kind'], 'water'],
    paint: {'fill-color': '#3366cc', 'fill-opacity': 0.4}
  };
  const roads = ROAD_CLASSES.flatMap((kind, index) => [
    {
      id: `road-${kind}-casing`,
      type: 'line',
      'source-layer': 'transportation',
      filter: ['==', ['get', 'class'], kind],
      paint: {'line-color': '#444444', 'line-width': 8 - index}
    },
    {
      id: `road-${kind}`,
      type: 'line',
      'source-layer': 'transportation',
      filter: ['==', ['get', 'class'], kind],
      paint: {
        'line-color': index < 2 ? '#ffcc44' : '#ffffff',
        'line-width': ['interpolate', ['linear'], ['zoom'], 4, 5 - index * 0.8, 6, 7 - index]
      }
    }
  ]);
  const extras = [
    {
      id: 'road-rank-tint',
      type: 'line',
      'source-layer': 'transportation',
      paint: {'line-color': ['match', ['get', 'rank'], 0, '#ff8800', 1, '#ffaa00', '#eeeeee'],
        'line-width': 1, 'line-opacity': 0.6}
    },
    {
      id: 'rail',
      type: 'line',
      'source-layer': 'transportation',
      filter: ['==', ['get', 'class'], 'path'],
      paint: {'line-color': '#aa0000', 'line-width': 2, 'line-dasharray': [2, 2]}
    },
    {
      id: 'building-3d',
      type: 'fill-extrusion',
      'source-layer': 'building',
      paint: {'fill-extrusion-color': '#998877', 'fill-extrusion-height': ['get', 'height']}
    },
    {
      id: 'place-label',
      type: 'symbol',
      'source-layer': 'place',
      layout: {'text-field': ['get', 'name'], 'text-size': 14},
      paint: {'text-color': '#000000'}
    },
    {
      id: 'road-label',
      type: 'symbol',
      'source-layer': 'none',
      layout: {'text-field': 'x'}
    }
  ];
  const layers = [...fills, water, ...roads, ...extras].map(layer => ({...layer, source: 'city'}));
  return {
    version: 8,
    sources: {city: {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']}},
    layers: [{id: 'background', type: 'background', paint: {'background-color': '#f4f0e8'}}, ...layers]
  } as any;
}

/** The counts of one step. */
type StepCounts = {
  /** Change in `RenderPipelines Created` of luma.gl's `GPU Resource Counts`. */
  pipelines: number;
  /** Calls to `device.createRenderPipeline`: pipelines compiled before the call returns. */
  syncPipelines: number;
  /** Calls to `device.createRenderPipelineAsync`. */
  asyncPipelines: number;
  /** Change in `Shaders Created`. */
  shaders: number;
  /** Change in `Buffers Created`. */
  buffers: number;
  /** Change in `Textures Created`. */
  textures: number;
  /** Change in `Resources Active`. */
  resourcesActive: number;
  /** Layers in the layer manager at the end of the step. */
  activeLayers: number;
  /** Calls to `Layer._initialize`. */
  layersInitialized: number;
  /** Calls to `Layer._update` that updated the layer state (`needsUpdate()` was true). */
  layersUpdated: number;
  /** Calls to `Layer._finalize`. */
  layersFinalized: number;
  /** Calls to `AttributeManager._updateAttribute`. */
  attributeUpdates: number;
  /** The sum of the instance counts of the attribute updates. */
  attributeInstances: number;
  /** Calls to `MapPathBatches.collect` that computed new path groups. */
  pathGroupMisses: number;
  /** The most `Model.draw` calls in one frame of the step. */
  drawsPerFrame: number;
  /** The `Model.draw` calls of each frame of the step. */
  frameDraws: number[];
};

const STEPS = ['cold', 'rest', 'pan', 'zoom', 'tilt'] as const;
type Step = (typeof STEPS)[number];
type Budget = Partial<Record<keyof StepCounts, number>>;
const budgets = (BUDGETS as unknown as Record<string, Record<Step, Budget>>)[deviceType];

const GPU_STATS = {
  pipelines: 'RenderPipelines Created',
  shaders: 'Shaders Created',
  buffers: 'Buffers Created',
  textures: 'Textures Created',
  resourcesActive: 'Resources Active'
} as const;

function readGpuStats(device: Device | null): Record<keyof typeof GPU_STATS, number> {
  const stats = device?.statsManager.getStats('GPU Resource Counts');
  const entries = Object.entries(GPU_STATS).map(([key, name]) => [key, stats?.get(name).count ?? 0]);
  return Object.fromEntries(entries) as Record<keyof typeof GPU_STATS, number>;
}

/** Records the counts of one step at a time. */
class StepRecorder {
  device: Device | null = null;
  syncPipelines = 0;
  asyncPipelines = 0;
  frameDraws: number[] = [];
  private gpuStart = readGpuStats(null);
  private syncStart = 0;
  private asyncStart = 0;
  private drawsAtFrame = 0;

  constructor(readonly counter: WorkCounter) {}

  /** Counts the pipeline calls of `device`. */
  watchDevice(device: Device): void {
    this.device = device;
    const create = device.createRenderPipeline.bind(device);
    const createAsync = device.createRenderPipelineAsync.bind(device);
    device.createRenderPipeline = props => {
      this.syncPipelines++;
      return create(props);
    };
    device.createRenderPipelineAsync = props => {
      this.asyncPipelines++;
      return createAsync(props);
    };
  }

  begin(): void {
    this.counter.reset();
    this.gpuStart = readGpuStats(this.device);
    this.syncStart = this.syncPipelines;
    this.asyncStart = this.asyncPipelines;
    this.drawsAtFrame = 0;
    this.frameDraws = [];
  }

  /** Call after each frame. */
  frame(): void {
    const draws = this.counter.counts.draws;
    this.frameDraws.push(draws - this.drawsAtFrame);
    this.drawsAtFrame = draws;
  }

  end(): StepCounts {
    const gpu = readGpuStats(this.device);
    const counts = this.counter.counts;
    return {
      pipelines: gpu.pipelines - this.gpuStart.pipelines,
      syncPipelines: this.syncPipelines - this.syncStart,
      asyncPipelines: this.asyncPipelines - this.asyncStart,
      shaders: gpu.shaders - this.gpuStart.shaders,
      buffers: gpu.buffers - this.gpuStart.buffers,
      textures: gpu.textures - this.gpuStart.textures,
      resourcesActive: gpu.resourcesActive - this.gpuStart.resourcesActive,
      activeLayers: (deck as any).layerManager.getLayers().length,
      layersInitialized: counts.layersInitialized,
      layersUpdated: counts.layersUpdated,
      layersFinalized: counts.layersFinalized,
      attributeUpdates: counts.attributeUpdates,
      attributeInstances: counts.attributeInstances,
      pathGroupMisses: counts.pathGroupMisses,
      drawsPerFrame: Math.max(0, ...this.frameDraws),
      frameDraws: this.frameDraws
    };
  }
}

/** Resolves after `count` frames. Calls `onFrame` after each frame, before the next one. */
let onFrame: (() => void) | null = null;
function waitFrames(count: number, each?: (index: number) => void): Promise<void> {
  return new Promise(resolve => {
    let index = 0;
    onFrame = () => {
      index++;
      if (index >= count) {
        onFrame = null;
        resolve();
        return;
      }
      each?.(index);
    };
  });
}

/** Whether two frames have the same pixels. Compares 4 bytes at a time: it runs for each frame. */
function sameImage(a: ImageData, b: ImageData): boolean {
  const left = new Uint32Array(a.data.buffer);
  const right = new Uint32Array(b.data.buffer);
  for (let i = 0; i < left.length; i++) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}

/** Resolves when every layer has loaded and five frames in a row are the same. */
function stableFrame(): Promise<unknown> {
  return stableFrames.waitForStableFrame({
    frames: 5,
    isSame: sameImage,
    timeout: 30_000
  });
}

/** A text table of the counts of each step, for the failure messages. */
function formatTable(results: Partial<Record<Step, StepCounts>>): string {
  const keys = Object.keys(results.cold ?? {}).filter(key => key !== 'frameDraws');
  const rows = keys.map(key =>
    [key.padEnd(20), ...STEPS.map(step => String((results[step] as any)?.[key] ?? '-').padStart(7))].join('')
  );
  return [['count'.padEnd(20), ...STEPS.map(step => step.padStart(7))].join(''), ...rows].join('\n');
}

test(`the basemap route stays within its work counts on ${deviceType}`, async () => {
  // Start the fill workers first. The time that a worker takes to start changes from run to run,
  // and with it the frames in which the cold tiles arrive and the counts of the cold step.
  await triangulateTileFills(await fetchTile('0/0/0.mvt'), null);
  counter = createWorkCounter({Layer, AttributeManager, Model, MapPathBatches});
  const recorder = new StepRecorder(counter);
  const results: Partial<Record<Step, StepCounts>> = {};
  let viewState = {longitude: 0, latitude: 0, zoom: 4, pitch: 0, bearing: 0};

  parent = document.createElement('div');
  document.body.append(parent);
  recorder.begin();
  const cold = stableFrame();
  deck = new Deck({
    parent,
    width: WIDTH,
    height: HEIGHT,
    useDevicePixels: false,
    deviceProps: {type: deviceType, adapters: [deviceType === 'webgpu' ? webgpuAdapter : webgl2Adapter]},
    onDeviceInitialized: device => {
      expect(device.type).toBe(deviceType);
      recorder.watchDevice(device);
    },
    views: new MapView({id: 'map', repeat: false}),
    viewState,
    layers: [new BasemapLayer({id: 'basemap', mode: 'map', fetch: fetchTile, style: cityStyle()})],
    _animate: true,
    onAfterRender: () => {
      recorder.frame();
      onFrame?.();
      stableFrames.deckProps.onAfterRender();
    },
    onError: error => stableFrames.fail(error)
  });

  // 1. Cold load.
  await cold;
  results.cold = recorder.end();

  // 2. Rest: frames with no change.
  recorder.begin();
  await waitFrames(FRAMES);
  results.rest = recorder.end();

  // 3. Pan by one pixel in each frame. The view keeps the same tiles.
  recorder.begin();
  await waitFrames(FRAMES, index => {
    viewState = {...viewState, longitude: index * PAN_STEP};
    deck!.setProps({viewState});
  });
  results.pan = recorder.end();

  // 4. Zoom one level: new tiles load.
  recorder.begin();
  const zoomed = stableFrame();
  viewState = {...viewState, zoom: 5};
  deck.setProps({viewState});
  await zoomed;
  results.zoom = recorder.end();

  // 5. Tilt.
  recorder.begin();
  const tilted = stableFrame();
  viewState = {...viewState, pitch: 40};
  deck.setProps({viewState});
  await tilted;
  results.tilt = recorder.end();

  const table = formatTable(results);
  console.log(`work counts on ${deviceType}\n${table}\n` +
    STEPS.map(step => `${step} frame draws: ${results[step]!.frameDraws.join(',')}`).join('\n'));
  // The counter must see the work, or the rules below check nothing.
  expect(results.cold.drawsPerFrame, table).toBeGreaterThan(0);
  expect(results.cold.layersInitialized, table).toBeGreaterThan(0);
  expect(results.cold.pathGroupMisses, table).toBeGreaterThan(0);

  // Fixed rules: work that must never happen when nothing changes or when the view keeps its tiles.
  for (const step of ['rest', 'pan'] as const) {
    const counts = results[step]!;
    for (const key of ['layersInitialized', 'attributeUpdates', 'pipelines', 'shaders', 'buffers'] as const) {
      expect(counts[key], `${step} ${key}\n${table}`).toBe(0);
    }
  }
  expect(results.pan!.pathGroupMisses, `pan pathGroupMisses\n${table}`).toBe(0);
  const restDraws = results.rest!.frameDraws;
  expect(restDraws, `rest frame draws\n${table}`).toEqual(restDraws.map(() => restDraws[0]));

  // Budgets: upper limits for each step.
  for (const step of STEPS) {
    for (const [key, limit] of Object.entries(budgets[step])) {
      const value = (results[step] as any)[key] as number;
      expect(value, `${step} ${key} is over its budget of ${limit}\n${table}`).toBeLessThanOrEqual(limit);
    }
  }
  // A CI shard runs many browser tests at the same time. The route takes about 5 s alone.
}, 120_000);
