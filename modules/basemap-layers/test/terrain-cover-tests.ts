// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {MapView, _GlobeView as GlobeView, type Deck} from '@deck.gl/core';
import {describe, expect, test, vi} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {SIZE, createBackendRenderer, pixel, type BackendPaintTestOptions} from './backend-paint-tests';
import {createTerrariumTile} from './terrarium-tile';

const VIEWS = {
  map: () => new MapView({id: 'cover-map'}),
  globe: () => new GlobeView({id: 'cover-globe', resolution: 1})
};

/** A view with a zoom of more than 7.5 divides the tiles of this source. */
const DEM_SOURCE = {
  type: 'raster-dem',
  tiles: ['https://dem.test/{z}/{x}/{y}.png'],
  encoding: 'terrarium',
  tileSize: 256,
  maxzoom: 8
};

/** A black layer on a white background, draped on a terrain at sea level. */
function createBasemap(type: 'fill' | 'line', coordinates: number[][], paint: object): BasemapLayer {
  const geometry =
    type === 'fill' ? {type: 'Polygon', coordinates: [coordinates]} : {type: 'LineString', coordinates};
  return new BasemapLayer({
    id: 'cover-basemap',
    pickable: true,
    loadOptions: {fetch: () => createTerrariumTile(20)},
    style: {
      version: 8,
      sources: {shape: {type: 'geojson', data: geometry}, dem: DEM_SOURCE},
      terrain: {source: 'dem'},
      layers: [
        {id: 'background', type: 'background', paint: {'background-color': '#ffffff'}},
        {id: 'shape', type, source: 'shape', paint: {[`${type}-color`]: '#000000', ...paint}}
      ]
    }
  } as any);
}

/** A slope that rises to the east, with a light that has its direction on the screen. */
function createHillshade(hasTerrain: boolean): BasemapLayer {
  return new BasemapLayer({
    id: 'cover-basemap',
    loadOptions: {fetch: () => createTerrariumTile(20, column => column * 960)},
    style: {
      version: 8,
      sources: {dem: DEM_SOURCE},
      ...(hasTerrain && {terrain: {source: 'dem', exaggeration: 0.001}}),
      layers: [
        {id: 'background', type: 'background', paint: {'background-color': '#ffffff'}},
        {id: 'hillshade', type: 'hillshade', source: 'dem', paint: {'hillshade-exaggeration': 1}}
      ]
    }
  } as any);
}

/** The responses for a flat DEM and an image with `checks`: 16 x 16 pixels, black at the top left. */
async function fetchPatternResource(url: string): Promise<Response> {
  if (url.endsWith('.json')) {
    return Response.json({checks: {x: 0, y: 0, width: 16, height: 16, pixelRatio: 1}});
  }
  if (url.endsWith('checks.png')) {
    const checks = new OffscreenCanvas(16, 16);
    const context = checks.getContext('2d')!;
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, 16, 16);
    context.fillStyle = '#000000';
    context.fillRect(0, 0, 8, 8);
    return new Response(await checks.convertToBlob());
  }
  return createTerrariumTile(20);
}

/** A pattern, and lines that are thinner at each zoom, on all tiles of a terrain. */
function createPatternBasemap(id = 'cover-basemap'): BasemapLayer {
  const square = [[-9, -9], [9, -9], [9, 9], [-9, 9], [-9, -9]];
  const lines = [-0.05, 0.05].map(position => [[position, -9], [position, 9]]);
  return new BasemapLayer({
    id,
    loadOptions: {fetch: fetchPatternResource},
    style: {
      version: 8,
      sprite: 'https://dem.test/checks',
      sources: {
        square: {type: 'geojson', data: {type: 'Polygon', coordinates: [square]}},
        lines: {type: 'geojson', data: {type: 'MultiLineString', coordinates: lines}},
        dem: DEM_SOURCE
      },
      terrain: {source: 'dem'},
      layers: [
        {id: 'square', type: 'fill', source: 'square', paint: {'fill-pattern': 'checks'}},
        {
          id: 'lines',
          type: 'line',
          source: 'lines',
          paint: {'line-color': '#ff0000', 'line-width': ['interpolate', ['linear'], ['zoom'], 8, 12, 10, 4]}
        }
      ]
    }
  } as any);
}

