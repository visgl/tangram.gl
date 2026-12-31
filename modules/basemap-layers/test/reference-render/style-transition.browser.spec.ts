// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * The style's `light` and `sky` draw as MapLibre GL JS draws them in the middle of a transition.
 *
 * Both renderers draw a building under a sky. Their clocks stop, they get a new style object or a
 * new global state, and they draw the frame of a later time. The rows around the horizon line are
 * left out: the two renderers end the ground at different rows. With
 * `VITE_STYLE_TRANSITION_OUTPUT=1`, the renders and the measured values of each case are written to
 * `__output__/`.
 */

import * as maplibregl from 'maplibre-gl';
import {describe, expect, test} from 'vitest';
import {
  AFTER,
  BEFORE,
  createBuildingStyle,
  getGlobalState,
  getTransitionFrames,
  readGlobalState
} from '../transition-fixtures';
import {writeComparison} from './comparison-output';
import {renderBasemapLayer} from './renderers';
import {VIEWPORT, type ReferenceScene} from './scenes';

const OUTPUT = (import.meta as any).env?.VITE_STYLE_TRANSITION_OUTPUT === '1';

const SCENE: ReferenceScene = {id: 'building', style: 'ofm-positron', center: [0, 0], zoom: 15};
const CAMERA = {pitch: 75, bearing: 20};
const BUILDING = {size: 0.004, height: 200};

/** A change of the style or of its global state, and the time until the next one or the frame. */
type Change = {style?: object; globalState?: Record<string, unknown>; duration: number};

const [before, after, withoutSky] = [BEFORE, AFTER, {light: BEFORE.light}].map(properties =>
  createBuildingStyle(properties, BUILDING)
);

/**
 * `before` with the default values of the fog. When a style adds a `sky` without them, MapLibre GL JS keeps
 * the values of the style without `sky`, which have no fog, until the style loads again.
 */
const beforeWithFog = createBuildingStyle(
  {
    ...BEFORE,
    sky: {...BEFORE.sky, 'fog-color': '#ffffff', 'fog-ground-blend': 0.5, 'horizon-fog-blend': 0.8}
  },
  BUILDING
);

const CASES: {id: string; style: object; changes: Change[]}[] = [
  {id: 'a new light and sky, after 100 ms', style: before, changes: [{style: after, duration: 100}]},
  {id: 'a sky that the style removes', style: before, changes: [{style: withoutSky, duration: 150}]},
  {id: 'a sky that the style adds', style: withoutSky, changes: [{style: beforeWithFog, duration: 150}]},
  {
    id: 'a second global state in the transition of the first',
    style: createBuildingStyle(readGlobalState(BEFORE), BUILDING),
    changes: [
      {globalState: getGlobalState(AFTER), duration: 150},
      {globalState: {...getGlobalState(AFTER), 'sky-color': '#ffff00', intensity: 0}, duration: 100}
    ]
  }
];

/** The frame that MapLibre GL JS draws after the changes, on a clock that stops. */
async function renderMapLibre(style: object, changes: Change[]): Promise<Uint8ClampedArray> {
  const {width, height} = VIEWPORT;
  const container = document.createElement('div');
  container.style.cssText = `position: absolute; left: 0; top: 0; width: ${width}px; height: ${height}px;`;
  document.body.append(container);
  const map = new maplibregl.Map({
    container,
    style: structuredClone(style) as any,
    center: SCENE.center,
    zoom: SCENE.zoom,
    ...CAMERA,
    maxPitch: 85,
    pixelRatio: 1,
    interactive: false,
    attributionControl: false,
    canvasContextAttributes: {preserveDrawingBuffer: true}
  });
  const drawFrame = () => {
    map.triggerRepaint();
    return map.once('render');
  };
  try {
    await map.once('idle');
    let time = performance.now();
    for (const change of changes) {
      maplibregl.setNow(time);
      if (change.style) {
        map.setStyle(structuredClone(change.style) as any);
      }
      for (const [name, value] of Object.entries(change.globalState ?? {})) {
        map.setGlobalStateProperty(name, value);
      }
      // The transitions start with a frame.
      await drawFrame();
      time += change.duration;
    }
    maplibregl.setNow(time);
    await drawFrame();
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, width, height);
    context.drawImage(map.getCanvas(), 0, 0);
    return context.getImageData(0, 0, width, height).data;
  } finally {
    maplibregl.restoreNow();
    map.remove();
    container.remove();
  }
}

/**
 * The largest 99th percentile of the summed RGB differences. The colors of a transition are whole
 * numbers.
 */
const MAX_DIFFERENCE = 6;
/** The rows around MapLibre GL JS's horizon line that are not compared. */
const HORIZON_MARGIN = 12;
/** MapLibre GL JS's horizon line (its `getMercatorHorizon`), in pixels from the top of the view. */
const HORIZON_ROW =
  VIEWPORT.height / 2 -
  VIEWPORT.height * 1.5 * Math.tan(((90 - CAMERA.pitch) * Math.PI) / 180) * 0.85;

/** The 99th percentile of the summed RGB differences, in the sky and on the ground. */
function compare(reference: Uint8ClampedArray, candidate: Uint8ClampedArray) {
  const {width, height} = VIEWPORT;
  const measure = (firstRow: number, lastRow: number) => {
    const differences: number[] = [];
    for (let index = firstRow * width * 4; index < lastRow * width * 4; index += 4) {
      const channels = [index, index + 1, index + 2];
      differences.push(
        channels.reduce((sum, i) => sum + Math.abs(reference[i] - candidate[i]), 0)
      );
    }
    return differences.sort((a, b) => a - b)[Math.floor(differences.length * 0.99)];
  };
  return {
    sky: measure(0, Math.floor(HORIZON_ROW) - HORIZON_MARGIN),
    ground: measure(Math.ceil(HORIZON_ROW) + HORIZON_MARGIN, height)
  };
}

describe('transitions of light and sky', () => {
  test.each(CASES)('$id', async ({id, style, changes}) => {
    const reference = await renderMapLibre(style, changes);
    const frames: Uint8ClampedArray[] = [];
    const before = await renderBasemapLayer(
      structuredClone(style),
      SCENE,
      {atmosphere: true},
      {
        ...CAMERA,
        onRendered: async deck => {
          const [basemap] = deck.props.layers as any[];
          for (const {duration, ...props} of changes) {
            const [frame] = await getTransitionFrames(deck, [basemap.clone(props)], [duration]);
            frames.push(frame.data);
          }
          const [lastFrame] = await getTransitionFrames(deck, deck.props.layers as any[], [300]);
          frames.push(lastFrame.data);
        }
      }
    );
    expect(before.problems).toEqual([]);
    const [candidate, end] = frames.slice(-2);
    const [difference, fromBefore, fromEnd] = [candidate, before.pixels, end].map(pixels =>
      compare(reference, pixels)
    );
    if (OUTPUT) {
      const measured = {difference, fromBefore, fromEnd};
      await writeComparison(`style-transition-${id}`, [reference, candidate], measured);
    }
    expect(difference.sky, 'sky').toBeLessThanOrEqual(MAX_DIFFERENCE);
    expect(difference.ground, 'ground').toBeLessThanOrEqual(MAX_DIFFERENCE);
    // The frame is in the middle of the transition.
    expect(Math.min(fromBefore.sky, fromEnd.sky)).toBeGreaterThan(40);
  }, 120_000);
});
