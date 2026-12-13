// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {expect, test, vi} from 'vitest';
import {Deck, GlobeView, MapView} from '@deck.gl/core';
import {webgl2Adapter} from '@luma.gl/core/webgl';
import {webgpuAdapter} from '@luma.gl/core/webgpu';
import {MVTLabelLayer} from '../../modules/basemap-layers/src/mvt-label-layer';
import {getSpriteIconMapping} from '../../modules/basemap-layers/src/sprite';
import {DEVICE_TYPE, readCanvasPixels} from './harness';

const FEATURE_ID = 7301;
const SIZE = 224;
const OFFSET = [38, 16];
const cases = (['text', 'icon'] as const).flatMap(part =>
  (['map', 'viewport'] as const).map(anchor => ({part, anchor}))
);

/** Find an opaque red symbol pixel near the expected center, in CSS pixels. */
function symbolPixel(image: ImageData, center: number[], radius = 4) {
  for (let dy = -radius; dy <= radius; dy++) {
    for (let dx = -radius; dx <= radius; dx++) {
      const x = Math.round(center[0]) + dx, y = Math.round(center[1]) + dy;
      const i = 4 * (y * image.width + x);
      if (image.data[i] > 160 && image.data[i + 1] < 100 && image.data[i + 3] > 180) {
        return {x, y};
      }
    }
  }
  return undefined;
}

test.each(cases)(`${DEVICE_TYPE}: $part with $anchor translation draws and picks at the moved anchor`, async ({part, anchor}) => {
  const canvas = document.createElement('canvas');
  document.body.append(canvas);
  const spriteCanvas = new OffscreenCanvas(16, 16);
  const context = spriteCanvas.getContext('2d')!;
  context.fillStyle = 'red';
  context.fillRect(0, 0, 16, 16);
  const image = await createImageBitmap(spriteCanvas);
  const atlas = {id: 'default', image, mapping: getSpriteIconMapping({square: {x: 0, y: 0, width: 16, height: 16}})};
  const point = {type: 'Feature', id: FEATURE_ID, properties: {id: FEATURE_ID}, geometry: {type: 'Point', coordinates: [0, 0]}};
  function layer(offset: number[]) {
    return new MVTLabelLayer({
      id: 'symbols', zoom: 8, config: {labels: true}, pickable: true,
      styleLayer: {
        layout: part === 'icon' ? {'icon-image': 'square', 'icon-allow-overlap': true}
          : {'text-field': 'X', 'text-size': 24, 'text-allow-overlap': true},
        paint: {[`${part}-translate`]: offset, [`${part}-translate-anchor`]: anchor}
      },
      textColor: [255, 0, 0, 255], spriteAtlases: [atlas],
      data: [point]
    });
  }
  let deviceType: string | undefined;
  const deck = new Deck({
    onDeviceInitialized: device => {deviceType = device.type;},
    canvas, width: SIZE, height: SIZE, useDevicePixels: false, views: new MapView({id: 'map'}),
    deviceProps: {type: DEVICE_TYPE, adapters: [webgl2Adapter, webgpuAdapter], webgl: {preserveDrawingBuffer: true}},
    initialViewState: {longitude: 0, latitude: 0, zoom: 8, bearing: 45, pitch: 45},
    layers: [layer([0, 0])]
  });
  try {
    const center = [SIZE / 2, SIZE / 2];
    async function checkSymbol(centerPx: number[]) {
      deck.redraw('symbol translation test');
      const pixel = symbolPixel(await readCanvasPixels(canvas), centerPx);
      expect(pixel).toBeDefined();
      expect((await deck.pickObjectAsync({...pixel!, radius: 0}))?.object?.id).toBe(FEATURE_ID);
    }
    await vi.waitFor(async () => {
      expect(deck.isInitialized).toBe(true);
      expect(deviceType).toBe(DEVICE_TYPE);
      await checkSymbol(center);
    }, {timeout: 15000});
    const viewport = deck.getViewports()[0];
    const a = viewport.projectPosition([0, 0, 0]);
    const angle = anchor === 'viewport' ? Math.PI / 4 : 0;
    const x = OFFSET[0] * Math.cos(angle) - OFFSET[1] * Math.sin(angle);
    const y = OFFSET[0] * Math.sin(angle) + OFFSET[1] * Math.cos(angle);
    const moved = viewport.project(viewport.unprojectPosition([a[0] + x / viewport.scale, a[1] - y / viewport.scale, a[2]]));
    deck.setProps({layers: [layer(OFFSET)]});
    await vi.waitFor(() => checkSymbol(moved), {timeout: 15000});
    expect((await deck.pickObjectAsync({x: center[0], y: center[1], radius: 0}))?.object).toBeFalsy();
  } finally {
    deck.finalize();
    image.close();
    canvas.remove();
  }
});

