// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * `["pitch"]`, `["bearing"]` and `["distance-from-camera"]` in the filter of a symbol layer select the
 * same symbols as in MapLibre GL JS. Both renderers draw a grid of points over black, each in its own
 * color, and the lists of the points that show are compared. With `VITE_CAMERA_FILTER_OUTPUT=1`, the
 * renders and the lists of each case are written to `__output__/`.
 */

import {WebMercatorViewport} from '@deck.gl/core';
import {describe, expect, test} from 'vitest';
import {writeComparison} from './comparison-output';
import {toFixtureUrl} from './fixtures';
import {createGlobeRenderer} from './globe-renderer';
import {renderBasemapLayer, renderMapLibre} from './renderers';
import {VIEWPORT, type ReferenceScene} from './scenes';

const env = (import.meta as any).env || {};
const OUTPUT = env.VITE_CAMERA_FILTER_OUTPUT === '1';

const SIZE = 9;
type Camera = {pitch: number; bearing: number};
type Point = {position: number[]; index: number};

/** The color of a point: values that are far apart, and not those of the page or the background. */
const getColor = (index: number) => [60 + 20 * (index % SIZE), 60 + 20 * Math.floor(index / SIZE), 250];

const DISTANCE = ['distance-from-camera'];
const LIMITS = [0.8, 0.9, 0.95, 1, 1.05, 1.1, 1.2, 1.4];

type FilterCase = {name: string; filter: unknown; layout?: Record<string, unknown>};
const DISTANCE_CASES: FilterCase[] = LIMITS.map(limit => ({
  name: `distance below ${limit}`,
  filter: ['<', DISTANCE, limit]
}));
const CASES: FilterCase[] = [
  {name: 'pitch below 50', filter: ['<', ['pitch'], 50]},
  {name: 'pitch above 50', filter: ['>', ['pitch'], 50]},
  {name: 'bearing above 20', filter: ['>', ['bearing'], 20]},
  {
    name: 'a condition of the data',
    filter: ['all', ['==', ['%', ['get', 'index'], 2], 0], ['<', DISTANCE, 1.1]]
  },
  {
    name: 'a condition of the data without all',
    filter: ['case', ['<', ['get', 'index'], 40], ['<', DISTANCE, 1.1], ['>', ['pitch'], 45]]
  },
  {
    name: 'below a layer that the camera hides',
    filter: ['<', ['pitch'], 50],
    layout: {'icon-allow-overlap': false, 'icon-size': 1.5}
  }
];

function createStyle(points: Point[], {filter, layout}: FilterCase): any {
  const createLayer = (id: string, layerFilter?: unknown) => ({
    id,
    type: 'symbol',
    source: 'points',
    ...(layerFilter ? {filter: layerFilter} : {}),
    layout: {'icon-image': 'disc', 'icon-size': 1, 'icon-allow-overlap': true, ...layout},
    paint: {
      'icon-color': layerFilter ? ['get', 'color'] : '#00ff00'
    }
  });
  return {
    version: 8,
    sprite: toFixtureUrl('https://sprites/sdf-disc'),
    sources: {
      points: {
        type: 'geojson',
        data: {
          type: 'FeatureCollection',
          features: points.map(({position, index}) => ({
            type: 'Feature',
            properties: {index, color: `rgb(${getColor(index)})`},
            geometry: {type: 'Point', coordinates: position}
          }))
        }
      }
    },
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#000000'}},
      // Symbols that must not overlap: those of the layer on top hide them.
      ...(layout ? [createLayer('below')] : []),
      createLayer('symbols', filter)
    ]
  };
}

