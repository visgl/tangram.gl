// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {Layer, type DefaultProps, type LayerProps, type Viewport} from '@deck.gl/core';
import {Geometry, Model} from '@luma.gl/engine';
import {Matrix4} from '@math.gl/core/matrix';
import type {ShaderModule} from '@luma.gl/shaders';
import type {FillExtrusionLight} from './fill-extrusion-lighting-extension';
import {isGlobeViewport} from './is-globe-viewport';
import type {PaintByZoom} from './paint-by-zoom';
import {getStyleZoom} from './projected-viewport';
import {getZoomPaintZoom} from './style-accessor';
import {evaluateStyleSky, type EvaluatedStyleSky} from './style-expression';

/**
 * What a {@link BasemapSkyLayer} draws:
 * - `sky`: the sky and the horizon behind the map, drawn before the style layers. On a map, it
 *   fills the view above MapLibre GL JS's horizon line. On a globe, it is a band of sky color
 *   around the globe when the camera is in the atmosphere.
 * - `atmosphere`: the scattered light of the atmosphere over and around the globe, drawn after
 *   the style layers. It draws only on a globe.
 */
export type BasemapSkyPass = 'sky' | 'atmosphere';

/** Props of {@link BasemapSkyLayer}. */
export type BasemapSkyLayerProps = {
  /** What the layer draws. */
  pass: BasemapSkyPass;
  /**
   * The style's `sky`. It is evaluated at the zoom of the view in each frame, as MapLibre GL JS
   * evaluates it, not at the style step of the sublayers.
   */
  sky: unknown;
  /** The zoom the sublayers were generated at (see `getZoomPaintZoom`). */
  zoom: number;
  /** The style's `light`, which sets the position of the sun of the atmosphere. */
  light: Pick<FillExtrusionLight, 'anchor' | 'position'>;
  /**
   * The color of the ground of a globe, in 0-255 RGBA, or null. The `sky` pass draws it where a
   * ray meets the sphere of the globe: deck.gl draws the globe from flat patches, which end inside
   * the sphere, so without it the sky and the page show between the patches and the limb.
   */
  globeColor?: number[] | null;
  /** Gives the color of the `background`, RGBA in 0-1, at the zoom of each frame, for `globeColor`. */
  globeColorAtZoom?: PaintByZoom<number[]> | null;
};

/** A pass of the sky with the style's `sky` evaluated, which {@link getSkyUniforms} draws. */
export type BasemapSkyPassProps = Pick<BasemapSkyLayerProps, 'pass' | 'light' | 'globeColor'> & {
  /** The style's `sky`, evaluated at the zoom of the view. */
  sky: EvaluatedStyleSky;
};

/** The uniforms of {@link BasemapSkyLayer}, for one frame of one view. */
export type BasemapSkyUniforms = {
  /** The inverse of the view's projection matrix: clip space to view space. */
  inverseProjection: Matrix4;
  /** `sky-color`, premultiplied, in 0-1. */
  skyColor: [number, number, number, number];
  /** `horizon-color`, premultiplied, in 0-1. */
  horizonColor: [number, number, number, number];
  /** The center of the globe in view space, and its radius in view space units. */
  globe: [number, number, number, number];
  /** The direction to the sun in view space, and the effective `atmosphere-blend`. */
  sun: [number, number, number, number];
  /**
   * The height of the view and the focal length, in CSS pixels; the height of the horizon line
   * above the bottom of the view, and the height of the `sky-horizon-blend` band, in CSS pixels.
   */
  screen: [number, number, number, number];
  /** The ground plane in view space: its normal and its offset from the camera. */
  ground: [number, number, number, number];
  /** The drawing mode (`SKY_MODE_*`), and the distance to the far plane in view space. */
  options: [number, number, number, number];
  /** The color of the ground of a globe, premultiplied, in 0-1; transparent for none. */
  globeColor: [number, number, number, number];
};

