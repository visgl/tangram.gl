// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {
  Layer,
  log,
  picking,
  project32,
  type Accessor,
  type DefaultProps,
  type LayerExtension,
  type LayerProps,
  type UpdateParameters
} from '@deck.gl/core';
import {_TerrainExtension as TerrainExtension} from '@deck.gl/extensions';
import type {Framebuffer, Texture} from '@luma.gl/core';
import {Geometry, Model} from '@luma.gl/engine';
import type {ShaderModule} from '@luma.gl/shaders';
import type {FeatureStateLookup} from './feature-state';
import {isGlobeViewport} from './is-globe-viewport';
import {getVerticesInTile} from './projected-tile-data';
import {createPaintByZoom, getZoomsInStep, type PaintByZoom} from './paint-by-zoom';
import {
  lngLatToMercatorWorld,
  mercatorWorldToLngLat,
  MERCATOR_WORLD_SIZE
} from './projected-viewport';
import {getStyleAccessor, type StyleAccessor} from './style-accessor';
import {
  compileStylePropertyValue,
  getCompiledStyleProperty,
  getStylePropertyDefault,
  type CompiledStyleProperty,
  type StyleFeature
} from './style-expression';
import type {ResolvedBasemapStyleLayer as BasemapStyleLayer} from './style-resolver';
import {getLayerPaintZoom} from './zoom-paint-extension';

const DEFAULT_RADIUS = getStylePropertyDefault('heatmap-radius') as number;
const DEFAULT_WEIGHT = getStylePropertyDefault('heatmap-weight') as number;
const DEFAULT_INTENSITY = getStylePropertyDefault('heatmap-intensity') as number;
const DEFAULT_OPACITY = getStylePropertyDefault('heatmap-opacity') as number;

const toRadius = (value: unknown) => Math.max(0, Number(value ?? DEFAULT_RADIUS) || 0);
const toIntensity = (value: unknown) => Math.max(0, Number(value ?? DEFAULT_INTENSITY) || 0);
const toOpacity = (value: unknown) => Math.min(1, Math.max(0, Number(value ?? DEFAULT_OPACITY) || 0));
const getRadiusByZoom = createPaintByZoom(['heatmap-radius'], ([value]) => toRadius(value));
const getIntensityByZoom = createPaintByZoom(['heatmap-intensity'], ([value]) => toIntensity(value));
const getOpacityByZoom = createPaintByZoom(['heatmap-opacity'], ([value]) => toOpacity(value));

/** The texels of a color ramp, as MapLibre GL JS renders `heatmap-color`. */
export const COLOR_RAMP_SIZE = 256;

/**
 * The density texture is a quarter of the drawing buffer wide and high, as MapLibre GL JS draws
 * it, and filtered linearly when it is colored.
 */
const DENSITY_TEXTURE_SCALE = 4;

/** A point of a heatmap: its longitude/latitude position and the feature it comes from. */
export type HeatmapPoint = {
  position: [number, number];
  feature: StyleFeature;
};

const kernelUniformBlock = /* glsl */ `\
layout(std140) uniform heatmapKernelUniforms {
  float intensity;
  float radiusScale;
} heatmapKernel;
`;

type HeatmapKernelProps = {
  intensity: number;
  /** Multiplies the radius of each point. */
  radiusScale: number;
};

const heatmapKernelUniforms = {
  name: 'heatmapKernel',
  source: /* wgsl */ `
struct HeatmapKernelUniforms { intensity: f32, radiusScale: f32 };
@group(0) @binding(auto) var<uniform> heatmapKernel: HeatmapKernelUniforms;
`,
  vs: kernelUniformBlock,
  fs: kernelUniformBlock,
  uniformTypes: {intensity: 'f32', radiusScale: 'f32'}
} as const satisfies ShaderModule<HeatmapKernelProps>;

/**
 * MapLibre GL JS's kernel (`heatmap.vertex.glsl`): a Gaussian of standard deviation
 * `heatmap-radius / 3` pixels on the map plane, drawn on a square that ends where the kernel
 * falls below `ZERO`. Kernels whose peak is below `ZERO` are not drawn.
 *
 * On a globe the corners of the square lie on the sphere, and the part of it behind the horizon is
 * clipped, as in MapLibre GL JS: the depth of a vertex is 1, the end of the clip volume, on the plane
 * through the horizon, and lower on the side of the camera. Nothing else reads the depth.
 */
