// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {afterEach, expect, test, vi} from 'vitest';
import {CLUSTER_REDUCERS, type ClusterOperator} from '../src/geojson-cluster';
import {compileSourceExpression} from '../src/style-expression';

// The worker of GeoJSON sources has no expression engine. Its operators must give the values of the
// expressions `[operator, ["accumulated"], ["get", key]]`, which MapLibre GL JS evaluates there.

/** Values of each type that a `map` expression can give. */
const VALUES = [
  0,
  1,
  -2.5,
  1e21,
  Infinity,
  -Infinity,
  '',
  '1',
  'text',
  true,
  false,
  null,
  [1, 'a', null],
  {nested: {value: 1}}
];

afterEach(() => vi.restoreAllMocks());

test.each(Object.keys(CLUSTER_REDUCERS) as ClusterOperator[])(
  '"%s" gives the value of its expression, for each pair of values',
  operator => {
    // An expression that fails warns, and gives null.
    vi.spyOn(console, 'warn').mockReturnValue(undefined);
    const evaluate = compileSourceExpression([operator, ['accumulated'], ['get', 'key']], 'reduce');
    // The main thread makes a text of each value for `concat`.
    const values = operator === 'concat' ? [null, '', 'a', '1'] : VALUES;
    for (const accumulated of values) {
      for (const value of values) {
        const expected = evaluate({properties: {key: value}}, accumulated);
        expect(
          CLUSTER_REDUCERS[operator](accumulated, value),
          `${JSON.stringify(accumulated)} ${operator} ${JSON.stringify(value)}`
        ).toEqual(expected);
      }
    }
  }
);
