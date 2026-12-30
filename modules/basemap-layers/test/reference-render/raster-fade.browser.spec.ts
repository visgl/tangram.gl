// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * The tiles of a `raster` layer change into each other as in MapLibre GL JS, and the image of an
 * `image` source fades in as there.
 *
 * Both renderers draw the same steps: the view changes, or tiles arrive. Their clocks stand still at
 * the times of the frames. Each tile has one color, so the color of a point shows which tiles it
 * mixes, and how much of each. A point is in the middle of each tile of the last zoom level.
 */

import {MapView} from '@deck.gl/core';
import {webgl2Adapter} from '@luma.gl/core/webgl';
import * as maplibregl from 'maplibre-gl';
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import {afterEach, expect, test, vi} from 'vitest';
import {
  FADE_DURATION,
  getImageStyle,
  getRasterStyle,
  type GetStyle,
  RasterFadeDeck,
  RasterTileService,
  TILE_SIZE,
  wait
} from '../raster-fade-fixtures';

maplibregl.setWorkerUrl(maplibreWorkerUrl);

const SIZE = 512;
/** The most that a channel of a color differs from MapLibre. */
const TOLERANCE = 2;

type ViewState = {longitude: number; latitude: number; zoom: number};

/** A map of one renderer. */
type FadeMap = {
  readonly service: RasterTileService;
  setView: (viewState: ViewState) => void;
  /** Gives an `image` source the image of a tile. */
  setImage: (tile: string) => void;
  drawFrame: (time: number) => Promise<ImageData>;
  finalize: () => void;
};

/** A change of the map, and the times of the frames after it, in milliseconds. */
type Step = {
  view?: ViewState;
  /** The new image of an `image` source. */
  image?: string;
  /** The tiles that arrive from now on. */
  available?: (key: string) => boolean;
  frames: number[];
};

type Scenario = {
  view: ViewState;
  /** Default: `getRasterStyle`. */
  getStyle?: GetStyle;
  paint?: Record<string, unknown>;
  steps: Step[];
};

function createDeck({view: viewState, getStyle, paint}: Scenario): FadeMap {
  const deck = new RasterFadeDeck({
    deviceType: 'webgl',
    adapters: [webgl2Adapter],
    size: SIZE,
    view: new MapView({id: 'view', repeat: false}),
    viewState,
    getStyle,
    paint
  });
  return Object.assign(deck, {setImage: (tile: string) => deck.setStyle(getImageStyle(CENTER, tile))});
}

let protocolCount = 0;

function createMapLibre({view, getStyle = getRasterStyle, paint}: Scenario): FadeMap {
  const {longitude, latitude, zoom} = view;
  const service = new RasterTileService();
  const protocol = `raster-fade-${protocolCount++}`;
  maplibregl.addProtocol(protocol, async ({url}) => {
    const canvas = await service.load(url);
    const png = await new Promise<Blob | null>(resolve => {
      canvas.toBlob(resolve, 'image/png');
    });
    return {data: await png!.arrayBuffer()};
  });
  let time = 0;
  let calls = 0;
  // The clock moves a little at each call: MapLibre ends the fade of a tile that it drew at the time
  // when the tile loaded.
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => time + 1e-4 * calls++);
  const container = document.createElement('div');
  container.style.cssText = `position: absolute; left: 0; top: 0; width: ${SIZE}px; height: ${SIZE}px;`;
  document.body.append(container);
  const map = new maplibregl.Map({
    container,
    style: getStyle(`${protocol}://{z}/{x}/{y}`, paint),
    center: [longitude, latitude],
    zoom,
    pixelRatio: 1,
    interactive: false,
    attributionControl: false,
    canvasContextAttributes: {preserveDrawingBuffer: true}
  });
  /** Whether the tiles of the view that arrive, or the image, are loaded. */
  const isSettled = () => {
    const tileManager = (map as any).style?.tileManagers.imagery;
    if (tileManager?.getSource().type === 'image') {
      return service.hasWaitingRequest() || tileManager.loaded();
    }
    const tiles: any[] = tileManager?._inViewTiles.getAllTiles() ?? [];
    return (
      tiles.length > 0 &&
      tiles.every(tile => {
        const {z, x, y} = tile.tileID.canonical;
        return tile.hasData() || service.isHeld(z, x, y);
      })
    );
  };
  return {
    service,
    setView: next => {
      map.jumpTo({center: [next.longitude, next.latitude], zoom: next.zoom});
    },
    setImage: tile => {
      map.getSource<maplibregl.ImageSource>('imagery')!.updateImage({url: `${protocol}://${tile}`});
    },
    drawFrame: async nextTime => {
      time = nextTime;
      const start = Date.now();
      // A frame selects the tiles of the view, so this tests before the last frame and after it.
      for (let settledFrames = 0; settledFrames < 2; ) {
        map.redraw();
        settledFrames = isSettled() ? settledFrames + 1 : 0;
        if (Date.now() - start > 60_000) {
          throw new Error('The tiles did not load');
        }
        await wait(20);
      }
      const copy = document.createElement('canvas');
      copy.width = copy.height = SIZE;
      const context = copy.getContext('2d')!;
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, SIZE, SIZE);
      context.drawImage(map.getCanvas(), 0, 0);
      return context.getImageData(0, 0, SIZE, SIZE);
    },
    finalize: () => {
      map.remove();
      container.remove();
      maplibregl.removeProtocol(protocol);
      clock.mockRestore();
    }
  };
}

