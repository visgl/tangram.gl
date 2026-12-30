// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {globSync} from 'node:fs';
import {describe, expect, test} from 'vitest';
import {divideTestFiles, FILE_SECONDS, getFileSeconds} from './test-shards.js';

const FILES = globSync(['test/**/*.browser.spec.{js,ts}', 'modules/**/test/**/*.browser.spec.{js,ts}'], {
  exclude: ['**/node_modules/**']
}).map(file => file.replaceAll('\\', '/'));

describe('the shards of the browser tests', () => {
  test.each([1, 3, 5, 8])('%i shards have each file one time', shardCount => {
    const shards = divideTestFiles(FILES, shardCount);
    expect(shards).toHaveLength(shardCount);
    expect(shards.flat().sort()).toEqual([...FILES].sort());
    // Each CI job divides the files for itself, and can find them in another order.
    expect(divideTestFiles([...FILES].reverse(), shardCount)).toEqual(shards);
  });

  test('the shards need about the same time', () => {
    const times = divideTestFiles(FILES, 5).map(files =>
      files.reduce((seconds, file) => seconds + getFileSeconds(file), 0)
    );
    expect(Math.max(...times) - Math.min(...times)).toBeLessThanOrEqual(20);
  });

  test('the table has only files that exist', () => {
    expect(Object.keys(FILE_SECONDS).filter(file => !FILES.includes(file))).toEqual([]);
  });
});
