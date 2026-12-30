// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {LayerExtension, project} from '@deck.gl/core';
import type {CompositeLayer, Effect, Layer, PreRenderOptions, Viewport} from '@deck.gl/core';
import {
  IconLayer,
  ScatterplotLayer,
  _TextBackgroundLayer as TextBackgroundLayer
} from '@deck.gl/layers';
import type {ShaderPlugin} from '@luma.gl/shaders';
import {getSymbolReferenceDepth} from './symbol-perspective-extension';
import {getHeightScale} from './terrain-culling';
import type {TerrainMesh} from './terrain-layer';
import {worldCopyModule} from './world-copies';

/**
 * How symbols and circles fade behind the ground, as `calculate_visibility` of MapLibre GL JS does it.
 *
 * MapLibre GL JS draws the terrain into a depth texture of the size of the map. The vertex shader reads the
 * depth of the ground at the pixel of the anchor. Up to 0.0001 of the depth range behind the ground, the
 * anchor is visible. The opacity is 0 from 0.0021. The near plane of the map is at 1/50 of the height of
 * the view, so that a depth is `1 - 0.04 / w`, where `w` is the distance in heights of the view. The two
 * constants give the same change of the opacity from the values of `1 / w` of the ground and the anchor.
 */
const FADE = 0.04 * 500;
const TOLERANCE = 0.0001 * 500;

/** Below this opacity, MapLibre GL JS does not draw a symbol. */
const MIN_SYMBOL_OPACITY = 0.1;

/** A circle has no such limit. With less than one step of a color, it does not show. */
const MIN_CIRCLE_OPACITY = 1 / 255;

/**
 * The shader looks for the ground from the viewer to the anchor. The height of the ray above the ground
 * gives the next step: ground with a slope of up to 48 degrees cannot reach the ray in it (`STEEPNESS` is
 * 1 / cos 48°). So a ray that is high above the ground needs few steps. The GPU runs the vertices in groups,
 * and the longest search sets the time of its group. So `MAX_STEPS` is most of the cost with many labels.
 */
const STEEPNESS = 1.5;
const MAX_STEPS = 20;

/**
 * The steps before them, for a ray that is below the ground at the near plane. This is rare. They are short, so
 * that they find a place where the ray is out of the ground for a small part of the way.
 */
const MAX_STEPS_BELOW_GROUND = 44;
const SHORTEST_STEP_BELOW_GROUND = 1 / 64;

/**
 * The shortest step, as a share of the ray and of the way to the anchor. The smaller one applies, but not
 * less than half a texel of the height map. Where the ground is close to the ray for a long way, these steps
 * can be too short for the complete way. So the last half of the steps divides the rest of it.
 */
const SHORTEST_STEP_OF_RAY = 1 / 20;
const SHORTEST_STEP_OF_WAY = 1 / 40;
const SHORTEST_STEP_TEXELS = 0.5;

/**
 * The share of this step for the first steps of a second search that continues the first one. It starts just
 * before the crest that the first ray met, and the higher second ray can be in this crest for less than half a
 * texel.
 */
const SECOND_SEARCH_STEP = 0.4;

/** How many times the shader divides the step in which a ray meets the ground, for a symbol in the fade. */
const REFINEMENTS = 3;

/** The length of the rays of an orthographic view, in heights of the view. They are parallel. */
const PARALLEL_RAY_LENGTH = 1000;

/** The distance from the camera to the center of a map of MapLibre GL JS, in heights of the view. */
const CENTER_DISTANCE = 1.5;

/** A height above each possible ground, in common units: the shader then looks at the complete ray. */
const UNKNOWN_HEIGHT = 1e6;

const IS_GLOBE = /* glsl */ `(project.projectionMode == PROJECTION_MODE_GLOBE ||
    project.projectionMode == PROJECTION_MODE_GLOBE_METER_OFFSETS)`;

