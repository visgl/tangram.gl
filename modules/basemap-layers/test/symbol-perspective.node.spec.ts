// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {
  FirstPersonViewport,
  OrthographicViewport,
  WebMercatorViewport,
  _GlobeViewport as GlobeViewport
} from '@deck.gl/core';
import {describe, expect, test, vi} from 'vitest';
import {GridIndex} from '../src/grid-index.ts';
import {
  ICON_VISIBLE,
  PLACEMENT_VIEWPORT_PADDING,
  placeSymbol,
  TEXT_VISIBLE,
  type PlacementSymbol
} from '../src/label-placement.ts';
import {LabelTextLayer} from '../src/label-text-layer.ts';
import {MVTLabelLayer} from '../src/mvt-label-layer.ts';
import {getSpriteIconMapping} from '../src/sprite.ts';
import {DATA_PAINT_UNIFORMS} from '../src/symbol-paint.ts';
import {
  getLinePerspective,
  getPlanePerspective,
  getScreenPerspective,
  getSymbolReferenceDepth,
  SymbolPerspectiveExtension
} from '../src/symbol-perspective-extension.ts';

const SIZE = {width: 400, height: 400};
const CAMERA = {...SIZE, longitude: 0, latitude: 0, zoom: 14};
const pitched = (pitch: number, props = {}) => new WebMercatorViewport({...CAMERA, pitch, ...props});

/** The clip-space w of a longitude and latitude. */
function getDepth(viewport: any, position: number[]): number {
  const [x, y, z] = viewport.projectPosition([...position, 0]);
  const m = viewport.pixelProjectionMatrix;
  return m[3] * x + m[7] * y + m[11] * z + m[15];
}

describe('getSymbolReferenceDepth', () => {
  test('is the depth of the middle of a map and of a globe', () => {
    for (const viewport of [
      pitched(0),
      pitched(60),
      new WebMercatorViewport({...CAMERA, pitch: 60, fovy: 20}),
      new GlobeViewport({...SIZE, longitude: 0, latitude: 0, zoom: 3})
    ]) {
      expect(getSymbolReferenceDepth(viewport)).toBeCloseTo(getDepth(viewport, [0, 0]), 5);
    }
  });

  test('leaves the size of symbols as it is without perspective', () => {
    const viewport = new OrthographicViewport({...SIZE, target: [0, 0], zoom: 0});
    expect(getScreenPerspective(getSymbolReferenceDepth(viewport), 1)).toBe(1);
    // A viewport without matrices, as in a unit test.
    expect(getSymbolReferenceDepth({zoom: 3})).toBe(0);
    expect(getScreenPerspective(0, 1)).toBe(1);
  });
});

test("the sizes are MapLibre GL JS's perspective ratios", () => {
  expect(getScreenPerspective(2, 4)).toBe(0.75);
  expect(getScreenPerspective(2, 1)).toBe(1.5);
  // Near the camera, a symbol grows to four times its size. The distances along a line have no limit.
  expect(getScreenPerspective(2, 0.1)).toBe(4);
  expect(getLinePerspective(2, 0.1)).toBe(10.5);
  expect(getScreenPerspective(2, 0.01)).toBe(4);
  expect(getPlanePerspective(2, 4)).toBe(1.5);
  expect(getPlanePerspective(2, 1)).toBe(0.75);
  expect(getPlanePerspective(2, 100)).toBe(4);
  // Drawn flat on the map, a symbol has the same width on the screen as one that faces the viewer.
  expect((getPlanePerspective(2, 5) * 2) / 5).toBeCloseTo(getScreenPerspective(2, 5));
});

