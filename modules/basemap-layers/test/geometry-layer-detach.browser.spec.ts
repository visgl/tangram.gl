// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * Compares the tree that keeps every `StyledGeoJsonLayer` with the tree in which a one-child
 * geometry layer is replaced by its drawing layer (see `StyledMVTLayer.detachGeometryLayers`):
 * the same pixels, the same picks and the same MapView batches, with fewer layers.
 */

import {
  CompositeLayer,
  Deck,
  Layer as DeckLayer,
  type Layer,
  MapView,
  _GlobeView as GlobeView
} from '@deck.gl/core';
import {webgl2Adapter} from '@luma.gl/core/webgl';
import {webgpuAdapter} from '@luma.gl/core/webgpu';
import {afterEach, describe, expect, test} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {setGeometryLayerDetach} from '../src/globe-layers';
import {FIXTURE_STYLE, HighlightBasemapLayer, fetchFixtureTile} from './geometry-detach-fixture';
import {createStableFrameWait} from './stable-frame';

declare const __TEST_DEVICE__: 'webgl' | 'webgpu';
const deviceType = typeof __TEST_DEVICE__ === 'undefined' ? 'webgl' : __TEST_DEVICE__;

const SIZE = 512;

/**
 * The draw index of each layer in the last frames, by layer id. deck.gl derives the default depth
 * bias from it, which the globe uses (see `getDetachedDrawingLayer`).
 */
const drawIndices = new Map<string, number>();
const drawLayer = (DeckLayer.prototype as any)._drawLayer;
(DeckLayer.prototype as any)._drawLayer = function (this: Layer, options: any) {
  drawIndices.set(this.id, options.uniforms?.layerIndex);
  return drawLayer.call(this, options);
};

let deck: Deck<any> | null = null;
let parent: HTMLDivElement | null = null;

const stableFrames = createStableFrameWait({getDeck: () => deck, width: SIZE, minLayers: 4});

function cleanup() {
  stableFrames.cancel();
  deck?.finalize();
  deck = null;
  parent?.remove();
  parent = null;
}

afterEach(() => {
  cleanup();
  setGeometryLayerDetach(true);
});

type Scene = {
  mode: 'map' | 'globe';
  viewState: Record<string, number>;
  layerProps?: Record<string, unknown>;
};

// A quarter tile from the corner of four tiles: most of one tile and the edges of three.
const CENTER = {longitude: 0.0055, latitude: 0.0165};

const SCENES: Record<string, Scene> = {
  'map z14': {mode: 'map', viewState: {...CENTER, zoom: 14}},
  'map z14 at pitch 40': {mode: 'map', viewState: {...CENTER, zoom: 14, pitch: 40, bearing: 20}},
  globe: {mode: 'globe', viewState: {longitude: 10, latitude: 20, zoom: 2.5}},
  // An ancestor with `_offset` gives its descendants a draw index resolver of their own.
  'globe, basemap with _offset 0': {
    mode: 'globe',
    viewState: {longitude: 10, latitude: 20, zoom: 2.5},
    layerProps: {_offset: 0}
  }
};

/** The fields of a pick that an app reads. */
function describePick(info: any) {
  if (!info) return null;
  return {
    index: info.index,
    object: info.object?.properties,
    layer: info.layer?.id,
    sourceLayer: info.sourceLayer?.id,
    sourceTileSubLayer: info.sourceTileSubLayer?.id,
    tile: info.tile?.id,
    featureType: info.featureType,
    basemapFeature: info.basemapFeature && {
      source: info.basemapFeature.source,
      sourceLayer: info.basemapFeature.sourceLayer,
      styleLayerId: info.basemapFeature.styleLayerId,
      properties: info.basemapFeature.properties
    }
  };
}

/** Every layer in the tree under `layer`, as `getSubLayers` gives it. */
function flattenTree(layer: Layer): Layer[] {
  return [
    layer,
    ...(layer instanceof CompositeLayer ? layer.getSubLayers().flatMap(child => flattenTree(child)) : [])
  ];
}

type Result = {
  image: ImageData;
  indices: [string, number][];
  picks: unknown[];
  layers: number;
  drawing: string[];
  batches: string[];
  geometryParents: number;
};