/** The sky above a map. */
export const SKY_MODE_MAP = 0;
/** The sky around a globe. */
export const SKY_MODE_GLOBE = 1;
/** The atmosphere of a globe. */
export const SKY_MODE_ATMOSPHERE = 2;

/** MapLibre GL JS's maximum angle of the horizon line on a map, in degrees from the vertical. */
export const MAX_MAP_HORIZON_ANGLE = 89.25;
/** The height of the atmosphere, as a fraction of the globe radius: 100 km on Earth. */
const ATMOSPHERE_HEIGHT = 100000 / 6371000;

const UNIFORM_BLOCK_GLSL = /* glsl */ `\
layout(std140) uniform basemapSkyUniforms {
  mat4 inverseProjection;
  vec4 skyColor;
  vec4 horizonColor;
  vec4 globe;
  vec4 sun;
  vec4 screen;
  vec4 ground;
  vec4 options;
  vec4 globeColor;
} basemapSky;
`;

const UNIFORM_BLOCK_WGSL = /* wgsl */ `\
struct BasemapSkyUniforms {
  inverseProjection: mat4x4<f32>,
  skyColor: vec4<f32>,
  horizonColor: vec4<f32>,
  globe: vec4<f32>,
  sun: vec4<f32>,
  screen: vec4<f32>,
  ground: vec4<f32>,
  options: vec4<f32>,
  globeColor: vec4<f32>,
};

@group(0) @binding(auto) var<uniform> basemapSky: BasemapSkyUniforms;
`;

const basemapSkyUniforms = {
  name: 'basemapSky',
  source: UNIFORM_BLOCK_WGSL,
  vs: UNIFORM_BLOCK_GLSL,
  fs: UNIFORM_BLOCK_GLSL,
  uniformTypes: {
    inverseProjection: 'mat4x4<f32>',
    skyColor: 'vec4<f32>',
    horizonColor: 'vec4<f32>',
    globe: 'vec4<f32>',
    sun: 'vec4<f32>',
    screen: 'vec4<f32>',
    ground: 'vec4<f32>',
    options: 'vec4<f32>',
    globeColor: 'vec4<f32>'
  }
} as const satisfies ShaderModule<BasemapSkyUniforms>;

const VS = /* glsl */ `\
#version 300 es
#define SHADER_NAME basemap-sky-vertex-shader

in vec2 positions;
out vec2 vClip;
out vec3 vRay;

void main(void) {
  vClip = positions;
  // The ray of the pixel in view space: through its point on the near plane.
  vec4 near = basemapSky.inverseProjection * vec4(positions, -1.0, 1.0);
  vRay = near.xyz / near.w;
  gl_Position = vec4(positions, 0.0, 1.0);
}
`;

