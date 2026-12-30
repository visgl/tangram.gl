// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {Viewport} from '@deck.gl/core';
import type {ShaderModule, ShaderPlugin} from '@luma.gl/shaders';
import {isGlobeViewport} from './is-globe-viewport';
import {lngLatToMercatorWorld, MERCATOR_WORLD_SIZE} from './projected-viewport';
import {getScreenRays, type ScreenRays} from './screen-rays';

// The background of a globe has patches of 10 degrees. A patch is flat: its middle is about 1/260 of the
// radius below the sphere, which is hundreds of pixels at a high zoom. The coordinates of an image that
// the GPU interpolates on such a patch show the image too small, and at another place.
//
// So this plugin does not use the patches. It finds the point of the sphere that a pixel shows, and
// places the image by the distance of that point, on the Web Mercator map, from a point near the center
// of the view. Both are close together, so 32-bit numbers are exact enough at each zoom.

const UNIFORMS = {
  // The rays of the pixels (see `ScreenRays`), from the reference point
  origin: 'vec3<f32>',
  originX: 'vec3<f32>',
  originY: 'vec3<f32>',
  ray: 'vec3<f32>',
  rayX: 'vec3<f32>',
  rayY: 'vec3<f32>',
  // The direction from the center of the globe to the reference point
  up: 'vec3<f32>',
  // The radius of the globe, or 0 in a flat view
  radius: 'f32',
  // The Web Mercator position of the reference point, without whole repeats of the images
  start: 'vec2<f32>'
} as const;

const BLOCK_GLSL = /* glsl */ `\
layout(std140) uniform globePatternUniforms {
  vec3 origin;
  vec3 originX;
  vec3 originY;
  vec3 ray;
  vec3 rayX;
  vec3 rayY;
  vec3 up;
  float radius;
  vec2 start;
} globePattern;
`;

/** The common units of the Web Mercator map in a radian of longitude. */
const UNITS_PER_RADIAN = (MERCATOR_WORLD_SIZE / (2 * Math.PI)).toFixed(6);

const globePatternCoordinatesModule: ShaderModule = {
  name: 'globePattern',
  vs: BLOCK_GLSL,
  fs: `\
${BLOCK_GLSL}
/** The way on the Web Mercator map from the reference point to a pixel, east and north. */
vec2 globePattern_getDistance(vec2 screen) {
  vec3 origin = globePattern.origin + globePattern.originX * screen.x + globePattern.originY * screen.y;
  vec3 ray = globePattern.ray + globePattern.rayX * screen.x + globePattern.rayY * screen.y;
  vec3 up = globePattern.up;
  float radius = globePattern.radius;
  float a = dot(ray, ray);
  float b = dot(origin, ray) + radius * dot(up, ray);
  float c = dot(origin, origin) + 2.0 * radius * dot(up, origin);
  // From the reference point to the near side of the sphere, as a share of the radius.
  vec3 point = (origin + ray * (c / (sqrt(max(b * b - a * c, 0.0)) - b))) / radius;
  float equatorial = dot(up.xy, up.xy);
  float longitude = atan(up.x * point.y - up.y * point.x, equatorial + dot(up.xy, point.xy));
  // atanh(sin(latitude)) is the Web Mercator position. This is the difference of two of them.
  float latitude = atanh(clamp(point.z / (equatorial - up.z * point.z), -0.999999, 0.999999));
  return vec2(longitude, latitude) * ${UNITS_PER_RADIAN};
}
`,
  source: /* wgsl */ `\
struct GlobePatternUniforms {
  origin: vec3<f32>,
  originX: vec3<f32>,
  originY: vec3<f32>,
  ray: vec3<f32>,
  rayX: vec3<f32>,
  rayY: vec3<f32>,
  up: vec3<f32>,
  radius: f32,
  start: vec2<f32>,
};

@group(0) @binding(auto) var<uniform> globePattern: GlobePatternUniforms;

// The same distance as in the GLSL shader.
fn globePattern_getDistance(screen: vec2<f32>) -> vec2<f32> {
  let origin = globePattern.origin + globePattern.originX * screen.x + globePattern.originY * screen.y;
  let ray = globePattern.ray + globePattern.rayX * screen.x + globePattern.rayY * screen.y;
  let up = globePattern.up;
  let radius = globePattern.radius;
  let a = dot(ray, ray);
  let b = dot(origin, ray) + radius * dot(up, ray);
  let c = dot(origin, origin) + 2.0 * radius * dot(up, origin);
  let point = (origin + ray * (c / (sqrt(max(b * b - a * c, 0.0)) - b))) / radius;
  let equatorial = dot(up.xy, up.xy);
  let longitude = atan2(up.x * point.y - up.y * point.x, equatorial + dot(up.xy, point.xy));
  let latitude = atanh(clamp(point.z / (equatorial - up.z * point.z), -0.999999, 0.999999));
  return vec2<f32>(longitude, latitude) * ${UNITS_PER_RADIAN};
}
`,
  uniformTypes: UNIFORMS
};

