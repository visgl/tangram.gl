// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// deck.gl-community
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {LayerExtension} from '@deck.gl/core';
import type {Layer} from '@deck.gl/core';
import type {ShaderInjection, ShaderPlugin} from '@luma.gl/shaders';
import {getLayerWallDistances} from './fill-extrusion-pattern-extension';
import {FILL_PATTERN_BUFFER_GROUP} from './fill-style-extensions';
import {getFlatPositionProjector} from './flat-positions';
import type {PaintByZoom} from './paint-by-zoom';
import {type CornerRounding, getTileWallPlane, getWallTurns} from './rounded-corners';
import {createShaderInjectionPlugin} from './shader-injection-plugin';
import {getLayerPaintZoom} from './zoom-paint-extension';

/** The tint of extrusions without `fillExtrusionColorAtZoom`. */
const NO_TINT = [1, 1, 1, 1];

/** A style's `light`, evaluated at one zoom. */
export type FillExtrusionLight = {
  /** Whether the light turns with the map (`map`) or stays fixed on the screen (`viewport`). */
  anchor: 'map' | 'viewport';
  /** Radial coordinate, azimuthal angle and polar angle, in degrees, as in the style spec. */
  position: [number, number, number];
  /** RGB in 0-1. */
  color: [number, number, number];
  /** 0-1. */
  intensity: number;
  /** RGB in 0-1, or null for `color`. */
  ambientColor: [number, number, number] | null;
  /** 0-1, or null for `1 - intensity`. */
  ambientIntensity: number | null;
};

/** The style spec's default `light`. */
export const DEFAULT_FILL_EXTRUSION_LIGHT: FillExtrusionLight = Object.freeze({
  anchor: 'viewport',
  position: Object.freeze([1.15, 210, 30]),
  color: Object.freeze([1, 1, 1]),
  intensity: 0.5,
  ambientColor: null,
  ambientIntensity: null
}) as FillExtrusionLight;

type FillExtrusionLightingProps = {
  /** The light's direction in deck.gl's common space (x east, y north, z up), and intensity. */
  lightDirectionIntensity: [number, number, number, number];
  /** The light's color, and 1 when the walls darken toward the ground, else 0. */
  lightColorGradient: [number, number, number, number];
  /** See `getFillExtrusionAmbientLight`. */
  lightAmbient: [number, number, number, number];
  /** Multiplies the color of the extrusions. The alpha is not used. */
  colorTint: number[];
  /** See `getWallOcclusion`. Only with the option `wallOcclusion`. */
  wallOcclusion?: [number, number];
};

/**
 * Returns the light vector that deck.gl's normals, in common space (x east, y north, z up), are
 * shaded against, as MapLibre GL JS shades its own. MapLibre takes the light's spherical position
 * in tile coordinates (y south) and turns it by the map's bearing when the light is anchored to
 * the viewport. It keeps the light's radial length, which it does not normalize. Its wall normals
 * point into the buildings: `_generateSideFaces` takes the perpendicular `(-y, x)` of each edge
 * of a ring that is clockwise in tile coordinates. deck.gl's point out, so the horizontal part of
 * the light is reversed for them: x is negated, and y, negated from tile to common space, is
 * negated back.
 */
export function getFillExtrusionLightDirection(
  light: FillExtrusionLight,
  bearing: number
): [number, number, number] {
  const [radius, azimuthalDegrees, polarDegrees] = light.position;
  const azimuthal = ((azimuthalDegrees + 90) * Math.PI) / 180;
  const polar = (polarDegrees * Math.PI) / 180;
  let x = radius * Math.cos(azimuthal) * Math.sin(polar);
  let y = radius * Math.sin(azimuthal) * Math.sin(polar);
  const z = radius * Math.cos(polar);
  if (light.anchor === 'viewport') {
    const angle = (bearing * Math.PI) / 180;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    [x, y] = [cos * x - sin * y, sin * x + cos * y];
  }
  return [-x, y, z];
}

/**
 * Returns the light that reaches all faces, RGB, and how much of the complementary color of the
 * light the faces show at least. As in MapLibre GL JS, `ambient-color` is `color` and
 * `ambient-intensity` is `1 - intensity` where the style does not set them, and only a style that
 * sets neither has the minimum color.
 */