const FS = /* glsl */ `\
#version 300 es
#define SHADER_NAME basemap-sky-fragment-shader

precision highp float;

in vec2 vClip;
in vec3 vRay;
out vec4 fragColor;

const float ATMOSPHERE_HEIGHT = ${ATMOSPHERE_HEIGHT};
const float PI = 3.141592653589793;
// Earth and the top of its atmosphere, in meters.
const float PLANET_RADIUS = 6371e3;
const float AIR_RADIUS = 6471e3;
const vec3 RAYLEIGH = vec3(5.5e-6, 13.0e-6, 22.4e-6);
const float MIE = 21e-6;
const float RAYLEIGH_HEIGHT = 8e3;
const float MIE_HEIGHT = 1.2e3;
const float MIE_ANISOTROPY = 0.758;
const float SUN_INTENSITY = 22.0;
const int VIEW_SAMPLES = 5;
const int SUN_SAMPLES = 3;

// The sky color at blend pixels above the horizon line, premultiplied.
vec4 skyGradient(float blend) {
  float band = basemapSky.screen.w;
  if (blend < band) {
    float t = 1.0 - blend / band;
    return mix(basemapSky.skyColor, basemapSky.horizonColor, t * t);
  }
  return basemapSky.skyColor;
}

// The distances along a ray from origin to where it enters and leaves a sphere at the origin.
// The first is larger than the second when the ray misses the sphere.
vec2 sphereDistances(vec3 origin, vec3 direction, float radius) {
  float b = dot(origin, direction);
  float c = dot(origin, origin) - radius * radius;
  float discriminant = b * b - c;
  if (discriminant < 0.0) {
    return vec2(1e9, -1e9);
  }
  float root = sqrt(discriminant);
  return vec2(-b - root, -b + root);
}

// Single scattering of sunlight along the ray, in the units of Earth. Returns the scattered color
// and the share of the light behind that goes through.
vec4 scatter(vec3 origin, vec3 direction, vec3 sun) {
  vec2 air = sphereDistances(origin, direction, AIR_RADIUS);
  if (air.x > air.y) {
    return vec4(0.0, 0.0, 0.0, 1.0);
  }
  float start = max(air.x, 0.0);
  float end = air.y;
  vec2 ground = sphereDistances(origin, direction, PLANET_RADIUS);
  if (ground.x <= ground.y && ground.x > 0.0) {
    end = min(end, ground.x);
  }
  float stepLength = (end - start) / float(VIEW_SAMPLES);

  float cosine = dot(direction, sun);
  float rayleighPhase = 3.0 / (16.0 * PI) * (1.0 + cosine * cosine);
  float g2 = MIE_ANISOTROPY * MIE_ANISOTROPY;
  float miePhase = 3.0 / (8.0 * PI) * ((1.0 - g2) * (1.0 + cosine * cosine)) /
    (pow(1.0 + g2 - 2.0 * cosine * MIE_ANISOTROPY, 1.5) * (2.0 + g2));

  vec3 rayleighSum = vec3(0.0);
  vec3 mieSum = vec3(0.0);
  float rayleighDepth = 0.0;
  float mieDepth = 0.0;
  for (int i = 0; i < VIEW_SAMPLES; i++) {
    vec3 point = origin + direction * (start + stepLength * (float(i) + 0.5));
    float altitude = length(point) - PLANET_RADIUS;
    float rayleighStep = exp(-altitude / RAYLEIGH_HEIGHT) * stepLength;
    float mieStep = exp(-altitude / MIE_HEIGHT) * stepLength;
    rayleighDepth += rayleighStep;
    mieDepth += mieStep;

    float sunStep = sphereDistances(point, sun, AIR_RADIUS).y / float(SUN_SAMPLES);
    float sunRayleighDepth = 0.0;
    float sunMieDepth = 0.0;
    for (int j = 0; j < SUN_SAMPLES; j++) {
      vec3 sunPoint = point + sun * (sunStep * (float(j) + 0.5));
      float sunAltitude = length(sunPoint) - PLANET_RADIUS;
      sunRayleighDepth += exp(-sunAltitude / RAYLEIGH_HEIGHT) * sunStep;
      sunMieDepth += exp(-sunAltitude / MIE_HEIGHT) * sunStep;
    }
    vec3 attenuation = exp(
      -(MIE * (mieDepth + sunMieDepth) + RAYLEIGH * (rayleighDepth + sunRayleighDepth))
    );
    rayleighSum += rayleighStep * attenuation;
    mieSum += mieStep * attenuation;
  }
  // One gray transmittance for the whole spectrum.
  float transmittance = exp(-(length(RAYLEIGH) * length(rayleighSum) + MIE * length(mieSum)));
  vec3 color = SUN_INTENSITY * (rayleighPhase * RAYLEIGH * rayleighSum + miePhase * MIE * mieSum);
  return vec4(color, transmittance);
}

void main(void) {
  float mode = basemapSky.options.x;
  vec3 ray = normalize(vRay);

  if (mode < 0.5) {
    // A map: the sky above MapLibre GL JS's horizon line.
    float y = (vClip.y * 0.5 + 0.5) * basemapSky.screen.x;
    float blend = y - basemapSky.screen.z;
    if (blend > 0.0) {
      fragColor = skyGradient(blend);
      return;
    }
    // Below the line, deck.gl's far plane can end the ground before MapLibre's does. The gap
    // takes the color of the horizon, where the sky meets it.
    float facing = dot(basemapSky.ground.xyz, ray);
    float groundDistance = facing < 0.0 ? basemapSky.ground.w / facing : -1.0;
    if (groundDistance <= 0.0 || -ray.z * groundDistance > basemapSky.options.y) {
      fragColor = basemapSky.horizonColor;
      return;
    }
    discard;
  }

  vec3 center = basemapSky.globe.xyz;
  float radius = basemapSky.globe.w;
  float centerDistance = length(center);

  if (mode < 1.5) {
    // A globe: the sky around it, which fades out as the camera leaves the atmosphere.
    float angle = acos(clamp(dot(ray, center) / centerDistance, -1.0, 1.0));
    float horizonAngle = asin(min(radius / centerDistance, 1.0));
    // The ray meets the globe: its ground, up to the limb that the flat patches do not reach.
    if (angle < horizonAngle && basemapSky.globeColor.a > 0.0) {
      fragColor = basemapSky.globeColor;
      return;
    }
    float blend = (angle - horizonAngle) * basemapSky.screen.y + 1.0;
    if (blend <= 0.0) {
      discard;
    }
    float closest = max(dot(ray, center), 0.0);
    float lowest = sqrt(max(centerDistance * centerDistance - closest * closest, 0.0)) - radius;
    float airHeight = radius * ATMOSPHERE_HEIGHT;
    float inside = 1.0 - smoothstep(airHeight, 10.0 * airHeight, centerDistance - radius);
    float through = 1.0 - smoothstep(0.0, airHeight, lowest);
    fragColor = skyGradient(blend) * inside * through * (1.0 - basemapSky.sun.w);
    return;
  }

  // The atmosphere: the camera and the globe scaled to the size of Earth.
  vec3 origin = -center * (PLANET_RADIUS / radius);
  vec4 light = scatter(origin, ray, normalize(basemapSky.sun.xyz));
  vec3 color = pow(1.0 - exp(-light.rgb), vec3(1.0 / 2.2));
  float transmittance = pow(light.a, 1.0 / 2.2);
  fragColor = vec4(color, 1.0 - transmittance) * basemapSky.sun.w;
}
`;

