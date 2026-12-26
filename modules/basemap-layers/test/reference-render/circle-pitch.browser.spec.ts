// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * `circle-pitch-scale` and `circle-pitch-alignment` under pitch and on a globe, measured against
 * MapLibre GL JS. Each case draws one red circle over black and measures the width and height, in
 * pixels, of its red pixels. With `circle-pitch-scale: viewport` the circle keeps
 * `2 * circle-radius` pixels across wherever it is; with `map` a circle far from the camera is
 * smaller. With `circle-pitch-alignment: map` a circle lies on the ground: on a globe, a circle
 * away from the view center is narrower across the direction in which the sphere turns away.
 * With `VITE_CIRCLE_PITCH_OUTPUT=1`, the measurements are written to
 * `__output__/circle-pitch.json`.
 */

import {afterAll, afterEach, describe, expect, test} from 'vitest';
import {commands} from 'vitest/browser';
import {Deck, _GlobeView as GlobeView, type Layer} from '@deck.gl/core';
import {webgl2Adapter} from '@luma.gl/core/webgl';
import {BasemapLayer} from '../../src/index';
import {createStableFrameWait} from '../stable-frame';
import {renderBasemapLayer, renderMapLibre} from './renderers';
import {VIEWPORT, type ReferenceScene} from './scenes';

const env = (import.meta as any).env || {};
const OUTPUT = env.VITE_CIRCLE_PITCH_OUTPUT === '1';

const SIZE = VIEWPORT.width;
const RADIUS = 20;

/** The measurements of each case, by case name. */
const measurements: Record<string, unknown> = {};

afterAll(async () => {
  if (OUTPUT) {
    await commands.writeFile(
      'modules/basemap-layers/test/reference-render/__output__/circle-pitch.json',
      JSON.stringify(measurements, null, 2)
    );
  }
});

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

/** Renders `layer` on a globe once its tiles are drawn, and returns the pixels on white. */
function renderGlobe(layer: Layer, viewState: Record<string, unknown>) {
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
      deviceProps: {type: 'webgl', adapters: [webgl2Adapter]},
      onDeviceInitialized: device => expect(device.type).toBe('webgl'),
      views: new GlobeView({resolution: 10} as any),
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

/** A style of one circle at `coordinates` over a black background. */
function getStyle(coordinates: number[], paint: Record<string, unknown>, globe = false): any {
  return {
    version: 8,
    ...(globe ? {projection: {type: 'globe'}} : {}),
    sources: {
      points: {
        type: 'geojson',
        data: {
          type: 'FeatureCollection',
          features: [{type: 'Feature', properties: {}, geometry: {type: 'Point', coordinates}}]
        }
      }
    },
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#000000'}},
      {
        id: 'circle',
        type: 'circle',
        source: 'points',
        paint: {'circle-color': '#ff0000', 'circle-radius': RADIUS, ...paint}
      }
    ]
  };
}

/** The width and height of the box around the red pixels, at least half the circle's red. */
function measure(pixels: Uint8ClampedArray) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const index = (y * SIZE + x) * 4;
      if (pixels[index] >= 128 && pixels[index + 1] < 64) {
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
      }
    }
  }
  return {width: maxX - minX + 1, height: maxY - minY + 1};
}

/** On a map pitched 60 degrees, the circle lies far from the camera, near the top of the view. */
const PITCHED_SCENE: ReferenceScene = {
  id: 'circle-pitch-z5',
  style: 'ofm-positron',
  center: [0, 0],
  zoom: 5
};
const PITCHED_POINT = [0, 4];
const PITCH = 60;

