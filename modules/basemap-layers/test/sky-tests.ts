// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {MapView, _GlobeView as GlobeView, type Viewport} from '@deck.gl/core';
import {ScatterplotLayer} from '@deck.gl/layers';
import {describe, expect, test} from 'vitest';
import {getSkyUniforms} from '../src/atmosphere-layer';
import {BasemapLayer} from '../src/basemap-layer';
import {evaluateStyleSky} from '../src/style-expression';
import {
  SIZE,
  createBackendRenderer,
  expectColor,
  pixel,
  type BackendPaintTestOptions,
  type RenderView
} from './backend-paint-tests';

const SKY_COLOR = [25, 158, 243];
const HORIZON_COLOR = [255, 220, 160];
const BACKGROUND_COLOR = [60, 110, 60];
const SKY_HORIZON_BLEND = 0.5;

/** A style with a background, a sky with `sky` over its properties, and a `light`. */
function skyBasemap(
  sky: Record<string, unknown> | null = {},
  props: Record<string, unknown> = {},
  light?: Record<string, unknown>
) {
  return new BasemapLayer({
    id: 'sky-basemap',
    atmosphere: true,
    ...props,
    style: {
      version: 8,
      sources: {},
      ...(light ? {light} : {}),
      ...(sky
        ? {
            sky: {
              'sky-color': `rgb(${SKY_COLOR.join(', ')})`,
              'horizon-color': `rgb(${HORIZON_COLOR.join(', ')})`,
              'sky-horizon-blend': SKY_HORIZON_BLEND,
              ...sky
            }
          }
        : {}),
      layers: [
        {
          id: 'background',
          type: 'background',
          paint: {'background-color': `rgb(${BACKGROUND_COLOR.join(', ')})`}
        }
      ]
    } as any
  });
}

const CIRCLE_COLOR = [220, 40, 60];

/** The height of the wall of {@link terrainBasemap}, in meters. */
const WALL_HEIGHT = 5000;

/** A terrarium tile: a wall of {@link WALL_HEIGHT} across its west half, and sea level around it. */
async function fetchWallTile(): Promise<Response> {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const context = canvas.getContext('2d')!;
  context.fillStyle = 'rgb(128, 0, 0)';
  context.fillRect(0, 0, size, size);
  context.fillStyle = `rgb(${128 + Math.floor(WALL_HEIGHT / 256)}, ${WALL_HEIGHT % 256}, 0)`;
  context.fillRect(0, size * 0.4, size / 2, size * 0.1);
  return new Response(await new Promise<Blob | null>(resolve => canvas.toBlob(resolve)));
}

/**
 * The basemap of {@link skyBasemap} on a terrain with walls, which rise above the horizon. A circle
 * in {@link CIRCLE_COLOR} is on the flat ground at longitude and latitude 0.
 */
function terrainBasemap(sky: Record<string, unknown> | null, props: Record<string, unknown> = {}) {
  const {style} = skyBasemap(sky).props as any;
  return new BasemapLayer({
    id: 'sky-terrain-basemap',
    atmosphere: true,
    loadOptions: {fetch: fetchWallTile},
    ...props,
    style: {
      ...style,
      sources: {
        dem: {
          type: 'raster-dem',
          tiles: ['https://dem.test/{z}/{x}/{y}.png'],
          encoding: 'terrarium',
          tileSize: 256,
          maxzoom: 10
        },
        center: {type: 'geojson', data: {type: 'Point', coordinates: [0, 0]}}
      },
      terrain: {source: 'dem'},
      layers: [
        ...style.layers,
        {
          id: 'circle',
          type: 'circle',
          source: 'center',
          paint: {'circle-color': `rgb(${CIRCLE_COLOR})`, 'circle-radius': 10}
        }
      ]
    }
  } as any);
}

/**
 * MapLibre GL JS's sky color in the pixel row `row` from the top of a `SIZE` view at `pitch`:
 * `sky_frag.glsl` with the horizon line of `getMercatorHorizon`, for deck.gl's default field of
 * view, which is MapLibre's. Null below the horizon line, and in the `margin` pixels above it.
 */
function referenceSkyColor(row: number, pitch: number, margin = 0): number[] | null {
  const focalLength = (SIZE / 2) * 3;
  const pitchRadians = (pitch * Math.PI) / 180;
  const horizon =
    focalLength *
    Math.min(
      Math.tan(Math.PI / 2 - pitchRadians) * 0.85,
      Math.tan((89.25 * Math.PI) / 180 - pitchRadians)
    );
  const blend = SIZE - (row + 0.5) - (SIZE / 2 + horizon);
  const band = (SKY_HORIZON_BLEND * SIZE) / 2;
  if (blend <= margin) {
    return null;
  }
  if (blend >= band) {
    return SKY_COLOR;
  }
  const t = (1 - blend / band) ** 2;
  return SKY_COLOR.map((value, i) => value + (HORIZON_COLOR[i] - value) * t);
}

