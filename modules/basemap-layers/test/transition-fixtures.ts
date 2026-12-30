// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {Deck, Layer} from '@deck.gl/core';
import {readFrame} from './stable-frame';

/** The `light` and `sky` of a style before a change, half of the way, and after it. */
export const [BEFORE, MIDDLE, AFTER] = [
  {
    light: {anchor: 'map', position: [1.5, 100, 30], color: '#ff8000', intensity: 0.2},
    sky: {
      'sky-color': '#000080',
      'horizon-color': '#804000',
      'sky-horizon-blend': 0.2,
      'atmosphere-blend': 0.2
    }
  },
  {
    light: {anchor: 'map', position: [1.5, 180, 50], color: '#808080', intensity: 0.5},
    sky: {
      'sky-color': '#404080',
      'horizon-color': '#80a040',
      'sky-horizon-blend': 0.4,
      'atmosphere-blend': 0.6
    }
  },
  {
    light: {anchor: 'map', position: [1.5, 260, 70], color: '#0080ff', intensity: 0.8},
    sky: {
      'sky-color': '#808080',
      'horizon-color': '#80ff80',
      'sky-horizon-blend': 0.6,
      'atmosphere-blend': 1
    }
  }
];

/** The global state that `light` and `sky` of {@link readGlobalState} read, for these values. */
export function getGlobalState({light, sky}: typeof BEFORE): Record<string, unknown> {
  return {...light, ...sky};
}

/** `light` and `sky` whose values read the global state, which is `values` by default. */
export function readGlobalState(values: typeof BEFORE): Record<string, unknown> {
  const toExpressions = (object: object) =>
    Object.fromEntries(Object.keys(object).map(name => [name, ['global-state', name]]));
  const state = Object.entries(getGlobalState(values));
  return {
    state: Object.fromEntries(state.map(([name, value]) => [name, {default: value}])),
    light: toExpressions(values.light),
    sky: toExpressions(values.sky)
  };
}

/**
 * A style of a background and a building with a square base, `size` degrees wide and `height`
 * meters high, with the root properties `properties`.
 */
export function createBuildingStyle(
  properties: Record<string, unknown>,
  {size, height}: {size: number; height: number}
) {
  const [low, high] = [-size / 2, size / 2];
  const ring = [
    [low, low],
    [high, low],
    [high, high],
    [low, high],
    [low, low]
  ];
  return {
    version: 8,
    sources: {building: {type: 'geojson', data: {type: 'Polygon', coordinates: [ring]}}},
    ...properties,
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#405040'}},
      {
        id: 'building',
        type: 'fill-extrusion',
        source: 'building',
        paint: {'fill-extrusion-color': '#c0c0c0', 'fill-extrusion-height': height}
      }
    ]
  };
}

/** Draws frames until `deck` draws its layers as they are now, and reads the last of them. */
function drawFrame(deck: Deck<any>): Promise<ImageData> {
  const {onAfterRender} = deck.props;
  return new Promise(resolve => {
    let readyFrames = 0;
    deck.setProps({
      onAfterRender: context => {
        onAfterRender(context);
        // WebGPU draws a layer once its pipelines have compiled. WebGL links a pipeline when it is
        // first drawn, so one that is not drawn stays pending.
        const {layerManager} = deck as any;
        const layers: Layer[] = layerManager.getLayers();
        const isPending =
          layerManager.context.device.type === 'webgpu' &&
          layers.some(layer => layer.getModels().some(model => model.pipeline?.isPending));
        readyFrames = isPending ? 0 : readyFrames + 1;
        // The first frame can have started before this call.
        if (readyFrames === 3) {
          deck.setProps({onAfterRender});
          const {width, height} = deck.getCanvas()!;
          resolve(readFrame(deck, width, height, '#ffffff'));
        }
      }
    });
  });
}

/**
 * Gives `deck` new layers, and returns the frames that it draws at `times`, in milliseconds after
 * the change on the clock of its transitions, which this function stops. The next call goes on
 * from the last time. The frames of a transition are not stable frames: a `BasemapLayer` is not
 * loaded while a transition of its style runs.
 */
export async function getTransitionFrames(
  deck: Deck<any>,
  layers: Layer[],
  times: number[]
): Promise<ImageData[]> {
  const {timeline} = (deck as any).layerManager.context;
  timeline.pause();
  const start = timeline.getTime();
  deck.setProps({layers, _animate: true});
  // The transitions start with a frame.
  await drawFrame(deck);
  const frames: ImageData[] = [];
  for (const time of times) {
    timeline.setTime(start + time);
    frames.push(await drawFrame(deck));
  }
  deck.setProps({_animate: false});
  return frames;
}