const kernelVs = /* glsl */ `\
#version 300 es
#define SHADER_NAME basemap-heatmap-kernel-vertex-shader

in vec3 positions;
in vec3 instancePositions;
in vec3 instancePositions64Low;
in float instanceWeights;
in float instanceRadius;

out vec2 vExtrude;
out float vWeight;

const float ZERO = 1.0 / 255.0 / 16.0;
const float GAUSS_COEF = 0.3989422804014327;

/**
 * The largest angle from the point of a kernel to the sides of its square on a globe. It is less than
 * a quarter of a turn, where the tangent has no value. The sides can be behind the horizon, but not the
 * vertices around the point: a triangle with all its vertices behind the horizon is not drawn.
 */
float getMaxAngle() {
  return 1.5 * min(1.0, acos(GLOBE_RADIUS / length(project.cameraPosition)));
}

float getHorizonDepth(vec3 commonPosition) {
  float cameraDistance = length(project.cameraPosition);
  float height = dot(commonPosition, project.cameraPosition) / cameraDistance;
  return 1.0 - (height / GLOBE_RADIUS - GLOBE_RADIUS / cameraDistance);
}

void main(void) {
  geometry.worldPosition = instancePositions;
  vWeight = instanceWeights;
  float radius = instanceRadius * heatmapKernel.radiusScale;
  float S = sqrt(-2.0 * log(ZERO / instanceWeights / heatmapKernel.intensity / GAUSS_COEF)) / 3.0;
  if (!(S > 0.0) || !(radius > 0.0)) {
    gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
    return;
  }
  bool isGlobe = project.projectionMode == PROJECTION_MODE_GLOBE;
  if (isGlobe) {
    S = min(S, getMaxAngle() * GLOBE_RADIUS / project_pixel_size(radius));
  }
  vExtrude = S * positions.xy;
  vec2 offset = project_pixel_size(vExtrude * radius);
  if (isGlobe) {
    offset = tan(offset / GLOBE_RADIUS) * GLOBE_RADIUS;
  }
  gl_Position = project_position_to_clipspace(
    instancePositions, instancePositions64Low, vec3(offset, 0.0), geometry.position
  );
  if (isGlobe) {
    geometry.position.xyz = normalize(geometry.position.xyz) * GLOBE_RADIUS;
    gl_Position = project_common_position_to_clipspace(geometry.position);
  }
  DECKGL_FILTER_GL_POSITION(gl_Position, geometry);
  if (isGlobe) {
    gl_Position.z = getHorizonDepth(geometry.position.xyz) * gl_Position.w;
  }
}
`;

const kernelFs = /* glsl */ `\
#version 300 es
#define SHADER_NAME basemap-heatmap-kernel-fragment-shader

precision highp float;

in vec2 vExtrude;
in float vWeight;

out vec4 fragColor;

const float GAUSS_COEF = 0.3989422804014327;

void main(void) {
  float d = -0.5 * 3.0 * 3.0 * dot(vExtrude, vExtrude);
  float density = vWeight * heatmapKernel.intensity * GAUSS_COEF * exp(d);
  fragColor = vec4(density, 1.0, 1.0, 1.0);
}
`;

