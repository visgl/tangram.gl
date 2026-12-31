// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {
  Layer,
  type CompositeLayer,
  type DefaultProps,
  type LayerExtension,
  type LayerDrawOptions,
  type LayerProps,
  type Viewport
} from '@deck.gl/core';
import {
  type Device,
  type Framebuffer,
  Texture,
  type TextureFormatColor,
  textureFormatDecoder
} from '@luma.gl/core';
import {Geometry, Model} from '@luma.gl/engine';
import type {ShaderModule} from '@luma.gl/shaders';
import {Matrix4} from '@math.gl/core/matrix';
import {isGlobeViewport} from './is-globe-viewport';
import {
  getLayerBlendMode,
  LAYER_BLEND_DRAWS,
  type LayerBlendMode,
  type LayerBlendOutput
} from './layer-blend';
import {
  drawLayers,
  getDrawingLayers,
  getLayerTree,
  isDrawnInViewport,
  type LayerGroupFilterContext
} from './layer-group';
import {getStyleZoom} from './projected-viewport';
import {getZoomPaintZoom} from './style-accessor';
import {getCompiledStyleProperty, type CompiledStyleProperty} from './style-expression';
import type {ResolvedBasemapStyleLayer as BasemapStyleLayer} from './style-resolver';
import {COVER_PASS} from './terrain-culling';

type RenderPass = LayerDrawOptions['renderPass'];

/** How the style layers of a deck.gl layer draw on the map as a whole. */
export type LayerBlending = Pick<LayerOpacities, 'has' | 'getOpacity' | 'getBlendMode'>;

/**
 * The `fill-layer-opacity` and `line-layer-opacity`, and the `fill-layer-blend` and
 * `line-layer-blend`, of the style layers of a tile layer. A style layer that has none of them, or
 * only an opacity that is always 1 and the blend mode `normal`, does not draw as a whole.
 */
export class LayerOpacities {
  private readonly properties = new Map<number, CompiledStyleProperty>();
  private readonly blendModes = new Map<number, LayerBlendMode>();

  /** `zoom` is the zoom that the sublayers of `styleLayers` are generated at. */
  constructor(
    styleLayers: readonly BasemapStyleLayer[],
    private readonly zoom: number
  ) {
    styleLayers.forEach((styleLayer, index) => {
      const {type} = styleLayer;
      const property =
        type === 'fill' || type === 'line'
          ? getCompiledStyleProperty(styleLayer, `${type}-layer-opacity`)
          : null;
      if (property && (property.isZoomDependent || evaluateOpacity(property, zoom) !== 1)) {
        this.properties.set(index, property);
      }
      const blendMode = getLayerBlendMode(styleLayer);
      if (blendMode !== 'normal') {
        this.blendModes.set(index, blendMode);
      }
    });
  }

  /** Whether no style layer has a layer opacity or a blend mode. */
  get isEmpty(): boolean {
    return this.properties.size === 0 && this.blendModes.size === 0;
  }

  /** Whether the style layer with this index has a layer opacity or a blend mode. */
  has(styleLayerIndex: number): boolean {
    return this.properties.has(styleLayerIndex) || this.blendModes.has(styleLayerIndex);
  }

  /** The mode that a style layer blends with the map below it. */
  getBlendMode(styleLayerIndex: number): LayerBlendMode {
    return this.blendModes.get(styleLayerIndex) ?? 'normal';
  }

  /**
   * The opacity of a style layer, from 0 to 1. MapLibre evaluates it at the exact zoom of each
   * frame. As the paint of the sublayers, it takes the zoom that they are generated at in a view
   * of another style zoom step, without a `viewport`, and on a terrain (`terrainDrawMode` is
   * `'drape'`): the textures of the terrain draw at a zoom of their own, and `TerrainEffect` takes
   * the layers that draw on the screen for them, so both need one opacity.
   */
  getOpacity(
    styleLayerIndex: number,
    viewport: Viewport | null = null,
    terrainDrawMode?: string
  ): number {
    const property = this.properties.get(styleLayerIndex);
    if (!property) {
      return 1;
    }
    const {zoom} = this;
    return evaluateOpacity(
      property,
      viewport && terrainDrawMode !== 'drape'
        ? getZoomPaintZoom(getStyleZoom(viewport), zoom)
        : zoom
    );
  }
}