const GLSL_FUNCTIONS = /* glsl */ `
// Along the last ray that met the ground, the distance from its point to the last free place before the ground.
// For a ray that started below the ground, it is negative: then no place is known.
float terrainVisibility_freeDistance;
// The direction of that ray.
vec3 terrainVisibility_direction;

// The place of a point in the height map, and the scale of its heights: they are at the scale of a Web
// Mercator map.
vec3 terrainVisibility_getPlace(vec3 point) {
  bool isGlobe = ${IS_GLOBE};
  vec2 place = isGlobe ? terrain_globe_to_mercator(point) : point.xy;
  float scale = isGlobe ? terrain_globe_latitude_scale(point) * PI : 1.0;
  return vec3((place - terrain.bounds.xy) / terrain.bounds.zw, scale);
}

// The distance from a place to the edges of the height map, in common units. It is negative in the map.
float terrainVisibility_getEdgeDistance(vec3 place) {
  vec2 distances = (abs(place.xy - 0.5) - 0.5) * terrain.bounds.zw * place.z;
  return max(distances.x, distances.y);
}

// The height of the ground at a point, in common units. Past the edges of the height map, deck.gl draws a
// layer at sea level.
float terrainVisibility_getGround(vec3 point) {
  vec3 place = terrainVisibility_getPlace(point);
  return terrainVisibility_getEdgeDistance(place) > 0.0 ? 0.0 : texture(terrain_map, place.xy).r * place.z;
}

// The z of a point on a map, or its distance from the center of a globe.
float terrainVisibility_getAltitude(vec3 point) {
  return ${IS_GLOBE} ? length(point) : point.z;
}

vec3 terrainVisibility_getUp(vec3 point) {
  return ${IS_GLOBE} ? normalize(point) : vec3(0.0, 0.0, 1.0);
}

// The height of a point above the ground, in common units. \`seaLevel\` is the altitude of the anchor at sea
// level: in a software renderer, the sine and the cosine are not precise, and it is not \`GLOBE_RADIUS\`.
// The ground past the edges of the height map is not known. The result there makes a step to the edge.
float terrainVisibility_getClearance(vec3 point, float seaLevel) {
  vec3 place = terrainVisibility_getPlace(point);
  float edgeDistance = terrainVisibility_getEdgeDistance(place);
  if (edgeDistance > 0.0) {
    return ${STEEPNESS} * edgeDistance;
  }
  float ground = texture(terrain_map, place.xy).r * place.z;
  return terrainVisibility_getAltitude(point) - seaLevel - ground;
}

// The direction in which a coordinate of the clip space grows. That of w is 0 in an orthographic view.
vec3 terrainVisibility_getAxis(int row) {
  mat4 matrix = project.viewProjectionMatrix;
  return vec3(matrix[0][row], matrix[1][row], matrix[2][row]);
}

// The share of a ray from a point to the viewer at the near plane. Nothing in front of it shows.
float terrainVisibility_getNearShare(vec3 point, vec3 ray) {
  vec4 start = project_common_position_to_clipspace(vec4(point, 1.0));
  vec4 end = project_common_position_to_clipspace(vec4(point + ray, 1.0));
  float depth = start.z + start.w;
  return depth / (depth - end.z - end.w);
}

// The share of a ray where it gets above the highest ground. On a globe, a ray from a point past the
// horizon first goes through the globe.
float terrainVisibility_getHighShare(vec3 point, vec3 ray, float seaLevel) {
  float highest = seaLevel + terrain.heightRange.y;
  if (${IS_GLOBE}) {
    float a = dot(ray, ray);
    float b = dot(point, ray);
    float discriminant = b * b - a * (dot(point, point) - highest * highest);
    return discriminant > 0.0 ? (sqrt(discriminant) - b) / a : 0.0;
  }
  return ray.z > 0.0 ? (highest - point.z) / ray.z : 1.0;
}

// The opacity of a point. \`fade\` is its change for a change of the distance to the viewer, as a share
// of it. Nothing hides the ray farther from the point than \`freeDistance\`, if this is not negative.
float terrainVisibility_getOpacity(vec3 point, float seaLevel, float fade, float freeDistance) {
  vec3 ray = project.cameraPosition - point;
  if (terrainVisibility_getAxis(3) == vec3(0.0)) {
    // The clip space is 2 units high.
    float viewHeight = 2.0 / length(terrainVisibility_getAxis(1));
    ray = normalize(terrainVisibility_getAxis(2)) * -${PARALLEL_RAY_LENGTH}.0 * viewHeight;
  }
  float nearShare = terrainVisibility_getNearShare(point, ray);
  float highShare = terrainVisibility_getHighShare(point, ray, seaLevel);
  float rayEnd = min(nearShare, highShare);
  float fadeStart = ${TOLERANCE} / (fade + ${TOLERANCE});
  float fadeEnd = ${1 + TOLERANCE} / (fade + ${1 + TOLERANCE});
  vec2 texel = terrain.bounds.zw / vec2(textureSize(terrain_map, 0));
  float texelShare =
    ${SHORTEST_STEP_TEXELS} * max(texel.x, texel.y) * terrainVisibility_getPlace(point).z / length(ray);
  float share = freeDistance < 0.0 ? rayEnd : min(rayEnd, freeDistance / length(ray));
  float lastShare = share;
  float lastClearance = 0.0;
  // At the near plane, the ray can be below the ground. This ground does not show from below, and hides
  // nothing, until the ray comes out of it.
  bool isAboveGround = highShare <= nearShare || freeDistance >= 0.0;
  int i = isAboveGround ? 0 : -${MAX_STEPS_BELOW_GROUND};
  bool startsAboveGround = isAboveGround;
  float firstSteps = freeDistance < 0.0 ? 1.0 : ${SECOND_SEARCH_STEP};
  for (; i < ${MAX_STEPS} && share > fadeStart; i++) {
    float clearance = terrainVisibility_getClearance(point + share * ray, seaLevel);
    if (isAboveGround && clearance < 0.0) {
      terrainVisibility_direction = normalize(ray);
      terrainVisibility_freeDistance = startsAboveGround ? lastShare * length(ray) : -1.0;
      if (share > fadeEnd) {
        return 0.0;
      }
      // The ray meets the ground between the last two steps.
      for (int j = 0; j < ${REFINEMENTS}; j++) {
        float middle = 0.5 * (share + lastShare);
        float middleClearance = terrainVisibility_getClearance(point + middle * ray, seaLevel);
        if (middleClearance < 0.0) {
          share = middle;
          clearance = middleClearance;
        } else {
          lastShare = middle;
          lastClearance = middleClearance;
        }
      }
      share = mix(share, lastShare, clearance / (clearance - lastClearance));
      return 1.0 - clamp(fade * share / (1.0 - share) - ${TOLERANCE}, 0.0, 1.0);
    }
    if (!isAboveGround && clearance >= 0.0) {
      isAboveGround = true;
      startsAboveGround = i == -${MAX_STEPS_BELOW_GROUND};
      i = 0;
    }
    lastShare = share;
    lastClearance = clearance;
    float shareOfRay = isAboveGround ? ${SHORTEST_STEP_OF_RAY} : ${SHORTEST_STEP_BELOW_GROUND};
    float shortestStep = max(
      firstSteps * max(texelShare, min(rayEnd * shareOfRay, share * ${SHORTEST_STEP_OF_WAY})),
      i < ${MAX_STEPS / 2} ? 0.0 : (share - fadeStart) / float(${MAX_STEPS} - i)
    );
    share -= max(abs(clearance) / (${STEEPNESS} * length(ray)), shortestStep);
  }
  return 1.0;
}
`;