const kernelWGSL = /* wgsl */ `
struct Attributes {
  @location(0) positions: vec3<f32>,
  @location(1) instancePositions: vec3<f32>,
  @location(2) instancePositions64Low: vec3<f32>,
  @location(3) instanceWeights: f32,
  @location(4) instanceRadius: f32,
};

struct Varyings {
  @builtin(position) position: vec4<f32>,
  @location(0) extrude: vec2<f32>,
  @location(1) weight: f32,
};

const GAUSS_COEF = 0.3989422804014327;
const ZERO = 1.0 / 255.0 / 16.0;

/** As in the GLSL shader. */
fn getMaxAngle() -> f32 {
  return 1.5 * min(1.0, acos(GLOBE_RADIUS / length(project.cameraPosition)));
}

fn getHorizonDepth(commonPosition: vec3<f32>) -> f32 {
  let cameraDistance = length(project.cameraPosition);
  let height = dot(commonPosition, project.cameraPosition) / cameraDistance;
  return 1.0 - (height / GLOBE_RADIUS - GLOBE_RADIUS / cameraDistance);
}

@vertex
fn vertexMain(attributes: Attributes) -> Varyings {
  var result: Varyings;
  let radius = attributes.instanceRadius * heatmapKernel.radiusScale;
  let peak = attributes.instanceWeights * heatmapKernel.intensity * GAUSS_COEF;
  if (peak <= ZERO || radius <= 0.0) {
    result.position = vec4<f32>(0.0, 0.0, 2.0, 1.0);
    return result;
  }
  result.weight = attributes.instanceWeights;
  var size = sqrt(-2.0 * log(ZERO / peak)) / 3.0;
  let isGlobe = project.projectionMode == PROJECTION_MODE_GLOBE;
  if (isGlobe) {
    size = min(size, getMaxAngle() * GLOBE_RADIUS / project_pixel_size_float(radius));
  }
  result.extrude = size * attributes.positions.xy;
  var offset = project_pixel_size_vec2(result.extrude * radius);
  if (isGlobe) {
    offset = tan(offset / GLOBE_RADIUS) * GLOBE_RADIUS;
  }
  let projection = project_position_to_clipspace_and_commonspace(
    attributes.instancePositions, attributes.instancePositions64Low, vec3<f32>(offset, 0.0)
  );
  geometry.worldPosition = attributes.instancePositions;
  geometry.position = projection.commonPosition;
  result.position = projection.clipPosition;
  if (isGlobe) {
    geometry.position = vec4<f32>(normalize(projection.commonPosition.xyz) * GLOBE_RADIUS, 1.0);
    result.position = project_common_position_to_clipspace(geometry.position);
  }
  DECKGL_FILTER_GL_POSITION(&result.position, geometry);
  if (isGlobe) {
    result.position.z = getHorizonDepth(geometry.position.xyz) * result.position.w;
  }
  return result;
}

@fragment
fn fragmentMain(input: Varyings) -> @location(0) vec4<f32> {
  let d = -4.5 * dot(input.extrude, input.extrude);
  let density = input.weight * heatmapKernel.intensity * GAUSS_COEF * exp(d);
  return vec4<f32>(density, 1.0, 1.0, 1.0);
}
`;

const compositeUniformBlock = /* glsl */ `\
layout(std140) uniform heatmapColorUniforms {
  float opacity;
} heatmapColor;
`;

type HeatmapColorProps = {opacity: number};

const heatmapColorUniforms = {
  name: 'heatmapColor',
  source: /* wgsl */ `
struct HeatmapColorUniforms { opacity: f32 };
@group(0) @binding(auto) var<uniform> heatmapColor: HeatmapColorUniforms;
`,
  vs: compositeUniformBlock,
  fs: compositeUniformBlock,
  uniformTypes: {opacity: 'f32'}
} as const satisfies ShaderModule<HeatmapColorProps>;

const compositeVs = /* glsl */ `\
#version 300 es
#define SHADER_NAME basemap-heatmap-color-vertex-shader

in vec2 positions;
out vec2 vTexCoord;

void main(void) {
  vTexCoord = positions * 0.5 + 0.5;
  gl_Position = vec4(positions, 0.0, 1.0);
}
`;

/** MapLibre GL JS's `heatmap_texture.fragment.glsl`: the density, colored by the ramp. */
const compositeFs = /* glsl */ `\
#version 300 es
#define SHADER_NAME basemap-heatmap-color-fragment-shader

precision highp float;

uniform sampler2D densityTexture;
uniform sampler2D colorRamp;

in vec2 vTexCoord;
out vec4 fragColor;

void main(void) {
  float density = texture(densityTexture, vTexCoord).r;
  fragColor = texture(colorRamp, vec2(density, 0.5)) * heatmapColor.opacity;
}
`;

const compositeWGSL = /* wgsl */ `
@group(0) @binding(auto) var densityTexture: texture_2d<f32>;
@group(0) @binding(auto) var densityTextureSampler: sampler;
@group(0) @binding(auto) var colorRamp: texture_2d<f32>;
@group(0) @binding(auto) var colorRampSampler: sampler;

struct Varyings {
  @builtin(position) position: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vertexMain(@location(0) positions: vec2<f32>) -> Varyings {
  var result: Varyings;
  result.position = vec4<f32>(positions, 0.0, 1.0);
  result.uv = positions * vec2<f32>(0.5, -0.5) + 0.5;
  return result;
}

@fragment
fn fragmentMain(input: Varyings) -> @location(0) vec4<f32> {
  let density = textureSample(densityTexture, densityTextureSampler, input.uv).r;
  return textureSample(colorRamp, colorRampSampler, vec2<f32>(density, 0.5)) * heatmapColor.opacity;
}
`;

