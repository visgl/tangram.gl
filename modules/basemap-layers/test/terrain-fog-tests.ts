// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {MapView} from '@deck.gl/core';
import {MaskExtension} from '@deck.gl/extensions';
import {SolidPolygonLayer} from '@deck.gl/layers';
import {describe, expect, test} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {
  SIZE,
  createBackendRenderer,
  expectColor,
  pixel,
  type BackendPaintTestOptions,
  type RenderView
} from './backend-paint-tests';
import {createTerrariumTile} from './terrarium-tile';

const GROUND_COLOR = [60, 110, 60];
const FOG_COLOR = [51, 85, 170];
const HORIZON_COLOR = [247, 200, 115];
const SKY = {
  'fog-color': `rgb(${FOG_COLOR})`,
  'horizon-color': `rgb(${HORIZON_COLOR})`,
  'fog-ground-blend': 0.2,
  'horizon-fog-blend': 0.6
};

/** From 70 degrees, the fog has its full strength. */
const PITCH = 75;
const [SIN_PITCH, COS_PITCH] = [Math.sin, Math.cos].map(of => of((PITCH * Math.PI) / 180));
const ZOOM = 10;
const DEM_ZOOM = 8;
/** The distance from the camera to the center of the view, in pixels: deck.gl's and MapLibre's. */
const CAMERA_DISTANCE = SIZE * 1.5;
/** The horizon line of MapLibre GL JS (its `getMercatorHorizon`), in pixels from the top. */
const HORIZON_ROW = SIZE / 2 - CAMERA_DISTANCE * (COS_PITCH / SIN_PITCH) * 0.85;
/** The tested pixel rows: below the rows where both renderers end their ground. */
const FIRST_ROW = Math.ceil(HORIZON_ROW) + 4;
const ROWS = Array.from({length: Math.ceil((SIZE - FIRST_ROW) / 4)}, (_, index) => FIRST_ROW + 4 * index);

/** The height of the walls of {@link fetchWallTile}, in meters. */
const WALL_HEIGHT = 5000;

/** A DEM tile with a wall. The middle of its south face is at 1/8 of the tile, from the south edge. */
function fetchWallTile(): Promise<Response> {
  return createTerrariumTile(64, (_column, row) => (row >= 50 && row < 56 ? WALL_HEIGHT : 0));
}

/**
 * A background with an opacity on a `terrain` at sea level, or on one with the DEM tile of `loadOptions`.
 */
function createBasemap(sky: Record<string, unknown>, props: Record<string, unknown> = {}, opacity = 1) {
  return new BasemapLayer({
    id: 'fog-basemap',
    atmosphere: true,
    loadOptions: {fetch: () => createTerrariumTile()},
    ...props,
    style: {
      version: 8,
      sources: {
        dem: {
          type: 'raster-dem',
          tiles: ['https://dem.test/{z}/{x}/{y}.png'],
          encoding: 'terrarium',
          tileSize: 256,
          // Four tiles fill the view.
          maxzoom: DEM_ZOOM
        }
      },
      terrain: {source: 'dem'},
      sky,
      layers: [
        {
          id: 'background',
          type: 'background',
          paint: {'background-color': `rgb(${GROUND_COLOR})`, 'background-opacity': opacity}
        }
      ]
    }
  } as any);
}

/** The style of `createBasemap` without a `terrain`, with some more layers after its background. */
function createFlatBasemap(
  sky: Record<string, unknown> | undefined,
  props: Record<string, unknown> = {},
  layers: object[] = [],
  opacity = 1
) {
  const {style} = createBasemap(sky ?? {}, {}, opacity).props as any;
  return new BasemapLayer({
    id: 'flat-fog-basemap',
    atmosphere: true,
    ...props,
    style: {
      ...style,
      sources: {area: {type: 'geojson', data: getBox(-0.05, 0.02, 0.05, 0.03)}},
      terrain: undefined,
      sky,
      layers: [...style.layers, ...layers]
    }
  } as any);
}

/** A box in degrees. */
function getBox(west: number, south: number, east: number, north: number) {
  const ring = [[west, south], [east, south], [east, north], [west, north], [west, south]];
  return {type: 'Feature', properties: {}, geometry: {type: 'Polygon', coordinates: [ring]}};
}

/**
 * The distance along the axis of the view of the ground in a pixel row, over the distance of the
 * center of the view.
 */
function getGroundDistance(row: number): number {
  const slope = (SIZE / 2 - (row + 0.5)) / CAMERA_DISTANCE;
  return 1 / (1 - (slope * SIN_PITCH) / COS_PITCH);
}

/**
 * MapLibre GL JS's color of the terrain at a distance along the axis of the view, over the distance
 * of the center of the view: its `fog.fragment.glsl`, at the depth of its `fogMatrix`. The ground and
 * the two colors of the fog have an opacity, and the page behind them is white.
 */
