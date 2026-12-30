// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {
  _GlobeViewport as GlobeViewport,
  OrthographicViewport,
  WebMercatorViewport,
  type Viewport
} from '@deck.gl/core';
import {describe, expect, test} from 'vitest';
import {type GlobeTile, GlobeTileClipExtension, getGlobeTileClipUniforms} from '../src/globe-tile-clip-extension';
import {lngLatToMercatorWorld, MERCATOR_WORLD_SIZE} from '../src/projected-viewport';

// The fragment shader keeps a pixel of a tile only if the point that the pixel shows is in the tile.
// These tests do its calculation with the same uniforms. The browser tests check the shaders.

type Uniforms = ReturnType<typeof getGlobeTileClipUniforms>;

const add = (a: number[], b: number[], scale: number) => a.map((value, axis) => value + b[axis] * scale);
const dot = (a: number[], b: number[]) => a.reduce((sum, value, axis) => sum + value * b[axis], 0);

/** The ray of the pixel in a column and a row, counted in the direction of the backend. */
function getRay(uniforms: Uniforms, column: number, row: number) {
  const {origin, originX, originY, ray, rayX, rayY, viewport} = uniforms;
  const x = (column + 0.5 - viewport[0]) / viewport[2];
  const y = (row + 0.5 - viewport[1]) / viewport[3];
  return {
    origin: add(add(origin, originX, x), originY, y),
    ray: add(add(ray, rayX, x), rayY, y)
  };
}

/** The point of the globe, or of the flat map, that a pixel shows. */
function getPoint(uniforms: Uniforms, column: number, row: number) {
  const {origin, ray} = getRay(uniforms, column, row);
  const radius = uniforms.limits[3];
  if (radius === 0) {
    return {point: origin, isHit: true, near: 0, far: 0, middle: 0};
  }
  const a = dot(ray, ray);
  const b = dot(origin, ray);
  const c = dot(origin, origin) - radius * radius;
  const discriminant = b * b - a * c;
  const middle = -b / a;
  const half = Math.sqrt(Math.max(discriminant, 0)) / a;
  const near = discriminant > 0 ? c / (Math.sqrt(discriminant) - b) : middle;
  return {point: add(origin, ray, near), isHit: discriminant > 0, near, far: middle + half, middle};
}

/** Whether a pixel is in the tile of the uniforms. */
function isInTile(uniforms: Uniforms, column: number, row: number): boolean {
  const {edges, limits} = uniforms;
  const {point} = getPoint(uniforms, column, row);
  if (limits[3] === 0) {
    const middle = 0.5 * (edges[0] + edges[2]);
    const x = point[0] - MERCATOR_WORLD_SIZE * Math.floor((point[0] - middle) / MERCATOR_WORLD_SIZE + 0.5);
    return x >= edges[0] && x < edges[2] && point[1] >= edges[1] && point[1] < edges[3];
  }
  return (
    dot(point.slice(0, 2), edges.slice(0, 2)) >= 0 &&
    dot(point.slice(0, 2), edges.slice(2)) < limits[2] &&
    point[2] >= limits[0] &&
    point[2] < limits[1]
  );
}

/** All tiles of a zoom level, with the four children in place of each tile in the south. */
function getTiles(z: number): GlobeTile[] {
  const count = 2 ** z;
  const tiles: GlobeTile[] = [];
  for (let y = 0; y < count; y++) {
    for (let x = 0; x < count; x++) {
      if (y < count / 2) {
        tiles.push([x, y, z]);
      } else {
        for (const [i, j] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
          tiles.push([2 * x + i, 2 * y + j, z + 1]);
        }
      }
    }
  }
  return tiles;
}

const createGlobe = (viewState: Record<string, unknown>, size = 128): Viewport =>
  new (GlobeViewport as any)({width: size, height: size, longitude: 0, latitude: 0, zoom: 3, ...viewState});

const VIEWS: [string, Viewport][] = [
  // The center of the pixel in the middle shows the corner of four tiles.
  ['a view with an odd size', createGlobe({}, 101)],
  ['a view of the antimeridian', createGlobe({longitude: 180, zoom: 1}, 101)],
  ['a tilted view', createGlobe({longitude: 22.5, latitude: 41, pitch: 50, bearing: 30})],
  ['a view of the pole', createGlobe({longitude: 100, latitude: 84, zoom: 2})],
  ['a view of the complete globe', createGlobe({longitude: -30, latitude: 20, zoom: -1})],
  [
    'the flat view of a terrain cover',
    new WebMercatorViewport({width: 128, height: 128, longitude: 179, latitude: 10, zoom: 2})
  ]
];

