// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {
  FirstPersonView,
  _CustomProjectionView as CustomProjectionView,
  DirectionalLight,
  type Effect,
  _GlobeView as GlobeView,
  type Layer,
  LightingEffect,
  MapView,
  type View
} from '@deck.gl/core';
import {
  DataFilterExtension,
  MaskExtension,
  PathStyleExtension,
  _TerrainExtension as TerrainExtension
} from '@deck.gl/extensions';
import {ScatterplotLayer, SolidPolygonLayer} from '@deck.gl/layers';
import {describe, expect, test} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {type BackendPaintTestOptions, SIZE, createBackendRenderer, pixel} from './backend-paint-tests';

/**
 * Line properties that share vertex attributes (see `LinePathStyleExtension`), and the colors at
 * the joins of a line, for one GPU backend. The browser suite of this module runs these tests on
 * the backend of its test lane, and the rendering suite on WebGL and WebGPU. The frames are of a
 * basemap: a property must draw the same with others as it does alone.
 */

type ViewCase = {name: string; mode: 'map' | 'globe'; zoom: number; view: () => View};

const VIEWS: ViewCase[] = [
  {name: 'a map', mode: 'map', zoom: 10, view: () => new MapView({id: 'lines-map'})},
  {
    name: 'a globe',
    mode: 'globe',
    zoom: 5,
    view: () => new GlobeView({id: 'lines-globe', resolution: 10})
  }
];

/**
 * Pixels east and north of the center of the view, where four tiles meet. The turns are less sharp
 * than those near which a gradient and a pattern get vertices (see `addCornerVertices`).
 */
const PATH = [
  [-50, -8],
  [-16, 14],
  [18, -10],
  [50, 10]
];
const BLUR = 5;

const DASHES = {'line-dasharray': [1.5, 1]};
const OFFSET = {'line-offset': 7};
const GAP = {'line-width': 6, 'line-gap-width': 8};
const PATTERN = {'line-pattern': 'stripes'};
const GRADIENT = {
  'line-gradient': ['interpolate', ['linear'], ['line-progress'], 0, '#ff0000', 1, '#0000ff']
};
const FEATURE_BLUR = {'line-blur': ['get', 'blur']};

type PaintCase = [name: string, paint: Record<string, unknown>];

const BLURRED_LINES: PaintCase[] = [
  ['dashes, an offset and a gradient', {...DASHES, ...OFFSET, ...GRADIENT}],
  ['dashes and a gap', {...DASHES, ...GAP}],
  ['a pattern and an offset', {...PATTERN, ...OFFSET}]
];

/**
 * A sprite of two images that are red in their first half along the line and blue in the other,
 * two and five times as long as high.
 */
async function fetchSprite(url: string | URL | Request): Promise<Response> {
  if (String(url).endsWith('.json')) {
    return Response.json({
      stripes: {x: 0, y: 0, width: 16, height: 8, pixelRatio: 1},
      halves: {x: 16, y: 0, width: 40, height: 8, pixelRatio: 1}
    });
  }
  const canvas = new OffscreenCanvas(56, 8);
  const context = canvas.getContext('2d')!;
  for (const [color, x, width] of [
    ['red', 0, 8], ['blue', 8, 8], ['red', 16, 20], ['blue', 36, 20]
  ] as const) {
    context.fillStyle = color;
    context.fillRect(x, 0, width, 8);
  }
  return new Response(await canvas.convertToBlob({type: 'image/png'}));
}

const LOAD_OPTIONS = {fetch: fetchSprite};

/** The sources of a style with lines, each by its pixels from a longitude and latitude. */
function createSources(
  zoom: number,
  center: number[],
  ...lines: {path: number[][]; blur?: number}[]
) {
  const degreesPerPixel = 360 / (512 * 2 ** zoom);
  const scale = [degreesPerPixel, degreesPerPixel * Math.cos((center[1] * Math.PI) / 180)];
  return {
    line: {
      type: 'geojson',
      lineMetrics: true,
      data: {
        type: 'FeatureCollection',
        features: lines.map(({path, blur = BLUR}) => ({
          type: 'Feature',
          properties: {blur},
          geometry: {
            type: 'LineString',
            coordinates: path.map(point => point.map((value, axis) => center[axis] + value * scale[axis]))
          }
        }))
      }
    }
  };
}

/** A white basemap with one line. */
function createLine(
  paint: Record<string, unknown>,
  mode: 'map' | 'globe',
  sources: object,
  layout: Record<string, unknown> = {},
  styleLayerProps: Record<string, unknown> | null = null
) {
  return new BasemapLayer({
    id: 'basemap',
    mode,
    loadOptions: LOAD_OPTIONS,
    getStyleLayerProps: ({type}) => (type === 'line' ? styleLayerProps : null),
    style: {
      version: 8,
      sprite: 'https://example.com/sprite',
      sources,
      layers: [
        {id: 'background', type: 'background', paint: {'background-color': '#ffffff'}},
        {id: 'line', type: 'line', source: 'line', layout, paint: {'line-width': 12, ...paint}}
      ]
    } as any
  });
}