function getReferenceColor(distance: number, opacity = 1, fogOpacity = 1): number[] {
  // The far plane is behind the ground at the top of the view, or at the horizon line.
  const downAngle = ((90 - PITCH) * Math.PI) / 180;
  const [toTop, toHorizon] = [Math.atan(1 / 3), Math.atan(Math.tan(downAngle) * 0.85)].map(
    angle => Math.sin(angle) / Math.sin(Math.max(downAngle - angle, 0.01))
  );
  const far = (SIN_PITCH * Math.min(toTop, toHorizon) + 1) * 1.01;
  const depth = (far / (far - 1)) * (1 - 1 / distance);

  const start = SKY['fog-ground-blend'];
  const amount = depth > start ? ((depth - start) / (1 - start)) ** 2 : 0;
  const horizonStart = SKY['horizon-fog-blend'];
  const t = Math.min(Math.max((depth - horizonStart) / (1 - horizonStart), 0), 1);
  const horizonShare = t * t * (3 - 2 * t);
  /** A premultiplied channel of the fog, or its alpha: the two colors mix in linear light. */
  const getFog = (fogValue: number, horizonValue: number) => {
    const [fog, horizon] = [fogValue, horizonValue].map(value => (value * fogOpacity) ** 2.2);
    return (fog + (horizon - fog) * horizonShare) ** (1 / 2.2) * amount;
  };
  // The fog is over the ground, and the ground over the page.
  const fogAlpha = getFog(1, 1);
  return GROUND_COLOR.map((value, channel) => {
    const fog = getFog(FOG_COLOR[channel] / 255, HORIZON_COLOR[channel] / 255);
    const ground = value * opacity + 255 * (1 - opacity);
    return 255 * fog + ground * (1 - fogAlpha);
  });
}