/** The layers with the `ids`, or one of each type that is draped on a terrain, and the sky. */
function createDrapedLayers(ids?: readonly string[]): BasemapLayer {
  const [west, south, east, north] = [-1, -1, 1, 1];
  const square = [[west, south], [east, south], [east, north], [west, north]];
  const image = 'https://dem.test/checks.png';
  return new BasemapLayer({
    id: 'cover-basemap',
    atmosphere: true,
    loadOptions: {fetch: fetchPatternResource},
    style: {
      version: 8,
      sprite: 'https://dem.test/checks',
      sky: {},
      sources: {
        square: {type: 'geojson', data: {type: 'Polygon', coordinates: [[...square, square[0]]]}},
        tiles: {type: 'raster', tiles: [image], tileSize: 512},
        image: {type: 'image', url: image, coordinates: square},
        dem: DEM_SOURCE
      },
      terrain: {source: 'dem'},
      layers: [
        {id: 'background', type: 'background', paint: {'background-color': '#ffffff'}},
        {id: 'background-pattern', type: 'background', paint: {'background-pattern': 'checks'}},
        {id: 'tiles', type: 'raster', source: 'tiles', paint: {'raster-opacity': 0.5, 'raster-fade-duration': 0}},
        {id: 'hillshade', type: 'hillshade', source: 'dem'},
        {id: 'relief', type: 'color-relief', source: 'dem', paint: {
          'color-relief-color': ['interpolate', ['linear'], ['elevation'], -1, '#ffffff', 1, '#0000ff']
        }},
        {id: 'image', type: 'raster', source: 'image', paint: {'raster-opacity': 0.5}},
        {id: 'fill', type: 'fill', source: 'square', paint: {'fill-color': '#00ff00', 'fill-outline-color': '#ff0000'}},
        {id: 'pattern', type: 'fill', source: 'square', paint: {'fill-pattern': 'checks'}},
        {id: 'line', type: 'line', source: 'square', paint: {'line-width': 6, 'line-dasharray': [2, 1]}}
      ].filter(({id}) => !ids || ids.includes(id))
    }
  } as any);
}

/** An image or a pattern, draped on a terrain, with an opacity. */
function createOpacityBasemap(id: string, type: 'image' | 'pattern', opacity: unknown): BasemapLayer {
  const square = [[-1, 1], [1, 1], [1, -1], [-1, -1]];
  const url = 'https://dem.test/checks.png';
  return new BasemapLayer({
    id,
    loadOptions: {fetch: fetchPatternResource},
    style: {
      version: 8,
      sprite: 'https://dem.test/checks',
      sources: {
        image: {type: 'image', url, coordinates: square},
        pattern: {type: 'geojson', data: {type: 'Polygon', coordinates: [[...square, square[0]]]}},
        dem: DEM_SOURCE
      },
      terrain: {source: 'dem'},
      layers: [
        {id: 'background', type: 'background', paint: {'background-color': '#ff0000'}},
        {id: 'image', type: 'raster', source: 'image', paint: {'raster-opacity': opacity, 'raster-fade-duration': 0}},
        {id: 'pattern', type: 'fill', source: 'pattern', paint: {'fill-pattern': 'checks', 'fill-opacity': opacity}}
      ].filter(({id: layerId}) => layerId === 'background' || layerId === type)
    }
  } as any);
}

/** A line to the north through the center of the view. */
const createLine = (paint: object) => createBasemap('line', [[0, -9], [0, 9]], paint);

/** A view between two tiles of the terrain, in the middle of their sides: it shows only these two. */
function getViewState(zoom: number) {
  const tileZoom = Math.max(Math.ceil(zoom - 0.5), DEM_SOURCE.maxzoom);
  return {longitude: 0, latitude: 180 / 2 ** tileZoom, zoom};
}

/** The pixels of a frame, a PNG data URL. */
async function readFrame(frame: string): Promise<ImageData> {
  const bitmap = await createImageBitmap(await (await fetch(frame)).blob());
  const context = new OffscreenCanvas(SIZE, SIZE).getContext('2d')!;
  context.drawImage(bitmap, 0, 0);
  return context.getImageData(0, 0, SIZE, SIZE);
}

/** The darkness, 0 to 1, of the pixels of the middle row. */
function getMiddleRow(image: ImageData): number[] {
  return Array.from({length: SIZE}, (_, x) => 1 - pixel(image, x, SIZE / 2)[0] / 255);
}

/** The width in pixels of the only line in the middle row. */
const getLineWidth = (image: ImageData) => getMiddleRow(image).reduce((sum, value) => sum + value, 0);

/** The left, top, right and bottom edge of the dark pixels, from the center of the view. */
function getDarkBox(image: ImageData): number[] {
  const box = [Infinity, Infinity, -Infinity, -Infinity];
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      if (pixel(image, x, y)[0] < 128) {
        box[0] = Math.min(box[0], x);
        box[1] = Math.min(box[1], y);
        box[2] = Math.max(box[2], x + 1);
        box[3] = Math.max(box[3], y + 1);
      }
    }
  }
  return box.map(value => value - SIZE / 2);
}

