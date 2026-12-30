// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {MapView, _GlobeView as GlobeView} from '@deck.gl/core';
import {describe, expect, test} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {
  createBackendRenderer,
  type BackendPaintTestOptions,
  type RenderView
} from './backend-paint-tests';
import {
  AFTER,
  BEFORE,
  createBuildingStyle,
  getGlobalState,
  getTransitionFrames,
  MIDDLE,
  readGlobalState
} from './transition-fixtures';

/** A view of a building (see `createBuildingStyle`). */
type BuildingScene = {
  view: RenderView;
  building: {size: number; height: number};
};

const MAP: BuildingScene = {
  view: {
    view: new MapView({id: 'transition-map'}),
    viewState: {longitude: 0, latitude: 0, zoom: 15, pitch: 75, bearing: 20}
  },
  building: {size: 0.0008, height: 60}
};

/** The atmosphere covers the ground that the sun of the `light` shines on. */
const GLOBE: BuildingScene = {
  view: {
    view: new GlobeView({id: 'transition-globe'}),
    viewState: {longitude: 20, latitude: 20, zoom: 0, pitch: 0, bearing: 0}
  },
  building: {size: 30, height: 1500000}
};

function createBasemap(
  properties: Record<string, unknown>,
  {building}: BuildingScene,
  props: {id?: string; globalState?: Record<string, unknown>} = {}
): BasemapLayer {
  return new BasemapLayer({
    id: 'transition-basemap',
    atmosphere: true,
    style: createBuildingStyle(properties, building),
    ...props
  } as any);
}

/** The largest difference of a channel of a pixel between two frames. */
function getMaxDifference(actual: ImageData, expected: ImageData): number {
  expect([actual.width, actual.height]).toEqual([expected.width, expected.height]);
  return actual.data.reduce(
    (max, value, index) => Math.max(max, Math.abs(value - expected.data[index])),
    0
  );
}

/** Registers the tests of the transitions of the style's `light` and `sky` for one GPU backend. */
export function defineStyleTransitionTests(options: BackendPaintTestOptions): void {
  const {deviceType} = options;
  const render = createBackendRenderer(options);

  /** Checks the frames of a change against the frames of a style at rest with the same values. */
  async function expectTransition(
    scene: BuildingScene,
    before: BasemapLayer,
    after: BasemapLayer
  ): Promise<void> {
    let frames: ImageData[] = [];
    await render([before], {
      ...scene.view,
      inspect: async deck => {
        frames = await getTransitionFrames(deck, [after], [150, 300]);
      }
    });
    // New layers in the same Deck draw at rest, and they compile no pipelines again.
    const [middleFrame, lastFrame] = [
      await render([createBasemap(MIDDLE, scene, {id: 'middle-basemap'})], {update: true}),
      await render([createBasemap(AFTER, scene, {id: 'after-basemap'})], {update: true})
    ];
    // The colors of a transition are whole numbers.
    expect(getMaxDifference(frames[0], middleFrame), 'half of the way').toBeLessThanOrEqual(2);
    expect(getMaxDifference(frames[1], lastFrame), 'after the transition').toBe(0);
    expect(getMaxDifference(middleFrame, lastFrame)).toBeGreaterThan(40);
  }

  describe(`${deviceType}: transitions of light and sky`, () => {
    test.each([
      ['map', MAP],
      ['globe', GLOBE]
    ])('on a %s, for a new style object', async (_name, scene) => {
      await expectTransition(scene, createBasemap(BEFORE, scene), createBasemap(AFTER, scene));
    });

    test('on a map, for a new global state', async () => {
      const properties = readGlobalState(BEFORE);
      await expectTransition(
        MAP,
        createBasemap(properties, MAP),
        createBasemap(properties, MAP, {globalState: getGlobalState(AFTER)})
      );
    });
  });
}
