// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * `symbol-height-offset` and `symbol-height-anchor` draw and collide where MapLibre GL JS draws
 * them: the text and the icon of a point at a height in meters above the ground.
 *
 * Each drawing case draws one point's symbol over black with both renderers, and compares the
 * centroids and the numbers of their drawn pixels. As a control, MapLibre's symbol on the ground
 * must lie far from its raised one. The collision case raises a red label onto a white one, which
 * MapLibre then hides; on the ground, both are drawn. With `VITE_SYMBOL_HEIGHT_OUTPUT=1`, the
 * renders and the measured values of each case are written to `__output__/`.
 */

import {describe, expect, test} from 'vitest';
import {writeComparison} from './comparison-output';
import {loadReferenceStyle, toFixtureUrl} from './fixtures';
import {createGlobeRenderer} from './globe-renderer';
import {renderBasemapLayer, renderMapLibre, type RenderOptions} from './renderers';
import {VIEWPORT, type ReferenceScene} from './scenes';

const env = (import.meta as any).env || {};
const OUTPUT = env.VITE_SYMBOL_HEIGHT_OUTPUT === '1';

/** At an integer zoom, where both renderers evaluate a zoom expression at the same zoom. */
const SCENE: ReferenceScene = {
  id: 'symbol-height-z15',
  style: 'ofm-positron',
  center: [0, 45],
  zoom: 15
};

/** The greatest distance, in pixels, between the centroids of a symbol in both renders. */
const MAX_CENTROID_DISTANCE = 2;
/** The least distance, in pixels, between MapLibre's symbol at its height and on the ground. */
const MIN_CONTROL_DISTANCE = 20;
/** The least ratio of the numbers of pixels of a symbol in the two renders. */
const MIN_SIZE_RATIO = 0.85;

/** The degrees of one meter at the center of the scene. */
const DEGREES_NORTH = 1 / 111_195;
const DEGREES_EAST = DEGREES_NORTH / Math.cos((45 * Math.PI) / 180);
/** A position in meters to the east and to the north of the center. */
const at = (east: number, north: number) => [east * DEGREES_EAST, 45 + north * DEGREES_NORTH];

const TEXT = {
  'text-field': 'Label',
  'text-font': ['Noto Sans Regular'],
  'text-size': 24,
  'text-allow-overlap': true
};
const ICON = {'icon-image': 'plain', 'icon-size': 2, 'icon-allow-overlap': true};
const PITCHED = {pitch: 60, bearing: 30};

type HeightCase = {
  name: string;
  layout: Record<string, unknown>;
  camera?: RenderOptions;
  paint?: Record<string, unknown>;
  /** The point, in meters from the center. */
  position?: [number, number];
  properties?: Record<string, unknown>;
};

const CASES: HeightCase[] = [
  // In a flat view, a raised symbol is closer to the camera, and moves away from the center.
  {
    name: 'text on a flat map',
    layout: {...TEXT, 'symbol-height-offset': 300},
    position: [250, 150]
  },
  {
    name: 'icon on a flat map',
    layout: {...ICON, 'symbol-height-offset': 300},
    position: [250, 150]
  },
  {name: 'text', layout: {...TEXT, 'symbol-height-offset': 200}, camera: PITCHED},
  {name: 'icon', layout: {...ICON, 'symbol-height-offset': 200}, camera: PITCHED},
  {
    name: 'below the ground',
    layout: {...ICON, 'symbol-height-offset': -200},
    camera: PITCHED
  },
  {
    name: 'height of a feature',
    layout: {...ICON, 'symbol-height-offset': ['*', 2, ['get', 'height']]},
    camera: PITCHED,
    properties: {height: 90}
  },
  {
    name: 'height by zoom',
    layout: {
      ...ICON,
      'symbol-height-offset': ['interpolate', ['linear'], ['zoom'], 14, 0, 16, ['get', 'height']]
    },
    camera: PITCHED,
    properties: {height: 400}
  },
  {
    // Without a terrain, the ground is at sea level.
    name: 'above sea level',
    layout: {...ICON, 'symbol-height-offset': 200, 'symbol-height-anchor': 'absolute'},
    camera: PITCHED
  },
  {
    name: 'text in the map plane',
    layout: {
      ...TEXT,
      'text-rotation-alignment': 'map',
      'text-pitch-alignment': 'map',
      'symbol-height-offset': 200
    },
    camera: PITCHED
  },
  {
    name: 'icon in the map plane',
    layout: {
      ...ICON,
      'icon-rotation-alignment': 'map',
      'icon-pitch-alignment': 'map',
      'symbol-height-offset': 200
    },
    camera: PITCHED
  },
  {
    name: 'text turned to the map',
    layout: {
      ...TEXT,
      'text-rotation-alignment': 'map',
      'text-pitch-alignment': 'viewport',
      'symbol-height-offset': 200
    },
    camera: PITCHED
  },
  {
    name: 'text with a variable anchor',
    layout: {
      ...TEXT,
      'text-variable-anchor': ['top', 'left'],
      'text-radial-offset': 0.5,
      'symbol-height-offset': 200
    },
    camera: PITCHED
  },
  {
    name: 'moved icon',
    layout: {...ICON, 'symbol-height-offset': 200},
    paint: {'icon-translate': [60, 30]},
    camera: PITCHED
  }
];

