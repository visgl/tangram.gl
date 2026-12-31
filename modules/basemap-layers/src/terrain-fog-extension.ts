// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {LayerExtension} from '@deck.gl/core';
import type {Layer, Viewport} from '@deck.gl/core';
import type {ShaderPlugin} from '@luma.gl/shaders';
import {getMapHorizonSlope, MAX_MAP_HORIZON_ANGLE, premultiplyColor, transformVector} from './atmosphere-layer';
import {isGlobeViewport} from './is-globe-viewport';
import {isGeographicFirstPersonViewport} from './projected-background-layer';
import {getStyleZoom} from './projected-viewport';
import {getZoomBucket, STYLE_ZOOM_STEP} from './style-accessor';
import {evaluateStyleSky} from './style-expression';

/** The uniforms of {@link TerrainFogExtension}, for one view. */
export type TerrainFogUniforms = {
  /** `fog-color`, premultiplied, in linear light. */
  fogColor: [number, number, number, number];
  /** `horizon-color`, premultiplied, in linear light. */
  horizonColor: [number, number, number, number];
  /**
   * The depth of the fog at a distance `d` along the view axis is `range[1] * (1 - range[0] / d)`:
   * 0 at the center of the view and 1 at MapLibre GL JS's far plane. Then the depths where the fog
   * and the horizon color start: `fog-ground-blend` and `horizon-fog-blend`.
   */
  range: [number, number, number, number];
  /** The strength of the fog, which depends on the pitch. */
  opacity: number;
  /** The opacity of the fog where the ground has no color: 1, or 0 for a fog as opaque as the ground. */
  emptyGround: number;
};

/** A view without fog. */
const NO_FOG: TerrainFogUniforms = {
  fogColor: [0, 0, 0, 0],
  horizonColor: [0, 0, 0, 0],
  range: [0, 0, 1, 1],
  opacity: 0,
  emptyGround: 1
};

/** The pitch where MapLibre GL JS's fog starts, and the pitch where it has its full strength. */
const FOG_PITCH_RANGE = [60, 70];

/** MapLibre GL JS draws at least this many meters below the camera. */
const MIN_RENDER_DISTANCE_BELOW_CAMERA = 100;

const DEGREES_TO_RADIANS = Math.PI / 180;

const FOG_GLSL = /* glsl */ `\
layout(std140) uniform terrainFogUniforms {
  vec4 fogColor;
  vec4 horizonColor;
  vec4 range;
  float opacity;
  float emptyGround;
} terrainFog;

// MapLibre GL JS's fog fragment shader and its blending over the ground, for a color that is not premultiplied.
vec4 terrainFog_apply(vec4 color, float inverseDistance) {
  float depth = min(terrainFog.range.y * (1.0 - terrainFog.range.x * inverseDistance), 1.0);
  float start = terrainFog.range.z;
  if (terrainFog.opacity <= 0.0 || depth <= start) {
    return color;
  }
  float horizonShare = smoothstep(terrainFog.range.w, 1.0, depth);
  vec4 fog = mix(terrainFog.fogColor, terrainFog.horizonColor, horizonShare);
  float amount = (depth - start) / (1.0 - start);
  // For a fog as opaque as the ground, the fog blends with an opaque ground: then the opacity cuts both.
  float groundAlpha = mix(1.0, color.a, terrainFog.emptyGround);
  float cut = mix(color.a, 1.0, terrainFog.emptyGround);
  // The colors of the fog mix in linear light, and the fog blends with the ground as a layer over it.
  vec4 cover = pow(fog, vec4(1.0 / 2.2)) * (amount * amount * terrainFog.opacity);
  vec4 result = cover + vec4(color.rgb * groundAlpha, groundAlpha) * (1.0 - cover.a);
  return vec4(result.a > 0.0 ? result.rgb / result.a : vec3(0.0), result.a * cut);
}
`;

const FOG_WGSL = /* wgsl */ `\
struct TerrainFogUniforms {
  fogColor: vec4<f32>,
  horizonColor: vec4<f32>,
  range: vec4<f32>,
  opacity: f32,
  emptyGround: f32,
};

@group(0) @binding(auto) var<uniform> terrainFog: TerrainFogUniforms;

var<private> terrainFog_inverseDistance: f32;
var<private> terrainFog_groundColor: vec4<f32>;

// The GLSL function above, in WGSL.
fn terrainFog_apply(color: vec4<f32>, inverseDistance: f32) -> vec4<f32> {
  let depth = min(terrainFog.range.y * (1.0 - terrainFog.range.x * inverseDistance), 1.0);
  let start = terrainFog.range.z;
  if (terrainFog.opacity <= 0.0 || depth <= start) {
    return color;
  }
  let horizonShare = smoothstep(terrainFog.range.w, 1.0, depth);
  let fog = mix(terrainFog.fogColor, terrainFog.horizonColor, horizonShare);
  let amount = (depth - start) / (1.0 - start);
  let groundAlpha = mix(1.0, color.a, terrainFog.emptyGround);
  let cut = mix(color.a, 1.0, terrainFog.emptyGround);
  let cover = pow(fog, vec4<f32>(1.0 / 2.2)) * (amount * amount * terrainFog.opacity);
  let result = cover + vec4<f32>(color.rgb * groundAlpha, groundAlpha) * (1.0 - cover.a);
  return vec4<f32>(result.rgb / max(result.a, 0.000001), result.a * cut);
}
`;

