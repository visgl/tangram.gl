// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {afterEach, beforeEach, expect, test} from 'vitest';
import {keepPageStill} from '../website/src/components/example-wheel.js';

let host: HTMLDivElement;
let release: () => void;

/** Returns true when the page does not scroll for a wheel event on the element. */
function isWheelStopped(element: Element): boolean {
  return !element.dispatchEvent(new WheelEvent('wheel', {bubbles: true, cancelable: true, deltaY: 60}));
}

beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'));
  release = keepPageStill(host);
});

afterEach(() => {
  release();
  host.remove();
});

test('the wheel does not scroll the page before the example mounts', () => {
  expect(isWheelStopped(host)).toBe(true);
});

test('the wheel does not scroll the page over a canvas without a controller', () => {
  expect(isWheelStopped(host.appendChild(document.createElement('canvas')))).toBe(true);
});

test('a panel on top of the map keeps its own wheel behavior', () => {
  expect(isWheelStopped(host.appendChild(document.createElement('ul')))).toBe(false);
});

test('the wheel scrolls the page again after release', () => {
  release();
  expect(isWheelStopped(host)).toBe(false);
});
