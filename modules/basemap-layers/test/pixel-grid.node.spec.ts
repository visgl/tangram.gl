// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {
  FirstPersonViewport,
  OrthographicViewport,
  WebMercatorViewport,
  _GlobeViewport as GlobeViewport,
  project
} from '@deck.gl/core';
import type {Viewport} from '@deck.gl/core';
import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest';
import {getPixelGridShift, getPixelGridUniforms} from '../src/pixel-grid.ts';

const NO_SHIFT = {hasCorners: 0, shift: [0, 0, 0, 0], commonShift: [0, 0]};
/** `[west, south, east, north]` of tile 6/33/22. */
const BOUNDS = [5.625, 45.08903556483102, 11.25, 48.92249926375824];

/** How far a value is from a whole number. */
function getFraction(value: number): number {
  return Math.abs(value - Math.round(value));
}

/**
 * The mesh of `BitmapLayer` for `BOUNDS`. With more cells, it is the mesh of a warped image. With an
 * `elevation` in meters, it is above the ground.
 */
function createMesh(cells = 1, elevation = 0) {
  const [west, south, east, north] = BOUNDS;
  const positions: number[] = [];
  const texCoords: number[] = [];
  for (let column = 0; column <= cells; column++) {
    for (let row = 0; row <= cells; row++) {
      const [u, v] = [column / cells, row / cells];
      positions.push(west + (east - west) * u, north + (south - north) * v, elevation);
      texCoords.push(u, v);
    }
  }
  return {positions: Float64Array.from(positions), texCoords: Float32Array.from(texCoords)};
}

type LayerOptions = {
  mesh?: object;
  /** The mesh of an application. */
  typedMesh?: object;
  props?: {coordinateSystem?: string; wrapLongitude?: boolean};
  type?: 'webgl' | 'webgpu';
  /** The viewports of the deck. By default, `viewport`. */
  viewports?: Viewport[];
};

/** The start of the common space of the vertex shader. */
function getCommonOrigin(viewport: Viewport): number[] {
  const uniforms = project.getUniforms({viewport, coordinateSystem: 'lnglat'} as any);
  return (uniforms as {commonOrigin: number[]}).commonOrigin;
}

function createLayer(
  viewport: Viewport,
  {mesh = createMesh(), typedMesh, props, type = 'webgl', viewports = [viewport]}: LayerOptions = {}
): any {
  return {
    props: {coordinateSystem: 'default', wrapLongitude: false, ...props},
    context: {
      viewport,
      layerManager: {setNeedsRedraw: vi.fn(), getViewports: () => viewports},
      device: {type}
    },
    state: {mesh, typedMesh},
    projectPosition: (position: number[], params: {viewport: Viewport; autoOffset?: boolean}) => {
      const origin = params.autoOffset === false ? [0, 0, 0] : getCommonOrigin(params.viewport);
      return params.viewport.projectPosition(position).map((value, i) => value - origin[i]);
    }
  };
}

/** The place of a clip position on the screen, in pixels from its top left corner. */
function toPixel([x, y, , w]: number[], {width, height}: Viewport): number[] {
  return [((x / w + 1) / 2) * width, ((1 - y / w) / 2) * height];
}

/** The pixels of the four corners that a layer draws. */
function getCorners(viewport: Viewport, options?: LayerOptions, drawn = viewport): number[][] {
  const {corners, shift, hasCorners} = getPixelGridUniforms(createLayer(viewport, options), drawn);
  expect(hasCorners).toBe(1);
  return [0, 4, 8, 12].map(at => toPixel(shift.map((value, i) => value + corners![at + i]), viewport));
}