const WGSL_FUNCTIONS = /* wgsl */ `
// Along the last ray that met the ground, the distance from its point to the last free place before the ground.
// For a ray that started below the ground, it is negative: then no place is known.
var<private> terrainVisibility_freeDistance: f32;
// The direction of that ray.
var<private> terrainVisibility_direction: vec3<f32>;

// The place of a point in the height map, and the scale of its heights: they are at the scale of a Web
// Mercator map.
fn terrainVisibility_getPlace(point: vec3<f32>) -> vec3<f32> {
  var place = point.xy;
  var scale = 1.0;
  if (${IS_GLOBE}) {
    place = terrain_globe_to_mercator(point);
    scale = terrain_globe_latitude_scale(point) * PI;
  }
  return vec3<f32>((place - terrain.bounds.xy) / terrain.bounds.zw, scale);
}

// The distance from a place to the edges of the height map, in common units. It is negative in the map.
fn terrainVisibility_getEdgeDistance(place: vec3<f32>) -> f32 {
  let distances = (abs(place.xy - 0.5) - 0.5) * terrain.bounds.zw * place.z;
  return max(distances.x, distances.y);
}

// The height of the ground at a point, in common units. Past the edges of the height map, deck.gl draws a
// layer at sea level.
fn terrainVisibility_getGround(point: vec3<f32>) -> f32 {
  let place = terrainVisibility_getPlace(point);
  if (terrainVisibility_getEdgeDistance(place) > 0.0) {
    return 0.0;
  }
  return terrain_sample_height(place.xy) * place.z;
}

// The z of a point on a map, or its distance from the center of a globe.
fn terrainVisibility_getAltitude(point: vec3<f32>) -> f32 {
  return select(point.z, length(point), ${IS_GLOBE});
}

fn terrainVisibility_getUp(point: vec3<f32>) -> vec3<f32> {
  return select(vec3<f32>(0.0, 0.0, 1.0), normalize(point), ${IS_GLOBE});
}

// The height of a point above the ground, in common units. \`seaLevel\` is the altitude of the anchor at sea
// level: in a software renderer, the sine and the cosine are not precise, and it is not \`GLOBE_RADIUS\`.
// The ground past the edges of the height map is not known. The result there makes a step to the edge.
fn terrainVisibility_getClearance(point: vec3<f32>, seaLevel: f32, isInterpolated: bool) -> f32 {
  let place = terrainVisibility_getPlace(point);
  let edgeDistance = terrainVisibility_getEdgeDistance(place);
  if (edgeDistance > 0.0) {
    return ${STEEPNESS} * edgeDistance;
  }
  let height = terrainVisibility_getAltitude(point) - seaLevel;
  // A height is in the four bytes of a texel, and an interpolated height needs four texels. This is slow for
  // many symbols. So a ray that is more than a texel above the ground reads only the nearest texel.
  let pixel = vec2<f32>(place.x, 1.0 - place.y) * vec2<f32>(textureDimensions(terrain_map));
  let clearance = height - terrain_load_height(vec2<i32>(pixel)) * place.z;
  let texel = terrain.bounds.zw * place.z / vec2<f32>(textureDimensions(terrain_map));
  if (!isInterpolated && clearance > max(texel.x, texel.y)) {
    return clearance;
  }
  return height - terrain_sample_height(place.xy) * place.z;
}

// The direction in which a coordinate of the clip space grows. That of w is 0 in an orthographic view.
fn terrainVisibility_getAxis(row: i32) -> vec3<f32> {
  let columns = project.viewProjectionMatrix;
  return vec3<f32>(columns[0][row], columns[1][row], columns[2][row]);
}

// The share of a ray from a point to the viewer at the near plane. Nothing in front of it shows.
fn terrainVisibility_getNearShare(point: vec3<f32>, ray: vec3<f32>) -> f32 {
  let start = project_common_position_to_clipspace(vec4<f32>(point, 1.0)).z;
  let end = project_common_position_to_clipspace(vec4<f32>(point + ray, 1.0)).z;
  return start / (start - end);
}

// The share of a ray where it gets above the highest ground. On a globe, a ray from a point past the
// horizon first goes through the globe.
fn terrainVisibility_getHighShare(point: vec3<f32>, ray: vec3<f32>, seaLevel: f32) -> f32 {
  let highest = seaLevel + terrain.heightRange.y;
  if (${IS_GLOBE}) {
    let a = dot(ray, ray);
    let b = dot(point, ray);
    let discriminant = b * b - a * (dot(point, point) - highest * highest);
    return select(0.0, (sqrt(max(0.0, discriminant)) - b) / a, discriminant > 0.0);
  }
  return select(1.0, (highest - point.z) / ray.z, ray.z > 0.0);
}

// The opacity of a point. \`fade\` is its change for a change of the distance to the viewer, as a share
// of it. Nothing hides the ray farther from the point than \`freeDistance\`, if this is not negative.
fn terrainVisibility_getOpacity(point: vec3<f32>, seaLevel: f32, fade: f32, freeDistance: f32) -> f32 {
  var ray = project.cameraPosition - point;
  if (all(terrainVisibility_getAxis(3) == vec3<f32>(0.0))) {
    // The clip space is 2 units high.
    let viewHeight = 2.0 / length(terrainVisibility_getAxis(1));
    ray = normalize(terrainVisibility_getAxis(2)) * -${PARALLEL_RAY_LENGTH}.0 * viewHeight;
  }
  let nearShare = terrainVisibility_getNearShare(point, ray);
  let highShare = terrainVisibility_getHighShare(point, ray, seaLevel);
  let rayEnd = min(nearShare, highShare);
  let fadeStart = ${TOLERANCE} / (fade + ${TOLERANCE});
  let fadeEnd = ${1 + TOLERANCE} / (fade + ${1 + TOLERANCE});
  let texel = terrain.bounds.zw / vec2<f32>(textureDimensions(terrain_map));
  let texelShare =
    ${SHORTEST_STEP_TEXELS} * max(texel.x, texel.y) * terrainVisibility_getPlace(point).z / length(ray);
  var share = select(min(rayEnd, freeDistance / length(ray)), rayEnd, freeDistance < 0.0);
  var lastShare = share;
  var lastClearance = 0.0;
  // At the near plane, the ray can be below the ground. This ground does not show from below, and hides
  // nothing, until the ray comes out of it.
  var isAboveGround = highShare <= nearShare || freeDistance >= 0.0;
  var i = select(-${MAX_STEPS_BELOW_GROUND}, 0, isAboveGround);
  var startsAboveGround = isAboveGround;
  let firstSteps = select(${SECOND_SEARCH_STEP}, 1.0, freeDistance < 0.0);
  for (; i < ${MAX_STEPS} && share > fadeStart; i++) {
    var clearance = terrainVisibility_getClearance(point + share * ray, seaLevel, !isAboveGround);
    if (isAboveGround && clearance < 0.0) {
      terrainVisibility_direction = normalize(ray);
      terrainVisibility_freeDistance = select(-1.0, lastShare * length(ray), startsAboveGround);
      if (share > fadeEnd) {
        return 0.0;
      }
      // The ray meets the ground between the last two steps.
      for (var j = 0; j < ${REFINEMENTS}; j++) {
        let middle = 0.5 * (share + lastShare);
        let middleClearance = terrainVisibility_getClearance(point + middle * ray, seaLevel, false);
        if (middleClearance < 0.0) {
          share = middle;
          clearance = middleClearance;
        } else {
          lastShare = middle;
          lastClearance = middleClearance;
        }
      }
      share = mix(share, lastShare, clearance / (clearance - lastClearance));
      return 1.0 - clamp(fade * share / (1.0 - share) - ${TOLERANCE}, 0.0, 1.0);
    }
    if (!isAboveGround && clearance >= 0.0) {
      isAboveGround = true;
      startsAboveGround = i == -${MAX_STEPS_BELOW_GROUND};
      i = 0;
    }
    lastShare = share;
    lastClearance = clearance;
    let shareOfRay = select(${SHORTEST_STEP_BELOW_GROUND}, ${SHORTEST_STEP_OF_RAY}, isAboveGround);
    let shortestStep = max(
      firstSteps * max(texelShare, min(rayEnd * shareOfRay, share * ${SHORTEST_STEP_OF_WAY})),
      select((share - fadeStart) / f32(${MAX_STEPS} - i), 0.0, i < ${MAX_STEPS / 2})
    );
    share -= max(abs(clearance) / (${STEEPNESS} * length(ray)), shortestStep);
  }
  return 1.0;
}
`;