export function getFillExtrusionAmbientLight({
  color,
  intensity,
  ambientColor,
  ambientIntensity
}: FillExtrusionLight): [number, number, number, number] {
  const [r, g, b] = ambientColor ?? color;
  const strength = ambientIntensity ?? 1 - intensity;
  const hasAmbientLight = Boolean(ambientColor) || Number.isFinite(ambientIntensity);
  return [r * strength, g * strength, b * strength, hasAmbientLight ? 0 : 0.3];
}

/**
 * How much ambient light the ground takes from the foot of a wall, 0-1, and the inverse of the height
 * in meters where this ends. As in MapLibre GL JS, an intensity or a radius of 0 changes nothing.
 */
export function getWallOcclusion([intensity, radius]: readonly number[]): [number, number] {
  return intensity > 0 && radius > 0 ? [Math.min(intensity, 1), 1 / radius] : [0, 0];
}

const UNIFORM_TYPES = {
  lightDirectionIntensity: 'vec4<f32>',
  lightColorGradient: 'vec4<f32>',
  lightAmbient: 'vec4<f32>',
  colorTint: 'vec4<f32>'
} as const;
const OCCLUSION_UNIFORM_TYPES = {...UNIFORM_TYPES, wallOcclusion: 'vec2<f32>'} as const;

const UNIFORMS = /* glsl */ `\
layout(std140) uniform fillExtrusionLightingUniforms {
  vec4 lightDirectionIntensity;
  vec4 lightColorGradient;
  vec4 lightAmbient;
  vec4 colorTint;
#ifdef FILL_EXTRUSION_WALL_OCCLUSION
  vec2 wallOcclusion;
#endif
} fillExtrusionLighting;
`;

/**
 * MapLibre GL JS's `fill-extrusion` shading (`fill_extrusion.vertex.glsl`): a directional light
 * whose strength rises with the color's darkness, an ambient light, and walls that darken
 * toward the ground when `fill-extrusion-vertical-gradient` is on. `t` is 1 at the top of a wall
 * and 0 at its bottom; `base` and `height` are the extrusion's, in meters. With
 * `FILL_EXTRUSION_PATTERN` (`fill_extrusion_pattern.vertex.glsl`), the color is a pattern's: it is
 * multiplied by the light of a white surface whose brightness counts as 0.5.
 *
 * With `FILL_EXTRUSION_WALL_OCCLUSION`, `fillExtrusionLighting_ambientShare` multiplies the ambient light.
 */
const SHADE = /* glsl */ `\
#ifdef FILL_EXTRUSION_WALL_OCCLUSION
float fillExtrusionLighting_ambientShare = 1.0;
#endif

vec3 fillExtrusionLighting_shade(vec3 color, vec3 normal, bool isWall, float t, float base, float height) {
  vec3 lightDirection = fillExtrusionLighting.lightDirectionIntensity.xyz;
  float intensity = fillExtrusionLighting.lightDirectionIntensity.w;
  vec3 lightColor = fillExtrusionLighting.lightColorGradient.rgb;
  float verticalGradient = fillExtrusionLighting.lightColorGradient.a;

#ifdef FILL_EXTRUSION_PATTERN
  vec3 pattern = color;
  color = vec3(1.0);
  float colorValue = 0.5;
#else
  float colorValue = color.r * 0.2126 + color.g * 0.7152 + color.b * 0.0722;
  color += vec3(0.03);
#endif
  float directional = clamp(dot(normal, lightDirection), 0.0, 1.0);
  directional *= max(1.0 - colorValue + intensity, 1.0) - (1.0 - intensity);
  vec3 ambient = fillExtrusionLighting.lightAmbient.rgb;
#ifdef FILL_EXTRUSION_WALL_OCCLUSION
  ambient *= fillExtrusionLighting_ambientShare;
#endif
  vec3 lighting = ambient + directional * lightColor;
  if (isWall) {
    float gradient = clamp(
      (t + max(0.0, base)) * pow(max(0.0, height) / 150.0, 0.5),
      mix(0.7, 0.98, 1.0 - intensity),
      1.0
    );
    lighting *= (1.0 - verticalGradient) + verticalGradient * gradient;
  }
  vec3 light = clamp(
    color * lighting,
    fillExtrusionLighting.lightAmbient.a * (1.0 - lightColor),
    vec3(1.0)
  );
#ifdef FILL_EXTRUSION_PATTERN
  return pattern * light;
#else
  return light;
#endif
}
`;