describe('getPixelGridShift', () => {
  const SIZES = [
    [400, 300],
    [401, 300],
    [400, 301],
    [401, 301]
  ];
  const PLACES = [
    [8.61, 50.11],
    [-122.4194, 37.7749],
    [151.2093, -33.8688],
    [0.0013, 0.0007]
  ];

  test.each([3, 8, 11, 15.0])('zoom %i: the corners of tiles lie on pixels', zoom => {
    for (const [width, height] of SIZES) {
      for (const [longitude, latitude] of PLACES) {
        for (const bearing of [0, 90, 180, -90]) {
          const viewport = new WebMercatorViewport({width, height, longitude, latitude, zoom, bearing});
          const [x, y] = getPixelGridShift(viewport);
          const angle = (bearing * Math.PI) / 180;
          // The place of the top left corner of the world on the screen.
          const [cornerX, cornerY] = viewport.project([-180, 85.0511287798066]);
          const pixelX = cornerX + x * Math.cos(angle) + y * Math.sin(angle);
          const pixelY = cornerY - x * Math.sin(angle) + y * Math.cos(angle);
          expect(getFraction(pixelX), `${[width, height, longitude, bearing]}`).toBeLessThan(1e-3);
          expect(getFraction(pixelY), `${[width, height, longitude, bearing]}`).toBeLessThan(1e-3);
        }
      }
    }
  });

  test.each([
    [400, 300, 0, [-0.3, -0.2]],
    [401, 300, 0, [0.2, -0.2]],
    [401, 301, 0, [0.2, 0.3]],
    [401, 300, 90, [-0.3, -0.7]],
    [401, 301, 90, [-0.8, -0.7]],
    [401, 301, 180, [-0.8, -0.7]],
    [401, 301, -90, [0.2, 0.3]]
  ])('gives the shift of MapLibre GL JS for %i by %i pixels and bearing %i', (...values) => {
    const [width, height, bearing, expected] = values;
    const camera = {width, height, longitude: 0, latitude: 0, zoom: 2, bearing};
    // The center is 0.3 pixels to the west and 0.2 pixels to the north of a corner of a pixel.
    const [longitude, latitude] = new WebMercatorViewport(camera).unprojectPosition([
      (1000 - 0.3) / 4,
      512 - (600 - 0.2) / 4,
      0
    ]);
    const shift = getPixelGridShift(new WebMercatorViewport({...camera, longitude, latitude}));
    shift.forEach((value, i) => {
      expect(value).toBeCloseTo((expected as number[])[i], 9);
    });
  });

  test.each([
    // The center is on the edge of a pixel.
    [6, 112.5, 0.5],
    [24, 112.5, 0.5],
    // The center is 5e-7 pixels from it.
    [24, -89.99999997904526, -5e-7]
  ])('zoom %i, longitude %d: has the rounding of MapLibre GL JS', (zoom, longitude, expected) => {
    const camera = {width: 401, height: 301, longitude, latitude: 0, zoom};
    const [x, y] = getPixelGridShift(new WebMercatorViewport(camera));
    expect(x).toBeCloseTo(expected, 7);
    expect(y).toBe(0.5);
  });

  test('knows the place of a view with a position in meters', () => {
    const camera = {width: 400, height: 300, longitude: 8.61, latitude: 50.11, zoom: 11};
    const viewport = new WebMercatorViewport({...camera, position: [1234, -567, 0]});
    const shift = getPixelGridShift(viewport);
    expect(shift).not.toEqual(getPixelGridShift(new WebMercatorViewport(camera)));
    viewport.project([-180, 85.0511287798066]).forEach((value, i) => {
      expect(getFraction(value + shift[i])).toBeLessThan(1e-3);
    });
  });

  test('the images move by half a pixel at most, in each direction', () => {
    const shifts = SIZES.flatMap(([width, height]) =>
      Array.from({length: 200}, (_, i) =>
        getPixelGridShift(
          new WebMercatorViewport({width, height, longitude: i * 0.137, latitude: i * 0.21, zoom: 5.3})
        )
      )
    ).flat();
    expect(Math.min(...shifts)).toBeGreaterThanOrEqual(-0.5);
    expect(Math.max(...shifts)).toBeLessThanOrEqual(0.5);
    expect(Math.min(...shifts)).toBeLessThan(-0.45);
    expect(Math.max(...shifts)).toBeGreaterThan(0.45);
  });
});

