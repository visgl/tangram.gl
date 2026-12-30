// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {
  type Deck,
  MapView,
  _GlobeView as GlobeView,
  type View
} from '@deck.gl/core';
import {CollisionFilterExtension, DataFilterExtension} from '@deck.gl/extensions';
import {describe, expect, test, vi} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {getGlobePlanePoint, getGlobePlaneZoom} from '../src/globe-line-glyph-extension';
import {getPlanePerspective, getSymbolReferenceDepth} from '../src/symbol-perspective-extension';
import {TerrainTileLayer} from '../src/terrain-layer';
import {type BackendPaintTestOptions, createBackendRenderer, SIZE} from './backend-paint-tests';
import {getColorBox} from './covered-box';

/**
 * The tests of labels along lines on a globe, for one GPU backend. The browser suite of this module
 * runs them on WebGL, and the rendering suite on WebGL and WebGPU. The comparisons with MapLibre GL
 * JS in `reference-render` test the text itself.
 *
 * A label covers a part of the map. On a globe, it covers the same part of the sphere, whose place
 * on the screen the tests calculate. So they do not depend on the font.
 */

/** The whole globe is in the picture, with a radius of about 50 pixels. */
const VIEW_STATE = {longitude: 0, latitude: 0, zoom: -0.7};
/** The ends of a label near the edge of the globe are thin. */
export const PIXEL_RATIO = 4;

export type Label = {
  color: string;
  /** The place of the label, in the middle of its line. */
  position: [number, number];
  /** `text-translate`, x east and y south. */
  translate: [number, number];
  /** The line, when it does not go to the east. */
  line?: [number, number][];
  /** More layout properties. */
  layout?: Record<string, unknown>;
};
/** The place of a label in the list is that of its color in red, green and blue. */
const LABELS: Label[] = [
  // Near the edge of the globe, where it is narrow. All of it is before the horizon: a corner that the
  // horizon cuts can be thinner than a pixel.
  {color: '#ff0000', position: [35, 45], translate: [0, 0]},
  {color: '#00ff00', position: [0, 0], translate: [3, 6]},
  // The place is behind the globe, and an end of the label is before the horizon.
  {color: '#0000ff', position: [-88, 0], translate: [0, 0]}
];

const LETTERS = 'HHHHHHHH';

/** The height of the ground in the DEM tiles, in meters. */
const GROUND = 1000;

/** Serves DEM tiles of a flat ground. */
async function fetchGround(): Promise<Response> {
  const canvas = new OffscreenCanvas(256, 256);
  const context = canvas.getContext('2d')!;
  // Terrarium: the height is red * 256 + green + blue / 256 - 32768.
  context.fillStyle = `rgb(${128 + Math.floor(GROUND / 256)}, ${GROUND % 256}, 0)`;
  context.fillRect(0, 0, 256, 256);
  return new Response(await canvas.convertToBlob({type: 'image/png'}));
}

/** A style with a wide halo that fills the spaces between the letters. */
export function getStyle(labels: Label[]): any {
  return {
    version: 8,
    sources: Object.fromEntries(
      labels.map(({color, position: [longitude, latitude], line}) => [
        color,
        {
          type: 'geojson',
          data: {
            type: 'Feature',
            properties: {color},
            geometry: {
              type: 'LineString',
              coordinates: line ?? [-60, 60].map(x => [longitude + x, latitude])
            }
          }
        }
      ])
    ),
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#000000'}},
      ...labels.map(({color, translate, layout}) => ({
        id: color,
        type: 'symbol',
        source: color,
        layout: {
          'symbol-placement': 'line-center',
          'text-field': LETTERS,
          'text-size': 7,
          // On the screen, the end of a label behind the globe can be right of its start.
          'text-keep-upright': false,
          'text-allow-overlap': true,
          ...layout
        },
        paint: {
          'text-color': color,
          'text-halo-color': color,
          'text-halo-width': 1.5,
          'text-translate': translate
        }
      }))
    ]
  };
}

