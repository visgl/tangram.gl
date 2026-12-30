// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * Without `fill-outline-color`, the outline of a fill with a `fill-pattern` draws the images of the
 * pattern, as in MapLibre GL JS. Each case draws polygons with both renderers, with and without
 * `fill-antialias`, and compares the pixels that the outlines change. With
 * `VITE_FILL_PATTERN_OUTLINE_OUTPUT=1`, the renders and the measured values of each case are written
 * to `__output__/`.
 */

import {describe, expect, test} from 'vitest';
import {writeComparison} from './comparison-output';
import {toFixtureUrl} from './fixtures';
import {createGlobeRenderer} from './globe-renderer';
import {renderBasemapLayer, renderMapLibre} from './renderers';
import type {ReferenceScene} from './scenes';

const env = (import.meta as any).env || {};
const OUTPUT = env.VITE_FILL_PATTERN_OUTLINE_OUTPUT === '1';

const renderGlobe = createGlobeRenderer();

type OutlineCase = {
  id: string;
  paint: Record<string, unknown>;
  /** The color behind the polygons, far from the colors of the image. Default: white. */
  background?: string;
  pitch?: number;
  zoom?: number;
  /** Draws on a globe, not on a map. */
  isGlobe?: boolean;
  /**
   * The most pixels that may differ by more than 24 of 255 in a channel, as a share of the pixels
   * that the outlines change in one of the renderers. `measured` is the share, and the share without
   * the outlines.
   */
  maxShare: number;
  measured: [number, number];
};

const COLOR_IMAGE = {'fill-pattern': 'liberty:pedestrian_polygon'};
const SDF_IMAGE = {'fill-pattern': 'sdf:disc', 'fill-color': ['get', 'color']};
const DARK = '#10203a';

// The pixels that differ are at the edges of the fills: deck.gl's canvas is multisampled, and that of
// MapLibre GL JS is not.
const CASES: OutlineCase[] = [
  {
    id: 'color image',
    paint: COLOR_IMAGE,
    background: DARK,
    maxShare: 0.05,
    measured: [0.022, 0.67]
  },
  {
    id: 'translucent color image',
    paint: {...COLOR_IMAGE, 'fill-opacity': 0.5},
    background: DARK,
    maxShare: 0.15,
    measured: [0.117, 0.66]
  },
  {id: 'SDF image', paint: SDF_IMAGE, maxShare: 0.08, measured: [0.05, 0.996]},
  {
    id: 'translated',
    paint: {...SDF_IMAGE, 'fill-translate': [9, 6]},
    maxShare: 0.08,
    measured: [0.052, 0.99]
  },
  // MapLibre GL JS interpolates the screen position of an outline with perspective: at a pitch, its
  // outlines fade out between the ends of a long edge.
  {
    id: 'SDF image at a pitch',
    paint: SDF_IMAGE,
    pitch: 50,
    zoom: 3.6,
    maxShare: 0.55,
    measured: [0.47, 0.81]
  },
  // On a globe, the renderers divide the fills into different cells, and place the images exactly
  // only at the corners of the cells. So the images of the fill and of its outline differ a little.
  {
    id: 'color image on a globe',
    paint: COLOR_IMAGE,
    background: DARK,
    isGlobe: true,
    maxShare: 0.16,
    measured: [0.12, 0.73]
  },
  {
    id: 'SDF image on a globe',
    paint: SDF_IMAGE,
    isGlobe: true,
    maxShare: 0.18,
    measured: [0.134, 0.95]
  }
];

