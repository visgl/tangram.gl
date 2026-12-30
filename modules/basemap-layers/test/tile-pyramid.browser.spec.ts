// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// deck.gl-community
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {Deck, _GlobeView as GlobeView} from '@deck.gl/core';
import {webgl2Adapter} from '@luma.gl/core/webgl';
import {afterEach, describe, expect, test} from 'vitest';
import {parse} from '@loaders.gl/core';
import {MVTLoader} from '@loaders.gl/tiles/mvt';
import {BasemapLayer, getBasemapLayers} from '../src/index';
import {encodeBoxTile} from './fixtures/mvt-test-tile';
import {createStableFrameWait} from './stable-frame';

const SIZE = 128;

let deck: Deck<any> | null = null;
let parent: HTMLDivElement | null = null;
const originalFetch = globalThis.fetch;
const stableFrames = createStableFrameWait({getDeck: () => deck, width: SIZE, minLayers: 2});

afterEach(() => {
  deck?.finalize();
  deck = null;
  stableFrames.cancel();
  parent?.remove();
  parent = null;
  globalThis.fetch = originalFetch;
});

/** A solid red tile image. */
async function createTileImage(): Promise<Blob> {
  const canvas = new OffscreenCanvas(256, 256);
  const context = canvas.getContext('2d')!;
  context.fillStyle = 'rgb(255, 0, 0)';
  context.fillRect(0, 0, 256, 256);
  return canvas.convertToBlob({type: 'image/png'});
}

/** Number of pixels drawn red by the tiles. */
function countRedPixels(image: ImageData): number {
  let count = 0;
  for (let i = 0; i < image.data.length; i += 4) {
    const [r, g, b, a] = image.data.slice(i, i + 4);
    if (a > 200 && r > 200 && g < 60 && b < 60) {
      count++;
    }
  }
  return count;
}

/** A raster source's layers, drawing a solid red tile image. */
async function getRasterLayers(zoom: number): Promise<any[]> {
  const png = await createTileImage();
  globalThis.fetch = (async () => new Response(png, {status: 200})) as typeof fetch;
  return getBasemapLayers({
    idPrefix: 'pyramid',
    mode: 'globe',
    zoom,
    styleDefinition: {
      version: 8,
      sources: {raster: {type: 'raster', tiles: ['https://tiles.test/{z}/{x}/{y}.png']}},
      layers: [{id: 'imagery', type: 'raster', source: 'raster'}]
    } as any
  });
}

/**
 * A `BasemapLayer` whose vector source holds one red polygon over the whole world, in tile
 * 0/0/0. Vector tiles are selected by the basemap's shared tile cache, not by the tile layers.
 */
function getVectorLayers(): any[] {
  const tileBytes = encodeBoxTile([-180, -85, 180, 85]);
  // Decodes on the main thread with the options the tile cache passes.
  const fetchTile = async (_url: string, {loadOptions}: any) =>
    parse(tileBytes.slice().buffer, MVTLoader, {
      ...loadOptions,
      core: {...loadOptions?.core, worker: false}
    });
  const style = {
    version: 8,
    sources: {shapes: {type: 'vector', tiles: ['https://tiles.test/{z}/{x}/{y}.mvt'], maxzoom: 0}},
    layers: [
      {
        id: 'world',
        type: 'fill',
        source: 'shapes',
        'source-layer': 'shapes',
        paint: {'fill-color': '#ff0000'}
      }
    ]
  };
  return [new BasemapLayer({id: 'basemap', style, fetch: fetchTile, mode: 'globe'} as any)];
}

/**
 * Renders `layers` on a globe at `viewState` and returns the frame drawn once every layer has
 * loaded the tiles it selected. For the vector case, also wait for the asynchronously resolved
 * style to create the fill model: fallback globe layers can otherwise report loaded first.
 */
async function renderGlobe(viewState: {longitude: number; latitude: number; zoom: number}, layers: any[], waitForVectorFill = false): Promise<ImageData> {
  parent = document.createElement('div');
  document.body.append(parent);
  // A ready frame has no layer update pending, so a few in a row are enough. A busy browser can
  // draw about one frame a second: in CI, a fixed count of 20 frames timed out after 14 frames,
  // and next to the long `line-glyph-work` spec the vector tiles took 35 seconds to draw.
  const frame = stableFrames.waitForStableFrame({
    frames: 3,
    timeout: 60_000,
    isReady: current =>
      !waitForVectorFill ||
      (current as any).layerManager
        .getLayers()
        .some(
          (layer: any) =>
            !layer.isComposite &&
            layer.id.endsWith('-polygons-fill') &&
            layer.id.includes('world') &&
            layer.props.visible &&
            layer.getModels().length > 0
        )
  });
  deck = new Deck({
    parent,
    width: SIZE,
    height: SIZE,
    useDevicePixels: false,
    deviceProps: {type: 'webgl', adapters: [webgl2Adapter]},
    onDeviceInitialized: device => expect(device.type).toBe('webgl'),
    views: new GlobeView({resolution: 36, id: 'globe'}),
    initialViewState: viewState,
    layers,
    ...stableFrames.deckProps,
    onError: stableFrames.fail
  });
  return frame;
}

describe('tile sources on a globe below zoom 0', {timeout: 90_000}, () => {
  // `GlobeView` lowers the zoom with the latitude, so that the globe keeps its size on screen:
  // looking over a pole, a globe that fits the canvas has a zoom below 0.
  const POLE = {longitude: 167.79, latitude: 76.15, zoom: -1.16, pitch: 30};
  const EQUATOR = {longitude: 0, latitude: 0, zoom: 0};

  test('a globe over the north pole at a zoom below 0 draws its tiles', async () => {
    const image = await renderGlobe(POLE, await getRasterLayers(POLE.zoom));
    expect(countRedPixels(image)).toBeGreaterThan(500);
  });

  test('the same globe at the equator, at zoom 0, draws its tiles', async () => {
    const image = await renderGlobe(EQUATOR, await getRasterLayers(EQUATOR.zoom));
    expect(countRedPixels(image)).toBeGreaterThan(500);
  });

  test('a basemap over the north pole at a zoom below 0 draws its vector tiles', async () => {
    const image = await renderGlobe(POLE, getVectorLayers(), true);
    expect(countRedPixels(image)).toBeGreaterThan(500);
  });

  test('the same basemap at the equator, at zoom 0, draws its vector tiles', async () => {
    const image = await renderGlobe(EQUATOR, getVectorLayers(), true);
    expect(countRedPixels(image)).toBeGreaterThan(500);
  });
});
