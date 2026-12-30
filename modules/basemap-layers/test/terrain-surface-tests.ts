// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {MapView, _GlobeView as GlobeView} from '@deck.gl/core';
import {describe, expect, test} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {
  SIZE,
  createBackendRenderer,
  expectColor,
  pixel,
  type BackendPaintTestOptions,
  type RenderView
} from './backend-paint-tests';
import {createTerrariumTile} from './terrarium-tile';

type StyleLayers = {sources: object; layers: object[]};

const TRANSLUCENT_BACKGROUND: StyleLayers = {
  sources: {},
  layers: [
    {id: 'background', type: 'background', paint: {'background-color': 'rgba(60, 110, 60, 0.5)'}}
  ]
};

/** The color of the page through {@link TRANSLUCENT_BACKGROUND}. */
const ONE_LAYER_COLOR = [157, 182, 157];

/**
 * The layers of a style on a `terrain` with the props of `dem`, or without a terrain. `getElevation`
 * gives the meters of a pixel of each DEM tile.
 */
function createBasemap(
  dem: {bounds?: number[]; tileSize?: number; maxzoom?: number} | null,
  getElevation?: (column: number, row: number) => number,
  {sources, layers}: StyleLayers = TRANSLUCENT_BACKGROUND
) {
  return new BasemapLayer({
    id: 'surface-basemap',
    pickable: true,
    loadOptions: {fetch: () => createTerrariumTile(64, getElevation)},
    style: {
      version: 8,
      sources: {
        ...sources,
        dem: {
          type: 'raster-dem',
          tiles: ['https://dem.test/{z}/{x}/{y}.png'],
          encoding: 'terrarium',
          tileSize: 256,
          maxzoom: 14,
          ...dem
        }
      },
      ...(dem && {terrain: {source: 'dem'}}),
      layers
    }
  } as any);
}

/** A GeoJSON source with a square, from its south-west corner. */
function createSquare(west: number, south: number, size: number) {
  const [east, north] = [west + size, south + size];
  const ring = [[west, south], [east, south], [east, north], [west, north], [west, south]];
  return {type: 'geojson', data: {type: 'Polygon', coordinates: [ring]}};
}

