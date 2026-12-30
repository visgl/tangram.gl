// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {_GlobeViewport as GlobeViewport, WebMercatorViewport} from '@deck.gl/core';
import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest';
import {getViewMotion} from '../src/view-motion.ts';

const CAMERA = {width: 400, height: 300, longitude: 10, latitude: 50, zoom: 8};
type Camera = Partial<typeof CAMERA> & {id?: string; bearing?: number; pitch?: number};

describe('getViewMotion', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** Draws the frames of one deck. */
  function createDeck() {
    const views = new Map<string | undefined, WebMercatorViewport>();
    const layerManager: any = {setNeedsRedraw: vi.fn(), getViewports: () => [...views.values()]};
    let time = 0;
    return {
      views,
      redraws: () => layerManager.setNeedsRedraw.mock.calls.length,
      /** Draws a frame `delay` milliseconds after the last one. */
      drawFrame: (camera: Camera, delay = 16) => {
        time += delay;
        vi.advanceTimersByTime(delay);
        const viewport = new WebMercatorViewport({...CAMERA, ...camera});
        views.set(camera.id, viewport);
        const motion = getViewMotion({viewport, layerManager}, time);
        // An effect draws the layers with a camera of its own, for example into a mask. The
        // viewport has the id of the view.
        const effect = new WebMercatorViewport({...CAMERA, ...camera, zoom: 3, longitude: 0});
        expect(getViewMotion({viewport: effect, layerManager}, time + 1)).toBe('offscreen');
        // Each layer of a frame gets the same result.
        expect(getViewMotion({viewport, layerManager}, time + 2)).toBe(motion);
        return motion;
      }
    };
  }

  test('a view zooms from its second change of zoom until it rests', () => {
    const {drawFrame, redraws} = createDeck();
    expect(drawFrame({zoom: 8})).toBe('none');
    expect(drawFrame({zoom: 9}, 1000)).toBe('none');
    expect(drawFrame({zoom: 9.1})).toBe('zoom');
    expect(drawFrame({zoom: 9.2})).toBe('zoom');
    // An unchanged frame between two inputs.
    expect(drawFrame({zoom: 9.2}, 50)).toBe('zoom');
    // The view asks for one more frame, 100 ms after its last change.
    vi.advanceTimersByTime(49);
    expect(redraws()).toBe(0);
    vi.advanceTimersByTime(1);
    expect(redraws()).toBe(1);
    expect(drawFrame({zoom: 9.2}, 0)).toBe('none');
    vi.runAllTimers();
    expect(redraws()).toBe(1);
  });

  test('a view that turns also zooms, and a view with another center or pitch pans', () => {
    const {drawFrame} = createDeck();
    drawFrame({});
    expect(drawFrame({bearing: 10})).toBe('none');
    expect(drawFrame({bearing: 20})).toBe('zoom');
    // The view still moves, and 100 ms after its last turn it only pans.
    const motions = Array.from({length: 10}, (_, i) => drawFrame({bearing: 20, longitude: 11 + i}));
    expect(motions).toEqual([...Array(6).fill('zoom'), ...Array(4).fill('pan')]);
    expect(drawFrame({bearing: 20, pitch: 10})).toBe('pan');
    // One change of the zoom while the view pans is a jump of the zoom.
    expect(drawFrame({bearing: 20, zoom: 9})).toBe('pan');
    expect(drawFrame({bearing: 20, zoom: 9.1})).toBe('zoom');
  });

  test('changes that are farther apart are jumps', () => {
    const {drawFrame, redraws} = createDeck();
    for (let i = 0; i < 5; i++) {
      expect(drawFrame({zoom: 8 + i, longitude: i}, 100)).toBe('none');
    }
    vi.runAllTimers();
    expect(redraws()).toBe(0);
  });

  test('each view of each deck has its own motion', () => {
    const [deck, otherDeck] = [createDeck(), createDeck()];
    const frames = [8, 8.1, 8.2].map(zoom => [
      deck.drawFrame({id: 'a', zoom}, 8),
      deck.drawFrame({id: 'b'}, 8),
      otherDeck.drawFrame({id: 'a'})
    ]);
    expect(frames).toEqual([
      ['none', 'none', 'none'],
      ['none', 'none', 'none'],
      ['zoom', 'none', 'none']
    ]);
  });

  test('a view that the deck had before starts at rest', () => {
    const {views, drawFrame, redraws} = createDeck();
    drawFrame({id: 'b'});
    drawFrame({id: 'a', zoom: 8});
    drawFrame({id: 'a', zoom: 8.1});
    expect(drawFrame({id: 'a', zoom: 8.2})).toBe('zoom');
    views.delete('a');
    drawFrame({id: 'b'});
    expect(drawFrame({id: 'a', zoom: 8.3})).toBe('none');
    vi.runAllTimers();
    expect(redraws()).toBe(0);
  });

  test('the view of another renderer that the deck does not have is offscreen', () => {
    const layerManager: any = {setNeedsRedraw: vi.fn(), getViewports: () => []};
    const motions = [8, 8.1, 8.2].map((zoom, frame) => {
      const viewport = new WebMercatorViewport({...CAMERA, id: 'mapbox', zoom});
      return getViewMotion({viewport, layerManager}, frame * 16);
    });
    expect(motions).toEqual(['offscreen', 'offscreen', 'offscreen']);
    vi.runAllTimers();
    expect(layerManager.setNeedsRedraw).not.toHaveBeenCalled();
  });

  test('a camera with other clipping planes is that of the view', () => {
    // A map of another library draws the layers with its own planes.
    const viewport = new WebMercatorViewport({...CAMERA, id: 'mapbox'});
    const layerManager: any = {setNeedsRedraw: vi.fn(), getViewports: () => [viewport]};
    const other = new WebMercatorViewport({...CAMERA, id: 'mapbox', nearZ: 0.01, farZ: 100});
    expect(other.equals(viewport)).toBe(false);
    expect(getViewMotion({viewport: other, layerManager})).toBe('none');
  });

  test('a globe that turns below the viewer pans', () => {
    const first = new GlobeViewport({...CAMERA, zoom: 3});
    const layerManager: any = {setNeedsRedraw: vi.fn()};
    const motions = [0, 5, 10, 15].map((latitude, frame) => {
      const {scale} = new GlobeViewport({...CAMERA, latitude, zoom: 3});
      // The controller of a globe changes the zoom so that the scale stays the same.
      const zoom = 3 + Math.log2(first.scale / scale);
      const viewport = new GlobeViewport({...CAMERA, latitude, zoom});
      layerManager.getViewports = () => [viewport];
      return getViewMotion({viewport, layerManager}, frame * 16);
    });
    expect(motions).toEqual(['none', 'none', 'pan', 'pan']);
  });
});