async function getStyle({layout, paint, position = [0, 0], properties = {}}: HeightCase) {
  const reference = await loadReferenceStyle(SCENE.style);
  return {
    version: 8,
    glyphs: reference.glyphs,
    sprite: toFixtureUrl('https://sprites/icon-text-fit'),
    sources: {
      points: {
        type: 'geojson',
        data: {
          type: 'Feature',
          geometry: {type: 'Point', coordinates: at(...position)},
          properties
        }
      }
    },
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#000000'}},
      {
        id: 'symbols',
        type: 'symbol',
        source: 'points',
        layout,
        paint: {'text-color': '#ffffff', ...paint}
      }
    ]
  };
}

const isBright = (r: number, g: number, b: number) => r + g + b > 192;
/** The left half of the icon is green. */
const isGreen = (r: number, g: number, b: number) => g > 192 && r < 64 && b < 64;

/** The centroid of the symbol's pixels, by default all pixels that are not black, and their number. */
function getCentroid(pixels: Uint8ClampedArray, isSymbol = isBright) {
  let n = 0;
  let sx = 0;
  let sy = 0;
  for (let index = 0; index < pixels.length; index += 4) {
    if (isSymbol(pixels[index], pixels[index + 1], pixels[index + 2])) {
      const pixel = index / 4;
      n++;
      sx += pixel % VIEWPORT.width;
      sy += Math.floor(pixel / VIEWPORT.width);
    }
  }
  return {x: sx / n, y: sy / n, pixels: n};
}

describe('symbol-height-offset', () => {
  test.each(CASES)('$name', async heightCase => {
    const {name, camera = {}, layout} = heightCase;
    const {'symbol-height-offset': _, ...onGround} = layout;
    const style = await getStyle(heightCase);
    const reference = await renderMapLibre(structuredClone(style), SCENE, camera);
    const candidate = await renderBasemapLayer(structuredClone(style), SCENE, {}, camera);
    const control = await renderMapLibre(
      await getStyle({...heightCase, layout: onGround}),
      SCENE,
      camera
    );
    const raised = getCentroid(reference.pixels);
    const drawn = getCentroid(candidate.pixels);
    const ground = getCentroid(control.pixels);
    const distance = Math.hypot(drawn.x - raised.x, drawn.y - raised.y);
    const measured = {raised, drawn, ground, distance};
    if (OUTPUT) {
      await writeComparison(
        `symbol-height-${name}`,
        [reference.pixels, candidate.pixels, control.pixels],
        measured
      );
    }
    const message = JSON.stringify(measured);
    expect(reference.problems).toEqual([]);
    expect(candidate.problems).toEqual([]);
    expect(raised.pixels, message).toBeGreaterThan(100);
    expect(drawn.pixels, message).toBeGreaterThan(100);
    expect(Math.hypot(ground.x - raised.x, ground.y - raised.y), message).toBeGreaterThan(
      MIN_CONTROL_DISTANCE
    );
    expect(distance, message).toBeLessThan(MAX_CENTROID_DISTANCE);
    expect(drawn.pixels / raised.pixels, message).toBeGreaterThan(MIN_SIZE_RATIO);
    expect(drawn.pixels / raised.pixels, message).toBeLessThan(1 / MIN_SIZE_RATIO);
  }, 120_000);

  test('a raised label collides where it is drawn', async () => {
    const reference = await loadReferenceStyle(SCENE.style);
    const label = (id: string, color: string, height: number) => ({
      id,
      type: 'symbol',
      source: id,
      layout: {
        'text-field': 'Label',
        'text-font': ['Noto Sans Regular'],
        'text-size': 24,
        ...(height ? {'symbol-height-offset': height} : {})
      },
      paint: {'text-color': color}
    });
    const point = (coordinates: number[]) => ({
      type: 'geojson',
      data: {type: 'Feature', geometry: {type: 'Point', coordinates}, properties: {}}
    });
    const camera = {pitch: 60};
    const getCollisionStyle = (height: number) => ({
      version: 8,
      glyphs: reference.glyphs,
      // The red label is in front of the white one. At 200 meters, it covers it.
      sources: {white: point(at(0, 0)), red: point(at(0, -300))},
      layers: [
        {id: 'background', type: 'background', paint: {'background-color': '#000000'}},
        label('white', '#ffffff', 0),
        label('red', '#ff0000', height)
      ]
    });
    // White pixels and red pixels.
    const count = (pixels: Uint8ClampedArray) => {
      let white = 0;
      let red = 0;
      for (let index = 0; index < pixels.length; index += 4) {
        const [r, g, b] = [pixels[index], pixels[index + 1], pixels[index + 2]];
        if (r > 128 && g > 128 && b > 128) white++;
        else if (r > 128 && g < 64 && b < 64) red++;
      }
      return {white, red};
    };
    for (const [name, height] of [['on the ground', 0], ['at its height', 200]] as const) {
      const style = getCollisionStyle(height);
      const maplibre = await renderMapLibre(structuredClone(style), SCENE, camera);
      const candidate = await renderBasemapLayer(structuredClone(style), SCENE, {}, camera);
      const measured = {maplibre: count(maplibre.pixels), candidate: count(candidate.pixels)};
      const message = `${name}: ${JSON.stringify(measured)}`;
      if (OUTPUT) {
        await writeComparison(
          `symbol-height-collision-${name}`,
          [maplibre.pixels, candidate.pixels],
          measured
        );
      }
      expect(candidate.problems, message).toEqual([]);
      for (const {white, red} of [measured.maplibre, measured.candidate]) {
        expect(red, message).toBeGreaterThan(100);
        // At its height, only the red label is drawn, of the layer on top.
        if (height) {
          expect(white, message).toBe(0);
        } else {
          expect(white, message).toBeGreaterThan(100);
        }
      }
    }
  }, 120_000);
});