/**
 * Looks for the ground between an anchor and the viewer, in the height map of deck.gl's `TerrainEffect`.
 * The anchor has its own height from the same texture, so that a coarse height map does not hide an anchor
 * that is on the ground.
 *
 * The shader needs no other texture, no attribute and no uniform block: a translated label on a terrain has
 * 12 blocks, the most that WebGPU and WebGL 2 allow. deck.gl uses `terrain.heightRange` only while it draws
 * the height map. In the other passes, `TerrainVisibilityEffect` gives it the fade of a point at a
 * clip-space w of 1, and the height of the highest ground in common units.
 *
 * A symbol that a translation moves keeps the height of the ground at its old place, as in MapLibre GL JS.
 * `CircleTranslateExtension` puts a circle on the ground of its new place (`isOnNewGround`). A symbol can also
 * have a height above the ground (`symbol-height-offset`), which is the height of its position.
 *
 * deck.gl knows the ground at the place of a symbol in the data only. A symbol that is drawn on the next copy
 * of the world (see `worldCopyModule`) does not fade.
 */
const createTerrainVisibilityPlugin = (
  name: string,
  {minOpacity, isOnNewGround, hasWorldCopies}: {
    minOpacity: number;
    isOnNewGround: boolean;
    hasWorldCopies: boolean;
  }
): ShaderPlugin => {
  const isInOwnWorld = hasWorldCopies ? ' && worldCopy_offset == 0.0' : '';
  return {
  name,
  module: {
    name,
    dependencies: hasWorldCopies ? [project, worldCopyModule] : [project],
    source: WGSL_FUNCTIONS
  },
  interStageVariables: {terrainVisibility_opacity: {type: 'f32', interpolation: 'flat'}},
  injections: [
    // After the module of the terrain.
    {stage: 'vertex', target: '#decl', glsl: GLSL_FUNCTIONS},
    {
      stage: 'vertex',
      target: 'DECKGL_FILTER_GL_POSITION',
      // After all changes of the position.
      order: 2,
      glsl: /* glsl */ `
  terrainVisibility_opacity = 1.0;
  if (terrain.heightRange.x > 0.0 && terrain.mode == TERRAIN_MODE_USE_HEIGHT_MAP${isInOwnWorld}) {
    vec3 anchor = project_position(vec3(geometry.worldPosition.xy, 0.0));
    float height = terrainVisibility_getAltitude(project_position(geometry.worldPosition)) -
      terrainVisibility_getAltitude(anchor);
    float ground = terrainVisibility_getGround(anchor);
#ifdef FILL_TRANSLATE
    if (fillTranslate.offset != vec2(0.0)) {
      anchor = fillTranslate_getPosition(vec4(anchor, 1.0)).xyz;
      ${isOnNewGround ? 'ground = terrainVisibility_getGround(anchor);' : ''}
    }
#endif
    float seaLevel = terrainVisibility_getAltitude(anchor);
    anchor += (ground + height) * terrainVisibility_getUp(anchor);
    float depth = project_common_position_to_clipspace(vec4(anchor, 1.0)).w;
    float fade = terrain.heightRange.x / depth;
    // Past the far plane, a symbol does not show.
    bool isHidden = position.z > position.w;
    float opacity = isHidden ? 1.0 : terrainVisibility_getOpacity(anchor, seaLevel, fade, -1.0);
    if (opacity <= 0.95) {
      // MapLibre GL JS also reads the depth of the ground 0.01 higher in the clip space. If this ray is above
      // the first one, ground that does not reach the first ray does not hide it. Then the second search starts
      // where the first ray was free, if this place is known. The point can be farther from the ground in front
      // of it. In other cases, the second search looks at the complete ray.
      vec3 forward = terrainVisibility_getAxis(3);
      forward = forward == vec3(0.0) ? terrainVisibility_getAxis(2) : forward;
      vec3 up = cross(terrainVisibility_getAxis(0), forward);
      vec3 above = anchor + up * 0.01 * depth / dot(up, terrainVisibility_getAxis(1));
      vec3 offset = above - anchor;
      vec3 side = offset - dot(offset, terrainVisibility_direction) * terrainVisibility_direction;
      bool isHigher = dot(side, terrainVisibility_getUp(anchor)) >= 0.0;
      float freeDistance = terrainVisibility_freeDistance;
      freeDistance = isHigher && freeDistance >= 0.0 ? freeDistance + length(offset) : -1.0;
      terrainVisibility_opacity =
        0.5 * (opacity + terrainVisibility_getOpacity(above, seaLevel, fade, freeDistance));
    }
    if (terrainVisibility_opacity < ${minOpacity}) {
      position = vec4(0.0, 0.0, 2.0, 1.0);
    }
  }
`,
      wgsl: /* wgsl */ `
  terrainVisibility_opacity = 1.0;
  if (terrain.heightRange.x > 0.0 && terrain.mode == TERRAIN_MODE_USE_HEIGHT_MAP${isInOwnWorld}) {
    var anchor = project_position_vec3_f32(vec3<f32>(geometry.worldPosition.xy, 0.0));
    let height = terrainVisibility_getAltitude(project_position_vec3_f32(geometry.worldPosition)) -
      terrainVisibility_getAltitude(anchor);
    var ground = terrainVisibility_getGround(anchor);
#ifdef FILL_TRANSLATE
    if (any(fillTranslate.offset != vec2<f32>(0.0))) {
      anchor = fillTranslate_getPosition(vec4<f32>(anchor, 1.0)).xyz;
      ${isOnNewGround ? 'ground = terrainVisibility_getGround(anchor);' : ''}
    }
#endif
    let seaLevel = terrainVisibility_getAltitude(anchor);
    anchor += (ground + height) * terrainVisibility_getUp(anchor);
    let depth = project_common_position_to_clipspace(vec4<f32>(anchor, 1.0)).w;
    let fade = terrain.heightRange.x / depth;
    var opacity = 1.0;
    // Past the far plane, a symbol does not show.
    if ((*position).z <= (*position).w) {
      opacity = terrainVisibility_getOpacity(anchor, seaLevel, fade, -1.0);
    }
    if (opacity <= 0.95) {
      // MapLibre GL JS also reads the depth of the ground 0.01 higher in the clip space. If this ray is above
      // the first one, ground that does not reach the first ray does not hide it. Then the second search starts
      // where the first ray was free, if this place is known. The point can be farther from the ground in front
      // of it. In other cases, the second search looks at the complete ray.
      var forward = terrainVisibility_getAxis(3);
      forward = select(forward, terrainVisibility_getAxis(2), all(forward == vec3<f32>(0.0)));
      let up = cross(terrainVisibility_getAxis(0), forward);
      let above = anchor + up * 0.01 * depth / dot(up, terrainVisibility_getAxis(1));
      let offset = above - anchor;
      let side = offset - dot(offset, terrainVisibility_direction) * terrainVisibility_direction;
      let isHigher = dot(side, terrainVisibility_getUp(anchor)) >= 0.0;
      var freeDistance = terrainVisibility_freeDistance;
      freeDistance = select(-1.0, freeDistance + length(offset), isHigher && freeDistance >= 0.0);
      terrainVisibility_opacity =
        0.5 * (opacity + terrainVisibility_getOpacity(above, seaLevel, fade, freeDistance));
    }
    if (terrainVisibility_opacity < ${minOpacity}) {
      *position = vec4<f32>(0.0, 0.0, 2.0, 1.0);
    }
  }
`
    },
    {
      stage: 'fragment',
      target: 'DECKGL_FILTER_COLOR',
      // After the highlight of a picked symbol. A pick does not change.
      order: 100,
      glsl: `
  if (!bool(picking.isActive)) {
    color.a *= terrainVisibility_opacity;
  }
`,
      wgsl: `
  if (picking.isActive <= 0.5) {
#ifdef CIRCLE_EDGE
    // The WGSL shader of a circle adds the highlight after this hook, and the coverage after the highlight.
    circleEdge_coverage *= terrainVisibility_opacity;
#else
    (*color).a *= terrainVisibility_opacity;
#endif
  }
`
    }
  ]
  };
};

