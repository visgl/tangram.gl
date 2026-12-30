// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * `fill-extrusion-rounded-corner-distance` draws as MapLibre GL JS draws it: an arc replaces each
 * corner of a building, and the light goes smoothly around it.
 *
 * Each case draws GeoJSON buildings with both renderers, and measures the share of the buildings'
 * pixels whose color differs. As a control, MapLibre without the property must differ from
 * MapLibre with it much more. With `VITE_ROUNDED_EXTRUSIONS_OUTPUT=1`, the renders and the measured
 * values of each case are written to `__output__/`.
 */

import {describe, expect, test} from 'vitest';
import {writeComparison} from './comparison-output';
import {createGlobeRenderer} from './globe-renderer';
import {renderBasemapLayer, renderMapLibre, type RenderOptions} from './renderers';
import {type ReferenceScene, VIEWPORT} from './scenes';

const env = (import.meta as any).env || {};
const OUTPUT = env.VITE_ROUNDED_EXTRUSIONS_OUTPUT === '1';

/** The buildings cross the edge between two tiles, at longitude 0. */
const SCENE: ReferenceScene = {
  id: 'rounded-extrusions-z17.3',
  style: 'ofm-positron',
  center: [0, 45],
  zoom: 17.3
};

/**
 * The scene on a globe. Its buildings are as large on the screen, and their long walls get vertices
 * to follow the globe. One tile of zoom 6 holds them, and no other tile has a part of them.
 */
const GLOBE_SCENE: ReferenceScene = {
  id: 'rounded-extrusions-globe-z6',
  style: 'ofm-positron',
  center: [8.4375, 38.8],
  zoom: 6
};
const GLOBE_SOURCE = {maxzoom: 6, buffer: 0};
const GLOBE_SCALE = 2 ** (SCENE.zoom - GLOBE_SCENE.zoom);

/**
 * How far the buildings are turned, in radians. MapLibre keeps the corners of an edge that runs
 * along a side of the tile, outside the tile, because the tile can be cut there.
 */
const TURN = 0.3;

/** The buildings around the center of a scene, turned by `TURN`. Their units are `scale` meters. */
function getBuildings({center: [longitude, latitude]}: ReferenceScene, scale: number) {
  const north = scale / 111_195;
  const east = north / Math.cos((latitude * Math.PI) / 180);
  const ring = (...corners: [number, number][]) =>
    [...corners, corners[0]].map(([x, y]) => [
      longitude + (x * Math.cos(TURN) - y * Math.sin(TURN)) * east,
      latitude + (x * Math.sin(TURN) + y * Math.cos(TURN)) * north
    ]);
  return [
    // An L across the edge of the tile, with a courtyard.
    [
      ring([-60, 10], [-60, 70], [50, 70], [50, 40], [-20, 40], [-20, 10]),
      ring([-50, 45], [-30, 45], [-30, 62], [-50, 62])
    ],
    // Sharp corners.
    [ring([-70, -60], [-10, -10], [0, -60])],
    // Shallow turns, which stay above 5 degrees, and a long wall.
    [ring([20, -60], [15, -20], [30, 0], [60, 5], [80, -20], [75, -60])],
    // A small one, whose edges limit the arcs.
    [ring([65, 40], [65, 48], [73, 48], [73, 40])]
  ];
}

type RoundedCase = {
  name: string;
  /** `fill-extrusion-rounded-corner-distance`, in meters. */
  distance: number;
  paint: Record<string, unknown>;
  camera?: RenderOptions;
  isGlobe?: boolean;
  /** The largest share of the buildings' pixels that may differ from MapLibre. */
  limit: number;
};

const CASES: RoundedCase[] = [
  {
    name: 'roofs from above',
    distance: 8,
    paint: {'fill-extrusion-height': 0.1},
    // Both renderers differ by 0.0002 without the property too.
    limit: 0.0005
  },
  {
    name: 'walls',
    distance: 8,
    paint: {'fill-extrusion-height': 30, 'fill-extrusion-base': 5},
    camera: {pitch: 55, bearing: 20},
    limit: 0.0005
  },
  {
    // The added vertices of the renderers are at different places, so the light next to an arc can
    // turn along a part of the wall of a different length.
    name: 'walls on a globe',
    distance: 8 * GLOBE_SCALE,
    paint: {'fill-extrusion-height': 30 * GLOBE_SCALE, 'fill-extrusion-base': 5 * GLOBE_SCALE},
    camera: {pitch: 40, bearing: 20},
    isGlobe: true,
    limit: 0.005
  }
];

