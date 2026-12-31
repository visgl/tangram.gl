// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {afterEach, expect} from 'vitest';
import {Deck, _GlobeView as GlobeView} from '@deck.gl/core';
import {webgl2Adapter} from '@luma.gl/core/webgl';
import {BasemapLayer} from '../../src/index';
import {createStableFrameWait} from '../stable-frame';
import {VIEWPORT} from './scenes';

const SIZE = VIEWPORT.width;

/**
 * Returns a function that draws a style with `BasemapLayer` on a globe, and resolves with its
 * pixels on a white page. Call it once in a test file: the deck of a render is removed before the
 * next render and after the test.
 */
export function createGlobeRenderer(): (
  style: any,
  viewState: Record<string, unknown>,
  layerProps?: Record<string, unknown>
) => Promise<Uint8ClampedArray> {
  let deck: Deck<any> | null = null;
  let parent: HTMLDivElement | null = null;
  // The basemap has resolved its style, and every tile layer has selected its tiles.
  const stableFrames = createStableFrameWait({
    getDeck: () => deck,
    width: SIZE,
    background: '#ffffff',
    isReady: current => {
      const layers = (current as any).layerManager.getLayers();
      const basemap = layers.find((candidate: any) => candidate.id === 'basemap');
      const tileLayers = layers.filter((candidate: any) => candidate.state?.tileset);
      return (
        Boolean(basemap?.state?.resolvedStyle) &&
        tileLayers.length > 0 &&
        tileLayers.every((candidate: any) => candidate.state.tileset.selectedTiles)
      );
    }
  });

  const release = () => {
    deck?.finalize();
    deck = null;
    stableFrames.cancel();
    parent?.remove();
    parent = null;
  };
  afterEach(release);

  return (style, viewState, layerProps) => {
    release();
    parent = document.createElement('div');
    parent.style.cssText = `position: absolute; left: 0; top: 0; width: ${SIZE}px; height: ${SIZE}px;`;
    document.body.append(parent);
    return new Promise((resolve, reject) => {
      stableFrames
        .waitForStableFrame({frames: 5, timeout: 60_000})
        .then(image => resolve(image.data), reject);
      deck = new Deck({
        parent: parent!,
        width: SIZE,
        height: SIZE,
        useDevicePixels: false,
        deviceProps: {type: 'webgl', adapters: [webgl2Adapter]},
        onDeviceInitialized: device => expect(device.type).toBe('webgl'),
        views: new GlobeView({resolution: 10} as any),
        initialViewState: viewState as any,
        layers: [
          new BasemapLayer({id: 'basemap', style: structuredClone(style), mode: 'globe', ...layerProps})
        ],
        ...stableFrames.deckProps,
        onError: error => {
          stableFrames.cancel();
          reject(error);
        }
      });
    });
  };
}
