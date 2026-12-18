// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// Counts the work that deck.gl, luma.gl and the basemap do, by method calls. It counts only: it
// keeps no timings and no per-call records. The work-count browser test uses it to find work that
// a change adds, for example layers or attributes that update in a frame where nothing changed.
//
// It wraps deck.gl internal methods. A deck.gl or luma.gl upgrade can rename them. Then
// `findMissingMethods` returns the names, and the node test of this file fails.

/** A class whose prototype has the methods to wrap. */
type Wrappable = {prototype: object};

/** The classes to wrap. Pass them from the same imports that the layers use. */
export type WorkCounterClasses = {
  /** `Layer` from `@deck.gl/core`. */
  Layer: Wrappable;
  /** `AttributeManager` from `@deck.gl/core`. */
  AttributeManager: Wrappable;
  /** `Model` from `@luma.gl/engine`. */
  Model: Wrappable;
  /** `MapPathBatches` of the basemap. */
  MapPathBatches: Wrappable;
};

/** The methods that the counter wraps, for each class. */
export const WORK_COUNTER_METHODS: {[Name in keyof WorkCounterClasses]: string[]} = {
  Layer: ['_initialize', '_update', '_finalize'],
  AttributeManager: ['_updateAttribute'],
  Model: ['draw'],
  MapPathBatches: ['collect']
};

/** The calls that the counter counted since the last reset. */
export type MethodCounts = {
  /** Calls to `Layer._initialize`: new layers. */
  layersInitialized: number;
  /**
   * Calls to `Layer._update` that updated the layer state: deck.gl's `Layer updates` stat went up
   * in the call. deck.gl resets that stat, so the counter reads it around each call.
   */
  layersUpdated: number;
  /** Calls to `Layer._finalize`: removed layers. */
  layersFinalized: number;
  /** Calls to `AttributeManager._updateAttribute`. */
  attributeUpdates: number;
  /** The sum of the instance counts of the attribute updates. */
  attributeInstances: number;
  /** Calls to `Model.draw`. */
  draws: number;
  /** Calls to `MapPathBatches.collect` that computed new path groups. */
  pathGroupMisses: number;
};

/** A counter of method calls. */
export type WorkCounter = {
  /** The counts since the last reset. Read them, do not change them. */
  readonly counts: MethodCounts;
  /** Sets all counts to 0. */
  reset: () => void;
  /** Puts back the original methods. */
  restore: () => void;
};

/** Returns `Class.prototype.method` for each method in `WORK_COUNTER_METHODS` that is not a function. */
export function findMissingMethods(classes: WorkCounterClasses): string[] {
  const missing: string[] = [];
  for (const [name, methods] of Object.entries(WORK_COUNTER_METHODS)) {
    const prototype = classes[name as keyof WorkCounterClasses]?.prototype as Record<string, unknown>;
    for (const method of methods) {
      if (typeof prototype?.[method] !== 'function') {
        missing.push(`${name}.prototype.${method}`);
      }
    }
  }
  return missing;
}

/**
 * Replaces `target[method]` with a function that calls `before`, the original method and then
 * `onCall`. `onCall` gets the return value of `before`. Returns a function that puts back the
 * original method.
 */
export function wrapMethod<Before = undefined>(
  target: object,
  method: string,
  onCall: (self: unknown, args: unknown[], result: unknown, before: Before) => void,
  before?: (self: unknown) => Before
): () => void {
  const record = target as Record<string, unknown>;
  const original = record[method];
  if (typeof original !== 'function') {
    throw new Error(`wrapMethod: ${method} is not a function`);
  }
  const wrapped = function (this: unknown, ...args: unknown[]) {
    const state = before?.(this) as Before;
    const result = original.apply(this, args);
    onCall(this, args, result, state);
    return result;
  };
  Object.defineProperty(wrapped, 'name', {value: original.name});
  record[method] = wrapped;
  return () => {
    record[method] = original;
  };
}

/** deck.gl's `Layer updates` stat of the context of `layer`. */
function layerUpdates(layer: unknown): number {
  const stats = (layer as {context?: {stats?: {get: (name: string) => {count: number}}}})?.context
    ?.stats;
  return stats?.get('Layer updates').count ?? 0;
}

function zeroCounts(): MethodCounts {
  return {
    layersInitialized: 0,
    layersUpdated: 0,
    layersFinalized: 0,
    attributeUpdates: 0,
    attributeInstances: 0,
    draws: 0,
    pathGroupMisses: 0
  };
}

/** Wraps the methods of `WORK_COUNTER_METHODS` and counts their calls. */
export function createWorkCounter(classes: WorkCounterClasses): WorkCounter {
  const missing = findMissingMethods(classes);
  if (missing.length) {
    throw new Error(`createWorkCounter: missing methods ${missing.join(', ')}`);
  }
  const counts = zeroCounts();
  // `collect` returns the same array when it keeps the groups of the last call.
  const lastGroups = new WeakMap<object, unknown>();
  const restores = [
    wrapMethod(classes.Layer.prototype, '_initialize', () => counts.layersInitialized++),
    wrapMethod(
      classes.Layer.prototype,
      '_update',
      (self, _args, _result, before: number) => {
        if (layerUpdates(self) > before) {
          counts.layersUpdated++;
        }
      },
      layerUpdates
    ),
    wrapMethod(classes.Layer.prototype, '_finalize', () => counts.layersFinalized++),
    wrapMethod(classes.AttributeManager.prototype, '_updateAttribute', (_self, args) => {
      counts.attributeUpdates++;
      counts.attributeInstances += (args[0] as {numInstances?: number})?.numInstances ?? 0;
    }),
    wrapMethod(classes.Model.prototype, 'draw', () => counts.draws++),
    wrapMethod(classes.MapPathBatches.prototype, 'collect', (self, _args, result) => {
      if (lastGroups.get(self as object) !== result) {
        counts.pathGroupMisses++;
      }
      lastGroups.set(self as object, result);
    })
  ];
  return {
    counts,
    reset: () => Object.assign(counts, zeroCounts()),
    restore: () => {
      for (const restore of [...restores].reverse()) {
        restore();
      }
    }
  };
}
