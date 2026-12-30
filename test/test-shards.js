// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * The weights of the longest browser test files: about the seconds that they need on a CI runner, which
 * runs three files at the same time. They are estimates from the CI logs. If they are out of date, the
 * times of the shards are less equal, but each shard stays complete.
 */
export const FILE_SECONDS = {
  // This file needs about 190 seconds. It runs alone, so its weight is that of three files.
  'modules/basemap-layers/test/reference-render/reference-render.browser.spec.ts': 3 * 190,
  'modules/basemap-layers/test/reference-render/line-joins.browser.spec.ts': 500,
  'modules/basemap-layers/test/style-terrain.browser.spec.ts': 320,
  'modules/basemap-layers/test/reference-render/symbol-zoom-size.browser.spec.ts': 290,
  'modules/basemap-layers/test/projected-view.browser.spec.ts': 270,
  'modules/basemap-layers/test/reference-render/raster-fade.browser.spec.ts': 190,
  'modules/basemap-layers/test/geometry-layer-detach.browser.spec.ts': 170,
  'modules/basemap-layers/test/reference-render/extrusion-lighting.browser.spec.ts': 170,
  'modules/basemap-layers/test/reference-render/line-label-alignment.browser.spec.ts': 170,
  'modules/basemap-layers/test/reference-render/text-writing-mode.browser.spec.ts': 170,
  'modules/basemap-layers/test/line-style.browser.spec.ts': 160,
  'modules/basemap-layers/test/reference-render/format-images.browser.spec.ts': 160,
  'modules/basemap-layers/test/local-glyphs.browser.spec.ts': 150,
  'modules/basemap-layers/test/reference-render/symbol-height.browser.spec.ts': 150,
  'modules/basemap-layers/test/layer-opacity.browser.spec.ts': 140,
  'modules/basemap-layers/test/reference-render/symbol-alignment.browser.spec.ts': 140,
  'modules/basemap-layers/test/reference-render/fill-pattern-outline.browser.spec.ts': 130,
  'modules/basemap-layers/test/reference-render/icon-sampling.browser.spec.ts': 130,
  'modules/basemap-layers/test/reference-render/pattern-placement.browser.spec.ts': 130,
  'modules/basemap-layers/test/terrain-visibility.browser.spec.ts': 130,
  'modules/basemap-layers/test/reference-render/antimeridian.browser.spec.ts': 110,
  'modules/basemap-layers/test/reference-render/local-glyphs.browser.spec.ts': 110,
  'modules/basemap-layers/test/reference-render/raster-pixel-grid.browser.spec.ts': 110,
  'modules/basemap-layers/test/reference-render/heatmap.browser.spec.ts': 100,
  'modules/basemap-layers/test/reference-render/label-edge-antialiasing.browser.spec.ts': 100,
  'modules/basemap-layers/test/reference-render/symbol-perspective.browser.spec.ts': 100,
  'modules/basemap-layers/test/pattern-crossfade-maplibre.browser.spec.ts': 90,
  'modules/basemap-layers/test/reference-render/globe-line-labels.browser.spec.ts': 90,
  'modules/basemap-layers/test/reference-render/layers-after-buildings.browser.spec.ts': 90,
  'modules/basemap-layers/test/reference-render/symbol-order-tiles.browser.spec.ts': 90,
  'modules/basemap-layers/test/reference-render/line-pattern.browser.spec.ts': 80,
  'modules/basemap-layers/test/reference-render/terrain-fog.browser.spec.ts': 80,
  'modules/basemap-layers/test/style-edit.browser.spec.ts': 80,
  'modules/basemap-layers/test/format-images.browser.spec.ts': 70,
  'modules/basemap-layers/test/line-label-keep-upright.browser.spec.ts': 70,
  'modules/basemap-layers/test/reference-render/hillshade.browser.spec.ts': 70,
  'modules/basemap-layers/test/reference-render/layer-opacity.browser.spec.ts': 70,
  'modules/basemap-layers/test/reference-render/line-dash-cap-join.browser.spec.ts': 70,
  'modules/basemap-layers/test/reference-render/world-copies.browser.spec.ts': 70,
  'modules/basemap-layers/test/tile-overlap.browser.spec.ts': 70,
  'modules/basemap-layers/test/label-collision.browser.spec.ts': 60,
  'modules/basemap-layers/test/line-cap-join.browser.spec.ts': 60,
  'modules/basemap-layers/test/line-dash-crossfade.browser.spec.ts': 60,
  'modules/basemap-layers/test/reference-render/empty-lines.browser.spec.ts': 60,
  'modules/basemap-layers/test/reference-render/format-text.browser.spec.ts': 60,
  'modules/basemap-layers/test/reference-render/globe-tile-edges.browser.spec.ts': 60,
  'modules/basemap-layers/test/reference-render/symbol-order.browser.spec.ts': 60,
  'modules/basemap-layers/test/reference-render/symbol-translate.browser.spec.ts': 60,
  'modules/basemap-layers/test/reference-render/translate.browser.spec.ts': 60,
  'modules/basemap-layers/test/symbol-perspective.browser.spec.ts': 60,
  'modules/basemap-layers/test/zoom-paint.browser.spec.ts': 60,
  'modules/basemap-layers/test/fill-pattern.browser.spec.ts': 50,
  'modules/basemap-layers/test/globe-tile-clip.browser.spec.ts': 50,
  'modules/basemap-layers/test/icon-collision.browser.spec.ts': 50,
  'modules/basemap-layers/test/raster-pixel-grid.browser.spec.ts': 50,
  'modules/basemap-layers/test/reference-render/buffer-points.browser.spec.ts': 50,
  'modules/basemap-layers/test/reference-render/circle-edges.browser.spec.ts': 50,
  'modules/basemap-layers/test/reference-render/color-relief.browser.spec.ts': 50,
  'modules/basemap-layers/test/reference-render/extrusion-pattern.browser.spec.ts': 50,
  'modules/basemap-layers/test/reference-render/extrusion-wall-pattern.browser.spec.ts': 50,
  'modules/basemap-layers/test/reference-render/label-atlas-mipmaps.browser.spec.ts': 50,
  'modules/basemap-layers/test/reference-render/line-gradient.browser.spec.ts': 50,
  'modules/basemap-layers/test/reference-render/polygon-line-start.browser.spec.ts': 50,
  'modules/basemap-layers/test/reference-render/raster-minzoom.browser.spec.ts': 50,
  'modules/basemap-layers/test/reference-render/terrain-visibility.browser.spec.ts': 50,
  'modules/basemap-layers/test/reference-render/translate-globe.browser.spec.ts': 50,
  'modules/basemap-layers/test/reference-render/zoom-paint-frame.browser.spec.ts': 50,
  'modules/basemap-layers/test/zoom-paint-frame.browser.spec.ts': 50
};

/** The weight of a test file, in seconds. The other files of `basemap-layers` need about 20: they draw maps. */
export function getFileSeconds(file) {
  return FILE_SECONDS[file] ?? (file.startsWith('modules/basemap-layers/') ? 20 : 1);
}

/**
 * Divides test files into shards with about the same weight, so that they need about the same time. The
 * longest files come first, and each file goes to the shard with the least weight. `files` are paths in
 * the repository. The result does not depend on their order, because each CI job divides the files for
 * itself.
 */
export function divideTestFiles(files, shardCount) {
  const shards = Array.from({length: shardCount}, () => ({files: [], seconds: 0}));
  const longestFirst = [...files].sort(
    (a, b) => getFileSeconds(b) - getFileSeconds(a) || (a < b ? -1 : 1)
  );
  for (const file of longestFirst) {
    const shard = shards.reduce((least, other) => (other.seconds < least.seconds ? other : least));
    shard.files.push(file);
    shard.seconds += getFileSeconds(file);
  }
  return shards.map(shard => shard.files);
}
