// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {Deck, OrthographicView} from '@deck.gl/core';
import {webgl2Adapter} from '@luma.gl/core/webgl';
import {webgpuAdapter} from '@luma.gl/core/webgpu';
import {afterEach, beforeAll, describe, expect, test} from 'vitest';
import {MVTLabelLayer} from '../src/mvt-label-layer';
import {loadSpriteAtlases} from '../src/sprite';
import type {SpriteAtlas} from '../src/sprite';

declare const __TEST_DEVICE__: 'webgl' | 'webgpu';
const deviceType = typeof __TEST_DEVICE__ === 'undefined' ? 'webgl' : __TEST_DEVICE__;

const SIZE = 64;
const IMAGE = 32;
/** Radius of the disc in the sprite's images, in pixels. */
const RADIUS = 8;

/**
 * A sprite of two 32x32 images of a disc of radius 8 px: `disc`, an SDF image as the style
 * specification defines them (the alpha channel holds the distance to the disc's edge, 192 at the
 * edge, 32 less per pixel outward), and `plain`, the same pixels in red without `sdf`.
 */
async function loadDiscSprite(): Promise<SpriteAtlas[]> {
  const pixels = new Uint8ClampedArray(IMAGE * 2 * IMAGE * 4);
  for (let y = 0; y < IMAGE; y++) {
    for (let x = 0; x < IMAGE; x++) {
      const distance = Math.hypot(x + 0.5 - IMAGE / 2, y + 0.5 - IMAGE / 2);
      const alpha = Math.max(0, Math.min(255, Math.round(192 + 32 * (RADIUS - distance))));
      for (const [left, rgb] of [
        [0, [255, 255, 255]],
        [IMAGE, [255, 0, 0]]
      ] as const) {
        const index = (y * IMAGE * 2 + left + x) * 4;
        pixels.set([...rgb, alpha], index);
      }
    }
  }
  const canvas = new OffscreenCanvas(IMAGE * 2, IMAGE);
  canvas.getContext('2d')!.putImageData(new ImageData(pixels, IMAGE * 2), 0, 0);
  const png = await canvas.convertToBlob({type: 'image/png'});
  const json = {
    disc: {x: 0, y: 0, width: IMAGE, height: IMAGE, pixelRatio: 1, sdf: true},
    plain: {x: IMAGE, y: 0, width: IMAGE, height: IMAGE, pixelRatio: 1}
  };
  const fetchFn = (async (url: string) =>
    url.endsWith('.json')
      ? new Response(JSON.stringify(json), {status: 200})
      : new Response(png, {status: 200})) as typeof fetch;
  return loadSpriteAtlases('https://sprites.test/disc', {fetch: fetchFn, pixelRatio: 1});
}

let atlases: SpriteAtlas[] = [];
let deck: Deck<any> | null = null;
let parent: HTMLDivElement | null = null;

beforeAll(async () => {
  atlases = await loadDiscSprite();
});

/** Finalizes the current Deck and removes its container. */
function releaseDeck(): void {
  deck?.finalize();
  deck = null;
  parent?.remove();
  parent = null;
}

afterEach(releaseDeck);

/**
 * Renders one icon at the center of a transparent 64x64 canvas, and returns the RGBA of the
 * pixels of the row through its center, by column.
 */
function renderCenterRow(
  layout: Record<string, unknown>,
  paint: Record<string, unknown>
): Promise<number[][]> {
  // Some tests render twice. Release the earlier Deck, so that only one render loop runs.
  releaseDeck();
  parent = document.createElement('div');
  document.body.append(parent);
  return new Promise((resolve, reject) => {
    const timeout = window.setTimeout(() => reject(new Error('Timed out rendering')), 10_000);
    const instance: Deck<any> = new Deck({
      parent,
      width: SIZE,
      height: SIZE,
      useDevicePixels: false,
      deviceProps: {type: deviceType, adapters: [deviceType === 'webgpu' ? webgpuAdapter : webgl2Adapter]},
      onDeviceInitialized: device => expect(device.type).toBe(deviceType),
      views: new OrthographicView({id: 'icon-halo-test'}),
      initialViewState: {target: [0, 0, 0], zoom: 0},
      layers: [
        new MVTLabelLayer({
          id: 'labels',
          config: {labels: true},
          zoom: 8,
          styleLayer: {layout, paint},
          spriteAtlases: atlases,
          data: [{type: 'Feature', geometry: {type: 'Point', coordinates: [0, 0]}, properties: {}}]
        } as any)
      ],
      onAfterRender: () => {
        const layers = (instance as any).layerManager?.getLayers() || [];
        if (!layers.length || layers.some((layer: {isLoaded: boolean}) => !layer.isLoaded)) {
          return;
        }
        // Read the frame back in the render callback, before the drawing buffer is cleared.
        const copy = document.createElement('canvas');
        copy.width = SIZE;
        copy.height = SIZE;
        const context = copy.getContext('2d')!;
        context.drawImage(instance.getCanvas()!, 0, 0);
        window.clearTimeout(timeout);
        const row = context.getImageData(0, SIZE / 2, SIZE, 1).data;
        resolve(Array.from({length: SIZE}, (_, x) => [...row.slice(x * 4, x * 4 + 4)]));
      },
      onError: error => {
        window.clearTimeout(timeout);
        reject(error);
      }
    });
    deck = instance;
  });
}

