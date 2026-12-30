// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {type Deck, MapView, _GlobeView as GlobeView, type View} from '@deck.gl/core';
import {afterEach, describe, expect, test} from 'vitest';
import {BasemapLayer, type BasemapLayerProps} from '../src/basemap-layer';
import {type BackendPaintTestOptions, createBackendRenderer, SIZE} from './backend-paint-tests';
import {box} from './fill-style-tests';

/**
 * The tests of `fill-extrusion-opacity`, for one GPU backend. The browser suite of this module
 * runs them on WebGL, and the rendering suite on WebGL and WebGPU.
 */

/** The zoom that the coordinates and heights below are for. */
const ZOOM = 16;

/** Black buildings around `[longitude, 0]`, which hide each other, at the scale of `zoom`. */
function createBuildings(zoom: number, longitude = 0): any[] {
  const scale = 2 ** (ZOOM - zoom);
  const building = (
    [west, south, east, north]: number[],
    height: number,
    courtyard?: number[]
  ) => {
    const at = ([w, s, e, n]: number[]) =>
      box(longitude + w * scale, s * scale, longitude + e * scale, n * scale);
    const feature = at([west, south, east, north]);
    const [outer] = feature.geometry.coordinates;
    const holes = courtyard ? [[...at(courtyard).geometry.coordinates[0]].reverse()] : [];
    return {
      type: 'Feature',
      geometry: {type: 'Polygon', coordinates: [outer, ...holes]},
      properties: {height: height * scale}
    };
  };
  return [
    building([-0.0002, -0.00045, 0.0001, -0.0003], 20),
    // In four tiles, about a courtyard.
    building([-0.0003, -0.0002, 0.0003, 0.0002], 25, [-0.0002, -0.0001, 0.0002, 0.0001]),
    // The same building twice: its surfaces are at the same depth.
    building([-0.0001, 0.0003, 0.0003, 0.00045], 50),
    building([-0.0001, 0.0003, 0.0003, 0.00045], 50)
  ];
}

type Paint = Record<string, unknown>;

/** Black buildings, those that the opacity of 0.5 makes translucent, and white buildings. */
const BLACK: Paint = {'fill-extrusion-color': '#000000'};
const HALF_BLACK: Paint = {...BLACK, 'fill-extrusion-opacity': 0.5};
const WHITE: Paint = {'fill-extrusion-color': '#ffffff'};

/** The GeoJSON sources of a style, by their ids. */
const createSources = (features: Record<string, any[]>) =>
  Object.fromEntries(
    Object.entries(features).map(([id, list]) => [
      id,
      {type: 'geojson', data: {type: 'FeatureCollection', features: list}}
    ])
  );

/** Buildings on a white map, with a style layer for each of `layers`: its source and its paint. */
function createBasemap(
  sources: Record<string, unknown>,
  layers: [source: string, paint: Paint][],
  props: Partial<BasemapLayerProps> = {}
): BasemapLayer {
  return new BasemapLayer({
    id: 'basemap',
    mode: 'map',
    style: {
      version: 8,
      transition: {duration: 0, delay: 0},
      sources,
      layers: [
        {id: 'background', type: 'background', paint: {'background-color': '#ffffff'}},
        ...layers.map(([source, paint], index) => ({
          id: `buildings-${index}`,
          type: 'fill-extrusion',
          source,
          paint: {'fill-extrusion-height': ['get', 'height'], ...paint}
        }))
      ]
    },
    ...props
  } as BasemapLayerProps);
}

/**
 * The number of pixels that are darker than one black surface at half opacity on white: 128 or a little
 * more. Two surfaces are 64.
 */
const countDarkPixels = (data: Uint8ClampedArray) =>
  data.filter((channel, index) => index % 4 === 0 && channel <= 120).length;

/** The steps from a pixel to its four neighbors in the data of an image. */
const NEIGHBORS = [-4, 4, -4 * SIZE, 4 * SIZE];

/** The pixels between four black ones, as the places of their red channels. */
function getInnerPixels(data: Uint8ClampedArray): number[] {
  const places = Array.from({length: SIZE * (SIZE - 2)}, (_, pixel) => 4 * (SIZE + pixel));
  return places.filter(index => NEIGHBORS.every(step => data[index + step] <= 12));
}

/** A view of the buildings at some places. Four tiles meet in its center. */
type BuildingView = {
  name: string;
  zoom: number;
  longitude: number;
  /** The places of the buildings. */
  longitudes: number[];
  view: () => View;
  pitch: number;
  props?: Partial<BasemapLayerProps>;
};

const MAP: BuildingView = {
  name: 'a map',
  zoom: ZOOM,
  longitude: 0,
  longitudes: [0],
  view: () => new MapView({id: 'opacity-map'}),
  pitch: 55
};