/**
 * The coordinates of each image at a pixel are its distance from the reference point times the first two
 * numbers of a variable, plus the last two. In a flat view, they are the last two, as the extension
 * interpolates them.
 */
const getVertexInjection = (declare: string, vec2: string, vec4: string) => `
  if (globePattern.radius > 0.0) {
    ${declare} globePattern_scale =
      ${vec2}(1.0, -1.0) / (fill.patternUnitScale * fillPatternScales * fillPatternFrames.zw);
    ${declare} globePattern_fromScale = globePattern_scale * fillFade_sizeRatio;
    globePattern_to = ${vec4}(
      globePattern_scale, fract(globePattern.start * globePattern_scale + fillPatternOffsets)
    );
    globePattern_from = ${vec4}(
      globePattern_fromScale,
      fract(globePattern.start * globePattern_fromScale + ${vec2}(0.0, fillFade_rowOffset))
    );
  } else {
    globePattern_to = ${vec4}(0.0, 0.0, fill_uv);
    globePattern_from = ${vec4}(0.0, 0.0, fillFade_uv);
  }
`;
const getFragmentInjection = (declare: string) => `
  fill_uv = globePattern_to.zw;
  fillFade_uv = globePattern_from.zw;
  if (globePattern.radius > 0.0) {
    ${declare} globePattern_distance =
      globePattern_getDistance(globePattern_position.xy / globePattern_position.z);
    fill_uv += globePattern_distance * globePattern_to.xy;
    fillFade_uv += globePattern_distance * globePattern_from.xy;
  }
`;

/**
 * Places the image of `FillPatternExtension`, and the image that it fades from, by the point of the globe
 * at each pixel. The coordinates of both must be variables of each shader, not ones between the stages.
 */
export const globePatternCoordinatesPlugin: ShaderPlugin = {
  name: 'globePattern',
  module: globePatternCoordinatesModule,
  interStageVariables: {
    // The position in clip space: x, y and w
    globePattern_position: {type: 'vec3<f32>'},
    globePattern_to: {type: 'vec4<f32>'},
    globePattern_from: {type: 'vec4<f32>'}
  },
  injections: [
    {
      stage: 'vertex',
      target: 'DECKGL_FILTER_GL_POSITION',
      // After the extension, which sets the coordinates at order 3 at the latest.
      order: 4,
      glsl: `globePattern_position = position.xyw;${getVertexInjection('vec2', 'vec2', 'vec4')}`,
      wgsl: `globePattern_position = (*position).xyw;${getVertexInjection('let', 'vec2<f32>', 'vec4<f32>')}`
    },
    {
      stage: 'fragment',
      target: '#main-start',
      // Before the extension reads the coordinates.
      order: -200,
      glsl: getFragmentInjection('vec2'),
      wgsl: getFragmentInjection('let')
    }
  ]
};

type Vector2 = [number, number];
type Vector3 = [number, number, number];

/** The uniforms of `globePatternCoordinatesPlugin`. See `UNIFORMS`. */
type GlobePatternUniforms = Omit<ScreenRays, 'depths' | 'isOrthographic'> & {up: Vector3; radius: number; start: Vector2};

/** The reference point has a place on the Web Mercator map. */
const MAX_REFERENCE_LATITUDE = 80;

/**
 * Returns the uniforms of a view. `frame` is a size, in common units, that has a whole number of each
 * image in it (see `FillStyleExtension.getCommonFrame`).
 */
export function getGlobePatternUniforms(
  viewport: Viewport & {longitude?: number; latitude?: number},
  frame?: Vector2 | null
): GlobePatternUniforms {
  const {depths, isOrthographic, ...rays} = getScreenRays(viewport);
  if (!isGlobeViewport(viewport)) {
    return {...rays, up: [0, 0, 1], radius: 0, start: [0, 0]};
  }
  const {longitude = 0, latitude = 0} = viewport;
  const reference = [
    longitude,
    Math.max(-MAX_REFERENCE_LATITUDE, Math.min(MAX_REFERENCE_LATITUDE, latitude))
  ];
  const position = viewport.projectPosition(reference);
  const radius = Math.hypot(...position);
  return {
    ...rays,
    origin: rays.origin.map((value, axis) => value - position[axis]) as Vector3,
    up: position.map(value => value / radius) as Vector3,
    radius,
    start: lngLatToMercatorWorld(reference).map((value, axis) =>
      frame ? value % frame[axis] : value
    ) as Vector2
  };
}
