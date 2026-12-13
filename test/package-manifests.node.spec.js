// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {readFile} from 'node:fs/promises';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {describe, expect, it} from 'vitest';

const repositoryDirectory = resolve(dirname(fileURLToPath(import.meta.url)), '..');

async function readPackageManifest(packageDirectory) {
  const manifestPath = resolve(repositoryDirectory, packageDirectory, 'package.json');
  return JSON.parse(await readFile(manifestPath, 'utf8'));
}

describe('workspace package manifests', () => {
  it('defines public renderer and layer entrypoints', async () => {
    const renderer = await readPackageManifest('modules/tangram-renderer');
    const layers = await readPackageManifest('modules/tangram-layers');

    expect(renderer.name).toBe('@tangram.gl/tangram-renderer');
    expect(renderer.private ?? false).toBe(false);
    expect(renderer.types).toBe('dist/types/index.d.ts');
    expect(renderer.exports['.'].types).toBe('./dist/types/index.d.ts');
    expect(renderer.exports['.'].import).toBe('./dist/index.js');
    expect(layers.name).toBe('@tangram.gl/tangram-layers');
    expect(layers.private ?? false).toBe(false);
    expect(layers.exports['.'].import).toBe('./dist/index.js');
    expect(layers.exports['./experimental/webxr'].import).toBe('./dist/experimental/webxr.js');
  });

  it('accepts the loaders.gl patch versions that deck.gl installs', async () => {
    // deck.gl asks for caret ranges of loaders.gl. An exact pin in a public package makes npm
    // install two loaders.gl versions, and their modules then do not match.
    for (const packageDirectory of [
      'modules/tangram-renderer',
      'modules/tangram-layers',
      'modules/basemap-layers'
    ]) {
      const manifest = await readPackageManifest(packageDirectory);
      for (const field of ['dependencies', 'peerDependencies']) {
        for (const [name, range] of Object.entries(manifest[field] ?? {})) {
          if (name.startsWith('@loaders.gl/')) {
            expect(range, `${manifest.name} ${field} ${name}`).toMatch(/^\^/);
          }
        }
      }
    }
  });
});