const SYMBOL_PLUGIN = createTerrainVisibilityPlugin('symbolTerrainVisibility', {
  minOpacity: MIN_SYMBOL_OPACITY,
  isOnNewGround: false,
  hasWorldCopies: true
});
const CIRCLE_PLUGIN = createTerrainVisibilityPlugin('circleTerrainVisibility', {
  minOpacity: MIN_CIRCLE_OPACITY,
  isOnNewGround: true,
  hasWorldCopies: false
});

/**
 * The fade of a point at a clip-space w of 1 in a viewport: how much its opacity changes for a change of the
 * distance to the viewer, as a share of this distance. For a point at another w, it is this value over w.
 */
export function getTerrainFade(viewport: Viewport): number {
  const {projectionMatrix} = viewport;
  if (projectionMatrix[11] === 0) {
    // In an orthographic view, all points have the fade of the center of a map.
    return (FADE * PARALLEL_RAY_LENGTH) / CENTER_DISTANCE ** 2;
  }
  // The number of units of w in a height of the view.
  return (FADE * 2 * getSymbolReferenceDepth(viewport)) / projectionMatrix[5];
}

/** Whether deck.gl draws a layer into its height map: a tile of a terrain, or a terrain of the application. */
function isTerrainLayer(layer: Layer): boolean {
  const {operation} = layer.props as {operation?: string};
  return Boolean(operation?.includes('terrain')) && !layer.isComposite;
}

