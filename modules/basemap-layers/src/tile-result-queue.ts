// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {TileIndex} from './tile-center-priority';

/** A tile of a tileset, as `TileResultQueue` reads it: its id, index and whether it loads. */
export type TileResultQueueTile = {id: string; index: TileIndex; isLoading: boolean};

/** The options of a `TileResultQueue`. */
export type TileResultQueueOptions = {
  /** The priority of a tile, read at each step: the lowest is handed over first. */
  getPriority: (index: TileIndex) => number;
  /** The tiles that a view of the tileset selects or shows now. */
  getVisibleTiles: () => Iterable<TileResultQueueTile>;
  /**
   * The longest time, in milliseconds, that the results wait for a nearer tile that still loads,
   * counted from the first result after the queue was empty.
   */
  maxHoldMs?: number;
  /** Calls `step` at the next step: by default the next animation frame. */
  requestStep?: (step: () => void) => void;
  /** The clock, in milliseconds. */
  now?: () => number;
};

type Entry = {
  id: string;
  index: TileIndex;
  signal?: AbortSignal | null;
  resolve: (handOver: boolean) => void;
};

/**
 * A view load: the loads of the tiles that one tile selection of the views needs. It starts at the
 * first step with a waiting result when no view load runs. It ends at a step that finds no waiting
 * result and no visible tile that still loads. A new view load replaces it when the views select a
 * tile that loads and is not one of its tiles (a view change), or when a result comes again for a
 * tile whose result it already handed over or dropped (a reload).
 */
type ViewLoad = {
  /** The ids of the tiles of the view load: the visible tiles that load, and the waiting results. */
  tiles: Set<string>;
  /** The ids of the tiles whose results the view load handed over or dropped. */
  done: Set<string>;
  /** Whether a step of the view load handed results over to be drawn: only the first may go alone. */
  handedOver: boolean;
};

/**
 * The time, in milliseconds, that the results of a burst of tile loads wait for a nearer tile.
 * On a slow device, the first tiles drawn take seconds of main-thread work, and the center tile
 * is often ready a few hundred milliseconds after the others.
 */
export const MAX_CENTER_HOLD_MS = 500;

/**
 * The time, in milliseconds, that a frame with new tiles may take. A longer frame is a long task,
 * and a moving map stutters.
 */
const TARGET_FRAME_MS = 50;

/**
 * The time per tile, in milliseconds, that shows a slow device. Most of it is then a fixed cost of
 * the frame, so that all tiles in one frame draw much earlier than one tile per frame.
 */
const SLOW_TILE_MS = 100;

/**
 * The longest time, in milliseconds, that results wait for a nearer tile on a slow device (see
 * `SLOW_TILE_MS`). There, the frame of the other tiles takes seconds, and a nearer tile that ends
 * just after the hold draws only after that frame.
 */
const MAX_SLOW_CENTER_HOLD_MS = 2000;

/** The time, in milliseconds, after which a step runs in a hidden page: it gets no animation frame. */
const HIDDEN_FRAME_FALLBACK_MS = 100;

/**
 * The same time in a visible page. On a slow GPU the next animation frame can come a second later,
 * and a step before it would add its results to the frame of the step before.
 */
const VISIBLE_FRAME_FALLBACK_MS = 2000;

/**
 * Calls `step` in a task after the next animation frame, or after a fallback time when no frame
 * comes. After a long task the browser runs the animation frame before the tasks that wait, such as
 * the worker replies that came during the long task. In a later task, the step also gets the
 * results of those replies, and they go to the tileset in the same frame. Where there are no
 * animation frames (in Node), it calls `step` after the pending tasks.
 */
function requestFrameStep(step: () => void): void {
  if (typeof requestAnimationFrame !== 'function') {
    setTimeout(step, 0);
    return;
  }
  let called = false;
  const once = () => {
    if (!called) {
      called = true;
      clearTimeout(timer);
      setTimeout(step, 0);
    }
  };
  const isVisible = typeof document !== 'undefined' && document.visibilityState === 'visible';
  const timer = setTimeout(once, isVisible ? VISIBLE_FRAME_FALLBACK_MS : HIDDEN_FRAME_FALLBACK_MS);
  requestAnimationFrame(once);
}