/** Additive blending, which sums the kernels into a density. */
const KERNEL_PARAMETERS = {
  blend: true,
  blendColorOperation: 'add',
  blendColorSrcFactor: 'one',
  blendColorDstFactor: 'one',
  blendAlphaOperation: 'add',
  blendAlphaSrcFactor: 'one',
  blendAlphaDstFactor: 'one',
  depthWriteEnabled: false,
  depthCompare: 'always',
  cullMode: 'none'
} as const;

/** The ramp is premultiplied, so the colored density is blended as premultiplied color. */
const COMPOSITE_PARAMETERS = {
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

/** Props of {@link BasemapHeatmapLayer}. */
export type BasemapHeatmapLayerProps<DataT = HeatmapPoint> = {
  data: DataT[];
  /** The longitude/latitude of a point. */
  getPosition?: Accessor<DataT, [number, number]>;
  /** `heatmap-weight`: a point's share of the density. */
  getWeight?: Accessor<DataT, number>;
  /** `heatmap-radius`, in pixels. */
  getRadius?: Accessor<DataT, number>;
  /** `heatmap-intensity`: multiplies the density of every point. */
  intensity?: number;
  /**
   * `heatmap-color`, as `COLOR_RAMP_SIZE` premultiplied RGBA texels, from density 0 to 1 (see
   * `getHeatmapColorRamp`). The layer's `opacity` is `heatmap-opacity`.
   */
  colorRamp: Uint8Array;
  /** Gives `heatmap-opacity` at the zoom of each frame, which multiplies `opacity`. */
  opacityAtZoom?: PaintByZoom<number> | null;
  /** Gives `heatmap-intensity` at the zoom of each frame, in place of `intensity`. */
  intensityAtZoom?: PaintByZoom<number> | null;
  /** Gives `heatmap-radius` at the zoom of each frame, which multiplies `getRadius`. */
  radiusAtZoom?: PaintByZoom<number> | null;
  /** The zoom at which the layer was made (see `getZoomPaintZoom`). */
  zoomPaintGeneration?: {zoom: number} | null;
};

type DensityTarget = {framebuffer: Framebuffer; texture: Texture};

/**
 * The square of a kernel or a circle, from -1 to 1. On a globe, where its corners lie on the sphere,
 * it is divided into three by three parts, as MapLibre GL JS divides it (`CircleBucket.addFeature`):
 * the middle of a large square would be below the sphere otherwise. A square with `hasCenter` has a
 * vertex in its middle, for a depth that changes there.
 */
export function createSquareGeometry(isOnGlobe: boolean, hasCenter = false): Geometry {
  const steps = isOnGlobe ? [-1, -3 / 7, 3 / 7, 1] : hasCenter ? [-1, 0, 1] : [-1, 1];
  const positions: number[][] = [];
  for (let column = 0; column < steps.length - 1; column++) {
    const strip = steps.flatMap(y => [[steps[column], y, 0], [steps[column + 1], y, 0]]);
    // Triangles without an area connect the strip of the previous column to this one.
    positions.push(...positions.slice(-1), ...(column > 0 ? [strip[0]] : []), ...strip);
  }
  return new Geometry({
    topology: 'triangle-strip',
    attributes: {positions: {size: 3, value: new Float32Array(positions.flat())}}
  });
}

/**
 * Draws a `heatmap` style layer as MapLibre GL JS does: each point adds a Gaussian kernel to a
 * density texture a quarter of the drawing buffer's size, with additive blending, and the density
 * is then colored by `heatmap-color` over the whole view. Kernels are on the map plane: on a globe
 * they lie on the sphere, and in a projected view on the plane of the view's projection. With
 * deck.gl's `_TerrainExtension`, each is at the height of the terrain at its point.
 */
export class BasemapHeatmapLayer<DataT = HeatmapPoint> extends Layer<
  Required<BasemapHeatmapLayerProps<DataT>> & LayerProps
> {
  static layerName = 'BasemapHeatmapLayer';
  static defaultProps: DefaultProps<BasemapHeatmapLayerProps<any>> = {
    getPosition: {type: 'accessor', value: (point: HeatmapPoint) => point.position},
    getWeight: {type: 'accessor', value: DEFAULT_WEIGHT},
    getRadius: {type: 'accessor', value: DEFAULT_RADIUS},
    intensity: {type: 'number', value: DEFAULT_INTENSITY},
    colorRamp: {type: 'object', value: null, compare: true},
    opacityAtZoom: {type: 'function', value: null, ignore: false, optional: true},
    intensityAtZoom: {type: 'function', value: null, ignore: false, optional: true},
    radiusAtZoom: {type: 'function', value: null, ignore: false, optional: true},
    zoomPaintGeneration: {type: 'object', value: null, compare: 1}
  } as any;

  declare state: {
    model?: Model;
    /** Whether the kernels of `model` are divided for a globe (see `createSquareGeometry`). */
    hasGlobeKernels?: boolean;
    compositeModel?: Model;
    colorRampTexture?: Texture;
    /** The density texture of each view, by viewport id. */
    densityTargets: Map<string, DensityTarget>;
    densityFormat: 'rgba16float' | 'rgba8unorm';
  };

  getShaders() {
    return super.getShaders({
      source: kernelWGSL,
      vs: kernelVs,
      fs: kernelFs,
      // The WGSL of deck.gl's terrain uses the picking module.
      modules: [project32, picking, heatmapKernelUniforms]
    });
  }

  initializeState(): void {
    const {device} = this.context;
    this.state = {densityTargets: new Map(), densityFormat: 'rgba16float'};
    // MapLibre GL JS accumulates the density in half floats.
    if (!device.isTextureFormatRenderable('rgba16float')) {
      log.warn(
        `${this.id}: rendering to half-float textures is not supported, heatmap densities are clamped`
      )();
      this.state.densityFormat = 'rgba8unorm';
    }
    this.getAttributeManager()!.addInstanced({
      instancePositions: {
        size: 3,
        type: 'float64',
        fp64: this.use64bitPositions(),
        accessor: 'getPosition',
        ...this.usePositionTransforms()
      },
      instanceWeights: {size: 1, accessor: 'getWeight', defaultValue: DEFAULT_WEIGHT},
      instanceRadius: {size: 1, accessor: 'getRadius', defaultValue: DEFAULT_RADIUS}
    });
    this.state.model = this.getKernelModel();
    this.state.compositeModel = new Model(device, {
      id: `${this.props.id}-color`,
      source: compositeWGSL,
      vs: compositeVs,
      fs: compositeFs,
      modules: [heatmapColorUniforms],
      geometry: new Geometry({
        topology: 'triangle-strip',
        attributes: {positions: {size: 2, value: new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1])}}
      }),
      parameters: COMPOSITE_PARAMETERS
    });
    this.state.colorRampTexture = device.createTexture({
      format: 'rgba8unorm',
      width: COLOR_RAMP_SIZE,
      height: 1,
      mipLevels: 1,
      sampler: {
        minFilter: 'linear',
        magFilter: 'linear',
        addressModeU: 'clamp-to-edge',
        addressModeV: 'clamp-to-edge'
      }
    });
  }

  private getKernelModel(): Model {
    this.state.hasGlobeKernels = isGlobeViewport(this.context.viewport);
    return new Model(this.context.device, {
      ...this.getShaders(),
      id: this.props.id,
      bufferLayout: this.getAttributeManager()!.getBufferLayouts(),
      geometry: createSquareGeometry(this.state.hasGlobeKernels),
      isInstanced: true
    });
  }

  updateState(params: UpdateParameters<this>): void {
    super.updateState(params);
    if (!this.state.model) {
      return;
    }
    if (params.changeFlags.extensionsChanged) {
      this.state.model.destroy();
      this.state.model = this.getKernelModel();
      this.getAttributeManager()!.invalidateAll();
    }
    const {colorRamp} = params.props;
    if (colorRamp && colorRamp !== params.oldProps.colorRamp) {
      this.state.colorRampTexture!.writeData(colorRamp);
    }
  }

  finalizeState(context: any): void {
    super.finalizeState(context);
    this.state.compositeModel?.destroy();
    this.state.colorRampTexture?.destroy();
    for (const target of this.state.densityTargets.values()) {
      target.framebuffer.destroy();
      target.texture.destroy();
    }
    this.state.densityTargets.clear();
  }

  /** The density texture of the current view, a quarter of its size in device pixels. */
  private getDensityTarget(width: number, height: number): DensityTarget {
    const {viewport, device} = this.context;
    const key = viewport.id || 'default';
    let target = this.state.densityTargets.get(key);
    if (target && (target.texture.width !== width || target.texture.height !== height)) {
      target.framebuffer.destroy();
      target.texture.destroy();
      target = undefined;
    }
    if (!target) {
      const texture = device.createTexture({
        id: `${this.props.id}-density`,
        format: this.state.densityFormat,
        width,
        height,
        mipLevels: 1,
        sampler: {
          minFilter: 'linear',
          magFilter: 'linear',
          addressModeU: 'clamp-to-edge',
          addressModeV: 'clamp-to-edge'
        }
      });
      const framebuffer = device.createFramebuffer({
        width,
        height,
        colorAttachments: [texture],
        // Match the WebGPU pipeline's default depth format.
        depthStencilAttachment: device.type === 'webgpu' ? 'depth24plus' : null
      });
      target = {framebuffer, texture};
      this.state.densityTargets.set(key, target);
    }
    return target;
  }

  draw(options: any): void {
    const {shaderModuleProps} = options;
    const {model, compositeModel, colorRampTexture} = this.state;
    const {colorRamp, opacityAtZoom, intensityAtZoom, radiusAtZoom} = this.props;
    const [zoom] = getLayerPaintZoom(this, options);
    const opacity = this.props.opacity * (opacityAtZoom?.(zoom) ?? 1);
    const intensity = intensityAtZoom?.(zoom) ?? this.props.intensity;
    const instanceCount = this.getNumInstances();
    if (!model || !compositeModel || !colorRamp || !(opacity > 0) || instanceCount === 0) {
      return;
    }
    if (shaderModuleProps?.picking?.isActive) {
      return;
    }
    const {viewport, device, renderPass} = this.context;
    // The view can change between a map and a globe while the layer lives.
    const isGlobe = isGlobeViewport(viewport);
    if (isGlobe !== this.state.hasGlobeKernels) {
      this.state.hasGlobeKernels = isGlobe;
      model.setGeometry(createSquareGeometry(isGlobe));
    }
    const pixelRatio = shaderModuleProps?.project?.devicePixelRatio ?? 1;
    const width = Math.max(1, Math.floor((viewport.width * pixelRatio) / DENSITY_TEXTURE_SCALE));
    const height = Math.max(1, Math.floor((viewport.height * pixelRatio) / DENSITY_TEXTURE_SCALE));
    const target = this.getDensityTarget(width, height);

    model.shaderInputs.setProps({heatmapKernel: {intensity, radiusScale: radiusAtZoom?.(zoom) ?? 1}});
    model.setInstanceCount(instanceCount);
    // deck.gl gives the layer's models the layer's parameters before each draw.
    model.setParameters(KERNEL_PARAMETERS);
    // WebGPU cannot open a second pass on the encoder of the active deck.gl pass.
    // Submit the density commands first so that the composite can sample their result.
    const encoder = device.type === 'webgpu' ? device.createCommandEncoder() : null;
    const densityPass = (encoder ?? device).beginRenderPass({
      id: `${this.props.id}-density`,
      framebuffer: target.framebuffer,
      parameters: {viewport: [0, 0, width, height]},
      clearColor: [0, 0, 0, 0],
      clearDepth: false,
      clearStencil: false
    });
    try {
      model.draw(densityPass);
    } finally {
      densityPass.end();
    }

    if (encoder) {
      device.submit(encoder.finish());
    }

    compositeModel.shaderInputs.setProps({heatmapColor: {opacity}});
    compositeModel.setBindings({densityTexture: target.texture, colorRamp: colorRampTexture!});
    compositeModel.draw(renderPass);
  }
}

