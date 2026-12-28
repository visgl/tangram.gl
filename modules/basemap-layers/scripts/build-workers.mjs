// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {resolve} from 'node:path';
import esbuild from 'esbuild';
import {getOcularConfig} from '@vis.gl/dev-tools';

const packageDirectory = resolve(import.meta.dirname, '..');
const {aliases, bundle} = await getOcularConfig({root: resolve(packageDirectory, '../..'), aliasMode: 'src'});

/** Builds each worker as one script without imports, so that a bundler can copy or bundle it. */
await esbuild.build({
  absWorkingDir: packageDirectory,
  entryPoints: [
    'src/geojson-worker.ts',
    'src/geojson-task-worker.ts',
    'src/fill-task-worker.ts',
    'src/projected-fill-task-worker.ts',
    'src/tile-task-worker.ts'
  ],
  outdir: 'dist',
  bundle: true,
  format: 'iife',
  platform: 'browser',
  alias: aliases,
  target: bundle.target,
  // `@math.gl/tasks` tests for the Node.js variable `__filename`. webpack replaces
  // `typeof __filename` with "string" in an ES module package but keeps the variable, which no
  // browser has: the worker then fails, and the main thread does its work.
  define: {__filename: '""'},
  sourcemap: true,
  sourcesContent: false,
  logLevel: 'info'
});
