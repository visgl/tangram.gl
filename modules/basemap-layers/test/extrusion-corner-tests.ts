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
  expectColor,
  pixel,
  SIZE
} from './backend-paint-tests';

/**
 * The tests of `fill-extrusion-rounded-corner-distance`, for one GPU backend. The browser suite of
 * this module runs them on WebGL, and the rendering suite on WebGL and WebGPU.
 */

/** The zoom that the meters below are for. */
const ZOOM = 17;
/** Half the side of the building, and the length of the arcs along its walls, in meters. */
const HALF_SIDE = 30;
const DISTANCE = 12;
/** The pixels of a meter at `ZOOM` on the equator. */
const PIXELS = (512 * 2 ** ZOOM) / 40_075_017;

/** How far the building is turned to the west, in degrees. */
const TURN = 20;

type ViewCase = {
  name: string;
  zoom: number;
  longitude: number;
  latitude: number;
  view: () => View;
  viewState?: Record<string, unknown>;
  /** Whether the corners are a little sharper than a right angle: their arcs have 4 segments. */
  hasSharpCorners?: boolean;
  props?: Partial<BasemapLayerProps>;
};

const VIEWS: ViewCase[] = [
  {
    name: 'a map',
    zoom: ZOOM,
    // The building is in four tiles.
    longitude: 0,
    latitude: 0,
    view: () => new MapView({id: 'corner-map'})
  },
  {
    // GlobeView draws a globe up to zoom 12, so the building has the same pixels at a low zoom. A
    // degree of longitude is half as long as at the equator.
    name: 'a globe',
    zoom: 6,
    longitude: 0,
    latitude: 60,
    view: () => new GlobeView({id: 'corner-globe', resolution: 10}),
    props: {mode: 'globe'}
  },
  {
    name: 'a projected view',
    zoom: ZOOM,
    // On the central meridian of UTM zone 32N, where north is up.
    longitude: 9,
    latitude: 0.5,
    view: () => new CustomProjectionView({id: 'corner-projected', crs: 'EPSG:32632'}),
    viewState: {center: [9, 0.5, 0]},
    hasSharpCorners: true
  }
];

type Draw = {
  paint?: Record<string, unknown>;
  pitch?: number;
  /** The bearing of the view, in degrees from the wall that faces it. */
  bearing?: number;
};

/** The color of the building, and of the image of its pattern. */
const COLOR = [120, 90, 60];
const INTENSITY = 0.7;
/** The most that a color of a wall is from its expected value. */
const TOLERANCE = 5;

/** A sprite of one image, `solid`. */
async function fetchSprite(url: string | URL | Request): Promise<Response> {
  if (String(url).endsWith('.json')) {
    return Response.json({solid: {x: 0, y: 0, width: 8, height: 8, pixelRatio: 1}});
  }
  const canvas = new OffscreenCanvas(8, 8);
  const context = canvas.getContext('2d')!;
  context.fillStyle = `rgb(${COLOR.join(', ')})`;
  context.fillRect(0, 0, 8, 8);
  return new Response(await canvas.convertToBlob());
}

/**
 * How far a place is outside the outline of the building with its arcs, in meters. The place is
 * relative to the center of the building, along its walls.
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

/**
 * Registers the `fill-extrusion-rounded-corner-distance` tests for one GPU backend. Each test draws
 * one frame, because a software GPU needs seconds for the shaders of each new Deck.
 */
