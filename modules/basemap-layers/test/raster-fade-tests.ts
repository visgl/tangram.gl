// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {
  _CustomProjectionView as CustomProjectionView,
  _GlobeView as GlobeView,
  MapView
} from '@deck.gl/core';
import {afterEach, describe, expect, test} from 'vitest';
import {CONUS_ALBERS_PROJ} from '../../../test/projection-reference';
import {type BackendPaintTestOptions, expectColor, pixel} from './backend-paint-tests';
import {
  FADE_DURATION,
  getImageStyle,
  getTileColor,
  mixColors,
  RasterFadeDeck,
  type RasterFadeDeckOptions,
  RasterTileService,
  wait
} from './raster-fade-fixtures';

/**
 * The tests of raster tiles that change into each other when the zoom changes, for one GPU backend. The
 * browser suite of this module runs them on WebGL, and the rendering suite on WebGL and WebGPU.
 */

const SIZE = 128;
const CENTER = SIZE / 2;
const WHITE = [255, 255, 255];

type FadeView = Pick<RasterFadeDeckOptions, 'mode' | 'view'> & {
  center: number[];
  getViewState: (zoom: number) => Record<string, unknown>;
};

/** A map with its center in the middle of the tile 4/8/7. At zoom 2, this tile fills the map. */
const MAP: FadeView = {
  view: new MapView({id: 'view', repeat: false}),
  center: [11.25, 11.18],
  getViewState: zoom => ({longitude: 11.25, latitude: 11.18, zoom})
};
/** A map with its center in the middle of the tile 3/4/3, where its four children meet. */
const FOUR_TILES: FadeView = {
  ...MAP,
  getViewState: zoom => ({longitude: 22.5, latitude: 21.94, zoom})
};
const GLOBE: FadeView = {
  ...MAP,
  mode: 'globe',
  view: new GlobeView({id: 'view', resolution: 10})
};
const PROJECTED: FadeView = {
  view: new CustomProjectionView({id: 'view', crs: CONUS_ALBERS_PROJ}),
  center: [-98, 38],
  getViewState: zoom => ({center: [-98, 38, 0], zoom})
};