/** The color of a vertex, from the extrusion's own color. */
const SHADE_VERTEX = /* glsl */ `fillExtrusionLighting_shade(
    color.rgb * fillExtrusionLighting.colorTint.rgb,
    fillExtrusionLighting_normal,
    fillExtrusionLighting_isWall,
    fillExtrusionLighting_t,
    fillExtrusionLighting_base,
    fillExtrusionLighting_height
  )`;

/**
 * The share of its intensity that the wall occlusion has at a height over the ground, in radii:
 * `(1 - height) ^ 1.5`, as in MapLibre GL JS.
 */
const getOcclusionShare = (height: string, declare: 'float' | 'let') => `
  ${declare} fillExtrusionLighting_nearness = 1.0 - clamp(${height}, 0.0, 1.0);
  ${declare} fillExtrusionLighting_occlusion =
    fillExtrusionLighting_nearness * sqrt(fillExtrusionLighting_nearness);
`;

/**
 * With `FILL_EXTRUSION_SMOOTH_WALLS`, the normal of a wall turns toward that of the next wall at
 * each of its ends (see `getWallTurns`), and the light of both ends mixes along the wall.
 */
const fillExtrusionLighting = createShaderInjectionPlugin({
  name: 'fillExtrusionLighting',
  inject: {
    'vs:#decl': `${UNIFORMS}${SHADE}
bool fillExtrusionLighting_isWall;
float fillExtrusionLighting_t;
float fillExtrusionLighting_base;
float fillExtrusionLighting_height;
#ifdef FILL_EXTRUSION_SMOOTH_WALLS
float fillExtrusionLighting_turn;
#endif
`,
    // The attributes are declared in the layer's own shaders, which only `main` follows.
    'vs:#main-start': /* glsl */ `
#ifdef IS_SIDE_VERTEX
  fillExtrusionLighting_isWall = true;
  fillExtrusionLighting_t = positions.y;
#ifdef FILL_EXTRUSION_SMOOTH_WALLS
  // Whether the vertex is at the start (0) or at the end (1) of the wall from vertex to vertex.
#if RING_WINDING_ORDER_CW == 1
  float fillExtrusionLighting_end = positions.x;
#else
  float fillExtrusionLighting_end = 1.0 - positions.x;
#endif
  fillExtrusionLighting_turn =
    mix(fillExtrusionWallEnds.x, fillExtrusionWallEnds.y, fillExtrusionLighting_end);
#endif
#else
  fillExtrusionLighting_isWall = false;
  fillExtrusionLighting_t = 1.0;
#endif
  // Polygons are raised to fill-extrusion-base, and extruded from there by the rest of the height.
  fillExtrusionLighting_base = vertexPositions.z;
  fillExtrusionLighting_height = vertexPositions.z + elevations;
`,
    // The layer is drawn unlit (see `draw`), so color is the extrusion's own.
    'vs:DECKGL_FILTER_COLOR': /* glsl */ `
  // The light is placed relative to the ground under the building: east, north and up. On a
  // globe, deck.gl turns a roof's normal into globe space (project_normal), but leaves the walls
  // of longitude/latitude polygons in east and north (project_offset_normal). A roof faces up. The
  // north part of a wall's normal comes from its degrees of longitude, which are shorter than
  // those of latitude away from the equator.
  vec3 fillExtrusionLighting_normal = geometry.normal;
  if (project.projectionMode == PROJECTION_MODE_GLOBE) {
    fillExtrusionLighting_normal = fillExtrusionLighting_isWall
      ? normalize(geometry.normal * vec3(1.0, cos(radians(geometry.worldPosition.y)), 1.0))
      : vec3(0.0, 0.0, 1.0);
  }
#ifdef FILL_EXTRUSION_SMOOTH_WALLS
  if (fillExtrusionLighting_isWall) {
    vec2 fillExtrusionLighting_x =
      vec2(cos(fillExtrusionLighting_turn), sin(fillExtrusionLighting_turn));
    fillExtrusionLighting_normal.xy =
      mat2(fillExtrusionLighting_x, vec2(-fillExtrusionLighting_x.y, fillExtrusionLighting_x.x)) *
      fillExtrusionLighting_normal.xy;
  }
#endif
#ifdef FILL_EXTRUSION_WALL_OCCLUSION
  fillExtrusionLighting_ambientShare = 0.0;
  vec3 fillExtrusionLighting_direct = ${SHADE_VERTEX};
  fillExtrusionLighting_ambientShare = 1.0;
#endif
  color.rgb = ${SHADE_VERTEX};
#ifdef FILL_EXTRUSION_WALL_OCCLUSION
  fillExtrusionLighting_occluded = vec4(
    (fillExtrusionLighting_direct - color.rgb) * fillExtrusionLighting.wallOcclusion.x,
    fillExtrusionLighting_isWall
      ? fillExtrusionLighting.wallOcclusion.y *
        mix(fillExtrusionLighting_base, fillExtrusionLighting_height, fillExtrusionLighting_t)
      : 1.0
  );
#endif
`
  },
  uniformTypes: UNIFORM_TYPES
});

