// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {Layer} from '@deck.gl/core';
import {getStyleZoom} from './projected-viewport';
import {getCoverZoom} from './terrain-cover';

/**
 * The cross-fade of `*-pattern` images between integer zooms, as the style specification defines
 * for cross-faded properties and MapLibre GL JS draws them. A pattern is evaluated at integer
 * zooms. Between them, two images are drawn and mixed: the "to" image, evaluated at the integer
 * zoom below the view's zoom, at its own size, and the "from" image, evaluated one zoom away
 * on the side the view came from, at the size it had there (twice or half the "to" image's size).
 * The share of the "to" image grows with the fraction of the zoom, and with the time since the
 * view crossed an integer zoom, over the fade duration (300 ms by default).
 */

/** The default fade duration in milliseconds, as MapLibre GL JS's `fadeDuration`. */
export const DEFAULT_PATTERN_FADE_DURATION = 300;

/** Returns the current time in milliseconds. */
export type PatternFadeClock = () => number;

/** The default clock: `performance.now`. */
export const defaultPatternFadeClock: PatternFadeClock = () => performance.now();

/**
 * The integer zooms a view crossed last, and when: the input of the cross-fade. One history
 * belongs to one view.
 */
export class PatternZoomHistory {
  /** The zoom of the last update. */
  lastZoom = 0;
  /** The integer zoom below `lastZoom`. */
  lastFloorZoom = 0;
  /**
   * The integer zoom the view crossed last: the zoom it came to from below, or the zoom it left
   * going down plus one. Before any crossing, the integer zoom below the first zoom.
   */
  lastIntegerZoom = 0;
  /** The time the view crossed `lastIntegerZoom`; 0 before any crossing. */
  lastIntegerZoomTime = 0;
  private first = true;

  /**
   * Records the view's zoom at time `now` (milliseconds). Returns whether the zoom changed.
   */
  update(zoom: number, now: number): boolean {
    const floorZoom = Math.floor(zoom);
    if (this.first) {
      this.first = false;
      this.lastIntegerZoom = floorZoom;
      this.lastIntegerZoomTime = 0;
      this.lastZoom = zoom;
      this.lastFloorZoom = floorZoom;
      return true;
    }
    if (this.lastFloorZoom > floorZoom) {
      // Zoomed out across one or more integer zooms.
      this.lastIntegerZoom = floorZoom + 1;
      this.lastIntegerZoomTime = now;
    } else if (this.lastFloorZoom < floorZoom) {
      // Zoomed in across one or more integer zooms.
      this.lastIntegerZoom = floorZoom;
      this.lastIntegerZoomTime = now;
    }
    if (zoom === this.lastZoom) {
      return false;
    }
    this.lastZoom = zoom;
    this.lastFloorZoom = floorZoom;
    return true;
  }
}

/** How the two images of a cross-faded pattern are drawn at one zoom and time. */
export type PatternCrossfade = {
  /**
   * Whether the view came from a lower zoom: the "from" image is then the one evaluated at the
   * integer zoom below the "to" image's, drawn at twice its size. Otherwise it is the one at the
   * integer zoom above, drawn at half its size.
   */
  zoomIn: boolean;
  /** The size of the "from" image relative to its size at the "to" image's zoom: 2 or 0.5. */
  fromScale: number;
  /** The size of the "to" image: always 1. */
  toScale: number;
  /** The share of the "to" image in the mix, 0 to 1. */
  t: number;
  /** How far the fade in time has come, 0 to 1; 1 when it is over. */
  timeFactor: number;
};

/**
 * The share of the fade duration passed since the view last crossed an integer zoom, 0 to 1. A
 * duration of 0 ends the fade at once.
 */
export function getPatternFadeTimeFactor(
  history: PatternZoomHistory,
  now: number,
  duration: number
): number {
  if (!(duration > 0)) {
    return 1;
  }
  return Math.min(Math.max((now - history.lastIntegerZoomTime) / duration, 0), 1);
}

