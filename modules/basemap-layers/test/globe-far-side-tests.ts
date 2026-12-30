// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {_GlobeView as GlobeView} from '@deck.gl/core';
import {BrushingExtension} from '@deck.gl/extensions';
import {describe, expect, test} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {
  type BackendPaintTestOptions,
  createBackendRenderer,
  pixel,
  type RenderView,
  SIZE
} from './backend-paint-tests';

/**
 * The tests of lines on the far side of a globe, for one GPU backend. The browser suite of this module
 * runs them on WebGL, and the rendering suite on WebGL and WebGPU.
 *
 * Flat layers draw on a globe without a depth test, so the culling of back faces hides the far side. But
 * the joins of a line turn some of its triangles over where the segments are shorter than the line is
 * wide, as on a coast. On the far side, these triangles face the camera.
 */

const CENTER = SIZE / 2;
const RADIANS = Math.PI / 180;

/** A path with short segments and sharp turns along a parallel, as a coast has. */
function createCoast(west: number, east: number, latitude: number): number[][] {
  const path: number[][] = [];
  let longitude = west;
  for (let index = 0; longitude <= east; index++) {
    path.push([longitude, latitude + 1.5 * Math.sin(index * 2.3) + Math.sin(index * 4.1)]);
    longitude += 1 + 0.9 * Math.sin(index * 5);
  }
  return path;
}

/** Coasts around the point opposite to longitude and latitude 0, up to 52 degrees from it. */
const FAR_COASTS = [-35, -25, -15, -5, 5, 15, 25, 35].flatMap(latitude => [
  createCoast(140, 178, latitude),
  createCoast(-178, -140, latitude)
]);
/** A line on the near side. It shows that a frame has lines, and it is a polygon for a fill. */
const NEAR_LINE = [[-30, 0], [30, 0], [30, 1]];
/** The most pixels between the equator and the edge of the stroke of the near line. */
const NEAR_LINE_REACH = 10;

const ROUND = {'line-cap': 'round', 'line-join': 'round'};

type Line = {
  type?: 'line' | 'fill';
  layout?: Record<string, unknown>;
  paint?: Record<string, unknown>;
  /** Extra props of the deck.gl layer of the line. */
  props?: Record<string, unknown>;
};

/** The kinds of lines. Each has its own shaders. */
const LINES: [string, Line][] = [
  ['a line with a sort key', {layout: {'line-sort-key': ['get', 'index']}}],
  ['a line with round joins and a blur', {layout: ROUND, paint: {'line-blur': 0.5}}],
  ['a wide line with a blur of each feature', {
    paint: {'line-width': 8, 'line-blur': ['get', 'blur']}
  }],
  ['a translated line with dashes', {paint: {'line-dasharray': [3, 3], 'line-translate': [2, 2]}}],
  ['a line with an offset', {paint: {'line-offset': 3}}],
  ['a line with a gap', {layout: ROUND, paint: {'line-gap-width': 4}}],
  ['a line with a gradient', {
    paint: {'line-gradient': ['interpolate', ['linear'], ['line-progress'], 0, '#ff0000', 1, '#990000']}
  }],
  ['a line with a pattern', {paint: {'line-pattern': 'red'}}],
  ['a line that is thinner than a pixel', {paint: {'line-width': 0.5}}],
  ['a line with the extension of an application', {
    props: {extensions: [new BrushingExtension()], brushingEnabled: false}
  }],
  ['the outline of a fill', {
    type: 'fill',
    paint: {'fill-color': 'transparent', 'fill-outline-color': '#ff0000'}
  }]
];

/** What a test changes in the view of longitude and latitude 0. */
type ViewChange = {camera?: Record<string, unknown>; isOrthographic?: boolean};

const getView = ({camera, isOrthographic = false}: ViewChange) => ({
  view: new GlobeView({id: 'view', resolution: 10, orthographic: isOrthographic} as any),
  viewState: {longitude: 0, latitude: 0, zoom: 0, ...camera}
});

/** The radius of the globe on the screen, in pixels, for a view from above. */
function getLimbRadius(change: ViewChange): number {
  const {view, viewState} = getView(change);
  const viewport: any = view.makeViewport({width: SIZE, height: SIZE, viewState} as any);
  const radius = Math.hypot(...viewport.projectPosition([0, 0, 0]));
  const horizon = change.isOrthographic
    ? 90
    : Math.acos(radius / Math.hypot(...viewport.cameraPosition)) / RADIANS;
  return viewport.project([horizon, 0])[0] - CENTER;
}

/** Whether a pixel has a color of the lines, which are red. The page is white, and the poles are dark. */
const isRed = ([red, green]: number[]) => red - green > 8;

/** The number of pixels with a line, among those for which `isCounted` is true. */
function countLinePixels(image: ImageData, isCounted: (x: number, y: number) => boolean): number {
  let count = 0;
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      count += isCounted(x, y) && isRed(pixel(image, x, y)) ? 1 : 0;
    }
  }
  return count;
}

const isNearLine = (_x: number, y: number) => Math.abs(y + 0.5 - CENTER) < NEAR_LINE_REACH;

function expectOnlyNearLine(image: ImageData): void {
  expect(countLinePixels(image, isNearLine)).toBeGreaterThan(30);
  expect(countLinePixels(image, (x, y) => !isNearLine(x, y))).toBe(0);
}

/**
 * A coast that goes straight away from longitude and latitude 0, at an angle from the east, between two
 * distances from it, all in degrees. The turns are smaller than the lines of these tests are wide.
 */