const terrainFogPlugin: ShaderPlugin = {
  name: 'terrainFog',
  module: {
    name: 'terrainFog',
    source: FOG_WGSL,
    fs: FOG_GLSL,
    uniformTypes: {
      fogColor: 'vec4<f32>',
      horizonColor: 'vec4<f32>',
      range: 'vec4<f32>',
      opacity: 'f32',
      emptyGround: 'f32'
    }
  },
  injections: [
    {
      // After the color filters: the filter of deck.gl's terrain, which takes the color of the
      // draped layers, returns before the filters that follow it.
      stage: 'fragment',
      target: '#main-end',
      glsl: /* glsl */ `
  fragColor = terrainFog_apply(fragColor, gl_FragCoord.w);
`
    },
    {
      stage: 'fragment',
      target: '#main-start',
      wgsl: /* wgsl */ `
  terrainFog_inverseDistance = varyings.position.w;
`
    },
    // The WGSL mesh shader takes the color of the draped layers before its color filters. These
    // layers already show the shadows of a `LightingEffect`, whose filter would darken the surface
    // a second time. So the fog takes the color from before the filters.
    {
      stage: 'fragment',
      target: 'DECKGL_FILTER_COLOR',
      order: -100,
      wgsl: /* wgsl */ `
  terrainFog_groundColor = *color;
`
    },
    {
      stage: 'fragment',
      target: 'DECKGL_FILTER_COLOR',
      order: 100,
      wgsl: /* wgsl */ `
  *color = terrainFog_apply(terrainFog_groundColor, terrainFog_inverseDistance);
`
    }
  ]
};

/** The law of sines of MapLibre GL JS's far plane: the ground from the center to `angle` above it. */
function getGroundDistance(angle: number, pitch: number, cameraDistance: number): number {
  const farAngle = Math.min(Math.max(Math.PI / 2 - pitch - angle, 0.01), Math.PI - 0.01);
  return (Math.sin(angle) * cameraDistance) / Math.sin(farAngle);
}

/**
 * The distances along the view axis where the fog of MapLibre GL JS starts and ends, in view space
 * units: from the sea level at the center of the view to the far plane of MapLibre's camera (see
 * its `_calcMatrices` and `_calculateNearFarZ`), which is not the far plane of deck.gl.
 *
 * One difference, on purpose: in an area below the sea level, MapLibre moves its far plane to the
 * lowest point of the DEM tile at the center of the view. So its fog changes suddenly when the
 * center moves to another tile. Here the fog depends only on the camera, and changes smoothly.
 */
export function getFogDistances(viewport: Viewport & {pitch: number}): [near: number, far: number] {
  const {projectionMatrix, viewMatrix, center, pitch, distanceScales} = viewport;
  // From the camera to the center of the view, also in the other copies of the world of a repeated map.
  const cameraDistance = viewport.focalDistance;
  const pitchRadians = pitch * DEGREES_TO_RADIANS;
  const limitedPitch = Math.min(pitch, MAX_MAP_HORIZON_ANGLE) * DEGREES_TO_RADIANS;
  // Heights above the sea level, in view space units.
  const unitScale = Math.hypot(...transformVector(viewMatrix, [0, 0, 1], 0));
  const centerHeight = center[2] * unitScale;
  const cameraHeight = Math.cos(pitchRadians) * cameraDistance + centerHeight;
  const lowestHeight = Math.min(
    centerHeight,
    cameraHeight - MIN_RENDER_DISTANCE_BELOW_CAMERA * distanceScales.unitsPerMeter[2] * unitScale
  );

  const near = Math.max(cameraDistance / 2, cameraDistance + centerHeight / Math.cos(limitedPitch));
  const lowestDistance = near - Math.min(lowestHeight, 0) / Math.cos(limitedPitch);

  // The angles from the center of the view to its top and to the horizon line. The padding of the
  // view moves the center. Without the minimum, a large bottom padding would put the far plane before
  // the center, as in MapLibre, which then draws no map behind the center.
  const centerOffset = projectionMatrix[9] / projectionMatrix[5];
  const fieldOfView = 2 * Math.atan(1 / projectionMatrix[5]);
  const topAngle = fieldOfView * (0.5 + projectionMatrix[9] / 2);
  const horizonSlope = getMapHorizonSlope(pitchRadians);
  const minHorizonAngle = (90 - MAX_MAP_HORIZON_ANGLE) * DEGREES_TO_RADIANS;
  const horizonAngle = Math.atan(horizonSlope);
  const groundDistance = Math.min(
    getGroundDistance(topAngle, pitchRadians, lowestDistance),
    getGroundDistance(
      horizonAngle > minHorizonAngle
        ? Math.max(horizonAngle * (1 + centerOffset / horizonSlope), minHorizonAngle)
        : minHorizonAngle,
      pitchRadians,
      lowestDistance
    )
  );
  return [near, (Math.sin(limitedPitch) * groundDistance + lowestDistance) * 1.01];
}

