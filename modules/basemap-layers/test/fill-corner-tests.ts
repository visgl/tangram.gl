// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {
  _CustomProjectionView as CustomProjectionView,
  _GlobeView as GlobeView,
  MapView,
  type View
} from '@deck.gl/core';
import {describe, expect, test} from 'vitest';
import {BasemapLayer, type BasemapLayerProps} from '../src/basemap-layer';
import {
  type BackendPaintTestOptions,
  createBackendRenderer,
  pixel,
  SIZE
} from './backend-paint-tests';
import {createTerrariumTile} from './terrarium-tile';

/**
 * The tests of `fill-rounded-corner-distance`, for one GPU backend. The browser suite of this module
 * runs them on WebGL, and the rendering suite on WebGL and WebGPU.
 */

/** The zoom that the meters below are for. */
const ZOOM = 17;
/** Half the side of the square, and the length of the arcs along its sides, in meters. */
const HALF_SIDE = 30;
const DISTANCE = 12;
/** The pixels of a meter at `ZOOM` on the equator. */
const PIXELS = (512 * 2 ** ZOOM) / 40_075_017;
/** How far the square is turned to the west, in degrees. */
const TURN = 20;

type FillCase = {
  name: string;
  zoom?: number;
  longitude?: number;
  latitude?: number;
  view?: () => View;
  viewState?: Record<string, unknown>;
  props?: Partial<BasemapLayerProps>;
  paint?: Record<string, unknown>;
  hasTerrain?: boolean;
  /** Whether only the outline shows. */
  isOutline?: boolean;
};

const GLOBE: Partial<FillCase> = {
  // GlobeView draws a globe up to zoom 12, so the square has the same pixels at a low zoom.
  zoom: 6,
  view: () => new GlobeView({id: 'corner-globe', resolution: 10}),
  props: {mode: 'globe'}
};
const PROJECTED: Partial<FillCase> = {
  // On the central meridian of UTM zone 32N, where north is up.
  longitude: 9,
  latitude: 0.5,
  view: () => new CustomProjectionView({id: 'corner-projected', crs: 'EPSG:32632'}),
  viewState: {center: [9, 0.5, 0]}
};
const PATTERN = {'fill-pattern': 'solid'};
const OUTLINE = {'fill-color': 'rgba(0, 0, 0, 0)', 'fill-outline-color': '#000000'};

const CASES: FillCase[] = [
  // The square is in four tiles.
  {name: 'a map'},
  {name: 'a map with a pattern', paint: PATTERN},
  {name: 'a map with only an outline', paint: OUTLINE, isOutline: true},
  {name: 'a map with a color for each feature', paint: {'fill-color': ['get', 'color']}},
  {name: 'a terrain', hasTerrain: true},
  {name: 'a globe', ...GLOBE},
  {name: 'a globe with a pattern', ...GLOBE, paint: PATTERN},
  {name: 'a globe with only an outline', ...GLOBE, paint: OUTLINE, isOutline: true},
  {name: 'a projected view', ...PROJECTED},
  {name: 'a projected view with a pattern', ...PROJECTED, paint: PATTERN}
];

/** A sprite of one black image, `solid`, and tiles of a terrain at sea level. */
async function fetchResource(url: string | URL | Request): Promise<Response> {
  if (String(url).includes('dem')) {
    return createTerrariumTile(20);
  }
  if (String(url).endsWith('.json')) {
    return Response.json({solid: {x: 0, y: 0, width: 8, height: 8, pixelRatio: 1}});
  }
  const canvas = new OffscreenCanvas(8, 8);
  canvas.getContext('2d')!.fillRect(0, 0, 8, 8);
  return new Response(await canvas.convertToBlob());
}

/**
 * How far a place is outside the square with its arcs, in meters. The place is relative to the center
 * of the square, along its sides.
 */
function getOutlineDistance(x: number, y: number): number {
  const [across, along] = [Math.abs(x), Math.abs(y)];
  const center = HALF_SIDE - DISTANCE;
  // Each arc has three segments. These are the directions of their normals.
  const segments = [15, 45, 75].map(degrees => {
    const angle = (degrees * Math.PI) / 180;
    return (across - center) * Math.cos(angle) + (along - center) * Math.sin(angle);
  });
  const radius = DISTANCE * Math.cos(Math.PI / 12);
  return Math.max(across - HALF_SIDE, along - HALF_SIDE, ...segments.map(value => value - radius));
}

