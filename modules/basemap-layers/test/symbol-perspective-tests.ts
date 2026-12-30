// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {Deck, MapView, WebMercatorViewport, _GlobeView as GlobeView} from '@deck.gl/core';
import {afterEach, describe, expect, test} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import type {PlacementShape, PlacementSymbol} from '../src/label-placement';
import {MVTLabelLayer} from '../src/mvt-label-layer';
import type {BackendPaintTestOptions} from './backend-paint-tests';
import {toFixtureUrl} from './reference-render/fixtures';

/**
 * The tests of the size of symbols by the depth of their anchor, for one GPU backend. The browser
 * suite of this module runs them on WebGL, and the rendering suite on WebGL and WebGPU.
 */

const SIZE = 400;

type Camera = {longitude: number; latitude: number; zoom: number; pitch: number};

/** A symbol far from the camera, one in the middle of the view, and one near the camera. */
const COLORS = ['#ff0000', '#00ff00', '#0000ff'];

// The symbols lie in the middle of a tile's width, so that each line gets one label.
const MAP: Camera = {longitude: 9.9756, latitude: 40, zoom: 12, pitch: 60};
const GLOBE: Camera = {longitude: 11.25, latitude: 1, zoom: 3, pitch: 50};

const mapViewport = new WebMercatorViewport({...MAP, width: SIZE, height: SIZE});
const PLACES = {
  map: {
    camera: MAP,
    points: [45, SIZE / 2, SIZE - 45].map(y => mapViewport.unproject([SIZE / 2, y])),
    // Half the length of the lines, in degrees.
    reach: 0.03
  },
  globe: {
    camera: GLOBE,
    points: [
      [11.25, 30],
      [11.25, 1],
      [11.25, -7]
    ],
    reach: 8
  }
};
type Place = keyof typeof PLACES;

type SymbolCase = {
  name: string;
  layout: Record<string, unknown>;
  paint?: Record<string, unknown>;
  line?: boolean;
  /** Whether the symbols keep their size at every depth, with an `icon-offset`. */
  isConstant?: boolean;
};

const TEXT = {'text-field': 'HHHHHH', 'text-size': 24};
const ICON = {'icon-image': 'disc', 'icon-size': 2};
const CASES: SymbolCase[] = [
  {name: 'text', layout: TEXT},
  {name: 'text on the ground', layout: {...TEXT, 'text-rotation-alignment': 'map'}},
  {name: 'text along a line', layout: {...TEXT, 'symbol-placement': 'line-center'}, line: true},
  {name: 'an icon', layout: ICON},
  {name: 'an icon on the ground', layout: {...ICON, 'icon-rotation-alignment': 'map'}},
  {
    name: 'text of a layer with an icon-offset',
    layout: {...TEXT, 'icon-offset': [1, 0]},
    isConstant: true
  }
];

/** Symbols with a halo of `HALO_WIDTH` pixels, in the color of the symbol. */
const HALO_CASES: SymbolCase[] = [
  {name: 'text', layout: {'text-field': 'HH', 'text-size': 48}},
  {
    name: 'text on the ground',
    layout: {'text-field': 'HH', 'text-size': 48, 'text-rotation-alignment': 'map'}
  },
  {name: 'an icon', layout: {...ICON, 'icon-size': 3}}
];
const HALO_WIDTH = 8;
const HALO_COLOR = {'text-halo-color': ['get', 'color'], 'icon-halo-color': ['get', 'color']};

function getStyle({layout, paint, line}: SymbolCase, place: Place): any {
  const {points, reach} = PLACES[place];
  return {
    version: 8,
    sprite: toFixtureUrl('https://sprites/sdf-disc'),
    sources: {
      symbols: {
        type: 'geojson',
        data: {
          type: 'FeatureCollection',
          features: points.map(([x, y], i) => ({
            type: 'Feature',
            properties: {color: COLORS[i]},
            geometry: line
              ? {
                  type: 'LineString',
                  coordinates: [
                    [x - reach, y],
                    [x + reach, y]
                  ]
                }
              : {type: 'Point', coordinates: [x, y]}
          }))
        }
      }
    },
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#000000'}},
      {
        id: 'symbols',
        type: 'symbol',
        source: 'symbols',
        layout: {'text-allow-overlap': true, 'icon-allow-overlap': true, ...layout},
        paint: {'text-color': ['get', 'color'], 'icon-color': ['get', 'color'], ...paint}
      }
    ]
  };
}

