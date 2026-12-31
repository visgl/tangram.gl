// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * `fill-rounded-corner-distance` draws as MapLibre GL JS draws it: an arc replaces each corner of a
 * fill, of its holes and of its outline.
 *
 * Each case draws GeoJSON polygons with both renderers, and measures the share of the pixels whose
 * color differs. As a control, MapLibre without the property must differ from MapLibre with it much
 * more. With `VITE_ROUNDED_FILLS_OUTPUT=1`, the renders and the measured values of each case are
 * written to `__output__/`.
 */

import {describe, expect, test} from 'vitest';
import {getEdgeTolerantDifference, writeComparison} from './comparison-output';
import {toFixtureUrl} from './fixtures';
import {createGlobeRenderer} from './globe-renderer';
import {renderBasemapLayer, renderMapLibre, type RenderOptions} from './renderers';
import type {ReferenceScene} from './scenes';

const env = (import.meta as any).env || {};
const OUTPUT = env.VITE_ROUNDED_FILLS_OUTPUT === '1';

/** The polygons cross the edge between two tiles, at longitude 0. */
const SCENE: ReferenceScene = {
  id: 'rounded-fills-z17.3',
  style: 'ofm-positron',
  center: [0, 45],
  zoom: 17.3
};
/** The scene on a globe, where the polygons are as large on the screen, and cross four tiles. */
const GLOBE_SCENE: ReferenceScene = {...SCENE, id: 'rounded-fills-globe-z5.3', zoom: 5.3};
const GLOBE_SCALE = 2 ** (SCENE.zoom - GLOBE_SCENE.zoom);

/** The polygons around the center of the scene. Their units are `scale` meters. */
function getPolygons(scale: number): number[][][][] {
  const [longitude, latitude] = SCENE.center;
  const north = scale / 111_195;
  const east = north / Math.cos((latitude * Math.PI) / 180);
  const ring = (...corners: [number, number][]) =>
    [...corners, corners[0]].map(([x, y]) => [longitude + x * east, latitude + y * north]);
  return [
    // An L across the edge of the tile, with a hole.
    [
      ring([-65, 10], [-60, 75], [55, 70], [50, 40], [-20, 42], [-18, 12]),
      ring([-50, 45], [-30, 46], [-32, 62], [-52, 60])
    ],
    // Sharp corners.
    [ring([-70, -60], [-10, -10], [2, -62])],
    // Shallow turns and a long side.
    [ring([20, -60], [15, -20], [30, 0], [60, 5], [80, -20], [75, -61])],
    // A small one, whose edges limit the arcs.
    [ring([65, 40], [66, 48], [74, 47], [73, 39])]
  ];
}

type RoundedCase = {
  name: string;
  /** `fill-rounded-corner-distance`, in meters. */
  distance: unknown;
  paint?: Record<string, unknown>;
  source?: Record<string, unknown>;
  camera?: RenderOptions;
  isGlobe?: boolean;
};

/**
 * The largest share of the pixels that may differ from MapLibre, past the share without the property.
 * That share is 0 for a color. A pattern, and an outline with a color of its own, differ a little.
 */
const LIMIT = 0.001;

const CASES: RoundedCase[] = [
  {name: 'a fill', distance: 8},
  {name: 'a fill without an outline', distance: 8, paint: {'fill-antialias': false}},
  {
    name: 'a translucent fill with an outline color',
    distance: 8,
    paint: {'fill-opacity': 0.5, 'fill-outline-color': '#ffffff'},
    camera: {pitch: 50, bearing: 20}
  },
  {name: 'a pattern', distance: 8, paint: {'fill-pattern': 'liberty:pedestrian_polygon'}},
  {
    // The tiles of zoom 17, and not the view of zoom 17.3, give the distance.
    name: 'a distance by the zoom',
    distance: ['interpolate', ['linear'], ['zoom'], 17, 7, 17.3, 14]
  },
  {
    // The tiles of zoom 14 are made again for zoom 17.
    name: 'a distance by the zoom past the last zoom of the source',
    distance: ['step', ['zoom'], 1, 17, 10],
    source: {maxzoom: 14}
  },
  {name: 'a globe', distance: 8 * GLOBE_SCALE, isGlobe: true},
  {
    name: 'a pattern on a globe',
    distance: 8 * GLOBE_SCALE,
    paint: {'fill-pattern': 'liberty:pedestrian_polygon'},
    isGlobe: true
  }
];

function getStyle({distance, paint, source, isGlobe}: RoundedCase, isRounded: boolean): any {
  return {
    version: 8,
    ...(isGlobe && {projection: {type: 'globe'}}),
    sprite: [{id: 'liberty', url: toFixtureUrl('https://tiles.openfreemap.org/sprites/ofm_f384/ofm')}],
    sources: {
      polygons: {
        type: 'geojson',
        ...source,
        data: {
          type: 'FeatureCollection',
          features: getPolygons(isGlobe ? GLOBE_SCALE : 1).map(coordinates => ({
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
        id: 'polygons',
        type: 'fill',
        source: 'polygons',
        paint: {
          'fill-color': '#c08040',
          ...paint,
          ...(isRounded && {'fill-rounded-corner-distance': distance})
        }
      }
    ]
  };
}

describe('fill-rounded-corner-distance', () => {
  const renderGlobe = createGlobeRenderer();

  test.each(CASES)('$name', async roundedCase => {
    const {name, camera = {}, isGlobe} = roundedCase;
    const scene = isGlobe ? GLOBE_SCENE : SCENE;
    const style = getStyle(roundedCase, true);
    const sharp = getStyle(roundedCase, false);
    const reference = await renderMapLibre(style, scene, camera);
    const control = await renderMapLibre(sharp, scene, camera);
    const draw = async (drawn: any) => {
      if (!isGlobe) {
        return renderBasemapLayer(drawn, scene, {}, camera);
      }
      const [longitude, latitude] = scene.center;
      const pixels = await renderGlobe(drawn, {longitude, latitude, zoom: scene.zoom});
      return {pixels, problems: []};
    };
    const candidate = await draw(style);
    const plain = await draw(sharp);
    const measured = {
      difference: getEdgeTolerantDifference(reference.pixels, candidate.pixels),
      control: getEdgeTolerantDifference(reference.pixels, control.pixels),
      // The difference of both renderers without the property.
      plain: getEdgeTolerantDifference(control.pixels, plain.pixels)
    };
    if (OUTPUT) {
      await writeComparison(
        `rounded-fills-${name}`,
        [reference, candidate, control, plain].map(({pixels}) => pixels),
        measured
      );
    }
    expect(reference.problems).toEqual([]);
    expect(candidate.problems).toEqual([]);
    const message = JSON.stringify(measured);
    expect(measured.control, `sharp corners: ${message}`).toBeGreaterThan(5 * LIMIT);
    // Without the property, both draw the same fills.
    expect(measured.plain, message).toBeLessThan(0.05);
    expect(measured.difference, message).toBeLessThan(measured.plain + LIMIT);
  }, 600_000);
});