/** Registers the tests of the size and the sharpness of draped layers for one GPU backend. */
export function defineTerrainCoverTests(options: BackendPaintTestOptions): void {
  const {deviceType} = options;
  const render = createBackendRenderer(options);
  const wait = (milliseconds: number) => new Promise(resolve => setTimeout(resolve, milliseconds));

  /** Moves the view of a deck, and waits until the deck draws a frame that passes `checkFrame`. */
  async function moveView(deck: Deck<any>, viewState: object, checkFrame: (frame: ImageData) => void): Promise<void> {
    const {onAfterRender} = deck.props;
    let frame = '';
    deck.setProps({
      initialViewState: viewState,
      onAfterRender: () => {
        frame = deck.getCanvas()!.toDataURL();
      }
    });
    await vi.waitFor(async () => checkFrame(await readFrame(frame)), {timeout: 20000, interval: 100});
    deck.setProps({onAfterRender});
  }

  /** Waits until a deck draws no frame in half a second. */
  async function expectRest(deck: Deck<any>, scene: string): Promise<void> {
    const drawLayers = vi.spyOn(deck as any, '_drawLayers');
    const checkFrames = async () => {
      drawLayers.mockClear();
      await wait(500);
      expect(drawLayers, scene).not.toHaveBeenCalled();
    };
    await vi.waitFor(checkFrames, {timeout: 20000});
    drawLayers.mockRestore();
  }

  describe(`${deviceType}: layers draped on a terrain`, () => {
    test.each([
      ['map', 7.3, 'no pick'],
      // One deck for the picture and the picks: the software renderer needs 6 seconds for the first pick on WebGPU.
      ['map', 12.5, 'a pick'],
      ['globe', 10.5, 'a pick']
    ] as const)('a line has its width in pixels, and sharp edges: %s, zoom %d, %s', async (mode, zoom, pick) => {
      const isLine: boolean[] = [];
      const image = await render([createLine({'line-width': 6})], {
        view: VIEWS[mode](),
        viewState: getViewState(zoom),
        inspect: async deck => {
          for (const x of pick === 'a pick' ? [1, 5] : []) {
            const info = await deck.pickObjectAsync({x: SIZE / 2 + x, y: SIZE / 2});
            isLine.push(Boolean(info?.sourceLayer?.id.includes('shape')));
          }
        }
      });
      expect(getLineWidth(image)).toBeGreaterThan(5.6);
      expect(getLineWidth(image)).toBeLessThan(6.4);
      const edges = getMiddleRow(image).filter(darkness => darkness > 0.05 && darkness < 0.95);
      expect(edges.length).toBeLessThanOrEqual(4);
      expect(isLine).toEqual(pick === 'a pick' ? [true, false] : []);
    });

    test('a line takes the paint and the pixels of the zoom at which the map stops', async () => {
      const paint = {'line-width': ['interpolate', ['linear'], ['zoom'], 8, 12, 10, 4]};
      await render([createLine(paint)], {
        view: VIEWS.map(),
        viewState: getViewState(9.02),
        // The texture of the first zoom has a line of 7.9 pixels, which is 9 pixels wide at the second zoom.
        inspect: deck =>
          moveView(deck, getViewState(9.2), frame => {
            expect(getLineWidth(frame)).toBeGreaterThan(6.8);
            expect(getLineWidth(frame)).toBeLessThan(7.6);
          })
      });
    });

    // Between the two zooms, the tiles of the terrain get smaller, and the pattern fades at zoom 9. Each frame
    // draws some of the covers for this.
    test('a map that zooms ends with the picture of a basemap that starts there', async () => {
      const viewState = getViewState(9.5);
      const expected = await render([createPatternBasemap('first-basemap')], {view: VIEWS.map(), viewState});
      const countDifferences = ({data}: ImageData) =>
        data.filter((value, index) => value !== expected.data[index]).length;
      await render([createPatternBasemap()], {
        update: true,
        inspect: async deck => {
          const start = {...viewState, zoom: 8.5};
          await moveView(deck, start, frame => expect(countDifferences(frame)).toBeGreaterThan(0));
          await moveView(deck, viewState, frame => expect(countDifferences(frame)).toBe(0));
        }
      });
      // The picture shows the lines and the pattern.
      const colors = new Set(Array.from({length: SIZE}, (_, x) => pixel(expected, x, SIZE / 2 + 4).join()));
      expect([...colors]).toEqual(expect.arrayContaining(['0,0,0', '255,255,255', '255,0,0']));
    });

    test('a still map and a still globe draw no more frames', async () => {
      const scenes = [
        ['map', 9.5, ['pattern', 'line']],
        // deck.gl calculates the dashes of a line for each cover from zoom 11, and has a flat globe from zoom 12.
        ['globe', 11.5, ['background', 'line']],
        ['globe', 12.5, ['background', 'line']]
      ] as const;
      // One deck for all scenes: on WebGPU, each new deck compiles its shaders again.
      let deck: Deck<any> | undefined;
      for (const [mode, zoom, ids] of scenes) {
        const [view, viewState] = [VIEWS[mode](), getViewState(zoom)];
        deck?.setProps({views: view, initialViewState: viewState});
        await render([createDrapedLayers(ids)], {
          view,
          viewState,
          update: true,
          inspect: current => {
            deck = current;
            return expectRest(current, `${mode}, zoom ${zoom}`);
          }
        });
      }
    });

    // The software renderer needs 25 seconds for these layers on WebGPU.
    test.runIf(deviceType === 'webgl')('a still map with a layer of each type draws no more frames', async () => {
      const view = {view: VIEWS.map(), viewState: getViewState(9.5)};
      await render([createDrapedLayers()], {...view, inspect: deck => expectRest(deck, 'all layers')});
    });

    test.each([
      ['fill', 9.5, [-24, 16]],
      ['line', 9.5, [-24, 16]],
      // Between two steps of the style zoom, the covers have the translate of the zoom of the view.
      ['fill', 9.6, ['interpolate', ['linear'], ['zoom'], 9.5, ['literal', [0, 0]], 9.75, ['literal', [-60, 40]]]],
      ['line', 9.6, ['interpolate', ['linear'], ['zoom'], 9.5, ['literal', [0, 0]], 9.75, ['literal', [-60, 40]]]]
    ] as const)(
      'a translate anchored to the viewport has its direction on the screen, across the covers: %s, zoom %d',
      async (type, zoom, translate) => {
        const [start, middle, end] = [2, 10, 18].map(pixels => (pixels * 360) / (512 * 2 ** zoom));
        // Four covers meet at the center of the view. The translate moves the shape to two of them.
        const coordinates =
          type === 'fill'
            ? [[start, start], [end, start], [end, end], [start, end], [start, start]]
            : [[middle, start], [middle, end]];
        const paint = {
          [`${type}-translate`]: translate,
          [`${type}-translate-anchor`]: 'viewport',
          ...(type === 'line' && {'line-width': 16})
        };
        const image = await render([createBasemap(type, coordinates, paint)], {
          view: VIEWS.map(),
          viewState: {longitude: 0, latitude: 0, zoom, bearing: 90}
        });
        const expected = [-42, -2, -26, 14];
        const errors = getDarkBox(image).map((value, index) => Math.abs(value - expected[index]));
        expect(Math.max(...errors), `box ${getDarkBox(image)}`).toBeLessThanOrEqual(1);
      }
    );

    test.each(['image', 'pattern'] as const)('an %s takes the opacity of the zoom at which the map stops', async type => {
      const viewState = getViewState(9.2);
      const expected = await render([createOpacityBasemap('constant', type, 0.2)], {view: VIEWS.map(), viewState});
      const byZoom = ['interpolate', ['linear'], ['zoom'], 9, 0, 10, 1];
      const isSame = ({data}: ImageData) =>
        data.every((value, index) => Math.abs(value - expected.data[index]) <= 3);
      await render([createOpacityBasemap('by-zoom', type, byZoom)], {
        update: true,
        inspect: async deck => {
          await moveView(deck, {...viewState, zoom: 9.02}, frame => expect(isSame(frame)).toBe(false));
          await moveView(deck, viewState, frame => expect(isSame(frame)).toBe(true));
        }
      });
      // White on red: the opacity shows.
      const greens = Array.from({length: SIZE}, (_, x) => pixel(expected, x, SIZE / 2)[1]);
      expect(Math.abs(Math.max(...greens) - 51)).toBeLessThanOrEqual(3);
    });

    test('the light of a hillshade has its direction on the screen, also after the view turns', async () => {
      const viewState = {longitude: 0.7, latitude: 0.7, zoom: 7.5, bearing: 0};
      const getBrightness = (image: ImageData) => pixel(image, SIZE / 2, SIZE / 2)[0];
      let brightness = 0;
      const start = await render([createHillshade(true)], {
        view: VIEWS.map(),
        viewState: {...viewState, bearing: 180},
        // The slope faces the light only when the north is at the top.
        inspect: deck =>
          moveView(deck, viewState, frame => {
            brightness = getBrightness(frame);
            expect(brightness).toBeGreaterThan(140);
          })
      });
      expect(getBrightness(start)).toBeLessThan(140);
      const flat = await render([createHillshade(false)], {update: true});
      expect(Math.abs(brightness - getBrightness(flat))).toBeLessThanOrEqual(4);
    });
  });
}