/** The box around the pixels in one of `COLORS`, or null. */
function getColorBox({data, width}: ImageData, colorIndex: number): number[] | null {
  const box = [Infinity, Infinity, -Infinity, -Infinity];
  for (let i = 0; i < data.length; i += 4) {
    if ([0, 1, 2].every(k => (k === colorIndex ? data[i + k] > 100 : data[i + k] < 60))) {
      const x = (i / 4) % width;
      const y = Math.floor(i / 4 / width);
      box[0] = Math.min(box[0], x);
      box[1] = Math.min(box[1], y);
      box[2] = Math.max(box[2], x + 1);
      box[3] = Math.max(box[3], y + 1);
    }
  }
  return Number.isFinite(box[0]) ? box : null;
}

function width(box: number[]): number {
  return box[2] - box[0];
}

/** The box around a placement shape, on the screen. */
function getShapeBox({box, circles = []}: PlacementShape): number[] {
  const bounds = box?.slice() ?? [Infinity, Infinity, -Infinity, -Infinity];
  for (let i = 0; i < circles.length; i += 3) {
    const [x, y, radius] = circles.slice(i, i + 3);
    bounds[0] = Math.min(bounds[0], x - radius);
    bounds[1] = Math.min(bounds[1], y - radius);
    bounds[2] = Math.max(bounds[2], x + radius);
    bounds[3] = Math.max(bounds[3], y + radius);
  }
  // Placement adds a margin around the view.
  return bounds.map(value => value - 100);
}