/**
 * The pixels of a globe view whose ray meets the sphere of the globe at least a pixel inside its
 * limb (`inside`), and those of them that show the white page (`page`).
 */
function getGlobeGaps(image: ImageData, viewport: Viewport): {inside: number; page: number} {
  const uniforms = getSkyUniforms(viewport, {
    pass: 'sky',
    sky: evaluateStyleSky({}, 0),
    light: {anchor: 'viewport', position: [1.15, 210, 30]}
  })!;
  const [centerX, centerY, centerZ, radius] = uniforms.globe;
  const focalLength = uniforms.screen[1];
  let inside = 0;
  let page = 0;
  for (let row = 0; row < SIZE; row++) {
    for (let column = 0; column < SIZE; column++) {
      const clipX = ((column + 0.5) / SIZE) * 2 - 1;
      const clipY = 1 - ((row + 0.5) / SIZE) * 2;
      const [x, y, z, w] = uniforms.inverseProjection.transform([clipX, clipY, -1, 1]) as number[];
      const size = Math.hypot(x, y, z);
      // The distance along the ray to the point closest to the center of the globe.
      const along = (x * centerX + y * centerY + z * centerZ) / size;
      const closest = Math.sqrt(Math.max(centerX ** 2 + centerY ** 2 + centerZ ** 2 - along ** 2, 0));
      if (w === 0 || along <= 0 || closest > radius - along / focalLength) {
        continue;
      }
      inside++;
      const [r, g, b] = pixel(image, column, row);
      if (r + g + b === 765) {
        page++;
      }
    }
  }
  return {inside, page};
}

