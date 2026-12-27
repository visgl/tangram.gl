// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/* eslint-disable import/no-extraneous-dependencies */
import {describe, expect, test, vi} from 'vitest';
import {WebMercatorViewport} from '@deck.gl/core';
import {testLayerAsync} from '@deck.gl/test-utils/vitest';
import {BasemapLayer} from '../src/basemap-layer.ts';
import {getBasemapLayers} from '../src/index.ts';
import {ZoomStepBudget, getZoomStepBudget} from '../src/zoom-step-budget.ts';

/** A budget with a clock and frame ends that the test controls. */
function createBudget(targetMs = 10) {
  let time = 0;
  let end = () => {};
  const budget = new ZoomStepBudget({
    targetMs,
    now: () => time,
    afterFrame: callback => {
      end = callback;
    }
  });
  /** Does all the tiles that fit in one frame, each of `tileMs`, and returns their number. */
  const runFrame = (tiles: number, tileMs: number, otherMs = 0) => {
    budget.begin();
    let done = 0;
    while (done < tiles && budget.take('tile')) {
      done++;
    }
    time += done * tileMs + otherMs;
    end();
    return done;
  };
  const addTime = (ms: number) => {
    time += ms;
  };
  return {budget, runFrame, addTime, endFrame: () => end()};
}

describe('ZoomStepBudget', () => {
  test('does all work in one frame when it is fast', () => {
    const {runFrame} = createBudget();
    for (let i = 0; i < 40; i++) {
      runFrame(4, 0.1);
    }
    expect(runFrame(30, 0.1)).toBe(30);
  });

  test('does less work per frame when it is slow, but always some', () => {
    const {runFrame} = createBudget();
    const counts = Array.from({length: 8}, () => runFrame(30, 5));
    expect(counts[0]).toBe(5);
    expect(counts.at(-1)).toBe(2);
    const slower = Array.from({length: 8}, () => runFrame(30, 50));
    expect(slower.at(-1)).toBe(1);
  });

  test('does not count the time of a frame without such work', () => {
    const {runFrame} = createBudget();
    for (let i = 0; i < 40; i++) {
      runFrame(0, 0, 30);
    }
    for (let i = 0; i < 20; i++) {
      runFrame(30, 1, 30);
    }
    expect(runFrame(30, 1, 30)).toBeGreaterThanOrEqual(8);
  });

  test('counts work that cannot wait against the work that can', () => {
    const {budget} = createBudget();
    for (let i = 0; i < 5; i++) {
      budget.charge('newTile');
    }
    expect(budget.take('label')).toBe(false);
  });

  test('does not take the time of new tiles for that of a zoom step', () => {
    const {budget, runFrame, endFrame, addTime} = createBudget();
    for (let i = 0; i < 40; i++) {
      runFrame(30, 0.1);
    }
    for (let i = 0; i < 10; i++) {
      budget.charge('newTile');
      addTime(20);
      endFrame();
    }
    expect(runFrame(30, 0.1)).toBe(30);
  });

  test('calls each frame end callback once', () => {
    const {budget, runFrame, endFrame} = createBudget();
    const callback = vi.fn();
    budget.onFrameEnd(callback);
    budget.onFrameEnd(callback);
    expect(callback).not.toHaveBeenCalled();
    endFrame();
    runFrame(1, 1);
    expect(callback).toHaveBeenCalledTimes(1);
  });
});

const TILE_COUNT = 40;

