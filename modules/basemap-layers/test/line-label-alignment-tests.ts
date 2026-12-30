// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {MapView, _GlobeView as GlobeView} from '@deck.gl/core';
import {describe, expect, test} from 'vitest';
import {getScreenPerspective, getSymbolReferenceDepth} from '../src/symbol-perspective-extension';
import type {BackendPaintTestOptions} from './backend-paint-tests';
import {getColorBox} from './covered-box';
import {
  createStyleRenderer,
  drawFlatLabel,
  drawOnTerrain,
  expectBox,
  getBoxOnGlobe,
  getStyle,
  type Label,
  PIXEL_RATIO,
  pickLabel
} from './globe-line-label-tests';

/**
 * The tests of `text-pitch-alignment: viewport` and `text-rotate` along lines, for one GPU backend.
 * The browser suite of this module runs them on WebGL, and the rendering suite on WebGL and WebGPU.
 * The comparisons with MapLibre GL JS in `reference-render` test the text itself.
 *
 * The tests calculate what a label covers from a picture of its text on a map without a pitch. So
 * they do not depend on the font.
 */

const TEXT_SIZE = 14;
const TEXT = {'text-field': 'HHHH', 'text-size': TEXT_SIZE, 'text-max-angle': 100};
const FACING = {...TEXT, 'text-pitch-alignment': 'viewport'};

/** A label in the middle of a line of two parts that have the same length on a map. */
function createLabel(color: string, line: [number, number][], layout: Label['layout']): Label {
  return {color, position: line[1], translate: [0, 0], line, layout};
}

/**
 * Turns each letter `H` half around. Its center is 17/24 em above the middle of the text. A turned
 * letter looks the same: only its place changes.
 */
function turnLetters(points: [number, number][]): [number, number][] {
  return points.map(([x, y]) => [x, (-2 * 17 * TEXT_SIZE) / 24 - y]);
}

/**
 * The box on the screen of a label that faces the viewer. Each part of its line is straight on the
 * screen. `points` are those that the text covers on a map, in pixels from its place.
 */
function getBoxOnScreen(
  viewport: any,
  {position, line}: Label,
  points: [number, number][]
): number[] {
  const m = viewport.pixelProjectionMatrix as number[];
  const [cx, cy, cz] = viewport.projectPosition([...position, 0]);
  const depth = m[3] * cx + m[7] * cy + m[11] * cz + m[15];
  const scale = getScreenPerspective(getSymbolReferenceDepth(viewport), depth);
  const [start, [x, y], end] = line!.map(point => viewport.project(point));
  const angles = [Math.atan2(y - start[1], x - start[0]), Math.atan2(end[1] - y, end[0] - x)];
  const box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [along, down] of points) {
    const angle = angles[along < 0 ? 0 : 1];
    const px = x + scale * (along * Math.cos(angle) - down * Math.sin(angle));
    const py = y + scale * (along * Math.sin(angle) + down * Math.cos(angle));
    box[0] = Math.min(box[0], px);
    box[1] = Math.min(box[1], py);
    box[2] = Math.max(box[2], px);
    box[3] = Math.max(box[3], py);
  }
  return box;
}

/** The part of the box of a label that has its middle on the bar of the second letter `H`. */
function getPickBox([left, top, right, bottom]: number[]): number[] {
  return [left, top, left + 0.75 * (right - left), bottom];
}