/** Registers the tests of the style's `sky` for one GPU backend. */
export function defineSkyTests(options: BackendPaintTestOptions): void {
  const {deviceType} = options;
  const render = createBackendRenderer(options);

  describe(`${deviceType}: sky on a map`, () => {
    const PITCH = 80;
    const VIEW: RenderView = {
      view: new MapView({id: 'sky-map'}),
      viewState: {longitude: 0, latitude: 0, zoom: 5, pitch: PITCH, bearing: 0}
    };

    test('draws the sky and the horizon above the horizon line, as MapLibre does', async () => {
      const image = await render([skyBasemap()], VIEW);
      const column = SIZE / 2;
      let checked = 0;
      for (let row = 0; row < SIZE; row++) {
        // deck.gl's far plane ends the ground up to 2 pixels above MapLibre's horizon line.
        const expected = referenceSkyColor(row, PITCH, 3);
        if (expected) {
          expectColor(pixel(image, column, row).slice(0, 3), expected, 3);
          checked++;
        }
      }
      // The sky color, the band and the horizon line are all in the view.
      expect(referenceSkyColor(0, PITCH)).toEqual(SKY_COLOR);
      expect(checked).toBeGreaterThan(25);
      // The ground below.
      expectColor(pixel(image, column, SIZE - 1).slice(0, 3), BACKGROUND_COLOR);
    });

    test('draws no sky without a style sky, or with atmosphere: false', async () => {
      for (const layer of [skyBasemap(null), skyBasemap({}, {atmosphere: false})]) {
        const image = await render([layer], VIEW);
        expectColor(pixel(image, SIZE / 2, 0).slice(0, 3), [255, 255, 255]);
        expectColor(pixel(image, SIZE / 2, SIZE - 1).slice(0, 3), BACKGROUND_COLOR);
      }
    });

    test('evaluates zoom expressions at the zoom of the view, as MapLibre does', async () => {
      // A zoom between two style steps: the sky must not keep the value of the step below.
      const sky = {'sky-color': ['interpolate', ['linear'], ['zoom'], 5, '#000000', 6, '#ffffff']};
      for (const zoom of [5.1, 5.2]) {
        const image = await render([skyBasemap(sky)], {
          ...VIEW,
          viewState: {...VIEW.viewState, zoom}
        });
        const gray = Math.round((zoom - 5) * 255);
        expectColor(pixel(image, SIZE / 2, 0).slice(0, 3), [gray, gray, gray], 3);
      }
    });

    test('draws nothing over a map seen from above', async () => {
      const image = await render([skyBasemap()], {...VIEW, viewState: {...VIEW.viewState, pitch: 0}});
      for (const row of [0, SIZE / 2, SIZE - 1]) {
        expectColor(pixel(image, SIZE / 2, row).slice(0, 3), BACKGROUND_COLOR);
      }
    });
  });

  describe(`${deviceType}: sky behind a terrain`, () => {
    const PITCH = 80;
    const viewState = {longitude: 0, latitude: 0, zoom: 10, pitch: PITCH, bearing: 0};
    // No fog: only the sky is different.
    const SKY = {'fog-ground-blend': 1, 'atmosphere-blend': 0};
    const VIEWS: [string, RenderView][] = [
      ['map', {view: new MapView({id: 'sky-terrain-map'}), viewState}],
      ['globe', {view: new GlobeView({id: 'sky-terrain-globe'}), viewState}]
    ];
    for (const [mode, view] of VIEWS) {
      test(`on a ${mode}, a mountain hides the sky behind it`, async () => {
        const plain = await render([terrainBasemap(null, {mode})], view);
        const image = await render([terrainBasemap(SKY, {mode})], view);
        let mountain = 0;
        let covered = 0;
        for (let row = 0; row < SIZE; row++) {
          // The rows above the horizon line of a map, which is above the horizon of a globe.
          if (!referenceSkyColor(row, PITCH)) {
            break;
          }
          for (let column = 0; column < SIZE; column++) {
            const isGround = (color: number[]) =>
              color.every((value, channel) => Math.abs(value - BACKGROUND_COLOR[channel]) <= 2);
            if (isGround(pixel(plain, column, row))) {
              mountain++;
              covered += isGround(pixel(image, column, row)) ? 0 : 1;
            }
          }
        }
        expect(mountain, 'pixels of the mountain above the horizon').toBeGreaterThan(200);
        expect(covered, 'pixels of the mountain under the sky').toBe(0);
        // The sky draws beside the mountain.
        expectColor(pixel(image, 0, 0), SKY_COLOR, 3);
      });

      test(`on a ${mode}, a circle is in front of flat ground`, async () => {
        const fromAbove = {...view, viewState: {...viewState, pitch: 0}};
        for (const sky of [null, SKY]) {
          for (const layersBefore of [[], [new ScatterplotLayer({id: 'layer-before', data: []})]]) {
            const image = await render([...layersBefore, terrainBasemap(sky, {mode})], fromAbove);
            expectColor(pixel(image, SIZE / 2, SIZE / 2), CIRCLE_COLOR);
          }
        }
      });
    }
  });

  describe(`${deviceType}: sky and atmosphere on a globe`, () => {
    const view = new GlobeView({id: 'sky-globe'});

    test('draws the atmosphere over and around the globe from far away', async () => {
      const viewState = {longitude: 0, latitude: 0, zoom: -0.5, pitch: 0, bearing: 0};
      const plain = await render([skyBasemap(null)], {view, viewState});
      // The sun behind the camera lights the air in front of the globe.
      const image = await render(
        [skyBasemap({'atmosphere-blend': 1}, {}, {anchor: 'viewport', position: [1.15, 0, 180]})],
        {view, viewState}
      );
      const center = SIZE / 2;
      // Air between the camera and the ground: the ground is lighter and bluer.
      const ground = pixel(plain, center, center);
      const hazy = pixel(image, center, center);
      expectColor(ground.slice(0, 3), BACKGROUND_COLOR);
      expect(hazy[2]).toBeGreaterThan(ground[2] + 10);
      // Far from the globe, the rays miss the air.
      expectColor(pixel(image, 0, 0).slice(0, 3), [255, 255, 255]);
      // Around the globe, the air glows.
      const glow = [...Array(center).keys()].map(x => pixel(image, x, center));
      expect(glow.some(([r, g, b]) => b > r + 10 && r + g + b < 750)).toBe(true);
    });

    // deck.gl draws the globe from flat 10-degree patches, which end inside the sphere at the limb.
    const GROUND_VIEWS: [string, {zoom: number; pitch: number}][] = [
      ['at the limb', {zoom: 4, pitch: 60}],
      ['up to the horizon close to the ground', {zoom: 9, pitch: 80}]
    ];
    for (const [name, {zoom, pitch}] of GROUND_VIEWS) {
      test(`draws the ground ${name}, with no gap before the sky`, async () => {
        const viewState = {longitude: 0, latitude: 0, zoom, pitch, bearing: 0};
        const image = await render([skyBasemap({'atmosphere-blend': 0})], {view, viewState});
        const gaps = getGlobeGaps(image, view.makeViewport({width: SIZE, height: SIZE, viewState})!);
        expect(gaps.inside).toBeGreaterThan(SIZE);
        expect(gaps.page, 'pixels of the globe that show the page').toBe(0);
      });
    }

    test('draws the sky above the horizon close to the ground', async () => {
      const viewState = {longitude: 0, latitude: 0, zoom: 9, pitch: 80, bearing: 0};
      const plain = await render([skyBasemap(null)], {view, viewState});
      const image = await render([skyBasemap()], {view, viewState});
      // The sky draws where the page shows through without it, from the horizon up.
      let sky = 0;
      for (let row = 0; row < SIZE; row++) {
        const [r, g, b] = pixel(plain, SIZE / 2, row);
        if (r + g + b === 765) {
          const color = pixel(image, SIZE / 2, row);
          if (color[0] + color[1] + color[2] < 750) {
            sky++;
          }
        }
      }
      expect(sky).toBeGreaterThan(0);
    });
  });
}