/**
 * The cross-fade at `zoom` and time `now`, given the view's zoom history, which must already hold
 * `zoom`. Going up from the last integer zoom crossed, the "to" image's share is the zoom's
 * fraction, raised toward 1 by the time factor; going down, it is one minus the fraction, raised
 * the same way. At an integer zoom reached from above, or at rest after the fade, only the "to"
 * image shows.
 */
export function getPatternCrossfade(
  zoom: number,
  history: PatternZoomHistory,
  now: number,
  duration: number = DEFAULT_PATTERN_FADE_DURATION
): PatternCrossfade {
  const fraction = zoom - Math.floor(zoom);
  const timeFactor = getPatternFadeTimeFactor(history, now, duration);
  return zoom > history.lastIntegerZoom
    ? {zoomIn: true, fromScale: 2, toScale: 1, t: fraction + (1 - fraction) * timeFactor, timeFactor}
    : {
        zoomIn: false,
        fromScale: 0.5,
        toScale: 1,
        t: 1 - (1 - timeFactor) * fraction,
        timeFactor
      };
}

/**
 * The other pattern that a layer mixes with its own one at a zoom: its scale, and the share of the own
 * one. The own pattern is that of the integer zoom `layerZoom`. It fades in from that of the zoom that
 * the view came from. After the view crosses an integer zoom, a tile can wait some frames for the layer
 * of the new zoom. Until then, the own pattern fades out to the new one, at the size of the old zoom,
 * as the layer itself. After a larger step, the pattern of the next zoom draws at the scale of the new
 * one.
 *
 * A scale above 1 is that of the pattern of the zoom below, and a scale below 1 of the zoom above.
 */
export function getLayerFade(
  zoom: number,
  layerZoom: number,
  {zoomIn, fromScale, t}: Pick<PatternCrossfade, 'zoomIn' | 'fromScale' | 't'>
): {fromScale: number; share: number} {
  const step = Math.floor(zoom) - layerZoom;
  return step === 0
    ? {fromScale, share: t}
    : {fromScale: 2 ** -step, share: Math.abs(step) === 1 && zoomIn === step > 0 ? 1 - t : 0};
}

/**
 * Whether the next frame of a cross-fade can differ at the same zoom. At an integer zoom, only the "to"
 * image shows from the start.
 */
export function isFadeRunning({t, timeFactor}: Pick<PatternCrossfade, 't' | 'timeFactor'>): boolean {
  return t < 1 && timeFactor < 1;
}

/** The zoom histories of each deck, per view. */
const zoomHistories = new WeakMap<object, Map<string, PatternZoomHistory>>();

/**
 * The zoom history of view `viewId` among the views drawn with `owner` (a deck's layer context),
 * made on first use.
 */
export function getPatternZoomHistory(owner: object, viewId: string): PatternZoomHistory {
  let byView = zoomHistories.get(owner);
  if (!byView) {
    byView = new Map();
    zoomHistories.set(owner, byView);
  }
  let history = byView.get(viewId);
  if (!history) {
    history = new PatternZoomHistory();
    byView.set(viewId, history);
  }
  return history;
}

/**
 * The cross-fade of the view that a layer draws in, at time `now`, and the zoom of this view. It
 * records the zoom in the history of the view. `options` are those of the `draw` of the layer.
 *
 * deck.gl draws the texture of a terrain in a viewport with the id of the view, and another zoom. This
 * is not a zoom of the view: two zooms in each frame would start the fade again and again. The textures
 * of a style's `terrain` show the view at one zoom, also when they draw in different frames.
 */
export function getViewCrossfade(
  layer: Layer,
  options: Parameters<typeof getCoverZoom>[1],
  now: number,
  duration?: number
): PatternCrossfade & {zoom: number} {
  const {context} = layer;
  const {layerManager, viewport} = context;
  const view = layerManager.getViewports().find(({id}) => id === viewport.id) ?? viewport;
  const zoom = getCoverZoom(layer, options) ?? getStyleZoom(view);
  const history = getPatternZoomHistory(context, view.id);
  history.update(zoom, now);
  return {zoom, ...getPatternCrossfade(zoom, history, now, duration)};
}
