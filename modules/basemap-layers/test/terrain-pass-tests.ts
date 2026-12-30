// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {
  DirectionalLight,
  Layer,
  LightingEffect,
  MapView,
  _GlobeView as GlobeView,
  type Deck
} from '@deck.gl/core';
import {_TerrainExtension as TerrainExtension} from '@deck.gl/extensions';
import {SolidPolygonLayer} from '@deck.gl/layers';
import {describe, expect, test, vi} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {
  type BackendPaintTestOptions,
  createBackendRenderer,
  expectColor,
  pixel
} from './backend-paint-tests';
import {createTerrariumTile} from './terrarium-tile';

/**
 * The center of a tile, in degrees. The view is 0.18 degrees wide, half of the tile: a software GPU
 * needs seconds to draw the texture of each terrain tile.
 */
const CENTER = 180 / 2 ** 10;
const VIEW_STATE = {longitude: CENTER, latitude: CENTER, zoom: 9};

/** The classes of the layers that draw the tiles of a style layer into the covers of a terrain. */
const TILE_LAYERS = [
  'DrapedPathLayer',
  'DrapedPolygonLayer',
  'FillOutlineLayer',
  'RasterTileBitmapLayer'
];

/** The responses for a flat DEM, and for a green image, which is a raster tile and a sprite. */
async function fetchResource(url: string, elevation: number): Promise<Response> {
  if (url.includes('dem.test')) {
    return createTerrariumTile(16, () => elevation);
  }
  if (url.endsWith('.json')) {
    return Response.json({green: {x: 0, y: 0, width: 16, height: 16, pixelRatio: 1}});
  }
  const image = new OffscreenCanvas(16, 16);
  const context = image.getContext('2d')!;
  context.fillStyle = '#00ff00';
  context.fillRect(0, 0, 16, 16);
  return new Response(await image.convertToBlob());
}

/** Style layers on a terrain with one `elevation`. */
function createBasemap(layerIds: string[], elevation = 0): BasemapLayer {
  const [x, west, east] = [-0.06, 0.02, 0.08].map(offset => CENTER + offset);
  const [south, north] = [CENTER - 0.1, CENTER + 0.1];
  const box = [[west, south], [east, south], [east, north], [west, north], [west, south]];
  return new BasemapLayer({
    id: 'pass-basemap',
    pickable: true,
    loadOptions: {fetch: (url: string) => fetchResource(url, elevation)},
    style: {
      version: 8,
      sprite: 'https://image.test/sprite',
      sources: {
        dem: {type: 'raster-dem', tiles: ['https://dem.test/{z}/{x}/{y}.png'], encoding: 'terrarium', tileSize: 256},
        image: {type: 'raster', tiles: ['https://image.test/{z}/{x}/{y}.png'], tileSize: 256},
        line: {type: 'geojson', data: {type: 'LineString', coordinates: [[x, south], [x, north]]}},
        box: {type: 'geojson', data: {type: 'Polygon', coordinates: [box]}}
      },
      terrain: {source: 'dem'},
      layers: [
        {id: 'image', type: 'raster', source: 'image'},
        {id: 'line', type: 'line', source: 'line', paint: {'line-color': '#ffffff', 'line-width': 12}},
        {id: 'box', type: 'fill', source: 'box', paint: {'fill-color': '#ff0000', 'fill-outline-color': '#000000'}},
        {id: 'pattern', type: 'fill', source: 'box', paint: {'fill-pattern': 'green'}}
      ].filter(({id}) => layerIds.includes(id))
    }
  } as any);
}

/** A flat polygon from `west` to `east` of the center of the view, at the height `z`. */
function createPolygon(id: string, west: number, east: number, z = 0) {
  return new SolidPolygonLayer({
    id,
    data: [[[west, -0.2, z], [east, -0.2, z], [east, 0.2, z], [west, 0.2, z]]],
    getPolygon: (polygon: number[][]) =>
      polygon.map(([x, y, height]) => [CENTER + x, CENTER + y, height] as [number, number, number]),
    getFillColor: [200, 200, 200]
  });
}

