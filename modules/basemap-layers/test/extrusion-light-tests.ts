// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {MapView, _GlobeView as GlobeView} from '@deck.gl/core';
import {describe, expect, test} from 'vitest';
import {BasemapLayer, type BasemapLayerProps} from '../src/basemap-layer';
import {type BackendPaintTestOptions, createBackendRenderer} from './backend-paint-tests';
import {box} from './fill-style-tests';

/**
 * The tests of the `light` of a style on buildings, for one GPU backend. `reference-render/extrusion-lighting`
 * compares the colors with those of MapLibre GL JS on WebGL.
 */

/** A light from straight above: a wall gets the ambient light only. */
const LIGHT = {anchor: 'map', position: [1, 0, 0], color: '#ff0000', intensity: 1};

type LightCase = {
  name: string;
  light: Record<string, unknown>;
  roof: number[];
  wall: number[];
  /** The intensity of the ambient occlusion of the walls, and its radius in heights of the building. */
  occlusion?: [number, number];
  /** The base in heights of the building. */
  base?: number;
};

const GREEN = {'ambient-color': '#00ff00', 'ambient-intensity': 0.5};

/** The colors of a white roof and of a white wall without a vertical gradient (see `shade` in MapLibre). */
const CASES: LightCase[] = [
  // The complementary color of the light: 0.3.
  {name: 'no ambient light', light: {}, roof: [255, 77, 77], wall: [0, 77, 77]},
  {
    name: 'an ambient color and intensity',
    light: {'ambient-color': '#00ff00', 'ambient-intensity': 0.25},
    roof: [255, 66, 0],
    wall: [0, 66, 0]
  },
  {
    name: 'an ambient intensity, in the color of the light',
    light: {'ambient-intensity': 0.5},
    roof: [255, 0, 0],
    wall: [131, 0, 0]
  },
  {
    // The intensity is 1 - 0.75.
    name: 'an ambient color',
    light: {'ambient-color': '#0000ff', intensity: 0.75},
    roof: [197, 0, 66],
    wall: [0, 0, 66]
  },
  // With a very large radius, all of a wall is near the ground. The roof keeps its ambient light.
  {name: 'a full occlusion', light: GREEN, occlusion: [1, 1e5], roof: [255, 131, 0], wall: [0, 0, 0]},
  {name: 'a half occlusion', light: GREEN, occlusion: [0.5, 1e5], roof: [255, 131, 0], wall: [0, 66, 0]},
  {
    name: 'an occlusion below the walls',
    light: GREEN,
    occlusion: [1, 0.5],
    base: 0.5,
    roof: [255, 131, 0],
    wall: [0, 131, 0]
  }
];

const VIEWS = [
  {
    name: 'a map',
    view: () => new MapView({id: 'light-map'}),
    zoom: 16,
    pitch: 55,
    props: {mode: 'map'}
  },
  {
    name: 'a globe',
    view: () => new GlobeView({id: 'light-globe', resolution: 10}),
    zoom: 5,
    pitch: 40,
    props: {mode: 'globe'}
  }
] as const;

/** Registers the `light` tests for one GPU backend. */
export function defineExtrusionLightTests(options: BackendPaintTestOptions): void {
  const {deviceType} = options;
  const render = createBackendRenderer(options);

  describe(`${deviceType}: light`, () => {
    test.each(VIEWS)('draws the ambient light on $name', async ({view, zoom, pitch, props}) => {
      const scale = 2 ** (16 - zoom);
      // Not on the edge of a tile: a building in two tiles has walls between them.
      const longitude = 22.5 + 0.001 * scale;
      const latitude = 0.001 * scale;
      const size = 0.0003 * scale;
      const building = box(
        longitude - size,
        latitude - size,
        longitude + size,
        latitude + size
      );
      for (const {name, light, roof, wall, occlusion, base = 0} of CASES) {
        const layer = new BasemapLayer({
          id: 'basemap',
          style: {
            version: 8,
            transition: {duration: 0, delay: 0},
            light: {...LIGHT, ...light},
            sources: {building: {type: 'geojson', data: building}},
            layers: [
              {id: 'background', type: 'background', paint: {'background-color': '#ffffff'}},
              {
                id: 'building',
                type: 'fill-extrusion',
                source: 'building',
                paint: {
                  'fill-extrusion-color': '#ffffff',
                  'fill-extrusion-height': 40 * scale,
                  'fill-extrusion-base': base * 40 * scale,
                  ...(occlusion && {
                    'fill-extrusion-ambient-occlusion-wall-intensity': occlusion[0],
                    'fill-extrusion-ambient-occlusion-wall-radius': occlusion[1] * 40 * scale
                  }),
                  'fill-extrusion-vertical-gradient': false
                }
              }
            ]
          },
          ...props
        } as BasemapLayerProps);
        const {data} = await render([layer], {
          view: view(),
          viewState: {longitude, latitude, zoom, pitch, bearing: 0},
          update: true
        });
        const count = (color: number[]) => {
          let pixels = 0;
          for (let i = 0; i < data.length; i += 4) {
            pixels += Number(color.every((value, channel) => Math.abs(data[i + channel] - value) <= 2));
          }
          return pixels;
        };
        expect(count(roof), `${name}: pixels of the roof`).toBeGreaterThan(500);
        expect(count(wall), `${name}: pixels of the walls`).toBeGreaterThan(200);
      }
    });
  });
}
