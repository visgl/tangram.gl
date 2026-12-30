// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {MapView, _GlobeView as GlobeView} from '@deck.gl/core';
import {describe, expect, test} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {
  type BackendPaintTestOptions,
  createBackendRenderer,
  SIZE,
  vectorTile
} from './backend-paint-tests';

/**
 * The tests of `circle-pitch-scale` and `circle-pitch-alignment`, for one GPU backend. The browser
 * suite of this module runs them on WebGL, and the rendering suite on WebGL and WebGPU.
 */

const RADIUS = 10;

/**
 * The width and height of the box around the drawn (dark) pixels, or zero when none are drawn, and
 * the number of these pixels.
 */
function getSize(image: ImageData): {width: number; height: number; area: number} {
  let left = image.width;
  let right = -1;
  let top = image.height;
  let bottom = -1;
  let area = 0;
  for (let row = 0; row < image.height; row++) {
    for (let column = 0; column < image.width; column++) {
      const i = (row * image.width + column) * 4;
      if (image.data[i] + image.data[i + 1] + image.data[i + 2] < 384) {
        left = Math.min(left, column);
        right = Math.max(right, column);
        top = Math.min(top, row);
        bottom = Math.max(bottom, row);
        area++;
      }
    }
  }
  return {width: Math.max(0, right - left + 1), height: Math.max(0, bottom - top + 1), area};
}

const point = (coordinates: number[]) => ({
  type: 'Feature',
  geometry: {type: 'Point', coordinates},
  properties: {}
});