const colorRampCache = new WeakMap<CompiledStyleProperty, Uint8Array>();
let defaultColor: CompiledStyleProperty | null | undefined;

/**
 * `heatmap-color` as `COLOR_RAMP_SIZE` premultiplied RGBA texels, as MapLibre GL JS renders the
 * ramp (`renderColorRamp`): the color at density `i / 255`, rounded to 8 bits unpremultiplied and
 * then premultiplied, as WebGL premultiplies the ramp it uploads. The same array is returned while
 * the property is unchanged.
 */
export function getHeatmapColorRamp(styleLayer: BasemapStyleLayer): Uint8Array {
  let property = getCompiledStyleProperty(styleLayer, 'heatmap-color');
  if (!property) {
    defaultColor ??= compileStylePropertyValue(
      'heatmap-color',
      getStylePropertyDefault('heatmap-color')
    );
    property = defaultColor!;
  }
  let ramp = colorRampCache.get(property);
  if (!ramp) {
    ramp = new Uint8Array(COLOR_RAMP_SIZE * 4);
    for (let index = 0; index < COLOR_RAMP_SIZE; index++) {
      const color = property.evaluateWithGlobals({
        zoom: 0,
        heatmapDensity: index / (COLOR_RAMP_SIZE - 1)
      }) as number[] | null;
      const alpha = Math.round((color?.[3] ?? 0) * 255);
      for (let channel = 0; channel < 3; channel++) {
        const straight = alpha > 0 ? Math.round(color![channel]) : 0;
        ramp[index * 4 + channel] = Math.round((straight * alpha) / 255);
      }
      ramp[index * 4 + 3] = alpha;
    }
    colorRampCache.set(property, ramp);
  }
  return ramp;
}

