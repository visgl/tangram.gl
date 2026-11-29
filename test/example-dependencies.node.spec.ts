// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {existsSync, globSync, readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {transpileModule, ModuleKind} from 'typescript';
import {expect, test} from 'vitest';

/** Collect runtime package imports from the source graph, without generating dist. */
function collectPackageImports(entry: URL, visited = new Set<string>()): Set<string> {
  const imports = new Set<string>();
  if (visited.has(entry.href)) return imports;
  visited.add(entry.href);
  // Type-only imports disappear in transpilation and do not need browser mappings.
  const {outputText} = transpileModule(readFileSync(entry, 'utf8'), {
    fileName: entry.pathname,
    compilerOptions: {module: ModuleKind.ESNext}
  });
  for (const match of outputText.matchAll(/\bfrom\s+["']([^"']+)["']/g)) {
    const importName = match[1];
    if (!importName.startsWith('.')) {
      imports.add(importName);
      continue;
    }
    const candidates = [importName, importName.replace(/\.js$/, '.ts'), `${importName}.ts`, `${importName}/index.ts`];
    const dependency = candidates.map(path => new URL(path, entry)).find(path => existsSync(path));
    if (!dependency) throw new Error(`Unable to resolve ${importName} from ${entry.href}`);
    for (const packageImport of collectPackageImports(dependency, visited)) imports.add(packageImport);
  }
  return imports;
}

const packageImports = collectPackageImports(new URL('../modules/tangram-layers/src/index.ts', import.meta.url));
const webXRPackageImports = collectPackageImports(new URL('../modules/tangram-layers/src/experimental/webxr/index.ts', import.meta.url));
const rendererPackage = JSON.parse(readFileSync(new URL('../modules/tangram-renderer/package.json', import.meta.url), 'utf8'));
const mathVersion = rendererPackage.dependencies['@math.gl/core'];
const lumaVersion = rendererPackage.dependencies['@luma.gl/core'].replace(/^\^/, '');

test.each(globSync(['package.json', 'modules/*/package.json', 'examples/**/package.json', 'website/package.json'], {
  cwd: new URL('../', import.meta.url),
  exclude: ['**/node_modules/**']
}))('%s pins the matching deck.gl alpha.3 dependency stack', filename => {
  const manifest = JSON.parse(readFileSync(new URL(`../${filename}`, import.meta.url), 'utf8'));
  const versions = {
    '@deck.gl/': '10.0.0-alpha.3',
    '@deck.gl-community/': '10.0.0-alpha.3',
    '@luma.gl/': '10.0.0',
    '@loaders.gl/': '5.0.3',
    '@math.gl/': '5.0.5'
  };
  for (const section of ['dependencies', 'devDependencies', 'peerDependencies']) {
    for (const [name, version] of Object.entries(manifest[section] || {})) {
      for (const [scope, expected] of Object.entries(versions)) {
        if (!name.startsWith(scope)) continue;
        const expectedVersion = name === '@deck.gl-community/geo-layers' && section === 'devDependencies'
          ? `patch:@deck.gl-community/geo-layers@npm%3A${expected}#~/.yarn/patches/@deck.gl-community-geo-layers-npm-${expected}-a65504f588.patch`
          : expected;
        expect(version, `${filename}: ${section}.${name}`).toBe(expectedVersion);
      }
    }
  }
});

test('renderer, layer peers and WebXR use one luma release, including the lazy WebGPU adapter', () => {
  const layerPackage = JSON.parse(readFileSync(new URL('../modules/tangram-layers/package.json', import.meta.url), 'utf8'));
  const xrPackage = JSON.parse(readFileSync(new URL('../examples/webxr/package.json', import.meta.url), 'utf8'));
  expect(rendererPackage.dependencies['@luma.gl/shaders']).toBe(lumaVersion);
  for (const [name, version] of Object.entries(layerPackage.peerDependencies)) {
    if (name.startsWith('@luma.gl/')) expect(version).toBe(lumaVersion);
  }
  for (const [name, version] of Object.entries(xrPackage.dependencies)) {
    if (name.startsWith('@luma.gl/')) expect(version).toBe(lumaVersion);
  }
  const adapter = readFileSync(new URL('../examples/deck/app-runtime.js', import.meta.url), 'utf8');
  expect(adapter).toContain("from '@luma.gl/core/webgpu'");
});

test('deck.gl and the renderer resolve the same installed luma and math runtimes', () => {
  const rendererRequire = createRequire(new URL('../modules/tangram-renderer/package.json', import.meta.url));
  const deckRequire = createRequire(rendererRequire.resolve('@deck.gl/core'));
  expect(deckRequire.resolve('@luma.gl/core')).toBe(rendererRequire.resolve('@luma.gl/core'));
  expect(deckRequire.resolve('@math.gl/core/matrix')).toBe(rendererRequire.resolve('@math.gl/core/matrix'));
  const lumaRequire = createRequire(rendererRequire.resolve('@luma.gl/core'));
  const probeVersion = JSON.parse(readFileSync(new URL('../package.json', pathToFileURL(lumaRequire.resolve('probe.gl'))), 'utf8')).version;
  expect(probeVersion).toMatch(/^5\./);
});

test('classic playground and deck.gl resolve the same installed loaders core', () => {
  const classicPackage = JSON.parse(readFileSync(new URL('../examples/classic/package.json', import.meta.url), 'utf8'));
  const classicRequire = createRequire(new URL('../examples/classic/package.json', import.meta.url));
  const deckRequire = createRequire(classicRequire.resolve('@deck.gl/core'));
  expect(classicPackage.devDependencies['@loaders.gl/core']).toBe(rendererPackage.devDependencies['@loaders.gl/core']);
  expect(classicRequire.resolve('@loaders.gl/core')).toBe(deckRequire.resolve('@loaders.gl/core'));
});