/** Registers the circle pitch tests for one GPU backend. */
export function defineCirclePitchTests(options: BackendPaintTestOptions): void {
  const {deviceType} = options;
  const draw = createBackendRenderer(options);
  const circle = (paint: Record<string, unknown>) => ({
    type: 'circle',
    paint: {'circle-color': '#000000', 'circle-radius': RADIUS, ...paint}
  });

  describe(`${deviceType}: circle-pitch-scale and circle-pitch-alignment`, () => {
    // At zoom 5 and pitch 60, a point 2 degrees north of the center is drawn near the top of the
    // canvas, about 1.4 times as far from the camera as the center.
    const renderPitched = (coordinates: number[], paint: Record<string, unknown>) =>
      draw([vectorTile(circle(paint), [point(coordinates)], deviceType, 5)], {
        view: new MapView({id: 'circle-pitch'}),
        viewState: {longitude: 0, latitude: 0, zoom: 5, pitch: 60}
      }).then(getSize);

    test('at pitch 60, a viewport scale keeps the size of a far circle and a map scale shrinks it', async () => {
      const viewport = await renderPitched([0, 2], {'circle-pitch-scale': 'viewport'});
      expect(Math.abs(viewport.width - 2 * RADIUS), `width ${viewport.width}`).toBeLessThanOrEqual(2);
      expect(Math.abs(viewport.height - 2 * RADIUS), `height ${viewport.height}`).toBeLessThanOrEqual(2);
      const map = await renderPitched([0, 2], {'circle-pitch-scale': 'map'});
      expect(map.width, `width ${map.width}`).toBeLessThanOrEqual(2 * RADIUS - 4);
      // At the view center, both scales draw the circle at its size.
      const center = await renderPitched([0, 0], {'circle-pitch-scale': 'map'});
      expect(Math.abs(center.width - 2 * RADIUS), `width ${center.width}`).toBeLessThanOrEqual(2);
    });

    test('at pitch 60, a viewport scale keeps the size of a far circle on the map', async () => {
      const flat = await renderPitched([0, 2], {
        'circle-pitch-scale': 'viewport',
        'circle-pitch-alignment': 'map'
      });
      // Across the view the circle keeps its size; along it, the pitch foreshortens it.
      expect(Math.abs(flat.width - 2 * RADIUS), `width ${flat.width}`).toBeLessThanOrEqual(2);
      expect(flat.height, `height ${flat.height}`).toBeLessThan(flat.width * 0.75);
    });

    test('at pitch 60, a viewport scale keeps the size of a circle translated away from the camera', async () => {
      // MapLibre GL JS scales a viewport circle by the depth of its translated center. 60 pixels
      // north on the ground, the center is about 1.27 times as far from the camera as the view
      // center: the size from the untranslated center draws the circle about 16 pixels across.
      const translate = {'circle-pitch-scale': 'viewport', 'circle-translate': [0, -60]};
      const facing = await renderPitched([0, 0], translate);
      expect(Math.abs(facing.width - 2 * RADIUS), `width ${facing.width}`).toBeLessThanOrEqual(2);
      expect(Math.abs(facing.height - 2 * RADIUS), `height ${facing.height}`).toBeLessThanOrEqual(2);
      const flat = await renderPitched([0, 0], {...translate, 'circle-pitch-alignment': 'map'});
      expect(Math.abs(flat.width - 2 * RADIUS), `width ${flat.width}`).toBeLessThanOrEqual(2);
      // With a map scale, the translated circle shrinks with its depth.
      const map = await renderPitched([0, 0], {'circle-translate': [0, -60]});
      expect(map.width, `width ${map.width}`).toBeLessThanOrEqual(2 * RADIUS - 3);
    });

    const globe = {
      view: new GlobeView({id: 'circle-pitch-globe', resolution: 10}),
      viewState: {longitude: 0, latitude: 0, zoom: -1, minZoom: -1}
    };
    const renderGlobe = (coordinates: number[], paint: Record<string, unknown>) =>
      draw([vectorTile(circle(paint), [point(coordinates)], deviceType, 0, 'globe')], globe).then(
        getSize
      );

    test('on a globe, a circle with a map alignment lies on the sphere', async () => {
      // 50 degrees east of the center, the sphere turns away from the camera to the east.
      const flat = await renderGlobe([50, 0], {'circle-pitch-alignment': 'map'});
      expect(flat.width / flat.height, `${flat.width} x ${flat.height}`).toBeLessThan(0.8);
      const facing = await renderGlobe([50, 0], {'circle-pitch-alignment': 'viewport'});
      expect(Math.abs(facing.width - facing.height), `${facing.width} x ${facing.height}`)
        .toBeLessThanOrEqual(1);
    });

    test('on a globe, a circle with a map alignment is hidden behind the globe', async () => {
      // From this camera, 5.7 globe radii from the globe's center, the horizon lies 80 degrees
      // east of the center. Back-face culling hides a circle on the sphere past it.
      const paint = {'circle-pitch-alignment': 'map', 'circle-radius': 20};
      const visible = await renderGlobe([70, 0], paint);
      expect(visible.width, 'width before the horizon').toBeGreaterThan(2);
      // The west side of this circle is before the horizon, 28 degrees from its center.
      const partial = await renderGlobe([84, 0], paint);
      expect(partial.area, 'pixels before the horizon').toBeGreaterThan(20);
      expect(partial.width, 'width before the horizon').toBeLessThan(6);
      const hidden = await renderGlobe([115, 0], paint);
      expect(hidden, 'pixels drawn past the horizon').toEqual({width: 0, height: 0, area: 0});
    });

    test('on a globe, a large circle with a map alignment follows the sphere', async () => {
      const radius = 30;
      const size = await renderGlobe([0, 0], {
        'circle-pitch-alignment': 'map',
        'circle-radius': radius
      });
      // The edge is as many pixels from the center on the sphere as the radius, not on the plane that
      // touches the sphere at the center: there, the circle would be 60 pixels wide.
      const viewport = globe.view.makeViewport({width: SIZE, height: SIZE, viewState: globe.viewState})!;
      const globeRadius = (512 * 2 ** globe.viewState.zoom) / (2 * Math.PI);
      const angle = (radius / globeRadius / Math.PI) * 180;
      const expected = viewport.project([angle, 0])[0] - viewport.project([-angle, 0])[0];
      expect(expected).toBeCloseTo(51.9, 0);
      expect(Math.abs(size.width - expected), `width ${size.width}`).toBeLessThanOrEqual(2);
      expect(Math.abs(size.height - expected), `height ${size.height}`).toBeLessThanOrEqual(2);
    });

    /** Draws one circle over the ground of a globe, as the last layer of a style. */
    const renderOnGround = (
      coordinates: number[],
      paint: Record<string, unknown>,
      viewState: Record<string, number>,
      layers: Record<string, unknown>[] = []
    ) => {
      const style = {
        version: 8,
        sources: {points: {type: 'geojson', data: point(coordinates)}},
        layers: [
          {id: 'background', type: 'background', paint: {'background-color': '#ffffff'}},
          ...layers,
          {id: 'circle', source: 'points', ...circle(paint)}
        ]
      };
      const basemap = new BasemapLayer({id: 'basemap', mode: 'globe', style} as any);
      return draw([basemap], {view: globe.view, viewState}).then(getSize);
    };

    // The edge of a circle fades over its last pixel, so about half of these pixels are light. A circle
    // on the map is a little smaller, because the ground turns away from the camera.
    test.each(['viewport', 'map'])('on a globe, the ground hides no part of a circle with a %s alignment', async alignment => {
      const radius = 24;
      const paint = {'circle-pitch-alignment': alignment, 'circle-radius': radius};
      // The center is 18 pixels from the middle of the view, where the ground is nearest to the camera.
      const {width, height, area} = await renderOnGround([4, 4], paint, {longitude: 0, latitude: 0, zoom: 1.2});
      expect(2 * radius - width, `width ${width}`).toBeLessThanOrEqual(3);
      expect(2 * radius - height, `height ${height}`).toBeLessThanOrEqual(3);
      expect(area).toBeGreaterThan(0.89 * Math.PI * radius ** 2);
    });

    test('on a globe, the ground hides no part of a large circle on the map after an extrusion', async () => {
      const radius = 50;
      const paint = {'circle-pitch-alignment': 'map', 'circle-radius': radius};
      const viewState = {longitude: 0, latitude: 0, zoom: 1};
      // The source has no polygons, so this layer draws nothing.
      const extrusion = {id: 'buildings', type: 'fill-extrusion', source: 'points'};
      const size = await renderOnGround([0, 0], paint, viewState, [extrusion]);
      expect(size).toEqual(await renderOnGround([0, 0], paint, viewState));
      // The circle follows the sphere, so it is smaller on the screen than a flat circle.
      const viewport = globe.view.makeViewport({width: SIZE, height: SIZE, viewState})!;
      const angle = (radius / (512 * 2 ** viewState.zoom)) * 360;
      const drawnRadius = (viewport.project([angle, 0])[0] - viewport.project([-angle, 0])[0]) / 2;
      expect(drawnRadius).toBeLessThan(radius);
      expect(size.area).toBeGreaterThan(0.89 * Math.PI * drawnRadius ** 2);
    });

    test('on a globe, a circle that a translation moves over a pole stays behind the ground', async () => {
      // The circle is behind the horizon, 10 degrees from the pole. The translation is 35 degrees north.
      const paint = {
        'circle-pitch-alignment': 'map',
        'circle-radius': 6,
        'circle-translate': [0, -50]
      };
      const {area} = await renderOnGround([0, 80], paint, {longitude: 0, latitude: -45, zoom: 0});
      expect(area).toBe(0);
    });
  });
}
