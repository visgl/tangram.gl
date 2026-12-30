// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {LayerExtension} from '@deck.gl/core';
import type {ShaderPlugin} from '@luma.gl/shaders';

/** A fiftieth of a pixel at zoom 0, in degrees: the sine of a GPU is not exact. */
const MARGIN_AT_ZOOM_0 = (360 / 512) * 0.02;
/** The step of a 32-bit float at 180°. */
const MIN_MARGIN = 2 ** -16;
/** Where the vertices at a pole get their colors: a place with a longitude. The cosine of a GPU is not exact. */
const POLE_COLOR_LATITUDE = 89;

/**
 * The vertical texture coordinates of the vertices of a mesh that are at a pole on a globe: outside the
 * range from 0 to 1, on the side of the pole. In other views, these vertices keep their positions.
 */
export const NORTH_POLE_V = -1;
export const SOUTH_POLE_V = 2;

const terrainGlobePlugin: ShaderPlugin = {
  name: 'terrainGlobe',
  injections: [
    {
      stage: 'vertex',
      target: 'DECKGL_FILTER_SIZE',
      glsl: /* glsl */ `
  if (project.projectionMode == PROJECTION_MODE_GLOBE) {
    float maxLongitude = 180.0 - max(${MARGIN_AT_ZOOM_0} / project.scale, ${MIN_MARGIN});
    vec2 origin = project.modelMatrix[3].xy;
    size.x = clamp(size.x, -maxLongitude - origin.x, maxLongitude - origin.x);
    if (abs(geometry.uv.y - 0.5) > 1.0) {
      size.y = sign(0.5 - geometry.uv.y) * ${POLE_COLOR_LATITUDE}.0 - origin.y;
      size.z = 0.0;
    }
  }
`,
      wgsl: /* wgsl */ `
  if (project.projectionMode == PROJECTION_MODE_GLOBE) {
    let maxLongitude = 180.0 - max(${MARGIN_AT_ZOOM_0} / project.scale, ${MIN_MARGIN});
    let origin = project.modelMatrix[3].xy;
    (*size).x = clamp((*size).x, -maxLongitude - origin.x, maxLongitude - origin.x);
    if (abs(geometry.uv.y - 0.5) > 1.0) {
      (*size).y = sign(0.5 - geometry.uv.y) * ${POLE_COLOR_LATITUDE}.0 - origin.y;
      (*size).z = 0.0;
    }
  }
`
    },
    {
      // Before deck.gl's terrain, which replaces this position when it draws the height map.
      stage: 'vertex',
      target: 'DECKGL_FILTER_GL_POSITION',
      order: -1,
      glsl: /* glsl */ `
  if (project.projectionMode == PROJECTION_MODE_GLOBE && abs(geometry.uv.y - 0.5) > 1.0) {
    float pole = sign(0.5 - geometry.uv.y) * length(geometry.position.xyz);
    position = project_common_position_to_clipspace(vec4(0.0, 0.0, pole, 1.0));
  }
`,
      wgsl: /* wgsl */ `
  if (project.projectionMode == PROJECTION_MODE_GLOBE && abs(geometry.uv.y - 0.5) > 1.0) {
    let pole = sign(0.5 - geometry.uv.y) * length(geometry.position.xyz);
    *position = project_common_position_to_clipspace(vec4<f32>(0.0, 0.0, pole, 1.0));
  }
`
    }
  ]
};

/**
 * Fits a mesh of the terrain to a globe, whose draped layers are Web Mercator images.
 *
 * - The vertices at a pole (see `NORTH_POLE_V`) go there, to sea level. The part of the mesh between them and
 *   the edge of the world shows the edge pixels of the draped layers, as in MapLibre GL JS.
 * - A mesh that ends at longitude 180° or -180° shows its draped layers up to this edge.
 *
 * deck.gl's terrain finds the longitude of a vertex from its place on the globe. This place is the same
 * for 180° and -180°, and for all longitudes at a pole: so a vertex could take its color from another
 * part of its tile. Here such a vertex is just inside the edge. At a pole, only this color comes from a
 * place beside the pole, and the vertex is drawn at the pole. At longitude 180°, there is a gap between the
 * tiles, at most about a quarter of a pixel wide up to zoom 12, where a globe view ends. The skirts of the
 * tiles close it, except straight below the camera.
 *
 * For a `SimpleMeshLayer` whose positions are longitudes and latitudes, on WebGL and WebGPU.
 */
export class TerrainGlobeExtension extends LayerExtension {
  static extensionName = 'TerrainGlobeExtension';

  getShaders() {
    return {plugins: [terrainGlobePlugin]};
  }
}