/**
 * The column whose pixel center lies `distance` pixels right of the icon's center, for a distance
 * of a whole number and a half (the row's pixel centers are 0.5 px below the icon's center).
 */
function columnAt(distance: number): number {
  return SIZE / 2 + Math.floor(distance);
}

const FILL = {'icon-color': '#ff0000'};
const HALO = {...FILL, 'icon-halo-color': '#00ff00', 'icon-halo-width': 3};

describe('SDF icons and icon halos', () => {
  test('an SDF icon is filled with icon-color up to its edge, transparent past it', async () => {
    const row = await renderCenterRow({'icon-image': 'disc'}, FILL);
    // Inside the edge (8 px), opaque red; 1.5 px past it, nothing. Drawn as an alpha mask, the
    // distance field would show there as red at 56% alpha.
    expect(row[columnAt(0)]).toEqual([255, 0, 0, 255]);
    expect(row[columnAt(6.5)]).toEqual([255, 0, 0, 255]);
    expect(row[columnAt(9.5)][3]).toBe(0);
    // The edge is antialiased over about one pixel, as MapLibre's (0.105 of the distance field on
    // each side, 0.84 px): about 90% alpha 0.5 px inside it and 10% 0.5 px outside.
    const inside = row[columnAt(7.5)][3];
    const outside = row[columnAt(8.5)][3];
    expect(inside).toBeGreaterThan(200);
    expect(inside).toBeLessThan(255);
    expect(outside).toBeGreaterThan(5);
    expect(outside).toBeLessThan(60);
  });

  test('icon-halo-width rings the fill with icon-halo-color, out to the width', async () => {
    const row = await renderCenterRow({'icon-image': 'disc'}, HALO);
    expect(row[columnAt(0)]).toEqual([255, 0, 0, 255]);
    // From the edge at 8 px to 11 px: the halo, opaque green.
    expect(row[columnAt(9.5)]).toEqual([0, 255, 0, 255]);
    expect(row[columnAt(-9.5)]).toEqual([0, 255, 0, 255]);
    // Past the halo, nothing.
    expect(row[columnAt(12.5)][3]).toBe(0);
  });

  test('icon-halo-width is in screen pixels: icon-size does not scale it', async () => {
    // At icon-size 2 the disc's edge is at 16 px. As in MapLibre's `symbol_sdf` shader, which
    // divides the halo width by the icon's scale, a width of 3 rings it out to 19 px, not 22 px.
    const row = await renderCenterRow({'icon-image': 'disc', 'icon-size': 2}, HALO);
    expect(row[columnAt(14.5)]).toEqual([255, 0, 0, 255]);
    expect(row[columnAt(17.5)]).toEqual([0, 255, 0, 255]);
    expect(row[columnAt(-17.5)]).toEqual([0, 255, 0, 255]);
    expect(row[columnAt(20.5)][3]).toBe(0);
    expect(row[columnAt(21.5)][3]).toBe(0);
  });

  test('the distance field holds a halo of up to 6 * icon-size pixels', async () => {
    // A width of 9 px is past the field's 6 px at icon-size 1, but within its 12 px at icon-size
    // 2: the halo ends at 25 px, and the image's quad (32 px from the center) stays clear past it.
    const row = await renderCenterRow(
      {'icon-image': 'disc', 'icon-size': 2},
      {...HALO, 'icon-halo-width': 9}
    );
    expect(row[columnAt(23.5)]).toEqual([0, 255, 0, 255]);
    expect(row[columnAt(26.5)][3]).toBe(0);
    expect(row[columnAt(30.5)][3]).toBe(0);
  });

  test('icon-halo-blur fades the halo edge over a wider band', async () => {
    const sharp = await renderCenterRow({'icon-image': 'disc'}, HALO);
    const blurred = await renderCenterRow(
      {'icon-image': 'disc'},
      {...HALO, 'icon-halo-blur': 1}
    );
    // 0.5 px past the halo's 11 px edge: the sharp edge has faded to about 10% there, the blurred
    // one (1.19 px more on each side) to about 30%.
    const sharpAlpha = sharp[columnAt(11.5)][3];
    const blurredAlpha = blurred[columnAt(11.5)][3];
    expect(sharpAlpha).toBeLessThan(50);
    expect(blurredAlpha - sharpAlpha).toBeGreaterThan(30);
    // Inside the halo it stays green, a little faded 1.5 px from its edge (96% measured).
    expect(blurred[columnAt(9.5)].slice(0, 3)).toEqual([0, 255, 0]);
    expect(blurred[columnAt(9.5)][3]).toBeGreaterThan(230);
  });

  test('an icon that is not an SDF image draws in its own pixels, without a halo', async () => {
    const plain = await renderCenterRow({'icon-image': 'plain'}, {});
    const haloed = await renderCenterRow({'icon-image': 'plain'}, HALO);
    expect(haloed).toEqual(plain);
    // The image's own alpha, as a mask of the red pixels: 144 / 255 at 9.5 px.
    const [red, green, , alpha] = haloed[columnAt(9.5)];
    expect(green).toBe(0);
    expect(red).toBeGreaterThan(240);
    expect(alpha).toBeGreaterThan(120);
    expect(alpha).toBeLessThan(165);
  });
});