const SOURCE = /* wgsl */ `\
const ATMOSPHERE_HEIGHT: f32 = ${ATMOSPHERE_HEIGHT};
const PI: f32 = 3.141592653589793;
const PLANET_RADIUS: f32 = 6371e3;
const AIR_RADIUS: f32 = 6471e3;
const RAYLEIGH: vec3<f32> = vec3<f32>(5.5e-6, 13.0e-6, 22.4e-6);
const MIE: f32 = 21e-6;
const RAYLEIGH_HEIGHT: f32 = 8e3;
const MIE_HEIGHT: f32 = 1.2e3;
const MIE_ANISOTROPY: f32 = 0.758;
const SUN_INTENSITY: f32 = 22.0;
const VIEW_SAMPLES: i32 = 5;
const SUN_SAMPLES: i32 = 3;

struct Attributes {
  @location(0) positions: vec2<f32>,
};

struct Varyings {
  @builtin(position) position: vec4<f32>,
  @location(0) clip: vec2<f32>,
  @location(1) ray: vec3<f32>,
};

@vertex
fn vertexMain(attributes: Attributes) -> Varyings {
  var output: Varyings;
  output.clip = attributes.positions;
  let near = basemapSky.inverseProjection * vec4<f32>(attributes.positions, -1.0, 1.0);
  output.ray = near.xyz / near.w;
  output.position = vec4<f32>(attributes.positions, 0.0, 1.0);
  return output;
}

fn skyGradient(blend: f32) -> vec4<f32> {
  let band = basemapSky.screen.w;
  if (blend < band) {
    let t = 1.0 - blend / band;
    return mix(basemapSky.skyColor, basemapSky.horizonColor, t * t);
  }
  return basemapSky.skyColor;
}

fn sphereDistances(origin: vec3<f32>, direction: vec3<f32>, radius: f32) -> vec2<f32> {
  let b = dot(origin, direction);
  let c = dot(origin, origin) - radius * radius;
  let discriminant = b * b - c;
  if (discriminant < 0.0) {
    return vec2<f32>(1e9, -1e9);
  }
  let root = sqrt(discriminant);
  return vec2<f32>(-b - root, -b + root);
}

fn scatter(origin: vec3<f32>, direction: vec3<f32>, sun: vec3<f32>) -> vec4<f32> {
  let air = sphereDistances(origin, direction, AIR_RADIUS);
  if (air.x > air.y) {
    return vec4<f32>(0.0, 0.0, 0.0, 1.0);
  }
  let start = max(air.x, 0.0);
  var end = air.y;
  let ground = sphereDistances(origin, direction, PLANET_RADIUS);
  if (ground.x <= ground.y && ground.x > 0.0) {
    end = min(end, ground.x);
  }
  let stepLength = (end - start) / f32(VIEW_SAMPLES);

  let cosine = dot(direction, sun);
  let rayleighPhase = 3.0 / (16.0 * PI) * (1.0 + cosine * cosine);
  let g2 = MIE_ANISOTROPY * MIE_ANISOTROPY;
  let miePhase = 3.0 / (8.0 * PI) * ((1.0 - g2) * (1.0 + cosine * cosine)) /
    (pow(1.0 + g2 - 2.0 * cosine * MIE_ANISOTROPY, 1.5) * (2.0 + g2));

  var rayleighSum = vec3<f32>(0.0);
  var mieSum = vec3<f32>(0.0);
  var rayleighDepth = 0.0;
  var mieDepth = 0.0;
  for (var i = 0; i < VIEW_SAMPLES; i++) {
    let point = origin + direction * (start + stepLength * (f32(i) + 0.5));
    let altitude = length(point) - PLANET_RADIUS;
    let rayleighStep = exp(-altitude / RAYLEIGH_HEIGHT) * stepLength;
    let mieStep = exp(-altitude / MIE_HEIGHT) * stepLength;
    rayleighDepth += rayleighStep;
    mieDepth += mieStep;

    let sunStep = sphereDistances(point, sun, AIR_RADIUS).y / f32(SUN_SAMPLES);
    var sunRayleighDepth = 0.0;
    var sunMieDepth = 0.0;
    for (var j = 0; j < SUN_SAMPLES; j++) {
      let sunPoint = point + sun * (sunStep * (f32(j) + 0.5));
      let sunAltitude = length(sunPoint) - PLANET_RADIUS;
      sunRayleighDepth += exp(-sunAltitude / RAYLEIGH_HEIGHT) * sunStep;
      sunMieDepth += exp(-sunAltitude / MIE_HEIGHT) * sunStep;
    }
    let attenuation = exp(
      -(MIE * (mieDepth + sunMieDepth) + RAYLEIGH * (rayleighDepth + sunRayleighDepth))
    );
    rayleighSum += rayleighStep * attenuation;
    mieSum += mieStep * attenuation;
  }
  let transmittance = exp(-(length(RAYLEIGH) * length(rayleighSum) + MIE * length(mieSum)));
  let color = SUN_INTENSITY * (rayleighPhase * RAYLEIGH * rayleighSum + miePhase * MIE * mieSum);
  return vec4<f32>(color, transmittance);
}

@fragment
fn fragmentMain(input: Varyings) -> @location(0) vec4<f32> {
  let mode = basemapSky.options.x;
  let ray = normalize(input.ray);

  if (mode < 0.5) {
    let y = (input.clip.y * 0.5 + 0.5) * basemapSky.screen.x;
    let blend = y - basemapSky.screen.z;
    if (blend > 0.0) {
      return skyGradient(blend);
    }
    let facing = dot(basemapSky.ground.xyz, ray);
    var groundDistance = -1.0;
    if (facing < 0.0) {
      groundDistance = basemapSky.ground.w / facing;
    }
    if (groundDistance <= 0.0 || -ray.z * groundDistance > basemapSky.options.y) {
      return basemapSky.horizonColor;
    }
    discard;
    return vec4<f32>(0.0);
  }

  let center = basemapSky.globe.xyz;
  let radius = basemapSky.globe.w;
  let centerDistance = length(center);

  if (mode < 1.5) {
    let angle = acos(clamp(dot(ray, center) / centerDistance, -1.0, 1.0));
    let horizonAngle = asin(min(radius / centerDistance, 1.0));
    if (angle < horizonAngle && basemapSky.globeColor.a > 0.0) {
      return basemapSky.globeColor;
    }
    let blend = (angle - horizonAngle) * basemapSky.screen.y + 1.0;
    if (blend <= 0.0) {
      discard;
      return vec4<f32>(0.0);
    }
    let closest = max(dot(ray, center), 0.0);
    let lowest = sqrt(max(centerDistance * centerDistance - closest * closest, 0.0)) - radius;
    let airHeight = radius * ATMOSPHERE_HEIGHT;
    let inside = 1.0 - smoothstep(airHeight, 10.0 * airHeight, centerDistance - radius);
    let through = 1.0 - smoothstep(0.0, airHeight, lowest);
    return skyGradient(blend) * inside * through * (1.0 - basemapSky.sun.w);
  }

  let origin = -center * (PLANET_RADIUS / radius);
  let light = scatter(origin, ray, normalize(basemapSky.sun.xyz));
  let color = pow(1.0 - exp(-light.rgb), vec3<f32>(1.0 / 2.2));
  let transmittance = pow(light.a, 1.0 / 2.2);
  return vec4<f32>(color, 1.0 - transmittance) * basemapSky.sun.w;
}
`;