describe('getPixelGridUniforms', () => {
  const CAMERA = {width: 400, height: 300, longitude: 8.6111, latitude: 47.0101, zoom: 6};

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test('gives the corners of a tile on the pixels of the screen', () => {
    const viewport = new WebMercatorViewport(CAMERA);
    const corners = getCorners(viewport);
    // Top left, top right, bottom left and bottom right.
    const [west, south, east, north] = BOUNDS;
    const places = [[west, north], [east, north], [west, south], [east, south]].map(place =>
      viewport.project(place)
    );
    corners.flat().forEach((value, i) => {
      expect(getFraction(value)).toBeLessThan(1e-6);
      expect(Math.abs(value - places.flat()[i])).toBeLessThanOrEqual(0.5);
    });
    expect(corners[3][0] - corners[0][0]).toBeCloseTo(512, 6);
    expect(corners[3][1] - corners[0][1]).toBeCloseTo(512, 6);
  });

  test.each<[string, LayerOptions]>([
    ['of more vertices', {mesh: createMesh(4)}],
    ['of an application', {typedMesh: {}}],
    // The vertex shader projects these in another way.
    ['above the ground', {mesh: createMesh(1, 100)}],
    ['with `wrapLongitude`', {props: {wrapLongitude: true}}],
    ['in common space', {props: {coordinateSystem: 'cartesian'}}],
    ['in meters', {props: {coordinateSystem: 'meter-offsets'}}]
  ])('moves a mesh %s by the same shift', (_, options) => {
    const viewport = new WebMercatorViewport({...CAMERA, bearing: 20, pitch: 40});
    const tile = getPixelGridUniforms(createLayer(viewport), viewport);
    const image = getPixelGridUniforms(createLayer(viewport, options), viewport);
    expect(tile.hasCorners).toBe(1);
    expect(image).toEqual({hasCorners: 0, shift: tile.shift, commonShift: tile.commonShift});
    expect(Math.max(...image.shift.map(Math.abs))).toBeGreaterThan(1e-4);
  });

  test('gives the same shift in clip space and in common space', () => {
    const viewport = new WebMercatorViewport({...CAMERA, bearing: 20});
    const {corners, shift, commonShift} = getPixelGridUniforms(createLayer(viewport), viewport);
    const [longitude, latitude] = [BOUNDS[0], BOUNDS[3]];
    const [x, y] = viewport.projectPosition([longitude, latitude]);
    const moved = viewport.unprojectPosition([x + commonShift[0], y + commonShift[1]]);
    const pixel = toPixel(shift.map((value, i) => value + corners![i]), viewport);
    const [pixelX, pixelY] = viewport.project(moved);
    expect(pixelX).toBeCloseTo(pixel[0], 6);
    expect(pixelY).toBeCloseTo(pixel[1], 6);
  });

  test.each([6, 15])('zoom %i: gives the corners in the common space of the shader', zoom => {
    const viewport = new WebMercatorViewport({...CAMERA, zoom});
    const {commonX, commonY} = getPixelGridUniforms(createLayer(viewport), viewport);
    const [originX, originY] = getCommonOrigin(viewport);
    const [west, south, east, north] = BOUNDS;
    for (const [i, place] of [[west, north], [east, north], [west, south], [east, south]].entries()) {
      const [x, y] = viewport.projectPosition(place);
      expect(originX + commonX![i]).toBeCloseTo(x, 9);
      expect(originY + commonY![i]).toBeCloseTo(y, 9);
    }
  });

  test('moves the tiles of a world copy as those of the view', () => {
    const camera = {...CAMERA, longitude: 179.3, zoom: 0.37, repeat: true};
    const viewport = new WebMercatorViewport(camera);
    const copies = viewport.subViewports!;
    expect(copies.length).toBeGreaterThan(1);
    const corners = copies.map(copy => getCorners(viewport, {}, copy));
    const size = 512 * viewport.scale;
    for (const [index, copy] of corners.entries()) {
      expect((copy[0][0] - corners[0][0][0]) / size - index).toBeCloseTo(0, 6);
      expect(copy[0][1]).toBeCloseTo(corners[0][0][1], 6);
    }
  });

  test('gives the depth of the device', () => {
    const viewport = new WebMercatorViewport({...CAMERA, pitch: 40});
    const [webgl, webgpu] = (['webgl', 'webgpu'] as const).map(type =>
      getPixelGridUniforms(createLayer(viewport, {type}), viewport)
    );
    for (const at of [0, 4, 8, 12]) {
      const [x, y, z, w] = webgl.corners!.slice(at, at + 4);
      const expected = [x, y, (z + w) / 2, w];
      webgpu.corners!.slice(at, at + 4).forEach((value, i) => {
        expect(value).toBeCloseTo(expected[i], 10);
      });
    }
  });

  test('does not move the images of a view that moves, and of an effect', () => {
    const viewports: Viewport[] = [];
    const layer = createLayer(new WebMercatorViewport(CAMERA), {viewports});
    let time = 0;
    const drawFrame = (longitude: number, delay = 16) => {
      time += delay;
      vi.setSystemTime(time);
      vi.advanceTimersByTime(delay);
      const viewport = new WebMercatorViewport({...CAMERA, longitude});
      viewports[0] = viewport;
      layer.context.viewport = viewport;
      return getPixelGridUniforms(layer, viewport);
    };
    expect(drawFrame(8.61).hasCorners).toBe(1);
    // One change is a jump.
    expect(drawFrame(8.62, 1000).hasCorners).toBe(1);
    expect(drawFrame(8.63)).toEqual(NO_SHIFT);
    expect(drawFrame(8.64)).toEqual(NO_SHIFT);
    expect(drawFrame(8.64, 200).hasCorners).toBe(1);
    // A camera that is not one of a view, for example that of a texture for a terrain.
    layer.context.viewport = new WebMercatorViewport({...CAMERA, zoom: 3});
    expect(getPixelGridUniforms(layer, layer.context.viewport)).toEqual(NO_SHIFT);
  });

  test.each([
    ['globe', new GlobeViewport({width: 400, height: 300, longitude: 8.6, latitude: 47, zoom: 3})],
    ['first-person', new FirstPersonViewport({width: 400, height: 300, longitude: 8.6, latitude: 47})],
    ['orthographic', new OrthographicViewport({width: 400, height: 300, target: [8.6, 47, 0]})]
  ])('does not move the images of a %s view', (_, viewport) => {
    expect(getPixelGridUniforms(createLayer(viewport), viewport)).toEqual(NO_SHIFT);
  });
});
