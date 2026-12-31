// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {getVitestConfig} from '@vis.gl/dev-tools';
import {relative} from 'node:path';
import {fileURLToPath} from 'node:url';
import {BaseSequencer} from 'vitest/node';
import {COVERAGE_MODULES} from './scripts/coverage-modules.mjs';
import {OFFLINE_BROWSER_ARGUMENTS} from './test/browser-arguments.js';
import {divideTestFiles} from './test/test-shards.js';

const GENERATED_OR_EXTERNAL_COVERAGE_PATHS = [
  '**/build/**',
  '**/dist/**',
  '**/node_modules/**',
  '**/vendor/**',
  '**/*.d.ts'
];

const config = getVitestConfig({
  launchOptions: {args: OFFLINE_BROWSER_ARGUMENTS},
  overrides: {
    resolve: {
      // Unit tests exercise authored source; artifact smoke tests separately verify dist.
      alias: [
        {find: /^@tangram\.gl\/tangram-layers\/experimental\/terrain$/,
          replacement: fileURLToPath(new URL('./modules/tangram-layers/src/experimental/terrain.ts', import.meta.url))},
        {find: /^@tangram\.gl\/tangram-layers\/experimental\/webxr$/,
          replacement: fileURLToPath(new URL('./modules/tangram-layers/src/experimental/webxr/index.ts', import.meta.url))},
        {find: /^@tangram\.gl\/tangram-layers$/,
          replacement: fileURLToPath(new URL('./modules/tangram-layers/src/index.ts', import.meta.url))},
        // basemap-layers tests compare symbol placement with MapLibre's own source modules.
        {find: '@maplibre-test/projection',
          replacement: fileURLToPath(new URL('./node_modules/maplibre-gl/src/symbol/projection.ts', import.meta.url))},
        {find: '@maplibre-test/path-interpolator',
          replacement: fileURLToPath(new URL('./node_modules/maplibre-gl/src/symbol/path_interpolator.ts', import.meta.url))},
        {find: '@maplibre-test/merge-lines',
          replacement: fileURLToPath(new URL('./node_modules/maplibre-gl/src/symbol/merge_lines.ts', import.meta.url))},
        {find: '@maplibre-test/get-anchors',
          replacement: fileURLToPath(new URL('./node_modules/maplibre-gl/src/symbol/get_anchors.ts', import.meta.url))},
        {find: '@maplibre-test/unicode-properties',
          replacement: fileURLToPath(new URL('./node_modules/maplibre-gl/src/util/unicode_properties.g.ts', import.meta.url))},
        {find: '@maplibre-test/shaping',
          replacement: fileURLToPath(new URL('./node_modules/maplibre-gl/src/symbol/shaping.ts', import.meta.url))},
        {find: '@maplibre-test/writing-mode',
          replacement: fileURLToPath(new URL('./node_modules/maplibre-gl/src/symbol/writing_mode.ts', import.meta.url))},
        {find: '@maplibre-test/camera-math-factory',
          replacement: fileURLToPath(new URL('./node_modules/maplibre-gl/src/camera/camera_math_factory.ts', import.meta.url))},
        // The cross-fade of `*-pattern` images: MapLibre's zoom history, evaluation and the
        // pattern positions a fill draws with.
        {find: '@maplibre-test/zoom-history',
          replacement: fileURLToPath(new URL('./node_modules/maplibre-gl/src/style/zoom_history.ts', import.meta.url))},
        {find: '@maplibre-test/evaluation-parameters',
          replacement: fileURLToPath(new URL('./node_modules/maplibre-gl/src/style/evaluation_parameters.ts', import.meta.url))},
        {find: '@maplibre-test/properties',
          replacement: fileURLToPath(new URL('./node_modules/maplibre-gl/src/style/properties.ts', import.meta.url))},
        {find: '@maplibre-test/pattern-positions',
          replacement: fileURLToPath(new URL('./node_modules/maplibre-gl/src/render/update_pattern_positions_in_program.ts', import.meta.url))}
      ]
    },
    optimizeDeps: {include: [
      'sinon', '@luma.gl/engine/webxr', '@luma.gl/engine/text/fonts', '@deck.gl/mesh-layers',
      // Surface queries must not reload a browser test during lazy dependency discovery.
      '@math.gl/geometry/culling', '@math.gl/tasks', 'quickselect',
      // The worker task of projected fills imports this package during the tests.
      '@math.gl/geospatial/projection',
      // Archive/parser conformance imports must not reload unrelated tests mid-run.
      '@loaders.gl/tiles/pmtiles', '@loaders.gl/tiles/mvt-geojson-loader',
      '@loaders.gl/tiles',
      '@loaders.gl/raster/terrain', '@loaders.gl/images', '@loaders.gl/images/image',
      '@deck.gl-community/panels',
      './examples/classic/app/community-playground.js',
      'monaco-editor',
      // Eagerly optimize Monaco's lazy JSON runtime so first use cannot reload
      // other tests while their worker/client protocols are being initialized.
      'monaco-editor/esm/vs/editor/editor.api.js',
      'monaco-editor/esm/vs/editor/editor.worker.js',
      'monaco-editor/esm/vs/language/json/monaco.contribution.js',
      'monaco-editor/esm/vs/language/json/jsonMode.js',
      'monaco-editor/esm/vs/language/json/json.worker.js'
    ]},
    plugins: [
      {
        name: 'tangram-glsl',
        transform(source, identifier) {
          if (!identifier.endsWith('.glsl')) {
            return null;
          }
          return {
            code: `export default ${JSON.stringify(source)}`,
            map: null
          };
        }
      }
    ]
  },
  coverage: {
    provider: 'v8',
    reporter: ['text', 'lcov', 'json-summary'],
    // All authored modules belong in the report, including experimental WebXR.
    // Generated packages, declarations, and vendored code are not independent source.
    include: COVERAGE_MODULES.map(module => module.sourceGlob),
    exclude: GENERATED_OR_EXTERNAL_COVERAGE_PATHS,
    // Individual runtime blobs are incomplete. Enforce gates only on their merged report.
    thresholds: process.env.TANGRAM_COVERAGE_ENFORCE === '1'
      ? Object.fromEntries(COVERAGE_MODULES.map(module => [module.sourceGlob, module.thresholds]))
      : undefined
  },
  projects: {
    'terrain-conformance': {
      test: {include: ['test/conformance/terrain-upstream.spec.ts']}
    },
    node: {
      test: {
        include: ['test/**/*.node.spec.{js,ts}', 'modules/**/test/**/*.node.spec.{js,ts}']
      }
    },
    browser: {
      test: {
        include: ['test/**/*.browser.spec.{js,ts}']
      }
    },
    headless: {
      test: {
        include: [
          'test/**/*.browser.spec.{js,ts}',
          'modules/**/test/**/*.browser.spec.{js,ts}'
        ],
        globals: true,
        setupFiles: ['./test/vitest-browser-setup.js']
      }
    }
  }
});