/** The shader writes premultiplied color, as MapLibre GL JS draws its sky and atmosphere. */
export const SKY_PARAMETERS = {
  blend: true,
  blendColorOperation: 'add',
  blendColorSrcFactor: 'one',
  blendColorDstFactor: 'one-minus-src-alpha',
  blendAlphaOperation: 'add',
  blendAlphaSrcFactor: 'one',
  blendAlphaDstFactor: 'one-minus-src-alpha',
  depthWriteEnabled: false,
  depthCompare: 'always',
  cullMode: 'none'
} as const;

/** A color of an evaluated `sky`, premultiplied, in 0-1. */
export function premultiplyColor([r, g, b, a]: number[]): [number, number, number, number] {
  return [(r / 255) * a, (g / 255) * a, (b / 255) * a, a];
}

/** A column-major 4x4 matrix times a point (`w` 1) or a direction (`w` 0). */
export function transformVector(matrix: ArrayLike<number>, [x, y, z]: number[], w: number): number[] {
  return [0, 1, 2].map(
    row => matrix[row] * x + matrix[row + 4] * y + matrix[row + 8] * z + matrix[row + 12] * w
  );
}

function getVectorLength([x, y, z]: number[]): number {
  return Math.hypot(x, y, z);
}

/**
 * The direction to the sun in view space, as MapLibre GL JS places it for its atmosphere: the
 * opposite of the style's `light` position. With the `viewport` anchor the position is in view
 * space; with the `map` anchor it is fixed to the globe, whose axes MapLibre takes as x toward
 * longitude 90, y toward the north pole and z toward longitude 0. deck.gl's globe space has x
 * toward longitude 90, y toward longitude 180 and z toward the north pole.
 */
