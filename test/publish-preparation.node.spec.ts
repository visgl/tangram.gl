// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {resolve} from 'node:path';
import {describe, expect, test} from 'vitest';

const root = resolve(import.meta.dirname, '..');
const packageNames = ['tangram-renderer', 'tangram-layers', 'basemap-layers'];
const releaseVersion = JSON.parse(
  readFileSync(resolve(root, 'modules/tangram-renderer/package.json'), 'utf8')
).version;

describe('npm publication preparation', () => {
  test.each(packageNames)('%s has a public package identity', packageName => {
    const manifest = JSON.parse(readFileSync(resolve(root, `modules/${packageName}/package.json`), 'utf8'));
    expect(manifest.name).toBe(`@tangram.gl/${packageName}`);
    expect(manifest.version).toBe(releaseVersion);
    expect(manifest.private ?? false).toBe(false);
    expect(manifest.publishConfig.access).toBe('public');
    expect(manifest.scripts.prepack).toBe('yarn build');
  });

  test('release preflight accepts the release version and rejects malformed versions', () => {
    const incorrectVersion = releaseVersion === '0.0.0' ? '0.0.1' : '0.0.0';
    for (const [version, error] of [
      [releaseVersion, null],
      [incorrectVersion, 'does not match the release'],
      ['not-a-version', 'exact npm version']
    ]) {
      const result = spawnSync(process.execPath, ['scripts/check-publish-ready.mjs'], {
        cwd: root,
        env: {...process.env, RELEASE_VERSION: version},
        encoding: 'utf8'
      });
      if (error) {
        expect(result.status).not.toBe(0);
        expect(result.stderr).toContain(error);
      } else {
        expect(result.status, result.stderr).toBe(0);
      }
    }
  });

  test('coverage resolves the renamed layer entry points to authored source', async () => {
    const {default: configPromise} = await import('../vitest.config.js');
    const config = await configPromise;
    const aliases = config.resolve?.alias;
    expect(Array.isArray(aliases)).toBe(true);
    if (!Array.isArray(aliases)) throw new Error('Expected ordered Vitest aliases');
    for (const specifier of [
      '@tangram.gl/tangram-layers',
      '@tangram.gl/tangram-layers/experimental/terrain',
      '@tangram.gl/tangram-layers/experimental/webxr'
    ]) {
      const alias = aliases.find(entry => entry.find instanceof RegExp && entry.find.test(specifier));
      expect(alias?.replacement).toContain('/modules/tangram-layers/src/');
    }
  });
});
