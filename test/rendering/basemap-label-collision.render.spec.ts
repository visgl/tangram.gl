// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {Deck, OrthographicView} from '@deck.gl/core';
import {expect, test} from 'vitest';
import {commands} from 'vitest/browser';
import {MVTLabelLayer} from '../../modules/basemap-layers/src/mvt-label-layer';
import {getSpriteIconMapping} from '../../modules/basemap-layers/src/sprite';
import {DEVICE_TYPE, RenderingHarness, readCanvasPixels} from './harness';

const VIEW_WIDTH = 256;
const HEIGHT = 320;

function point(x: number, y: number, properties: Record<string, string>) {
  return {type: 'Feature' as const, geometry: {type: 'Point', coordinates: [x, y]}, properties};
}

function countColors(image: ImageData, left: number) {
  const counts = {blue: 0, green: 0, red: 0, yellow: 0};
  for (let y = 0; y < image.height; y++) {
    for (let x = left; x < left + VIEW_WIDTH; x++) {
      const i = 4 * (y * image.width + x);
      const r = image.data[i], g = image.data[i + 1], b = image.data[i + 2];
      if (image.data[i + 3] <= 200) continue;
      if (r < 80 && g < 80 && b > 200) counts.blue++;
      if (r < 80 && g > 200 && b < 80) counts.green++;
      if (r > 200 && g < 80 && b < 80) counts.red++;
      if (r > 200 && g > 200 && b < 80) counts.yellow++;
    }
  }
  return counts;
}

test(`${DEVICE_TYPE}: label placement draws and picks text and icons per viewport`, async () => {
  await commands.startRenderingDiagnostics();
  const harness = new RenderingHarness('flat');
  const square = new OffscreenCanvas(16, 16);
  const context = square.getContext('2d')!;
  context.fillStyle = 'red';
  context.fillRect(0, 0, square.width, square.height);
  const image = await createImageBitmap(square);
  let deck: Deck<OrthographicView[]> | undefined;
  try {
    await harness.initializeDevice();
    const labels = new MVTLabelLayer({
      id: 'labels',
      config: {labels: true},
      pickable: true,
      zoom: 8,
      spriteAtlases: [{
        id: 'default', image,
        mapping: getSpriteIconMapping({square: {x: 0, y: 0, width: 16, height: 16, pixelRatio: 1}})
      }],
      styleLayer: {
        layout: {
          'icon-image': ['get', 'icon'],
          'text-field': ['coalesce', ['get', 'name'], ''],
          'text-size': 16
        },
        paint: {'text-color': '#0000ff', 'text-halo-color': '#ffff00', 'text-halo-width': 2}
      },
      data: [
        point(14, -24, {id: 'label', name: 'MMMMMM'}),
        point(8, 24, {id: 'icon', icon: 'square'})
      ]
    });
    // The later layer has placement priority. Each green label overlaps one symbol in the
    // earlier layer. The right viewport excludes the green layer and shows both symbols.
    const blockers = new MVTLabelLayer({
      id: 'blockers',
      config: {labels: true},
      pickable: true,
      zoom: 8,
      styleLayer: {
        layout: {'text-field': ['get', 'name'], 'text-size': 16},
        paint: {'text-color': '#00ff00'}
      },
      data: [
        point(-14, -24, {id: 'text-blocker', name: 'MMMMMM'}),
        point(0, 24, {id: 'icon-blocker', name: 'MMMM'})
      ]
    });
    deck = new Deck<OrthographicView[]>({
      canvas: harness.canvas, device: harness.device,
      width: 2 * VIEW_WIDTH, height: HEIGHT, useDevicePixels: false,
      views: [
        new OrthographicView({id: 'left', width: VIEW_WIDTH}),
        new OrthographicView({id: 'right', x: VIEW_WIDTH, width: VIEW_WIDTH})
      ],
      initialViewState: {
        left: {target: [0, 0, 0], zoom: 0},
        right: {target: [0, 0, 0], zoom: 0}
      },
      layers: [labels, blockers],
      layerFilter: ({layer, viewport}) => layer.id !== 'blockers' || viewport.id === 'left',
      onError: error => {harness.errors.push(error.message);}
    });
    await expect.poll(async () => {
      const frame = await readCanvasPixels(harness.canvas);
      const left = countColors(frame, 0);
      const right = countColors(frame, VIEW_WIDTH);
      expect(left.green).toBeGreaterThan(20);
      expect(right.blue).toBeGreaterThan(20);
      expect(right.yellow).toBeGreaterThan(20);
      expect(right.red).toBeGreaterThan(200);
      return {blue: left.blue, yellow: left.yellow, red: left.red, green: right.green};
    }, {timeout: 15000}).toEqual({blue: 0, yellow: 0, red: 0, green: 0});

    // TextLayer also draws a transparent picking box for each label. The offset makes
    // part of the rejected label's box extend beyond the winner's box.
    for (const [x, ids] of [[0, ['icon-blocker', 'text-blocker']], [VIEW_WIDTH, ['icon', 'label']]] as const) {
      const picks = await deck.pickObjectsAsync({x, y: 0, width: VIEW_WIDTH, height: HEIGHT});
      const pickedIds = picks.map(({object}) => (object?.__source?.object ?? object)?.properties?.id);
      expect([...new Set(pickedIds)].sort()).toEqual(ids);
    }
    expect(harness.errors).toEqual([]);
    expect(await commands.renderingDiagnostics()).toEqual([]);
  } finally {
    deck?.finalize();
    harness.destroy();
    image.close();
  }
});