/** Registers the tests of the fades of raster tiles for one GPU backend. */
export function defineRasterFadeTests({deviceType, adapters, saveFrame}: BackendPaintTestOptions): void {
  let deck: RasterFadeDeck | null = null;

  const createDeck = (
    {mode, view, getViewState}: FadeView,
    zoom: number,
    options: Pick<RasterFadeDeckOptions, 'getStyle' | 'layerFilter' | 'paint' | 'service'> = {}
  ) => {
    const viewState = getViewState(zoom);
    deck = new RasterFadeDeck({deviceType, adapters, size: SIZE, mode, view, viewState, ...options});
    return deck;
  };

  afterEach(async () => {
    const {errors, lastFrame} = deck ?? {errors: [], lastFrame: null};
    deck?.finalize();
    deck = null;
    if (lastFrame) {
      await saveFrame?.(expect.getState().currentTestName ?? 'raster-fade', lastFrame);
    }
    expect(errors).toEqual([]);
  });

  describe.each([
    ['a map', MAP],
    ['a globe', GLOBE],
    ['a projected view', PROJECTED]
  ])(`${deviceType}: raster tiles on %s`, (_, view) => {
    /** A deck whose tiles have one color for each zoom level. */
    const createZoomDeck = (zoom: number) => {
      const service = new RasterTileService((context, z) => {
        context.fillStyle = `rgb(${getTileColor(z)})`;
        context.fillRect(0, 0, 8, 8);
      });
      return createDeck(view, zoom, {service});
    };
    const getCenter = async (current: RasterFadeDeck, time: number) =>
      pixel(await current.drawFrame(time), CENTER, CENTER);

    /** Waits for the end of the first fades, and returns the zoom level of the tile in the center. */
    async function getFirstZoom(current: RasterFadeDeck): Promise<number> {
      await current.drawFrame(0);
      const color = await getCenter(current, FADE_DURATION);
      const zoom = [0, 1, 2, 3, 4, 5].find(z => getTileColor(z).join() === color.join());
      expect(zoom, `the zoom level of the color ${color}`).toBeDefined();
      return zoom!;
    }

    test('after a zoom out, the last tiles fade into the new tiles', async () => {
      const current = createZoomDeck(2);
      const last = await getFirstZoom(current);
      const [color, nextColor] = [getTileColor(last), getTileColor(last - 1)];
      current.service.setAvailable(() => false);
      current.setView(view.getViewState(1));
      // The last tiles stay until the new tiles load.
      expectColor(await getCenter(current, 1000), color);
      current.service.setAvailable(() => true);
      expectColor(await getCenter(current, 2000), color);
      const middle = mixColors(color, nextColor, 0.5);
      expectColor(await getCenter(current, 2000 + FADE_DURATION / 2), middle);
      expectColor(await getCenter(current, 2000 + FADE_DURATION), nextColor);
      expectColor(await getCenter(current, 3000), nextColor);
      expect(current.getDrawnZooms()).not.toContain(last);
    });

    test('after a zoom in, the new tiles fade in from the last tile', async () => {
      const current = createZoomDeck(1);
      const last = await getFirstZoom(current);
      const [color, nextColor] = [getTileColor(last), getTileColor(last + 1)];
      current.setView(view.getViewState(2));
      expectColor(await getCenter(current, 2000), color);
      const middle = mixColors(color, nextColor, 0.5);
      expectColor(await getCenter(current, 2000 + FADE_DURATION / 2), middle);
      expectColor(await getCenter(current, 2000 + FADE_DURATION), nextColor);
    });

    test('the image of an image source fades in when it loads', async () => {
      const service = new RasterTileService();
      service.setAvailable(() => false);
      const current = createDeck(view, 2, {service, getStyle: getImageStyle(view.center)});
      const [background, color] = [await getCenter(current, 0), getTileColor(0)];
      expect(current.needsFrame()).toBe(false);
      service.setAvailable(() => true);
      expectColor(await getCenter(current, 1000), background);
      expect(current.needsFrame()).toBe(true);
      const middle = mixColors(background, color, 0.5);
      expectColor(await getCenter(current, 1000 + FADE_DURATION / 2), middle);
      expect(current.needsFrame()).toBe(true);
      expect(current.isLoaded()).toBe(false);
      expectColor(await getCenter(current, 1000 + FADE_DURATION), color);
      expect(current.needsFrame()).toBe(false);
      expect(current.isLoaded()).toBe(true);
    });
  });

  test(`${deviceType}: a new image or a new filter of an image source does not fade in`, async () => {
    const current = createDeck(MAP, 2, {getStyle: getImageStyle(MAP.center)});
    await current.drawFrame(0);
    const getCenter = async (time: number) => pixel(await current.drawFrame(time), CENTER, CENTER);
    expectColor(await getCenter(1000), getTileColor(0));
    const getStyle = getImageStyle(MAP.center, '1/0/0');
    current.setStyle(getStyle);
    expectColor(await getCenter(2000), getTileColor(1));
    expect(current.isLoaded()).toBe(true);
    current.setStyle(tileUrl => getStyle(tileUrl, {'raster-resampling': 'nearest'}));
    expectColor(await getCenter(3000), getTileColor(1));
    expect(current.isLoaded()).toBe(true);
  });

  test.each([
    ['raster tiles', undefined],
    ['the image of an image source', getImageStyle(MAP.center)]
  ])(`${deviceType}: a layer that no view draws is loaded with %s`, async (_, getStyle) => {
    const current = createDeck(MAP, 2, {getStyle, layerFilter: () => false});
    await current.drawFrame(0);
    expect(current.isLoaded()).toBe(true);
  });

  describe(`${deviceType}: raster tiles that load one after another`, () => {
    test('a tile at the edge of the view fades in, a tile in the middle shows at once', async () => {
      const service = new RasterTileService();
      service.setAvailable(() => false);
      // The map shows the tile 4/8/7 and parts of the eight tiles around it.
      const current = createDeck(MAP, 1.6, {service});
      await current.drawFrame(0);
      service.setAvailable(() => true);
      await current.drawFrame(1000);
      const frame = await current.drawFrame(1000 + FADE_DURATION / 2);
      expectColor(pixel(frame, CENTER, CENTER), getTileColor(4, 8, 7));
      expectColor(pixel(frame, 4, CENTER), mixColors(WHITE, getTileColor(4, 7, 7), 0.5));
      expectColor(pixel(frame, CENTER, SIZE - 4), mixColors(WHITE, getTileColor(4, 8, 8), 0.5));
    });

    test('a tile mixes with its part of the other image', async () => {
      // Each quarter of an image of zoom level 3 has its own color.
      const quarters = [
        [240, 0, 0],
        [0, 200, 0],
        [0, 0, 240],
        [200, 200, 0]
      ];
      const service = new RasterTileService((context, z, x, y) => {
        quarters.forEach((color, i) => {
          context.fillStyle = `rgb(${z === 3 ? color : getTileColor(z, x, y)})`;
          context.fillRect(4 * (i % 2), 4 * Math.floor(i / 2), 4, 4);
        });
      });
      const expectMixed = (frame: ImageData) => {
        quarters.forEach((color, i) => {
          const [column, row] = [i % 2, Math.floor(i / 2)];
          const middle = mixColors(color, getTileColor(4, 8 + column, 6 + row), 0.5);
          expectColor(pixel(frame, 32 + 64 * column, 32 + 64 * row), middle);
        });
      };
      const current = createDeck(FOUR_TILES, 1, {service});
      await current.drawFrame(0);
      await current.drawFrame(1000);
      current.setView(FOUR_TILES.getViewState(2));
      await current.drawFrame(2000);
      expectMixed(await current.drawFrame(2000 + FADE_DURATION / 2));
      await current.drawFrame(3000);
      current.setView(FOUR_TILES.getViewState(1));
      await current.drawFrame(4000);
      expectMixed(await current.drawFrame(4000 + FADE_DURATION / 2));
    });

    /** Draws the four children of the tile 3/4/3 over it. The one in the north east does not load. */
    async function drawChildren(options: Parameters<typeof createDeck>[2]): Promise<ImageData> {
      const service = options?.service ?? new RasterTileService();
      const current = createDeck(FOUR_TILES, 1, {...options, service});
      await current.drawFrame(0);
      await current.drawFrame(1000);
      service.setAvailable(key => key !== '4/9/6');
      current.setView(FOUR_TILES.getViewState(2));
      await current.drawFrame(2000);
      const frame = await current.drawFrame(3000);
      expect(current.getDrawnZooms()).toEqual([3, 4]);
      return frame;
    }

    test('each pixel of a translucent layer shows one tile', async () => {
      const frame = await drawChildren({paint: {'raster-opacity': 0.5}});
      const expectTranslucent = (x: number, y: number, color: number[]) =>
        expectColor(pixel(frame, x, y), mixColors(WHITE, color, 0.5));
      expectTranslucent(32, 32, getTileColor(4, 8, 6));
      expectTranslucent(96, 32, getTileColor(3, 4, 3));
      expectTranslucent(32, 96, getTileColor(4, 8, 7));
      expectTranslucent(96, 96, getTileColor(4, 9, 7));
    });

    test('the tile below does not show through a transparent part of an image', async () => {
      // The images of zoom level 4 are transparent in their north half.
      const service = new RasterTileService((context, z, x, y) => {
        context.fillStyle = `rgb(${getTileColor(z, x, y)})`;
        context.fillRect(0, z === 4 ? 4 : 0, 8, 8);
      });
      const frame = await drawChildren({service});
      // The map shows the south half of the north tiles, and the north half of the south tiles.
      expectColor(pixel(frame, 32, 32), getTileColor(4, 8, 6));
      expectColor(pixel(frame, 96, 32), getTileColor(3, 4, 3));
      expectColor(pixel(frame, 32, 96), WHITE);
      expectColor(pixel(frame, 96, 96), WHITE);
    });

    test('a fade ends without more frames', async () => {
      const current = createDeck(MAP, 2);
      await current.drawFrame(0);
      await current.drawFrame(1000);
      current.setView(MAP.getViewState(1));
      await current.drawFrame(2000);
      expect(current.needsFrame()).toBe(true);
      expect(current.isLoaded()).toBe(false);
      await current.drawFrame(2000 + FADE_DURATION);
      while (current.needsFrame()) {
        await wait(20);
      }
      const {frameCount} = current;
      await wait(200);
      expect(current.frameCount).toBe(frameCount);
      expect(current.isLoaded()).toBe(true);
    });
  });
}