test('the extension draws symbols in a map view and in a first-person view', () => {
  const camera = {width: 400, height: 200, longitude: 0, latitude: 0};
  const getUniforms = (viewport: any, billboard: boolean, isConstant = false, props = {}) => {
    const layer = new LabelTextLayer({id: 'text', billboard, ...props});
    const setUniforms = vi.spyOn(layer, 'setShaderModuleProps').mockImplementation(() => {});
    layer.context = {...layer.context, viewport};
    const extension = new SymbolPerspectiveExtension({isConstant});
    extension.draw.call(layer, {}, extension);
    return (setUniforms.mock.lastCall![0] as any).symbolPerspective;
  };
  const firstPerson = new FirstPersonViewport({...camera, position: [0, 0, 100], pitch: 30});
  const size = {zoomScale: 1, zoomFactor: 0, ...DATA_PAINT_UNIFORMS};
  const uniforms = {referenceDepth: expect.closeTo(200), isFlat: 0, isConstant: 0, ...size};
  expect(getUniforms(firstPerson, true)).toEqual(uniforms);
  expect(getUniforms(firstPerson, true, true)).toEqual(uniforms);
  // Flat symbols keep the perspective of the map in a first-person view.
  expect(getUniforms(firstPerson, false)).toEqual({
    referenceDepth: 0,
    isFlat: 1,
    isConstant: 0,
    ...size
  });
  const map = new WebMercatorViewport({...camera, zoom: 14, pitch: 60});
  expect(getUniforms(map, true)).toEqual({referenceDepth: 1.5, isFlat: 0, isConstant: 0, ...size});
  expect(getUniforms(map, false, true)).toEqual({
    referenceDepth: 1.5,
    isFlat: 1,
    isConstant: 1,
    ...size
  });
  // The size and the paint at the zoom of the view.
  const symbolSize = {getZoomScale: (zoom: number) => ({scale: zoom / 20, factor: 0.25})};
  const symbolPaint = {
    getUniforms: (zoom: number) => ({...DATA_PAINT_UNIFORMS, opacity: zoom / 28})
  };
  expect(getUniforms(map, true, false, {symbolSize, symbolPaint})).toEqual({
    referenceDepth: 1.5,
    isFlat: 0,
    isConstant: 0,
    ...size,
    zoomScale: 0.7,
    zoomFactor: 0.25,
    opacity: 0.5
  });
});

const ATLAS = {
  id: 'default',
  image: 'https://example.com/sprite.png',
  mapping: getSpriteIconMapping({square: {x: 0, y: 0, width: 20, height: 20}})
};

/** A label layer with a symbol at each position, or along a line east and west of it. */
function createLayer(
  layout: Record<string, unknown>,
  positions: number[][],
  viewport: any,
  props: Record<string, unknown> = {}
): any {
  const layer: any = new MVTLabelLayer({
    id: 'labels',
    config: {labels: true},
    styleLayer: {layout, paint: {}},
    zoom: 14,
    spriteAtlases: [ATLAS],
    tiles: [],
    ...props
  } as any);
  layer.state = {
    labelData: positions.map((position, index) => ({
      position,
      angle: 0,
      // A straight line from west to east, 400 pixels long at zoom 14.
      line: {points: [0, 0, 400, 0], segment: 0, t: 0.5, zoom: 14},
      __source: {object: {geometry: {type: 'Point', coordinates: position}, properties: {}}, index}
    }))
  };
  layer.context = {viewport, device: {type: 'webgl'}} as any;
  layer.internalState = {subLayers: []} as any;
  layer.projectPosition = (position: number[], {viewport: view}: any) => view.projectPosition(position);
  return layer;
}

function getSymbols(layer: any, viewport: any): PlacementSymbol[] {
  const symbols: PlacementSymbol[] = [];
  layer.getPlacementSymbols(viewport, 0, symbols);
  return symbols;
}

const width = ([left, , right]: number[]) => right - left;
const height = ([, top, , bottom]: number[]) => bottom - top;