type TileIndex = {x: number; y: number; z: number};

const tilePointCache = new WeakMap<any[], Map<string, HeatmapPoint[]>>();

/**
 * How far before an edge of a tile a point in longitude/latitude is on the edge, in widths of the
 * world. The conversion from the coordinates of the tile has rounding errors of up to about 1e-15.
 */
const TILE_EDGE_TOLERANCE = 1e-14;

/**
 * The points of a tile's features (each point of a multipoint, and each vertex of a line or polygon)
 * that lie in the tile, with their longitude/latitude. A tile's features include a buffer around it,
 * which its neighbors also hold; MapLibre GL JS leaves out the points outside a tile, so that each
 * point adds to the density once. `features` are tile-local, from 0 to 1 across the tile, or in
 * longitude/latitude with `lngLat`. `tileFeatures` is the content of the tile that they are from (see
 * `getVerticesInTile`).
 */
export function getHeatmapPoints(
  features: any[],
  index: TileIndex,
  lngLat: boolean,
  tileFeatures: object = features
): HeatmapPoint[] {
  const key = `${index.x}/${index.y}/${index.z}/${lngLat}`;
  let cache = tilePointCache.get(features);
  if (!cache) {
    cache = new Map();
    tilePointCache.set(features, cache);
  }
  let points = cache.get(key);
  if (!points) {
    points = [];
    const scale = 2 ** index.z;
    const add = (feature: StyleFeature, coordinates: number[]) => {
      let x: number;
      let y: number;
      let position: [number, number];
      if (lngLat) {
        const [worldX, worldY] = lngLatToMercatorWorld([coordinates[0], coordinates[1]]);
        x = (worldX / MERCATOR_WORLD_SIZE + TILE_EDGE_TOLERANCE) * scale - index.x;
        y = (1 - worldY / MERCATOR_WORLD_SIZE + TILE_EDGE_TOLERANCE) * scale - index.y;
        position = [coordinates[0], coordinates[1]];
      } else {
        [x, y] = coordinates;
        position = mercatorWorldToLngLat([
          (MERCATOR_WORLD_SIZE * (index.x + x)) / scale,
          MERCATOR_WORLD_SIZE * (1 - (index.y + y) / scale)
        ]) as [number, number];
      }
      if (x >= 0 && x < 1 && y >= 0 && y < 1) {
        points!.push({position, feature});
      }
    };
    for (const feature of features) {
      const geometry = feature.geometry;
      if (geometry?.type === 'Point') {
        add(feature, geometry.coordinates);
      } else if (geometry?.type === 'MultiPoint') {
        for (const coordinates of geometry.coordinates) {
          add(feature, coordinates);
        }
      } else {
        for (const vertex of getVerticesInTile(feature, tileFeatures)) {
          if (lngLat) {
            points.push({position: [vertex[0], vertex[1]], feature});
          } else {
            add(feature, vertex);
          }
        }
      }
    }
    cache.set(key, points);
  }
  return points;
}