/**
 * Hands the loaded content of tiles to their tileset from the view center outward. When a tile
 * has loaded, the layer builds the geometry of its sublayers on the main thread in the next frame,
 * which on a slow device takes seconds; tiles handed over in the same frame are built in the same
 * task and draw together. The results of tiles that end at about the same time wait here, and
 * each step (one per animation frame) hands them over:
 *
 * - While a tile that a view shows still loads and is nearer the view center than every waiting
 *   result, the results wait for it, for at most `maxHoldMs` after the first result of a burst. On
 *   a slow device they wait for as long as one tile takes to draw, if that is longer (see
 *   `MAX_SLOW_CENTER_HOLD_MS`).
 * - The first step of a view load (see `ViewLoad`) that hands results over hands over the nearest
 *   result alone when no nearer visible tile still loads: the center tile draws one frame before
 *   the others.
 * - Every other step hands over the nearest results that fit in one frame of `TARGET_FRAME_MS`,
 *   from the time that the tiles of the step before took. On a slow device (`SLOW_TILE_MS`) each
 *   frame that builds tiles has a fixed cost of seconds, so all waiting results go together, also
 *   those that come during a long frame. When the hold ends while a nearer tile still loads, the
 *   waiting results go in the same way: the nearer tile can then no longer draw first, and a frame
 *   alone for it would only add a frame.
 * - A result whose tile was cancelled is dropped, and one that no view shows is handed over at
 *   once: it builds nothing.
 *
 * The priorities are those of the request order (see `TileCenterPriority`).
 */
export class TileResultQueue {
  private readonly entries: Entry[] = [];
  private readonly getPriority: (index: TileIndex) => number;
  private readonly getVisibleTiles: () => Iterable<TileResultQueueTile>;
  private readonly maxHoldMs: number;
  private readonly requestStep: (step: () => void) => void;
  private readonly now: () => number;
  /** The time of the first result after the queue was empty, or null while it is empty. */
  private burstStart: number | null = null;
  private stepRequested = false;
  /** The results that the step before handed over, when this step follows in the next frame. */
  private lastHandOver: {time: number; count: number} | null = null;
  /** The number of results that one step hands over: all of them until a step was measured. */
  private stepSize = Number.POSITIVE_INFINITY;
  /** The time per tile, in milliseconds, of the last step that was measured. */
  private tileTime = 0;
  /** The current view load, or null when none runs. */
  private viewLoad: ViewLoad | null = null;

  constructor(options: TileResultQueueOptions) {
    this.getPriority = options.getPriority;
    this.getVisibleTiles = options.getVisibleTiles;
    this.maxHoldMs = options.maxHoldMs ?? MAX_CENTER_HOLD_MS;
    this.requestStep = options.requestStep ?? requestFrameStep;
    this.now = options.now ?? (() => performance.now());
  }

  /** The number of results that wait. */
  get size(): number {
    return this.entries.length;
  }

  /**
   * Resolves when the loaded content of a tile may go to its tileset: true to hand it over, false
   * when the tile was cancelled while it waited and its content is dropped.
   */
  wait(tile: {id: string; index: TileIndex; signal?: AbortSignal | null}): Promise<boolean> {
    if (tile.signal?.aborted) {
      return Promise.resolve(false);
    }
    return new Promise(resolve => {
      this.burstStart ??= this.now();
      this.entries.push({id: tile.id, index: tile.index, signal: tile.signal, resolve});
      this.scheduleStep();
    });
  }

  /** Hands over the results that are due now. Runs once per step while results wait. */
  step(): void {
    this.stepRequested = false;
    this.measureLastHandOver();
    const visible = new Map<string, TileResultQueueTile>();
    for (const tile of this.getVisibleTiles()) {
      visible.set(tile.id, tile);
    }
    const loading = new Set<string>();
    for (const tile of visible.values()) {
      if (tile.isLoading) {
        loading.add(tile.id);
      }
    }
    this.updateViewLoad(loading);

    // Cancelled results are dropped, and those that no view shows build nothing: hand them over.
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const entry = this.entries[i];
      if (entry.signal?.aborted) {
        this.entries.splice(i, 1);
        this.viewLoad?.done.add(entry.id);
        entry.resolve(false);
      } else if (!visible.has(entry.id)) {
        this.entries.splice(i, 1);
        this.viewLoad?.done.add(entry.id);
        entry.resolve(true);
      }
    }
    if (this.entries.length === 0) {
      this.burstStart = null;
      if (loading.size === 0) {
        this.viewLoad = null;
      }
      return;
    }

