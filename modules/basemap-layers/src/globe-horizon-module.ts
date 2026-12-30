// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {project} from '@deck.gl/core';
import type {ShaderModule} from '@luma.gl/shaders';

/** The radius of the globe in the common space of a `GlobeView`, whose origin is its center. */
export const GLOBE_RADIUS = 256;

/**
 * `globeHorizon_isOccluded` tests whether the globe hides a position (see `GlobeHorizonExtension`).
 * `globeHorizon_isPastPlane` tests whether a position is past the plane through the horizon. There,
 * the view is on the back of a flat symbol, and MapLibre GL JS does not draw it.
 */
export const globeHorizonModuleGLSL: ShaderModule = {
  name: 'globeHorizonTest',
  dependencies: [project],
  vs: /* glsl */ `
bool globeHorizon_isPerspective() {
  mat4 m = project.viewProjectionMatrix;
  vec3 wRow = vec3(m[0][3], m[1][3], m[2][3]);
  return dot(wRow, wRow) > 0.0;
}

// The direction of an orthographic view, in which depth grows.
vec3 globeHorizon_getDirection() {
  mat4 m = project.viewProjectionMatrix;
  return normalize(vec3(m[0][2], m[1][2], m[2][2]));
}

bool globeHorizon_isOccluded(vec3 commonPosition) {
  if (project.projectionMode != PROJECTION_MODE_GLOBE) {
    return false;
  }
  vec3 anchor = commonPosition * max(1.0, GLOBE_RADIUS / length(commonPosition));
  if (globeHorizon_isPerspective()) {
    return project_globe_is_occluded(anchor);
  }
  float depth = dot(anchor, globeHorizon_getDirection());
  return depth > 0.0 && dot(anchor, anchor) - depth * depth < GLOBE_RADIUS * GLOBE_RADIUS;
}

bool globeHorizon_isPastPlane(vec3 commonPosition) {
  return globeHorizon_isPerspective()
    ? dot(commonPosition, project.cameraPosition) < GLOBE_RADIUS * GLOBE_RADIUS
    : dot(commonPosition, globeHorizon_getDirection()) > 0.0;
}
`
};

/** The WGSL of `globeHorizonModuleGLSL`. */
export const globeHorizonModuleWGSL: ShaderModule = {
  name: 'globeHorizonTest',
  dependencies: [project],
  source: /* wgsl */ `
fn globeHorizon_isPerspective() -> bool {
  let m = project.viewProjectionMatrix;
  let wRow = vec3<f32>(m[0][3], m[1][3], m[2][3]);
  return dot(wRow, wRow) > 0.0;
}

fn globeHorizon_getDirection() -> vec3<f32> {
  let m = project.viewProjectionMatrix;
  return normalize(vec3<f32>(m[0][2], m[1][2], m[2][2]));
}

fn globeHorizon_isOccluded(commonPosition: vec3<f32>) -> bool {
  if (project.projectionMode != PROJECTION_MODE_GLOBE) {
    return false;
  }
  let anchor = commonPosition * max(1.0, GLOBE_RADIUS / length(commonPosition));
  if (globeHorizon_isPerspective()) {
    return project_globe_is_occluded(anchor);
  }
  let depth = dot(anchor, globeHorizon_getDirection());
  return depth > 0.0 && dot(anchor, anchor) - depth * depth < GLOBE_RADIUS * GLOBE_RADIUS;
}

fn globeHorizon_isPastPlane(commonPosition: vec3<f32>) -> bool {
  if (globeHorizon_isPerspective()) {
    return dot(commonPosition, project.cameraPosition) < GLOBE_RADIUS * GLOBE_RADIUS;
  }
  return dot(commonPosition, globeHorizon_getDirection()) > 0.0;
}
`
};
