// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/* eslint-disable import/no-extraneous-dependencies */

import {type DeckProps, MapView, type View, _GlobeView as GlobeView} from '@deck.gl/core';
import {afterEach, describe, expect, test} from 'vitest';
import {lngLatToMercatorWorld, MERCATOR_WORLD_SIZE} from '../src/projected-viewport';
import {type BackendPaintTestOptions, expectColor, pixel} from './backend-paint-tests';
import {
  FADE_DURATION,
  getRasterStyle,
  getTileColor,
  type GetStyle,
  mixColors,
  RasterFadeDeck,
  RasterTileService
} from './raster-fade-fixtures';

// The raster tiles of one layer in two views of a deck, side by side.

/** The width and height of each view in pixels: one tile. */
const SIZE = 128;
const CENTER = SIZE / 2;
const WHITE = [255, 255, 255];

type ViewState = {longitude: number; latitude: number; zoom: number};

/** The middle of the tile 4/8/7, which fills a map at zoom 2. At zoom 1, it is a part of 3/4/3. */
const PLACE = {longitude: 11.25, latitude: 11.18};
/** The middle of the tile 3/2/4, which fills a map at zoom 1. */
const OTHER_PLACE = {longitude: -67.5, latitude: -21.94};

/** Registers the tests of raster tiles in two views for one GPU backend. */
export function defineRasterViewTests({deviceType, adapters, saveFrame}: BackendPaintTestOptions): void {
  let deck: RasterFadeDeck | null = null;

  afterEach(async () => {
    const {errors, lastFrame} = deck ?? {errors: [], lastFrame: null};
    deck?.finalize();
    deck = null;
    if (lastFrame) {
      await saveFrame?.(expect.getState().currentTestName ?? 'raster-views', lastFrame);
    }
    expect(errors).toEqual([]);
  });

  /** The colors in the centers of the two views at a time of the clock. */
  async function getCenters(current: RasterFadeDeck, time: number): Promise<number[][]> {
    const frame = await current.drawFrame(time);
    return [0, 1].map(view => pixel(frame, view * SIZE + CENTER, CENTER));
  }

  describe.each([
    ['two maps', new MapView({id: 'second', x: SIZE, width: SIZE, repeat: false})],
    ['a map and a globe', new GlobeView({id: 'second', x: SIZE, width: SIZE, resolution: 36})]
  ])(`${deviceType}: raster tiles in %s`, (_, secondView: View) => {
    const firstView = new MapView({id: 'first', width: SIZE, repeat: false});

    /** A deck whose tiles have one color for each zoom level. */
    function createDeck(
      first: ViewState,
      second: ViewState,
      options: {getStyle?: GetStyle; layerFilter?: DeckProps['layerFilter']} = {}
    ): RasterFadeDeck {
      deck = new RasterFadeDeck({
        deviceType,
        adapters,
        size: SIZE,
        width: 2 * SIZE,
        view: [firstView, secondView],
        viewState: {first, second},
        service: new RasterTileService((context, z) => {
          context.fillStyle = `rgb(${getTileColor(z)})`;
          context.fillRect(0, 0, 8, 8);
        }),
        ...options
      });
      return deck;
    }

    test.each([
      ['two places', {...PLACE, zoom: 2}, {...OTHER_PLACE, zoom: 1}, [4, 3]],
      ['the same place', {...PLACE, zoom: 2}, {...PLACE, zoom: 1}, [4, 3]],
      ['two places, the second closer', {...PLACE, zoom: 1}, {...OTHER_PLACE, zoom: 2}, [3, 4]]
    ])('each view draws its tiles: %s', async (_name, first, second, zooms) => {
      const current = createDeck(first, second);
      await current.drawFrame(0);
      const colors = await getCenters(current, 1000);
      zooms.forEach((zoom, view) => {
        expectColor(colors[view], getTileColor(zoom));
        // A globe also has tiles of a lower zoom level far from the center.
        expect(current.getDrawnZooms(view)).toContain(zoom);
      });
      expect(current.isLoaded()).toBe(true);
    });

    test('a change of one view fades the tiles of this view only', async () => {
      const state = {...PLACE, zoom: 2};
      const current = createDeck(state, state);
      await current.drawFrame(0);
      await current.drawFrame(1000);
      current.setView({first: state, second: {...PLACE, zoom: 1}});
      await current.drawFrame(2000);
      expect(current.isLoaded()).toBe(false);
      const [first, second] = await getCenters(current, 2000 + FADE_DURATION / 4);
      expectColor(first, getTileColor(4));
      expectColor(second, mixColors(getTileColor(4), getTileColor(3), 0.25));
      const last = await getCenters(current, 2000 + FADE_DURATION);
      expectColor(last[0], getTileColor(4));
      expectColor(last[1], getTileColor(3));
      expect(current.isLoaded()).toBe(true);
    });

    test('a tile fades in one view while it fades out in the other view', async () => {
      const [far, near] = [{...PLACE, zoom: 1}, {...PLACE, zoom: 2}];
      const current = createDeck(far, near);
      await current.drawFrame(0);
      await current.drawFrame(1000);
      current.setView({first: near, second: far});
      await current.drawFrame(2000);
      const [first, second] = await getCenters(current, 2000 + FADE_DURATION / 4);
      expectColor(first, mixColors(getTileColor(3), getTileColor(4), 0.25));
      expectColor(second, mixColors(getTileColor(4), getTileColor(3), 0.25));
      const last = await getCenters(current, 2000 + FADE_DURATION);
      expectColor(last[0], getTileColor(4));
      expectColor(last[1], getTileColor(3));
    });

    test('a view below the minzoom of the source draws no tile of the other view', async () => {
      const getStyle: GetStyle = (tileUrl, paint) => {
        const style = getRasterStyle(tileUrl, paint);
        style.sources.imagery.minzoom = 4;
        return style;
      };
      const near = {...PLACE, zoom: 2};
      const current = createDeck(near, near, {getStyle});
      await current.drawFrame(0);
      expectColor((await getCenters(current, 1000))[1], getTileColor(4));
      current.setView({first: near, second: {...PLACE, zoom: 1}});
      const [first, second] = await getCenters(current, 2000);
      expectColor(first, getTileColor(4));
      expectColor(second, WHITE);
      expect(current.getDrawnZooms(1)).toEqual([]);
    });

    test('a view that leaves the deck and comes back draws its tiles', async () => {
      const current = createDeck({...PLACE, zoom: 2}, {...OTHER_PLACE, zoom: 1});
      current.setViews([firstView]);
      await current.drawFrame(0);
      const alone = await getCenters(current, 1000);
      expectColor(alone[0], getTileColor(4));
      expectColor(alone[1], WHITE);
      for (const time of [2000, 4000]) {
        current.setViews([firstView, secondView]);
        await current.drawFrame(time);
        const both = await getCenters(current, time + FADE_DURATION);
        expectColor(both[0], getTileColor(4));
        expectColor(both[1], getTileColor(3));
        current.setViews([firstView]);
        expect(await getCenters(current, time + 1000)).toEqual(alone);
        expect(current.isLoaded()).toBe(true);
      }
    });

    test('a layer is loaded after its fades in the views that draw it', async () => {
      const current = createDeck({...PLACE, zoom: 1}, {...PLACE, zoom: 1}, {
        layerFilter: ({viewport}) => viewport.id === 'first'
      });
      await current.drawFrame(0);
      await current.drawFrame(1000);
      expect(current.isLoaded()).toBe(true);
      current.setView({first: {...PLACE, zoom: 2}, second: {...PLACE, zoom: 2}});
      await current.drawFrame(2000);
      expect(current.isLoaded()).toBe(false);
      const [first, second] = await getCenters(current, 2000 + FADE_DURATION);
      expectColor(first, getTileColor(4));
      expectColor(second, WHITE);
      expect(current.isLoaded()).toBe(true);
    });
  });

  test(`${deviceType}: a map and a globe draw each place of a tile where it is`, async () => {
    const map = new MapView({id: 'map', width: SIZE});
    const globe = new GlobeView({id: 'globe', x: SIZE, width: SIZE, resolution: 36});
    const state = {longitude: 11, latitude: 40, zoom: 0};
    const viewState = {map: state, globe: {...state, zoom: -1}};
    /** One gradient over the world, without steps between tiles or at the antimeridian. */
    const getPlaceColor = (east: number, south: number) => [240 * south, 480 * Math.abs(east - 0.5), 100];
    const service = new RasterTileService((context, z, x, y) => {
      for (let row = 0; row < 8; row++) {
        for (let column = 0; column < 8; column++) {
          const [east, south] = [x + (column + 0.5) / 8, y + (row + 0.5) / 8].map(place => place / 2 ** z);
          context.fillStyle = `rgb(${getPlaceColor(east, south)})`;
          context.fillRect(column, row, 1, 1);
        }
      }
    });
    const coarseGlobe = new GlobeView({...globe.props, resolution: 4});
    // deck.gl makes the mesh of a tile for the first view.
    for (const views of [[globe, map], [map, globe]]) {
      deck?.finalize();
      deck = new RasterFadeDeck({
        deviceType, adapters, size: SIZE, width: 2 * SIZE, view: [map, coarseGlobe], viewState, service
      });
      await deck.drawFrame(0);
      // The tiles need new meshes for other views.
      deck.setViews(views);
      const frame = await deck.drawFrame(1000);
      for (const viewport of deck.getViewports()) {
        const name = `${viewport.id}, ${views[0].id} first`;
        let maxDifference = 0;
        // The globe has a radius of 46 pixels. Near its edge, a pixel is a large part of the world.
        for (let y = -32; y <= 32; y++) {
          for (let x = -32; x <= 32; x++) {
            const [longitude, latitude] = viewport.unproject([CENTER + x + 0.5, CENTER + y + 0.5]);
            // Above, the tiles are narrow on the globe, or end.
            if (Math.hypot(x, y) <= 32 && latitude < 65) {
              const [worldX, worldY] = lngLatToMercatorWorld([longitude, latitude]);
              const expected = getPlaceColor(worldX / MERCATOR_WORLD_SIZE, 1 - worldY / MERCATOR_WORLD_SIZE);
              const color = pixel(frame, viewport.x + CENTER + x, CENTER + y);
              const differences = color.map((value, channel) => Math.abs(value - expected[channel]));
              maxDifference = Math.max(maxDifference, ...differences);
            }
          }
        }
        // At its edge, a tile has the color of its last texel. That is half a texel, or 15, from the place.
        expect(maxDifference, name).toBeLessThan(20);
      }
    }
  });

  test(`${deviceType}: next to a globe, a map draws no tile north of the Web Mercator world`, async () => {
    const map = new MapView({id: 'map', width: SIZE});
    const globe = new GlobeView({id: 'globe', x: SIZE, width: SIZE, resolution: 36});
    const state = {longitude: 11, latitude: 85.05, zoom: 0};
    const viewState = {map: state, globe: {...state, zoom: -1}};
    deck = new RasterFadeDeck({
      deviceType,
      adapters,
      size: SIZE,
      width: 2 * SIZE,
      view: [map, globe],
      viewState,
      service: new RasterTileService()
    });
    await deck.drawFrame(0);
    const frame = await deck.drawFrame(1000);
    expectColor(pixel(frame, CENTER, CENTER - 10), WHITE);
    expect(pixel(frame, CENTER, CENTER + 10)).not.toEqual(WHITE);
    // The tiles of the globe go on to the pole, which is 5 degrees behind the center.
    expect(pixel(frame, SIZE + CENTER, CENTER - 6)).not.toEqual(WHITE);
  });
}
