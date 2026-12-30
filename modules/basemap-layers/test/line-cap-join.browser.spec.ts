// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// deck.gl-community
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {Deck, _GlobeView as GlobeView, MapView, OrthographicView} from '@deck.gl/core';
import {PathStyleExtension} from '@deck.gl/extensions';
import {webgl2Adapter} from '@luma.gl/core/webgl';
import {webgpuAdapter} from '@luma.gl/core/webgpu';
import {afterEach, describe, expect, test, vi} from 'vitest';
import {BasemapLayer, getBasemapLayers} from '../src/index';
import {createStableFrameWait} from './stable-frame';

declare const __TEST_DEVICE__: 'webgl' | 'webgpu';
const deviceType = typeof __TEST_DEVICE__ === 'undefined' ? 'webgl' : __TEST_DEVICE__;

const SIZE = 128;

// A busy browser can draw about one frame a second: give the waits below time.
vi.setConfig({testTimeout: 60_000});

let deck: Deck<any> | null = null;
let parent: HTMLDivElement | null = null;
const stableFrames = createStableFrameWait({
  getDeck: () => deck,
  width: SIZE,
  background: '#ffffff'
});

afterEach(() => {
  deck?.finalize();
  deck = null;
  stableFrames.cancel();
  parent?.remove();
  parent = null;
});