/** Registers the `fill-rounded-corner-distance` tests for one GPU backend. */
export function defineFillCornerTests(options: BackendPaintTestOptions): void {
  const render = createBackendRenderer(options);

  /** The style of a black square with rounded corners on a white map. */
  function getStyle({zoom = ZOOM, longitude = 0, latitude = 0, paint, hasTerrain}: FillCase) {
    const scale = 2 ** (ZOOM - zoom);
    const degrees = (scale * 360) / 40_075_017;
    const angle = (TURN * Math.PI) / 180;
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    const ring = [[-1, -1], [1, -1], [1, 1], [-1, 1], [-1, -1]].map(([x, y]) => [
      longitude + HALF_SIDE * (x * cos - y * sin) * degrees,
      latitude + HALF_SIDE * (x * sin + y * cos) * degrees
    ]);
    const dem = {type: 'raster-dem', tiles: ['https://example.com/dem/{z}/{x}/{y}.png'], encoding: 'terrarium', tileSize: 256};
    return {
      version: 8,
      sprite: 'https://example.com/sprite',
      sources: {
        square: {
          type: 'geojson',
          data: {
            type: 'Feature',
            id: 7,
            properties: {color: '#000000'},
            geometry: {type: 'Polygon', coordinates: [ring]}
          }
        },
        ...(hasTerrain && {dem: {...dem, maxzoom: ZOOM}})
      },
      ...(hasTerrain && {terrain: {source: 'dem'}}),
      layers: [
        {id: 'background', type: 'background', paint: {'background-color': '#ffffff'}},
        {
          id: 'square',
          type: 'fill',
          source: 'square',
          paint: {'fill-rounded-corner-distance': DISTANCE * scale, 'fill-color': '#000000', ...paint}
        }
      ]
    };
  }

  describe(`${options.deviceType}: fill-rounded-corner-distance`, () => {
    test.each(CASES)('replaces the corners by arcs on $name', async fillCase => {
      const {zoom = ZOOM, longitude = 0, latitude = 0, view, viewState, props, isOutline} = fillCase;
      const layer = new BasemapLayer({
        id: 'basemap',
        mode: 'map',
        pickable: true,
        loadOptions: {fetch: fetchResource},
        style: getStyle(fillCase),
        ...props
      } as BasemapLayerProps);
      const picks: any[] = [];
      // From above. The view is turned to the sides of the square.
      const image = await render([layer], {
        view: view?.() ?? new MapView({id: 'corner-map'}),
        viewState: {longitude, latitude, zoom, bearing: -TURN, ...viewState},
        inspect: async deck => {
          // Inside the arc of a corner, and between the arc and the corner.
          for (const meters of [22, 28.5]) {
            const x = SIZE / 2 + meters * PIXELS;
            picks.push(await deck.pickObjectAsync({x, y: SIZE - x, radius: 0}));
          }
        }
      });
      const wrong: string[] = [];
      let drawn = 0;
      for (let y = 0; y < SIZE; y++) {
        for (let x = 0; x < SIZE; x++) {
          const [across, along] = [x, y].map(value => (value + 0.5 - SIZE / 2) / PIXELS);
          const distance = getOutlineDistance(across, along) * PIXELS;
          const [red] = pixel(image, x, y);
          drawn += red < 128 ? 1 : 0;
          // A pixel at the outline can have a color between those of the map and the square.
          const isWhite = distance > 1.5 || (isOutline && distance < -2);
          if (isWhite ? red < 250 : !isOutline && distance < -1.5 && red > 5) {
            wrong.push(`${x}, ${y}: ${red}`);
          }
        }
      }
      expect(wrong).toEqual([]);
      // The outline is one pixel wide.
      expect(drawn).toBeGreaterThan(isOutline ? 6 * HALF_SIDE * PIXELS : 3.5 * (HALF_SIDE * PIXELS) ** 2);
      if (isOutline) {
        return;
      }
      // The hit test finds the shape that is drawn, and gives the feature with its corners.
      expect(picks.map(pick => pick?.basemapFeature?.id)).toEqual([7, undefined]);
      const {type, coordinates} = picks[0].object.geometry;
      const ring = type === 'Polygon' ? coordinates[0] : coordinates[0][0];
      expect(ring.length, 'the vertices of the picked feature').toBeLessThanOrEqual(6);
    });
  });
}
