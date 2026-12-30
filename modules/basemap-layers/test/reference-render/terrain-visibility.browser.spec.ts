// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * Behind the ground of a style's `terrain`, icons and circles fade and then disappear as in MapLibre GL JS.
 * Both renderers draw icons and circles on the slopes of four ridges, and the opacities at their centers are
 * compared. With `VITE_TERRAIN_VISIBILITY_OUTPUT=1`, a comparison image and the measured values are written
 * to `__output__/`.
 *
 * There is no comparison on a globe: MapLibre GL JS 6.13 also fades icons there that no ground hides.
 */

import {MapView, type Viewport} from '@deck.gl/core';
import {afterAll, beforeAll, expect, test, vi} from 'vitest';
import {createTerrariumTile} from '../terrarium-tile';
import {writeComparison} from './comparison-output';
import {toFixtureUrl} from './fixtures';
import {renderBasemapLayer, renderMapLibre} from './renderers';
import {VIEWPORT, type ReferenceScene} from './scenes';

const OUTPUT = ((import.meta as any).env || {}).VITE_TERRAIN_VISIBILITY_OUTPUT === '1';

const SCENE: ReferenceScene = {
  id: 'terrain-visibility',
  style: 'ofm-positron',
  center: [10.02, 45.03],
  zoom: 12.5
};

const METERS_PER_LATITUDE = 111_320;
const METERS_PER_LONGITUDE = METERS_PER_LATITUDE * Math.cos((SCENE.center[1] * Math.PI) / 180);

/** Ridges from the west to the east: the place of the crest, the height and the width, in meters. */
const RIDGES = [
  [-2500, 1000, 600],
  [500, 1800, 700],
  [4500, 2400, 900],
  [9000, 3400, 1300]
];

/** The meters of the ground. The crests go up and down, so that a camera sees places through the passes. */
function getElevation([lng, lat]: number[]): number {
  const east = (lng - SCENE.center[0]) * METERS_PER_LONGITUDE;
  const north = (lat - SCENE.center[1]) * METERS_PER_LATITUDE;
  return RIDGES.reduce((elevation, [crest, height, width]) => {
    const crestHeight = height * (0.7 + 0.3 * Math.cos(east / 1500 + crest));
    return elevation + crestHeight * Math.exp(-(((north - crest) / width) ** 2));
  }, 200);
}

/** The DEM of the ridges. Tiles of zoom 11 have the resolution of the mesh of MapLibre GL JS in this view. */
const DEM_ZOOM = 11;
const DEM_SIZE = 256;
const DEM_PATH = /elevation-of-ridges\/(\d+)\/(\d+)\/(\d+)\.png/;

function createDemTile(zoom: number, column: number, row: number): Promise<Response> {
  return createTerrariumTile(DEM_SIZE, (x, y) => {
    const lng = ((column + (x + 0.5) / DEM_SIZE) / 2 ** zoom) * 360 - 180;
    const mercator = Math.PI * (1 - (2 * (row + (y + 0.5) / DEM_SIZE)) / 2 ** zoom);
    return getElevation([lng, (Math.atan(Math.sinh(mercator)) * 180) / Math.PI]);
  });
}

beforeAll(() => {
  const {fetch} = globalThis;
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    const match = (input instanceof Request ? input.url : String(input)).match(DEM_PATH);
    const [zoom, column, row] = match?.slice(1).map(Number) ?? [];
    return match ? createDemTile(zoom, column, row) : fetch(input, init);
  });
});

afterAll(() => {
  vi.unstubAllGlobals();
});

type Place = {coordinates: number[]; pixel: number[]};

/** Places on the ground. Their symbols do not touch each other, visible or not. */
function getPlaces(viewport: Viewport): Place[] {
  const places: Place[] = [];
  const {width, height} = VIEWPORT;
  for (let y = 0; y < height * 1.5; y += 7) {
    for (let x = (y % 2) * 4; x < width; x += 8) {
      const coordinates = viewport.unproject([x, y]);
      const pixel = viewport.project([...coordinates, getElevation(coordinates)]);
      const isInView = pixel.every((value, axis) => axis > 1 || (value > 6 && value < width - 6));
      if (isInView && places.every(place => Math.hypot(...getOffset(place.pixel, pixel)) > 11)) {
        places.push({coordinates, pixel});
      }
    }
  }
  return places;
}