let map: FadeMap | null = null;

afterEach(() => {
  map?.finalize();
  map = null;
});

/** Draws the steps, and returns the colors of 4 by 4 points for each frame. */
async function getColors(createdMap: FadeMap, steps: Step[]): Promise<Record<string, number[][]>> {
  map = createdMap;
  const colors: Record<string, number[][]> = {};
  for (const [index, {view, image, available, frames}] of steps.entries()) {
    if (available) map.service.setAvailable(available);
    if (view) map.setView(view);
    if (image) map.setImage(image);
    for (const time of frames) {
      const {data} = await map.drawFrame(1000 * (index + 1) + time);
      colors[`step ${index}, ${time} ms`] = Array.from({length: 16}, (_, point) => {
        const x = TILE_SIZE * (0.5 + (point % 4));
        const y = TILE_SIZE * (0.5 + Math.floor(point / 4));
        return [...data.slice((y * SIZE + x) * 4, (y * SIZE + x) * 4 + 3)];
      });
    }
  }
  map.finalize();
  map = null;
  return colors;
}

const NONE = () => false;
const ALL = () => true;
/** All tiles without 5/16/16, in the middle of the view at zoom 3. */
const NOT_ONE = (key: string) => key !== '5/16/16';
/** The times of the frames of a fade. The last frame is after its end. */
const FADE = [0, FADE_DURATION / 4, FADE_DURATION / 2, FADE_DURATION + 1];
const LOADED = [0, FADE_DURATION + 1];

// A view at zoom 3 shows the tiles 14 to 18 of zoom level 5 from west to east. The view is not at the
// edge of a tile, where the two renderers can select different tiles.
const CENTER = [3, 3];
const getView = (zoom: number, longitude = CENTER[0]): ViewState => ({
  longitude,
  latitude: CENTER[1],
  zoom
});

const ZOOM_IN: Scenario = {
  view: getView(2),
  steps: [
    {frames: LOADED},
    {view: getView(3), available: NOT_ONE, frames: FADE},
    {available: ALL, frames: FADE}
  ]
};
const ZOOM_OUT: Scenario = {
  view: getView(3),
  steps: [
    {frames: LOADED},
    {view: getView(2), available: NONE, frames: [0]},
    {available: ALL, frames: FADE}
  ]
};
/** An image that loads, and one that replaces it. */
const IMAGE: Scenario = {
  view: getView(3),
  getStyle: getImageStyle(CENTER),
  steps: [
    {available: NONE, frames: [0]},
    {available: ALL, frames: FADE},
    {image: '1/0/0', frames: FADE}
  ]
};
const TRANSLUCENT = {'raster-opacity': 0.5};
const AT_ONCE = {'raster-fade-duration': 0};

const SCENARIOS: Record<string, Scenario> = {
  'tiles that load in an empty view': {
    view: getView(3),
    steps: [
      {available: NONE, frames: [0]},
      {available: NOT_ONE, frames: FADE},
      {available: ALL, frames: FADE}
    ]
  },
  'tiles that a pan brings in, and brings back': {
    view: getView(3),
    steps: [
      {frames: LOADED},
      {view: getView(3, 14.25), available: NONE, frames: [0]},
      {available: ALL, frames: FADE},
      {view: getView(3), frames: FADE}
    ]
  },
  'a zoom in, with one late tile': ZOOM_IN,
  'a zoom out': ZOOM_OUT,
  'a zoom out by two levels': {...ZOOM_OUT, view: getView(4)},
  'a zoom out, in and out between loaded tiles': {
    view: getView(3),
    steps: [
      {frames: LOADED},
      {view: getView(2), frames: LOADED},
      {view: getView(3), frames: FADE},
      {view: getView(2), frames: FADE}
    ]
  },
  'a zoom in of a translucent layer': {...ZOOM_IN, paint: TRANSLUCENT},
  'a zoom out of a translucent layer': {...ZOOM_OUT, paint: TRANSLUCENT},
  'a zoom in without a fade': {...ZOOM_IN, paint: AT_ONCE},
  'a zoom out without a fade': {...ZOOM_OUT, paint: AT_ONCE},
  'the image of an image source': IMAGE,
  'a translucent image with a color adjustment': {
    ...IMAGE,
    paint: {...TRANSLUCENT, 'raster-saturation': -0.5}
  },
  'an image without a fade': {...IMAGE, paint: AT_ONCE}
};

test.each(Object.entries(SCENARIOS))('%s', async (_, scenario) => {
  const expected = await getColors(createMapLibre(scenario), scenario.steps);
  const actual = await getColors(createDeck(scenario), scenario.steps);
  for (const [frame, colors] of Object.entries(expected)) {
    const differences = colors.flatMap((color, point) => {
      const own = actual[frame][point];
      const difference = Math.max(...color.map((value, channel) => Math.abs(value - own[channel])));
      return difference > TOLERANCE ? [`point ${point}: ${own}, and not ${color}`] : [];
    });
    expect.soft(differences, frame).toEqual([]);
  }
}, 120_000);
