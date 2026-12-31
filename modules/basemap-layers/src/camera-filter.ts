// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// The filters of symbol layers that read `["pitch"]`, `["bearing"]` or `["distance-from-camera"]`. As in
// MapLibre GL JS, the tile applies the part of the filter that does not read the camera (see
// `getSymbolTileFilter`), and each placement of the labels applies the complete filter.

import {isGeographicFirstPersonViewport} from './projected-background-layer';
import {
  type StyleFeature,
  type StyleFilterEvaluator,
  toStyleEvaluationFeature
} from './style-expression';
import {getSymbolReferenceDepth} from './symbol-perspective-extension';
import {getTileGeometry} from './tile-geometry';

/** The pitch of a view in degrees, as MapLibre GL JS measures it: 0 looks down at the ground. */
function getCameraPitch(viewport: any): number {
  const pitch = viewport.pitch || 0;
  // The pitch of a first-person view is measured from the horizon.
  return isGeographicFirstPersonViewport(viewport) ? 90 - pitch : pitch;
}

/** The bearing of a view in degrees, more than -180 and at most 180, as in MapLibre GL JS. */
function getCameraBearing(viewport: any): number {
  const bearing = viewport.bearing || 0;
  const turned = (((bearing + 180) % 360) + 360) % 360;
  return turned === 0 ? 180 : bearing > -180 && bearing <= 180 ? bearing : turned - 180;
}

/**
 * Makes the test that `filter` applies to the symbols in `viewport`: whether a symbol of a feature
 * shows if the depth (clip-space w) of its anchor is `depth`. `["distance-from-camera"]` is this depth
 * divided by that of the center of the view, as in MapLibre GL JS: 1 at the center, less for nearer
 * symbols, and 1 everywhere in an orthographic view. `getZoom` gives the integer zoom that
 * the filter reads for the symbols of a tile.
 */
export function createCameraFilterTest(
  filter: StyleFilterEvaluator,
  viewport: any,
  getZoom: (tile: unknown) => number
): (feature: StyleFeature, depth: number, tile?: unknown) => boolean {
  const isPerspective = viewport.projectionMatrix?.[11] !== 0;
  const referenceDepth = isPerspective ? getSymbolReferenceDepth(viewport) : 0;
  const globals = {
    zoom: 0,
    pitch: getCameraPitch(viewport),
    bearing: getCameraBearing(viewport),
    distanceFromCamera: 1
  };
  return (feature, depth, tile) => {
    globals.zoom = getZoom(tile);
    globals.distanceFromCamera = referenceDepth > 0 ? depth / referenceDepth : 1;
    return filter.evaluate(
      globals,
      toStyleEvaluationFeature(feature),
      filter.readsGeometry ? getTileGeometry(feature) : undefined
    );
  };
}