function getOffset(from: number[], to: number[]): [number, number] {
  return [to[0] - from[0], to[1] - from[1]];
}

/** Black icons and circles on white. */
function getStyle(places: Place[]): any {
  const getSource = (part: number) => ({
    type: 'geojson',
    data: {
      type: 'Feature',
      properties: {},
      geometry: {
        type: 'MultiPoint',
        coordinates: places.filter((_, index) => index % 2 === part).map(place => place.coordinates)
      }
    }
  });
  return {
    version: 8,
    sprite: toFixtureUrl('https://sprites/sdf-disc'),
    sources: {
      dem: {
        type: 'raster-dem',
        tiles: [`${location.origin}/elevation-of-ridges/{z}/{x}/{y}.png`],
        encoding: 'terrarium',
        tileSize: 256,
        maxzoom: DEM_ZOOM
      },
      circles: getSource(0),
      icons: getSource(1)
    },
    terrain: {source: 'dem'},
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#ffffff'}},
      {
        id: 'circles',
        type: 'circle',
        source: 'circles',
        paint: {'circle-color': '#000000', 'circle-radius': 4}
      },
      {
        id: 'icons',
        type: 'symbol',
        source: 'icons',
        layout: {
          'icon-image': 'disc',
          'icon-size': 0.5,
          'icon-allow-overlap': true,
          'icon-ignore-placement': true
        },
        paint: {'icon-color': '#000000'}
      }
    ]
  };
}

test(
  'icons and circles fade behind the ground',
  async () => {
    const [pitch, bearing] = [60, 35];
    const [longitude, latitude] = SCENE.center;
    const viewport = new MapView().makeViewport({
      width: VIEWPORT.width,
      height: VIEWPORT.height,
      viewState: {longitude, latitude, zoom: SCENE.zoom, pitch, bearing}
    })!;
    const places = getPlaces(viewport);
    const style = getStyle(places);
    // The same camera: deck.gl has the center of the view at sea level.
    const reference = await renderMapLibre(structuredClone(style), SCENE, {pitch, bearing, elevation: 0});
    const candidate = await renderBasemapLayer(structuredClone(style), SCENE, {}, {pitch, bearing});
    const [expected, actual] = [reference, candidate].map(({pixels}) =>
      places.map(({pixel: [x, y]}) => {
        return 1 - pixels[4 * (Math.floor(y) * VIEWPORT.width + Math.floor(x))] / 255;
      })
    );
    /** The measured values of the circles (0) or of the icons (1). */
    const [circles, icons] = [0, 1].map(part => {
      const opacities = expected.filter((_, index) => index % 2 === part);
      const differences = expected
        .map((opacity, index) => Math.abs(opacity - actual[index]))
        .filter((_, index) => index % 2 === part);
      return {
        count: opacities.length,
        hidden: opacities.filter(opacity => opacity < 0.1).length,
        faded: opacities.filter(opacity => opacity > 0.1 && opacity < 0.9).length,
        meanDifference: differences.reduce((sum, difference) => sum + difference, 0) / opacities.length,
        differentPart: differences.filter(difference => difference > 0.3).length / opacities.length
      };
    });
    if (OUTPUT) {
      await writeComparison('terrain-visibility', [reference.pixels, candidate.pixels], {circles, icons});
    }
    expect([...reference.problems, ...candidate.problems]).toEqual([]);
    for (const [kind, measured] of Object.entries({circles, icons})) {
      expect(measured.hidden, `${kind} that MapLibre GL JS hides`).toBeGreaterThan(50);
      expect(measured.faded, `${kind} that MapLibre GL JS fades`).toBeGreaterThan(5);
      expect(measured.meanDifference, `mean difference of the opacity of ${kind}`).toBeLessThan(0.02);
      expect(measured.differentPart, `part of the ${kind} with another opacity`).toBeLessThan(0.03);
    }
  },
  120_000
);