function createRadialCoast(angle: number, start: number, end: number): number[][] {
  const path: number[][] = [];
  for (let distance = start; distance <= end; distance++) {
    const direction = (angle + (distance % 2 ? 0.3 : -0.3)) * RADIANS;
    const [sine, cosine] = [Math.sin(distance * RADIANS), Math.cos(distance * RADIANS)];
    path.push([
      Math.atan2(sine * Math.cos(direction), cosine) / RADIANS,
      Math.asin(sine * Math.sin(direction)) / RADIANS
    ]);
  }
  return path;
}

/** The sprite of the style: an image with one color. */
async function getSpriteFile(url: string): Promise<Response> {
  if (url.endsWith('.json')) {
    return Response.json({red: {x: 0, y: 0, width: 8, height: 8, pixelRatio: 1}});
  }
  const canvas = new OffscreenCanvas(8, 8);
  const context = canvas.getContext('2d')!;
  context.fillStyle = '#ff0000';
  context.fillRect(0, 0, 8, 8);
  return new Response(await canvas.convertToBlob({type: 'image/png'}));
}

/** Registers the tests of the far side of a globe for one GPU backend. */
export function defineGlobeFarSideTests(options: BackendPaintTestOptions): void {
  const {deviceType} = options;
  const render = createBackendRenderer(options);

  /** Draws paths as the features of a style layer, on a white globe. */
  const draw = (
    paths: number[][][],
    {type = 'line', layout = {}, paint, props}: Line = {},
    {inspect, ...change}: ViewChange & {inspect?: RenderView['inspect']} = {}
  ) => {
    const features = paths.map((path, index) => ({
      type: 'Feature',
      properties: {index, blur: 0.5},
      geometry:
        type === 'fill'
          ? {type: 'Polygon', coordinates: [[...path, path[0]]]}
          : {type: 'LineString', coordinates: path}
    }));
    const style = {
      version: 8,
      sprite: 'https://sprites.test/sprite',
      sources: {
        data: {type: 'geojson', lineMetrics: true, data: {type: 'FeatureCollection', features}}
      },
      layers: [
        {id: 'background', type: 'background', paint: {'background-color': '#ffffff'}},
        {
          id: 'layer',
          source: 'data',
          type,
          layout,
          paint: type === 'line' ? {'line-width': 2, 'line-color': '#ff0000', ...paint} : paint
        }
      ]
    };
    const layer = new BasemapLayer({
      id: 'basemap',
      mode: 'globe',
      pickable: true,
      loadOptions: {fetch: getSpriteFile},
      style,
      ...(props && {getStyleLayerProps: ({id}: {id: string}) => (id === 'layer' ? props : null)})
    } as any);
    return render([layer], {...getView(change), inspect});
  };

  describe(`${deviceType}: the far side of a globe`, () => {
    test.each(LINES)('does not show %s', async (_title, line) => {
      expectOnlyNearLine(await draw([...FAR_COASTS, NEAR_LINE], line));
    });

    test('does not show lines in a tilted view', async () => {
      const view = {camera: {pitch: 50, zoom: -0.3}};
      expectOnlyNearLine(await draw([...FAR_COASTS, NEAR_LINE], {}, view));
    });

    // The horizon of the first view is 73 degrees from the center, and that of the second one 90 degrees.
    test.each([
      ['a perspective view', 73, {}],
      ['an orthographic view', 90, {isOrthographic: true, camera: {zoom: -0.7}}]
    ])('starts at the limb in %s', async (_title, horizon, view) => {
      // No line goes over a pole or over the antimeridian.
      const angles = [10, 100, 190, 280];
      const image = await draw(
        [
          ...angles.map(angle => createRadialCoast(angle, 10, 160)),
          ...angles.map(angle => createRadialCoast(angle + 45, horizon + 20, 160))
        ],
        {paint: {'line-width': 4}},
        view
      );
      // The lines that go past the horizon are complete up to the limb, and end there. The pixel at the
      // limb can have any color.
      const limb = getLimbRadius(view);
      const radii = Array.from({length: CENTER - 20}, (_, index) => index + 20).filter(
        radius => Math.abs(radius - limb) > 1.5
      );
      const directions = angles.map(angle => [Math.cos(angle * RADIANS), -Math.sin(angle * RADIANS)]);
      for (const [stepX, stepY] of directions) {
        const drawn = radii.filter(radius =>
          isRed(pixel(image, Math.floor(CENTER + stepX * radius), Math.floor(CENTER + stepY * radius)))
        );
        expect(drawn).toEqual(radii.filter(radius => radius < limb));
      }
      // The lines that start behind the horizon do not show.
      const isBetweenLines = (x: number, y: number) =>
        directions.every(
          ([stepX, stepY]) => Math.abs((x + 0.5 - CENTER) * stepY - (y + 0.5 - CENTER) * stepX) > 6
        );
      expect(countLinePixels(image, isBetweenLines)).toBe(0);
    });

    test('does not hide a square cap at the limb of an orthographic view', async () => {
      const line = {
        layout: {'line-cap': 'square'},
        paint: {'line-width': 40, 'line-translate': [-10, 0]}
      };
      const image = await draw([[[20, 0], [66, 0]]], line, {isOrthographic: true, camera: {zoom: -0.7}});
      // The cap ends between 49 and 50 pixels from the center.
      expect(isRed(pixel(image, CENTER + 48, CENTER))).toBe(true);
    });

    test('does not pick lines', async () => {
      const picked: number[] = [];
      await draw([...FAR_COASTS, NEAR_LINE], {}, {
        inspect: async deck => {
          const infos = await deck.pickObjectsAsync({x: 0, y: 0, width: SIZE, height: SIZE});
          picked.push(...infos.flatMap(({object}) => object?.properties?.index ?? []));
        }
      });
      expect(picked).toEqual([FAR_COASTS.length]);
    });
  });
}