async function render(
  scene: Scene,
  detach: boolean,
  hover?: [number, number],
  highlight?: Record<string, unknown>
): Promise<Result> {
  cleanup();
  setGeometryLayerDetach(detach);
  parent = document.createElement('div');
  document.body.append(parent);
  const Basemap = highlight ? HighlightBasemapLayer : BasemapLayer;
  const layer = new Basemap({
    id: 'basemap',
    mode: scene.mode,
    pickable: true,
    fetch: fetchFixtureTile,
    style: FIXTURE_STYLE as any,
    ...scene.layerProps,
    // deck.gl updates the hover highlight from the root layer of the pick down.
    ...(highlight && {autoHighlight: Boolean(highlight.autoHighlight), highlight})
  } as any);
  const layers: Layer[] = [layer];
  const frame = stableFrames.waitForStableFrame({frames: 4, timeout: 30_000});
  deck = new Deck({
    parent,
    width: SIZE,
    height: SIZE,
    useDevicePixels: false,
    deviceProps: {type: deviceType, adapters: [deviceType === 'webgpu' ? webgpuAdapter : webgl2Adapter]},
    onDeviceInitialized: device => expect(device.type).toBe(deviceType),
    views:
      scene.mode === 'globe'
        ? new GlobeView({id: 'globe', resolution: 10})
        : new MapView({id: 'map', repeat: false}),
    viewState: {pitch: 0, bearing: 0, ...scene.viewState} as any,
    layers,
    ...stableFrames.deckProps,
    onError: error => stableFrames.fail(error)
  });
  drawIndices.clear();
  let image = await frame;
  const indices = [...drawIndices].sort(([a], [b]) => (a < b ? -1 : 1));
  if (hover) {
    // The handler of deck.gl's event manager. The next frame picks in hover mode.
    (deck as any)._onPointerMove({
      type: 'pointermove',
      offsetCenter: {x: hover[0], y: hover[1]},
      leftButton: false,
      rightButton: false,
      rootElement: deck.getCanvas()
    });
    image = await stableFrames.waitForStableFrame({frames: 4, timeout: 30_000, afterFrames: 4});
  }
  const picks: unknown[] = [];
  for (let y = 24; y < SIZE; y += 48) {
    for (let x = 24; x < SIZE; x += 48) {
      picks.push(describePick(await deck.pickObjectAsync({x, y})));
    }
  }
  const all = (deck as any).layerManager.getLayers() as Layer[];
  const tree = layers.flatMap(item => flattenTree(item));
  return {
    image,
    indices,
    picks,
    layers: all.length,
    drawing: all.filter(item => !item.isComposite).map(item => item.id),
    // The drawing layers of the batches: a detached batch parent is not in the tree.
    batches: tree
      .filter(item => !item.isComposite && /-map-path-|-map-outline-|-fill-range-/.test(item.id))
      .map(item => item.id),
    geometryParents: all.filter(item => (item.constructor as any).layerName === 'StyledGeoJsonLayer').length
  };
}

/** The number of pixels that differ between two frames. */
function countDifferentPixels(a: ImageData, b: ImageData): number {
  let count = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    if (
      a.data[i] !== b.data[i] ||
      a.data[i + 1] !== b.data[i + 1] ||
      a.data[i + 2] !== b.data[i + 2] ||
      a.data[i + 3] !== b.data[i + 3]
    ) {
      count++;
    }
  }
  return count;
}

describe('one-child geometry layers replaced by their drawing layer', () => {
  test.each(Object.keys(SCENES))('%s: same pixels and picks, fewer layers', async name => {
    const scene = SCENES[name];
    const before = await render(scene, false);
    const after = await render(scene, true);
    expect(after.layers).toBeLessThan(before.layers);
    expect(after.geometryParents).toBeLessThan(before.geometryParents);
    expect(after.drawing).toEqual(before.drawing);
    expect(after.batches).toEqual(before.batches);
    if (scene.mode === 'map' && !scene.layerProps) {
      // The MapView batches of #390, #395 and #401 draw in both trees.
      expect(before.batches.some(id => id.includes('-fill-range-'))).toBe(true);
      expect(before.batches.some(id => id.includes('-map-path-'))).toBe(true);
    }
    expect(after.indices).toEqual(before.indices);
    expect(countDifferentPixels(after.image, before.image)).toBe(0);
    expect(before.picks.filter(Boolean).length).toBeGreaterThan(10);
    expect(after.picks).toEqual(before.picks);
  }, 120_000);

  test.each([
    ['autoHighlight', {autoHighlight: true}],
    ['a highlighted feature', {highlightedFeatureId: 4}]
  ] as const)('%s draws and picks the same', async (_, highlight) => {
    const scene = SCENES['map z14'];
    const plain = await render(scene, true, undefined, {});
    let hover: [number, number] | undefined;
    if ('autoHighlight' in highlight) {
      // Hover the first water that the pick grid finds: its layer has one drawing layer.
      const index = plain.picks.findIndex((pick: any) => pick?.basemapFeature?.styleLayerId === 'water');
      expect(index).toBeGreaterThanOrEqual(0);
      const columns = Math.ceil((SIZE - 24) / 48);
      hover = [24 + (index % columns) * 48, 24 + Math.floor(index / columns) * 48];
    }
    const before = await render(scene, false, hover, highlight);
    const after = await render(scene, true, hover, highlight);
    // The highlight shows.
    expect(countDifferentPixels(before.image, plain.image)).toBeGreaterThan(0);
    expect(after.layers).toBeLessThan(before.layers);
    expect(after.indices).toEqual(before.indices);
    expect(countDifferentPixels(after.image, before.image)).toBe(0);
    expect(after.picks).toEqual(before.picks);
  }, 120_000);
});