describe('the edges of a tile on a globe', () => {
  test.each(VIEWS)('each pixel of %s is in one tile', (_title, viewport) => {
    for (const z of [0, 1, 3]) {
      const tiles = getTiles(z).map(tile => getGlobeTileClipUniforms({tile, viewport}));
      const counts = new Set<number>();
      for (let row = 0; row < viewport.height; row += 5) {
        for (let column = 0; column < viewport.width; column += 5) {
          counts.add(tiles.filter(tile => isInTile(tile, column, row)).length);
        }
      }
      expect([...counts], `zoom level ${z}`).toEqual([1]);
    }
  });

  test.each(VIEWS.slice(0, 5))('a pixel of %s is in the tile of its longitude and latitude', (_title, viewport) => {
    const z = 3;
    let checked = 0;
    for (let row = 2; row < viewport.height; row += 9) {
      for (let column = 2; column < viewport.width; column += 9) {
        const world = getGlobeTileClipUniforms({tile: [0, 0, 0], viewport});
        if (getPoint(world, column, row).isHit) {
          // The rows of WebGL start at the bottom.
          const position = viewport.unproject([column + 0.5, viewport.height - row - 0.5]);
          const [x, y] = lngLatToMercatorWorld([position[0], position[1]]).map(
            value => (value / MERCATOR_WORLD_SIZE) * 2 ** z
          );
          const tile: GlobeTile = [
            Math.floor(x) & 7,
            Math.min(Math.max(2 ** z - 1 - Math.floor(y), 0), 2 ** z - 1),
            z
          ];
          const isAtEdge = [x, y].some(value => Math.abs(value - Math.round(value)) < 1e-6);
          expect(isAtEdge || isInTile(getGlobeTileClipUniforms({tile, viewport}), column, row)).toBe(true);
          checked++;
        }
      }
    }
    expect(checked).toBeGreaterThan(30);
  });

  test('two tiles have the same numbers at their common edge', () => {
    const viewport = createGlobe({});
    const get = (tile: GlobeTile) => getGlobeTileClipUniforms({tile, viewport});
    for (const z of [2, 5, 11]) {
      const count = 2 ** z;
      for (const x of [0, 1, count / 2 - 1, count - 1]) {
        const {edges, limits} = get([x, 1, z]);
        // The tile to the east is also the first one, on the other side of the antimeridian.
        const east = get([(x + 1) % count, 1, z]);
        expect(edges.slice(2).every((value, axis) => value === east.edges[axis])).toBe(true);
        expect(get([x, 2, z]).limits[1]).toBe(limits[0]);
        // The tiles of the next zoom level
        const child = get([2 * x + 1, 3, z + 1]);
        expect(child.edges.slice(2).every((value, axis) => value === edges[2 + axis])).toBe(true);
        expect(child.limits[0]).toBe(limits[0]);
      }
    }
  });

  test.each([
    ['a view', {}],
    ['a tilted view', {latitude: 40, zoom: 1, pitch: 50}],
    ['an orthographic view', {orthographic: true}],
    ['a tilted orthographic view', {orthographic: true, latitude: 40, zoom: 1, pitch: 50}]
  ])('the limit for the depth in %s is between the near and the far side', (_title, viewState) => {
    const viewport = createGlobe(viewState);
    const matrix = viewport.viewProjectionMatrix;
    for (const isStroke of [false, true]) {
      // The cells of a tile of level 3 are 4 degrees wide.
      const uniforms = getGlobeTileClipUniforms({tile: [4, 3, 3], cellSize: 4, isStroke, viewport});
      const {depths, isOrthographic} = uniforms;
      expect(isOrthographic).toBe('orthographic' in viewState ? 1 : 0);
      // The depth is the w in clip space, and the z of an orthographic camera.
      const row = isOrthographic ? 2 : 3;
      const getDepth = (point: number[]) =>
        dot([matrix[row], matrix[4 + row], matrix[8 + row], matrix[12 + row]], [...point, 1]);
      let hits = 0;
      for (let y = 0; y < viewport.height; y += 9) {
        for (let x = 0; x < viewport.width; x += 9) {
          const {origin, ray} = getRay(uniforms, x, y);
          const {isHit, near, far, middle} = getPoint(uniforms, x, y);
          const limit = depths[0] + depths[1] * middle;
          if (isHit) {
            expect(getDepth(add(origin, ray, near))).toBeLessThan(limit);
            // Near the limb, the triangles of a polygon go on past the middle of the globe.
            if (isStroke || far - middle > 0.1 * uniforms.limits[3]) {
              expect(getDepth(add(origin, ray, far))).toBeGreaterThan(limit);
              hits++;
            }
          }
        }
      }
      expect(hits).toBeGreaterThan(20);
    }
  });

  test('a shadow map, which shows the layer from a light, keeps each pixel', () => {
    const viewport = createGlobe({orthographic: true, zoom: 1});
    const drawPass = (deckShadowMap?: {caster: number}): Uniforms => {
      let uniforms: any;
      const layer = {
        context: {device: {type: 'webgl'}, viewport},
        props: {globeTile: [4, 3, 3], globeCellSize: 4, hasGlobeTileBuffer: true},
        setShaderModuleProps: ({globeTileClip}: any) => {
          uniforms = globeTileClip;
        }
      };
      new GlobeTileClipExtension().draw.call(layer as any, {shaderModuleProps: {deckShadowMap}});
      return uniforms;
    };
    const countPixels = (uniforms: Uniforms) => {
      let count = 0;
      for (let row = 0; row < viewport.height; row++) {
        for (let column = 0; column < viewport.width; column++) {
          count += isInTile(uniforms, column, row) ? 1 : 0;
        }
      }
      return count;
    };
    const all = viewport.width * viewport.height;
    expect(countPixels(drawPass())).toBeLessThan(all / 2);
    expect(countPixels(drawPass({caster: 0}))).toBeLessThan(all / 2);
    const uniforms = drawPass({caster: 1});
    expect(countPixels(uniforms)).toBe(all);
    expect(uniforms.depths).toEqual([1e30, 0]);
  });

  test('the limit for the depth includes the part of a tile between the edge of the world and a pole', () => {
    const viewport = createGlobe({});
    const getReach = (tile: GlobeTile) => {
      const {depths, limits} = getGlobeTileClipUniforms({tile, viewport});
      const [start, step] = getGlobeTileClipUniforms({tile, cellSize: 1e-9, viewport}).depths;
      return (depths[0] - start) / (step * limits[3]);
    };
    // Without cells, a triangle can go from latitude 85.05 to the pole. The other tiles of level 11 are small.
    const halfLength = Math.sin((((90 - 85.0511) / 2) * Math.PI) / 180);
    const last = 2 ** 11 - 1;
    for (const row of [0, last]) expect(getReach([5, row, 11])).toBeGreaterThan(halfLength);
    for (const row of [1, last - 1]) expect(getReach([5, row, 11])).toBeLessThan(halfLength / 4);
  });

  test('the outline of a fill does not draw the edges of the world in the cover of a terrain', () => {
    // The surface of the terrain stretches these pixels to the poles.
    const size = 64;
    // The world, and the tile of level 1 in its north-west
    for (const tile of [[0, 0, 0], [0, 0, 1]] as GlobeTile[]) {
      const [, , z] = tile;
      const viewport = new OrthographicViewport({
        width: size,
        height: size,
        flipY: false,
        target: [MERCATOR_WORLD_SIZE / 2 ** (z + 1), MERCATOR_WORLD_SIZE * (1 - 1 / 2 ** (z + 1)), 0],
        zoom: Math.log2((size * 2 ** z) / MERCATOR_WORLD_SIZE)
      });
      const getRows = (isFillOutline: boolean, isCut: boolean) => {
        const uniforms = getGlobeTileClipUniforms({tile, isCut, isFillOutline, viewport});
        return Array.from({length: size}, (_, row) => row).filter(row => isInTile(uniforms, 5, row));
      };
      for (const isCut of [true, false]) {
        expect(getRows(false, isCut)).toHaveLength(size);
        // The rows of WebGL start at the bottom.
        const rows = getRows(true, isCut);
        expect([rows[0], rows.at(-1)]).toEqual([z === 0 ? 1 : 0, size - 2]);
        expect(rows).toHaveLength(z === 0 ? size - 2 : size - 1);
      }
    }
    // On a globe, the outline ends at the edge of the world, as in MapLibre GL JS.
    const globe = createGlobe({latitude: 84, zoom: 2});
    expect(getGlobeTileClipUniforms({tile: [0, 0, 1], isFillOutline: true, viewport: globe})).toEqual(
      getGlobeTileClipUniforms({tile: [0, 0, 1], viewport: globe})
    );
  });

  test('a tile that is not cut has no edges', () => {
    const viewport = createGlobe({longitude: 180, zoom: 1});
    const uniforms = getGlobeTileClipUniforms({tile: [4, 3, 3], isCut: false, viewport});
    for (let row = 0; row < viewport.height; row += 9) {
      for (let column = 0; column < viewport.width; column += 9) {
        expect(isInTile(uniforms, column, row)).toBe(true);
      }
    }
    // Only the buffer of the tile of level 0 repeats the other side of the antimeridian.
    expect(uniforms.isWorld).toBe(0);
    expect(getGlobeTileClipUniforms({tile: [0, 0, 0], viewport}).isWorld).toBe(1);
    expect(getGlobeTileClipUniforms({tile: [0, 0, 0], isCut: false, viewport}).isWorld).toBe(0);
  });

  test('WebGL drops the fractions of a viewport, and WebGPU keeps them', () => {
    const viewport = createGlobe({x: 10.25, y: 20.5, width: 100.5, height: 50.25});
    const get = (isWebGPU: boolean) =>
      getGlobeTileClipUniforms({tile: [4, 3, 3], viewport, pixelRatio: 2, isWebGPU}).viewport;
    expect(get(false)).toEqual([100.5, 50, 100.5, 50]);
    // From the top left corner of the frame: the viewport starts at 20.5 and 41, and is 100.5 high.
    expect(get(true)).toEqual([121, 91.25, 100.5, -50.25]);
  });
});
