// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * `background-pattern` and `fill-pattern` draw as MapLibre GL JS draws them: the sprite image
 * repeated across the whole map, anchored to the map, at its CSS-pixel size at the integer zoom,
 * scaled with the map between integer zooms, times the opacity. Each case draws a style of only a
 * patterned layer, which covers the view, with both renderers and compares every pixel. As a
 * control, the same layer in a plain color must differ. With `VITE_PATTERN_PLACEMENT_OUTPUT=1`, the
 * renders and the measured values of each case are written to `__output__/`.
 */

import {describe, expect, test} from 'vitest';
import {writeComparison} from './comparison-output';
import {loadReferenceStyle} from './fixtures';
import {createGlobeRenderer} from './globe-renderer';
import {renderBasemapLayer, renderMapLibre} from './renderers';
import {VIEWPORT, type ReferenceScene} from './scenes';

const env = (import.meta as any).env || {};
const OUTPUT = env.VITE_PATTERN_PLACEMENT_OUTPUT === '1';

const SCENE: ReferenceScene = {
  id: 'pattern-placement-z3.3',
  style: 'ofm-liberty',
  center: [10, 45],
  zoom: 3.3
};

type PatternCase = {
  id: string;
  pattern: unknown;
  opacity?: number;
  zoom?: number;
};

const renderGlobe = createGlobeRenderer();

const LAYER_TYPES = ['background', 'fill'] as const;
type PatternLayerType = (typeof LAYER_TYPES)[number];

/**
 * `us-highway_3` (21 x 17 pixels, its top unlike its bottom) and `road_4` (31 x 14), from the
 * style's sprite. Neither size divides the world's size in pixels, so a pattern anchored anywhere
 * but MapLibre's origin, or flipped, draws its repeats elsewhere.
 */
const CASES: PatternCase[] = [
  {id: 'highway shield', pattern: 'us-highway_3'},
  {id: 'road shield', pattern: 'road_4'},
  {id: 'half opacity', pattern: 'road_4', opacity: 0.5},
  // Between integer zooms, the pattern scales with the map: 2^0.8 times its size here.
  {id: 'scaled between integer zooms, z3.8', pattern: 'road_4', zoom: 3.8},
  // Far from the map's origin in pixels, where single precision would misplace the repeats.
  {id: 'high zoom, z16.3', pattern: 'us-highway_3', zoom: 16.3},
  // The image of the integer zoom, at rest: MapLibre cross-fades from the previous one only for
  // its `fadeDuration` after the zoom crosses an integer.
  {
    id: 'image by zoom, z4.2',
    pattern: ['step', ['zoom'], 'road_4', 4, 'us-highway_3'],
    zoom: 4.2
  }
];

/**
 * The most the median pixel may differ, as the sum of its RGB differences. Measured: 0.
 */
const MEDIAN_PIXEL_TOLERANCE = 24;

/**
 * The most the 95th percentile of those differences may be, at the edges of the images. Measured:
 * 2 to 15. In `background-color`, 189 to 383; with the rows placed from the bottom of the world
 * instead of the top, 300 to 384.
 */
const P95_PIXEL_TOLERANCE = 60;

/** A style of one layer that covers the view, in a plain color or with a pattern. */
async function getStyle(type: PatternLayerType, pattern?: unknown, opacity = 1): Promise<any> {
  const {sprite} = await loadReferenceStyle(SCENE.style);
  const ring = [[-170, -80], [170, -80], [170, 80], [-170, 80], [-170, -80]];
  const paint = {
    [`${type}-color`]: '#ff00ff',
    [`${type}-opacity`]: opacity,
    ...(pattern !== undefined && {[`${type}-pattern`]: pattern})
  };
  return {
    version: 8,
    sprite,
    // A render is complete once the tiles of its sources have loaded: the source of a background has
    // a layer without features.
    sources: {world: {type: 'geojson', data: {type: 'Polygon', coordinates: [ring]}}},
    layers: [
      {id: 'pattern', type, ...(type === 'fill' && {source: 'world'}), paint},
      {id: 'empty', type: 'line', source: 'world', filter: ['==', ['geometry-type'], 'Point']}
    ]
  };
}

/**
 * The median and 95th percentile of the summed RGB differences of the pixels of `reference` and
 * `candidate` in the columns from `left`, with `candidate` read `shift` columns to the right.
 */
function comparePixels(
  reference: Uint8ClampedArray,
  candidate: Uint8ClampedArray,
  {shift = 0, left = 0}: {shift?: number; left?: number} = {}
) {
  const {width, height} = VIEWPORT;
  const differences: number[] = [];
  for (let y = 0; y < height; y++) {
    for (let x = left; x < width - shift; x++) {
      const r = (y * width + x) * 4;
      const c = (y * width + x + shift) * 4;
      let difference = 0;
      for (let channel = 0; channel < 3; channel++) {
        difference += Math.abs(reference[r + channel] - candidate[c + channel]);
      }
      differences.push(difference);
    }
  }
  differences.sort((a, b) => a - b);
  const percentile = (share: number) => differences[Math.floor(differences.length * share)] ?? 0;
  return {medianDifference: percentile(0.5), p95Difference: percentile(0.95)};
}

/**
 * The 95th percentile of the difference between each pixel of one image and the pixel of the other
 * image within one pixel of it that has the nearest color. Both renderers draw a globe as a mesh of
 * flat triangles, and their meshes are different.
 */