/** The blending of a deck.gl layer with one style layer, which has a blend mode and no layer opacity. */
export function createLayerBlending(blendMode: LayerBlendMode): LayerBlending {
  return {has: () => true, getOpacity: () => 1, getBlendMode: () => blendMode};
}

function evaluateOpacity(property: CompiledStyleProperty, zoom: number): number {
  const value = property.evaluateWithGlobals({zoom});
  return typeof value === 'number' ? Math.min(Math.max(value, 0), 1) : 1;
}

/**
 * The depth of the ground on the screen, as the factors `[a, b, c]` of `a * x + b * y + c` for the
 * position `[x, y]` in normalized device coordinates: a plane stays a plane in the projection. Null
 * where the ground is not a plane, as on a globe, or is seen from its edge.
 */
export function getGroundDepthPlane(viewport: Viewport): [number, number, number] | null {
  if (isGlobeViewport(viewport)) {
    return null;
  }
  const inverse = new Matrix4(viewport.viewProjectionMatrix).invert();
  // The row of the inverse that gives the height above the ground from a position in clip space.
  const [x, y, z, w] = [inverse[2], inverse[6], inverse[10], inverse[14]];
  const plane: [number, number, number] = [-x / z, -y / z, -w / z];
  return plane.every(Number.isFinite) ? plane : null;
}

const uniformBlock = /* glsl */ `\
layout(std140) uniform layerOpacityUniforms {
  vec3 groundDepth;
  float opacity;
} layerOpacity;
`;

type LayerOpacityUniforms = {groundDepth: [number, number, number]; opacity: number};

const layerOpacityUniforms = {
  name: 'layerOpacity',
  source: /* wgsl */ `
struct LayerOpacityUniforms { groundDepth: vec3<f32>, opacity: f32 };
@group(0) @binding(auto) var<uniform> layerOpacity: LayerOpacityUniforms;
`,
  vs: uniformBlock,
  fs: uniformBlock,
  uniformTypes: {groundDepth: 'vec3<f32>', opacity: 'f32'}
} as const satisfies ShaderModule<LayerOpacityUniforms>;

const VS = /* glsl */ `\
#version 300 es
#define SHADER_NAME basemap-layer-opacity-vertex-shader

in vec2 positions;

void main(void) {
  gl_Position = vec4(positions, dot(layerOpacity.groundDepth, vec3(positions, 1.0)), 1.0);
}
`;

/** The outputs in GLSL and in WGSL, from the premultiplied `color` (see `LayerBlendOutput`). */
const OUTPUTS: Record<LayerBlendOutput, {glsl: string; wgsl: string}> = {
  color: {glsl: 'color', wgsl: 'color'},
  factor: {
    glsl: 'vec4(1.0 - abs(2.0 * color.rgb - color.a), color.a)',
    wgsl: 'vec4<f32>(1.0 - abs(2.0 * color.rgb - color.a), color.a)'
  },
  light: {
    glsl: 'vec4(max(2.0 * color.rgb - color.a, 0.0), color.a)',
    wgsl: 'vec4<f32>(max(2.0 * color.rgb - color.a, vec3<f32>(0.0)), color.a)'
  }
};

// The texture has the pixels of the render target, at the same place.
const getFragmentShader = (output: LayerBlendOutput) => /* glsl */ `\
#version 300 es
#define SHADER_NAME basemap-layer-opacity-fragment-shader

precision highp float;

uniform sampler2D layerTexture;

out vec4 fragColor;

void main(void) {
  vec4 color = texelFetch(layerTexture, ivec2(gl_FragCoord.xy), 0) * layerOpacity.opacity;
  // As MapLibre GL JS. The colors of a raster with a high contrast can be larger than their alpha.
  if (color.a == 0.0) {
    discard;
  }
  fragColor = ${OUTPUTS[output].glsl};
}
`;

