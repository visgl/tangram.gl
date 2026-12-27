// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * The work of a frame: the sublayers of one tile or one label layer of all tiles, made again for a
 * zoom step, or the sublayers of one new tile, which take several times longer.
 */
export type ZoomStepWork = 'tile' | 'label' | 'newTile';

/** The options of a `ZoomStepBudget`. */
export type ZoomStepBudgetOptions = {
  /** The main-thread time, in milliseconds, that the work of one frame may take. */
  targetMs?: number;
  /** The clock, in milliseconds. */
  now?: () => number;
  /** Calls `end` after the frame's updates and draws: by default when the current task ends. */
  afterFrame?: (end: () => void) => void;
};

/**
 * The default of `targetMs`. The other updates and the draw of a frame come on top, and some tiles
 * take much longer than others, so this is far below a long task of 50 ms.
 */
const TARGET_WORK_MS = 8;

/** The assumed time of each kind of work, in milliseconds, until a frame was measured. */
const INITIAL_COST_MS = 2;

/** The least cost of a kind of work, so that a zoom step of many tiles never counts as free. */
const MIN_COST_MS = 0.05;

/** The largest change of a cost by one frame, so that one slow frame does not stop the work. */
const MAX_COST_RATIO = 4;

/**
 * Shares the main-thread time of a frame between the parts of a zoom step. A style's paint and
 * filters change at each style zoom step, and the layers then make the sublayers of every shown
 * tile and every label layer again. In one frame, this is a long task on a slow computer. The
 * layers ask here before they do a part of it, and leave the rest for the next frames.
 *
 * The time of each kind of work comes from the frames before, less the time of frames without such
 * work. On a fast computer, a zoom step takes one or two frames.
 */
export class ZoomStepBudget {
  private readonly targetMs: number;
  private readonly now: () => number;
  private readonly afterFrame: (end: () => void) => void;
  private readonly costs: Record<ZoomStepWork, number> = {
    tile: INITIAL_COST_MS,
    label: INITIAL_COST_MS,
    newTile: INITIAL_COST_MS
  };
  /** The time of a frame without such work. */
  private baseline = 0;
  /** The current frame, or null between frames. */
  private frame: {
    start: number;
    planned: number;
    kinds: Set<ZoomStepWork>;
  } | null = null;
  private readonly endCallbacks = new Set<() => void>();

  constructor(options: ZoomStepBudgetOptions = {}) {
    this.targetMs = options.targetMs ?? TARGET_WORK_MS;
    this.now = options.now ?? (() => performance.now());
    this.afterFrame = options.afterFrame ?? (end => void Promise.resolve().then(end));
  }

  /** Starts to measure a frame, unless one runs. */
  begin(): void {
    if (!this.frame) {
      this.frame = {start: this.now(), planned: 0, kinds: new Set()};
      this.afterFrame(() => this.end());
    }
  }

  /** Counts work that cannot wait. */
  charge(kind: ZoomStepWork): void {
    this.begin();
    const frame = this.frame!;
    frame.planned += this.costs[kind];
    frame.kinds.add(kind);
  }

  /** Whether this frame has time for the work, which then counts. One part of a frame always has. */
  take(kind: ZoomStepWork): boolean {
    this.begin();
    if (this.frame!.planned > 0 && this.frame!.planned + this.costs[kind] > this.targetMs) {
      return false;
    }
    this.charge(kind);
    return true;
  }

  /** Calls `callback` once, when the current frame ends: to ask for the frame of the work left. */
  onFrameEnd(callback: () => void): void {
    this.begin();
    this.endCallbacks.add(callback);
  }

  private end(): void {
    const {start, planned, kinds} = this.frame!;
    this.frame = null;
    const time = this.now() - start;
    if (planned === 0) {
      this.baseline += (time - this.baseline) / 4;
    } else {
      const measured = Math.max(time - this.baseline, 0) / planned;
      const ratio = Math.min(Math.max(measured, 1 / MAX_COST_RATIO), MAX_COST_RATIO);
      // A higher cost counts at once for one half, and a lower one for one eighth: the tiles of a
      // frame can take much less time than those of the next. A whole frame, draw included, below
      // the target is a sign of a fast computer, which then soon does a zoom step in one frame.
      const weight = ratio > 1 || time < this.targetMs ? 1 / 2 : 1 / 8;
      // New tiles take most of the time of their frame, which says little about the other work.
      for (const kind of kinds.has('newTile') ? (['newTile'] as const) : kinds) {
        this.costs[kind] = Math.max(this.costs[kind] * (1 + (ratio - 1) * weight), MIN_COST_MS);
      }
    }
    const callbacks = [...this.endCallbacks];
    this.endCallbacks.clear();
    for (const callback of callbacks) {
      callback();
    }
  }
}

const budgets = new WeakMap<object, ZoomStepBudget>();

/** The budget that all layers of a deck share. `owner` is the context that deck.gl gives them. */
export function getZoomStepBudget(owner: object): ZoomStepBudget {
  let budget = budgets.get(owner);
  if (!budget) {
    budget = new ZoomStepBudget();
    budgets.set(owner, budget);
  }
  return budget;
}
