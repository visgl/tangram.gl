// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {Deck, MapView, WebMercatorViewport, _GlobeView as GlobeView} from '@deck.gl/core';
import {afterEach, describe, expect, test} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import type {PlacementShape, PlacementSymbol} from '../src/label-placement';
import {MVTLabelLayer} from '../src/mvt-label-layer';
import type {BackendPaintTestOptions} from './backend-paint-tests';
import {getColorBox} from './covered-box';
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

const PLACES = {
  map: {
    camera: MAP,
    getPoints: (bearing: number) => {
      const viewport = new WebMercatorViewport({...MAP, bearing, width: SIZE, height: SIZE});
      return [45, SIZE / 2, SIZE - 45].map(y => viewport.unproject([SIZE / 2, y]));
    },
    // Half the length of the lines, in degrees.
    reach: 0.03,
    // How far up the symbols are translated: they stay in the view.
    up: 100
  },
  globe: {
    camera: GLOBE,
    // Symbols on the ground nearer to the horizon are too flat to measure.
    getPoints: (bearing: number) =>
      [15, 0, -8].map(angle => (bearing ? [11.25 + angle, 1] : [11.25, 1 + angle])),
    reach: 8,
    up: -100
  }
};
type Place = keyof typeof PLACES;

type SymbolCase = {
  name: string;
  layout: Record<string, unknown>;
  paint?: Record<string, unknown>;
  line?: boolean;
  /** Whether `text-translate` and `icon-translate` move the symbols (see `PLACES`). */
  isTranslated?: boolean;
  /** Whether the symbols keep their size at every depth, with an `icon-offset`. */
  isConstant?: boolean;
  /** 0, or 90 for a view to the east. */
  bearing?: 0 | 90;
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
  },
  {name: 'translated text', layout: TEXT, isTranslated: true},
  {
    name: 'translated text on the ground',
    layout: {...TEXT, 'text-rotation-alignment': 'map'},
    isTranslated: true
  },
  {
    name: 'translated text along a line',
    layout: {...TEXT, 'symbol-placement': 'line-center'},
    line: true,
    isTranslated: true
  },
  {name: 'a translated icon', layout: ICON, isTranslated: true}
];

/** Text that faces the viewer and points to the east of the map. */
const TURNED_TEXT: SymbolCase = {
  name: 'translated text turned with the map',
  layout: {
    'text-field': 'HHHHH',
    'text-size': 16,
    'text-rotation-alignment': 'map',
    'text-pitch-alignment': 'viewport'
  },
  isTranslated: true,
  bearing: 90
};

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

