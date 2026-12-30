// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {LayerContext, Viewport} from '@deck.gl/core';
import {equals} from '@math.gl/core/matrix';

/** How long a view stays the same until it rests, in milliseconds. */
const REST_DELAY = 100;

/**
 * How a view changes: `zoom` when its scale or its bearing changes, `pan` when only something else
 * changes, for example its center, and `none` at rest. `offscreen` when a layer is not drawn with
 * the camera of a view of the deck. An effect does so, for example into a mask or a texture for a
 * terrain.
 */
export type ViewMotion = 'none' | 'pan' | 'zoom' | 'offscreen';

type ViewState = {
  /** The viewport of the last frame. */
  viewport: Viewport;
  /** The time of the last change. */
  movedAt: number;
  /** The time of the last change of the scale or of the bearing. */
  zoomedAt: number;
  motion: ViewMotion;
  /** Ends the motion. */
  restTimer?: ReturnType<typeof setTimeout>;
};

/** The views of each deck, by their id. */
const viewStates = new WeakMap<object, Map<string, ViewState>>();

/** Whether two viewports have the same camera. Their clipping planes can differ. */
function hasSameCamera(from: Viewport, to: Viewport): boolean {
  return (
    from === to ||
    (from.width === to.width &&
      from.height === to.height &&
      equals(from.viewMatrix, to.viewMatrix))
  );
}

/**
 * Whether two viewports of a view have another scale or bearing. The zoom of a globe also changes
 * with the latitude of its center. So this compares the scale, but for its rounding error.
 */
function hasZoomedOrTurned(from: Viewport, to: Viewport): boolean {
  const getBearing = (viewport: Viewport) => (viewport as {bearing?: number}).bearing ?? 0;
  return Math.abs(to.scale / from.scale - 1) > 1e-6 || getBearing(from) !== getBearing(to);
}

/**
 * How the view of a layer changes now. It replaces the `isMoving`, `isZooming` and `isRotating` of a
 * MapLibre GL JS map: deck.gl does not tell why it draws a frame. Call it in the `draw` method of a
 * layer, in each frame. Then all layers of a frame get the same result.
 *
 * One change alone is a jump, and not a motion. A motion starts with the second change in
 * `REST_DELAY`, and ends `REST_DELAY` after the last change. The view draws one more frame then, so
 * that a layer can draw as at rest.
 */
export function getViewMotion(
  {viewport, layerManager}: Pick<LayerContext, 'viewport' | 'layerManager'>,
  now: number = performance.now()
): ViewMotion {
  const viewports = layerManager.getViewports();
  // The viewport of an effect has the id of the view too.
  const to = viewports.find(({id}) => id === viewport.id);
  if (!to || !hasSameCamera(viewport, to)) {
    return 'offscreen';
  }
  let views = viewStates.get(layerManager);
  if (!views) {
    views = new Map();
    viewStates.set(layerManager, views);
  }
  for (const [id, {restTimer}] of views) {
    if (!viewports.some(other => other.id === id)) {
      // The deck does not have this view any more.
      clearTimeout(restTimer);
      views.delete(id);
    }
  }
  const view = views.get(to.id);
  if (!view) {
    views.set(to.id, {viewport: to, movedAt: -Infinity, zoomedAt: -Infinity, motion: 'none'});
    return 'none';
  }
  const from = view.viewport;
  view.viewport = to;
  if (to === from || to.equals(from)) {
    return view.motion;
  }

  const hasZoomed = hasZoomedOrTurned(from, to);
  if (now - view.zoomedAt < REST_DELAY && (hasZoomed || view.motion === 'zoom')) {
    view.motion = 'zoom';
  } else {
    view.motion = now - view.movedAt < REST_DELAY ? 'pan' : 'none';
  }
  view.movedAt = now;
  if (hasZoomed) {
    view.zoomedAt = now;
  }
  clearTimeout(view.restTimer);
  if (view.motion !== 'none') {
    view.restTimer = setTimeout(() => {
      view.motion = 'none';
      layerManager.setNeedsRedraw('the view rests');
    }, REST_DELAY);
  }
  return view.motion;
}