/** The channels of two frames that differ by more than the rounding of a color. */
function countDifferences(
  {data}: {data: Uint8ClampedArray},
  expected: ArrayLike<number>,
  tolerance = 3
): number {
  return data.filter((value, index) => Math.abs(value - expected[index]) > tolerance).length;
}

/** The part of a frame between two columns of pixels. */
function getColumns({data}: ImageData, first: number, last: number): {data: Uint8ClampedArray} {
  const getColumn = (index: number) => Math.floor(index / 4) % SIZE;
  return {data: data.filter((_, index) => getColumn(index) >= first && getColumn(index) < last)};
}

/** The color of a frame at a position in pixels east and north of its center. */
function getColor(image: ImageData, [x, y]: number[]): string {
  const [r, g, b] = pixel(image, Math.round(SIZE / 2 + x), Math.round(SIZE / 2 - y));
  if (g > 60) return 'white';
  return r > 180 ? 'red' : b > 180 ? 'blue' : 'mixed';
}

/** Registers the tests of line properties for one GPU backend. */
export function defineLineStyleTests(options: BackendPaintTestOptions): void {
  const {deviceType} = options;
  const render = createBackendRenderer(options);

  const draw = (paint: Record<string, unknown>, {mode, zoom, view}: ViewCase) =>
    render([createLine(paint, mode, createSources(zoom, [0, 0], {path: PATH}))], {
      view: view(),
      viewState: {longitude: 0, latitude: 0, zoom}
    });

  // The software GPU of the rendering suite needs seconds to compile a shader. In this order, a test
  // compiles few new ones.
  describe.each(VIEWS)(`${deviceType}: the joins of a line on $name`, viewCase => {
    /**
     * Draws a line near the middle of a tile, so that its pattern starts at its first point. On the
     * globe, the buffer of a larger tile ends in the middle of this one, and with it the lines there.
     */
    const drawPath = (path: number[][], join: string, paint: Record<string, unknown>) => {
      const {mode, zoom, view} = viewCase;
      const center = (mode === 'globe' ? 1.2 : 1) * (180 / 2 ** zoom);
      const sources = createSources(zoom, [center, center], {path});
      return render([createLine({'line-width': 24, ...paint}, mode, sources, {'line-join': join})], {
        view: view(),
        viewState: {longitude: center, latitude: center, zoom}
      });
    };
    // Two segments of 60 pixels, with a turn of 74 degrees to the right. The line of the miter goes
    // up from its inner corner, 15 pixels below the corner of the path, to its tip, 15 above.
    const CORNER = [[-48, -18], [0, 18], [48, -18]];
    const STEP = (progress: number) => ({
      'line-gradient': ['step', ['line-progress'], '#ff0000', progress, '#0000ff']
    });

    test.each([
      ['a gradient that changes before a miter', 'miter', STEP(0.49), [-5, 26], [5, 26]],
      ['a gradient that changes after a miter', 'miter', STEP(0.51), [-5, 26], [5, 26]],
      ['a pattern that changes at a miter', 'miter', {'line-pattern': 'halves'}, [-5, 26], [5, 26]],
      // The first color goes on to the segment's outer corner, or over the whole join.
      ['a gradient that changes before a round join', 'round', STEP(0.49), [-10, 24], [0, 26]],
      ['a gradient that changes after a round join', 'round', STEP(0.51), [-2, 27], [10, 24]],
      ['a gradient that changes after a bevel', 'bevel', STEP(0.51), [-2, 26], [10, 24]]
    ])('draws %s along the line of the join', async (_name, join, paint, first, second) => {
      const image = await drawPath(CORNER, join, paint);
      expect([first, [-5, 8]].map(point => getColor(image, point))).toEqual(['red', 'red']);
      expect([second, [5, 8]].map(point => getColor(image, point))).toEqual(['blue', 'blue']);
    });

    test.each(['round', 'bevel'])('draws a gradient along a %s join of a line with an offset', async join => {
      // The line is above the path. Its inner corner is the corner of the path, 18 pixels up, and
      // its outer corners are 7 pixels to the left and to the right, 43 up.
      const colors = [];
      for (const progress of [0.49, 0.51]) {
        const image = await drawPath(CORNER, join, {'line-offset': -12, ...STEP(progress)});
        colors.push([[-9, 36], [-3, 38], [3, 38], [9, 36]].map(point => getColor(image, point)));
      }
      expect(colors).toEqual([['red', 'blue', 'blue', 'blue'], ['red', 'red', 'red', 'blue']]);
    });

    test.each([
      // The bands of the outer line on the line of the join, in pixels up from the corner. The
      // straight parts of its two segments meet there from 15 to 25.
      ['miter', [16, 24], [13, 27]],
      ['round', [13, 19], [10, 22]],
      ['bevel', [11, 15], [8, 18]]
    ])('draws both lines of a gap around a %s join', async (join, inside, outside) => {
      const paint = {'line-width': 8, 'line-gap-width': 24, 'line-color': '#ff0000'};
      const image = await drawPath(CORNER, join, paint);
      const getColors = (distances: number[]) => distances.map(y => getColor(image, [0, 18 + y]));
      expect(getColors(inside), 'the outer line').toEqual(['red', 'red']);
      expect(getColors(outside), 'beside the outer line').toEqual(['white', 'white']);
      // The inner line has a miter at every join.
      expect(getColors([-24, -17]), 'the inner line').toEqual(['red', 'red']);
      expect(getColors([-27, -12, 0]), 'beside the inner line').toEqual(['white', 'white', 'white']);
    });

    test('draws a pattern straight across the line, except near a sharp corner', async () => {
      // Two segments of 141 pixels, with a right angle: the colors change every 24 pixels.
      const image = await drawPath([[-100, -60], [0, 40], [100, -60]], 'miter', PATTERN);
      /** The colors at both edges of the line, by the distance along it. */
      const getEdgeColors = (distance: number) =>
        [-9, 9].map(across => {
          const along = distance * Math.SQRT1_2;
          const side = across * Math.SQRT1_2;
          return getColor(
            image,
            distance < 141 ? [along - 100 - side, along - 60 + side] : [along - 100 + side, 140 - along + side]
          );
        });
      // The colors change 45 pixels before the corner, and 51 after it.
      expect([91, 101, 187, 197].map(getEdgeColors)).toEqual([
        ['blue', 'blue'], ['red', 'red'], ['blue', 'blue'], ['red', 'red']
      ]);
    });

    test('draws no gaps at the vertices near a sharp corner', async () => {
      // With one color, the added vertices must not show, also behind the corner of a wide line. The
      // line starts and ends outside the frame.
      const path = [[-76, -70], [4, 30], [52, -105]];
      const plain = await drawPath(path, 'round', {'line-width': 40, 'line-color': '#0000ff'});
      const image = await drawPath(path, 'round', {
        'line-width': 40,
        'line-gradient': ['step', ['line-progress'], '#0000ff', 0.5, '#0000ff']
      });
      // Other triangles can change the antialiasing of the line's edges, but no pixel inside it.
      const isBlue = (frame: ImageData, x: number, y: number) => pixel(frame, x, y)[0] < 4;
      let inside = 0;
      const gaps: string[] = [];
      for (let y = 1; y < SIZE - 1; y++) {
        for (let x = 1; x < SIZE - 1; x++) {
          const neighbors = [-1, 0, 1].flatMap(dy => [-1, 0, 1].map(dx => isBlue(plain, x + dx, y + dy)));
          if (neighbors.every(Boolean)) {
            inside++;
            if (!isBlue(image, x, y)) gaps.push(`${x},${y}: ${pixel(image, x, y)[0]}`);
          }
        }
      }
      expect(inside).toBeGreaterThan(4000);
      expect(gaps).toEqual([]);
    });
  });

  describe.each(VIEWS)(`${deviceType}: line properties together on $name`, viewCase => {
    // The shaders are the same on a globe, where the software GPU draws a frame in seconds.
    const cases = viewCase.mode === 'globe' ? BLURRED_LINES.slice(0, 1) : BLURRED_LINES;

    test.each(cases)('draws the blur of a feature with %s', async (_name, paint) => {
      const sharp = await draw(paint, viewCase);
      const expected = await draw({...paint, 'line-blur': BLUR}, viewCase);
      const image = await draw({...paint, ...FEATURE_BLUR}, viewCase);
      expect(countDifferences(sharp, expected.data)).toBeGreaterThan(1000);
      expect(countDifferences(image, expected.data)).toBe(0);
    });
  });

  describe(`${deviceType}: lines of a map`, () => {
    const {mode, zoom, view} = VIEWS[0];
    /** Draws lines of a map with these paint, layout and sublayer props, and other layers. */
    const drawLines = (
      lines: Parameters<typeof createSources>[2][],
      paint: Record<string, unknown>,
      layout: Record<string, unknown> = {},
      props: Record<string, unknown> | null = null,
      otherLayers: Layer[] = [],
      effects: Effect[] = []
    ) =>
      render([...otherLayers, createLine(paint, mode, createSources(zoom, [0, 0], ...lines), layout, props)], {
        view: view(),
        viewState: {longitude: 0, latitude: 0, zoom},
        effects
      });

    test.each<PaintCase>([['an offset', OFFSET], ['no offset', {}]])(
      'draw the dashes of a gradient with %s',
      async (_name, paint) => {
        const lines = [{path: PATH}];
        const solid = await drawLines(lines, {...paint, ...GRADIENT});
        const black = await drawLines(lines, {...paint, ...DASHES});
        const image = await drawLines(lines, {...paint, ...GRADIENT, ...DASHES});
        // The colors of the gradient have no green, so the green channel gives the coverage.
        const expected = solid.data.map((value, index) => {
          const pixel = index - (index % 4);
          const line = 255 - solid.data[pixel + 1];
          const dash = 255 - black.data[pixel + 1];
          return index % 4 === 3 ? 255 : line ? 255 - ((255 - value) * dash) / line : 255;
        });
        expect(countDifferences(solid, expected)).toBeGreaterThan(1000);
        expect(countDifferences(image, expected)).toBe(0);
      }
    );

    test('draw the blur of each feature with an offset', async () => {
      const above = {path: PATH.map(([x, y]) => [x, y + 28]), blur: 1};
      const below = {path: PATH.map(([x, y]) => [x, y - 28]), blur: 9};
      const first = await drawLines([above], {...OFFSET, 'line-blur': above.blur});
      const second = await drawLines([below], {...OFFSET, 'line-blur': below.blur});
      const image = await drawLines([above, below], {...OFFSET, ...FEATURE_BLUR});
      // Black lines that do not overlap, on white.
      const expected = first.data.map((value, index) => Math.min(value, second.data[index]));
      expect(countDifferences(image, expected)).toBe(0);
    });

    test('draw the round caps of a dashed gap', async () => {
      // As MapLibre, a stroke of 40 pixels with a hole of 24. The line ends in the fourth dash.
      const line = {path: [[-33, 0], [33, 0]]};
      const paint = {'line-width': 8, 'line-gap-width': 24, ...DASHES};
      const image = await drawLines([line], paint, {'line-cap': 'round'});
      const isLine = (x: number, y: number) => pixel(image, SIZE / 2 + x, SIZE / 2 + y)[0] < 60;
      // Past each end, a half ring around the end of the path.
      expect([41, 47, 50, 55].map(x => isLine(x, 0)), 'the end').toEqual([false, true, true, false]);
      expect([-42, -48, -51, -56].map(x => isLine(x, 0)), 'the start').toEqual([false, true, true, false]);
      for (const side of [-1, 1]) {
        const [inside, outside] = side < 0 ? [-13, -19] : [12, 18];
        // The end of a dash is a part of a half ellipse of the whole stroke, 4 pixels long.
        expect([-22, -19, -17].map(x => isLine(x, inside)), 'the inner edge').toEqual([true, true, false]);
        expect([-22, -19, -17].map(x => isLine(x, outside)), 'the outer edge').toEqual([true, false, false]);
      }
    });

    test('draw the short round caps of a gap with more dashes than a pattern holds', async () => {
      // One dash and one gap of 26 pixels. The caps of the dash are 4 pixels long.
      const dasharray = new Array(66).fill(0.1);
      const paint = {'line-width': 8, 'line-gap-width': 24, 'line-dasharray': dasharray};
      const line = {path: [[-33, 0], [50, 0]]};
      const image = await drawLines([line], paint, {'line-cap': 'round'});
      for (const y of [-16, 15]) {
        const reds = [-20, -10, 0, 10, 30].map(x => pixel(image, SIZE / 2 + x, SIZE / 2 + y)[0]);
        expect(reds.map(red => red < 60)).toEqual([true, true, false, false, true]);
      }
    });

    test('draw round dashes smaller than a pixel as a part of the line', async () => {
      // Dots of 0.4 pixels cover 44 % of their period at 3.5 pixels from the center. The line covers
      // 40 % of that row of pixels.
      const paint = {'line-width': 0.4, 'line-gap-width': 6, 'line-dasharray': [0, 1]};
      const image = await drawLines([{path: [[-50, 0], [50, 0]]}], paint, {'line-cap': 'round'});
      for (const y of [-4, 3]) {
        const [red] = pixel(image, SIZE / 2, SIZE / 2 + y);
        expect(Math.abs(red / 255 - (1 - 0.4 * 0.44))).toBeLessThan(0.03);
      }
    });

    test.each<PaintCase>([
      ['a width by zoom', {'line-width': ['interpolate', ['linear'], ['zoom'], 9, 10, 11, 14]}],
      ['an offset', OFFSET],
      [
        'an offset, and a width by zoom and by feature,',
        {...OFFSET, 'line-width': ['interpolate', ['linear'], ['zoom'], 9, 4, 11, ['abs', ['get', 'blur']]]}
      ]
    ])('draw dashes and %s with a filter of the application', async (_name, properties) => {
      const [above, below] = [28, -28].map(up => ({path: PATH.map(([x, y]) => [x, y + up]), blur: up}));
      const props = {
        extensions: [new DataFilterExtension({filterSize: 1})],
        getFilterValue: (feature: any) => feature.properties.blur,
        filterRange: [-30, 0]
      };
      const paint = {...DASHES, ...properties};
      const all = await drawLines([above, below], paint);
      const expected = await drawLines([below], paint);
      const image = await drawLines([above, below], paint, {}, props);
      expect(countDifferences(all, expected.data)).toBeGreaterThan(1000);
      expect(countDifferences(image, expected.data)).toBe(0);
    });

    test.each(['bevel', 'round', 'miter'])('draw a gap the same in both directions of a %s join', async join => {
      // Both corners reach the pixels of the short segment.
      const path = [[-2, 40], [-2, -10], [2, -10], [2, 40]];
      const paint = {'line-width': 8, 'line-gap-width': 4};
      const image = await drawLines([{path}], paint, {'line-join': join});
      const reversed = await drawLines([{path: [...path].reverse()}], paint, {'line-join': join});
      expect(countDifferences(image, new Uint8Array(4 * SIZE * SIZE).fill(255))).toBeGreaterThan(1000);
      expect(countDifferences(reversed, image.data)).toBe(0);
    });

    test.each<[...PaintCase, tolerance: number]>([
      ['a gradient and a blur of each feature', {...GRADIENT, ...FEATURE_BLUR}, 8],
      ['a pattern', PATTERN, 32]
    ])('draw an offset of the application with %s', async (_name, paint, tolerance) => {
      // `getOffset` is in line widths, 12 pixels here. The path has no turns: PathStyleExtension
      // gives an offset line other joins. Its ends are outside of the picture: the two strokes have
      // different widths, so the corners at an end can round to different samples of a pixel.
      const line = {path: [[-75, -16], [75, 20]]};
      const extensions = [new PathStyleExtension({offset: true})];
      const expected = await drawLines([line], {...paint, 'line-offset': 12});
      const image = await drawLines([line], paint, {}, {extensions, getOffset: 1});
      // The stroke of the application is not half a pixel wider: an edge without a blur can have
      // less color. The largest differences of the GPUs are 4 with the blur and 25 with the pattern.
      expect(countDifferences(image, expected.data, tolerance)).toBe(0);
    });

    test.each<PaintCase>([['no offset', {}], ['an offset', OFFSET]])(
      'draw the color and the least width that the application gives, with %s',
      async (_name, properties) => {
        const line = {path: PATH};
        const paint = {...properties, 'line-width': 2, 'line-color': '#ff0000'};
        const expected = await drawLines([line], {...paint, 'line-width': 9, 'line-color': '#0000ff'});
        const image = await drawLines([line], paint, {}, {getLineColor: [0, 0, 255], lineWidthMinPixels: 9});
        expect(countDifferences(expected, new Uint8Array(4 * SIZE * SIZE).fill(255))).toBeGreaterThan(1000);
        expect(countDifferences(image, expected.data)).toBe(0);
      }
    );

    test('draw a pattern and an offset with a filter of the application', async () => {
      const [above, below] = [28, -28].map(up => ({path: PATH.map(([x, y]) => [x, y + up]), blur: up}));
      const props = {
        extensions: [new DataFilterExtension({filterSize: 1})],
        getFilterValue: (feature: any) => feature.properties.blur,
        filterRange: [-30, 0]
      };
      const paint = {...PATTERN, ...OFFSET};
      const all = await drawLines([above, below], paint);
      const expected = await drawLines([below], paint);
      const image = await drawLines([above, below], paint, {}, props);
      expect(countDifferences(all, expected.data)).toBeGreaterThan(1000);
      expect(countDifferences(image, expected.data)).toBe(0);
    });

    test.each<PaintCase>([
      ['dashes and a gradient', {...DASHES, ...GRADIENT}],
      ['a pattern', PATTERN]
    ])('draw %s in a mask, with the shader plugins of a terrain and of shadows', async (_name, paint) => {
      const degrees = 360 / 2 ** zoom;
      // The east half of the frame.
      const mask = new SolidPolygonLayer({
        id: 'mask',
        operation: 'mask',
        data: [{polygon: [[0, -degrees], [degrees, -degrees], [degrees, degrees], [0, degrees]]}],
        getPolygon: ({polygon}) => polygon
      });
      // Both add a plugin to the shaders of every layer. This terrain has no surface.
      const terrain = new ScatterplotLayer({id: 'terrain', extensions: [new TerrainExtension()]});
      const shadows = new LightingEffect({
        light: new DirectionalLight({direction: [0, 0, -1], castShadows: true})
      });
      // Only the plugin of the shadows, and not their pass: on WebGPU, deck.gl does not bind the
      // textures of masks and terrains there, and the device reports an error.
      shadows.preRender = () => {};
      const props = {extensions: [new MaskExtension()], maskId: 'mask'};
      const line = {path: PATH};
      const all = {...paint, ...OFFSET, ...FEATURE_BLUR};
      const plain = await drawLines([line], all);
      const image = await drawLines([line], all, {}, props, [mask, terrain], [shadows]);
      // Without the pixels at the edge of the mask.
      const [west, east] = [[0, SIZE / 2 - 2], [SIZE / 2 + 2, SIZE]];
      const white = new Uint8Array(4 * SIZE * SIZE).fill(255);
      for (const [first, last] of [west, east]) {
        expect(countDifferences(getColumns(plain, first, last), white)).toBeGreaterThan(1000);
      }
      expect(countDifferences(getColumns(image, west[0], west[1]), white)).toBe(0);
      const masked = getColumns(image, east[0], east[1]);
      expect(countDifferences(masked, getColumns(plain, east[0], east[1]).data)).toBe(0);
    });
  });

  describe.each(VIEWS)(`${deviceType}: line paint between the steps of the style zoom on $name`, viewCase => {
    const {mode, zoom, view} = viewCase;
    /** A value that changes with the zoom, and how much of the change is at the zoom of the view. */
    const byZoom = (from: unknown, to: unknown) =>
      ['interpolate', ['linear'], ['zoom'], zoom, from, zoom + 1, to];
    const SHARE = 0.2;
    const at = (from: number, to: number) => from + SHARE * (to - from);

    /** Draws two lines, of which the second one has other data. */
    const drawAtZoom = (paint: Record<string, unknown>, props: Record<string, unknown> | null = null) => {
      const lines = [28, -28].map(up => ({path: PATH.map(([x, y]) => [x, y + up]), blur: up / 28 + 3}));
      const viewState = {longitude: 0, latitude: 0, zoom: zoom + SHARE};
      const sources = createSources(zoom + SHARE, [0, 0], ...lines);
      return render([createLine(paint, mode, sources, {}, props)], {view: view(), viewState});
    };
    /** A value that is `from` and `to` times 4 and 2 for the two lines. */
    const byZoomAndData = (from: number, to: number) =>
      byZoom(['*', from, ['get', 'blur']], ['*', to, ['get', 'blur']]);
    const byData = (value: number) => ['*', value, ['get', 'blur']];

    const cases: [name: string, paint: Record<string, unknown>, atZoom: Record<string, unknown>][] = [
      ['a gap', {'line-width': 6, 'line-gap-width': byZoom(4, 34)}, {'line-width': 6, 'line-gap-width': at(4, 34)}],
      ['the width beside a gap', {'line-width': byZoom(2, 32), 'line-gap-width': 8}, {'line-width': at(2, 32), 'line-gap-width': 8}],
      ['an offset', {'line-offset': byZoom(0, 30)}, {'line-offset': at(0, 30)}],
      ['a blur', {'line-blur': byZoom(0, 30)}, {'line-blur': at(0, 30)}],
      ['the blur of an offset line', {...OFFSET, 'line-blur': byZoom(0, 30)}, {...OFFSET, 'line-blur': at(0, 30)}],
      [
        'the width and the opacity of a blurred line',
        {'line-blur': 3, 'line-width': byZoom(6, 46), 'line-opacity': byZoom(0.2, 1)},
        {'line-blur': 3, 'line-width': at(6, 46), 'line-opacity': at(0.2, 1)}
      ],
      [
        'the translation and the width of a line',
        {'line-translate': byZoom(['literal', [0, 0]], ['literal', [40, -30]]), 'line-width': byZoom(6, 46)},
        {'line-translate': [at(0, 40), at(0, -30)], 'line-width': at(6, 46)}
      ],
      [
        'the width and the opacity of a gradient',
        {...GRADIENT, 'line-width': byZoom(6, 46), 'line-opacity': byZoom(0.2, 1)},
        {...GRADIENT, 'line-width': at(6, 46), 'line-opacity': at(0.2, 1)}
      ],
      [
        'the gap and the opacity of a pattern',
        {...PATTERN, 'line-width': 8, 'line-gap-width': byZoom(4, 34), 'line-opacity': byZoom(0.2, 1)},
        {...PATTERN, 'line-width': 8, 'line-gap-width': at(4, 34), 'line-opacity': at(0.2, 1)}
      ],
      [
        'the offset of a dashed gradient',
        {...DASHES, ...GRADIENT, 'line-offset': byZoom(0, 30)},
        {...DASHES, ...GRADIENT, 'line-offset': at(0, 30)}
      ],
      [
        'values of each feature',
        {
          'line-width': byZoomAndData(1, 6),
          'line-gap-width': byZoomAndData(1, 6),
          'line-offset': byZoomAndData(-1, 4),
          'line-blur': byZoomAndData(0, 5),
          'line-opacity': byZoomAndData(0.1, 0.25)
        },
        {
          'line-width': byData(at(1, 6)),
          'line-gap-width': byData(at(1, 6)),
          'line-offset': byData(at(-1, 4)),
          'line-blur': byData(at(0, 5)),
          'line-opacity': byData(at(0.1, 0.25))
        }
      ],
      [
        'the width and the blur of each feature',
        {'line-width': byZoomAndData(2, 12), 'line-blur': byZoomAndData(0, 5)},
        {'line-width': byData(at(2, 12)), 'line-blur': byData(at(0, 5))}
      ]
    ];

    test.each(cases)('draws %s at the zoom of the view', async (_name, paint, atZoom) => {
      const expected = await drawAtZoom(atZoom);
      const image = await drawAtZoom(paint);
      expect(countDifferences(expected, new Uint8Array(4 * SIZE * SIZE).fill(255))).toBeGreaterThan(1000);
      expect(countDifferences(image, expected.data)).toBe(0);
    });

    test('draws the width of each feature at the scale that the application gives', async () => {
      const expected = await drawAtZoom({'line-width': byData(2 * at(1, 6))});
      const image = await drawAtZoom({'line-width': byZoomAndData(1, 6)}, {lineWidthScale: 2});
      expect(countDifferences(expected, new Uint8Array(4 * SIZE * SIZE).fill(255))).toBeGreaterThan(1000);
      expect(countDifferences(image, expected.data)).toBe(0);
    });
  });

  describe.each(VIEWS)(`${deviceType}: a distant line in a tilted view of $name`, ({mode, view}) => {
    // At a lower zoom, the horizon of the globe is in the frame.
    const zoom = 9;
    const viewState = {longitude: 0, latitude: 0, zoom, pitch: 60};
    const degreesPerPixel = 360 / (512 * 2 ** zoom);
    /** How far the line is north of the center of the view, in pixels on the ground. */
    const DISTANCE = 160;

    /**
     * The mean number of pixels that MapLibre GL JS covers in each column of the frame, for a line
     * from west to east (`line.vertex.glsl` and `line.fragment.glsl`). On the ground, each edge is
     * half a pixel wider. The fade is `line-blur` and one pixel of the screen. MapLibre takes its
     * length on the ground from the clip positions of the center and of the edge, both divided by
     * the depth of the edge.
     */
    function getCoverage({width, gap = 0, offset = 0, blur = 0}: Record<string, number>): number {
      const viewport: any = view().makeViewport({width: SIZE, height: SIZE, viewState: viewState as any});
      const outset = (gap ? gap / 2 + width : width / 2) + 0.5;
      const inset = gap ? gap / 2 + 0.5 : 0;
      const [near, center, edge] = [-outset, 0, outset].map(side => {
        const north = DISTANCE - offset + side;
        const position = [...viewport.projectPosition([0, north * degreesPerPixel]), 1];
        const [y, w] = [1, 3].map(row =>
          position.reduce((sum, value, column) => sum + value * viewport.viewProjectionMatrix[4 * column + row], 0)
        );
        return {y: (y * SIZE) / 2, w};
      });
      const fade = ((blur + 1) * outset) / ((edge.y - center.y) / edge.w);
      const STEPS = 1000;
      let sum = 0;
      for (let step = 0.5; step < STEPS; step++) {
        const distance = (step / STEPS) * outset;
        const inside = Math.min(distance - inset + fade, outset - distance) / fade;
        sum += Math.min(Math.max(inside, 0), 1) / STEPS;
      }
      return sum * (edge.y / edge.w - near.y / near.w);
    }

    const cases: [name: string, paint: Record<string, unknown>, line: Record<string, number>, share?: number][] = [
      ['a line', {}, {width: 8}],
      ['a blurred line', {'line-blur': 2}, {width: 8, blur: 2}],
      ['a dashed line', {'line-dasharray': [1, 1]}, {width: 8}, 0.5],
      ['a pattern', PATTERN, {width: 8}],
      ['an offset', {'line-offset': 9}, {width: 8, offset: 9}],
      ['a gap', {'line-width': 4, 'line-gap-width': 8}, {width: 4, gap: 8}]
    ];
    // The shaders are the same on a globe, where the software GPU draws a frame in seconds.
    test.each(mode === 'globe' ? cases.slice(0, 1) : cases)('has the edges of MapLibre with %s', async (_name, paint, line, share = 1) => {
      // The line moves by two pixels of the screen between the sides of the frame, so that its edges
      // are at each part of a pixel. Its colors have no green.
      const path = [[-200, DISTANCE - 11], [200, DISTANCE + 11]];
      const sources = createSources(zoom, [0, 0], {path});
      const image = await render([createLine({'line-width': 8, ...paint}, mode, sources)], {view: view(), viewState});
      const covered = image.data.reduce((sum, value, index) => (index % 4 === 1 ? sum + 255 - value : sum), 0);
      expect(Math.abs(covered / 255 / SIZE / (share * getCoverage(line)) - 1)).toBeLessThan(0.06);
    });
  });

  test.each<PaintCase>([['a line', {}], ['an offset', {'line-offset': 1}]])(
    `${deviceType}: draws %s across a view along the ground`,
    async (_name, paint) => {
      // The road is 30 meters to the north of the camera, which is 10 meters high. Across the road, only
      // the depth changes in clip space.
      const north = 30 / 111_195;
      const path = [[-0.002, north], [0.002, north]];
      const line = {type: 'Feature', properties: {}, geometry: {type: 'LineString', coordinates: path}};
      const sources = {line: {type: 'geojson', data: line}};
      const image = await render([createLine({'line-width': 8, ...paint}, 'map', sources)], {
        view: new FirstPersonView({id: 'walk', near: 0.1, far: 1000}),
        viewState: {longitude: 0, latitude: 0, position: [0, 0, 10], bearing: 0, pitch: 0}
      });
      // Below the horizon.
      const darkest = Array.from({length: SIZE}, (_, x) =>
        Math.min(...Array.from({length: SIZE / 2 - 2}, (_, y) => pixel(image, x, SIZE / 2 + 2 + y)[1]))
      );
      expect(Math.max(...darkest)).toBeLessThan(20);
    }
  );

  test(`${deviceType}: draws a pattern straight up to a sharp corner on a globe at a low zoom`, async () => {
    // Two segments of 79 pixels, with a right angle. The color changes 7 pixels before the corner.
    const {mode, view} = VIEWS[1];
    const center = [27, 27];
    const sources = createSources(3, center, {path: [[-56, -31], [0, 25], [56, -31]]});
    const layout = {'line-join': 'miter'};
    const image = await render([createLine({...PATTERN, 'line-width': 24}, mode, sources, layout)], {
      view: view(),
      viewState: {longitude: center[0], latitude: center[1], zoom: 3}
    });
    // At the outer edge of the line. Along the line of the join, the color changes 2 pixels before the corner.
    const colors = [11, 4.5].map(distance =>
      getColor(image, [(-distance - 9) * Math.SQRT1_2, 25 + (9 - distance) * Math.SQRT1_2])
    );
    expect(colors).toEqual(['red', 'blue']);
  });

  test.each<[string, Record<string, unknown>, number[]]>([
    // The colors change every 24 pixels from the start of the line.
    ['a pattern at its aspect ratio', PATTERN, [24, 96]],
    [
      'a gradient by the length of the line',
      {'line-gradient': ['step', ['line-progress'], '#ff0000', 0.25, '#0000ff', 0.8, '#ff0000']},
      [27.5, 88]
    ]
  ])(`${deviceType}: draws %s in a projected view`, async (_name, paint, [first, last]) => {
    // At this latitude, a unit of the view's plane is 1.49 units of the map. The line goes 60
    // pixels to the east, and then 50 to the north.
    const center = [9, 48];
    const sources = createSources(10, center, {path: [[-60, -20], [0, -20], [0, 30]]});
    const image = await render([createLine({...paint, 'line-width': 24}, 'map', sources)], {
      view: new CustomProjectionView({id: 'lines-projected', crs: 'EPSG:32632'}),
      viewState: {center: [...center, 0], zoom: 10.59}
    });
    const colors = [first - 4, first + 4, last - 4, last + 4].map(distance =>
      getColor(image, distance < 60 ? [distance - 60, -20] : [0, distance - 80])
    );
    expect(colors).toEqual(['red', 'blue', 'blue', 'red']);
  });

  test(`${deviceType}: draws dashes of one length in all latitudes of a projected view`, async () => {
    // The line goes along the middle meridian of the projection. At the north edge of the picture, a
    // unit of the view's plane is 1.3 times as many units of the map as at the south edge.
    const sources = createSources(2, [9, 48], {path: [[0, -80], [0, 80]]});
    const paint = {'line-color': '#ff0000', 'line-dasharray': [1, 1], 'line-width': 8};
    const image = await render([createLine(paint, 'map', sources)], {
      view: new CustomProjectionView({id: 'lines-projected', crs: 'EPSG:32632'}),
      viewState: {center: [9, 48, 0], zoom: 2.7}
    });
    const isDash = (y: number) => getColor(image, [0, y]) === 'red';
    const starts = Array.from({length: SIZE - 8}, (_, index) => index + 4 - SIZE / 2).filter(
      y => isDash(y) && !isDash(y - 1)
    );
    const periods = starts.slice(1).map((y, index) => y - starts[index]);
    expect(periods.length).toBeGreaterThan(4);
    expect(Math.max(...periods) - Math.min(...periods)).toBeLessThanOrEqual(1);
  });
}