export function getSunDirection(
  light: BasemapSkyLayerProps['light'],
  viewMatrix: ArrayLike<number>
): number[] {
  const [radius, azimuthalDegrees, polarDegrees] = light.position;
  const azimuthal = ((azimuthalDegrees + 90) * Math.PI) / 180;
  const polar = (polarDegrees * Math.PI) / 180;
  const x = -radius * Math.cos(azimuthal) * Math.sin(polar);
  const y = -radius * Math.sin(azimuthal) * Math.sin(polar);
  const z = -radius * Math.cos(polar);
  const direction = light.anchor === 'map' ? transformVector(viewMatrix, [x, -z, y], 0) : [x, y, z];
  const size = getVectorLength(direction) || 1;
  return direction.map(value => value / size);
}

/**
 * MapLibre GL JS's fade of its atmosphere with the camera's altitude above the globe: none up to
 * one atmosphere height, full from ten atmosphere heights.
 */
export function getAtmosphereAltitudeBlend(altitude: number, globeRadius: number): number {
  const height = globeRadius * ATMOSPHERE_HEIGHT;
  const x = Math.min(Math.max((altitude - height) / (9 * height), 0), 1);
  return x * x * (3 - 2 * x);
}

/**
 * The height of MapLibre GL JS's horizon line above the center of a map with a pitch in radians, at
 * a distance of 1 (its `getMercatorHorizon`).
 */
