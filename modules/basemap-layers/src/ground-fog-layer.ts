// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {Layer, type DefaultProps, type LayerProps, type Viewport} from '@deck.gl/core';
import {Geometry, Model} from '@luma.gl/engine';
import type {ShaderModule} from '@luma.gl/shaders';
import {type BasemapSkyUniforms, getSkyUniforms, SKY_PARAMETERS} from './atmosphere-layer';
import {evaluateStyleSky} from './style-expression';
import {getTerrainFogUniforms} from './terrain-fog-extension';

/** Props of {@link GroundFogLayer}. */
export type GroundFogLayerProps = {
  /** The style's `sky`, evaluated at the zoom of each view. */
  sky: unknown;
};

/** The uniforms of {@link GroundFogLayer}, for one frame of one view. */
export type GroundFogUniforms = {
  /** The inverse of the view's projection matrix: clip space to view space. */
  inverseProjection: BasemapSkyUniforms['inverseProjection'];
  /** The colors and the depths of the fog, as in `TerrainFogUniforms`. */
  fogColor: [number, number, number, number];
  horizonColor: [number, number, number, number];
  range: [number, number, number, number];
  /** The ground plane in view space: its normal and its offset from the camera. */
  ground: [number, number, number, number];
  /** The rows of the inverse view matrix that give the x and the y of the world. */
  worldX: [number, number, number, number];
  worldY: [number, number, number, number];
  /**
   * The depth of a point at a distance `d` along the view axis is `options[0] + options[1] / d`. Then
   * the distance to the far plane, and the strength of the fog.
   */
  options: [number, number, number, number];
};

const UNIFORM_BLOCK_GLSL = /* glsl */ `\
layout(std140) uniform groundFogUniforms {
  mat4 inverseProjection;
  vec4 fogColor;
  vec4 horizonColor;
  vec4 range;
  vec4 ground;
  vec4 worldX;
  vec4 worldY;
  vec4 options;
} groundFog;
`;

const UNIFORM_BLOCK_WGSL = /* wgsl */ `\
struct GroundFogUniforms {
  inverseProjection: mat4x4<f32>,
  fogColor: vec4<f32>,
  horizonColor: vec4<f32>,
  range: vec4<f32>,
  ground: vec4<f32>,
  worldX: vec4<f32>,
  worldY: vec4<f32>,
  options: vec4<f32>,
};

@group(0) @binding(auto) var<uniform> groundFog: GroundFogUniforms;
`;

const groundFogUniforms = {
  name: 'groundFog',
  source: UNIFORM_BLOCK_WGSL,
  vs: UNIFORM_BLOCK_GLSL,
  fs: UNIFORM_BLOCK_GLSL,
  uniformTypes: {
    inverseProjection: 'mat4x4<f32>',
    fogColor: 'vec4<f32>',
    horizonColor: 'vec4<f32>',
    range: 'vec4<f32>',
    ground: 'vec4<f32>',
    worldX: 'vec4<f32>',
    worldY: 'vec4<f32>',
    options: 'vec4<f32>'
  }
} as const satisfies ShaderModule<GroundFogUniforms>;

/** The width of the world in common space. */
const WORLD_SIZE = '512.0';

const VS = /* glsl */ `\
#version 300 es
#define SHADER_NAME ground-fog-vertex-shader

in vec2 positions;
out vec3 vRay;

void main(void) {
  // The ray of the pixel in view space: through its point on the near plane.
  vec4 near = groundFog.inverseProjection * vec4(positions, -1.0, 1.0);
  vRay = near.xyz / near.w;
  gl_Position = vec4(positions, 0.0, 1.0);
}
`;

const FS = /* glsl */ `\
#version 300 es
#define SHADER_NAME ground-fog-fragment-shader

precision highp float;

in vec3 vRay;
out vec4 fragColor;

void main(void) {
  // Where the ray meets the ground, and how far this is along the axis of the view.
  float facing = dot(groundFog.ground.xyz, vRay);
  vec3 hit = vRay * (groundFog.ground.w / min(facing, -1e-20));
  float inverseDistance = -1.0 / hit.z;
  float depth = min(groundFog.range.y * (1.0 - groundFog.range.x * inverseDistance), 1.0);
  float start = groundFog.range.z;
  vec2 world = vec2(dot(groundFog.worldX, vec4(hit, 1.0)), dot(groundFog.worldY, vec4(hit, 1.0)));
  float screenDepth = groundFog.options.x + groundFog.options.y * inverseDistance;
  // Not where the near plane or the far plane cuts the ground, and not outside of the world.
  if (
    facing >= 0.0 || depth <= start || screenDepth < 0.0 ||
    inverseDistance * groundFog.options.z < 1.0 ||
    min(world.x, world.y) < 0.0 || max(world.x, world.y) > ${WORLD_SIZE}
  ) {
    discard;
  }
  float amount = (depth - start) / (1.0 - start);
  vec4 fog = mix(
    groundFog.fogColor, groundFog.horizonColor, smoothstep(groundFog.range.w, 1.0, depth)
  );
  // The two colors mix in linear light.
  fragColor = pow(fog, vec4(1.0 / 2.2)) * (amount * amount * groundFog.options.w);
  gl_FragDepth = screenDepth;
}
`;