/** Registers the tests of the surface of the style's `terrain` for one GPU backend. */
export function defineTerrainSurfaceTests(options: BackendPaintTestOptions): void {
  const {deviceType} = options;
  const render = createBackendRenderer(options);
  /** The eastern half of the world. */
  const EAST = {bounds: [0, -85.0511, 180, 85.0511]};
  /** Above this `maxzoom`, the views of the tests divide the DEM tiles. */
  const LOW_ZOOM = {maxzoom: 3};
  // Four DEM tiles meet at the center. The ground of a pitched view hides their skirts.
  const CENTER = {longitude: 0, latitude: 0, zoom: 6, pitch: 50, bearing: 30};
  const [LOOKS_WEST, LOOKS_EAST] = [-90, 90].map(bearing => ({...CENTER, zoom: 8, bearing}));

  /**
   * Draws a translucent background on a terrain with the source {@link EAST} and the props of `dem`: each
   * pixel has the color of the frame `flat`, or of one layer.
   */
  async function expectOneLayer(view: RenderView, elevation: number, flat?: ImageData, dem?: object) {
    const image = await render([createBasemap({...EAST, ...dem}, () => elevation)], view);
    // A second drawing changes red by 48. With 4 samples per pixel, the depths of the software renderer
    // are not exact where two surfaces share an edge: a skirt shows in one or two samples of the
    // pixels along the edge, and changes red by up to 24. Real GPUs do not have this fault.
    let different = 0;
    for (let y = 0; y < SIZE; y++) {
      for (let x = 0; x < SIZE; x++) {
        const expected = flat ? pixel(flat, x, y) : ONE_LAYER_COLOR;
        const actual = pixel(image, x, y);
        different += expected.some((value, index) => Math.abs(value - actual[index]) > 26) ? 1 : 0;
      }
    }
    expect(different, 'pixels with another color').toBeLessThan(SIZE ** 2 * 0.005);
  }

  describe(`${deviceType}: the surface of a terrain`, () => {
    test.each([
      ['a DEM source that ends in the view', CENTER, 0],
      ['flat ground behind the edge of a high DEM source', LOOKS_WEST, 8000],
      ['flat ground in front of the edge of a high DEM source', LOOKS_EAST, 8000],
      ['flat ground in front of the parts of high DEM tiles', LOOKS_EAST, 8000, LOW_ZOOM]
    ])('a map draws a translucent layer once: %s', async (_name, viewState, elevation, dem?: object) => {
      await expectOneLayer({view: new MapView({id: 'surface-map'}), viewState}, elevation, undefined, dem);
    });

    test.each([{}, LOW_ZOOM])('a globe draws a translucent layer once: %o', async dem => {
      const view = new GlobeView({id: 'surface-globe', resolution: 1});
      await expectOneLayer({view, viewState: {...CENTER, pitch: 30}}, 0, undefined, dem);
    });

    test('a whole globe draws a translucent layer once', async () => {
      const view = new GlobeView({id: 'surface-whole-globe', resolution: 1});
      const camera = {view, viewState: {longitude: 20, latitude: 10, zoom: -1}};
      const flat = await render([createBasemap(null)], camera);
      expectColor(pixel(flat, SIZE / 2, SIZE / 2), ONE_LAYER_COLOR);
      await expectOneLayer(camera, 0, flat);
    });

    // The tiles end at the limit of Web Mercator. The view looks toward the pole, above its center. The
    // tiles beyond the pole show only the part between their edge and the pole.
    test('a globe draws its south pole as without a terrain', async () => {
      const view = new GlobeView({id: 'surface-pole', resolution: 1});
      const viewState = {longitude: 0, latitude: -80, zoom: 1, pitch: 60, bearing: 180};
      const [x, y] = view.makeViewport({viewState, width: SIZE, height: SIZE})!.project([0, -90]);
      expect([x > 0, x < SIZE, y > 0, y < SIZE / 2]).toEqual([true, true, true, true]);
      const flat = await render([createBasemap(null)], {view, viewState});
      await expectOneLayer({view, viewState}, 0, flat);
    });

    // A vertex at longitude 180° has the same place on the globe as one at -180°, but not the same place in
    // the draped layers.
    test.each([-1, 11.9])('a globe drapes the layers up to longitude 180: zoom %d', async zoom => {
      // Half as wide as a DEM tile: the opposite edge of the tile has no color.
      const width = 90 / 2 ** Math.max(Math.round(zoom), 0);
      const sources = {
        west: createSquare(180 - width, -width / 2, width),
        east: createSquare(-180, -width / 2, width)
      };
      const layers = Object.keys(sources).map(source => ({
        id: source,
        type: 'fill',
        source,
        paint: {'fill-color': source === 'west' ? '#ff0000' : '#0000ff', 'fill-antialias': false}
      }));
      const image = await render([createBasemap({}, () => 0, {sources, layers})], {
        view: new GlobeView({id: 'surface-antimeridian', resolution: 1}),
        viewState: {longitude: 180, latitude: 0, zoom}
      });
      const row = Array.from({length: 24}, (_, index) => pixel(image, SIZE / 2 - 12 + index, SIZE / 2));
      // The software renderer rounds each vertex to 1/16 pixel. So one of the 4 samples of a pixel beside the
      // edge can show the white page, which gives a green of 64. A pixel of the page has a green of 255.
      expect(row.map(([red, green, blue]) => [red > 200, green > 80, blue > 200])).toEqual(
        row.map((_, index) => [index < 12, false, index >= 12])
      );
    });

    test('a mountain in front of its own tile draws a translucent layer once', async () => {
      const getWall = (_column: number, row: number) => (row >= 26 && row < 32 ? 20_000 : 0);
      const viewState = {longitude: 0, latitude: 0.5, zoom: 8, pitch: 60, bearing: 0};
      const camera = {view: new MapView({id: 'wall'}), viewState};
      const image = await render([createBasemap({maxzoom: 8}, getWall)], camera);
      let ground = 0;
      let different = 0;
      for (let y = 0; y < SIZE; y++) {
        for (let x = 0; x < SIZE; x++) {
          const [red] = pixel(image, x, y);
          if (red > 250) continue;
          ground++;
          different += Math.abs(red - ONE_LAYER_COLOR[0]) > 26 ? 1 : 0;
        }
      }
      // The sky above the mountain has the color of the page.
      expect(ground).toBeGreaterThan(SIZE ** 2 / 2);
      expect(different, 'pixels with another color').toBeLessThan(SIZE ** 2 * 0.005);
    });

    test('a mountain hides the building behind it, also where no layer is draped on it', async () => {
      const style = {
        // The draped layer of the style is in other tiles.
        sources: {land: createSquare(40, 40, 1), building: createSquare(0.603, 0.95, 0.2)},
        layers: [
          {id: 'land', type: 'fill', source: 'land', paint: {'fill-color': '#0000ff'}},
          {
            id: 'building',
            type: 'fill-extrusion',
            source: 'building',
            paint: {'fill-extrusion-color': '#ff0000', 'fill-extrusion-height': 4000}
          }
        ]
      };
      // A wall in the western half of the tile, between the center of the view and the building.
      const isWall = (column: number, row: number) => column < 32 && row >= 26 && row < 32;
      const basemap = createBasemap({}, (...cell) => (isWall(...cell) ? 20_000 : 0), style);
      const image = await render([basemap], {
        view: new MapView({id: 'mountain'}),
        viewState: {longitude: 0.703, latitude: 0, zoom: 7, pitch: 60, bearing: 0}
      });
      const countRedPixels = (left: number, right: number) => {
        let count = 0;
        for (let y = 0; y < SIZE; y++) {
          for (let x = left; x < right; x++) {
            const [red, green] = pixel(image, x, y);
            count += red > 80 && green < 60 ? 1 : 0;
          }
        }
        return count;
      };
      expect(countRedPixels(SIZE / 2, SIZE), 'beside the mountain').toBeGreaterThan(30);
      // The wall slopes down to its end, in the center of the picture.
      expect(countRedPixels(0, SIZE / 2 - 4), 'behind the mountain').toBe(0);
    });

    test('a pick finds a draped feature in each copy of the world', async () => {
      const sources = {west: createSquare(178, -1, 2), east: createSquare(-180, -1, 2)};
      const layers = Object.keys(sources).map(source => ({
        id: source,
        type: 'fill',
        source,
        paint: {'fill-color': source === 'west' ? '#ff0000' : '#0000ff'}
      }));
      const basemap = createBasemap({}, () => 3000, {sources, layers});
      const image = await render([basemap], {
        view: new MapView({id: 'repeated-map', repeat: true}),
        viewState: {longitude: 180, latitude: 0, zoom: 8, pitch: 50, bearing: 0}
      });
      for (const [id, x, y] of [
        ['west', 20, 40],
        ['east', 108, 40],
        ['west', 20, 108],
        ['east', 108, 108]
      ] as const) {
        const [red, , blue] = pixel(image, x, y);
        expect(id === 'west' ? red - blue : blue - red, `the color of ${id}`).toBeGreaterThan(200);
        const info = await (basemap as any).context.deck.pickObjectAsync({x, y});
        expect(info?.sourceLayer?.id, `the pick at ${x}, ${y}`).toContain(id);
        // The point is on the surface.
        expect(info.coordinate[2]).toBeCloseTo(3000, 0);
      }
    });
  });
}