const getSource = (output: LayerBlendOutput) => /* wgsl */ `
@group(0) @binding(auto) var layerTexture: texture_2d<f32>;

@vertex
fn vertexMain(@location(0) positions: vec2<f32>) -> @builtin(position) vec4<f32> {
  // deck.gl's matrices give depths from -1 to 1, and WebGPU clips to depths from 0 to 1.
  let depth = dot(layerOpacity.groundDepth, vec3<f32>(positions, 1.0));
  return vec4<f32>(positions, (depth + 1.0) * 0.5, 1.0);
}

@fragment
fn fragmentMain(@builtin(position) position: vec4<f32>) -> @location(0) vec4<f32> {
  let color = textureLoad(layerTexture, vec2<i32>(position.xy), 0) * layerOpacity.opacity;
  if (color.a == 0.0) {
    discard;
  }
  return ${OUTPUTS[output].wgsl};
}
`;

/** The texture holds premultiplied colors: it starts transparent, and the layers blend into it. */
const COMPOSITE_PARAMETERS = {
  blend: true,
  depthWriteEnabled: false,
  cullMode: 'none'
} as const;

/**
 * The format of a texture whose pixels then blend into a target with the format `target`: the same
 * one, or, where the target does not hold an alpha or only a coarse one, one with the same range.
 */
export function getLayerTextureFormat(
  device: Pick<Device, 'isTextureFormatRenderable'>,
  target: TextureFormatColor
): TextureFormatColor {
  const [red, , , alpha] = textureFormatDecoder.getInfo(target).bitsPerChannel;
  if (alpha >= 8) {
    return target;
  }
  return red > 8 && device.isTextureFormatRenderable('rgba16float') ? 'rgba16float' : 'rgba8unorm';
}

/**
 * The textures of a device that `LayerOpacityLayer`s draw into, shared because each is as large as
 * the canvas. WebGL draws at once, so one is enough. WebGPU draws a render pass when it is
 * submitted: until then, each layer that draws in the pass needs a texture of its own.
 */
class LayerTextures {
  private readonly targets = new Map<string, {framebuffer: Framebuffer; texture: Texture}>();
  private commandEncoder: unknown = null;
  /** The number of textures that commands use which are not submitted yet. */
  private count = 0;
  /** The number of `LayerOpacityLayer`s of the device. */
  userCount = 0;

  /** A target with the pixels of the viewport of `renderPass`, for its color format. */
  getTarget(device: Device, renderPass: RenderPass): {framebuffer: Framebuffer; texture: Texture} {
    if (device.type === 'webgl' || device.commandEncoder !== this.commandEncoder) {
      this.commandEncoder = device.commandEncoder;
      this.count = 0;
    }
    const attachment = renderPass.props.framebuffer?.colorAttachments[0]?.texture;
    const format = getLayerTextureFormat(
      device,
      (attachment?.format ?? device.preferredColorFormat) as TextureFormatColor
    );
    const [x, y, viewportWidth, viewportHeight] = renderPass.getParameters().viewport!;
    const width = Math.ceil(x + viewportWidth);
    const height = Math.ceil(y + viewportHeight);

    const key = `${format}-${this.count++}`;
    const previous = this.targets.get(key);
    if (previous && previous.texture.width >= width && previous.texture.height >= height) {
      return previous;
    }
    previous?.framebuffer.destroy();
    previous?.texture.destroy();
    const size = {
      width: Math.max(width, previous?.texture.width ?? 0),
      height: Math.max(height, previous?.texture.height ?? 0)
    };
    const texture = device.createTexture({
      id: `basemap-layer-opacity-${key}`,
      format,
      ...size,
      usage: Texture.SAMPLE | Texture.RENDER,
      sampler: {minFilter: 'nearest', magFilter: 'nearest'}
    });
    const framebuffer = device.createFramebuffer({...size, colorAttachments: [texture]});
    const target = {framebuffer, texture};
    this.targets.set(key, target);
    return target;
  }