/** The mesh of a tile of a `TerrainTileLayer`, or null for another layer. */
function getTerrainMesh(layer: Layer): TerrainMesh | null {
  const {mesh} = layer.props as {mesh?: Partial<TerrainMesh> | null};
  return mesh?.header && mesh.origin && mesh.elevationRange ? (mesh as TerrainMesh) : null;
}

/** The highest ground that the layers of a terrain draw in a viewport, in common units. */
function getHighestGround(layers: Layer[], viewport: Viewport, renderPass: string): number {
  let highest = 0;
  for (const layer of layers) {
    const parent = layer.parent as CompositeLayer | null;
    const mesh = getTerrainMesh(layer);
    if (!mesh) {
      return UNKNOWN_HEIGHT;
    }
    if (parent?.filterSubLayer({layer, viewport, isPicking: false, renderPass})) {
      const {header, origin, elevationRange} = mesh;
      for (const [, latitude] of header.boundingBox) {
        const scale = getHeightScale(viewport, latitude + origin[1]);
        highest = Math.max(highest, elevationRange[1] * scale);
      }
    }
  }
  return highest * viewport.distanceScales.unitsPerMeter[2];
}

/**
 * Whether a layer draws symbols or circles, each at one place on the ground, and has the extension that
 * fades them.
 */