describe('symbol-height-offset on a globe', () => {
  const renderGlobe = createGlobeRenderer();
  const HEIGHT = 2_000_000;

  type GlobeCase = {
    name: string;
    point: [number, number];
    height?: number;
    zoom?: number;
    pitch?: number;
    layout?: Record<string, unknown>;
    /** The layout of a second symbol at the same place, in a layer on top. */
    top?: Record<string, unknown>;
    /** Whether the globe or the second symbol hides the symbol. */
    isHidden?: boolean;
  };

  // The buffer of a tile repeats the points near its edges. Each symbol that shows is in the middle
  // of its tile, so that only one tile draws the soft edges of its icon.
  const GLOBE_CASES: GlobeCase[] = [
    {name: 'above the ground', point: [30, 25], zoom: 2},
    {name: 'below the ground', point: [30, 25], zoom: 2, height: -HEIGHT},
    {name: 'in a pitched view', point: [30, 25], zoom: 2, pitch: 50, height: HEIGHT / 4},
    {name: 'flat above the ground', point: [30, 25], zoom: 2, layout: {'icon-pitch-alignment': 'map'}},
    {name: 'past the horizon on the ground', point: [88, 0], height: 0, isHidden: true},
    {name: 'past the horizon', point: [88, 0]},
    {name: 'behind the globe', point: [140, 0], isHidden: true},
    {
      name: 'flat past the horizon',
      point: [100, 0],
      layout: {'icon-pitch-alignment': 'map'},
      isHidden: true
    },
    {
      // The flat symbol does not show, but keeps its place.
      name: 'below a flat symbol past the horizon',
      point: [100, 0],
      layout: {'icon-allow-overlap': false},
      top: {'icon-allow-overlap': false, 'icon-pitch-alignment': 'map'},
      isHidden: true
    }
  ];

  test.each(GLOBE_CASES)('$name', async globeCase => {
    const {name, point, height = HEIGHT, zoom = 0, pitch = 0, top, isHidden = false} = globeCase;
    const layout = {
      ...ICON,
      ...globeCase.layout,
      ...(height ? {'symbol-height-offset': height} : {})
    };
    const style: any = await getStyle({name, layout});
    if (top) {
      style.layers.push({...style.layers[1], id: 'top', layout: {...layout, ...top}});
    }
    style.projection = {type: 'globe'};
    style.sources.points.data.geometry.coordinates = point;
    const scene: ReferenceScene = {id: 'height-globe', style: SCENE.style, center: [0, 0], zoom};
    const reference = await renderMapLibre(structuredClone(style), scene, {pitch});
    const candidate = await renderGlobe(style, {longitude: 0, latitude: 0, zoom, pitch});
    // The page around the globe is white.
    const expected = getCentroid(reference.pixels, isGreen);
    const actual = getCentroid(candidate, isGreen);
    const measured = {reference: expected, candidate: actual};
    if (OUTPUT) {
      await writeComparison(
        `symbol-height-globe-${name}`,
        [reference.pixels, new Uint8ClampedArray(candidate)],
        measured
      );
    }
    const message = JSON.stringify(measured);
    expect(reference.problems).toEqual([]);
    if (isHidden) {
      expect(expected.pixels, message).toBe(0);
      expect(actual.pixels, message).toBe(0);
    } else {
      expect(expected.pixels, message).toBeGreaterThan(100);
      expect(actual.pixels, message).toBeGreaterThan(100);
      expect(Math.hypot(actual.x - expected.x, actual.y - expected.y), message).toBeLessThan(
        MAX_CENTROID_DISTANCE
      );
      expect(actual.pixels / expected.pixels, message).toBeGreaterThan(MIN_SIZE_RATIO);
      expect(actual.pixels / expected.pixels, message).toBeLessThan(1 / MIN_SIZE_RATIO);
    }
  }, 120_000);
});