function getStyle({distance, paint, isGlobe}: RoundedCase, isRounded: boolean): any {
  const buildings = isGlobe ? getBuildings(GLOBE_SCENE, GLOBE_SCALE) : getBuildings(SCENE, 1);
  return {
    version: 8,
    ...(isGlobe && {projection: {type: 'globe'}}),
    // On a globe, MapLibre reads only the direction of the light: its length is 1.
    light: {anchor: 'map', position: [isGlobe ? 1 : 1.5, 200, 70], intensity: 0.8},
    sources: {
      buildings: {
        type: 'geojson',
        ...(isGlobe && GLOBE_SOURCE),
        data: {
          type: 'FeatureCollection',
          features: buildings.map(coordinates => ({
            type: 'Feature',
            properties: {},
            geometry: {type: 'Polygon', coordinates}
          }))
        }
      }
    },
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#000000'}},
      {
        id: 'buildings',
        type: 'fill-extrusion',
        source: 'buildings',
        layout: isRounded ? {'fill-extrusion-rounded-corner-distance': distance} : {},
        paint: {'fill-extrusion-color': '#c08040', ...paint}
      }
    ]
  };
}

/** The most that a color channel of a pixel may differ. */
const CHANNEL_TOLERANCE = 8;

/**
 * The share of the pixels of the buildings in either render whose color is not between the colors
 * around the same place in the other render: the renderers can put an edge a pixel apart, and
 * deck.gl's edges are antialiased.
 */
function getDifference(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  const {width, height} = VIEWPORT;
  let buildings = 0;
  let different = 0;
  for (const [from, to] of [
    [a, b],
    [b, a]
  ]) {
    for (let y = 1; y < height - 1; y++) {
      for (let x = 1; x < width - 1; x++) {
        const index = (y * width + x) * 4;
        if (from[index] + from[index + 1] + from[index + 2] <= 24) {
          continue;
        }
        buildings++;
        const isBetween = [0, 1, 2].every(channel => {
          const around = [-1, 0, 1].flatMap(row =>
            [-1, 0, 1].map(column => to[index + (row * width + column) * 4 + channel])
          );
          const value = from[index + channel];
          return (
            value >= Math.min(...around) - CHANNEL_TOLERANCE &&
            value <= Math.max(...around) + CHANNEL_TOLERANCE
          );
        });
        if (!isBetween) {
          different++;
        }
      }
    }
  }
  return different / Math.max(buildings, 1);
}

describe('fill-extrusion-rounded-corner-distance', () => {
  // Each renderer keeps one deck until the end of a test.
  const renderGlobe = createGlobeRenderer();
  const renderSharpGlobe = createGlobeRenderer();

  /** Draws a style with `BasemapLayer`. */
  async function renderLayer(style: any, {isGlobe, camera}: RoundedCase, draw = renderGlobe) {
    if (!isGlobe) {
      return await renderBasemapLayer(style, SCENE, {}, camera);
    }
    const {center, zoom} = GLOBE_SCENE;
    const viewState = {longitude: center[0], latitude: center[1], zoom, ...camera};
    return {pixels: await draw(style, viewState), problems: []};
  }

  test.each(CASES)('$name', async roundedCase => {
    const {name, camera = {}, isGlobe, limit} = roundedCase;
    const scene = isGlobe ? GLOBE_SCENE : SCENE;
    const style = getStyle(roundedCase, true);
    const sharp = getStyle(roundedCase, false);
    const reference = await renderMapLibre(style, scene, camera);
    const control = await renderMapLibre(sharp, scene, camera);
    const candidate = await renderLayer(style, roundedCase);
    const plain = await renderLayer(sharp, roundedCase, renderSharpGlobe);
    const measured = {
      difference: getDifference(reference.pixels, candidate.pixels),
      control: getDifference(reference.pixels, control.pixels),
      // The difference of both renderers without the property.
      plain: getDifference(control.pixels, plain.pixels)
    };
    if (OUTPUT) {
      await writeComparison(
        `rounded-extrusions-${name}`,
        [reference, candidate, control, plain].map(({pixels}) => pixels),
        measured
      );
    }
    expect(reference.problems).toEqual([]);
    expect(candidate.problems).toEqual([]);
    const message = JSON.stringify(measured);
    expect(measured.control, `sharp corners: ${message}`).toBeGreaterThan(5 * limit);
    expect(measured.difference, message).toBeLessThan(limit);
  }, 600_000);
});