/**
 * The tiles of `tiles` that no other tile of `tiles` covers. Where a tile and its ancestor are both
 * drawn, as while the tile's siblings load, MapLibre GL JS draws the heatmap of the ancestor only.
 */
export function getTilesWithoutDrawnAncestor<T extends {index: TileIndex}>(tiles: T[]): T[] {
  const drawn = new Set(tiles.map(({index}) => `${index.x}/${index.y}/${index.z}`));
  return tiles.filter(({index}) => {
    for (let z = index.z - 1; z >= 0; z--) {
      const scale = 2 ** (index.z - z);
      if (drawn.has(`${Math.floor(index.x / scale)}/${Math.floor(index.y / scale)}/${z}`)) {
        return false;
      }
    }
    return true;
  });
}

/** A style accessor of features as an accessor of the points that carry them. */
function getPointAccessor<T>(accessor: StyleAccessor<T>): StyleAccessor<T> {
  const {value} = accessor;
  if (typeof value !== 'function') {
    return accessor;
  }
  const evaluate = value as (feature: StyleFeature) => T;
  return {...accessor, value: ((point: HeatmapPoint) => evaluate(point.feature)) as any};
}

/**
 * The layer of a `heatmap` style layer, drawing the points of all of its run's drawn tiles (see
 * `getHeatmapPoints`). `heatmap-radius` and `heatmap-weight` are evaluated per feature, with its
 * state from `featureState`. The layer evaluates `heatmap-intensity`, `heatmap-opacity`, and a
 * `heatmap-radius` that depends on the zoom only, at the zoom of each frame. Nothing is drawn at
 * `heatmap-opacity: 0`, as in MapLibre GL JS.
 */