function getStyle(paint: Record<string, unknown>, background: string, isGlobe = false): any {
  const polygon = (color: string, coordinates: number[][]) => ({
    type: 'Feature',
    properties: {color},
    geometry: {type: 'Polygon', coordinates: [[...coordinates, coordinates[0]]]}
  });
  const features = [
    polygon('#cc2200', [[-19, -15], [-1, -15], [-1, 15], [-19, 15]]),
    polygon('#0044cc', [[3, -14], [19, -9], [16, 14], [1, 11]]),
    // Narrower than a pixel: only its outline draws.
    polygon('#118833', [[-20, 18], [20, 21], [-20, 18.05]])
  ];
  return {
    version: 8,
    ...(isGlobe && {projection: {type: 'globe'}}),
    sprite: [
      {id: 'sdf', url: toFixtureUrl('https://sprites/sdf-disc')},
      {id: 'liberty', url: toFixtureUrl('https://tiles.openfreemap.org/sprites/ofm_f384/ofm')}
    ],
    sources: {polygons: {type: 'geojson', data: {type: 'FeatureCollection', features}}},
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': background}},
      {id: 'polygons', type: 'fill', source: 'polygons', paint}
    ]
  };
}

/** The renders of one renderer, with and without the outlines. */
type OutlineRenders = {outlined: Uint8ClampedArray; plain: Uint8ClampedArray};

/**
 * The pixels that the outlines change in one of the renderers, and those of them in which
 * `candidate` differs from `reference`, with and without the outlines.
 */
function countOutlinePixels(reference: OutlineRenders, candidate: OutlineRenders) {
  const count = {outlined: 0, different: 0, differentWithout: 0};
  for (let index = 0; index < reference.outlined.length; index += 4) {
    const getLargestDifference = (a: Uint8ClampedArray, b: Uint8ClampedArray) =>
      Math.max(...[0, 1, 2].map(channel => Math.abs(a[index + channel] - b[index + channel])));
    const isOutlined = [reference, candidate].some(
      ({outlined, plain}) => getLargestDifference(outlined, plain) > 5
    );
    if (isOutlined) {
      count.outlined++;
      count.different += getLargestDifference(reference.outlined, candidate.outlined) > 24 ? 1 : 0;
      count.differentWithout += getLargestDifference(reference.outlined, candidate.plain) > 24 ? 1 : 0;
    }
  }
  return count;
}

describe('the outline of a patterned fill', () => {
  test.each(CASES)('$id', async ({id, paint, background = '#ffffff', pitch = 0, zoom = 3, isGlobe, maxShare}) => {
    const scene: ReferenceScene = {id: 'fill-pattern-outline', style: 'ofm-positron', center: [0, 0], zoom};
    const drawReference = async (style: any) => {
      const {pixels, problems} = await renderMapLibre(style, scene, {pitch});
      expect(problems).toEqual([]);
      return pixels;
    };
    const drawCandidate = async (style: any) => {
      if (isGlobe) return renderGlobe(style, {longitude: 0, latitude: 0, zoom, pitch});
      const {pixels, problems} = await renderBasemapLayer(style, scene, {}, {pitch});
      expect(problems).toEqual([]);
      return pixels;
    };
    const draw = async (drawStyle: (style: any) => Promise<Uint8ClampedArray>): Promise<OutlineRenders> => ({
      outlined: await drawStyle(getStyle(paint, background, isGlobe)),
      plain: await drawStyle(getStyle({...paint, 'fill-antialias': false}, background, isGlobe))
    });
    const reference = await draw(drawReference);
    const candidate = await draw(drawCandidate);

    const count = countOutlinePixels(reference, candidate);
    const share = count.different / count.outlined;
    const shareWithout = count.differentWithout / count.outlined;
    if (OUTPUT) {
      await writeComparison(
        `fill-pattern-outline-${id}`,
        [reference.outlined, candidate.outlined, candidate.plain],
        {...count, share, shareWithout}
      );
    }
    expect(count.outlined, 'pixels of the outlines').toBeGreaterThan(500);
    expect(share, 'share of different pixels').toBeLessThan(maxShare);
    expect(shareWithout, 'share of different pixels without the outlines').toBeGreaterThan(0.5);
  }, 120_000);
});