    let nearest = this.entries[0];
    let lowest = this.getPriority(nearest.index);
    for (const entry of this.entries.slice(1)) {
      const priority = this.getPriority(entry.index);
      if (priority < lowest) {
        nearest = entry;
        lowest = priority;
      }
    }

    const waiting = new Set(this.entries.map(entry => entry.id));
    const nearerLoads = [...visible.values()].some(
      tile => tile.isLoading && !waiting.has(tile.id) && this.getPriority(tile.index) < lowest
    );
    if (nearerLoads && this.now() - (this.burstStart ?? 0) < this.getHoldTime()) {
      // A nearer tile still loads: wait for it.
      this.scheduleStep();
      return;
    }

    const viewLoad = this.viewLoad!;
    let handOver: Entry[];
    if (!nearerLoads && !viewLoad.handedOver) {
      // The nearest tile of the view load comes first: it goes alone, the others at the next step.
      handOver = [nearest];
    } else {
      handOver = this.getNearestEntries(this.stepSize);
    }
    viewLoad.handedOver = true;
    this.entries.splice(0, this.entries.length, ...this.entries.filter(entry => !handOver.includes(entry)));
    for (const entry of handOver) {
      viewLoad.done.add(entry.id);
      entry.resolve(true);
    }
    if (this.entries.length === 0) {
      this.burstStart = null;
      // The tiles just handed over still load until their tileset takes the content.
      if (![...loading].some(tileId => !viewLoad.done.has(tileId))) {
        this.viewLoad = null;
        return;
      }
    }
    // The next step measures the frame of these results. It also runs when no result waits but a
    // visible tile still loads: the results that come during that frame then go in a measured count.
    this.lastHandOver = {time: this.now(), count: handOver.length};
    this.scheduleStep();
  }

  /** Sets how many results a step hands over, from the time that the last ones took to draw. */
  private measureLastHandOver(): void {
    if (this.lastHandOver) {
      const {time, count} = this.lastHandOver;
      this.tileTime = (this.now() - time) / count;
      this.stepSize =
        this.tileTime > SLOW_TILE_MS
          ? Number.POSITIVE_INFINITY
          : Math.max(1, Math.floor(TARGET_FRAME_MS / this.tileTime));
      this.lastHandOver = null;
    }
  }

  /** How long the results wait for a nearer tile that still loads. */
  private getHoldTime(): number {
    return this.tileTime > SLOW_TILE_MS
      ? Math.max(this.maxHoldMs, Math.min(this.tileTime, MAX_SLOW_CENTER_HOLD_MS))
      : this.maxHoldMs;
  }

  private getNearestEntries(count: number): Entry[] {
    if (count >= this.entries.length) {
      return [...this.entries];
    }
    return this.entries
      .map(entry => ({entry, priority: this.getPriority(entry.index)}))
      .sort((a, b) => a.priority - b.priority)
      .slice(0, count)
      .map(({entry}) => entry);
  }

  /**
   * Starts a view load at the first step with waiting results, and replaces the current one when
   * the views select a new tile that loads or a result comes again for a tile that it handed over.
   */
  private updateViewLoad(loading: Set<string>): void {
    const {viewLoad} = this;
    if (
      viewLoad &&
      ([...loading].some(tileId => !viewLoad.tiles.has(tileId)) ||
        this.entries.some(entry => viewLoad.done.has(entry.id)))
    ) {
      this.viewLoad = null;
    }
    if (!this.viewLoad && this.entries.length > 0) {
      this.viewLoad = {
        tiles: new Set([...loading, ...this.entries.map(entry => entry.id)]),
        done: new Set(),
        handedOver: false
      };
    }
  }

  private scheduleStep(): void {
    if (!this.stepRequested) {
      this.stepRequested = true;
      this.requestStep(() => this.step());
    }
  }
}