  destroy(): void {
    for (const {framebuffer, texture} of this.targets.values()) {
      framebuffer.destroy();
      texture.destroy();
    }
    this.targets.clear();
  }
}

const layerTextures = new WeakMap<Device, LayerTextures>();

/** Props of {@link LayerOpacityLayer}. */
export type LayerOpacityLayerProps = {
  /** The layers of the style layer, in draw order. Their parent must not let deck.gl draw them. */
  layers: Layer[];
  /** The index of the style layer. */
  styleLayerIndex: number;
  layerOpacities: LayerBlending;
};

/** The passes of deck.gl's effects that draw the shapes of layers, not their colors. */
const SHAPE_PASSES: ReadonlySet<string> = new Set(['shadow', 'mask', 'terrain-height-map']);

/** Whether an extension is deck.gl's `TerrainExtension`. The application can have its own copy. */
export function isTerrainExtension(extension: LayerExtension): boolean {
  return (extension.constructor as typeof LayerExtension).extensionName === 'TerrainExtension';
}

/**
 * Whether the colors of a sublayer can draw through a `LayerOpacityLayer`. Those of a surface that
 * `TerrainExtension` drapes other layers on cannot: `TerrainEffect` needs the surface itself.
 */
export function isDrawnAsWhole({props: {operation}}: Layer): boolean {
  return operation.includes('draw') && !operation.includes('terrain');
}

/**
 * The props of the `extensions` in the props of a layer, such as a tile layer, which got them from
 * the `BasemapLayer`: an extension reads them from the layer it draws, such as the `maskId` of
 * `MaskExtension`. They are the props that the extension declares in its `defaultProps`.
 */
export function getExtensionProps(props: any): Record<string, unknown> {
  const extensionProps: Record<string, unknown> = {};
  for (const extension of props.extensions || []) {
    for (const name in extension.constructor?.defaultProps) {
      if (name in props) {
        extensionProps[name] = props[name];
      }
    }
  }
  return extensionProps;
}

/**
 * The layer that draws `layers`, the sublayers of a style layer in `parent`, as a whole. It returns
 * `previous` while nothing changes: deck.gl compares new instances at every frame.
 */
export function createLayerOpacityLayer(
  parent: CompositeLayer,
  layers: Layer[],
  layerOpacities: LayerBlending,
  styleLayerIndex: number,
  previous?: LayerOpacityLayer
): LayerOpacityLayer {
  if (
    previous?.props.layerOpacities === layerOpacities &&
    previous.props.layers.length === layers.length &&
    previous.props.layers.every((layer, i) => layer === layers[i])
  ) {
    return previous;
  }
  const [{props}] = layers;
  // Each of its layers has the extensions, and is picked, on its own. But deck.gl must drape
  // this layer on a terrain as them.
  const extensions = props.extensions.filter(isTerrainExtension);
  return new LayerOpacityLayer({
    ...(parent as any).getSubLayerProps({
      // Another id on a terrain: deck.gl keeps the way that a layer draws there in its state.
      id: `layer-opacity-${styleLayerIndex}${extensions.length > 0 ? '-draped' : ''}`
    }),
    // Its layers draw with what the deck's effects give it for these props, such as the
    // collision map of a `collisionGroup`.
    ...getExtensionProps(props),
    // Its layers are masks on their own.
    operation: 'draw',
    layers,
    layerOpacities,
    styleLayerIndex,
    // It draws where its layers draw.
    parameters: props.parameters,
    extensions,
    pickable: false,
    shadowEnabled: false
  });
}

/**
 * Whether a sublayer of the style layer with the index `styleLayerIndex` draws on its own in the pass
 * of `context`, or is the `LayerOpacityLayer` that draws the sublayers of the style layer as a whole.
 */