const SOURCE = /* wgsl */ `\
struct Attributes {
  @location(0) positions: vec2<f32>,
};

struct Varyings {
  @builtin(position) position: vec4<f32>,
  @location(0) ray: vec3<f32>,
};

struct FragmentOutput {
  @location(0) color: vec4<f32>,
  @builtin(frag_depth) depth: f32,
};

@vertex
fn vertexMain(attributes: Attributes) -> Varyings {
  var output: Varyings;
  let near = groundFog.inverseProjection * vec4<f32>(attributes.positions, -1.0, 1.0);
  output.ray = near.xyz / near.w;
  output.position = vec4<f32>(attributes.positions, 0.0, 1.0);
  return output;
}

@fragment
fn fragmentMain(input: Varyings) -> FragmentOutput {
  var output: FragmentOutput;
  let facing = dot(groundFog.ground.xyz, input.ray);
  let hit = input.ray * (groundFog.ground.w / min(facing, -1e-20));
  let inverseDistance = -1.0 / hit.z;
  let depth = min(groundFog.range.y * (1.0 - groundFog.range.x * inverseDistance), 1.0);
  let start = groundFog.range.z;
  let point = vec4<f32>(hit, 1.0);
  let world = vec2<f32>(dot(groundFog.worldX, point), dot(groundFog.worldY, point));
  let screenDepth = groundFog.options.x + groundFog.options.y * inverseDistance;
  if (
    facing >= 0.0 || depth <= start || screenDepth < 0.0 ||
    inverseDistance * groundFog.options.z < 1.0 ||
    min(world.x, world.y) < 0.0 || max(world.x, world.y) > ${WORLD_SIZE}
  ) {
    discard;
  }
  let amount = (depth - start) / (1.0 - start);
  let fog = mix(
    groundFog.fogColor, groundFog.horizonColor, smoothstep(groundFog.range.w, 1.0, depth)
  );
  output.color = pow(fog, vec4<f32>(1.0 / 2.2)) * (amount * amount * groundFog.options.w);
  output.depth = screenDepth;
  return output;
}
`;

/** What is nearer than the ground, such as a building, hides the fog. The fog writes no depth. */
const FOG_PARAMETERS = {...SKY_PARAMETERS, depthCompare: 'less-equal'} as const;

/**
 * With an extension of the app, such as a `MaskExtension`, which can cut the basemap: the fog is as
 * transparent as what is drawn before it, as the fog of a terrain is.
 */
const CUT_FOG_PARAMETERS = {
  ...FOG_PARAMETERS,
  blendColorSrcFactor: 'dst-alpha',
  blendAlphaSrcFactor: 'dst-alpha'
} as const;

/** The uniforms that draw the fog of a `sky` on the ground of a view, or null for a view without fog. */
export function getGroundFogUniforms(viewport: Viewport, sky: unknown): GroundFogUniforms | null {
  const {fogColor, horizonColor, range, opacity} = getTerrainFogUniforms(viewport, sky);
  const skyUniforms =
    opacity > 0 &&
    getSkyUniforms(viewport, {
      pass: 'sky',
      sky: evaluateStyleSky(sky, viewport.zoom),
      light: {anchor: 'viewport', position: [1, 0, 0]}
    });
  if (!skyUniforms) {
    return null;
  }
  const {projectionMatrix, viewMatrixInverse} = viewport;
  const getRow = (row: number): [number, number, number, number] => [
    viewMatrixInverse[row],
    viewMatrixInverse[4 + row],
    viewMatrixInverse[8 + row],
    viewMatrixInverse[12 + row]
  ];
  return {
    inverseProjection: skyUniforms.inverseProjection,
    fogColor,
    horizonColor,
    range,
    ground: skyUniforms.ground,
    worldX: getRow(0),
    worldY: getRow(1),
    options: [
      0.5 - projectionMatrix[10] / 2,
      projectionMatrix[14] / 2,
      skyUniforms.options[1],
      opacity
    ]
  };
}

/**
 * Draws the fog of the style's `sky` over the ground of a pitched map without `terrain`, as MapLibre GL
 * JS does: after the last layer that is flat on the ground. With a `terrain`, `TerrainFogExtension` draws
 * it. On WebGL and WebGPU.
 */
export class GroundFogLayer extends Layer<GroundFogLayerProps & LayerProps> {
  static layerName = 'GroundFogLayer';
  static defaultProps: DefaultProps<GroundFogLayerProps> = {
    sky: {type: 'object', value: null, compare: true}
  } as any;

  declare state: {model?: Model};

  initializeState(): void {
    this.state = {};
  }

  /** The model takes only the uniforms of the fog, which `draw` sets: not deck.gl's shader modules. */
  setShaderModuleProps(): void {}

  draw({shaderModuleProps}: any): void {
    if (!this.props.sky || shaderModuleProps?.picking?.isActive) {
      return;
    }
    // In a repeated map, deck.gl draws the layer once for each copy of the world, with the viewport of the copy.
    const viewport = shaderModuleProps?.project?.viewport ?? this.context.viewport;
    const uniforms = getGroundFogUniforms(viewport, this.props.sky);
    if (!uniforms) {
      return;
    }
    const model = (this.state.model ??= this.createModel());
    model.shaderInputs.setProps({groundFog: uniforms});
    // deck.gl gives the layer's models the layer's parameters before each draw.
    model.setParameters(this.props.extensions?.length ? CUT_FOG_PARAMETERS : FOG_PARAMETERS);
    model.draw(this.context.renderPass);
  }

  /** The model is made for the first view with fog: most views have a pitch without it. */
  private createModel(): Model {
    return new Model(this.context.device, {
      id: `${this.props.id}-fog`,
      source: SOURCE,
      vs: VS,
      fs: FS,
      modules: [groundFogUniforms],
      geometry: new Geometry({
        topology: 'triangle-strip',
        attributes: {positions: {size: 2, value: new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1])}}
      }),
      parameters: FOG_PARAMETERS
    });
  }
}