function canFade(layer: Layer): boolean {
  return (
    (layer instanceof IconLayer ||
      layer instanceof ScatterplotLayer ||
      layer instanceof TextBackgroundLayer) &&
    hasTerrainVisibility(layer.props.extensions)
  );
}

/**
 * Gives the shaders of `TerrainVisibilityExtension` the fade and the highest ground of each view. A ray
 * above the highest ground needs no search. Each deck has its own effect.
 */
export class TerrainVisibilityEffect implements Effect {
  id = 'basemap-terrain-visibility';
  props = null;
  useInPicking = true;
  /** The fade and the highest ground, by the id of the view. */
  private views = new Map<string, [fade: number, highestGround: number]>();

  setup(): void {}

  cleanup(): void {
    this.views.clear();
  }

  preRender({layers, viewports, pass}: PreRenderOptions): void {
    const isPicking = pass.startsWith('picking');
    const terrainLayers = layers.filter(isTerrainLayer);
    // deck.gl does not draw the height map in a pick, or without a terrain: the ground is that of the last frame.
    // It draws each of its canvases on its own, so that the last frame can be without the view.
    const isSameGround = isPicking || terrainLayers.length === 0;
    // A pick is in one of the views.
    const views: typeof this.views = new Map(isPicking ? this.views : null);
    for (const viewport of viewports) {
      const highestGround = isSameGround
        ? (this.views.get(viewport.id)?.[1] ?? UNKNOWN_HEIGHT)
        : getHighestGround(terrainLayers, viewport, pass);
      views.set(viewport.id, [getTerrainFade(viewport), highestGround]);
    }
    this.views = views;
  }

