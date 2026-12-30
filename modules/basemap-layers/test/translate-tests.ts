// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {MapView, _GlobeView as GlobeView, type Layer, type View} from '@deck.gl/core';
import {ClipExtension, _TerrainExtension as TerrainExtension} from '@deck.gl/extensions';
import {SolidPolygonLayer} from '@deck.gl/layers';
import {describe, expect, test} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {MVTLabelLayer} from '../src/mvt-label-layer';
import {getSpriteIconMapping} from '../src/sprite';
import {
  type BackendPaintTestOptions,
  createBackendRenderer,
  SIZE,
  vectorTile,
  pixel
} from './backend-paint-tests';

/**
 * The tests of `line-translate`, `fill-extrusion-translate` and `circle-translate`, with their
 * anchors, and of the translation of fills, circles, texts and icons on a globe, for one GPU backend.
 * The browser suite of this module runs them on WebGL, and the rendering suite on WebGL and WebGPU.
 */

const CENTER = SIZE / 2;
const ZOOM = 5;
const DEGREES_PER_PIXEL = 360 / (512 * 2 ** ZOOM);

/** The centroid and bounds of the drawn pixels. */
function getFootprint(image: ImageData): {centroid: [number, number]; width: number; height: number} {
  let x = 0;
  let y = 0;
  let count = 0;
  let left = image.width;
  let right = -1;
  let top = image.height;
  let bottom = -1;
  for (let row = 0; row < image.height; row++) {
    for (let column = 0; column < image.width; column++) {
      const i = (row * image.width + column) * 4;
      if (image.data[i] + image.data[i + 1] + image.data[i + 2] < 384) {
        x += column + 0.5;
        y += row + 0.5;
        count++;
        left = Math.min(left, column);
        right = Math.max(right, column);
        top = Math.min(top, row);
        bottom = Math.max(bottom, row);
      }
    }
  }
  expect(count, 'pixels drawn').toBeGreaterThan(20);
  return {
    centroid: [x / count, y / count],
    width: right - left + 1,
    height: bottom - top + 1
  };
}

type Color = 'red' | 'lime';

/** The part of a pixel that has a color, from 0 to 1. It is 0 for white and for the dark blue ground of a globe. */
function getCoverage({data}: ImageData, pixel: number, color: Color): number {
  const [red, green, blue] = data.subarray(pixel * 4, pixel * 4 + 3);
  return Math.max(color === 'red' ? red - green : green - blue, 0) / 255;
}

/** The sum of the coverage of a color, and its center, up to `reach` pixels from a place on the canvas. */
function getColorCenter(image: ImageData, color: Color, [x, y]: number[], reach = 10) {
  let [sumX, sumY, coverage] = [0, 0, 0];
  for (let row = Math.max(0, Math.round(y - reach)); row < Math.min(image.height, y + reach); row++) {
    for (let column = Math.max(0, Math.round(x - reach)); column < Math.min(image.width, x + reach); column++) {
      const part = getCoverage(image, row * image.width + column, color);
      sumX += part * (column + 0.5);
      sumY += part * (row + 0.5);
      coverage += part;
    }
  }
  return {coverage, center: [sumX / coverage, sumY / coverage]};
}

/** The way from a place on the canvas to the center of the pixels of a color near it. */
function getColorOffset(image: ImageData, color: Color, [x, y]: number[], reach?: number): [number, number] {
  const {coverage, center} = getColorCenter(image, color, [x, y], reach);
  expect(coverage, `${color} pixels at ${x.toFixed(1)}, ${y.toFixed(1)}`).toBeGreaterThan(5);
  return [center[0] - x, center[1] - y];
}

function expectMoved(
  [x, y]: [number, number],
  plain: [number, number],
  [dx, dy]: [number, number],
  tolerance = 1
) {
  const message = `centroid ${x.toFixed(2)}, ${y.toFixed(2)}; plain ${plain.join(', ')}`;
  expect(Math.abs(x - (plain[0] + dx)), message).toBeLessThanOrEqual(tolerance);
  expect(Math.abs(y - (plain[1] + dy)), message).toBeLessThanOrEqual(tolerance);
}

const feature = (geometry: object) => ({type: 'Feature', geometry, properties: {}});