export function isDrawnWithLayerOpacity(
  context: LayerGroupFilterContext,
  layerOpacities: LayerBlending | null | undefined,
  styleLayerIndex: number
): boolean {
  const {layer, viewport, isPicking, renderPass} = context;
  const isWhole = layer instanceof LayerOpacityLayer;
  // Only the colors have an opacity. A pick finds a feature with any, as a query of MapLibre.
  if (
    !layerOpacities?.has(styleLayerIndex) ||
    !isDrawnAsWhole(layer) ||
    isPicking ||
    SHAPE_PASSES.has(renderPass) ||
    context.isLayerGroupDraw
  ) {
    return !isWhole;
  }
  // A layer keeps this state when the map loses its terrain.
  const {terrainDrawMode} = layer.props.extensions.some(isTerrainExtension)
    ? (layer.state as {terrainDrawMode?: string})
    : {};
  const opacity = layerOpacities.getOpacity(styleLayerIndex, viewport, terrainDrawMode);
  const isSimple = opacity === 1 && layerOpacities.getBlendMode(styleLayerIndex) === 'normal';
  if (isWhole) {
    return opacity > 0 && !isSimple;
  }
  // `TerrainEffect` finds the layers that it drapes among those of the screen pass, in which
  // they draw nothing, unless they are also a mask. It draws a texture of the terrain again when
  // one of them changes.
  const isDraped =
    renderPass === 'screen' &&
    terrainDrawMode === 'drape' &&
    !layer.props.operation.includes('mask');
  return isSimple || (opacity > 0 && isDraped);
}

/**
 * Draws the layers of a style layer as one, with its `fill-layer-opacity` or `line-layer-opacity`, and
 * with its `fill-layer-blend`, `line-layer-blend` or `raster-layer-blend`, as MapLibre GL JS does: the
 * layers draw over each other in a transparent texture, and the texture then draws on the map, with
 * that opacity and that blend mode. So the layer is not darker where two of its opaque features overlap.
 *
 * The layers stay in the layer tree, where deck.gl updates and picks them. Only their parent layer
 * leaves them out when it draws, and draws this layer after them.
 */
export class LayerOpacityLayer extends Layer<Required<LayerOpacityLayerProps> & LayerProps> {
  static layerName = 'LayerOpacityLayer';
  static defaultProps: DefaultProps<LayerOpacityLayerProps> = {
    layers: {type: 'array', value: [], compare: false},
    styleLayerIndex: -1,
    // A new object at each update of the style. With another opacity, `layers` change too.
    layerOpacities: {type: 'object', value: null, ignore: true}
  } as any;

  declare state: {
    /** The models by their output. Most blend modes have only the one with the color. */
    modelsByOutput?: Map<LayerBlendOutput, Model>;
    /** The same models, for deck.gl. */
    models?: Model[];
    /** Set by a `TerrainExtension`. */
    terrainDrawMode?: string;
  };

  initializeState(): void {
    const {device} = this.context;
    let textures = layerTextures.get(device);
    if (!textures) {
      textures = new LayerTextures();
      layerTextures.set(device, textures);
    }
    textures.userCount++;
    this.state = {modelsByOutput: new Map(), models: []};
  }