/** Registers the tests of the passes that draw a map with a terrain for one GPU backend. */
export function defineTerrainPassTests(options: BackendPaintTestOptions): void {
  const {deviceType} = options;
  const render = createBackendRenderer(options);

  describe(`${deviceType}: the passes of a terrain`, () => {
    test('a map with a pattern comes to rest', async () => {
      // The covers have another zoom than the view, and a zoom step fades a pattern in.
      const image = await render([createBasemap(['pattern'])], {
        view: new MapView({id: 'pass-map'}),
        viewState: VIEW_STATE,
        inspect: async () => {
          const drawLayer = vi.spyOn(Layer.prototype, '_drawLayer');
          try {
            // Five frames of the browser in which deck.gl draws nothing.
            await vi.waitFor(async () => {
              drawLayer.mockClear();
              for (let i = 0; i < 5; i++) {
                await new Promise(requestAnimationFrame);
              }
              expect(drawLayer).not.toHaveBeenCalled();
            }, {timeout: 20000});
          } finally {
            drawLayer.mockRestore();
          }
        }
      });
      expectColor(pixel(image, 100, 64), [0, 255, 0]);
    });

    test('a raster tile outside of the terrain of an application loads', async () => {
      const extensions = [new TerrainExtension()];
      const basemap = new BasemapLayer({
        id: 'pass-basemap',
        loadOptions: {fetch: (url: string) => fetchResource(url, 0)},
        getStyleLayerProps: () => ({extensions}),
        style: {
          version: 8,
          // Four tiles meet in the center of the view.
          sources: {image: {type: 'raster', tiles: ['https://image.test/{z}/{x}/{y}.png'], tileSize: 128}},
          layers: [{id: 'image', type: 'raster', source: 'image'}]
        }
      } as any);
      // One tile of a terrain, west of the center. `render` waits until each raster tile has faded in.
      const terrain = createPolygon('terrain', -0.2, -0.02).clone({
        operation: 'terrain',
        tile: {boundingBox: [[CENTER - 0.2, CENTER - 0.2], [CENTER - 0.02, CENTER + 0.2]]}
      } as any);
      const image = await render([terrain, basemap], {
        view: new MapView({id: 'pass-map'}),
        viewState: VIEW_STATE
      });
      expectColor(pixel(image, 32, 64), [0, 255, 0]);
      expectColor(pixel(image, 96, 64), [255, 255, 255]);
    });
  });
}

/**
 * Registers the tests of the frames, picks and shadows of a terrain for one GPU backend. The
 * rendering suite does not run them: with WebGPU, the software GPU needs half a minute for the shaders
 * of each one.
 */
export function defineTerrainDrawTests(options: BackendPaintTestOptions): void {
  const {deviceType} = options;
  const render = createBackendRenderer(options);

  describe(`${deviceType}: the draws of a terrain`, () => {
    test.each([
      ['map', new MapView({id: 'pass-map'})],
      ['globe', new GlobeView({id: 'pass-globe', resolution: 1})]
    ])('the tiles of draped layers draw only in the covers: %s', async (_mode, view) => {
      const drawLayer = vi.spyOn(Layer.prototype, '_drawLayer');
      const getName = (layer: Layer) => (layer.constructor as typeof Layer).layerName;
      /** The draped `TILE_LAYERS` that drew in the covers, or in the view. */
      const getDrawnLayers = (pass: 'covers' | 'view') =>
        (drawLayer.mock.contexts as Layer[]).filter((layer, index) => {
          const {terrain} = drawLayer.mock.calls[index][0].shaderModuleProps;
          return (
            TILE_LAYERS.includes(getName(layer)) &&
            layer.state.terrainDrawMode === 'drape' &&
            terrain?.terrainSkipRender === (pass === 'view')
          );
        });
      let pickedLayer = '';
      try {
        const layers = [createBasemap(['image', 'line', 'box'])];
        const image = await render(layers, {
          view,
          viewState: VIEW_STATE,
          inspect: async (deck: Deck<any>) => {
            const covered = getDrawnLayers('covers');
            expect([...new Set(covered.map(getName))].sort()).toEqual(TILE_LAYERS);
            // A globe also has a tile outside of the terrain, with the buffer of its neighbor.
            const coveredIds = covered.map(({id}) => id);
            const getRepeatedLayers = () =>
              getDrawnLayers('view').map(({id}) => id).filter(id => coveredIds.includes(id));
            drawLayer.mockClear();
            deck.redraw('test');
            expect(getRepeatedLayers(), 'in a frame').toEqual([]);
            pickedLayer = (await deck.pickObjectAsync({x: 100, y: 64}))?.sourceLayer?.id ?? '';
            expect(getRepeatedLayers(), 'in a pick').toEqual([]);
          }
        });
        expect(pickedLayer).toContain('box');
        expectColor(pixel(image, 20, 64), [255, 255, 255]);
        expectColor(pixel(image, 44, 64), [0, 255, 0]);
        expectColor(pixel(image, 100, 64), [255, 0, 0]);
      } finally {
        drawLayer.mockRestore();
      }
    });

    // On WebGPU, deck.gl draws the first shadows without the bindings of the terrain. The device then
    // reports an error, and the frame misses these shadows.
    test.skipIf(deviceType === 'webgpu')('a draped layer casts no shadow at sea level', async () => {
      const elevation = -4000;
      // The light goes to the east. Only the roof of the application throws a shadow on its ground.
      const layers = [
        createBasemap(['box'], elevation),
        createPolygon('ground', -0.2, 0.2, elevation + 100),
        createPolygon('roof', -0.09, -0.06)
      ];
      const sun = new DirectionalLight({direction: [1, 0, -1], castShadows: true});
      const image = await render(layers, {
        view: new MapView({id: 'pass-map'}),
        viewState: {...VIEW_STATE, pitch: 45},
        effects: [new LightingEffect({sun})]
      });
      expect(pixel(image, 38, 64)[0]).toBeLessThan(100);
      expectColor(pixel(image, 60, 64), [200, 200, 200]);
      expectColor(pixel(image, 110, 64), [200, 200, 200]);
    });
  });
}