/** A line through the canvas center, from the south west to the north east. */
const LINE = feature({
  type: 'LineString',
  coordinates: [
    [-0.6, -0.4],
    [0.6, 0.4]
  ]
});
const POINT = feature({type: 'Point', coordinates: [0, 0]});
const SQUARE = feature({
  type: 'Polygon',
  coordinates: [
    [
      [-0.8, -0.8],
      [0.8, -0.8],
      [0.8, 0.8],
      [-0.8, 0.8],
      [-0.8, -0.8]
    ]
  ]
});

type TranslateCase = {
  type: 'line' | 'circle' | 'fill-extrusion';
  feature: unknown;
  paint: Record<string, unknown>;
};

const CASES: (TranslateCase & {name: string})[] = [
  {name: 'line', type: 'line', feature: LINE, paint: {'line-color': '#000000', 'line-width': 6}},
  {
    name: 'circle (viewport)',
    type: 'circle',
    feature: POINT,
    paint: {'circle-color': '#000000', 'circle-radius': 8}
  },
  {
    name: 'circle (map)',
    type: 'circle',
    feature: POINT,
    paint: {'circle-color': '#000000', 'circle-radius': 8, 'circle-pitch-alignment': 'map'}
  },
  {
    name: 'fill-extrusion',
    type: 'fill-extrusion',
    feature: SQUARE,
    paint: {
      'fill-extrusion-color': '#000000',
      'fill-extrusion-height': 1000,
      'fill-extrusion-vertical-gradient': false
    }
  }
];