  private getModel(output: LayerBlendOutput): Model {
    const {modelsByOutput, models} = this.state;
    let model = modelsByOutput!.get(output);
    if (!model) {
      model = new Model(this.context.device, {
        id: `${this.props.id}-composite-${output}`,
        source: getSource(output),
        vs: VS,
        fs: getFragmentShader(output),
        modules: [layerOpacityUniforms],
        geometry: new Geometry({
          topology: 'triangle-strip',
          attributes: {positions: {size: 2, value: new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1])}}
        })
      });
      modelsByOutput!.set(output, model);
      models!.push(model);
    }
    return model;
  }

  finalizeState(context: any): void {
    super.finalizeState(context);
    const textures = layerTextures.get(this.context.device);
    if (textures && --textures.userCount === 0) {
      textures.destroy();
    }
  }

  /** The models take only the uniforms that `draw` sets: not deck.gl's shader modules. */
  setShaderModuleProps(): void {}

  /**
   * deck.gl calls this for each layer that it draws, once in each of its passes. It does not draw
   * the layers of this layer, so this prepares them, as deck.gl does: with the first viewport of
   * the pass that they draw in. `draw` is too late. Their attributes can need a compute pass, and
   * WebGPU cannot start one while deck.gl's render pass is open.
   */
  activateViewport(viewport: Viewport): void {
    super.activateViewport(viewport);
    const deckViewports = this.context.deck?.getViewports() ?? [];
    const index = deckViewports.indexOf(viewport);
    // A pass that draws a texture has its own viewport.
    const viewports = index < 0 ? [viewport] : deckViewports.slice(index);
    const renderPass =
      index < 0 && this.state.terrainDrawMode === 'drape' ? COVER_PASS : undefined;
    for (const layer of this.props.layers.flatMap(getLayerTree)) {
      const layerViewport = viewports.find(candidate =>
        isDrawnInViewport(layer, candidate, renderPass)
      );
      if (layerViewport) {
        layer.activateViewport(layerViewport);
      }
    }
  }

  draw(options: LayerDrawOptions): void {
    const {renderPass, shaderModuleProps} = options;
    // On a terrain, the layers draw only in the textures of its tiles.
    if (!this.state.modelsByOutput || shaderModuleProps.terrain?.terrainSkipRender) {
      return;
    }
    const {viewport} = this.context;
    const {styleLayerIndex, layerOpacities} = this.props;
    const {terrainDrawMode} = this.state;
    const isCover = terrainDrawMode === 'drape' && Boolean(shaderModuleProps.terrain?.dummyHeightMap);
    const layers = this.props.layers
      .flatMap(getDrawingLayers)
      .filter(layer => isDrawnInViewport(layer, viewport, isCover ? COVER_PASS : undefined));
    if (layers.length === 0) {
      return;
    }
    const layerTexture = this.drawLayerTexture(layers, options);
    const groundDepth = getGroundDepthPlane(shaderModuleProps.project.viewport);
    const layerOpacity = {
      groundDepth: groundDepth ?? ([0, 0, 0] as [number, number, number]),
      opacity: layerOpacities.getOpacity(styleLayerIndex, viewport, terrainDrawMode)
    };
    for (const {output, parameters} of LAYER_BLEND_DRAWS[layerOpacities.getBlendMode(styleLayerIndex)]) {
      const model = this.getModel(output);
      model.shaderInputs.setProps({layerOpacity});
      model.setBindings({layerTexture});
      const drawOptions = this.getModelDrawOptions(model, options);
      model.draw(renderPass, {
        ...drawOptions,
        pipelineParameters: {
          ...drawOptions?.pipelineParameters,
          ...COMPOSITE_PARAMETERS,
          ...parameters,
          ...(groundDepth ? {} : {depthCompare: 'always'})
        }
      });
    }
  }

  /** Draws `layers` at their place on the screen into a transparent texture. */
  private drawLayerTexture(layers: Layer[], options: LayerDrawOptions): Texture {
    const {device} = this.context;
    const {framebuffer, texture} = layerTextures.get(device)!.getTarget(device, options.renderPass);
    // WebGPU cannot open a second pass on the encoder of the active deck.gl pass. Submit the
    // texture's commands first, so that the active pass can read the result.
    const encoder = device.type === 'webgpu' ? device.createCommandEncoder() : null;
    const renderPass = (encoder ?? device).beginRenderPass({
      id: `${this.props.id}-texture`,
      framebuffer,
      parameters: {viewport: options.renderPass.getParameters().viewport},
      clearColor: [0, 0, 0, 0],
      clearDepth: false,
      clearStencil: false
    });
    try {
      // The texture always needs the alpha. This layer takes the color mask of the layers.
      drawLayers(layers, options, {renderPass, parameters: {colorMask: 0xf}});
    } finally {
      renderPass.end();
      if (encoder) {
        device.submit(encoder.finish());
      }
    }
    return texture;
  }
}
