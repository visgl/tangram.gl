// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {FirstPersonViewport, WebMercatorViewport, _GlobeViewport as GlobeViewport} from '@deck.gl/core';
import {describe, expect, test} from 'vitest';
import {getAlignedProjection} from '../src/symbol-alignment-extension';

const FLAT = {rotation: 'map', pitch: 'map'} as const;

describe('getAlignedProjection', () => {
  test('a flat symbol: each point is projected, not extrapolated from one pixel', () => {
    const viewport = new WebMercatorViewport({
      width: 400, height: 400, longitude: 0, latitude: 0, zoom: 8, pitch: 60
    });
    const common = viewport.projectPosition([0, 0, 0]);
    const project = getAlignedProjection(viewport, common, FLAT, false);
    const [sx, sy] = viewport.project([0, 0]);
    for (const [x, y] of [[150, 0], [0, 150], [-150, -150]]) {
      const [lng, lat] = viewport.unprojectPosition([
        common[0] + x / viewport.scale,
        common[1] - y / viewport.scale,
        0
      ]);
      const [px, py] = viewport.project([lng, lat]);
      const [dx, dy] = project(x, y);
      expect(dx).toBeCloseTo(px - sx, 3);
      expect(dy).toBeCloseTo(py - sy, 3);
    }
    // 150 pixels toward the viewer are longer on the screen than 150 times one pixel.
    expect(project(0, 150)[1]).toBeGreaterThan(project(0, 1)[1] * 150 * 1.1);
  });

  test('a point behind the camera stays on its side of the anchor', () => {
    const viewport = new FirstPersonViewport({
      width: 400, height: 300, longitude: 0, latitude: 0, position: [0, 0, 2], bearing: 0, pitch: 0
    } as any);
    const common = viewport.projectPosition([0, 0.00005, 0]);
    const project = getAlignedProjection(viewport, common, FLAT, false);
    const near = project(0, 1);
    // South of the anchor is toward the viewer: down on the screen, at every distance.
    expect(near[1]).toBeGreaterThan(0);
    const far = project(0, 1e7);
    expect(far[1]).toBeGreaterThan(near[1]);
    expect(Number.isFinite(far[1])).toBe(true);
  });

  test('a symbol on a globe lies on the ground of its anchor, also off the surface', () => {
    const viewport = new GlobeViewport({
      width: 400, height: 400, longitude: 0, latitude: 0, zoom: 1
    });
    const toScreen = ([x, y, z]: number[]) => {
      const m = viewport.pixelProjectionMatrix;
      const w = m[3] * x + m[7] * y + m[11] * z + m[15];
      return [
        (m[0] * x + m[4] * y + m[8] * z + m[12]) / w,
        (m[1] * x + m[5] * y + m[9] * z + m[13]) / w
      ];
    };
    // Away from the middle of the view, where the ground is not parallel to the screen.
    for (const height of [1, 1.1]) {
      const [x, y, z] = viewport.projectPosition([30, 20, 0]).map(value => value * height);
      const project = getAlignedProjection(viewport, [x, y, z], FLAT, true);
      const [sx, sy] = toScreen([x, y, z]);
      // A pixel to the east, on the circle of latitude, and one to the south, on the meridian.
      const pixel = 1 / viewport.scale;
      const across = Math.hypot(x, y);
      const east = [x - (y / across) * pixel, y + (x / across) * pixel, z];
      const inward = (z / Math.hypot(x, y, z)) * pixel;
      const south = [
        x + (x / across) * inward,
        y + (y / across) * inward,
        z - (across / Math.hypot(x, y, z)) * pixel
      ];
      for (const [place, offset] of [[east, project(1, 0)], [south, project(0, 1)]]) {
        const [px, py] = toScreen(place);
        expect(offset[0]).toBeCloseTo(px - sx, 6);
        expect(offset[1]).toBeCloseTo(py - sy, 6);
      }
    }
  });
});