/**
 * `fill-extrusion-ambient-occlusion-wall-intensity` and `-radius` (`WALL_AMBIENT_OCCLUSION` in the shaders
 * of MapLibre GL JS): near the ground, the walls lose the ambient part of their light. The vertex stage gives
 * the change of the color at the ground, and the height over the ground in radii. On a terrain, deck.gl
 * raises each vertex by the ground below it, so the height is that of the extrusion too.
 */
const occludedFillExtrusionLighting: ShaderPlugin = {
  ...fillExtrusionLighting,
  module: {...fillExtrusionLighting.module!, uniformTypes: OCCLUSION_UNIFORM_TYPES},
  interStageVariables: {fillExtrusionLighting_occluded: {type: 'vec4<f32>'}},
  injections: [
    ...(fillExtrusionLighting.injections as ShaderInjection[]),
    {
      stage: 'fragment',
      target: 'DECKGL_FILTER_COLOR',
      // Before `FillExtrusionPatternExtension` keeps the light for its image.
      order: -2,
      glsl: `${getOcclusionShare('fillExtrusionLighting_occluded.a', 'float')}
  color.rgb += fillExtrusionLighting_occluded.rgb * fillExtrusionLighting_occlusion;
`
    }
  ]
};

/**
 * What smooth walls read at their two ends: in x and y, how far the normal turns there (see
 * `getWallTurns`). With a pattern, z and w are the distances along the ring (see `getLayerWallDistances`):
 * two attributes would leave no room for a filter of the application.
 */
const getWallEndsInput = (hasPattern: boolean): ShaderPlugin['vertexInputs'] => ({
  fillExtrusionWallEnds: hasPattern ? 'vec4<f32>' : 'vec2<f32>'
});

/** The light's angle to the face with a normal: `clamp(dot(normal, light direction), 0, 1)`. */
const DIRECTIONAL_WGSL = (normal: string) =>
  `clamp(dot(${normal}, fillExtrusionLighting.lightDirectionIntensity.xyz), 0.0, 1.0)`;

/**
 * The WGSL of `fillExtrusionLighting`. deck.gl's WGSL extrusions have no vertex color hook, so the
 * color is shaded in the fragment stage, with MapLibre's per-vertex result: the vertex stage passes
 * the light's angle to the face and the wall gradient at the bottom and top of the wall, and the
 * fragment stage shades the color at both and interpolates between them by the height up the wall,
 * as the vertex colors of a wall are interpolated. A face has one color. It has one normal too, but
 * with `smoothWalls`, a wall has one at each side, and the fragment stage interpolates between the
 * colors of three corners.
 *
 * With `wallOcclusion`, the gradients have a fourth value, the height over the ground in radii, so that
 * no location is added. The fragment stage shades the color with and without the ambient light (see
 * `occludedFillExtrusionLighting`).
 */