/** Registers the symbol perspective tests for one GPU backend. */
export function defineSymbolPerspectiveTests({
  deviceType,
  adapters,
  saveFrame
}: BackendPaintTestOptions): void {
  let deck: Deck<any> | null = null;
  let parent: HTMLDivElement | null = null;
  let savedFrames = 0;

  function removeDeck(): void {
    deck?.finalize();
    deck = null;
    parent?.remove();
    parent = null;
  }
  afterEach(removeDeck);

  /** Draws a style and waits until all three symbols are drawn the same in two frames. */
  async function draw(style: any, place: Place): Promise<ImageData> {
    removeDeck();
    parent = document.createElement('div');
    document.body.append(parent);
    let frame: ImageData | null = null;
    const errors: Error[] = [];
    deck = new Deck({
      parent,
      width: SIZE,
      height: SIZE,
      useDevicePixels: false,
      deviceProps: {type: deviceType, adapters},
      onDeviceInitialized: device => expect(device.type).toBe(deviceType),
      views: place === 'globe' ? new GlobeView({resolution: 5}) : new MapView(),
      initialViewState: PLACES[place].camera,
      layers: [new BasemapLayer({id: 'basemap', mode: place, style, labelPlacementInterval: 0})],
      onError: error => {
        errors.push(error);
      },
      onAfterRender: () => {
        const canvas = document.createElement('canvas');
        canvas.width = SIZE;
        canvas.height = SIZE;
        const context = canvas.getContext('2d')!;
        context.drawImage(deck!.getCanvas()!, 0, 0);
        frame = context.getImageData(0, 0, SIZE, SIZE);
      }
    });
    let last = '';
    for (let i = 0; i < 200; i++) {
      await new Promise(resolve => setTimeout(resolve, 50));
      expect(errors).toEqual([]);
      if ((deck as any).layerManager) {
        deck.redraw('read');
      }
      const current: ImageData | null = frame;
      const boxes = JSON.stringify(COLORS.map((_, k) => current && getColorBox(current, k)));
      if (current && !boxes.includes('null') && boxes === last) {
        await saveFrame?.(
          `symbol-perspective-${place}-${savedFrames++}`,
          (deck.getCanvas() as HTMLCanvasElement).toDataURL()
        );
        return current;
      }
      last = boxes;
    }
    throw new Error(`Not all symbols are drawn: ${last}`);
  }

  /**
   * The boxes in which the symbols are placed, far, middle and near. A point in the buffer of a
   * neighbouring tile of a globe has the same box again.
   */
  function getPlacedBoxes(): number[][] {
    const boxes = new Map<string, number[]>();
    const viewport = deck!.getViewports()[0];
    for (const layer of (deck as any).layerManager.getLayers()) {
      if (layer instanceof MVTLabelLayer && layer.isDrawnIn(viewport)) {
        const symbols: PlacementSymbol[] = [];
        layer.getPlacementSymbols(viewport, 0, symbols);
        for (const {text, icon} of symbols) {
          const box = getShapeBox((text ?? icon)!);
          boxes.set(box.map(Math.round).join(), box);
        }
      }
    }
    return [...boxes.values()].sort((a, b) => a[1] - b[1]);
  }

  /** The distances of the symbols to the camera plane, far, middle and near. */
  function getDepths(place: Place): number[] {
    const viewport: any = deck!.getViewports()[0];
    const m = viewport.pixelProjectionMatrix;
    return PLACES[place].points.map(([x, y]) => {
      const point = viewport.projectPosition([x, y, 0]);
      return m[3] * point[0] + m[7] * point[1] + m[11] * point[2] + m[15];
    });
  }

  describe.each(['map', 'globe'] as const)(`${deviceType}: symbols on a pitched %s`, place => {
    test.each(CASES)('$name', async symbolCase => {
      const frame = await draw(getStyle(symbolCase, place), place);
      const [far, middle, near] = COLORS.map((_, k) => getColorBox(frame, k)!);
      const [farDepth, middleDepth, nearDepth] = getDepths(place);
      // MapLibre GL JS's `perspective_ratio`.
      const getRatio = (depth: number) => {
        const perspective = symbolCase.isConstant ? 1 : 0.5 + (0.5 * middleDepth) / depth;
        // The distances between glyphs along a line change by this on a map, where they lie on it.
        return symbolCase.line && place === 'map' ? 2 - 1 / perspective : perspective;
      };
      expect(farDepth / middleDepth).toBeGreaterThan(1.2);
      expect(nearDepth / middleDepth).toBeLessThan(0.95);
      const message = JSON.stringify({far, middle, near, ratios: [farDepth, nearDepth].map(getRatio)});
      expect(Math.abs(width(far) - getRatio(farDepth) * width(middle)), message).toBeLessThan(2.5);
      expect(Math.abs(width(near) - getRatio(nearDepth) * width(middle)), message).toBeLessThan(2.5);

      if (!symbolCase.isConstant) {
        // Each symbol is drawn in the middle of its own box or circles, and the space around it
        // changes with it.
        const placed = getPlacedBoxes();
        expect(placed).toHaveLength(3);
        const space = width(placed[1]) - width(middle);
        expect(space).toBeGreaterThan(0);
        [far, middle, near].forEach((drawn, k) => {
          const boxes = `${message} ${JSON.stringify(placed)}`;
          const depth = [farDepth, middleDepth, nearDepth][k];
          const expected = width(drawn) + getRatio(depth) * space;
          expect(Math.abs(drawn[0] + drawn[2] - placed[k][0] - placed[k][2]), boxes).toBeLessThan(4);
          expect(Math.abs(width(placed[k]) - expected), boxes).toBeLessThan(3.5);
        });
      }
    });

    test.each(HALO_CASES)('the halo of $name', async symbolCase => {
      const widths: number[][] = [];
      for (const haloWidth of [0, HALO_WIDTH]) {
        const paint = {
          ...HALO_COLOR,
          'text-halo-width': haloWidth,
          'icon-halo-width': haloWidth
        };
        const frame = await draw(getStyle({...symbolCase, paint}, place), place);
        widths.push(COLORS.map((_, k) => width(getColorBox(frame, k)!)));
      }
      const [farDepth, middleDepth, nearDepth] = getDepths(place);
      const isOnGround = place === 'map' && symbolCase.layout['text-rotation-alignment'] === 'map';
      // The halo does not change with its symbol: only the view makes one on the map smaller.
      [farDepth, middleDepth, nearDepth].forEach((depth, k) => {
        const expected = 2 * HALO_WIDTH * (isOnGround ? middleDepth / depth : 1);
        const drawn = widths[1][k] - widths[0][k];
        expect(Math.abs(drawn - expected), JSON.stringify({widths, expected})).toBeLessThan(2.5);
      });
    });
  });
}
