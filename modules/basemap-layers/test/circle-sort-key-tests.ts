// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {
  _CustomProjectionView as CustomProjectionView,
  _GlobeView as GlobeView,
  MapView,
  type View,
  type Viewport
} from '@deck.gl/core';
import {describe, expect, test, vi} from 'vitest';
import {CONUS_ALBERS_PROJ} from '../../../test/projection-reference';
import {BasemapLayer} from '../src/index';
import {
  type BackendPaintTestOptions,
  SIZE,
  createBackendRenderer,
  expectColor,
  pixel
} from './backend-paint-tests';
import {HighlightBasemapLayer} from './geometry-detach-fixture';

/**
 * The tests of circles of more than one tile with a `circle-sort-key`, for one GPU backend. The browser
 * suite of this module runs them on WebGL, and the rendering suite on WebGL and WebGPU.
 */

type SortKeyView = {
  name: string;
  view: View;
  viewState: Record<string, unknown>;
  /** The column of the tile to the west of the center, and the row of the tiles to its north. */
  tile: number[];
};

/** Four tiles meet in the middle of each view. */
const VIEWS: SortKeyView[] = [
  {
    name: 'map',
    view: new MapView({id: 'circle-sort-key-map'}),
    viewState: {longitude: 0, latitude: 0, zoom: 5},
    tile: [15, 15]
  },
  {
    name: 'globe',
    view: new GlobeView({id: 'circle-sort-key-globe'}),
    viewState: {longitude: 0, latitude: 0, zoom: 5},
    tile: [15, 15]
  },
  {
    name: 'projected view',
    view: new CustomProjectionView({id: 'circle-sort-key-projected', crs: CONUS_ALBERS_PROJ}),
    viewState: {center: [-90, 40.97989806962013, 0], zoom: 5},
    // The basemap draws the tiles of zoom level 4 in this view.
    tile: [3, 5]
  }
];

/**
 * Circles that overlap, by their distance to the east and north of the center in pixels: the first and
 * the last are in the tile to the west, and the one between them is in the tile to the east.
 */
const CIRCLES = [
  {name: 'low', key: 1, offset: [-6, 30], color: [200, 0, 0]},
  {name: 'middle', key: 2, offset: [6, 18], color: [0, 160, 0]},
  {name: 'high', key: 3, offset: [-6, 6], color: [0, 0, 200]}
];

/** The places where only two circles overlap: the lower one of the first two is above with reversed keys. */
const OVERLAPS = [
  {offset: [0, 24], names: ['low', 'middle']},
  {offset: [0, 12], names: ['middle', 'high']}
];

