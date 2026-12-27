// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {AttributeManager, Layer} from '@deck.gl/core';
import {Model} from '@luma.gl/engine';
import {describe, expect, test} from 'vitest';
import {MapPathBatches} from '../src/map-path-batches';
import {createWorkCounter, findMissingMethods, wrapMethod} from './work-counter';

class Counted {
  value = 0;
  add(amount: number): number {
    this.value += amount;
    return this.value;
  }
}

/** Stand-in classes with every method that the counter wraps. */
function fakeClasses() {
  const groups: unknown[] = [];
  class FakeLayer {
    updates = {count: 0};
    context = {stats: {get: (_name: string) => this.updates}};
    _initialize() {}
    _update(changed: boolean) {
      if (changed) this.updates.count++;
    }
    _finalize() {}
  }
  class FakeAttributeManager {
    _updateAttribute(_opts: {numInstances: number}) {}
  }
  class FakeModel {
    draw() {
      return true;
    }
  }
  class FakeBatches {
    collect(next: boolean) {
      if (next || !groups.length) groups.push([]);
      return groups[groups.length - 1];
    }
  }
  return {
    Layer: FakeLayer,
    AttributeManager: FakeAttributeManager,
    Model: FakeModel,
    MapPathBatches: FakeBatches
  };
}

describe('work counter', () => {
  test('the installed deck.gl, luma.gl and basemap have every wrapped method', () => {
    expect(findMissingMethods({Layer, AttributeManager, Model, MapPathBatches})).toEqual([]);
  });

  test('wrapMethod calls the original method, reports the call and restores the method', () => {
    const original = Counted.prototype.add;
    const calls: unknown[][] = [];
    const restore = wrapMethod(Counted.prototype, 'add', (self, args, result) =>
      calls.push([self instanceof Counted, args, result])
    );
    const counted = new Counted();
    expect(counted.add(2)).toBe(2);
    expect(counted.add(3)).toBe(5);
    expect(calls).toEqual([
      [true, [2], 2],
      [true, [3], 5]
    ]);
    expect(Counted.prototype.add.name).toBe('add');
    restore();
    expect(Counted.prototype.add).toBe(original);
  });

  test('wrapMethod gives the result of before to onCall', () => {
    const seen: unknown[] = [];
    const restore = wrapMethod(
      Counted.prototype,
      'add',
      (_self, _args, result, before: number) => seen.push([before, result]),
      self => (self as Counted).value
    );
    const counted = new Counted();
    counted.add(4);
    counted.add(1);
    restore();
    expect(seen).toEqual([
      [0, 4],
      [4, 5]
    ]);
  });

  test('wrapMethod refuses a missing method', () => {
    expect(() => wrapMethod(Counted.prototype, 'remove', () => {})).toThrow(
      'remove is not a function'
    );
  });

  test('counts each method, the attribute instances and the path group misses', () => {
    const classes = fakeClasses();
    const originals = Object.values(classes).map(cls =>
      Object.getOwnPropertyNames(cls.prototype).map(name => (cls.prototype as any)[name])
    );
    const counter = createWorkCounter(classes);
    const layer = new classes.Layer();
    layer._initialize();
    layer._update(true);
    layer._update(false);
    layer._finalize();
    const attributes = new classes.AttributeManager();
    attributes._updateAttribute({numInstances: 10});
    attributes._updateAttribute({numInstances: 5});
    new classes.Model().draw();
    const batches = new classes.MapPathBatches();
    // The first call and each call with new groups is a miss. A call that returns the last groups
    // is a hit.
    batches.collect(false);
    batches.collect(false);
    batches.collect(true);
    batches.collect(false);
    expect(counter.counts).toEqual({
      layersInitialized: 1,
      layersUpdated: 1,
      layersFinalized: 1,
      attributeUpdates: 2,
      attributeInstances: 15,
      draws: 1,
      pathGroupMisses: 2
    });
    counter.reset();
    expect(Object.values(counter.counts)).toEqual([0, 0, 0, 0, 0, 0, 0]);
    counter.restore();
    expect(
      Object.values(classes).map(cls =>
        Object.getOwnPropertyNames(cls.prototype).map(name => (cls.prototype as any)[name])
      )
    ).toEqual(originals);
    layer._initialize();
    expect(counter.counts.layersInitialized).toBe(0);
  });

  test('refuses classes without a wrapped method', () => {
    const classes = fakeClasses();
    expect(() => createWorkCounter({...classes, Model: class {}})).toThrow(
      'missing methods Model.prototype.draw'
    );
  });
});