export function defineExtrusionCornerTests(options: BackendPaintTestOptions): void {
  const {deviceType} = options;
  const render = createBackendRenderer(options);

  /** Draws a square building with rounded corners on a white map. */
  function draw(viewCase: ViewCase, {paint, pitch = 0, bearing = 0}: Draw = {}) {
    const {zoom, longitude, latitude, view, props} = viewCase;
    // A degree of longitude has the same pixels at each latitude.
    const cosLatitude = Math.cos((latitude * Math.PI) / 180);
    const scale = 2 ** (ZOOM - zoom) * cosLatitude;
    const degrees = (scale * 360) / 40_075_017;
    const angle = (TURN * Math.PI) / 180;
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    const ring = [[-1, -1], [1, -1], [1, 1], [-1, 1], [-1, -1]].map(([x, y]) => [
      longitude + (HALF_SIDE * (x * cos - y * sin) * degrees) / cosLatitude,
      latitude + HALF_SIDE * (x * sin + y * cos) * degrees
    ]);
    const layer = new BasemapLayer({
      id: 'basemap',
      mode: 'map',
      loadOptions: {fetch: fetchSprite},
      style: {
        version: 8,
        // Along the normal of the south wall, for a building that is not turned.
        light: {anchor: 'map', position: [1, 180 - TURN, 90], intensity: INTENSITY},
        ...(paint?.['fill-extrusion-pattern'] ? {sprite: 'https://example.com/sprite'} : {}),
        sources: {
          building: {
            type: 'geojson',
            data: {type: 'Feature', properties: {}, geometry: {type: 'Polygon', coordinates: [ring]}}
          }
        },
        layers: [
          {id: 'background', type: 'background', paint: {'background-color': '#ffffff'}},
          {
            id: 'building',
            type: 'fill-extrusion',
            source: 'building',
            layout: {'fill-extrusion-rounded-corner-distance': DISTANCE * scale},
            paint: {
              'fill-extrusion-color': `rgb(${COLOR.join(', ')})`,
              'fill-extrusion-vertical-gradient': false,
              ...paint,
              // From above, a low building. On the globe, its flat roof must stay above the sphere.
              'fill-extrusion-height': (pitch ? 25 : 0.2) * scale
            }
          }
        ]
      },
      ...props
    } as BasemapLayerProps);
    const camera = {longitude, latitude, zoom, pitch, bearing: bearing - TURN};
    return render([layer], {view: view(), viewState: {...camera, ...viewCase.viewState}});
  }

  describe(`${deviceType}: fill-extrusion-rounded-corner-distance`, () => {
    test.each(VIEWS)('replaces the corners by arcs on $name', async viewCase => {
      // From above. The view is turned to the walls.
      const image = await draw(viewCase);
      const wrong: string[] = [];
      for (let y = 0; y < SIZE; y++) {
        for (let x = 0; x < SIZE; x++) {
          const [across, along] = [x, y].map(value => (value + 0.5 - SIZE / 2) / PIXELS);
          const distance = getOutlineDistance(across, along) * PIXELS;
          const [red] = pixel(image, x, y);
          // A pixel at the outline can have a color between those of the map and the building. An arc
          // of four segments, at a corner that is a little sharper, goes half a pixel farther out.
          if (distance > 1.5 ? red < 250 : distance < -1 && red > 100) {
            wrong.push(`${x}, ${y}: ${red}`);
          }
        }
      }
      expect(wrong).toEqual([]);
    });

    test.each([
      ...VIEWS.map(view => ({name: `a color on ${view.name}`, view, paint: {}, shade: shadeColor})),
      {
        name: 'a pattern',
        view: VIEWS[0],
        paint: {'fill-extrusion-pattern': 'solid'},
        shade: shadePattern
      }
    ])('has a smooth light on $name', async ({view, paint, shade}) => {
      const image = await draw(view, {paint, pitch: 60, bearing: 45});
      // The colors of the two walls that face the view, from left to right, 10 pixels above the
      // ground. The corner between them is in the middle.
      const colors: number[][] = [];
      for (let x = 0; x < SIZE; x++) {
        let y = SIZE - 1;
        while (y > 0 && pixel(image, x, y)[0] > 250) {
          y--;
        }
        if (y > SIZE / 2) {
          colors.push(pixel(image, x, y - 10));
        }
      }
      expect(colors.length).toBeGreaterThan(100);
      const message = JSON.stringify(colors.map(([red]) => red));
      // The light shines on the right wall, along its normal, and not on the left one. The walls
      // keep their colors up to the arc, and the light goes from one to the other.
      const [dark, bright] = [shade(0), shade(1)];
      expectColor(colors[10], dark, TOLERANCE);
      expectColor(colors[colors.length - 10], bright, TOLERANCE);
      const steps = colors.slice(1).map(([red], i) => Math.abs(red - colors[i][0]));
      expect(Math.max(...steps), message).toBeLessThan(0.15 * (bright[0] - dark[0]));
      // The middle one of three segments has the light of 30 degrees at one end, and of 60 degrees
      // at the other. MapLibre mixes the colors of both ends. Four segments have an end there.
      const angles = view.hasSharpCorners ? [45, 45] : [30, 60];
      const [start, end] = angles.map(angle => shade(Math.sin((angle * Math.PI) / 180)));
      expectColor(
        colors[Math.round(colors.length / 2)],
        start.map((value, i) => (value + end[i]) / 2),
        TOLERANCE
      );
    });
  });
}

/**
 * The color of a wall in MapLibre GL JS (`fill_extrusion.vertex.glsl`) with a white light at the
 * angle whose cosine is `directional`, and no vertical gradient.
 */
function shadeColor(directional: number): number[] {
  const [red, green, blue] = COLOR.map(value => value / 255);
  const luminance = red * 0.2126 + green * 0.7152 + blue * 0.0722;
  const light = 1 - INTENSITY + (Math.max(1 - luminance + INTENSITY, 1) - (1 - INTENSITY)) * directional;
  return COLOR.map(value => 255 * Math.min((value / 255 + 0.03) * light, 1));
}

/** The same for a pattern (`fill_extrusion_pattern.vertex.glsl`). */
function shadePattern(directional: number): number[] {
  const light = 1 - INTENSITY + (Math.max(0.5 + INTENSITY, 1) - (1 - INTENSITY)) * directional;
  return COLOR.map(value => value * Math.min(light, 1));
}