function compareNearbyPixels(reference: Uint8ClampedArray, candidate: Uint8ClampedArray): number {
  const {width, height} = VIEWPORT;
  const differences: number[] = [];
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const r = (y * width + x) * 4;
      let nearest = Infinity;
      for (const dy of [-1, 0, 1]) {
        for (const dx of [-1, 0, 1]) {
          const c = r + (dy * width + dx) * 4;
          const difference = [0, 1, 2].reduce(
            (sum, channel) => sum + Math.abs(reference[r + channel] - candidate[c + channel]),
            0
          );
          nearest = Math.min(nearest, difference);
        }
      }
      differences.push(nearest);
    }
  }
  differences.sort((a, b) => a - b);
  return differences[Math.floor(differences.length * 0.95)];
}

function expectWithinTolerance(
  label: string,
  comparison: {medianDifference: number; p95Difference: number}
) {
  expect(comparison.medianDifference, `${label}: median`).toBeLessThanOrEqual(
    MEDIAN_PIXEL_TOLERANCE
  );
  expect(comparison.p95Difference, `${label}: 95th percentile`).toBeLessThanOrEqual(
    P95_PIXEL_TOLERANCE
  );
}

describe.each(LAYER_TYPES)('%s-pattern', type => {
  test.each(CASES)('$id', async ({id, pattern, opacity, zoom}) => {
    const scene = zoom ? {...SCENE, zoom} : SCENE;
    const style = await getStyle(type, pattern, opacity);
    const reference = await renderMapLibre(structuredClone(style), scene);
    const candidate = await renderBasemapLayer(structuredClone(style), scene);
    const plain = await renderBasemapLayer(await getStyle(type, undefined, opacity), scene);
    expect(reference.problems).toEqual([]);
    expect(candidate.problems).toEqual([]);

    const patterned = comparePixels(reference.pixels, candidate.pixels);
    const control = comparePixels(reference.pixels, plain.pixels);
    if (OUTPUT) {
      await writeComparison(
        `${type}-pattern-${id}`,
        [reference.pixels, candidate.pixels, plain.pixels],
        {patterned, control}
      );
    }
    expectWithinTolerance(id, patterned);
    expect(control.p95Difference, 'the plain color differs').toBeGreaterThan(
      2 * P95_PIXEL_TOLERANCE
    );
  }, 120_000);

  test('stays anchored to the map when the map pans', async () => {
    // East by 50 pixels, which is no whole number of either image's repeats.
    const PAN = 50;
    const style = await getStyle(type, 'us-highway_3');
    const panned: ReferenceScene = {
      ...SCENE,
      center: [SCENE.center[0] + (PAN * 360) / (512 * 2 ** SCENE.zoom), SCENE.center[1]]
    };
    const before = await renderBasemapLayer(structuredClone(style), SCENE);
    const after = await renderBasemapLayer(structuredClone(style), panned);
    const reference = await renderMapLibre(structuredClone(style), panned);
    expect(after.problems).toEqual([]);
    expect(reference.problems).toEqual([]);

    // The pattern moves with the map: what was `PAN` pixels to the right is now at each pixel.
    const moved = comparePixels(after.pixels, before.pixels, {shift: PAN});
    // A control: in place, the pattern does not match, so the pan moved it.
    const inPlace = comparePixels(after.pixels, before.pixels, {left: PAN});
    const matchesMapLibre = comparePixels(reference.pixels, after.pixels);
    if (OUTPUT) {
      await writeComparison(
        `${type}-pattern-pan`,
        [reference.pixels, after.pixels, before.pixels],
        {moved, inPlace, matchesMapLibre}
      );
    }
    expectWithinTolerance('moved with the map', moved);
    expectWithinTolerance('panned, against MapLibre', matchesMapLibre);
    expect(inPlace.p95Difference, 'the pan moves the pattern').toBeGreaterThan(
      2 * P95_PIXEL_TOLERANCE
    );
  }, 120_000);
});

describe.each(LAYER_TYPES)('%s-pattern on a globe', type => {
  // Low zooms: in the software renderer of the CI, MapLibre GL JS draws its own globe away from its
  // place on a GPU. The distance is less than one pixel here, and five pixels at zoom 8.8.
  test.each([
    {pattern: 'road_4', zoom: 3.3, latitude: 45},
    {pattern: 'us-highway_3', zoom: 4.8, latitude: 45},
    // Near a pole, the images are small, and a triangle of the globe has many of them.
    {pattern: 'us-highway_3', zoom: 4.8, latitude: 73}
  ])('$pattern, z$zoom, latitude $latitude', async ({pattern, zoom, latitude}) => {
    const [longitude] = SCENE.center;
    const scene: ReferenceScene = {...SCENE, center: [longitude, latitude], zoom};
    const style = {...(await getStyle(type, pattern)), projection: {type: 'globe'}};
    style.layers.unshift({id: 'page', type: 'background', paint: {'background-color': '#ffffff'}});
    const reference = await renderMapLibre(structuredClone(style), scene);
    const candidate = await renderGlobe(structuredClone(style), {longitude, latitude, zoom});
    const plainStyle = structuredClone(style);
    delete plainStyle.layers[1].paint[`${type}-pattern`];
    const plain = await renderGlobe(plainStyle, {longitude, latitude, zoom});
    expect(reference.problems).toEqual([]);

    const patterned = compareNearbyPixels(reference.pixels, candidate);
    const control = compareNearbyPixels(reference.pixels, plain);
    if (OUTPUT) {
      await writeComparison(
        `${type}-pattern-globe-${pattern}-z${zoom}-${latitude}`,
        [reference.pixels, candidate, plain],
        {patterned, control}
      );
    }
    expect(patterned).toBeLessThanOrEqual(P95_PIXEL_TOLERANCE);
    expect(control, 'the plain color differs').toBeGreaterThan(2 * P95_PIXEL_TOLERANCE);
  }, 120_000);
});