/** The deck.gl sublayers that one line style layer draws for one tile of features. */
function styleSublayers(
  styleLayer: Record<string, unknown>,
  features: unknown[],
  zoom = 15,
  tileProps: Record<string, unknown> = {}
) {
  const layers = getBasemapLayers({
    idPrefix: 'test',
    mode: 'map',
    zoom,
    styleDefinition: {
      version: 8,
      sources: {tiles: {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']}},
      layers: [{id: 'path', type: 'line', source: 'tiles', 'source-layer': 'land', ...styleLayer}]
    } as any
  });
  const vectorLayer: any = layers.find(layer => layer.id === 'test-tiles');
  // Tile sublayers receive the tile layer's base props, defaults included.
  return vectorLayer.props.renderSubLayers({
    pickable: false,
    visible: true,
    opacity: 1,
    modelMatrix: null,
    coordinateSystem: 'default',
    coordinateOrigin: [0, 0, 0],
    extensions: [],
    highlightedObjectIndex: -1,
    highlightColor: [0, 0, 128, 128],
    wrapLongitude: false,
    id: 'test-tiles-tile',
    data: features,
    tile: {index: {x: 0, y: 0, z: zoom}},
    ...tileProps
  });
}

function feature(type: string, coordinates: unknown, properties: Record<string, unknown> = {}) {
  return {
    type: 'Feature',
    geometry: {type, coordinates},
    properties: {layerName: 'land', ...properties}
  };
}

/**
 * Renders layers on a white canvas and returns the first frame drawn after they load, and after at
 * least `minLayers` layers and sublayers are there.
 */
function render(
  layers: unknown[],
  view: unknown,
  viewState: Record<string, unknown>,
  minLayers = 1
) {
  parent = document.createElement('div');
  document.body.append(parent);
  const frame = stableFrames.waitForStableFrame({
    frames: 1,
    timeout: 30_000,
    isReady: current => (current as any).layerManager.getLayers().length >= minLayers
  });
  deck = new Deck({
    parent,
    width: SIZE,
    height: SIZE,
    useDevicePixels: false,
    deviceProps: {type: deviceType, adapters: [deviceType === 'webgpu' ? webgpuAdapter : webgl2Adapter]},
    onDeviceInitialized: device => expect(device.type).toBe(deviceType === 'webgpu' ? 'webgpu' : 'webgl'),
    views: view as any,
    initialViewState: viewState as any,
    layers: layers as any,
    ...stableFrames.deckProps,
    onError: stableFrames.fail
  });
  return frame;
}

function renderFlat(layers: unknown[]) {
  return render(layers, new OrthographicView({id: 'flat'}), {target: [0, 0, 0], zoom: 0});
}

/** Whether a pixel is drawn, i.e. darker than the white background. */
function isInked(image: ImageData, x: number, y: number): boolean {
  const i = (y * SIZE + x) * 4;
  return image.data[i] + image.data[i + 1] + image.data[i + 2] < 600;
}

function redAt(image: ImageData, x: number, y: number): number {
  return image.data[(y * SIZE + x) * 4];
}

const CENTER = SIZE / 2;

/** Renders a black line, 10 pixels wide by default, with the given layout and paint. */
function renderLine(
  coordinates: number[][],
  layout: Record<string, unknown>,
  width = 10,
  paint: Record<string, unknown> = {}
) {
  return renderFlat(
    styleSublayers({layout, paint: {'line-color': '#000000', 'line-width': width, ...paint}}, [
      feature('LineString', coordinates)
    ])
  );
}

const ZOOM = 15;

/** Renders a dashed line on a map as `renderLine` does: the dashes have the scale of the map. */
function renderDashedLine(
  coordinates: number[][],
  layout: Record<string, unknown>,
  width: number,
  dasharray: number[]
) {
  const degreesPerPixel = 360 / (512 * 2 ** ZOOM);
  const paint = {'line-color': '#000000', 'line-width': width, 'line-dasharray': dasharray};
  const path = coordinates.map(([x, y]) => [x * degreesPerPixel, -y * degreesPerPixel]);
  return render(
    styleSublayers({layout, paint}, [feature('LineString', path)], ZOOM),
    new MapView({id: 'map'}),
    {longitude: 0, latitude: 0, zoom: ZOOM}
  );
}

describe('line-cap in the browser', () => {
  /** The first inked column along the middle row: where the line's start cap ends. */
  function capStart(image: ImageData): number {
    for (let x = 0; x < SIZE; x++) {
      if (isInked(image, x, CENTER)) {
        return x;
      }
    }
    return -1;
  }

  const LINE = [
    [-40, 0],
    [40, 0]
  ];

  test('butt caps end at the endpoint', async () => {
    expect(capStart(await renderLine(LINE, {'line-cap': 'butt'}))).toBe(CENTER - 40);
  });

  test.each(['round', 'square'])('%s caps reach half the line width beyond the endpoint', async cap => {
    const start = capStart(await renderLine(LINE, {'line-cap': cap}));
    expect(start).toBeGreaterThanOrEqual(CENTER - 46);
    expect(start).toBeLessThanOrEqual(CENTER - 44);
  });

  test('the default cap is butt', async () => {
    expect(capStart(await renderLine(LINE, {}))).toBe(CENTER - 40);
  });

  test('square caps on a gap extend by half the gap plus the line width', async () => {
    // A tenth of a pixel longer at each end. As in MapLibre, the caps are half a pixel longer than
    // that: they end 47.6 pixels from the center.
    const line = [[-40.1, 0], [40.1, 0]];
    const image = await renderLine(line, {'line-cap': 'square'}, 2, {
      'line-gap-width': 10,
      'line-offset': 3,
      'line-dasharray': [50, 5]
    });
    const end = CENTER + 40;
    for (const x of [CENTER - 48, end + 7]) {
      // Offsetting by 3px puts the two strokes 3px and 9px from the original center,
      // on opposite sides. Both should have ink 7px past the endpoint.
      const inkedRows = Array.from({length: SIZE}, (_, y) => y).filter(y => isInked(image, x, y));
      expect(inkedRows).toHaveLength(4);
    }
    for (const x of [CENTER - 49, end + 8]) {
      expect(Array.from({length: SIZE}, (_, y) => y).some(y => isInked(image, x, y))).toBe(false);
    }
  });

  test('square caps do not overlap at a repeated interior vertex', async () => {
    const image = await renderLine(
      [LINE[0], [0, 0], [0, 0], LINE[1]],
      {'line-cap': 'square'},
      10,
      {'line-opacity': 0.5}
    );
    const body = redAt(image, CENTER - 10, CENTER);
    expect(body).toBeGreaterThan(60);
    expect(body).toBeLessThan(200);
    for (const x of [CENTER - 2, CENTER, CENTER + 2]) {
      expect(redAt(image, x, CENTER)).toBe(body);
    }
  });
});

describe('line-join in the browser', () => {
  // A corner of about 53 degrees at the center: a full miter reaches 2.24 half widths, or about
  // 11 pixels, above the vertex.
  const CORNER = [
    [-20, 40],
    [0, 0],
    [20, 40]
  ];

  /** How far above the vertex the joint reaches along the middle column, in pixels. */
  function jointReach(image: ImageData, x = CENTER): number {
    for (let y = 0; y < SIZE; y++) {
      if (isInked(image, x, y)) {
        return CENTER - y;
      }
    }
    return -1;
  }

  test('a miter within line-miter-limit is drawn in full', async () => {
    const reach = jointReach(
      await renderLine(CORNER, {'line-join': 'miter', 'line-miter-limit': 3})
    );
    expect(reach).toBeGreaterThanOrEqual(10);
    expect(reach).toBeLessThanOrEqual(12);
  });

  // A right angle at the center: a miter of 1.41 half widths, within the default limit of 2.
  const RIGHT_ANGLE = [
    [-40, 40],
    [0, 0],
    [40, 40]
  ];

  test('a bevel cuts along the chord between the outer corners', async () => {
    // MapLibre bevels a miter longer than 1.05 half widths. The chord is 5 * sin(45) = 3.54 px
    // above the vertex.
    const reach = jointReach(await renderLine(RIGHT_ANGLE, {'line-join': 'bevel'}));
    expect(reach).toBeGreaterThanOrEqual(3);
    expect(reach).toBeLessThanOrEqual(4);
  });

  test('a miter beyond line-miter-limit is bevelled', async () => {
    const reach = jointReach(
      await renderLine(RIGHT_ANGLE, {'line-join': 'miter', 'line-miter-limit': 1.2})
    );
    expect(reach).toBeGreaterThanOrEqual(3);
    expect(reach).toBeLessThanOrEqual(4);
  });

  test.each(['bevel', 'miter'])(
    'a %s join longer than two half widths is cut through the vertex',
    async join => {
      // The miter at CORNER is 2.24 half widths. MapLibre's "flip bevel" cuts it level with the
      // vertex, inside the chord at 2.24 px.
      const reach = jointReach(await renderLine(CORNER, {'line-join': join}));
      expect(reach).toBeGreaterThanOrEqual(-1);
      expect(reach).toBeLessThanOrEqual(1);
    }
  );

  test('a round join reaches half the line width', async () => {
    const reach = jointReach(await renderLine(CORNER, {'line-join': 'round'}));
    expect(reach).toBeGreaterThanOrEqual(4);
    expect(reach).toBeLessThanOrEqual(5);
  });

  test('a round join above line-round-limit stays round', async () => {
    // The miter at RIGHT_ANGLE is 1.41 half widths.
    const reach = jointReach(
      await renderLine(RIGHT_ANGLE, {'line-join': 'round', 'line-round-limit': 1.4})
    );
    expect(reach).toBeGreaterThanOrEqual(4);
    expect(reach).toBeLessThanOrEqual(5);
  });

  test('a round join below line-round-limit is a miter with an offset of the application', async () => {
    const renderJoin = (layout: Record<string, unknown>) => {
      const paint = {'line-color': '#000000', 'line-width': 20};
      const line = [feature('LineString', RIGHT_ANGLE)];
      return renderFlat(
        styleSublayers({layout, paint}, line, ZOOM, {
          extensions: [new PathStyleExtension({offset: true})],
          getOffset: 0.5
        })
      );
    };
    /** The number of pixels that only one of two frames has. */
    const countChanges = (a: ImageData, b: ImageData) =>
      Array.from({length: SIZE * SIZE}, (_, index) => [index % SIZE, Math.floor(index / SIZE)])
        .filter(([x, y]) => isInked(a, x, y) !== isInked(b, x, y)).length;
    const frames: ImageData[] = [];
    for (const layout of [
      {'line-join': 'miter'},
      {'line-join': 'round', 'line-round-limit': 1.43},
      {'line-join': 'round', 'line-round-limit': 1.4}
    ]) {
      frames.push(await renderJoin(layout));
      deck?.finalize();
      parent?.remove();
    }
    const [miter, limited, round] = frames;
    expect(countChanges(miter, limited)).toBeLessThanOrEqual(1);
    expect(countChanges(miter, round)).toBeGreaterThan(20);
  });

  /** The number of drawn pixels. */
  function countInk(image: ImageData): number {
    let count = 0;
    for (let y = 0; y < SIZE; y++) {
      for (let x = 0; x < SIZE; x++) {
        count += Number(isInked(image, x, y));
      }
    }
    return count;
  }

  test('a round join below line-round-limit is a miter on the globe', async () => {
    // A right angle at the corner of four tiles, with legs of about 37 pixels.
    const corner = feature('LineString', [
      [-0.0064, -0.0064],
      [0, 0],
      [0.0064, -0.0064]
    ]);
    const renderJoin = async (layout: Record<string, unknown>) => {
      const basemap = new BasemapLayer({
        id: 'basemap',
        mode: 'globe',
        style: {
          version: 8,
          sources: {path: {type: 'geojson', data: corner}},
          layers: [
            {id: 'background', type: 'background', paint: {'background-color': '#ffffff'}},
            {
              id: 'path',
              type: 'line',
              source: 'path',
              layout,
              paint: {'line-color': '#000000', 'line-width': 30}
            }
          ]
        } as any
      });
      const view = new GlobeView({resolution: 10, id: 'globe'});
      // GlobeView draws a globe up to zoom 12. Each tile draws its part of the join.
      const viewState = {longitude: 0, latitude: 0, zoom: 12};
      const ink = countInk(await render([basemap], view, viewState, 3));
      deck?.finalize();
      parent?.remove();
      return ink;
    };
    const miter = await renderJoin({'line-join': 'miter'});
    const round = await renderJoin({'line-join': 'round'});
    const limited = await renderJoin({'line-join': 'round', 'line-round-limit': 1.5});
    // The miter has 15 * 15 * (1 - pi / 4) = 48 pixels more than the round join.
    expect(miter - round).toBeGreaterThanOrEqual(36);
    expect(Math.abs(limited - miter)).toBeLessThanOrEqual(3);
    // It draws three globes.
  }, 120_000);

  test('a bevel is cut flat where a round join curves away', async () => {
    // A 30 pixel line: the chord is 15 * sin(45) = 10.6 px above the vertex at both columns,
    // while 8 px to the side a round join has curved down to sqrt(15^2 - 8^2) = 12.7 px.
    const image = await renderLine(RIGHT_ANGLE, {'line-join': 'bevel'}, 30);
    for (const x of [CENTER, CENTER + 8]) {
      expect(jointReach(image, x)).toBeGreaterThanOrEqual(10);
      expect(jointReach(image, x)).toBeLessThanOrEqual(11);
    }
  });
});

test('line-dasharray draws both dash lengths and both gaps in one period', async () => {
  const image = await renderDashedLine([[-56, 0], [56, 0]], {}, 4, [4, 1, 1, 1]);
  const row = Array.from({length: 56}, (_, x) => (isInked(image, CENTER - 56 + x, CENTER) ? '#' : '.'));
  expect(row.join('')).toBe('################....####....'.repeat(2));
});

test('the fade at the end of a round dash multiplies the fade of the stroke', async () => {
  const image = await renderDashedLine(
    [[-40.3, 0.5], [40, 0.5]], {'line-cap': 'round'}, 8, [2, 2]
  );
  // The stroke edge crosses a pixel center on each side of the line. At 1.8px past the
  // first dash, the round cap's own coverage is also about half at that edge: as in MapLibre, the
  // cap is an ellipse, half a pixel wider than the line and not longer.
  const [edge] = [CENTER - 5, CENTER - 4, CENTER + 4, CENTER + 5].filter(y => {
    const red = redAt(image, CENTER - 32, y);
    return red > 110 && red < 145;
  });
  expect(edge).toBeDefined();
  // As in MapLibre: a half of a half.
  const stroke = 255 - redAt(image, CENTER - 32, edge);
  expect(255 - redAt(image, CENTER - 23, edge)).toBeGreaterThan(0.35 * stroke);
  expect(255 - redAt(image, CENTER - 23, edge)).toBeLessThan(0.65 * stroke);
});
