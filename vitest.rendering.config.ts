// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {getVitestConfig} from '@vis.gl/dev-tools';
import {OFFLINE_BROWSER_ARGUMENTS} from './test/browser-arguments.js';
import {startRenderingDiagnostics, renderingDiagnostics, dragRenderingCanvas, dragMapLibreComparison, panRenderingCanvas,
  pinchRenderingCanvas, walkRenderingCanvas, saveRenderingArtifact} from './test/rendering/commands.ts';

const device = process.env.TANGRAM_TEST_DEVICE || 'webgl';
if (!['webgl', 'webgpu'].includes(device)) {
  throw new Error('TANGRAM_TEST_DEVICE must be webgl or webgpu');
}

export default getVitestConfig({
  launchOptions: {
    // Use the same Chromium software pipeline as luma.gl's render tests. The
    // Vulkan compositor and Xvfb display are required for WebGPU canvas capture;
    // the ANGLE flags remain enabled so the WebGL lane stays pixel-stable.
    args: [
      ...OFFLINE_BROWSER_ARGUMENTS,
      '--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--enable-gpu',
      '--enable-features=Vulkan', '--use-vulkan=swiftshader',
      '--enable-unsafe-swiftshader', '--use-angle=swiftshader'
    ]
  },
  overrides: {
    define: {__TEST_DEVICE__: JSON.stringify(device)},
    // Exercise published bundles (including the inlined scene worker).
    optimizeDeps: {
      include: ['@deck.gl/core', '@luma.gl/core', '@luma.gl/engine', '@luma.gl/core/webgl', '@luma.gl/core/webgpu',
        '@luma.gl/engine/webxr', '@luma.gl/engine/text/fonts', '@math.gl/core/matrix', '@math.gl/geometry/culling', '@loaders.gl/tiles/mvt',
        '@deck.gl/geo-layers', '@deck.gl/mesh-layers', '@loaders.gl/raster/terrain', '@loaders.gl/images', '@loaders.gl/images/image', 'mjolnir.js',
        // The optional CPU query index is imported after other test pages load.
        // Prebundle its CommonJS helper before that import can invalidate URLs.
        'quickselect', 'maplibre-gl',
        // The worker task of projected fills imports this package during the tests.
        '@math.gl/geospatial/projection'],
      exclude: ['@tangram.gl/tangram-renderer', '@tangram.gl/tangram-layers']
    }
  },
  projects: {
    node: false,
    browser: false,
    headless: {
      test: {
        include: [
          'modules/basemap-layers/test/icon-halo.browser.spec.ts',
          'modules/basemap-layers/test/label-collision.browser.spec.ts',
          'test/rendering/**/*.render.spec.ts',
          'modules/basemap-layers/test/raster-fade.browser.spec.ts',
          'modules/basemap-layers/test/zoom-paint.browser.spec.ts',
          'modules/basemap-layers/test/heatmap-views.browser.spec.ts',
          'modules/basemap-layers/test/pattern-crossfade.browser.spec.ts',
          'modules/basemap-layers/test/line-dash-corners.browser.spec.ts',
          'modules/basemap-layers/test/line-dash-crossfade.browser.spec.ts',
          'modules/basemap-layers/test/pattern-crossfade-maplibre.browser.spec.ts',
          'modules/basemap-layers/test/label-text-layer.browser.spec.ts',
          'modules/basemap-layers/test/line-label-keep-upright.browser.spec.ts',
          'modules/basemap-layers/test/line-cap-join.browser.spec.ts',
          'modules/basemap-layers/test/line-offset.browser.spec.ts',
          'modules/basemap-layers/test/line-blur.browser.spec.ts',
          'modules/basemap-layers/test/line-blur-corners.browser.spec.ts',
          'modules/basemap-layers/test/globe-labels.browser.spec.ts',
          'modules/basemap-layers/test/globe-pipelines.browser.spec.ts',
          'modules/basemap-layers/test/persistent-fill.browser.spec.ts',
          'modules/basemap-layers/test/layer-batching.browser.spec.ts',
          'modules/basemap-layers/test/work-counts.browser.spec.ts',
          'modules/basemap-layers/test/fill-outline-globe.browser.spec.ts',
          'modules/basemap-layers/test/map-path-batches.browser.spec.ts',
          'modules/basemap-layers/test/webgpu-path-varyings.browser.spec.ts',
          'modules/basemap-layers/test/shared-texture.browser.spec.ts'
        ],
        fileParallelism: false,
        testTimeout: 45000,
        hookTimeout: 45000,
        browser: {
          viewport: {width: 900, height: 650},
          screenshotDirectory: `screenshots/rendering/${device}`,
          commands: {startRenderingDiagnostics, renderingDiagnostics, dragRenderingCanvas, dragMapLibreComparison, panRenderingCanvas,
            pinchRenderingCanvas, walkRenderingCanvas, saveRenderingArtifact}
        }
      }
    }
  }
});