function createLightingWGSL({
  smoothWalls,
  wallOcclusion
}: Pick<LightingOptions, 'smoothWalls' | 'wallOcclusion'>): ShaderPlugin {
  const gradientsType = wallOcclusion ? 'vec4<f32>' : 'vec3<f32>';
  const shadeFace = /* wgsl */ `fillExtrusionLighting_shadeFace(
      (*color).rgb * fillExtrusionLighting.colorTint.rgb,
      fillExtrusionLighting_directional,
      fillExtrusionLighting_gradients.xyz
    )`;
  return {
    name: 'fillExtrusionLighting',
    module: {
      name: 'fillExtrusionLighting',
      source: /* wgsl */ `\
struct FillExtrusionLightingUniforms {
  lightDirectionIntensity: vec4<f32>,
  lightColorGradient: vec4<f32>,
  lightAmbient: vec4<f32>,
  colorTint: vec4<f32>,
#ifdef FILL_EXTRUSION_WALL_OCCLUSION
  wallOcclusion: vec2<f32>,
#endif
};

@group(0) @binding(auto) var<uniform> fillExtrusionLighting: FillExtrusionLightingUniforms;

var<private> fillExtrusionLighting_isWall: bool;
var<private> fillExtrusionLighting_base: f32;
var<private> fillExtrusionLighting_height: f32;
#ifdef FILL_EXTRUSION_SMOOTH_WALLS
var<private> fillExtrusionLighting_turns: vec2<f32>;
#endif
#ifdef FILL_EXTRUSION_WALL_OCCLUSION
var<private> fillExtrusionLighting_ambientShare: f32 = 1.0;
#endif

// The vertical gradient factor of the GLSL shade function, at a height t up the wall.
fn fillExtrusionLighting_gradient(t: f32) -> f32 {
  let intensity = fillExtrusionLighting.lightDirectionIntensity.w;
  let verticalGradient = fillExtrusionLighting.lightColorGradient.a;
  let gradient = clamp(
    (t + max(0.0, fillExtrusionLighting_base)) * pow(max(0.0, fillExtrusionLighting_height) / 150.0, 0.5),
    mix(0.7, 0.98, 1.0 - intensity),
    1.0
  );
  return (1.0 - verticalGradient) + verticalGradient * gradient;
}

// The light's angle to a wall whose normal has turned.
fn fillExtrusionLighting_turnedDirectional(normal: vec3<f32>, turn: f32) -> f32 {
  let turned = vec3<f32>(
    normal.x * cos(turn) - normal.y * sin(turn),
    normal.x * sin(turn) + normal.y * cos(turn),
    normal.z
  );
  return ${DIRECTIONAL_WGSL('turned')};
}

// The GLSL shade function, for the light's angle to the face and a gradient factor.
fn fillExtrusionLighting_shade(color: vec3<f32>, directionalAngle: f32, gradient: f32) -> vec3<f32> {
  let intensity = fillExtrusionLighting.lightDirectionIntensity.w;
  let lightColor = fillExtrusionLighting.lightColorGradient.rgb;
#ifdef FILL_EXTRUSION_PATTERN
  let colorValue = 0.5;
  let surface = vec3<f32>(1.0);
#else
  let colorValue = color.r * 0.2126 + color.g * 0.7152 + color.b * 0.0722;
  let surface = color + vec3<f32>(0.03);
#endif
  let directional = (max(1.0 - colorValue + intensity, 1.0) - (1.0 - intensity)) * directionalAngle;
  var ambient = fillExtrusionLighting.lightAmbient.rgb;
#ifdef FILL_EXTRUSION_WALL_OCCLUSION
  ambient *= fillExtrusionLighting_ambientShare;
#endif
  let lighting = (ambient + directional * lightColor) * gradient;
  let light = clamp(
    surface * lighting,
    fillExtrusionLighting.lightAmbient.a * (1.0 - lightColor),
    vec3<f32>(1.0)
  );
#ifdef FILL_EXTRUSION_PATTERN
  return color * light;
#else
  return light;
#endif
}

#ifdef FILL_EXTRUSION_SMOOTH_WALLS
// The color between the corners of the face, which has the light's angles directional.x and
// directional.y at its two sides and the gradients of its bottom and top. As vertex colors, it
// changes in the two triangles of a wall, which share the edge from (0, 0) to (1, 1).
fn fillExtrusionLighting_shadeFace(
  color: vec3<f32>,
  directional: vec3<f32>,
  gradients: vec3<f32>
) -> vec3<f32> {
  let x = directional.z;
  let y = gradients.z;
  let isLower = x > y;
  return
    fillExtrusionLighting_shade(color, directional.x, gradients.x) * (1.0 - max(x, y)) +
    fillExtrusionLighting_shade(color, directional.y, gradients.y) * min(x, y) +
    fillExtrusionLighting_shade(
      color,
      select(directional.x, directional.y, isLower),
      select(gradients.y, gradients.x, isLower)
    ) * abs(x - y);
}
#else
// The color at the height gradients.z up the face, between the gradients at its bottom and top.
fn fillExtrusionLighting_shadeFace(
  color: vec3<f32>,
  directional: f32,
  gradients: vec3<f32>
) -> vec3<f32> {
  return mix(
    fillExtrusionLighting_shade(color, directional, gradients.x),
    fillExtrusionLighting_shade(color, directional, gradients.y),
    gradients.z
  );
}
#endif
`,
      uniformTypes: wallOcclusion ? OCCLUSION_UNIFORM_TYPES : UNIFORM_TYPES
    },
    interStageVariables: {
      // The light's angle to the face. With smooth walls, at the two sides of the face (x and y), and
      // the place between them (z).
      fillExtrusionLighting_directional: {type: smoothWalls ? 'vec3<f32>' : 'f32'},
      // The gradient factors at the bottom (x) and top (y) of the face, and the height up it (z). With
      // `wallOcclusion`, the height over the ground in radii (w).
      fillExtrusionLighting_gradients: {type: gradientsType}
    },
    injections: [
      {
        stage: 'vertex',
        target: '#main-start',
        // The attributes are the entry point's, as in the GLSL injection.
        wgsl: /* wgsl */ `
#ifdef NON_INSTANCED_MODEL
  fillExtrusionLighting_isWall = false;
  fillExtrusionLighting_gradients = ${gradientsType}(1.0);
#else
  fillExtrusionLighting_isWall = true;
  fillExtrusionLighting_gradients.z = attributes.positions.y;
#ifdef FILL_EXTRUSION_SMOOTH_WALLS
  fillExtrusionLighting_directional.z = attributes.positions.x;
  // The face starts at the start of the wall from vertex to vertex, or at its end.
  fillExtrusionLighting_turns =
    select(fillExtrusionWallEnds.yx, fillExtrusionWallEnds.xy, RING_WINDING_ORDER_CW);
#endif
#endif
  // Polygons are raised to fill-extrusion-base, and extruded from there by the rest of the height.
  fillExtrusionLighting_base = attributes.vertexPositions.z;
  fillExtrusionLighting_height = attributes.vertexPositions.z + attributes.elevations;
`
      },
      {
        stage: 'vertex',
        target: 'DECKGL_FILTER_GL_POSITION',
        wgsl: /* wgsl */ `
  // As in the GLSL injection: on a globe, a roof faces up, and a degree of longitude is shorter.
  var fillExtrusionLighting_normal = geometry.normal;
  if (project.projectionMode == PROJECTION_MODE_GLOBE) {
    if (fillExtrusionLighting_isWall) {
      let latitude = radians(geometry.worldPosition.y);
      fillExtrusionLighting_normal =
        normalize(geometry.normal * vec3<f32>(1.0, cos(latitude), 1.0));
    } else {
      fillExtrusionLighting_normal = vec3<f32>(0.0, 0.0, 1.0);
    }
  }
#ifdef FILL_EXTRUSION_SMOOTH_WALLS
  if (fillExtrusionLighting_isWall) {
    fillExtrusionLighting_directional.x = fillExtrusionLighting_turnedDirectional(
      fillExtrusionLighting_normal,
      fillExtrusionLighting_turns.x
    );
    fillExtrusionLighting_directional.y = fillExtrusionLighting_turnedDirectional(
      fillExtrusionLighting_normal,
      fillExtrusionLighting_turns.y
    );
  } else {
    fillExtrusionLighting_directional =
      vec3<f32>(${DIRECTIONAL_WGSL('fillExtrusionLighting_normal')}, 0.0, 0.0);
  }
#else
  fillExtrusionLighting_directional = ${DIRECTIONAL_WGSL('fillExtrusionLighting_normal')};
#endif
  if (fillExtrusionLighting_isWall) {
    fillExtrusionLighting_gradients.x = fillExtrusionLighting_gradient(0.0);
    fillExtrusionLighting_gradients.y = fillExtrusionLighting_gradient(1.0);
#ifdef FILL_EXTRUSION_WALL_OCCLUSION
    fillExtrusionLighting_gradients.w = fillExtrusionLighting.wallOcclusion.y * mix(
      fillExtrusionLighting_base,
      fillExtrusionLighting_height,
      fillExtrusionLighting_gradients.z
    );
#endif
  }
`
      },
      {
        stage: 'fragment',
        target: 'DECKGL_FILTER_COLOR',
        // The layer is drawn unlit (see `draw`), so color is the extrusion's own.
        wgsl: wallOcclusion
          ? /* wgsl */ `
  let fillExtrusionLighting_lit = ${shadeFace};
  fillExtrusionLighting_ambientShare = 0.0;
  let fillExtrusionLighting_direct = ${shadeFace};
${getOcclusionShare('fillExtrusionLighting_gradients.w', 'let')}
  *color = vec4<f32>(
    mix(
      fillExtrusionLighting_lit,
      fillExtrusionLighting_direct,
      fillExtrusionLighting_occlusion * fillExtrusionLighting.wallOcclusion.x
    ),
    (*color).a
  );
`
          : /* wgsl */ `
  *color = vec4<f32>(
    ${shadeFace},
    (*color).a
  );
`
      }
    ]
  };
}

