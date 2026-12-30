// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {Viewport} from '@deck.gl/core';
import type {ShaderModule, ShaderPlugin} from '@luma.gl/shaders';
import {isGlobeViewport} from './is-globe-viewport';
import {lngLatToMercatorWorld, MERCATOR_WORLD_SIZE} from './projected-viewport';
import {getScreenRays} from './screen-rays';

// The background of a globe has patches of 10 degrees. A patch is flat: its middle is about 1/260 of the
// radius below the sphere, which is hundreds of pixels at a high zoom. The coordinates of an image that
// the GPU interpolates on such a patch show the image too small, and at another place. The triangles of
// a fill are smaller. But near a pole, the images are small there, and a triangle has many of them.
//
// So this plugin does not use the triangles. It finds the point of the sphere that a pixel shows, and
// places the image by the distance of that point, on the Web Mercator map, from a point near the center
// of the view. Both are close together, so 32-bit numbers are exact enough at each zoom.

/**
 * The uniforms of `globePatternCoordinatesPlugin`, in the block of deck.gl's pattern (`fill`). A block of
 * their own would be one more uniform buffer: WebGPU guarantees 12 for a shader stage, and a fill with
 * `fill-translate`, a terrain, shadows and a mask uses all of them.
 */
export const GLOBE_PATTERN_UNIFORM_TYPES = {
  // The rays of the pixels (see `ScreenRays`), from the reference point
  globeOrigin: 'vec3<f32>',
  globeOriginX: 'vec3<f32>',
  globeOriginY: 'vec3<f32>',
  globeRay: 'vec3<f32>',
  globeRayX: 'vec3<f32>',
  globeRayY: 'vec3<f32>',
  // The direction from the center of the globe to the reference point
  globeUp: 'vec3<f32>',
  // The radius of the globe, or 0 in a flat view
  globeRadius: 'f32',
  // The Web Mercator position of the reference point, without whole repeats of the images
  globeStart: 'vec2<f32>'
} as const;

/** The common units of the Web Mercator map in a radian of longitude. */
const UNITS_PER_RADIAN = (MERCATOR_WORLD_SIZE / (2 * Math.PI)).toFixed(6);

const globePatternCoordinatesModule: ShaderModule = {
  name: 'globePattern',
  fs: `\
/** The way on the Web Mercator map from the reference point to a pixel, east and north. */
vec2 globePattern_getDistance(vec2 screen) {
  vec3 origin = fill.globeOrigin + fill.globeOriginX * screen.x + fill.globeOriginY * screen.y;
  vec3 ray = fill.globeRay + fill.globeRayX * screen.x + fill.globeRayY * screen.y;
  vec3 up = fill.globeUp;
  float radius = fill.globeRadius;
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
// The same distance as in the GLSL shader.
fn globePattern_getDistance(screen: vec2<f32>) -> vec2<f32> {
  let origin = fill.globeOrigin + fill.globeOriginX * screen.x + fill.globeOriginY * screen.y;
  let ray = fill.globeRay + fill.globeRayX * screen.x + fill.globeRayY * screen.y;
  let up = fill.globeUp;
  let radius = fill.globeRadius;
  let a = dot(ray, ray);
  let b = dot(origin, ray) + radius * dot(up, ray);
  let c = dot(origin, origin) + 2.0 * radius * dot(up, origin);
  let point = (origin + ray * (c / (sqrt(max(b * b - a * c, 0.0)) - b))) / radius;
  let equatorial = dot(up.xy, up.xy);
  let longitude = atan2(up.x * point.y - up.y * point.x, equatorial + dot(up.xy, point.xy));
  let latitude = atanh(clamp(point.z / (equatorial - up.z * point.z), -0.999999, 0.999999));
  return vec2<f32>(longitude, latitude) * ${UNITS_PER_RADIAN};
}
`
};

/**
 * The coordinates of each image at a pixel are its distance from the reference point times the first two
 * numbers of a variable, plus the last two. In a flat view, they are the last two, as the extension
 * interpolates them.
 */
const getVertexInjection = (declare: string, vec2: string, vec4: string) => `
  if (fill.globeRadius > 0.0) {
    ${declare} globePattern_scale =
      ${vec2}(1.0, -1.0) / (fill.patternUnitScale * fillPatternScales * fillPatternFrames.zw);
    ${declare} globePattern_fromScale = globePattern_scale * fillFade_sizeRatio;
    globePattern_to = ${vec4}(
      globePattern_scale, fract(fill.globeStart * globePattern_scale + fillPatternOffsets)
    );
    globePattern_from = ${vec4}(
      globePattern_fromScale,
      fract(fill.globeStart * globePattern_fromScale + ${vec2}(0.0, fillFade_rowOffset))
    );
  } else {
    globePattern_to = ${vec4}(0.0, 0.0, fill_uv);
    globePattern_from = ${vec4}(0.0, 0.0, fillFade_uv);
  }
`;
const getFragmentInjection = (declare: string) => `
  fill_uv = globePattern_to.zw;
  fillFade_uv = globePattern_from.zw;
  if (fill.globeRadius > 0.0) {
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

/** The values of `GLOBE_PATTERN_UNIFORM_TYPES`. */
type GlobePatternUniforms = {
  [Name in keyof typeof GLOBE_PATTERN_UNIFORM_TYPES]: Name extends 'globeRadius'
    ? number
    : Name extends 'globeStart'
      ? Vector2
      : Vector3;
};

/** The reference point has a place on the Web Mercator map. */
const MAX_REFERENCE_LATITUDE = 80;

/**
 * Returns the uniforms of a view. `frame` is a size, in common units, that has a whole number of each
 * image in it (see `FillStyleExtension.getCommonFrame`). `translate` is the way that the polygons moved on
 * the Web Mercator map, east and north in common units: the images move with them.
 */
export function getGlobePatternUniforms(
  viewport: Viewport & {longitude?: number; latitude?: number},
  frame?: Vector2 | null,
  translate: Readonly<Vector2> = [0, 0]
): GlobePatternUniforms {
  const {origin, originX, originY, ray, rayX, rayY} = getScreenRays(viewport);
  const rays = {
    globeOriginX: originX,
    globeOriginY: originY,
    globeRay: ray,
    globeRayX: rayX,
    globeRayY: rayY
  };
  if (!isGlobeViewport(viewport)) {
    return {...rays, globeOrigin: origin, globeUp: [0, 0, 1], globeRadius: 0, globeStart: [0, 0]};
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
    globeOrigin: origin.map((value, axis) => value - position[axis]) as Vector3,
    globeUp: position.map(value => value / radius) as Vector3,
    globeRadius: radius,
    globeStart: lngLatToMercatorWorld(reference).map((value, axis) => {
      const start = value - translate[axis];
      return frame ? start % frame[axis] : start;
    }) as Vector2
  };
}
