// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {MapView} from '@deck.gl/core';
import {SolidPolygonLayer} from '@deck.gl/layers';
import {webgl2Adapter} from '@luma.gl/core/webgl';
import {webgpuAdapter} from '@luma.gl/core/webgpu';
import {BasemapLayer} from '@tangram.gl/basemap-layers';
import {describe, expect, test} from 'vitest';
import {commands} from 'vitest/browser';
import {
  BasemapMaskExtension,
  type BasemapMaskExtensionProps,
  type BasemapMaskOutside
} from '../../examples/layers/basemap-masked-by-data/basemap-mask-extension';
import {createBackendRenderer} from '../../modules/basemap-layers/test/backend-paint-tests';

declare const __TEST_DEVICE__: 'webgl' | 'webgpu';

const render = createBackendRenderer({
  deviceType: __TEST_DEVICE__,
  adapters: [webgl2Adapter, webgpuAdapter],
  saveFrame: (name, image) => commands.saveRenderingArtifact(name, image)
});

/** An area on the ground, smaller than the view. It is not symmetrical in any direction. */
const AREA = [[2.2, 1.4], [3.9, 1.7], [2.6, 2.9]];

const STYLE = {
  version: 8,
  sources: {
    road: {type: 'geojson', data: {type: 'LineString', coordinates: [[0.5, 1.8], [5.5, 2.3]]}}
  },
  layers: [
    {id: 'background', type: 'background', paint: {'background-color': 'rgb(210, 150, 60)'}},
    // The shaders of this line need the most values between the shader stages.
    {
      id: 'road',
      type: 'line',
      source: 'road',
      paint: {
        'line-color': 'rgb(40, 90, 160)',
        'line-width': 12,
        'line-offset': 6,
        'line-blur': 2,
        'line-dasharray': [2, 1]
      }
    }
  ]
};

const OUTSIDE: BasemapMaskOutside = {
  saturation: 0.4,
  inverted: true,
  tint: [0.1, 0.2, 0.4, 0.25],
  drawLayer: () => true
};

/**
 * The color (0-255) outside the mask, for a color of the basemap. It is a linear function, so it
 * is also correct for the soft edges of a line on the background.
 */
function getOutsideColor(color: number[]): number[] {
  const getLuminance = ([r, g, b]: number[]) => 0.299 * r + 0.587 * g + 0.114 * b;
  const gray = getLuminance(color);
  const muted = color.map(value => gray + (value - gray) * OUTSIDE.saturation);
  const inverted = muted.map(value => value + 255 - 2 * getLuminance(muted));
  const [tintShare, ...tint] = [OUTSIDE.tint[3], ...OUTSIDE.tint];
  return inverted.map((value, i) => value * (1 - tintShare) + tint[i] * 255 * tintShare);
}

/** The area as an ordinary polygon, or as a mask layer. */
function createArea(props: object = {}) {
  return new SolidPolygonLayer<number[][]>({
    id: 'area',
    data: [AREA],
    getPolygon: ring => ring,
    ...props
  });
}

function createBasemap(props: Partial<BasemapMaskExtensionProps> | null) {
  return new BasemapLayer<BasemapMaskExtensionProps>({
    id: 'basemap',
    style: STYLE as any,
    ...(props && {extensions: [new BasemapMaskExtension()], maskId: 'area', ...props})
  });
}

/** The color of a pixel. Past an edge of the frame, it is the color of the nearest pixel. */
function getPixel({data, width, height}: ImageData, x: number, y: number): number[] {
  const column = Math.min(Math.max(x, 0), width - 1);
  const start = (Math.min(Math.max(y, 0), height - 1) * width + column) * 4;
  return [...data.subarray(start, start + 3)];
}

/** The largest difference of one channel between the pixels of a frame and the expected colors. */
function getLargestDifference(
  image: ImageData,
  getExpectedColor: (x: number, y: number) => number[] | null
) {
  const result = {pixels: 0, difference: 0};
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      const actual = getPixel(image, x, y);
      const expected = getExpectedColor(x, y);
      if (expected) {
        result.pixels++;
        result.difference = Math.max(
          result.difference,
          ...expected.map((value, channel) => Math.abs(value - actual[channel]))
        );
      }
    }
  }
  return result;
}

describe(`${__TEST_DEVICE__}: BasemapMaskExtension`, () => {
  const FLAT = {pitch: 0, bearing: 0};
  const PITCHED = {pitch: 50, bearing: 30};
  const noLine = {...OUTSIDE, drawLayer: (ids: string[]) => !ids.includes('road')};

  test.each([
    {name: 'in a flat view', camera: FLAT, props: {maskOutside: OUTSIDE}},
    {name: 'in a pitched view', camera: PITCHED, props: {maskOutside: OUTSIDE}},
    {
      name: 'with an inverted mask, in a pitched view with two device pixels per pixel',
      camera: PITCHED,
      pixelRatio: 2,
      props: {maskOutside: OUTSIDE, maskInverted: true}
    },
    {name: 'without the line outside', camera: PITCHED, props: {maskOutside: noLine}},
    {name: 'with nothing outside', camera: PITCHED, props: {maskOutside: null}}
  ])('draws the basemap in the mask and outside it: $name', async ({camera, pixelRatio, props}) => {
    const draw = (layers: unknown[]) =>
      render(layers, {
        view: new MapView({id: 'map'}),
        viewState: {longitude: 3, latitude: 2, zoom: 5, ...camera},
        pixelRatio
      });
    const area = await draw([createArea({getFillColor: [255, 0, 0]})]);
    const plain = await draw([createBasemap(null)]);
    const image = await draw([createArea({operation: 'mask'}), createBasemap(props)]);

    /** Whether a pixel is in the area, or null next to its edge. */
    const isInArea = (x: number, y: number) => {
      const greens = [-2, 0, 2].flatMap(dy =>
        [-2, 0, 2].map(dx => getPixel(area, x + dx, y + dy)[1])
      );
      return greens.every(green => green === greens[0]) ? greens[0] === 0 : null;
    };
    const getColorOutside = (color: number[]) => {
      if (!props.maskOutside) return [255, 255, 255];
      return getOutsideColor(props.maskOutside === noLine ? [210, 150, 60] : color);
    };
    const isInverted = Boolean('maskInverted' in props && props.maskInverted);
    for (const isKept of [true, false]) {
      const {pixels, difference} = getLargestDifference(image, (x, y) => {
        const color = getPixel(plain, x, y);
        return isInArea(x, y) === (isKept !== isInverted) ? (isKept ? color : getColorOutside(color)) : null;
      });
      const place = isKept ? 'in the mask' : 'outside the mask';
      expect(pixels, `pixels ${place}`).toBeGreaterThan(300);
      expect(difference, `the largest difference ${place}`).toBeLessThanOrEqual(3);
    }
  });
});