export function createHeatmapSubLayer({
  props,
  styleLayer,
  points,
  zoom,
  featureState
}: {
  props: Record<string, any>;
  styleLayer: BasemapStyleLayer;
  points: HeatmapPoint[];
  zoom: number;
  featureState?: FeatureStateLookup;
}): BasemapHeatmapLayer | null {
  const getAccessor = (name: string, defaultValue: number) =>
    getPointAccessor(
      getStyleAccessor(
        styleLayer,
        [name],
        zoom,
        ([value]) => Math.max(0, Number(value ?? defaultValue) || 0),
        featureState
      )
    );
  const radiusAtZoom = getRadiusByZoom(styleLayer);
  const radius = radiusAtZoom ? {value: 1} : getAccessor('heatmap-radius', DEFAULT_RADIUS);
  const weight = getAccessor('heatmap-weight', DEFAULT_WEIGHT);
  const intensity = getStyleAccessor(styleLayer, ['heatmap-intensity'], zoom, ([value]) =>
    toIntensity(value)
  ).value as number;
  const opacity = getStyleAccessor(styleLayer, ['heatmap-opacity'], zoom, ([value]) =>
    toOpacity(value)
  ).value as number;
  const opacityAtZoom = getOpacityByZoom(styleLayer);
  const isHidden = opacityAtZoom
    ? getZoomsInStep(styleLayer, 'heatmap-opacity', zoom).every(value => opacityAtZoom(value) === 0)
    : opacity === 0;
  if (points.length === 0 || isHidden) {
    return null;
  }
  return new BasemapHeatmapLayer({
    ...props,
    data: points,
    // Points are in longitude/latitude, whatever the tile layer's coordinates.
    coordinateSystem: 'lnglat',
    coordinateOrigin: [0, 0, 0],
    modelMatrix: null,
    // The kernel shaders run only the position hook of deck.gl, which the terrain uses.
    extensions: (props.extensions ?? []).filter(
      (extension: LayerExtension) => extension instanceof TerrainExtension
    ),
    terrainDrawMode: 'offset',
    pickable: false,
    opacity: (props.opacity ?? 1) * (opacityAtZoom ? 1 : opacity),
    opacityAtZoom,
    intensityAtZoom: getIntensityByZoom(styleLayer),
    radiusAtZoom,
    zoomPaintGeneration: {zoom},
    getRadius: radius.value,
    getWeight: weight.value,
    intensity,
    colorRamp: getHeatmapColorRamp(styleLayer),
    updateTriggers: {
      getRadius: radius.updateTrigger,
      getWeight: weight.updateTrigger
    }
  } as any);
}