  getShaderModuleProps(layer: Layer): {terrain: {heightMapRange: [number, number]}} | null {
    const view = canFade(layer) && this.views.get(layer.context.viewport.id);
    return view ? {terrain: {heightMapRange: view}} : null;
  }
}

/**
 * Fades labels, icons and circles behind the ground of a `terrain`, and hides them farther behind it, as
 * MapLibre GL JS does. A hidden symbol is not picked. It keeps its place in the collision detection, as in
 * MapLibre GL JS. The layers also need deck.gl's `TerrainExtension`, which moves them to the height of the
 * ground, and the deck needs a `TerrainVisibilityEffect`. In other layers, the extension does nothing.
 */
export class TerrainVisibilityExtension extends LayerExtension {
  static extensionName = 'TerrainVisibilityExtension';

  getShaders(this: Layer) {
    const plugin = this instanceof ScatterplotLayer ? CIRCLE_PLUGIN : SYMBOL_PLUGIN;
    return canFade(this) ? {plugins: [plugin]} : null;
  }
}

/** One extension for every layer, so that deck.gl does not see their extensions change. */
export const TERRAIN_VISIBILITY_EXTENSION = new TerrainVisibilityExtension();

/** Whether the extensions of a layer fade its symbols and circles behind the ground. */
export function hasTerrainVisibility(extensions: LayerExtension[] = []): boolean {
  return extensions.some(extension => extension instanceof TerrainVisibilityExtension);
}