export function getMapHorizonSlope(pitch: number): number {
  return Math.min(
    Math.tan(Math.PI / 2 - pitch) * 0.85,
    Math.tan((MAX_MAP_HORIZON_ANGLE * Math.PI) / 180 - pitch)
  );
}

/**
 * The uniforms that draw a pass of the sky in a view, or null when the view does not draw it: the
 * sky of a map draws in a Web Mercator view; the sky and the atmosphere of a globe draw in a
 * `GlobeView` below zoom 12.
 */
export function getSkyUniforms(
  viewport: Viewport,
  {pass, sky, light, globeColor}: BasemapSkyPassProps
): BasemapSkyUniforms | null {
  const isGlobe = isGlobeViewport(viewport);
  const {pitch} = viewport as Viewport & {pitch?: number};
  if (pass === 'atmosphere' ? !isGlobe : !isGlobe && !(viewport.isGeospatial && Number.isFinite(pitch))) {
    return null;
  }
  const {projectionMatrix, viewMatrix, height} = viewport;
  // A perspective projection only.
  if (projectionMatrix[11] !== -1) {
    return null;
  }
  const focalLength = (height / 2) * projectionMatrix[5];
  const far = projectionMatrix[14] / (projectionMatrix[10] + 1);
  const uniforms: BasemapSkyUniforms = {
    inverseProjection: new Matrix4(projectionMatrix).invert(),
    skyColor: premultiplyColor(sky['sky-color']),
    horizonColor: premultiplyColor(sky['horizon-color']),
    globe: [0, 0, 0, 1],
    sun: [0, 0, 1, 0],
    screen: [height, focalLength, 0, (sky['sky-horizon-blend'] * height) / 2],
    ground: [0, 0, 1, 0],
    options: [SKY_MODE_MAP, far, 0, 0],
    globeColor: [0, 0, 0, 0]
  };

  if (!isGlobe) {
    // MapLibre GL JS's horizon line, above the center of the view.
    const horizon = focalLength * getMapHorizonSlope(((pitch as number) * Math.PI) / 180);
    // The horizon is above the center of the projection. Top or bottom padding moves that center
    // by `-projectionMatrix[9]` in clip space, as it moves the ground.
    uniforms.screen[2] = (height / 2) * (1 - projectionMatrix[9]) + horizon;
    const normal = transformVector(viewMatrix, [0, 0, 1], 0);
    const normalLength = getVectorLength(normal);
    const [centerX, centerY] = viewport.center;
    const point = transformVector(viewMatrix, [centerX, centerY, 0], 1);
    const unit = normal.map(value => value / normalLength);
    uniforms.ground = [unit[0], unit[1], unit[2], unit[0] * point[0] + unit[1] * point[1] + unit[2] * point[2]];
    return uniforms;
  }

  const center = transformVector(viewMatrix, [0, 0, 0], 1);
  const {longitude, latitude} = viewport as Viewport & {longitude: number; latitude: number};
  const surface = transformVector(viewMatrix, viewport.projectPosition([longitude, latitude, 0]), 1);
  const radius = getVectorLength([surface[0] - center[0], surface[1] - center[1], surface[2] - center[2]]);
  const atmosphereBlend =
    sky['atmosphere-blend'] * getAtmosphereAltitudeBlend(getVectorLength(center) - radius, radius);
  uniforms.globe = [center[0], center[1], center[2], radius];
  if (globeColor) {
    uniforms.globeColor = premultiplyColor([...globeColor.slice(0, 3), (globeColor[3] ?? 255) / 255]);
  }
  const [sunX, sunY, sunZ] = getSunDirection(light, viewMatrix);
  uniforms.sun = [sunX, sunY, sunZ, atmosphereBlend];
  uniforms.options[0] = pass === 'atmosphere' ? SKY_MODE_ATMOSPHERE : SKY_MODE_GLOBE;
  if (pass === 'atmosphere' && atmosphereBlend === 0) {
    return null;
  }
  return uniforms;
}