/** Points of the map that a green label covers in a picture, in pixels from the center. */
function getCoveredPoints({data, width}: ImageData): [number, number][] {
  const points: [number, number][] = [];
  for (let index = 0; index < data.length / 4; index++) {
    if (data[index * 4 + 1] >= 128) {
      const place = [index % width, Math.floor(index / width)];
      points.push(place.map(i => (i + 0.5) / PIXEL_RATIO - SIZE / 2) as [number, number]);
    }
  }
  return points;
}

/**
 * The box on the screen of the part of a globe that a label covers. `points` are the points of the
 * map that it covers, in pixels from its place. `height` is that of the ground, in meters.
 */
export function getBoxOnGlobe(
  viewport: any,
  {position, translate}: Label,
  points: [number, number][],
  height = 0
): number[] {
  const m = viewport.pixelProjectionMatrix as number[];
  const project = ([x, y, z]: number[]) =>
    [0, 1, 3].map(row => m[row] * x + m[row + 4] * y + m[row + 8] * z + m[row + 12]);
  const place = viewport.projectPosition([...position, height]);
  // A terrain does not change the size of a label.
  const zoom = getGlobePlaneZoom(place, (viewport.scale * Math.hypot(...place)) / 256);
  const anchor = getGlobePlanePoint(place, translate, zoom);
  const scale = getPlanePerspective(getSymbolReferenceDepth(viewport), project(anchor)[2]);
  const isVisible = ([x, y, z]: number[]) => {
    const depths = viewport.viewProjectionMatrix as number[];
    const [cx, cy, cz] = viewport.cameraPosition;
    // The last row of the matrix is 0, 0, 0, 1 for parallel rays.
    return depths[3] === 0 && depths[7] === 0 && depths[11] === 0
      ? x * depths[2] + y * depths[6] + z * depths[10] < 0
      : x * cx + y * cy + z * cz > x * x + y * y + z * z;
  };
  const result = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of points) {
    const point = getGlobePlanePoint(anchor, [x * scale, y * scale], zoom);
    if (isVisible(point)) {
      const [px, py, w] = project(point);
      result[0] = Math.min(result[0], px / w);
      result[1] = Math.min(result[1], py / w);
      result[2] = Math.max(result[2], px / w);
      result[3] = Math.max(result[3], py / w);
    }
  }
  return result;
}

/**
 * The part of the map that a label with `size` covers along a line to the north. `points` are the part
 * that it covers along a line to the east. As in MapLibre GL JS, the distances between the letters are
 * those of a map, and each letter has the same size on the sphere.
 */
function turnLettersNorth(
  viewport: any,
  {position}: Label,
  points: [number, number][],
  size: number
): [number, number][] {
  const place: number[] = viewport.projectPosition([...position, 0]);
  const zoom = getGlobePlaneZoom(place, viewport.scale);
  const x = points.map(point => point[0]);
  const [left, right] = [Math.min(...x), Math.max(...x)];
  const advance = (right - left) / LETTERS.length;
  return points.map(([along, down]) => {
    const letter = Math.min(LETTERS.length - 1, Math.floor((along - left) / advance));
    const center = left + (letter + 0.5) * advance;
    const [px, py] = getGlobePlanePoint(place, [0, -center * size], zoom);
    // A pixel of the map covers more of the sphere nearer to the equator.
    const scale = Math.hypot(px, py) / Math.hypot(place[0], place[1]);
    return [(down * size) / scale, -(center + (along - center) / scale) * size];
  });
}

/** Compares the box of the label with a color of a picture to `expected`, and returns it. */
export function expectBox(image: ImageData, channel: number, expected: number[]): number[] {
  const drawn = getColorBox(image, channel).map(value => value / PIXEL_RATIO);
  const message = JSON.stringify({channel, drawn, expected});
  for (const [k, value] of expected.entries()) {
    expect(Math.abs(drawn[k] - value), message).toBeLessThan(1);
  }
  return drawn;
}