/** A color of an evaluated `sky`, premultiplied, in linear light. */
function getLinearColor(color: number[]): [number, number, number, number] {
  const [r, g, b, a] = premultiplyColor(color);
  return [r ** 2.2, g ** 2.2, b ** 2.2, a ** 2.2];
}

/** The fog of a view that has shown it, kept while the view and the `sky` do not change. */
const viewportFogs = new WeakMap<Viewport, {sky: unknown; uniforms: TerrainFogUniforms}>();

/**
 * The fog of the style's `sky` in a view, as MapLibre GL JS draws it on its terrain. There is none
 * in a view with a pitch up to 60 degrees, on a globe, and in a first-person view.
 */
export function getTerrainFogUniforms(viewport: Viewport, sky: unknown): TerrainFogUniforms {
  const cached = viewportFogs.get(viewport);
  if (cached && cached.sky === sky) {
    return cached.uniforms;
  }
  const uniforms = computeTerrainFogUniforms(viewport, sky);
  viewportFogs.set(viewport, {sky, uniforms});
  return uniforms;
}

function computeTerrainFogUniforms(viewport: Viewport, sky: unknown): TerrainFogUniforms {
  const {pitch = 0} = viewport as Viewport & {pitch?: number};
  const [minPitch, maxPitch] = FOG_PITCH_RANGE;
  if (
    !(pitch > minPitch) ||
    !viewport.isGeospatial ||
    // A perspective projection only.
    viewport.projectionMatrix[11] !== -1 ||
    isGlobeViewport(viewport) ||
    isGeographicFirstPersonViewport(viewport)
  ) {
    return NO_FOG;
  }
  const values = evaluateStyleSky(sky, getStyleZoom(viewport));
  const fogStart = values['fog-ground-blend'];
  const horizonStart = values['horizon-fog-blend'];
  if (fogStart >= 1) {
    return NO_FOG;
  }
  const [near, far] = getFogDistances(viewport as Viewport & {pitch: number});
  return {
    fogColor: getLinearColor(values['fog-color']),
    // With a `horizon-fog-blend` of 1, the ground does not take the color of the horizon.
    horizonColor: getLinearColor(values[horizonStart < 1 ? 'horizon-color' : 'fog-color']),
    // The shader divides by the distance from the last one to 1.
    range: [near, far / (far - near), fogStart, Math.min(horizonStart, 1 - 1e-6)],
    opacity: Math.min((pitch - minPitch) / (maxPitch - minPitch), 1),
    emptyGround: 1
  };
}

/**
 * Whether the fog of a `sky` can make an opaque ground translucent in a view: with a translucent `fog-color`
 * or `horizon-color`. The answer is for a complete step of the style zoom, because `BasemapLayer` renders its
 * layers again only at the next step.
 */
export function hasTranslucentFog(viewport: Viewport, sky: unknown): boolean {
  if (!sky || isGlobeViewport(viewport)) {
    return false;
  }
  const zoom = getZoomBucket(getStyleZoom(viewport));
  return [zoom, zoom + STYLE_ZOOM_STEP].some(stepZoom => {
    const values = evaluateStyleSky(sky, stepZoom);
    return values['fog-color'][3] < 1 || values['horizon-color'][3] < 1;
  });
}

/** Props of {@link TerrainFogExtension}. */
export type TerrainFogExtensionProps = {
  /** The style's `sky`, evaluated at the zoom of each view. */
  sky?: unknown;
  /**
   * Whether the fog shows where no layer is draped, as in MapLibre GL JS (default). Without it, the fog is
   * as transparent as the draped layers, also at the smooth edge of a mask.
   */
  fogOnEmptyGround?: boolean;
};

/**
 * Draws the fog of the style's `sky` (`fog-color`, `fog-ground-blend`, `horizon-fog-blend` and
 * `horizon-color`) on a mesh of the terrain, as MapLibre GL JS does. For a `SimpleMeshLayer`, on
 * WebGL and WebGPU.
 */
export class TerrainFogExtension extends LayerExtension {
  static extensionName = 'TerrainFogExtension';
  static defaultProps = {
    sky: {type: 'object', value: null, optional: true, compare: true},
    fogOnEmptyGround: true
  };

  getShaders() {
    return {plugins: [terrainFogPlugin]};
  }

  draw(this: Layer<TerrainFogExtensionProps>, {shaderModuleProps}: any): void {
    const {sky, fogOnEmptyGround} = this.props;
    // A pick reads the ids of the draped features.
    const isPicking = Boolean(shaderModuleProps?.picking?.isActive);
    const viewport = shaderModuleProps?.project?.viewport ?? this.context.viewport;
    const uniforms = sky && !isPicking ? getTerrainFogUniforms(viewport, sky) : NO_FOG;
    this.setShaderModuleProps({
      terrainFog: {...uniforms, emptyGround: fogOnEmptyGround === false ? 0 : 1}
    });
  }
}