function getStyle(
  {layout, paint, line, isTranslated, bearing = 0}: SymbolCase,
  place: Place
): any {
  const {getPoints, reach, up} = PLACES[place];
  return {
    version: 8,
    sprite: toFixtureUrl('https://sprites/sdf-disc'),
    sources: {
      symbols: {
        type: 'geojson',
        data: {
          type: 'FeatureCollection',
          features: getPoints(bearing).map(([x, y], i) => ({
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
        paint: {
          'text-color': ['get', 'color'],
          'icon-color': ['get', 'color'],
          ...(isTranslated && {'text-translate': [0, -up], 'icon-translate': [0, -up]}),
          ...paint
        }
      }
    ]
  };
}

function width(box: number[]): number {
  return box[2] - box[0];
}

function height(box: number[]): number {
  return box[3] - box[1];
}

/** How far the middle of a box is to the right of that of another box, and how far below it. */
function getOffset(box: number[], other: number[]): [number, number] {
  return [0, 1].map(k => (box[k] + box[k + 2] - other[k] - other[k + 2]) / 2) as [number, number];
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
  /** The width of a symbol at the depth of the center, by place and layout. */
  const centerWidths = new Map<string, number>();

  function removeDeck(): void {
    deck?.finalize();
    deck = null;
    parent?.remove();
    parent = null;
  }
  afterEach(removeDeck);

  /** Draws symbols and waits until all three are drawn the same in two frames. */
  async function draw(symbolCase: SymbolCase, place: Place): Promise<ImageData> {
    const style = getStyle(symbolCase, place);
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
      initialViewState: {...PLACES[place].camera, bearing: symbolCase.bearing ?? 0},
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

  /**
   * How far the middle of a capital letter is below the middle of its line, as a part of its height. The
   * baseline is 10/24 em below the middle of the line, as in MapLibre GL JS, for each font.
   */
  function getLetterOffset(): number {
    const layers: unknown[] = (deck as any).layerManager.getLayers();
    const layer = layers.find(value => value instanceof MVTLabelLayer) as MVTLabelLayer;
    const context = new OffscreenCanvas(1, 1).getContext('2d')!;
    const {fontFamily, fontWeight} = layer.getFont();
    context.font = `${fontWeight} 100px ${fontFamily}`;
    return (100 * 10) / 24 / context.measureText('H').actualBoundingBoxAscent - 0.5;
  }

  /**
   * The distances of the symbols to the camera plane, far, middle and near, moved `up` pixels. `scale` is
   * how much a Web Mercator map enlarges the ground there. It is 1 on a flat map, which has one scale.
   */
  function getAnchors(place: Place, up = 0): {depth: number; scale: number}[] {
    const viewport: any = deck!.getViewports()[0];
    const m = viewport.pixelProjectionMatrix;
    return PLACES[place].getPoints(0).map(([x, y]) => {
      // `*-translate` moves a symbol on a Web Mercator map, also on a globe.
      const north = Math.asinh(Math.tan((y * Math.PI) / 180));
      const latitude = Math.atan(Math.sinh(north + (2 * Math.PI * up) / (512 * 2 ** viewport.zoom)));
      const [px, py, pz] = viewport.projectPosition([x, (latitude * 180) / Math.PI, 0]);
      const depth = m[3] * px + m[7] * py + m[11] * pz + m[15];
      return {depth, scale: place === 'globe' ? 1 / Math.cos(latitude) : 1};
    });
  }

  describe.each(['map', 'globe'] as const)(`${deviceType}: symbols on a pitched %s`, place => {
    test.each(CASES)('$name', async symbolCase => {
      const {layout, isTranslated} = symbolCase;
      const key = JSON.stringify([place, layout]);
      if (isTranslated && !centerWidths.has(key)) {
        const untranslated = await draw({...symbolCase, isTranslated: false}, place);
        centerWidths.set(key, width(getColorBox(untranslated, 1)));
      }
      const frame = await draw(symbolCase, place);
      const [far, middle, near] = COLORS.map((_, k) => getColorBox(frame, k));
      if (!isTranslated) {
        centerWidths.set(key, width(middle));
      }
      const anchors = getAnchors(place);
      const centerDepth = anchors[1].depth;
      const up = isTranslated ? PLACES[place].up : 0;
      const moved = getAnchors(place, up);
      const [farDepth, middleDepth, nearDepth] = moved.map(({depth}) => depth);
      // MapLibre GL JS's `perspective_ratio`.
      const getPerspective = (depth: number) =>
        symbolCase.isConstant ? 1 : 0.5 + (0.5 * centerDepth) / depth;
      const getRatio = (depth: number, k: number) => {
        if (!symbolCase.line) {
          return getPerspective(depth);
        }
        // The distances between glyphs along a line are distances on a Web Mercator map. They change
        // with the depth of the label before `text-translate` moves it. The view then changes them with
        // the depth and, on a globe, the latitude after it.
        const {depth: anchorDepth, scale} = anchors[k];
        return ((centerDepth / depth) * (scale / moved[k].scale)) / getPerspective(anchorDepth);
      };
      expect(farDepth / middleDepth).toBeGreaterThan(1.2);
      expect(nearDepth / middleDepth).toBeLessThan(0.95);
      const ratios = [farDepth, middleDepth, nearDepth].map(getRatio);
      const message = JSON.stringify({far, middle, near, ratios});
      const size = centerWidths.get(key)!;
      [far, middle, near].forEach((box, k) => {
        expect(Math.abs(width(box) - ratios[k] * size), message).toBeLessThan(2);
      });

      if (!symbolCase.isConstant) {
        // Each symbol is drawn in the middle of its own box or circles, and the space around it
        // changes with it.
        const placed = getPlacedBoxes();
        expect(placed).toHaveLength(3);
        const space = (width(placed[1]) - width(middle)) / ratios[1];
        expect(space).toBeGreaterThan(0);
        const letterOffset = 'text-field' in layout ? getLetterOffset() : 0;
        [far, middle, near].forEach((drawn, k) => {
          const boxes = `${message} ${JSON.stringify(placed)}`;
          const depth = [farDepth, middleDepth, nearDepth][k];
          const expected = width(drawn) + getRatio(depth, k) * space;
          const [right, down] = getOffset(drawn, placed[k]);
          expect(Math.abs(right), boxes).toBeLessThan(1);
          expect(Math.abs(down - letterOffset * height(drawn)), boxes).toBeLessThan(2);
          expect(Math.abs(width(placed[k]) - expected), boxes).toBeLessThan(3);
        });
      }
    });

    test(TURNED_TEXT.name, async () => {
      const frame = await draw(TURNED_TEXT, place);
      const placed = getPlacedBoxes();
      expect(placed).toHaveLength(3);
      placed.forEach((box, k) => {
        const drawn = getColorBox(frame, k);
        const boxes = JSON.stringify({drawn, box});
        // The text has the direction of its box: the space around it is narrow on each side.
        for (const space of [width(box) - width(drawn), height(box) - height(drawn)]) {
          expect(space, boxes).toBeGreaterThan(0);
          expect(space, boxes).toBeLessThan(18);
        }
        for (const offset of getOffset(drawn, box)) {
          expect(Math.abs(offset), boxes).toBeLessThan(2);
        }
      });
    });

    test.each(HALO_CASES)('the halo of $name', async symbolCase => {
      const widths: number[][] = [];
      for (const haloWidth of [0, HALO_WIDTH]) {
        const paint = {
          ...HALO_COLOR,
          'text-halo-width': haloWidth,
          'icon-halo-width': haloWidth
        };
        const frame = await draw({...symbolCase, paint}, place);
        widths.push(COLORS.map((_, k) => width(getColorBox(frame, k))));
      }
      const [farDepth, middleDepth, nearDepth] = getAnchors(place).map(({depth}) => depth);
      const isOnGround = symbolCase.layout['text-rotation-alignment'] === 'map';
      // The halo does not change with its symbol: only the view makes one on the ground smaller.
      [farDepth, middleDepth, nearDepth].forEach((depth, k) => {
        const expected = 2 * HALO_WIDTH * (isOnGround ? middleDepth / depth : 1);
        const drawn = widths[1][k] - widths[0][k];
        expect(Math.abs(drawn - expected), JSON.stringify({widths, expected})).toBeLessThan(2);
      });
    });
  });
}