/**
 * Picks the label in the middle of a box. Returns its color, and the distance of the picked place from
 * the center of the globe, in units of the radius of the globe.
 */
export async function pickLabel(
  deck: Deck<any>,
  box: number[]
): Promise<{color: string; distance: number}> {
  const [x, y] = [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
  const info = (await deck.pickObjectAsync({x, y, radius: 0, unproject3D: true}))!;
  // Without a depth, a pick gives two numbers.
  expect(info.coordinate).toHaveLength(3);
  const place = deck.getViewports()[0].projectPosition(info.coordinate!);
  return {color: info.object.properties.color, distance: Math.hypot(...place) / 256};
}

type StyleRenderOptions = {
  view?: View | null;
  viewState?: Record<string, number>;
  props?: Record<string, unknown>;
};

/** Returns a function that draws a style, on a map in the default view. */
export function createStyleRenderer(options: BackendPaintTestOptions) {
  const render = createBackendRenderer(options);
  return async (
    style: any,
    {view = null, viewState = VIEW_STATE, props = {}}: StyleRenderOptions = {}
  ) => {
    const layer = new BasemapLayer({
      id: 'basemap',
      mode: view ? 'globe' : 'map',
      style,
      labelPlacementInterval: 0,
      pickable: true,
      ...props
    });
    let deck: Deck<any> | null = null;
    const image = await render([layer], {
      view: view ?? new MapView({id: 'map'}),
      viewState,
      pixelRatio: PIXEL_RATIO,
      inspect: current => {
        deck = current;
      }
    });
    return {image, deck: deck!};
  };
}

/** Draws a style on a terrain with a flat ground. Also returns the height of the ground, in meters. */
export async function drawOnTerrain(
  draw: ReturnType<typeof createStyleRenderer>,
  style: any,
  exaggeration: number,
  options: StyleRenderOptions
) {
  const dem = {type: 'raster-dem', tiles: ['https://dem.test'], encoding: 'terrarium', maxzoom: 0};
  const terrain = {source: 'dem', exaggeration};
  const {image, deck} = await draw(
    {...style, sources: {...style.sources, dem}, terrain},
    {...options, props: {loadOptions: {fetch: fetchGround}}}
  );
  return {image, deck, height: GROUND * exaggeration};
}

/** Draws the text of the labels on a map, where it goes to the east. Returns what it covers. */
export async function drawFlatLabel(
  draw: ReturnType<typeof createStyleRenderer>,
  layout?: Label['layout']
): Promise<[number, number][]> {
  const {image} = await draw(getStyle([{...LABELS[1], translate: [0, 0], layout}]));
  return getCoveredPoints(image);
}

/** Registers the tests of labels along lines on a globe for one GPU backend. */
export function defineGlobeLineLabelTests(options: BackendPaintTestOptions): void {
  const draw = createStyleRenderer(options);

  describe(`${options.deviceType}: labels along lines on a globe`, () => {
    let flatPoints: [number, number][] | null = null;
    /** All tests use the same text, so one flat picture is enough. */
    const getFlatPoints = async () => (flatPoints ??= await drawFlatLabel(draw));

    test('have their place in the middle, on a map', async () => {
      const x = (await getFlatPoints()).map(point => point[0]);
      const [left, right] = [Math.min(...x), Math.max(...x)];
      expect(right - left).toBeGreaterThan(30);
      expect(Math.abs(left + right)).toBeLessThan(1);
    });

    test.each([
      // `text-translate` needs other shaders, so only one picture has the moved label.
      ['perspective', false, [0, 2]],
      ['parallel rays', true, [0, 1, 2]]
    ])('lie on the sphere, and end at the horizon (%s)', async (_, orthographic, channels) => {
      const points = await getFlatPoints();
      const view = new GlobeView({id: 'globe', orthographic} as any);
      const style = getStyle(channels.map(channel => LABELS[channel]));
      const {image, deck} = await draw(style, {view});
      const viewport = deck.getViewports()[0];
      for (const channel of channels) {
        const label = LABELS[channel];
        const drawn = expectBox(image, channel, getBoxOnGlobe(viewport, label, points));
        // It is picked where it is drawn.
        const {color, distance} = await pickLabel(deck, drawn);
        expect(color).toBe(label.color);
        expect(Math.abs(distance - 1)).toBeLessThan(0.01);
      }
    });

    const globeView = new GlobeView({id: 'globe'});
    const getProps = (props: Record<string, unknown>) => ({
      getStyleLayerProps: ({type}: {type: string}) => (type === 'symbol' ? props : null)
    });

    test('have the size that a DataFilterExtension gives', async () => {
      const points = await getFlatPoints();
      const props = getProps({
        extensions: [new DataFilterExtension({filterSize: 1})],
        // In the middle of the soft edge: the label has half of its size.
        getFilterValue: 0.5,
        filterRange: [0, 2],
        filterSoftRange: [1, 2],
        filterTransformColor: false
      });
      // To the north, where the scale of a map changes along the label.
      const label: Label = {
        color: '#00ff00',
        // The middle of the line on a map.
        position: [0, 62.196],
        translate: [0, 0],
        line: [[0, 20], [0, 80]]
      };
      const {image, deck} = await draw(getStyle([label]), {view: globeView, props});
      const viewport = deck.getViewports()[0];
      const northPoints = turnLettersNorth(viewport, label, points, 0.5);
      expectBox(image, 1, getBoxOnGlobe(viewport, label, northPoints));
    });

    test('hide each other by the priorities of a CollisionFilterExtension', async () => {
      // Two labels of one layer at the same place. The label that is drawn first has the priority.
      const style = getStyle([{color: '#ff0000', position: [0, 0], translate: [0, 0]}]);
      const feature = style.sources['#ff0000'].data;
      style.sources['#ff0000'].data = {
        type: 'FeatureCollection',
        features: ['#ff0000', '#00ff00'].map(color => ({...feature, properties: {color}}))
      };
      Object.assign(style.layers[1].paint, {
        'text-color': ['get', 'color'],
        'text-halo-color': ['get', 'color']
      });
      const props = getProps({
        extensions: [new CollisionFilterExtension()],
        getCollisionPriority: ({properties}: any) => (properties.color === '#00ff00' ? 1 : 0),
        // The extension draws the collision map at each frame, also after the label placement.
        transitions: {}
      });
      const {image} = await draw(style, {view: globeView, props});
      const [left, , right] = getColorBox(image, 1);
      expect((right - left) / PIXEL_RATIO).toBeGreaterThan(10);
      expect(getColorBox(image, 0)).toEqual([Infinity, Infinity, -Infinity, -Infinity]);
    });
  });
}

/**
 * Registers the test on a terrain for one GPU backend. It is apart: on the software renderer, the
 * first frame with a terrain is slow on WebGPU.
 */
export function defineGlobeLineLabelTerrainTests(options: BackendPaintTestOptions): void {
  const draw = createStyleRenderer(options);

  test(`${options.deviceType}: labels along lines lie on the terrain of a globe`, async () => {
    const points = await drawFlatLabel(draw);
    const label: Label = {color: '#00ff00', position: [20, 30], translate: [0, 0]};
    // The ground is about 10% of the radius of the globe above it.
    const view = new GlobeView({id: 'globe'});
    const {image, deck, height} = await drawOnTerrain(draw, getStyle([label]), 640, {view});
    const viewport = deck.getViewports()[0];
    const drawn = expectBox(image, 1, getBoxOnGlobe(viewport, label, points, height));
    // `BasemapLayer` takes a picked place to the surface. Without this, it is where the shader drew it.
    const surface = vi.spyOn(TerrainTileLayer.prototype, 'unprojectOnSurface').mockReturnValue(null);
    const {distance} = await pickLabel(deck, drawn).finally(() => surface.mockRestore());
    const ground = viewport.projectPosition([0, 0, height]);
    expect(Math.abs(distance - Math.hypot(...ground) / 256)).toBeLessThan(0.01);
  });
}