/** Registers the tests of the fog on the style's `terrain` for one GPU backend. */
export function defineTerrainFogTests(options: BackendPaintTestOptions): void {
  const {deviceType} = options;
  const render = createBackendRenderer(options);
  const getView = (latitude = 0): RenderView => ({
    view: new MapView({id: 'fog-map'}),
    viewState: {longitude: 0, latitude, zoom: ZOOM, pitch: PITCH, bearing: 0}
  });

  describe(`${deviceType}: terrain fog`, () => {
    test('blends the ground into the fog and the horizon color, as MapLibre does', async () => {
      const image = await render([createBasemap(SKY)], getView());
      for (const row of ROWS) {
        expectColor(pixel(image, SIZE / 2, row), getReferenceColor(getGroundDistance(row)), 3);
      }
      // The ground is hidden at the top, and clear at the bottom.
      expect(getReferenceColor(getGroundDistance(FIRST_ROW))[0]).toBeGreaterThan(170);
      expectColor(pixel(image, SIZE / 2, SIZE - 1), GROUND_COLOR);
    });

    test('a mountain has the fog of its own distance, not of the ground behind it', async () => {
      const props = {loadOptions: {fetch: fetchWallTile}};
      const image = await render([createBasemap(SKY, props)], getView());
      // A tile is 512 pixels wide at its zoom. The wall is north of the center of the view, and the
      // middle of its south face is at half its height.
      const metersToPixels = (512 * 2 ** ZOOM) / (2 * Math.PI * 6378137);
      const north = (512 * 2 ** (ZOOM - DEM_ZOOM)) / 8 / CAMERA_DISTANCE;
      const height = ((WALL_HEIGHT / 2) * metersToPixels) / CAMERA_DISTANCE;
      const distance = 1 + north * SIN_PITCH - height * COS_PITCH;
      const row = SIZE / 2 - (CAMERA_DISTANCE * (north * COS_PITCH + height * SIN_PITCH)) / distance;
      const expected = getReferenceColor(distance);
      expectColor(pixel(image, SIZE / 2, Math.floor(row)), expected, 5);
      // The ground behind the wall has much more fog.
      expect(getReferenceColor(getGroundDistance(HORIZON_ROW + 4))[0] - expected[0]).toBeGreaterThan(60);
    });

    test('is opaque on a translucent ground', async () => {
      const opacity = 0.5;
      const image = await render([createBasemap(SKY, {}, opacity)], getView());
      for (const row of ROWS) {
        const expected = getReferenceColor(getGroundDistance(row), opacity);
        expectColor(pixel(image, SIZE / 2, row), expected, 3);
      }
    });

    test('a mask of the app cuts the fog with the basemap', async () => {
      const mask = new SolidPolygonLayer({
        id: 'west',
        operation: 'mask',
        data: [[[-5, -5], [0, -5], [0, 5], [-5, 5]]],
        getPolygon: (ring: any) => ring
      } as any);
      const opacity = 0.5;
      const props = {extensions: [new MaskExtension()], maskId: 'west'};
      const image = await render([mask, createBasemap(SKY, props, opacity)], getView());
      for (const row of ROWS) {
        // With an extension of the app, the fog is as translucent as the ground.
        const color = getReferenceColor(getGroundDistance(row));
        const expected = color.map(value => value * opacity + 255 * (1 - opacity));
        expectColor(pixel(image, SIZE / 2 - 4, row), expected, 3);
        expectColor(pixel(image, SIZE / 2 + 4, row), [255, 255, 255]);
      }
    });

    test('a translucent fog shows the page behind the ground, and not the skirts of the tiles', async () => {
      const opacity = 0.5;
      const sky = {
        ...SKY,
        'fog-color': `rgba(${FOG_COLOR}, ${opacity})`,
        'horizon-color': `rgba(${HORIZON_COLOR}, ${opacity})`
      };
      // The tiles meet behind the center of the view, where the ground has fog.
      const image = await render([createBasemap(sky)], getView(-0.3));
      for (const row of ROWS) {
        const expected = getReferenceColor(getGroundDistance(row), 1, opacity);
        for (const x of [4, SIZE / 2, SIZE - 5]) {
          expectColor(pixel(image, x, row), expected, 3);
        }
      }
    });
  });

  describe(`${deviceType}: fog on a map without terrain`, () => {
    const clear = {...SKY, 'fog-ground-blend': 1};

    test('blends the ground into the fog and the horizon color, as MapLibre does', async () => {
      const image = await render([createFlatBasemap(SKY)], getView());
      for (const row of ROWS) {
        const expected = getReferenceColor(getGroundDistance(row));
        for (const x of [4, SIZE / 2, SIZE - 5]) {
          expectColor(pixel(image, x, row), expected, 3);
        }
      }
      expectColor(pixel(image, SIZE / 2, SIZE - 1), GROUND_COLOR);
    });

    test('is over a flat layer, and not over an extrusion or a circle', async () => {
      const paint = (type: string) => ({[`${type}-color`]: '#ff0000'});
      const row = Math.ceil(HORIZON_ROW) + 12;
      const drawLayer = async (type: string, sky: Record<string, unknown>, extra: object = {}) => {
        const layer = {id: type, type, source: 'area', paint: {...paint(type), ...extra}};
        // A flat layer after the others: the fog is drawn after it.
        const last = {id: 'last', type: 'fill', source: 'area', paint: {'fill-opacity': 0}};
        // The circles have the source of a flat layer before them, and of one that is hidden at this zoom.
        const first = {...last, id: 'first'};
        const hidden = {...last, minzoom: ZOOM + 1};
        const layers = type === 'circle' ? [first, layer, hidden] : [layer, last];
        return render([createFlatBasemap(sky, {}, layers)], getView(-0.1));
      };
      const changed = async (type: string, extra?: object) => {
        const [foggy, plain] = [await drawLayer(type, SKY, extra), await drawLayer(type, clear, extra)];
        let count = 0;
        let red = 0;
        for (let y = row; y < SIZE; y++) {
          for (let x = 0; x < SIZE; x++) {
            const [r, g, b] = pixel(plain, x, y);
            if (r > 150 && g < 60 && b < 60) {
              red++;
              const color = pixel(foggy, x, y);
              count += Math.abs(color[0] - r) + Math.abs(color[1] - g) + Math.abs(color[2] - b) > 6 ? 1 : 0;
            }
          }
        }
        expect(red, type).toBeGreaterThan(20);
        return count / red;
      };
      expect(await changed('fill')).toBe(1);
      // The smooth edges show some of the ground.
      expect(await changed('fill-extrusion', {'fill-extrusion-height': 3000})).toBeLessThan(0.06);
      expect(await changed('circle', {'circle-radius': 12})).toBeLessThan(0.06);
    });

    test('is on each copy of the world of a repeated map', async () => {
      const view = new MapView({id: 'fog-map', repeat: true});
      const drawAt = (longitude: number) =>
        render([createFlatBasemap(SKY)], {view, viewState: {...getView().viewState, longitude}});
      const [image, expected] = [await drawAt(179.99), await drawAt(0)];
      for (const row of ROWS) {
        for (const x of [4, SIZE / 2, SIZE - 5]) {
          expectColor(pixel(image, x, row), pixel(expected, x, row), 2);
        }
      }
    });

    test('is opaque on a translucent ground', async () => {
      const opacity = 0.5;
      const image = await render([createFlatBasemap(SKY, {}, [], opacity)], getView());
      for (const row of ROWS) {
        const expected = getReferenceColor(getGroundDistance(row), opacity);
        expectColor(pixel(image, SIZE / 2, row), expected, 3);
      }
    });

    test('is not where an extension of the app cuts the basemap', async () => {
      const mask = new SolidPolygonLayer({
        id: 'west',
        operation: 'mask',
        data: [[[-5, -5], [0, -5], [0, 5], [-5, 5]]],
        getPolygon: (ring: any) => ring
      } as any);
      const props = {extensions: [new MaskExtension()], maskId: 'west'};
      const image = await render([mask, createFlatBasemap(SKY, props)], getView());
      for (const row of ROWS) {
        expectColor(pixel(image, SIZE / 2 - 4, row), getReferenceColor(getGroundDistance(row)), 3);
        expectColor(pixel(image, SIZE / 2 + 4, row), [255, 255, 255]);
      }
    });

    test('a style without `sky`, or a basemap without `atmosphere`, has no fog', async () => {
      for (const basemap of [createFlatBasemap(undefined), createFlatBasemap(SKY, {atmosphere: false})]) {
        const image = await render([basemap], getView());
        for (const row of ROWS) {
          expectColor(pixel(image, SIZE / 2, row), GROUND_COLOR);
        }
      }
    });
  });
}