const fillExtrusionLightingWGSL = createLightingWGSL({smoothWalls: false, wallOcclusion: false});
const smoothFillExtrusionLightingWGSL = createLightingWGSL({smoothWalls: true, wallOcclusion: false});
const occludedFillExtrusionLightingWGSL = createLightingWGSL({smoothWalls: false, wallOcclusion: true});
const smoothOccludedFillExtrusionLightingWGSL = createLightingWGSL({
  smoothWalls: true,
  wallOcclusion: true
});

/** The plugin for a device, without the vertex inputs of smooth walls. */
function getLightingPlugin(
  deviceType: string,
  {smoothWalls, wallOcclusion}: LightingOptions
): ShaderPlugin {
  if (deviceType !== 'webgpu') {
    return wallOcclusion ? occludedFillExtrusionLighting : fillExtrusionLighting;
  }
  if (wallOcclusion) {
    return smoothWalls ? smoothOccludedFillExtrusionLightingWGSL : occludedFillExtrusionLightingWGSL;
  }
  return smoothWalls ? smoothFillExtrusionLightingWGSL : fillExtrusionLightingWGSL;
}

/**
 * The material the extension draws with: deck.gl's lighting leaves the color as it is, for the
 * extension to shade.
 */
const UNLIT_MATERIAL = {unlit: true};