/** Registers the translate tests for one GPU backend. */
export function defineTranslateTests(options: BackendPaintTestOptions): void {
  const {deviceType} = options;
  const draw = createBackendRenderer(options);
  const render = (
    {type, feature: shape, paint}: TranslateCase,
    extraPaint: Record<string, unknown>,
    {
      bearing = 0,
      pitch = 0,
      view = new MapView({id: 'translate-test'}),
      mode = 'map'
    }: {bearing?: number; pitch?: number; view?: View; mode?: 'map' | 'globe'} = {}
  ) =>
    draw([vectorTile({type, paint: {...paint, ...extraPaint}}, [shape], deviceType, ZOOM, mode)], {
      view,
      viewState: {longitude: 0, latitude: 0, zoom: ZOOM, pitch, bearing}
    }).then(getFootprint);

  describe(`${deviceType}: line, circle and fill-extrusion translate`, () => {
    test.each(CASES)('$name translate moves by its pixels, x right and y down', async c => {
      const {centroid: plain} = await render(c, {});
      expect(Math.abs(plain[0] - CENTER)).toBeLessThanOrEqual(1);
      expect(Math.abs(plain[1] - CENTER)).toBeLessThanOrEqual(1);
      const {centroid} = await render(c, {[`${c.type}-translate`]: [10, 6]});
      expectMoved(centroid, plain, [10, 6]);
    });

    test.each(CASES)(
      '$name translate turns with a map anchor and keeps its screen direction with a viewport anchor',
      async c => {
        // With the map turned 90 degrees, east points up and south to the right on screen.
        const viewOptions = {bearing: 90};
        const {centroid: plain} = await render(c, {}, viewOptions);
        const translate = {[`${c.type}-translate`]: [0, 10]};
        const map = await render(c, translate, viewOptions);
        expectMoved(map.centroid, plain, [10, 0]);
        const viewport = await render(
          c,
          {...translate, [`${c.type}-translate-anchor`]: 'viewport'},
          viewOptions
        );
        expectMoved(viewport.centroid, plain, [0, 10]);
      }
    );

    test.each([
      {
        name: 'a pitched map',
        viewOptions: {pitch: 50},
        offset: [10, 0],
        coordinates: [10 * DEGREES_PER_PIXEL, 0],
        tolerance: 1
      },
      {
        name: 'a globe',
        viewOptions: {
          view: new GlobeView({resolution: 36, id: 'translate-globe'}),
          mode: 'globe' as const
        },
        offset: [0, 10],
        coordinates: [0, -10 * DEGREES_PER_PIXEL],
        tolerance: 1.5
      }
    ])('circle-translate preserves the billboard footprint on $name', async ({
      viewOptions,
      offset,
      coordinates,
      tolerance
    }) => {
      const circle: TranslateCase = {
        type: 'circle',
        feature: POINT,
        paint: {'circle-color': '#000000', 'circle-radius': 8}
      };
      const translated = await render(circle, {'circle-translate': offset}, viewOptions);
      const reference = await render(
        {...circle, feature: feature({type: 'Point', coordinates})},
        {},
        viewOptions
      );
      expectMoved(translated.centroid, reference.centroid, [0, 0], tolerance);
      expect(Math.abs(translated.width - reference.width)).toBeLessThanOrEqual(1);
      expect(Math.abs(translated.height - reference.height)).toBeLessThanOrEqual(1);
    });

    test.each([
      {name: 'a map', mode: 'map' as const, alignment: 'viewport'},
      {name: 'a map, on the ground', mode: 'map' as const, alignment: 'map'},
      {name: 'a globe', mode: 'globe' as const, alignment: 'viewport'}
    ])('circle-translate moves a circle to the height of the ground at its new place on $name', async ({
      mode,
      alignment
    }) => {
      const zoom = 10;
      const degreesPerPixel = 360 / (512 * 2 ** zoom);
      const metersPerPixel = 40_075_017 / (512 * 2 ** zoom);
      const radius = 10;
      /** The ground between two places in the east, in pixels from the center, with its height in pixels. */
      const getGround = (west: number, east: number, height: number) =>
        [[west, -200], [east, -200], [east, 200], [west, 200], [west, -200]].map(([x, y]) => [
          x * degreesPerPixel,
          y * degreesPerPixel,
          height * metersPerPixel
        ]);
      const terrain = new SolidPolygonLayer({
        id: 'terrain',
        operation: 'terrain+draw',
        getFillColor: [255, 255, 255],
        data: [getGround(-200, 0, 10), getGround(0, 200, 48)],
        getPolygon: (d: any) => d
      });
      const drawCircle = async (x: number, translate: number[]) => {
        const layers = vectorTile(
          {
            type: 'circle',
            paint: {
              'circle-color': '#000000',
              'circle-radius': radius,
              'circle-pitch-alignment': alignment,
              'circle-pitch-scale': 'viewport',
              'circle-translate': translate
            }
          },
          [feature({type: 'Point', coordinates: [x * degreesPerPixel, 0]})],
          deviceType,
          zoom,
          mode
        ).map(layer =>
          layer.clone({
            extensions: [...layer.props.extensions, new TerrainExtension()],
            hiddenOnTerrainBy: 'ground',
            parameters: {depthCompare: 'less-equal', depthWriteEnabled: false}
          })
        );
        const view = mode === 'map' ? new MapView({id: 'ground-map'}) : new GlobeView({id: 'ground-globe'});
        return getFootprint(
          await draw([terrain, layers], {view, viewState: {longitude: 0, latitude: 0, zoom, pitch: 40}})
        );
      };
      // The place in the east is 48 pixels high, and the camera is 192 pixels away from the ground.
      const reference = await drawCircle(20, [0, 0]);
      const seaLevel = SIZE / 2;
      expect(seaLevel - reference.centroid[1], 'height on the screen').toBeGreaterThan(30);
      expect(Math.abs(reference.width - 2 * radius), `width ${reference.width}`).toBeLessThanOrEqual(2);
      const expectSame = (translated: typeof reference, expected: typeof reference) => {
        expectMoved(translated.centroid, expected.centroid, [0, 0]);
        expect(Math.abs(translated.width - expected.width)).toBeLessThanOrEqual(1);
        expect(Math.abs(translated.height - expected.height)).toBeLessThanOrEqual(1);
      };
      expectSame(await drawCircle(-20, [40, 0]), reference);
      expectSame(await drawCircle(20, [-40, 0]), await drawCircle(-20, [0, 0]));
    });

    test.each([
      {mode: 'map' as const, view: new MapView({id: 'translate-terrain-map'})},
      {mode: 'globe' as const, view: new GlobeView({id: 'translate-terrain-globe'})}
    ])('fill-extrusion-translate moves a building on a terrain of a $mode', async ({mode, view}) => {
      const zoom = 10;
      const degreesPerPixel = 360 / (512 * 2 ** zoom);
      const metersPerPixel = 40_075_017 / (512 * 2 ** zoom);
      const [groundHeight, buildingHeight] = [20 * metersPerPixel, 10 * metersPerPixel];
      /** A square around a place in pixels, x east and y south of the center. */
      const getRing = ([x, y]: number[], halfSize: number, height = 0) =>
        [[-1, -1], [1, -1], [1, 1], [-1, 1], [-1, -1]].map(([east, north]) => [
          (x + east * halfSize) * degreesPerPixel,
          (north * halfSize - y) * degreesPerPixel,
          height
        ]);
      // The ground is lower at the place that the first building moves to.
      const terrain = new SolidPolygonLayer({
        id: 'terrain',
        operation: 'terrain',
        data: [getRing([-115, 0], 100, groundHeight / 4), getRing([85, 0], 100, groundHeight)],
        getPolygon: (d: any) => d
      });
      // The first building fills its tile. On WebGPU, deck.gl's clip reads the moved position.
      const clipBounds = [-11, -11, 11, 11].map(pixels => pixels * degreesPerPixel);
      const getBuilding = (id: string, place: number[], translate: number[]) =>
        vectorTile(
          {
            type: 'fill-extrusion',
            paint: {
              'fill-extrusion-color': '#000000',
              'fill-extrusion-height': buildingHeight,
              'fill-extrusion-translate': translate
            }
          },
          [feature({type: 'Polygon', coordinates: [getRing(place, 10)]})],
          deviceType,
          zoom,
          mode
        ).map(layer =>
          layer.clone({
            id: `${id}-${layer.id}`,
            pickable: true,
            extensions: [
              ...(id === 'moved' && deviceType === 'webgl' ? [new ClipExtension()] : []),
              ...layer.props.extensions,
              new TerrainExtension()
            ],
            clipBounds
          })
        );
      const viewState = {longitude: 0, latitude: 0, zoom, pitch: 50, bearing: 0};
      const viewport = view.makeViewport({width: SIZE, height: SIZE, viewState})!;
      const picks: boolean[] = [];
      // The second building is at the mirror image of the place that the first one moves to.
      const image = await draw(
        [terrain, getBuilding('moved', [0, 0], [-30, 12]), getBuilding('reference', [30, 12], [0, 0])],
        {
          view,
          viewState,
          inspect: async deck => {
            for (const place of [[-30, 12], [0, 0]]) {
              const [longitude, latitude] = getRing(place, 0)[0];
              const [x, y] = viewport.project([longitude, latitude, groundHeight + buildingHeight]);
              picks.push(Boolean(await deck.pickObjectAsync({x, y})));
            }
          }
        }
      );
      const isDrawn = (x: number, y: number) => pixel(image, x, y)[0] < 128;
      let drawn = 0;
      let different = 0;
      for (let y = 0; y < SIZE; y++) {
        for (let x = 0; x < CENTER; x++) {
          const isReference = isDrawn(SIZE - 1 - x, y);
          drawn += Number(isReference);
          different += Number(isReference !== isDrawn(x, y));
        }
      }
      expect(drawn, 'pixels of the reference').toBeGreaterThan(200);
      expect(different / drawn, 'part of the pixels that are different').toBeLessThan(0.05);
      expect(picks, 'the building is at the new place, and not at the original one').toEqual([true, false]);
    });

    test('circle-translate hides a billboard moved behind the globe', async () => {
      const view = new GlobeView({id: 'translate-globe-limb'});
      const viewState = {longitude: 0, latitude: 0, zoom: -1, minZoom: -1};
      // The elevated point is visible across the limb. Moving it east puts it behind the globe.
      const point = feature({type: 'Point', coordinates: [86, 0, 100_000]});
      const renderCircle = (offset: [number, number]) =>
        draw(
          vectorTile(
            {type: 'circle', paint: {'circle-radius': 8, 'circle-translate': offset}},
            [point],
            deviceType,
            0,
            'globe'
          ),
          {view, viewState}
        );

      getFootprint(await renderCircle([0, 0]));
      const translated = await renderCircle([12, 0]);
      expect(translated.data.every(channel => channel === 255), 'no pixels drawn').toBe(true);
    });
  });

  // A software renderer needs seconds to compile new shaders. So each test draws one frame with all its features.
  describe(`${deviceType}: translate on a globe`, () => {
    const RADIANS = Math.PI / 180;
    const view = new GlobeView({id: 'translate-on-globe', resolution: 10});
    type Camera = {longitude: number; latitude: number; zoom: number; bearing?: number; minZoom?: number};
    // The horizon is 80 degrees from the center of this view. East is up on the canvas.
    const FAR_CAMERA = {longitude: 0, latitude: 0, zoom: -1, minZoom: -1, bearing: 90};
    /** The longitudes of a place in front of the horizon and of a place behind it. */
    const [FRONT, BACK] = [60, 110];

    /** The pixels of a Web Mercator map for degrees of the longitude. */
    const getPixels = (degrees: number, zoom: number) => (degrees / 360) * 512 * 2 ** zoom;

    /**
     * Where MapLibre GL JS moves a place: by an offset in the pixels of a Web Mercator map at the zoom of
     * the view, x east and y south.
     */
    function getMovedPlace([longitude, latitude]: number[], [x, y]: number[], zoom: number): number[] {
      const degrees = 1 / getPixels(1, zoom);
      const mercatorY = Math.asinh(Math.tan(latitude * RADIANS)) - y * degrees * RADIANS;
      return [longitude + x * degrees, Math.atan(Math.sinh(mercatorY)) / RADIANS];
    }

    /** The place on the canvas of a longitude and latitude. */
    const project = ([longitude, latitude]: number[], viewState: Camera): number[] =>
      view.makeViewport({width: SIZE, height: SIZE, viewState})!.project([longitude, latitude]);

    /** Draws features on a globe, each with its own style layer. */
    const drawOnGlobe = (
      features: {type: string; paint: object; layout?: object; geometry: object}[],
      viewState: Camera,
      terrain?: {source: object}
    ) =>
      draw(
        [
          new BasemapLayer({
            id: 'basemap',
            mode: 'globe',
            style: {
              version: 8,
              sources: {
                ...Object.fromEntries(
                  features.map(({geometry}, index) => [
                    `feature-${index}`,
                    {type: 'geojson', data: feature(geometry)}
                  ])
                ),
                ...(terrain && {terrain: terrain.source})
              },
              ...(terrain && {terrain: {source: 'terrain'}}),
              layers: features.map(({type, paint, layout = {}}, index) => ({
                id: `feature-${index}`,
                source: `feature-${index}`,
                type,
                paint,
                layout
              }))
            }
          } as any)
        ],
        {view, viewState}
      );

    test('fills and circles move on the sphere, over the horizon and back', async () => {
      const offset = getPixels(BACK - FRONT, FAR_CAMERA.zoom);
      const getCircle = (color: Color, place: number[], x: number, alignment: string) => ({
        type: 'circle',
        paint: {
          'circle-color': color,
          'circle-radius': 5,
          'circle-pitch-alignment': alignment,
          'circle-translate': [x, 0]
        },
        geometry: {type: 'Point', coordinates: place}
      });
      const getFill = (color: Color, longitude: number, x: number) => ({
        type: 'fill',
        paint: {'fill-color': color, 'fill-translate': [x, 0]},
        geometry: {
          type: 'Polygon',
          coordinates: [
            [[-7, 18], [7, 18], [7, 32], [-7, 32], [-7, 18]].map(([east, latitude]) => [longitude + east, latitude])
          ]
        }
      });
      const image = await drawOnGlobe(
        [
          getFill('red', FRONT, offset),
          getFill('lime', BACK, -offset),
          getCircle('red', [FRONT, -25], offset, 'viewport'),
          getCircle('red', [FRONT, 0], offset, 'map'),
          getCircle('lime', [BACK, -25], -offset, 'viewport'),
          getCircle('lime', [BACK, 0], -offset, 'map'),
          {
            type: 'circle',
            paint: {'circle-color': 'lime', 'circle-radius': 3, 'circle-translate': [0, 40]},
            geometry: {type: 'Point', coordinates: [0, 0]}
          }
        ],
        FAR_CAMERA
      );
      expect(getColorCenter(image, 'red', [CENTER, CENTER], SIZE).coverage, 'behind the horizon').toBe(0);
      const fill = getColorOffset(image, 'lime', project([FRONT, 25], FAR_CAMERA));
      expect(Math.hypot(...fill), `offset of the fill ${fill}`).toBeLessThan(1);
      for (const latitude of [-25, 0]) {
        const moved = getColorOffset(image, 'lime', project([FRONT, latitude], FAR_CAMERA), 7);
        expect(Math.hypot(...moved), `offset of the circle at ${latitude}: ${moved}`).toBeLessThan(1);
      }
      const circlePlace = getMovedPlace([0, 0], [0, 40], FAR_CAMERA.zoom);
      const circle = getColorOffset(image, 'lime', project(circlePlace, FAR_CAMERA));
      // The ground can hide the inner half of a circle.
      expect(Math.hypot(...circle), `offset of the circle ${circle}`).toBeLessThan(2);
    });

    test('a text and an icon move over the horizon and back, and a text has the direction of its place', async () => {
      // The images have a gap: a pixel at the edge of an icon can take color from the next image.
      const squares = new OffscreenCanvas(24, 8);
      const context = squares.getContext('2d')!;
      for (const [index, color] of ['red', 'lime'].entries()) {
        context.fillStyle = color;
        context.fillRect(index * 16, 0, 8, 8);
      }
      const spriteAtlases = [
        {
          id: 'default',
          image: squares.transferToImageBitmap(),
          mapping: getSpriteIconMapping({
            red: {x: 0, y: 0, width: 8, height: 8},
            lime: {x: 16, y: 0, width: 8, height: 8}
          })
        }
      ];
      /** Symbols with a color that move to the east by an offset in degrees. */
      const getSymbols = (id: string, color: Color, degrees: number, places: {text: number[]; icon?: number[]}) => {
        const offset = getPixels(degrees, FAR_CAMERA.zoom);
        return new MVTLabelLayer({
          id,
          zoom: FAR_CAMERA.zoom,
          mode: 'globe',
          config: {labels: true},
          styleLayer: {
            layout: {
              'text-field': ['get', 'text'],
              'text-size': 14,
              'text-rotation-alignment': 'map',
              'text-pitch-alignment': 'viewport',
              'text-allow-overlap': true,
              'icon-image': ['get', 'icon'],
              'icon-allow-overlap': true
            },
            paint: {
              // With the anchor `viewport`, an offset to the top of the canvas goes east here.
              'text-translate': [0, -offset],
              'text-translate-anchor': 'viewport',
              'icon-translate': [offset, 0]
            }
          },
          textColor: color === 'red' ? [255, 0, 0, 255] : [0, 255, 0, 255],
          spriteAtlases,
          data: Object.entries(places).map(([part, coordinates]) => ({
            ...feature({type: 'Point', coordinates}),
            properties: part === 'text' ? {text: 'L'} : {icon: color}
          }))
        } as any);
      };
      const image = await draw(
        [
          getSymbols('hidden', 'red', FRONT - BACK, {text: [-FRONT, -25], icon: [-FRONT, 25]}),
          // Behind the horizon, east has the opposite direction on the canvas.
          getSymbols('from-behind', 'lime', BACK - FRONT, {text: [-BACK, 0], icon: [-BACK, 25]}),
          getSymbols('from-the-front', 'lime', 20, {text: [FRONT - 20, 0]})
        ],
        {view, viewState: FAR_CAMERA}
      );
      expect(getColorCenter(image, 'red', [CENTER, CENTER], SIZE).coverage, 'behind the horizon').toBe(0);
      const icon = getColorOffset(image, 'lime', project([-FRONT, 25], FAR_CAMERA), 6);
      expect(Math.hypot(...icon), `offset of the icon ${icon}`).toBeLessThan(1);
      const text = getColorOffset(image, 'lime', project([-FRONT, 0], FAR_CAMERA), 8);
      const reference = getColorOffset(image, 'lime', project([FRONT, 0], FAR_CAMERA), 8);
      const difference = Math.hypot(text[0] - reference[0], text[1] - reference[1]);
      expect(difference, `offsets of the texts ${text}; ${reference}`).toBeLessThan(1);
    });

    test('a circle on the ground keeps its size when it moves to the north', async () => {
      const camera = {longitude: 0, latitude: 58, zoom: 2};
      const offset = [0, -80];
      const getCircle = (color: Color, coordinates: number[], translate: number[]) => ({
        type: 'circle',
        paint: {
          'circle-color': color,
          'circle-radius': 14,
          'circle-pitch-alignment': 'map',
          'circle-translate': translate
        },
        geometry: {type: 'Point', coordinates}
      });
      const image = await drawOnGlobe(
        [
          getCircle('red', [-6, 50], offset),
          getCircle('lime', getMovedPlace([6, 50], offset, camera.zoom), [0, 0])
        ],
        camera
      );
      const [moved, reference] = (['red', 'lime'] as const).map(
        color => getColorCenter(image, color, [CENTER, CENTER], SIZE).coverage
      );
      // The two places are on a circle of latitude. A shape of the map has 0.68 times its area there.
      expect(moved / reference, `areas ${moved}; ${reference}`).toBeGreaterThan(0.97);
      expect(moved / reference, `areas ${moved}; ${reference}`).toBeLessThan(1.03);
    });

    test('just below zoom 12, a circle moves exactly', async () => {
      // A pixel is 1.6e-6 radii of the globe here, and a 32-bit number of the size 1 has steps of 6e-8. On a
      // software renderer, the errors of the sine and the cosine move all features by more than 10 pixels. So the
      // reference is a circle without an offset at the moved place, over the moved circle. The center of the ring
      // that stays visible shows a difference between the two circles 2.3 times larger.
      const camera = {longitude: 45, latitude: 60, zoom: 11.9};
      const offset = [45, -40];
      const image = await drawOnGlobe(
        [
          {
            type: 'circle',
            paint: {'circle-color': 'red', 'circle-radius': 12, 'circle-translate': offset},
            geometry: {type: 'Point', coordinates: [45, 60]}
          },
          {
            type: 'circle',
            paint: {'circle-color': 'lime', 'circle-radius': 9},
            geometry: {type: 'Point', coordinates: getMovedPlace([45, 60], offset, camera.zoom)}
          }
        ],
        camera
      );
      const ring = getColorOffset(image, 'red', [CENTER, CENTER], SIZE);
      const reference = getColorOffset(image, 'lime', [CENTER, CENTER], SIZE);
      const difference = Math.hypot(ring[0] - reference[0], ring[1] - reference[1]) / 2.3;
      // The place of the reference has a rounding error of about 0.1 pixels on a software renderer.
      expect(difference, `offsets ${ring}; ${reference}`).toBeLessThan(0.25);
    });

    // On WebGL, deck.gl calculates the position of a circle or a symbol on a terrain a second time.
    test.skipIf(deviceType === 'webgpu')('a terrain keeps the translation of a text and of a circle', async () => {
      const camera = {longitude: 45, latitude: 52, zoom: 1};
      const offset = [0, 40];
      const canvas = new OffscreenCanvas(32, 32);
      const context = canvas.getContext('2d')!;
      // The color of 0 meters.
      context.fillStyle = 'rgb(128, 0, 0)';
      context.fillRect(0, 0, 32, 32);
      const bytes = new Uint8Array(await (await canvas.convertToBlob({type: 'image/png'})).arrayBuffer());
      const image = await drawOnGlobe(
        [
          {
            type: 'symbol',
            paint: {'text-color': 'red', 'text-translate': offset},
            layout: {'text-field': 'X', 'text-size': 14, 'text-allow-overlap': true},
            geometry: {type: 'Point', coordinates: [45, 52]}
          },
          {
            type: 'circle',
            paint: {'circle-color': 'lime', 'circle-radius': 5, 'circle-translate': offset},
            geometry: {type: 'Point', coordinates: [30, 52]}
          }
        ],
        camera,
        {
          source: {
            type: 'raster-dem',
            tiles: [`data:image/png;base64,${btoa(String.fromCharCode(...bytes))}`],
            encoding: 'terrarium',
            tileSize: 256
          }
        }
      );
      const [textPlace, circlePlace] = [45, 30].map(longitude =>
        project(getMovedPlace([longitude, 52], offset, camera.zoom), camera)
      );
      const text = getColorOffset(image, 'red', textPlace, SIZE);
      expect(Math.hypot(...text), `offset of the text ${text}`).toBeLessThan(3);
      const circle = getColorOffset(image, 'lime', circlePlace, SIZE);
      expect(Math.hypot(...circle), `offset of the circle ${circle}`).toBeLessThan(2);
    });
  });
}