const WORLD_COPIES: BuildingView = {
  name: 'world copies',
  zoom: 5,
  longitude: 180,
  longitudes: [179, -179],
  view: () => new MapView({id: 'opacity-copies', repeat: true}),
  pitch: 55
};

/**
 * The tiles of a globe are not clipped: a building in two tiles draws in both. Four tiles meet at this
 * longitude. They also meet at 0, but deck.gl cuts a polygon on a globe at each 10 degrees, and where
 * two cuts cross in a courtyard, math.gl 5.0.7 can add a wall to it.
 */
const GLOBE: BuildingView = {
  name: 'a globe',
  zoom: 5,
  longitude: 22.5,
  longitudes: [22.5],
  view: () => new GlobeView({id: 'opacity-globe', resolution: 10}),
  pitch: 40,
  props: {mode: 'globe'}
};

/** Registers the `fill-extrusion-opacity` tests for one GPU backend. */
export function defineExtrusionOpacityTests(options: BackendPaintTestOptions): void {
  const {deviceType} = options;
  const render = createBackendRenderer(options);

  describe(`${deviceType}: fill-extrusion-opacity`, () => {
    let deck: Deck<any> | null = null;

    afterEach(() => {
      deck = null;
    });

    /**
     * Returns a function that draws the buildings of a view with a style layer for each paint. One Deck
     * draws all frames of a test: a software GPU needs seconds for the shaders of a new one.
     */
    function createDraw({zoom, longitude, longitudes, view, pitch, props}: BuildingView) {
      const sources = createSources({
        buildings: longitudes.flatMap(place => createBuildings(zoom, place))
      });
      // In this direction, a tile hides one that draws before it, and another one that draws after it.
      const viewState = {longitude, latitude: 0, zoom, pitch, bearing: 45};
      deck?.setProps({views: view(), initialViewState: viewState});
      return (...paints: Paint[]) =>
        render([createBasemap(sources, paints.map(paint => ['buildings', paint]), props)], {
          view: view(),
          viewState,
          update: true,
          inspect: current => {
            deck = current;
          }
        });
    }

    test('colors only the closest surface of each style layer', async () => {
      const draw = createDraw(MAP);
      const {data: opaque} = await draw(BLACK);
      const {data: half} = await draw(HALF_BLACK);
      // A style layer draws over the same buildings of the layers below it.
      const {data: top} = await draw(WHITE, HALF_BLACK, WHITE);
      const {data: twice} = await draw(WHITE, HALF_BLACK, HALF_BLACK);

      expect(countDarkPixels(half), 'pixels with two surfaces').toBe(0);
      // At the edges of a surface, antialiasing mixes the colors of two surfaces.
      const inside = getInnerPixels(opaque).filter(index =>
        NEIGHBORS.every(step => Math.abs(top[index + step] - top[index]) <= 4)
      );
      expect(inside.length).toBeGreaterThan(1000);
      expect(inside.filter(index => half[index] > 140).length, 'pixels without a color').toBe(0);
      const wrongPixels = inside.filter(
        index => Math.abs(twice[index] - (top[index] + 3 * opaque[index]) / 4) > 4
      );
      expect(wrongPixels.length, 'pixels with a wrong color of three style layers').toBe(0);
    });

    test('colors only the closest surface in world copies and on a globe', async () => {
      for (const buildingView of [WORLD_COPIES, GLOBE]) {
        const {name} = buildingView;
        const draw = createDraw(buildingView);
        const {data: opaque} = await draw(BLACK);
        const {data: half} = await draw(HALF_BLACK);
        expect(countDarkPixels(half), `${name}: pixels with two surfaces`).toBe(0);
        const inside = getInnerPixels(opaque);
        expect(inside.length).toBeGreaterThan(1000);
        const emptyPixels = inside.filter(index => half[index] > 140);
        expect(emptyPixels.length, `${name}: pixels without a color`).toBe(0);
      }
    });

    test('with opacity 0, draws nothing and hides nothing', async () => {
      const [, near, , far] = createBuildings(ZOOM);
      const sources = createSources({near: [near], far: [far]});
      const viewState = {longitude: 0, latitude: 0, zoom: ZOOM, pitch: 55, bearing: 0};
      const draw = (...layers: [string, Paint][]) =>
        render([createBasemap(sources, layers)], {
          view: new MapView({id: 'opacity-zero'}),
          viewState,
          update: true
        });
      const farAlone = await draw(['far', BLACK]);
      expect(countDarkPixels(farAlone.data)).toBeGreaterThan(500);
      const both = await draw(['near', {...BLACK, 'fill-extrusion-opacity': 0}], ['far', BLACK]);
      const changed = both.data.filter((value, index) => value !== farAlone.data[index]);
      expect(changed.length).toBe(0);
    });
  });
}