/** The attribute updater of `fillExtrusionWallEnds`, called on the layer. */
function calculateWallEnds(this: Layer<any>, attribute: any): void {
  const {polygonTesselator, preproject} = this.state as any;
  const rounding: CornerRounding | null = this.props.fillExtrusionCornerRounding;
  const positions = polygonTesselator.get('positions');
  const vertexValid = polygonTesselator.get('vertexValid');
  const count = polygonTesselator.instanceCount;
  const project = getFlatPositionProjector(this);
  // In a projected view, the positions are on the plane of its projection, and not on the tile.
  const plane = rounding && !preproject ? getTileWallPlane(rounding) : {project};
  const turns = getWallTurns(positions, vertexValid, plane, count);
  attribute.startIndices = polygonTesselator.vertexStarts;
  attribute.value = turns;
  if (attribute.size === 4) {
    const distances = getLayerWallDistances(this);
    attribute.value = Float32Array.from({length: 2 * turns.length}, (_, i) => {
      const index = (i >> 2) * 2 + (i & 1);
      return i & 2 ? distances[index] : turns[index];
    });
  }
}

function isExtrudedPolygonLayer(layer: Layer): boolean {
  const state = layer.state as Record<string, unknown> | undefined;
  return Boolean(state && 'polygonTesselator' in state && (layer.props as any).extruded);
}

type LightingOptions = {
  /** Whether the light goes smoothly around rounded corners. */
  smoothWalls: boolean;
  /** Whether the layer has a `FillExtrusionPatternExtension`. */
  hasPattern: boolean;
  /** Whether the walls can get dark near the ground (see `fillExtrusionWallOcclusion`). */
  wallOcclusion: boolean;
};

/**
 * Shades the extruded `SolidPolygonLayer`s of a layer as MapLibre GL JS shades `fill-extrusion`,
 * from the style's `light` (`fillExtrusionLight`) and `fill-extrusion-vertical-gradient`
 * (`fillExtrusionVerticalGradient`), instead of with deck.gl's lights, which it turns off for the
 * layer at every draw. A light anchored to the viewport turns with the viewport's bearing, which is
 * read at every draw. On a globe, the light is placed relative to
 * the ground under each building. Polygons must lie at `fill-extrusion-base` and be extruded by
 * the rest of the height. On WebGL and WebGPU.
 *
 * With `smoothWalls`, the light goes smoothly around the corners that `fillExtrusionCornerRounding`
 * rounds, as `fill-extrusion-rounded-corner-distance` does in MapLibre. With `hasPattern` too, its
 * attribute has the distances that a `FillExtrusionPatternExtension` with `smoothWalls` reads.
 *
 * With `wallOcclusion`, the walls lose the ambient light near the ground, as
 * `fill-extrusion-ambient-occlusion-wall-intensity` and `-radius` do in MapLibre:
 * `fillExtrusionWallOcclusion` has the two values, or `fillExtrusionWallOcclusionAtZoom` gives them.
 */
