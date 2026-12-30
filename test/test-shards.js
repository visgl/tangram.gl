// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * The weights of the longest browser test files: about the seconds that they need on a CI runner, which
 * runs three files at the same time. They are estimates from the CI logs. If they are out of date, the
 * times of the shards are less equal, but each shard stays complete.
 */
export const FILE_SECONDS = {
  // This file needs about 240 seconds. It runs alone, so its weight is that of three files.
  'modules/basemap-layers/test/reference-render/reference-render.browser.spec.ts': 3 * 240,
  'modules/basemap-layers/test/style-terrain.browser.spec.ts': 290,
  'modules/basemap-layers/test/reference-render/extrusion-pattern.browser.spec.ts': 230,
  'modules/basemap-layers/test/reference-render/extrusion-lighting.browser.spec.ts': 200,
  'modules/basemap-layers/test/geometry-layer-detach.browser.spec.ts': 170,
  'modules/basemap-layers/test/pmtiles-source.browser.spec.ts': 120,
  'modules/basemap-layers/test/reference-render/fill-pattern-outline.browser.spec.ts': 120,
  'modules/basemap-layers/test/reference-render/hillshade.browser.spec.ts': 120,
  'modules/basemap-layers/test/sky.browser.spec.ts': 110,
  'modules/basemap-layers/test/reference-render/label-edge-antialiasing.browser.spec.ts': 100,
  'modules/basemap-layers/test/reference-render/line-pattern.browser.spec.ts': 90,
  'modules/basemap-layers/test/globe-tile-clip.browser.spec.ts': 80,
  'modules/basemap-layers/test/line-label-keep-upright.browser.spec.ts': 80,
  'modules/basemap-layers/test/reference-render/icon-text-fit.browser.spec.ts': 80,
  'modules/basemap-layers/test/style-change-tiles.browser.spec.ts': 80,
  'modules/basemap-layers/test/projected-view.browser.spec.ts': 70,
  'modules/basemap-layers/test/reference-render/color-relief.browser.spec.ts': 70,
  'modules/basemap-layers/test/reference-render/line-glyph-work.browser.spec.ts': 70,
  'modules/basemap-layers/test/reference-render/line-gradient.browser.spec.ts': 70,
  'modules/basemap-layers/test/zoom-paint.browser.spec.ts': 70,
  'modules/basemap-layers/test/fill-pattern.browser.spec.ts': 60,
  'modules/basemap-layers/test/label-placement.browser.spec.ts': 60,
  'modules/basemap-layers/test/reference-render/line-dash-cap-join.browser.spec.ts': 60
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
