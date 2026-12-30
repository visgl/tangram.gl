// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {MapView, _GlobeView as GlobeView} from '@deck.gl/core';
import {describe, expect, test} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {BasemapHeatmapLayer} from '../src/heatmap-layer';
import {
  type BackendPaintTestOptions,
  SIZE,
  createBackendRenderer,
  pixel
} from './backend-paint-tests';
import {createTerrariumTile} from './terrarium-tile';

/** The height of the terrain, in meters. */
const HEIGHT = 3000;

/** The point of the heatmap, inside a tile. */
const POINT = [0.02, 0.01];

type HeatmapOptions = {
  coordinates?: number[];
  paint?: Record<string, unknown>;
  /** Whether the style has a terrain, with one height. */
  terrain?: boolean;
  /** The props of the basemap besides its style. */
  props?: Record<string, unknown>;
};

/** A heatmap with a red circle at `coordinates`. */
function createBasemap({coordinates = POINT, paint, terrain, props}: HeatmapOptions) {
  return new BasemapLayer({
    id: 'heatmap-basemap',
    loadOptions: {fetch: () => createTerrariumTile(32, () => HEIGHT)},
    style: {
      version: 8,
      sources: {
        dem: {
          type: 'raster-dem',
          tiles: ['https://dem.test/{z}/{x}/{y}.png'],
          encoding: 'terrarium',
          tileSize: 256,
          maxzoom: 10
        },
        point: {
          type: 'geojson',
          data: {type: 'Feature', id: 1, properties: {}, geometry: {type: 'Point', coordinates}}
        }
      },
      ...(terrain && {terrain: {source: 'dem'}}),
      layers: [
        {id: 'background', type: 'background', paint: {'background-color': 'rgb(32, 64, 96)'}},
        {
          id: 'heatmap',
          type: 'heatmap',
          source: 'point',
          paint: {
            'heatmap-radius': 20,
            'heatmap-intensity': 3,
            'heatmap-color': ['step', ['heatmap-density'], 'rgba(0, 0, 0, 0)', 0.5, 'rgb(255, 0, 0)'],
            ...paint
          }
        }
      ]
    },
    ...props
  } as any);
}

/** The middle and the number of the red pixels of a frame. */
function getRedArea(image: ImageData): {x: number; y: number; count: number} {
  let count = 0;
  let sumX = 0;
  let sumY = 0;
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const [red, green] = pixel(image, x, y);
      if (red > 200 && green < 40) {
        count++;
        sumX += x + 0.5;
        sumY += y + 0.5;
      }
    }
  }
  return {x: sumX / count, y: sumY / count, count};
}

/** Registers the tests of a heatmap for one GPU backend. */
export function defineHeatmapTests(options: BackendPaintTestOptions): void {
  const {deviceType} = options;
  const render = createBackendRenderer(options);
  const viewState = {longitude: 0, latitude: 0, zoom: 10, pitch: 50, bearing: 0};
  const VIEWS: [string, MapView | GlobeView][] = [
    ['map', new MapView({id: 'heatmap-terrain-map'})],
    ['globe', new GlobeView({id: 'heatmap-terrain-globe'})]
  ];

  describe(`${deviceType}: a heatmap on a terrain`, () => {
    test.each(VIEWS)('has its kernels at the height of the surface on a %s', async (_mode, view) => {
      const viewport = view.makeViewport({width: SIZE, height: SIZE, viewState})!;
      for (const [terrain, height] of [[false, 0], [true, HEIGHT]] as const) {
        const [x, y] = viewport.project([...POINT, height]);
        const area = getRedArea(await render([createBasemap({terrain})], {view, viewState}));
        const name = terrain ? 'on the terrain' : 'without a terrain';
        expect(area.count, `red pixels ${name}`).toBeGreaterThan(80);
        expect(Math.abs(area.x - x), `x ${name}`).toBeLessThan(2);
        expect(Math.abs(area.y - y), `y ${name}`).toBeLessThan(2);
      }
    });
  });

  test(`${deviceType}: a heatmap on a globe does not show the points behind the globe`, async () => {
    const globe = {
      view: new GlobeView({id: 'heatmap-horizon', resolution: 10}),
      viewState: {longitude: 0, latitude: 0, zoom: -1, minZoom: -1}
    };
    const getCount = async (coordinates: number[]) =>
      getRedArea(await render([createBasemap({coordinates})], globe)).count;
    expect(await getCount([0, 0]), 'red pixels of a point in front').toBeGreaterThan(80);
    expect(await getCount([180, 0]), 'red pixels of a point behind').toBe(0);
  });

  test(`${deviceType}: a kernel larger than the globe colors most of it`, async () => {
    const basemap = createBasemap({coordinates: [0, 0], paint: {'heatmap-radius': 400}});
    const image = await render([basemap], {
      view: new GlobeView({id: 'heatmap-large', resolution: 10}),
      viewState: {longitude: 0, latitude: 0, zoom: 0}
    });
    // The globe has a radius of 60 pixels in this view. The kernel does not reach the edge everywhere.
    expect(getRedArea(image).count, 'red pixels').toBeGreaterThan(0.7 * Math.PI * 60 ** 2);
  });

  test.each([3, 5, 8])(`${deviceType}: a kernel larger than the view covers it at zoom %i on a globe`, async zoom => {
    // At zoom 5 and 8, the horizon is nearer than a third of the square of the kernel.
    const basemap = createBasemap({coordinates: [0, 0], paint: {'heatmap-radius': 100 * 2 ** zoom}});
    const image = await render([basemap], {
      view: new GlobeView({id: 'heatmap-near', resolution: 10}),
      viewState: {longitude: 0, latitude: 0, zoom}
    });
    expect(getRedArea(image).count, 'red pixels').toBe(SIZE * SIZE);
  });

  test(`${deviceType}: a heatmap draws again when a feature state changes`, async () => {
    const basemap = createBasemap({
      paint: {
        'heatmap-weight': ['number', ['feature-state', 'weight'], 0],
        'heatmap-radius': ['number', ['feature-state', 'radius'], 20]
      }
    });
    /** The rows of the heatmap in each frame. New rows would draw again without a feature state. */
    const rows = new Set<unknown>();
    const renderState = async (state: Record<string, number>, update = true) => {
      // Only the feature state is new: the style and the source stay loaded.
      const image = await render([basemap.clone({featureState: {point: {1: state}}})], {
        view: new MapView({id: 'heatmap-state'}),
        viewState: {...viewState, pitch: 0},
        update,
        inspect: deck => {
          for (const layer of (deck as any).layerManager.getLayers()) {
            if (layer instanceof BasemapHeatmapLayer) {
              rows.add(layer.props.data);
            }
          }
        }
      });
      return getRedArea(image);
    };
    const heavy = await renderState({weight: 1}, false);
    expect(heavy.count, 'red pixels').toBeGreaterThan(80);
    expect((await renderState({})).count, 'red pixels without a weight').toBe(0);
    expect(await renderState({weight: 1}), 'the first state again').toEqual(heavy);
    const small = await renderState({weight: 1, radius: 10});
    expect(small.count / heavy.count, 'area for half of the radius').toBeCloseTo(0.25, 1);
    expect(await renderState({weight: 1}), 'without the radius').toEqual(heavy);
    expect(rows.size).toBe(1);
  });
}