const styleOf = (color: string): any => ({
  version: 8,
  sources: {tiles: {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']}},
  layers: [
    {
      id: 'roads',
      type: 'line',
      source: 'tiles',
      'source-layer': 'roads',
      paint: {
        'line-color': color,
        'line-width': ['interpolate', ['linear'], ['zoom'], 10, 1, 14, 5]
      }
    },
    {
      id: 'places',
      type: 'symbol',
      source: 'tiles',
      'source-layer': 'places',
      layout: {'text-field': '{name}', 'text-size': ['step', ['zoom'], 10, 12.25, 12]}
    }
  ]
});

const FEATURES = [
  {
    type: 'Feature',
    geometry: {
      type: 'LineString',
      coordinates: [
        [0, 0],
        [1, 1]
      ]
    },
    properties: {layerName: 'roads'}
  },
  {
    type: 'Feature',
    geometry: {type: 'Point', coordinates: [0.5, 0.5]},
    properties: {layerName: 'places', name: 'Town'}
  }
];

/** Renders the vector tile layer of a style as deck.gl does: the state goes to the next layer. */
function createMap() {
  const tiles = Array.from({length: TILE_COUNT}, (_, x) => ({
    id: `${x}-0-12`,
    index: {x, y: 0, z: 12},
    bbox: {left: 0, top: 0, right: 1, bottom: 1},
    isVisible: true,
    isSettled: true,
    content: FEATURES
  }));
  const tileLayers = new Map<string, any[]>();
  const context = {viewport: {zoom: 12}};
  const state: any = {
    tileset: {tiles},
    tileLayers,
    tilesetViews: new Map([['default', {isTileVisible: (tile: any) => tile.isVisible}]])
  };
  let current: any;
  /** The tiles whose sublayers were made since the last `render`. */
  const made = new Set<string>();
  const render = (zoom: number, styleDefinition: any) => {
    const layer: any = getBasemapLayers({
      idPrefix: 'test',
      mode: 'map',
      zoom,
      styleDefinition
    }).find((l: any) => l.id === 'test-tiles');
    layer.context = context;
    layer.state = state;
    layer.setNeedsUpdate = vi.fn();
    layer.getCurrentLayer = () => layer;
    const {renderSubLayers} = layer;
    layer.renderSubLayers = (props: any) => {
      made.add(props.tile.id);
      return renderSubLayers.call(layer, props);
    };
    made.clear();
    // deck.gl clears the sublayers of the tiles when an update trigger changes.
    tileLayers.clear();
    current = layer;
    return layer.renderLayers();
  };
  /** Ends the frame, and renders the next one as the layer asked for it. */
  const nextFrame = async () => {
    await Promise.resolve();
    if (current.setNeedsUpdate.mock.calls.length === 0) {
      return null;
    }
    current.setNeedsUpdate.mockClear();
    return current.renderLayers();
  };
  const renderAgain = () => current.renderLayers();
  return {tiles, render, renderAgain, nextFrame, made, state, context};
}

const labelsOf = (layers: any[]) => layers.flat(3).filter((l: any) => l?.props?.tiles);

describe('a zoom step of the vector tile layer', () => {
  test('is shared between frames, the labels last, until all tiles have it', async () => {
    const style = styleOf('#ff0000');
    const {render, nextFrame, made} = createMap();
    const [firstLabels] = labelsOf(render(12, style));
    expect(made.size).toBe(TILE_COUNT);
    await nextFrame();

    let labels = labelsOf(render(12.25, style));
    expect(made.size).toBeGreaterThan(0);
    expect(made.size).toBeLessThan(TILE_COUNT);
    expect(labels[0]).toBe(firstLabels);

    for (let i = 0; i < 100; i++) {
      const layers = await nextFrame();
      if (!layers) {
        break;
      }
      labels = labelsOf(layers);
    }
    expect(made.size).toBe(TILE_COUNT);
    expect(labels[0]).not.toBe(firstLabels);
    expect(await nextFrame()).toBeNull();
  });

  test('changes the labels after their longest wait, also when tiles take all the time', async () => {
    const style = styleOf('#ff0000');
    const {render, nextFrame, state, context} = createMap();
    const [firstLabels] = labelsOf(render(12, style));
    await nextFrame();
    // Each frame has time for one tile and for no label.
    const budget = getZoomStepBudget(context);
    let isTileDone = false;
    vi.spyOn(budget, 'take').mockImplementation(kind => {
      const canTake = kind === 'tile' && !isTileDone;
      isTileDone ||= canTake;
      return canTake;
    });

    let labels = labelsOf(render(12.25, style));
    let frames = 1;
    while (labels[0] === firstLabels && frames < TILE_COUNT) {
      isTileDone = false;
      labels = labelsOf(await nextFrame());
      frames++;
    }
    expect(frames).toBe(13);
    expect(state.waitingTiles.size).toBeGreaterThan(0);
  });

  test('keeps only the labels of the current views while tiles wait', async () => {
    const style = styleOf('#ff0000');
    const {render, nextFrame, state} = createMap();
    render(12, style);
    await nextFrame();
    const view = {isTileVisible: (tile: any) => tile.isVisible};
    state.tilesetViews = new Map([
      ['left', view],
      ['right', view]
    ]);
    expect(labelsOf(render(12, style))).toHaveLength(2);
    await nextFrame();

    const labels = labelsOf(render(12.25, style));
    expect(state.waitingTiles.size).toBeGreaterThan(0);
    expect(labels).toHaveLength(2);
  });

  test('shows a new style in all tiles at once, also while tiles wait', async () => {
    const {render, nextFrame, made, state} = createMap();
    const style = styleOf('#ff0000');
    render(12, style);
    await nextFrame();
    render(12.25, style);
    expect(state.waitingTiles.size).toBeGreaterThan(0);
    render(12.25, styleOf('#0000ff'));
    expect(made.size).toBe(TILE_COUNT);
    expect(state.waitingTiles.size).toBe(0);
  });

  test('a tile cleared for another reason than a zoom step does not wait', async () => {
    const {render, renderAgain, nextFrame, made, state} = createMap();
    render(12, styleOf('#ff0000'));
    await nextFrame();
    made.clear();
    state.tileLayers.clear();
    renderAgain();
    expect(made.size).toBe(TILE_COUNT);
    expect(state.waitingTiles.size).toBe(0);
  });

  test('a changed prop shows in all tiles at once', async () => {
    const {render, nextFrame, made, state} = createMap();
    const style = styleOf('#ff0000');
    render(12, style);
    await nextFrame();
    // Set by `updateState`, which this test does not run.
    state.didPropsChange = true;
    render(12.25, style);
    expect(made.size).toBe(TILE_COUNT);
  });

  test('a tile hidden while it waits is made again when it is shown', async () => {
    const style = styleOf('#ff0000');
    const {tiles, render, nextFrame, made, state} = createMap();
    render(12, style);
    await nextFrame();
    render(12.25, style);
    const tile = tiles.find(({id}) => state.waitingTiles.has(id))!;
    tile.isVisible = false;
    while (await nextFrame());
    expect(made.has(tile.id)).toBe(false);

    tile.isVisible = true;
    render(12.25, style);
    expect(made.has(tile.id)).toBe(true);
  });
});

test('a mounted BasemapLayer shares a zoom step between frames', async () => {
  const style: any = {
    version: 8,
    sources: {
      geo: {
        type: 'geojson',
        data: {
          type: 'Feature',
          geometry: {
            type: 'LineString',
            coordinates: [
              [-0.05, -0.05],
              [0.05, 0.05]
            ]
          },
          properties: {}
        }
      }
    },
    layers: [
      {
        id: 'line',
        type: 'line',
        source: 'geo',
        paint: {'line-width': ['interpolate', ['linear'], ['zoom'], 10, 1, 18, 5]}
      }
    ]
  };
  const viewportAt = (zoom: number) =>
    new WebMercatorViewport({width: 2000, height: 2000, longitude: 0, latitude: 0, zoom});
  const waiting = (layer: any): number => {
    const tileLayer = layer.context.layerManager
      .getLayers()
      .find((l: any) => l.state?.waitingTiles);
    return tileLayer.state.waitingTiles.size;
  };
  let waitingAfterStep: number | undefined;
  await testLayerAsync({
    Layer: BasemapLayer,
    createSpy: (obj: any, method: string) => vi.spyOn(obj, method),
    resetSpy: spy => (spy as any).mockClear?.(),
    onError: error => {
      throw error;
    },
    testCases: [
      {title: 'load', props: {id: 'basemap', style}, viewport: viewportAt(15.3)},
      {
        title: 'zoom step',
        viewport: viewportAt(15.6),
        onAfterUpdate: ({layer}) => {
          waitingAfterStep ??= waiting(layer);
        }
      }
    ]
  });
  expect(waitingAfterStep).toBeGreaterThan(0);
}, 20000);
