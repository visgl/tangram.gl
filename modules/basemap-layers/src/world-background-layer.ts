// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {DrapedPolygonLayer} from './draped-geometry';

/**
 * How far a background reaches from the camera, as a multiple of the longer side of the screen or of the
 * height of the camera above the ground, whichever is more. The ground up to deck.gl's far plane is
 * nearer in a view with its center on the ground. In a view with its center high above the ground and a
 * pitch of 80 degrees or more, a strip below the horizon can stay empty. With a reach of 256, a GPU lost the
 * top row of a view high above the ground.
 */
const BACKGROUND_REACH = 128;

const FILTER_GLSL = 'DECKGL_FILTER_GL_POSITION(gl_Position, geometry);';
const FILTER_WGSL = 'DECKGL_FILTER_GL_POSITION(&outp.position, geometry);';

const CLAMP_GLSL = `\
  if (
    project.projectionMode != PROJECTION_MODE_GLOBE &&
    project.projectionMode != PROJECTION_MODE_GLOBE_METER_OFFSETS
  ) {
    float pixels = max(project.viewportSize.x, project.viewportSize.y) / project.devicePixelRatio;
    vec2 reach = vec2(${BACKGROUND_REACH}.0 * max(pixels / project.scale, abs(project.cameraPosition.z)));
    vec2 center = project.cameraPosition.xy;
    geometry.position.xy = clamp(geometry.position.xy, center - reach, center + reach);
    gl_Position = project_common_position_to_clipspace(geometry.position);
  }
  `;

const CLAMP_WGSL = `\
  if (
    project.projectionMode != PROJECTION_MODE_GLOBE &&
    project.projectionMode != PROJECTION_MODE_GLOBE_METER_OFFSETS
  ) {
    let pixels = max(project.viewportSize.x, project.viewportSize.y) / project.devicePixelRatio;
    let reach =
      vec2<f32>(${BACKGROUND_REACH}.0 * max(pixels / project.scale, abs(project.cameraPosition.z)));
    let center = project.cameraPosition.xy;
    let near = clamp(geometry.position.xy, center - reach, center + reach);
    geometry.position = vec4<f32>(near, geometry.position.zw);
    outp.position = project_common_position_to_clipspace(geometry.position);
  }
  `;

function insertBefore(source: string, part: string, addition: string): string {
  if (!source.includes(part)) {
    throw new Error(`WorldBackgroundLayer: the SolidPolygonLayer shader no longer has ${part}`);
  }
  return source.replace(part, addition + part);
}

/**
 * The background of a map or globe: a polygon as large as the world. At a high zoom, its corners on a map
 * are millions of pixels away, and in a pitched view some GPUs lose a part of the screen when they clip
 * it. So on a map, the vertex shader moves the projected corners to a square around the camera. It does
 * this for each draw, so that each view of a deck, and each copy of the world, has its own square. At a
 * low zoom, the square is larger than the world, and the corners do not move.
 */
export class WorldBackgroundLayer extends DrapedPolygonLayer {
  static layerName = 'WorldBackgroundLayer';

  getShaders(type?: any): any {
    const shaders = (super.getShaders as (type?: any) => any)(type);
    if (type !== 'top') {
      return shaders;
    }
    return this.context.device.type === 'webgpu'
      ? {...shaders, source: insertBefore(shaders.source, FILTER_WGSL, CLAMP_WGSL)}
      : {...shaders, vs: insertBefore(shaders.vs, FILTER_GLSL, CLAMP_GLSL)};
  }
}
