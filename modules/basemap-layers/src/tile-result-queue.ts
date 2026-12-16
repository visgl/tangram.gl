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
  /** Whether the entry was in the queue at an earlier step that handed results over. */
  passed: boolean;
};

/**
 * The time, in milliseconds, that the results of a burst of tile loads wait for a nearer tile.
 * On a slow device, the first tiles drawn take seconds of main-thread work, and the center tile
 * is often ready a few hundred milliseconds after the others.
 */
export const MAX_CENTER_HOLD_MS = 500;

/** The time, in milliseconds, after which a step runs when no animation frame comes. */
const FRAME_FALLBACK_MS = 100;

/**
 * Calls `step` at the next animation frame, or after `FRAME_FALLBACK_MS` in a hidden page. Where
 * there are no animation frames (in Node), it calls `step` after the pending tasks.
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
      step();
    }
  };
  const timer = setTimeout(once, FRAME_FALLBACK_MS);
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
 *   result, the results wait for it, for at most `maxHoldMs` after the first result of a burst.
 * - A step hands over the nearest result alone, and with it the results that an earlier step
 *   passed over. So the nearest tile draws one frame before the others, and no result waits for
 *   more than one step after the hold.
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
      this.entries.push({id: tile.id, index: tile.index, signal: tile.signal, resolve, passed: false});
      this.scheduleStep();
    });
  }

  /** Hands over the results that are due now. Runs once per step while results wait. */
  step(): void {
    this.stepRequested = false;
    const visible = new Map<string, TileResultQueueTile>();
    for (const tile of this.getVisibleTiles()) {
      visible.set(tile.id, tile);
    }
    // Cancelled results are dropped, and those that no view shows build nothing: hand them over.
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const entry = this.entries[i];
      if (entry.signal?.aborted) {
        this.entries.splice(i, 1);
        entry.resolve(false);
      } else if (!visible.has(entry.id)) {
        this.entries.splice(i, 1);
        entry.resolve(true);
      }
    }
    if (this.entries.length === 0) {
      this.burstStart = null;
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

    if (this.now() - (this.burstStart ?? 0) < this.maxHoldMs) {
      const waiting = new Set(this.entries.map(entry => entry.id));
      for (const tile of visible.values()) {
        if (tile.isLoading && !waiting.has(tile.id) && this.getPriority(tile.index) < lowest) {
          // A nearer tile still loads: wait for it.
          this.scheduleStep();
          return;
        }
      }
    }

    const handOver = this.entries.filter(entry => entry === nearest || entry.passed);
    for (const entry of this.entries) {
      entry.passed = true;
    }
    this.entries.splice(0, this.entries.length, ...this.entries.filter(entry => !handOver.includes(entry)));
    for (const entry of handOver) {
      entry.resolve(true);
    }
    if (this.entries.length > 0) {
      this.scheduleStep();
    } else {
      this.burstStart = null;
    }
  }

  private scheduleStep(): void {
    if (!this.stepRequested) {
      this.stepRequested = true;
      this.requestStep(() => this.step());
    }
  }
}