// basemap-layers is a deck.gl 9.4 package and keeps loaders.gl 4.x; the other modules use 5.x. A
// browser project pre-bundles one copy of each dependency, so basemap-layers runs in its own.
const BASEMAP_LAYERS_BROWSER_TESTS = 'modules/basemap-layers/test/**/*.browser.spec.{js,ts}';
// The scenes of the reference render keep the browser busy for up to 40 s at a time on a CI runner
// without a GPU. Files that run at the same time then draw no frames, and their waits time out. This
// file runs alone, after all other files.
const REFERENCE_RENDER_TEST = 'modules/basemap-layers/test/reference-render/reference-render.browser.spec.ts';
const headless = config.test.projects.find(project => project.test?.name === 'headless');

/** A headless browser project for basemap-layers tests, with a dependency cache of its own. */
function getBasemapLayersProject(name, test) {
  return {
    ...headless,
    cacheDir: `node_modules/.vite/${name}`,
    test: {
      ...headless.test,
      name,
      // Vitest names each browser instance in place: the copy needs instances of its own.
      browser: {...headless.test.browser, instances: headless.test.browser.instances.map(instance => ({...instance}))},
      ...test
    }
  };
}

config.test.projects.push(
  getBasemapLayersProject('headless-basemap-layers', {
    include: [BASEMAP_LAYERS_BROWSER_TESTS],
    exclude: [...(headless.test.exclude || []), REFERENCE_RENDER_TEST]
  }),
  getBasemapLayersProject('headless-reference-render', {
    include: [REFERENCE_RENDER_TEST],
    sequence: {groupOrder: 1}
  })
);
headless.test.exclude = [...(headless.test.exclude || []), BASEMAP_LAYERS_BROWSER_TESTS];

/**
 * Gives the shards of the browser tests about the same time. Vitest gives them the same number of
 * files, and the longest shard then needed four times as long as the shortest.
 */
class ShardSequencer extends BaseSequencer {
  async shard(specifications) {
    const {root, shard} = this.ctx.config;
    const getFile = ({moduleId}) => relative(root, moduleId).replaceAll('\\', '/');
    const files = divideTestFiles(new Set(specifications.map(getFile)), shard.count)[shard.index - 1];
    return specifications.filter(specification => files.includes(getFile(specification)));
  }
}
// Other runs keep the sequencer of Vitest, so that `--sequence.shuffle.files` has an effect.
if (process.argv.some(argument => argument.startsWith('--shard'))) {
  config.test.sequence = {...config.test.sequence, sequencer: ShardSequencer};
}

export default config;
