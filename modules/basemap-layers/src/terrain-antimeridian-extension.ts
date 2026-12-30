// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {LayerExtension} from '@deck.gl/core';
import type {ShaderPlugin} from '@luma.gl/shaders';

/** A fiftieth of a pixel at zoom 0, in degrees: the sine of a GPU is not exact. */
const MARGIN_AT_ZOOM_0 = (360 / 512) * 0.02;
/** The step of a 32-bit float at 180°. */
const MIN_MARGIN = 2 ** -16;

const terrainAntimeridianPlugin: ShaderPlugin = {
  name: 'terrainAntimeridian',
  injections: [
    {
      stage: 'vertex',
      target: 'DECKGL_FILTER_SIZE',
      glsl: /* glsl */ `
  if (project.projectionMode == PROJECTION_MODE_GLOBE) {
    float maxLongitude = 180.0 - max(${MARGIN_AT_ZOOM_0} / project.scale, ${MIN_MARGIN});
    float originLongitude = project.modelMatrix[3].x;
    size.x = clamp(size.x, -maxLongitude - originLongitude, maxLongitude - originLongitude);
  }
`,
      wgsl: /* wgsl */ `
  if (project.projectionMode == PROJECTION_MODE_GLOBE) {
    let maxLongitude = 180.0 - max(${MARGIN_AT_ZOOM_0} / project.scale, ${MIN_MARGIN});
    let originLongitude = project.modelMatrix[3].x;
    (*size).x = clamp((*size).x, -maxLongitude - originLongitude, maxLongitude - originLongitude);
  }
`
    }
  ]
};

/**
 * Lets a mesh of the terrain that ends at longitude 180° or -180° show its draped layers up to this edge on
 * a globe. deck.gl's terrain finds the longitude of a vertex from its place on the globe, which is the
 * same for both: so a vertex could take its color from the opposite edge of its tile. Here such a vertex
 * is just inside the edge. The gap between the tiles is at most about a quarter of a pixel wide up to zoom 12,
 * where a globe view ends. The skirts of the tiles close it, except straight below the camera.
 *
 * For a `SimpleMeshLayer` whose positions are longitudes and latitudes, on WebGL and WebGPU.
 */
export class TerrainAntimeridianExtension extends LayerExtension {
  static extensionName = 'TerrainAntimeridianExtension';

  getShaders() {
    return {plugins: [terrainAntimeridianPlugin]};
  }
}