/** Registers the tests of `circle-sort-key` across tiles for one GPU backend. */
export function defineCircleSortKeyTests(options: BackendPaintTestOptions): void {
  const render = createBackendRenderer(options);

  describe.each(VIEWS)(
    `${options.deviceType}: circles of more than one tile with a sort key, in a $name`,
    ({view, viewState, tile: [column, row]}) => {
      /** The pixel at a distance to the east and north of the center. */
      const getPixel = ([east, north]: number[]) => [SIZE / 2 + east, SIZE / 2 - north];
      const getColor = (name: string) => CIRCLES.find(circle => circle.name === name)!.color;

      /** Draws a background, and returns the viewport: that of a projection is ready after a frame. */
      const getViewport = async () => {
        const paint = {'background-color': '#ffffff'};
        const layers = [{id: 'background', type: 'background', paint}];
        const style = {version: 8, sources: {}, layers};
        await render([new BasemapLayer({id: 'background', style} as any)], {view, viewState});
        return view.makeViewport({width: SIZE, height: SIZE, viewState})!;
      };

      const createBasemap = (
        viewport: Viewport,
        sortKey: unknown,
        props: Record<string, unknown> = {},
        paint: Record<string, unknown> = {'circle-color': ['get', 'color']}
      ) => {
        const features = CIRCLES.map(({name, key, offset, color}, index) => ({
          type: 'Feature',
          id: index + 1,
          properties: {name, key, color: `rgb(${color})`},
          geometry: {type: 'Point', coordinates: viewport.unproject(getPixel(offset))}
        }));
        return new HighlightBasemapLayer({
          id: 'basemap',
          pickable: true,
          style: {
            version: 8,
            sources: {tiles: {type: 'geojson', data: {type: 'FeatureCollection', features}}},
            layers: [
              {id: 'background', type: 'background', paint: {'background-color': '#ffffff'}},
              {
                id: 'circles',
                type: 'circle',
                source: 'tiles',
                layout: sortKey ? {'circle-sort-key': sortKey} : {},
                paint: {'circle-radius': 16, ...paint}
              }
            ]
          },
          ...props
        } as any);
      };

      test('the circle with the higher key is over the other', async () => {
        const viewport = await getViewport();
        const getColors = (image: ImageData) =>
          OVERLAPS.map(({offset}) => {
            const [x, y] = getPixel(offset);
            return pixel(image, x, y);
          });
        const image = await render([createBasemap(viewport, ['get', 'key'])], {update: true});
        getColors(image).forEach((color, index) =>
          expectColor(color, getColor(OVERLAPS[index].names[1]))
        );
        // A new style changes the order of the living layer.
        const reversed = [createBasemap(viewport, ['-', ['get', 'key']])];
        getColors(await render(reversed, {update: true})).forEach((color, index) =>
          expectColor(color, getColor(OVERLAPS[index].names[0]))
        );
      });

      test.each([
        {order: 'with a key', sortKey: ['get', 'key']},
        {order: 'without a key', sortKey: null}
      ])('a circle in the buffer of a tile draws once, $order', async ({sortKey}) => {
        const viewport = await getViewport();
        const paint = {'circle-color': '#000000', 'circle-opacity': 0.5};
        const image = await render([createBasemap(viewport, sortKey, {}, paint)], {update: true});
        // Only the circle in the middle covers this pixel.
        const [x, y] = getPixel([18, 18]);
        expectColor(pixel(image, x, y), [127.5, 127.5, 127.5]);
      });

      test('a pick finds the circle above, and its tile', async () => {
        const viewport = await getViewport();
        const picks: unknown[] = [];
        let drawn: string[] = [];
        await render([createBasemap(viewport, ['get', 'key'])], {
          update: true,
          inspect: async deck => {
            for (const {offset} of [...OVERLAPS, ...CIRCLES]) {
              const [x, y] = getPixel(offset);
              const {object, sourceTile, basemapFeature}: any = await deck.pickObjectAsync({x, y});
              const {name} = object.properties;
              picks.push([name, basemapFeature.id, sourceTile.index.x, sourceTile.index.y]);
              // The picked feature is in longitude and latitude.
              const place = viewport.project(object.geometry.coordinates);
              const expected = getPixel(CIRCLES.find(circle => circle.name === name)!.offset);
              expect(Math.hypot(place[0] - expected[0], place[1] - expected[1])).toBeLessThan(0.5);
            }
            drawn = (deck as any).layerManager
              .getLayers()
              .filter((layer: any) => layer.constructor.layerName === 'ZoomPaintScatterplotLayer')
              .map((layer: any) => layer.id);
          }
        });
        const low = ['low', 1, column, row];
        const middle = ['middle', 2, column + 1, row];
        const high = ['high', 3, column, row];
        expect(picks).toEqual([middle, high, low, middle, high]);
        expect(drawn, 'layers with circles').toHaveLength(1);
      });

      test('a hover highlights one circle', async () => {
        const viewport = await getViewport();
        const highlightColor = [255, 255, 0, 255];
        let hovered: any = null;
        const basemap = createBasemap(viewport, ['get', 'key'], {
          autoHighlight: true,
          highlight: {autoHighlight: true, highlightColor},
          onHover: (info: any) => {
            hovered = info;
          }
        });
        await render([basemap], {
          update: true,
          inspect: async deck => {
            const [x, y] = getPixel([16, 18]);
            (deck as any)._onPointerMove({
              type: 'pointermove',
              offsetCenter: {x, y},
              leftButton: false,
              rightButton: false,
              rootElement: (deck as any).getCanvas()
            });
            await vi.waitFor(() => expect(hovered?.object).toBeTruthy(), {timeout: 30_000});
          }
        });
        expect(hovered.object.properties.name).toBe('middle');
        const image = await render([basemap], {update: true});
        const getColorAt = (offset: number[]) => {
          const [x, y] = getPixel(offset);
          return pixel(image, x, y);
        };
        expectColor(getColorAt([12, 18]), highlightColor);
        expectColor(getColorAt([0, 24]), highlightColor);
        expectColor(getColorAt([0, 12]), getColor('high'));
        expectColor(getColorAt([-12, 30]), getColor('low'));
      });
    }
  );
}