/** Registers the tests for one GPU backend. */
export function defineLineLabelAlignmentTests(options: BackendPaintTestOptions): void {
  const draw = createStyleRenderer(options);

  describe(`${options.deviceType}: the alignment of labels along lines`, () => {
    let flatPoints: [number, number][] | null = null;
    /** All tests use the same text, so one flat picture is enough. */
    const getFlatPoints = async () => (flatPoints ??= await drawFlatLabel(draw, TEXT));

    test('text faces the viewer on a pitched map', async () => {
      const points = await getFlatPoints();
      const labels = [
        // Far from the camera, where the text is smaller, and near the camera, where it is larger.
        createLabel('#ff0000', [[-30, 60], [0, 60], [30, 60]], FACING),
        createLabel('#00ff00', [[-60, -40], [0, -40], [0, 16.07]], {...FACING, 'text-rotate': 180})
      ];
      const {image, deck} = await draw(getStyle(labels), {
        view: new MapView({id: 'pitched'}),
        viewState: {longitude: 0, latitude: 0, zoom: -0.7, pitch: 60, bearing: 20}
      });
      const viewport = deck.getViewports()[0];
      const drawn = expectBox(image, 0, getBoxOnScreen(viewport, labels[0], points));
      expectBox(image, 1, getBoxOnScreen(viewport, labels[1], turnLetters(points)));
      expect((await pickLabel(deck, getPickBox(drawn))).color).toBe('#ff0000');
    });

    test('text faces the viewer on a globe', async () => {
      const points = await getFlatPoints();
      // From the west to the north. In this view, the equator and the meridian are straight.
      const label = createLabel('#ff0000', [[-60, 0], [0, 0], [0, 51.33]], FACING);
      const {image, deck} = await draw(getStyle([label]), {
        view: new GlobeView({id: 'globe'}),
        viewState: {longitude: 0, latitude: 0, zoom: -0.2}
      });
      expectBox(image, 0, getBoxOnScreen(deck.getViewports()[0], label, points));
    });

    test('turned letters lie on the sphere of a globe', async () => {
      const points = await getFlatPoints();
      // The scale of a map changes much from the place of a letter to that of the turned letter.
      const label = createLabel('#00ff00', [[-60, 60], [0, 60], [60, 60]], {
        ...TEXT,
        'text-rotate': 180
      });
      const {image, deck} = await draw(getStyle([label]), {
        view: new GlobeView({id: 'globe'}),
        viewState: {longitude: 0, latitude: 60, zoom: -0.2}
      });
      const expected = getBoxOnGlobe(deck.getViewports()[0], label, turnLetters(points));
      const drawn = expectBox(image, 1, expected);
      const {color, distance} = await pickLabel(deck, getPickBox(drawn));
      expect(color).toBe(label.color);
      expect(Math.abs(distance - 1)).toBeLessThan(0.01);
    });
  });
}

/**
 * Registers the test on a terrain for one GPU backend. It is apart: on the software renderer, the
 * first frame with a terrain is slow on WebGPU.
 */
export function defineLineLabelAlignmentTerrainTests(options: BackendPaintTestOptions): void {
  const draw = createStyleRenderer(options);

  test(`${options.deviceType}: text along lines faces the viewer on a terrain`, async () => {
    const points = await drawFlatLabel(draw, TEXT);
    const label = createLabel('#00ff00', [[-60, -40], [0, -40], [60, -40]], FACING);
    // The ground is at about half of the height of the camera, where the text is much larger.
    const {image, deck, height} = await drawOnTerrain(draw, getStyle([label]), 6000, {
      view: new MapView({id: 'pitched'}),
      viewState: {longitude: 0, latitude: 0, zoom: -0.7, pitch: 60}
    });
    const viewport: any = deck.getViewports()[0];
    const [left, top, right, bottom] = getColorBox(image, 1).map(value => value / PIXEL_RATIO);
    // The letters keep their distances: the label has the shape that it has at sea level.
    const [flatLeft, flatTop, flatRight, flatBottom] = getBoxOnScreen(viewport, label, points);
    const stretch = [(right - left) / (flatRight - flatLeft), (bottom - top) / (flatBottom - flatTop)];
    // The font decides how far the middle of the letters is from the place of the label.
    const [flatX, flatY] = viewport.project([...label.position, 0]);
    const [x, y] = viewport.project([...label.position, height]);
    const error = [
      (left + right) / 2 - x - ((flatLeft + flatRight) / 2 - flatX) * stretch[0],
      (top + bottom) / 2 - y - ((flatTop + flatBottom) / 2 - flatY) * stretch[1]
    ];
    expect(Math.hypot(...error), `${error}`).toBeLessThan(1.5);
    expect(stretch[0]).toBeGreaterThan(1.1);
    expect(stretch[1] / stretch[0]).toBeCloseTo(1, 1);
  });
}