/** The number of opaque red symbol pixels in the image. */
function countSymbolPixels(image: ImageData): number {
  let count = 0;
  for (let i = 0; i < image.data.length; i += 4) {
    if (image.data[i] > 160 && image.data[i + 1] < 100 && image.data[i + 3] > 180) {
      count++;
    }
  }
  return count;
}

const GLOBE_ZOOM = 3;
const globeCases = (['text', 'icon'] as const).flatMap(part =>
  (['visible', 'anchor behind'] as const).map(kind => ({part, kind}))
);

test.each(globeCases)(`${DEVICE_TYPE}: $part on a globe, $kind`, async ({part, kind}) => {
  const canvas = document.createElement('canvas');
  document.body.append(canvas);
  const spriteCanvas = new OffscreenCanvas(16, 16);
  const context = spriteCanvas.getContext('2d')!;
  context.fillStyle = 'red';
  context.fillRect(0, 0, 16, 16);
  const image = await createImageBitmap(spriteCanvas);
  const atlas = {id: 'default', image, mapping: getSpriteIconMapping({square: {x: 0, y: 0, width: 16, height: 16}})};
  // Seen from longitude 0: the center or the far side.
  const longitude = kind === 'visible' ? 0 : 180;
  const point = {type: 'Feature', id: FEATURE_ID, properties: {id: FEATURE_ID}, geometry: {type: 'Point', coordinates: [longitude, 0]}};
  const offset = OFFSET;
  function layer(translate: number[]) {
    return new MVTLabelLayer({
      id: 'symbols', zoom: GLOBE_ZOOM, mode: 'globe', config: {labels: true}, pickable: true,
      styleLayer: {
        layout: part === 'icon' ? {'icon-image': 'square', 'icon-allow-overlap': true}
          : {'text-field': 'X', 'text-size': 24, 'text-allow-overlap': true},
        paint: {[`${part}-translate`]: translate, [`${part}-translate-anchor`]: 'viewport'}
      },
      textColor: [255, 0, 0, 255], spriteAtlases: [atlas],
      data: [point]
    } as any);
  }
  let deviceType: string | undefined;
  const deck = new Deck({
    onDeviceInitialized: device => {deviceType = device.type;},
    canvas, width: SIZE, height: SIZE, useDevicePixels: false, views: new GlobeView({id: 'globe'}),
    deviceProps: {type: DEVICE_TYPE, adapters: [webgl2Adapter, webgpuAdapter], webgl: {preserveDrawingBuffer: true}},
    initialViewState: {longitude: 0, latitude: 0, zoom: GLOBE_ZOOM},
    layers: [layer([0, 0])]
  });
  try {
    await vi.waitFor(() => {
      expect(deck.isInitialized).toBe(true);
      expect(deviceType).toBe(DEVICE_TYPE);
    }, {timeout: 15000});
    const viewport = deck.getViewports()[0];
    const anchorPx = viewport.project([longitude, 0, 0]);
    if (kind === 'visible') {
      // Control: without a translation the symbol draws at its anchor.
      await vi.waitFor(async () => {
        deck.redraw('globe symbol control');
        expect(symbolPixel(await readCanvasPixels(canvas), anchorPx, 6)).toBeDefined();
      }, {timeout: 15000});
    }
    deck.setProps({layers: [layer(offset)]});
    if (kind === 'visible') {
      // At the center of the globe, a viewport offset moves the symbol by its pixels on screen.
      const moved = [anchorPx[0] + offset[0], anchorPx[1] + offset[1]];
      await vi.waitFor(async () => {
        deck.redraw('globe symbol translation');
        const pixel = symbolPixel(await readCanvasPixels(canvas), moved, 6);
        expect(pixel).toBeDefined();
        expect((await deck.pickObjectAsync({...pixel!, radius: 0}))?.object?.id).toBe(FEATURE_ID);
      }, {timeout: 15000});
      return;
    }
    // A translated symbol whose anchor is behind the globe is hidden and cannot be picked.
    await vi.waitFor(async () => {
      deck.redraw('globe symbol hidden');
      expect(countSymbolPixels(await readCanvasPixels(canvas))).toBe(0);
    }, {timeout: 15000});
    for (const [x, y] of [anchorPx, [anchorPx[0] + offset[0], anchorPx[1] + offset[1]]]) {
      if (x >= 0 && x < SIZE && y >= 0 && y < SIZE) {
        expect((await deck.pickObjectAsync({x, y, radius: 8}))?.object).toBeFalsy();
      }
    }
  } finally {
    deck.finalize();
    image.close();
    canvas.remove();
  }
});