describe('placement on a pitched map', () => {
  const viewport = pitched(60);
  const positions = [60, 200, 360].map(y => viewport.unproject([200, y]).slice(0, 2));
  const ratios = positions.map(position => 0.5 + (0.5 * 1.5) / getDepth(viewport, position));
  const flat = pitched(0);

  test('the anchors are far, in the middle and near', () => {
    expect(ratios[0]).toBeLessThan(0.85);
    expect(ratios[1]).toBeCloseTo(1, 5);
    expect(ratios[2]).toBeGreaterThan(1.15);
  });

  test.each([
    ['text', {'text-field': 'Road', 'text-padding': 7}, 'text'],
    ['an icon', {'icon-image': 'square', 'icon-padding': 5}, 'icon'],
    ['an icon with an offset', {'icon-image': 'square', 'icon-offset': [10, 0]}, 'icon']
  ] as const)('the box of %s, with its padding, has the size of MapLibre', (_, layout, part) => {
    const [size] = getSymbols(createLayer(layout, [[0, 0]], flat), flat).map(s => s[part]!.box!);
    const boxes = getSymbols(createLayer(layout, positions, viewport), viewport).map(
      symbol => symbol[part]!.box!
    );
    boxes.forEach((box, i) => {
      expect(width(box)).toBeCloseTo(ratios[i] * width(size), 3);
      expect(height(box)).toBeCloseTo(ratios[i] * height(size), 3);
    });
  });

  test('the box of an icon on the ground is around its corners on the screen', () => {
    const layout = {'icon-image': 'square', 'icon-rotation-alignment': 'map'};
    const [size] = getSymbols(createLayer(layout, [[0, 0]], flat), flat).map(s => s.icon!.box!);
    const boxes = getSymbols(createLayer(layout, positions, viewport), viewport).map(
      symbol => symbol.icon!.box!
    );
    boxes.forEach((box, i) => {
      // In the map plane, half of the perspective: the view draws the other half.
      const scale = 0.5 + (0.5 * getDepth(viewport, positions[i])) / 1.5;
      const reach = (0.5 * scale * width(size)) / viewport.scale;
      const [x, y] = viewport.projectPosition([...positions[i], 0]);
      const corners = [[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([dx, dy]) =>
        viewport.project(viewport.unprojectPosition([x + dx * reach, y + dy * reach, 0]))
      );
      const [xs, ys] = [0, 1].map(k => corners.map(corner => corner[k]));
      expect(width(box)).toBeCloseTo(Math.max(...xs) - Math.min(...xs), 3);
      expect(height(box)).toBeCloseTo(Math.max(...ys) - Math.min(...ys), 3);
      expect(height(box)).toBeLessThan(0.8 * width(box));
    });
  });

  test('the circles of text along a line are not foreshortened, and reach as far as its glyphs', () => {
    const layout = {'text-field': 'Main Street', 'symbol-placement': 'line', 'text-padding': 3};
    const getCircles = (at: number[][], view: any) =>
      getSymbols(createLayer(layout, at, view), view).map(symbol => symbol.text!.circles!);
    const [size] = getCircles([[0, 0]], flat);
    const reach = (circles: number[]) => circles.at(-3)! - circles[0];
    getCircles(positions, viewport).forEach((circles, i) => {
      // MapLibre GL JS does not change the padding of circles with the depth.
      expect(circles[2]).toBeCloseTo((size[2] - 3) * ratios[i] + 3, 3);
      // The ends of the path are moved in by a quarter of the radius. In the map plane, the path
      // is `1 / ratio` as long, and the view then draws it at `2 * ratio - 1` of that.
      const ends = (values: number[]) => reach(values) + 0.5 * values[2];
      expect(ends(circles)).toBeCloseTo((2 - 1 / ratios[i]) * ends(size), 1);
    });
  });

  test.each<[string, Record<string, unknown>]>([
    ['text', {'text-field': 'Road'}],
    ['text on the ground', {'text-field': 'Road', 'text-rotation-alignment': 'map'}],
    [
      'text turned with the map',
      {
        'text-field': 'Road',
        'text-rotation-alignment': 'map',
        'text-pitch-alignment': 'viewport'
      }
    ],
    ['an icon', {'icon-image': 'square'}],
    ['an icon on the ground', {'icon-image': 'square', 'icon-rotation-alignment': 'map'}]
  ])('the box of translated %s is that of a symbol there', (_, layout) => {
    const translate = [30, -80];
    const paint = {'text-translate': translate, 'icon-translate': translate};
    const turned = pitched(60, {bearing: 40});
    const positions = [60, 200, 360].map(y => turned.unproject([200, y]).slice(0, 2));
    const moved = positions.map(position => {
      const [x, y] = turned.projectPosition([...position, 0]);
      const {scale} = turned;
      return turned.unprojectPosition([x + translate[0] / scale, y - translate[1] / scale, 0]);
    });
    const getShapes = (layer: any) =>
      getSymbols(layer, turned).map(({text, icon}) => {
        const {box} = (text ?? icon)!;
        return box!.map(value => expect.closeTo(value, 2));
      });
    const translated = createLayer(layout, positions, turned, {styleLayer: {layout, paint}});
    expect(getSymbols(translated, turned)).toHaveLength(3);
    expect(getSymbols(translated, turned).map(({text, icon}) => (text ?? icon)!)).toEqual(
      getShapes(createLayer(layout, moved, turned)).map(box => expect.objectContaining({box}))
    );
  });

  test.each([
    ['on the ground', 'map'],
    ['that faces the viewer', 'viewport']
  ])('text along a line %s keeps its size when it is moved', (_, alignment) => {
    // MapLibre GL JS places it with the depth that it has before `text-translate`.
    const layout = {
      'text-field': 'Main Street',
      'symbol-placement': 'line',
      'text-pitch-alignment': alignment
    };
    const getCircles = (styleLayer: object) =>
      getSymbols(createLayer(layout, [positions[0]], viewport, {styleLayer}), viewport)[0].text!
        .circles!;
    const circles = getCircles({layout});
    const moved = getCircles({layout, paint: {'text-translate': [0, 300]}});
    const depths = [circles, moved].map(([x, y]) => {
      const pixel = [x - PLACEMENT_VIEWPORT_PADDING, y - PLACEMENT_VIEWPORT_PADDING];
      return getDepth(viewport, viewport.unproject(pixel).slice(0, 2));
    });
    expect(depths[0] / depths[1]).toBeGreaterThan(1.2);
    expect(moved[2]).toBeCloseTo(circles[2], 5);
    // The ends of the path are moved in by a quarter of the radius.
    const [length, movedLength] = [circles, moved].map(
      values => values.at(-3)! - values[0] + 0.5 * values[2]
    );
    // The view makes the distances on the ground longer nearer to the camera.
    const scale = alignment === 'map' ? depths[0] / depths[1] : 1;
    expect(movedLength / length).toBeCloseTo(scale, 2);
  });

  test('text that faces the viewer has no circles where it is moved behind the camera', () => {
    const layout = {
      'text-field': 'Main Street',
      'symbol-placement': 'line-center',
      'text-pitch-alignment': 'viewport'
    };
    const view = pitched(60, {height: 100});
    const styleLayer = {layout, paint: {'text-translate': [0, 5000]}};
    const [symbol] = getSymbols(createLayer(layout, [[0, 0]], view, {styleLayer}), view);
    expect(symbol.text!.circles).toEqual([]);
  });

  test('text along a line has circles in the view only', () => {
    const layout = {'text-field': 'Main Street', 'symbol-placement': 'line-center'};
    const view = pitched(30, {height: 100});
    const getCircles = (y: number) => {
      const styleLayer = {layout, paint: {'text-translate': [0, y]}};
      return getSymbols(createLayer(layout, [[0, 0]], view, {styleLayer}), view)[0].text!.circles!;
    };
    // The camera is above the ground 300 pixels south of the middle of this view.
    expect(getCircles(0).length).toBeGreaterThan(0);
    expect(getCircles(299.999).length).toBeLessThan(300);
    expect(getCircles(300.001)).toEqual([]);
  });

  test('a symbol near the horizon is not placed, unless it may overlap', () => {
    const steep = pitched(80);
    const horizon = [0, 0.4];
    expect(0.5 + 0.75 / getDepth(steep, horizon)).toBeLessThan(0.6);
    const layout = {'text-field': 'Road', 'icon-image': 'square'};
    for (const [overlap, visible] of [
      [false, 0],
      [true, TEXT_VISIBLE | ICON_VISIBLE]
    ] as const) {
      const layer = createLayer(
        {...layout, 'text-allow-overlap': overlap, 'icon-allow-overlap': overlap},
        [horizon],
        steep
      );
      const symbols: PlacementSymbol[] = [];
      const rules = layer.getPlacementSymbols(steep, 0, symbols);
      const grid = new GridIndex(600, 600, 25);
      expect(placeSymbol(grid, symbols[0], rules) & (TEXT_VISIBLE | ICON_VISIBLE)).toBe(visible);
    }
  });
});

describe('glyphs along lines on a pitched map', () => {
  const layout = {'text-field': 'Main Street', 'symbol-placement': 'line'};

  test('they are placed again when the depth of their anchor changes', () => {
    const viewport = pitched(60);
    const [far, middle, near] = [60, 200, 360].map(y => viewport.unproject([200, y]).slice(0, 2));
    const layer = createLayer(layout, [far, middle, near], viewport);
    const [farX, middleX, nearX] = layer.state.labelData.map(
      (row: any) => layer.getLineGlyphs(row, viewport, 0, 'style').glyphs[0]
    );
    // A glyph is always as many pixels from the anchor. The shader draws the exact distance.
    expect(farX).toBeCloseTo(middleX, 3);
    expect(nearX).toBeCloseTo(middleX, 3);
    const zooms = layer.state.labelData.map((row: any) => layer.getRowGlyphZoom(row, viewport));
    expect(zooms[0]).toBeLessThan(14);
    expect(zooms[1]).toBe(14);
    expect(zooms[2]).toBeGreaterThan(14);
    const ratio = 0.5 + 0.75 / getDepth(viewport, far);
    expect(Math.abs(zooms[0] - 14 - Math.log2(ratio))).toBeLessThanOrEqual(1 / 32);
  });

  test('a pan changes them on a pitched map only', () => {
    const layer = createLayer(layout, [[0, 0]], pitched(0));
    const {getLineGlyphKey} = layer.getLineGlyphProps();
    const moved = {longitude: 0.001, latitude: 0.002};
    expect(getLineGlyphKey(pitched(0, moved))).toBe(getLineGlyphKey(pitched(0)));
    expect(getLineGlyphKey(pitched(0, {bearing: 1}))).toBe(getLineGlyphKey(pitched(0)));
    expect(getLineGlyphKey(pitched(60, moved))).not.toBe(getLineGlyphKey(pitched(60)));
    // The depth of the center can change without the depth of the anchors.
    const viewport = pitched(60);
    const focused = Object.create(viewport, {focalDistance: {value: 2 * viewport.focalDistance}});
    expect(getLineGlyphKey(focused)).not.toBe(getLineGlyphKey(viewport));
  });

  test('text far from the camera that no longer fits on its line is hidden', () => {
    const viewport = pitched(60);
    const [far, middle] = [20, 200].map(y => viewport.unproject([200, y]).slice(0, 2));
    const layer = createLayer(layout, [far, middle], viewport);
    const [farRow, middleRow] = layer.state.labelData;
    const reach = Math.abs(layer.getLineGlyphs(middleRow, viewport, 0, 'style').glyphs[0]);
    // A line that ends just after the text in the middle of the view.
    for (const row of [farRow, middleRow]) {
      row.line = {points: [0, 0, 2 * reach + 6, 0], segment: 0, t: 0.5, zoom: 14};
    }
    expect(layer.getLineGlyphs(middleRow, viewport, 0, 'short').path).not.toBeNull();
    expect(layer.getLineGlyphs(farRow, viewport, 0, 'short').path).toBeNull();
  });
});