describe('circle-pitch-scale on a map pitched 60 degrees', () => {
  test.each(['map', 'viewport'] as const)('%s', async scale => {
    const style = getStyle(PITCHED_POINT, {'circle-pitch-scale': scale});
    const reference = await renderMapLibre(structuredClone(style), PITCHED_SCENE, {pitch: PITCH});
    const candidate = await renderBasemapLayer(style, PITCHED_SCENE, {}, {pitch: PITCH});
    expect(reference.problems).toEqual([]);
    expect(candidate.problems).toEqual([]);
    const expected = measure(reference.pixels);
    const actual = measure(candidate.pixels);
    measurements[`circle-pitch-scale ${scale}`] = {reference: expected, candidate: actual};
    if (scale === 'viewport') {
      // The circle keeps its size in pixels: 2 * circle-radius across, and round.
      expect(Math.abs(actual.width - 2 * RADIUS)).toBeLessThanOrEqual(2);
      expect(Math.abs(actual.height - 2 * RADIUS)).toBeLessThanOrEqual(2);
    } else {
      // Far from the camera, the circle is smaller.
      expect(actual.width).toBeLessThanOrEqual(2 * RADIUS - 4);
    }
    expect(Math.abs(actual.width - expected.width)).toBeLessThanOrEqual(2);
    expect(Math.abs(actual.height - expected.height)).toBeLessThanOrEqual(2);
  }, 300_000);
});

describe('circle-pitch-alignment on a globe', () => {
  // 40 degrees east of the view center, the sphere turns away from the camera to the east.
  const point = [40, 0];
  const viewState = {longitude: 0, latitude: 0, zoom: 2};
  const scene = {id: 'circle-globe', style: 'ofm-positron', center: [0, 0], zoom: 2} as const;

  test.each(['map', 'viewport'] as const)('%s', async alignment => {
    const style = getStyle(point, {'circle-pitch-alignment': alignment}, true);
    const reference = await renderMapLibre(structuredClone(style), scene as ReferenceScene);
    const candidate = await renderGlobe(
      new BasemapLayer({id: 'basemap', style: structuredClone(style), mode: 'globe'}),
      viewState
    );
    expect(reference.problems).toEqual([]);
    const expected = measure(reference.pixels);
    const actual = measure(candidate);
    measurements[`circle-pitch-alignment ${alignment}`] = {reference: expected, candidate: actual};
    if (alignment === 'map') {
      // Flat on the sphere: foreshortened east to west, cos(40 degrees) = 0.77 near the center.
      expect(actual.width / actual.height).toBeLessThan(0.85);
    } else {
      expect(Math.abs(actual.width - actual.height)).toBeLessThanOrEqual(2);
    }
    expect(Math.abs(actual.width - expected.width)).toBeLessThanOrEqual(2);
    expect(Math.abs(actual.height - expected.height)).toBeLessThanOrEqual(2);
  }, 300_000);

  test.each(['map', 'viewport'] as const)('circle-pitch-scale %s on a pitched globe', async scale => {
    const pitched = {longitude: 0, latitude: 0, zoom: 3, pitch: 60};
    const pitchedScene = {id: 'circle-globe-pitch', style: 'ofm-positron', center: [0, 0], zoom: 3};
    const style = getStyle([0, 15], {'circle-pitch-scale': scale}, true);
    const reference = await renderMapLibre(structuredClone(style), pitchedScene as ReferenceScene, {
      pitch: pitched.pitch
    });
    const candidate = await renderGlobe(
      new BasemapLayer({id: 'basemap', style: structuredClone(style), mode: 'globe'}),
      pitched
    );
    const expected = measure(reference.pixels);
    const actual = measure(candidate);
    measurements[`globe circle-pitch-scale ${scale}`] = {reference: expected, candidate: actual};
    if (scale === 'viewport') {
      expect(Math.abs(actual.width - 2 * RADIUS)).toBeLessThanOrEqual(2);
    } else {
      expect(actual.width).toBeLessThanOrEqual(2 * RADIUS - 4);
    }
    expect(Math.abs(actual.width - expected.width)).toBeLessThanOrEqual(2);
    expect(Math.abs(actual.height - expected.height)).toBeLessThanOrEqual(2);
  }, 300_000);
});