export class FillExtrusionLightingExtension extends LayerExtension<LightingOptions> {
  static extensionName = 'FillExtrusionLightingExtension';
  static defaultProps = {
    fillExtrusionLight: {type: 'object', value: DEFAULT_FILL_EXTRUSION_LIGHT},
    fillExtrusionVerticalGradient: true,
    fillExtrusionColorAtZoom: {type: 'function', value: null, ignore: false, optional: true},
    fillExtrusionWallOcclusion: {type: 'array', value: [0, 3], compare: true},
    fillExtrusionWallOcclusionAtZoom: {type: 'function', value: null, ignore: false, optional: true},
    zoomPaintGeneration: {type: 'object', value: null, compare: 1},
    fillExtrusionCornerRounding: {type: 'object', value: null, optional: true}
  };

  constructor({
    smoothWalls = false,
    hasPattern = false,
    wallOcclusion = false
  }: Partial<LightingOptions> = {}) {
    super({smoothWalls, hasPattern, wallOcclusion});
  }

  isEnabled(layer: Layer): boolean {
    return isExtrudedPolygonLayer(layer);
  }

  getShaders(this: Layer, extension: this): any {
    if (!extension.isEnabled(this)) {
      return null;
    }
    const {smoothWalls, hasPattern, wallOcclusion} = extension.opts;
    const plugin = getLightingPlugin(this.context.device.type, extension.opts);
    const defines = {
      ...(smoothWalls ? {FILL_EXTRUSION_SMOOTH_WALLS: 1} : {}),
      ...(wallOcclusion ? {FILL_EXTRUSION_WALL_OCCLUSION: 1} : {})
    };
    return {
      plugins: [smoothWalls ? {...plugin, vertexInputs: getWallEndsInput(hasPattern)} : plugin],
      ...(smoothWalls || wallOcclusion ? {defines} : {})
    };
  }

  initializeState(this: Layer, _context: unknown, extension: this) {
    const {smoothWalls, hasPattern} = extension.opts;
    if (smoothWalls && extension.isEnabled(this)) {
      const webgpu = this.context.device.type === 'webgpu';
      this.getAttributeManager()!.add({
        fillExtrusionWallEnds: {
          size: hasPattern ? 4 : 2,
          stepMode: 'dynamic',
          accessor: 'getPolygon',
          update: calculateWallEnds,
          // As the distances of `FillExtrusionPatternExtension`.
          ...(webgpu && hasPattern ? {bufferGroup: FILL_PATTERN_BUFFER_GROUP} : {})
        }
      });
    }
  }

  draw(this: Layer<any>, params: any, extension: this) {
    if (!extension.isEnabled(this)) {
      return;
    }
    const light: FillExtrusionLight = this.props.fillExtrusionLight || DEFAULT_FILL_EXTRUSION_LIGHT;
    const bearing = (this.context.viewport as {bearing?: number}).bearing || 0;
    const [x, y, z] = getFillExtrusionLightDirection(light, bearing);
    const [zoom] = getLayerPaintZoom(this, params);
    const fillExtrusionLightingProps: FillExtrusionLightingProps = {
      lightDirectionIntensity: [x, y, z, light.intensity],
      lightColorGradient: [...light.color, this.props.fillExtrusionVerticalGradient ? 1 : 0],
      lightAmbient: getFillExtrusionAmbientLight(light),
      colorTint: this.props.fillExtrusionColorAtZoom?.(zoom) ?? NO_TINT
    };
    if (extension.opts.wallOcclusion) {
      const getOcclusion: PaintByZoom<number[]> | null = this.props.fillExtrusionWallOcclusionAtZoom;
      fillExtrusionLightingProps.wallOcclusion = getWallOcclusion(
        getOcclusion?.(zoom) ?? this.props.fillExtrusionWallOcclusion
      );
    }
    // After the lighting effect has set the layer's material (see `LayersPass`).
    this.setShaderModuleProps({
      fillExtrusionLighting: fillExtrusionLightingProps,
      phongMaterial: UNLIT_MATERIAL,
      gouraudMaterial: UNLIT_MATERIAL
    } as any);
  }
}