/**
 * Draws a style's `sky` as MapLibre GL JS does, over the whole view: the sky and horizon above a
 * pitched map, and the sky band and the atmosphere of a globe. See {@link BasemapSkyPass}. On
 * WebGL and WebGPU.
 */
export class BasemapSkyLayer extends Layer<Required<BasemapSkyLayerProps> & LayerProps> {
  static layerName = 'BasemapSkyLayer';
  static defaultProps: DefaultProps<BasemapSkyLayerProps> = {
    pass: 'sky',
    sky: {type: 'object', value: null, compare: true},
    zoom: 0,
    light: {type: 'object', value: null, compare: true},
    globeColor: {type: 'array', value: null, compare: true},
    globeColorAtZoom: {type: 'function', value: null, ignore: false, optional: true}
  } as any;

  declare state: {model?: Model};

  initializeState(): void {
    this.state = {
      model: new Model(this.context.device, {
        id: `${this.props.id}-sky`,
        source: SOURCE,
        vs: VS,
        fs: FS,
        modules: [basemapSkyUniforms],
        geometry: new Geometry({
          topology: 'triangle-strip',
          attributes: {positions: {size: 2, value: new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1])}}
        }),
        parameters: SKY_PARAMETERS
      })
    };
  }

  /** The model takes only the sky's uniforms, which `draw` sets: not deck.gl's shader modules. */
  setShaderModuleProps(): void {}

  draw({shaderModuleProps}: any): void {
    const {model} = this.state;
    if (!model || !this.props.sky || shaderModuleProps?.picking?.isActive) {
      return;
    }
    const {viewport} = this.context;
    const {pass, light, globeColorAtZoom} = this.props;
    const zoom = getZoomPaintZoom(getStyleZoom(viewport), this.props.zoom);
    const colorAtZoom = globeColorAtZoom?.(zoom);
    // The sky does not draw a translucent background.
    const globeColor = colorAtZoom
      ? colorAtZoom[3] === 1 ? colorAtZoom.map(channel => channel * 255) : null
      : this.props.globeColor;
    const sky = evaluateStyleSky(this.props.sky, zoom);
    const uniforms = getSkyUniforms(viewport, {pass, sky, light, globeColor});
    if (!uniforms) {
      return;
    }
    model.shaderInputs.setProps({basemapSky: uniforms});
    // deck.gl gives the layer's models the layer's parameters before each draw.
    model.setParameters(SKY_PARAMETERS);
    model.draw(this.context.renderPass);
  }
}