/** The indices of the points that show. */
function getShown(pixels: ArrayLike<number>, points: Point[]): number[] {
  const counts = new Map<string, number>();
  for (let i = 0; i < pixels.length; i += 4) {
    const key = `${pixels[i]},${pixels[i + 1]},${pixels[i + 2]}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return points
    .filter(({index}) => (counts.get(String(getColor(index))) ?? 0) > 8)
    .map(({index}) => index);
}

/** The number of pixels of the layer below. */
function countGreen(pixels: ArrayLike<number>): number {
  let count = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    count += pixels[i] < 20 && pixels[i + 1] > 230 && pixels[i + 2] < 20 ? 1 : 0;
  }
  return count;
}

type Draw = (style: any, camera: Camera) => Promise<{
  reference: Uint8ClampedArray;
  candidate: Uint8ClampedArray;
  problems: string[];
}>;

const CAMERAS: Camera[] = [
  {pitch: 60, bearing: 0},
  {pitch: 40, bearing: 50}
];

/** Draws a case with both renderers, and gives the points that show and the pixels of the layer below. */
async function measure(name: string, filterCase: FilterCase, points: Point[], camera: Camera, draw: Draw) {
  const {reference, candidate, problems} = await draw(createStyle(points, filterCase), camera);
  const measured = {
    reference: getShown(reference, points),
    candidate: getShown(candidate, points),
    referenceBelow: countGreen(reference),
    candidateBelow: countGreen(candidate)
  };
  if (OUTPUT) {
    await writeComparison(
      `camera-filter-${name}-${camera.pitch}-${filterCase.name}`,
      [reference, new Uint8ClampedArray(candidate)],
      measured
    );
  }
  expect(problems).toEqual([]);
  return measured;
}

function defineCases(name: string, getPoints: (camera: Camera) => Point[], draw: Draw): void {
  describe.each(CAMERAS)(`${name}, pitch $pitch, bearing $bearing`, camera => {
    test.each([...CASES, ...DISTANCE_CASES])('$name', async filterCase => {
      const measured = await measure(name, filterCase, getPoints(camera), camera, draw);
      const message = JSON.stringify(measured);
      expect(measured.candidate, message).toEqual(measured.reference);
      if (filterCase.layout) {
        // A symbol that the camera hides does not collide.
        const {referenceBelow, candidateBelow} = measured;
        expect(referenceBelow > 1000, message).toBe(camera.pitch >= 50);
        expect(Math.abs(candidateBelow - referenceBelow), message).toBeLessThanOrEqual(0.1 * referenceBelow);
      }
      if (filterCase.name === 'distance below 1') {
        expect(measured.reference.length, message).toBeGreaterThan(20);
        expect(measured.reference.length, message).toBeLessThan(60);
      }
    }, 120_000);
  });
}

const MAP_SCENE: ReferenceScene = {
  id: 'camera-filter-map',
  style: 'ofm-positron',
  center: [10, 45],
  zoom: 9
};

defineCases(
  'map',
  camera => {
    const viewport = new WebMercatorViewport({
      ...VIEWPORT,
      ...camera,
      longitude: MAP_SCENE.center[0],
      latitude: MAP_SCENE.center[1],
      zoom: MAP_SCENE.zoom
    });
    // A grid on the screen, from the lower part of the view up to the far part of the map.
    return Array.from({length: SIZE * SIZE}, (_, index) => ({
      index,
      position: viewport.unproject([
        56 + 50 * (index % SIZE),
        VIEWPORT.height / 2 + 50 * (Math.floor(index / SIZE) - 4)
      ])
    }));
  },
  async (style, camera) => {
    const reference = await renderMapLibre(structuredClone(style), MAP_SCENE, camera);
    const candidate = await renderBasemapLayer(structuredClone(style), MAP_SCENE, {}, camera);
    return {
      reference: reference.pixels,
      candidate: candidate.pixels,
      problems: [...reference.problems, ...candidate.problems]
    };
  }
);

const GLOBE_SCENE: ReferenceScene = {
  id: 'camera-filter-globe',
  style: 'ofm-positron',
  center: [10, 20],
  zoom: 2
};
const renderGlobe = createGlobeRenderer();

defineCases(
  'globe',
  () =>
    Array.from({length: SIZE * SIZE}, (_, index) => ({
      index,
      position: [10 + 9 * ((index % SIZE) - 4), 20 + 9 * (4 - Math.floor(index / SIZE))]
    })),
  async (style, camera) => {
    const reference = await renderMapLibre(
      {...structuredClone(style), projection: {type: 'globe'}},
      GLOBE_SCENE,
      camera
    );
    const candidate = await renderGlobe(style, {
      longitude: GLOBE_SCENE.center[0],
      latitude: GLOBE_SCENE.center[1],
      zoom: GLOBE_SCENE.zoom,
      ...camera
    });
    return {reference: reference.pixels, candidate, problems: reference.problems};
  }
);

/** Four elevation tiles of zoom 11 meet at the center: these are recorded. */
const TERRAIN_SCENE: ReferenceScene = {
  id: 'camera-filter-terrain',
  style: 'ofm-positron',
  center: [-121.816, 46.8],
  zoom: 12.6
};

const TERRAIN_POINTS: Point[] = Array.from({length: SIZE * SIZE}, (_, index) => ({
  index,
  position: [
    TERRAIN_SCENE.center[0] + 0.0068 * ((index % SIZE) - 4),
    TERRAIN_SCENE.center[1] + 0.0046 * (4 - Math.floor(index / SIZE))
  ]
}));

const drawTerrain: Draw = async (style, camera) => {
  const terrainStyle = {
    ...style,
    sources: {
      ...style.sources,
      dem: {
        type: 'raster-dem',
        tiles: [toFixtureUrl('https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png')],
        encoding: 'terrarium',
        tileSize: 256,
        minzoom: 11,
        maxzoom: 11,
        bounds: [-121.99, 46.681, -121.642, 46.919]
      }
    },
    terrain: {source: 'dem'}
  };
  const reference = await renderMapLibre(structuredClone(terrainStyle), TERRAIN_SCENE, {
    ...camera,
    elevation: 0
  });
  const candidate = await renderBasemapLayer(structuredClone(terrainStyle), TERRAIN_SCENE, {}, camera);
  return {
    reference: reference.pixels,
    candidate: candidate.pixels,
    problems: [...reference.problems, ...candidate.problems]
  };
};

describe.each(CAMERAS)('terrain, pitch $pitch, bearing $bearing', camera => {
  // The ground hides other symbols near its edges than in MapLibre GL JS, with each filter. Only the
  // symbols that both renderers show without a limit are compared.
  let shown: Promise<number[]> | null = null;
  const getShownPoints = () => {
    shown ||= measure('terrain', {name: 'all', filter: ['>=', ['pitch'], 0]}, TERRAIN_POINTS, camera, drawTerrain)
      .then(({reference, candidate}) => reference.filter(index => candidate.includes(index)));
    return shown;
  };

  test.each(DISTANCE_CASES)('$name', async filterCase => {
    const points = await getShownPoints();
    expect(points.length).toBeGreaterThan(35);
    const measured = await measure('terrain', filterCase, TERRAIN_POINTS, camera, drawTerrain);
    const isDifferent = (index: number) =>
      measured.reference.includes(index) !== measured.candidate.includes(index);
    // The renderers read the elevation from textures of different sizes: one symbol can be on the other
    // side of the limit.
    expect(points.filter(isDifferent).length, JSON.stringify(measured)).toBeLessThanOrEqual(1);
  }, 120_000);
});