test('renderer loaders use one pinned stable v5 release and layer math peers match the renderer', () => {
  const loadersVersions = Object.entries(rendererPackage.devDependencies)
    .filter(([name]) => name.startsWith('@loaders.gl/'))
    .map(([, version]) => version);
  expect(loadersVersions.length).toBeGreaterThan(0);
  for (const version of loadersVersions) expect(version).toMatch(/^5\.\d+\.\d+$/);
  expect(new Set(loadersVersions).size).toBe(1);
  expect(rendererPackage.dependencies['@math.gl/geospatial']).toBe(mathVersion);
  expect(rendererPackage.devDependencies['@math.gl/geospatial']).toBe(mathVersion);
  expect(rendererPackage.dependencies['@math.gl/geometry']).toBe(mathVersion);
  const layerPackage = JSON.parse(readFileSync(new URL('../modules/tangram-layers/package.json', import.meta.url), 'utf8'));
  const xrPackage = JSON.parse(readFileSync(new URL('../examples/webxr/package.json', import.meta.url), 'utf8'));
  expect(layerPackage.peerDependencies['@math.gl/core']).toBe(mathVersion);
  expect(xrPackage.dependencies['@math.gl/core']).toBe(mathVersion);
});

test('community geo-layers shares luma and loaders with deck.gl but keeps its own math.gl', () => {
  const deckRequire = createRequire(createRequire(new URL('../modules/basemap-layers/package.json', import.meta.url))
    .resolve('@deck.gl/core'));
  const basemapRequire = createRequire(new URL('../modules/basemap-layers/package.json', import.meta.url));
  const communityRequire = createRequire(basemapRequire.resolve('@deck.gl-community/geo-layers'));
  for (const entry of ['@luma.gl/shaders', '@loaders.gl/tiles/mvt', '@loaders.gl/raster']) {
    expect(communityRequire.resolve(entry)).toBe(deckRequire.resolve(entry));
  }
  // The community alpha.3 release still imports math.gl beta root entry points, which math.gl 5.0 removed.
  const communityMath = JSON.parse(readFileSync(new URL('../package.json',
    pathToFileURL(communityRequire.resolve('@math.gl/core'))), 'utf8'));
  expect(communityMath.version).toMatch(/^5\.0\.0-beta\./);
});

test('installed workspace dependencies cover the layer and optional WebXR source graphs', () => {
  const deckPackage = JSON.parse(readFileSync(new URL('../examples/deck/package.json', import.meta.url), 'utf8'));
  const xrPackage = JSON.parse(readFileSync(new URL('../examples/webxr/package.json', import.meta.url), 'utf8'));
  const layerPackage = JSON.parse(readFileSync(new URL('../modules/tangram-layers/package.json', import.meta.url), 'utf8'));
  const packageName = (name: string) => name.startsWith('@') ? name.split('/').slice(0, 2).join('/') : name.split('/')[0];
  for (const name of packageImports) expect(deckPackage.dependencies[packageName(name)], name).toBeDefined();
  for (const name of webXRPackageImports) {
    const dependency = packageName(name);
    if (dependency === '@tangram.gl/map-utils') {
      // Private workspace code is bundled into the layer, not installed at runtime.
      expect(layerPackage.devDependencies[dependency], name).toBe('workspace:*');
    } else {
      expect(xrPackage.dependencies[dependency] || layerPackage.dependencies[dependency], name).toBeDefined();
    }
  }
});

test.each(['deck', 'webxr', 'projected', 'terrain'])('%s standalone entry uses a built application, not an import map', name => {
  const html = readFileSync(new URL(`../examples/${name}/index.html`, import.meta.url), 'utf8');
  expect(html).not.toContain('importmap');
  expect(html).not.toContain('esm.sh');
  expect(html).toContain(name === 'terrain' ? './dist/app.js' : `../dist/${name}.js`);
});

test.each(['DeckExample', 'TronHeroBackground', 'WebXRExample'])('%s imports installed source through the website bundler', name => {
  const source = readFileSync(new URL(`../website/src/components/${name}.js`, import.meta.url), 'utf8');
  expect(source).not.toContain('importmap');
  expect(source).not.toContain('appendScript');
  expect(source).not.toContain('esm.sh');
  expect(source).toContain('webpackChunkName');
  expect(source).toContain(name === 'WebXRExample' ? '@vis.gl/tangram-webxr-example/app' : '@vis.gl/tangram-deck-example/app-runtime');
  expect(source).toContain('cancelled');
});

test('Thor is installed at its existing pinned revision and stays example-local and lazy', () => {
  const xrPackage = JSON.parse(readFileSync(new URL('../examples/webxr/package.json', import.meta.url), 'utf8'));
  expect(xrPackage.dependencies['thor.gl']).toContain('https%3A//github.com/NEW-HEAT/thor.gl.git%23commit=1f85d87d52bbd30af34626fa17d3193f7e24dff5');
  expect(xrPackage.dependencies['thor.gl']).toContain('.yarn/patches/thor.gl-');
  expect(readFileSync(new URL('../examples/webxr/thor-adapter.js', import.meta.url), 'utf8')).toContain("import('thor.gl')");
  expect(readFileSync(new URL('../examples/webxr/app.js', import.meta.url), 'utf8')).toContain("import('./thor-adapter.js')");
  expect(rendererPackage.dependencies['thor.gl']).toBeUndefined();
});
