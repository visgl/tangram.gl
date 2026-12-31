// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {LayerExtension, type Layer, type LayerDrawOptions, type Viewport} from '@deck.gl/core';
import type {ShaderPlugin} from '@luma.gl/shaders';
import type {PaintByZoom} from './paint-by-zoom';
import {getLayerPaintZoom} from './zoom-paint-extension';
import {drawLayers, getDrawingLayers, isDrawnInViewport} from './layer-group';

export type ExtrusionDepthExtensionProps = {
  /** The id of the style layer of an extrusion. Its extrusions in all tiles are one group. */
  extrusionGroup?: string | null;
  /**
   * Whether the colors can be translucent with an `opacity` of 1, as those of a pattern and those of
   * extrusions with an opacity of their own can.
   */
  isExtrusionTranslucent?: boolean;
  /** Gives an opacity, 0 to 1, at the zoom of each frame, which multiplies that of the layer. */
  extrusionOpacityAtZoom?: PaintByZoom<number> | null;
};

/**
 * The depth bias of the flat layers of a map: the deck.gl depth bias step between two layers
 * (`LAYER_DEPTH_BIAS_STEP` in deck.gl).
 */
export const MAP_FLAT_DEPTH_BIAS = -100;

type RenderPass = LayerDrawOptions['renderPass'];

/** GPU parameters that move the depth of a draw. */
type DepthBias = {depthBias: number; depthBiasSlopeScale: number};

/** The extrusions of a style layer in the tiles of a tile layer, and their last depth pass. */
type ExtrusionGroup = {
  /** The layers in draw order. Each is an extruded layer or the composite layer around one. */
  layers: Layer[];
  /** The render pass and viewport of the last depth pass. */
  renderPass?: RenderPass;
  viewport?: Viewport;
  /** The depth bias of the colors that follow the last depth pass. */
  colorBias?: DepthBias;
  /** The layers that drew their colors after the last depth pass. */
  drawn: Set<Layer>;
};

const extrusionGroups = new WeakMap<Layer, ExtrusionGroup>();

/** The number of depth passes in each render pass so far. */
const depthPassCounts = new WeakMap<RenderPass, number>();

/**
 * How far the colors are in front of their depth pass, in units of depth bias and as a share of
 * the slope of a surface. GPUs compute the depth of the same triangle with a rounding error that
 * grows with its slope. On an Apple GPU, one unit alone loses up to 9 % of the pixels, and two
 * units with a share of 0.0001 lose none.
 *
 * Two surfaces that are closer to each other than this can both draw, as if there were no depth
 * pass. From above, these are roofs whose heights differ by less than about 5 millionths of the
 * height of the view: 3 cm in a view of 1080 pixels at zoom 14, and 10 cm at zoom 12.
 */
const DEPTH_BIAS_STEP = 4;
const DEPTH_BIAS_SLOPE_STEP = 0.001;

/** A place outside the view in each graphics API, for all corners of a face. */
const OUTSIDE = '(-2.0, -2.0, -2.0, 1.0)';

/**
 * Moves the extrusions whose fill color has an alpha of 0 out of the view, as MapLibre GL JS does for an
 * opacity of 0: in the depth pass, they must not hide what is behind them, and they have no shadow. They
 * stay pickable, as in `queryRenderedFeatures`.
 */
const hideTransparentPlugin: ShaderPlugin = {
  name: 'hideTransparentExtrusions',
  injections: [
    {
      stage: 'vertex',
      target: '#main-start',
      // The attributes are declared in the layer's own shaders, which only `main` follows.
      glsl: /* glsl */ `
  if (fillColors.a <= 0.0 && !bool(picking.isActive)) {
    gl_Position = vec4${OUTSIDE};
    return;
  }
`,
      wgsl: /* wgsl */ `
  hideTransparentExtrusions_isHidden = attributes.fillColors.a <= 0.0 && picking.isActive < 0.5;
`
    },
    {
      stage: 'vertex',
      target: '#decl',
      wgsl: 'var<private> hideTransparentExtrusions_isHidden: bool;'
    },
    {
      stage: 'vertex',
      target: 'DECKGL_FILTER_GL_POSITION',
      // After the extensions that set the position.
      order: 10,
      wgsl: /* wgsl */ `
  if (hideTransparentExtrusions_isHidden) {
    *position = vec4<f32>${OUTSIDE};
  }
`
    }
  ]
};

/** Whether `drawGroupDepth` draws now: the layers that it draws must not start it again. */
let isDrawingDepth = false;

/**
 * Whether the depth of an extrusion draws before its colors: with translucent colors, the surfaces
 * behind the closest one could show through it.
 */
export function shouldDrawDepthFirst(layer: Layer): boolean {
  const {extrusionGroup, isExtrusionTranslucent, extrusionOpacityAtZoom, opacity} =
    layer.props as unknown as ExtrusionDepthExtensionProps & {opacity: number};
  return typeof extrusionGroup === 'string' && 
    (opacity < 1 || Boolean(isExtrusionTranslucent) || Boolean(extrusionOpacityAtZoom));
}

/** The opacity that a layer draws with, as the `opacity` of deck.gl. */
function getDrawnOpacity(layer: Layer<ExtrusionDepthExtensionProps>, options: LayerDrawOptions): number {
  const {opacity, extrusionOpacityAtZoom} = layer.props;
  // As for raster tiles: deck.gl draws with `opacity ** (1 / 2.2)`.
  return extrusionOpacityAtZoom
    ? opacity * extrusionOpacityAtZoom(getLayerPaintZoom(layer, options)[0]) ** 2.2
    : opacity;
}

/**
 * Groups the translucent extrusions of `layers`, which are in draw order, by their
 * `extrusionGroup`. Call it with the layers of all tiles each time that a tile layer renders them.
 * An extrusion in no group draws each surface.
 */
export function groupExtrusions(layers: readonly Layer[]): void {
  const groups = new Map<string, ExtrusionGroup>();
  for (const layer of layers) {
    if (!shouldDrawDepthFirst(layer)) {
      continue;
    }
    const name = (layer.props as ExtrusionDepthExtensionProps).extrusionGroup!;
    let group = groups.get(name);
    if (!group) {
      group = {layers: [], drawn: new Set()};
      groups.set(name, group);
    }
    group.layers.push(layer);
    extrusionGroups.set(layer, group);
  }
}

/** The depth bias of the draw that `options` is for, `steps` steps nearer to the camera. */
function getDepthBias(options: LayerDrawOptions, steps: number): DepthBias {
  const {modelDrawOptions, modelDepthDefaults} = options;
  const get = (name: keyof DepthBias): number =>
    modelDrawOptions?.pipelineParameters?.[name] ?? modelDepthDefaults?.[name] ?? 0;
  return {
    depthBias: get('depthBias') - steps * DEPTH_BIAS_STEP,
    depthBiasSlopeScale: get('depthBiasSlopeScale') - steps * DEPTH_BIAS_SLOPE_STEP
  };
}

/** Overrides GPU parameters of the draw that `options` is for. */
export function setPipelineParameters(
  options: LayerDrawOptions,
  parameters: Record<string, unknown>
): void {
  options.modelDrawOptions = {
    ...options.modelDrawOptions,
    pipelineParameters: {...options.modelDrawOptions?.pipelineParameters, ...parameters}
  };
}

/**
 * Draws the depth of all extrusions of `group`, without colors, with the models that later draw
 * the colors. `options` is for the first layer of the group that deck.gl draws in this pass.
 */
function drawGroupDepth(
  group: ExtrusionGroup,
  options: LayerDrawOptions,
  depthBias: DepthBias
): void {
  const {viewport} = options.context;
  isDrawingDepth = true;
  try {
    drawLayers(
      group.layers
        .flatMap(getDrawingLayers)
        // While the opacity changes with the zoom, some tiles can still have an opacity of 0.
        .filter(layer => getDrawnOpacity(layer, options) > 0 && isDrawnInViewport(layer, viewport)),
      options,
      {parameters: {...depthBias, colorMask: 0}}
    );
  } finally {
    isDrawingDepth = false;
  }
}

/**
 * Colors only the closest surface of a style layer's extrusions, as MapLibre GL JS does for a
 * `fill-extrusion-opacity` below 1 and for `fill-extrusion-pattern`: the walls and buildings
 * behind a translucent building do not show through it.
 *
 * MapLibre draws a style layer in two passes. The first draws the depth of all its extrusions, in
 * all tiles, and no colors. The second draws the colors of the surfaces that are at that depth.
 * Here, the first extrusion of a group (see `groupExtrusions`) that deck.gl draws in a render pass
 * draws the depth of the whole group before its own colors.
 *
 * MapLibre uses the stencil buffer to draw only one of several surfaces at the same depth, such as
 * a building that the data holds twice or, on a globe, one in two tiles. A deck has no stencil
 * buffer by default. Here, the colors are a small step in front of their depth pass, and a color
 * draws only in front of the depth in the buffer: the first surface passes, and it leaves its own
 * depth, which stops the next one. Each depth pass moves all later extrusions one more step, so
 * that a style layer still draws over the same buildings of an earlier one, such as a highlight.
 *
 * With `hidesTransparent`, for extrusions with an opacity of their own in the alpha of `getFillColor`, those
 * with an opacity of 0 hide nothing. Another opacity hides what is behind it, as in MapLibre.
 */
export class ExtrusionDepthExtension extends LayerExtension<{hidesTransparent: boolean}> {
  static extensionName = 'ExtrusionDepthExtension';
  static defaultProps = {
    extrusionGroup: null,
    isExtrusionTranslucent: false,
    extrusionOpacityAtZoom: {type: 'function', value: null, ignore: false, optional: true},
    zoomPaintGeneration: {type: 'object', value: null, compare: 1}
  };

  constructor({hidesTransparent = false}: {hidesTransparent?: boolean} = {}) {
    super({hidesTransparent});
  }

  getShaders(this: Layer, extension: this): {plugins: ShaderPlugin[]} | null {
    const isPolygonLayer = Boolean(this.state && 'polygonTesselator' in this.state);
    return extension.opts.hidesTransparent && isPolygonLayer ? {plugins: [hideTransparentPlugin]} : null;
  }

  draw(this: Layer<ExtrusionDepthExtensionProps>, options: LayerDrawOptions): void {
    const {renderPass, shaderModuleProps, parameters} = options;
    const opacity = getDrawnOpacity(this, options);
    const state = this.state as {hasPaintOpacity?: boolean};
    if (this.props.extrusionOpacityAtZoom || state.hasPaintOpacity) {
      this.setShaderModuleProps({layer: {opacity}});
      state.hasPaintOpacity = Boolean(this.props.extrusionOpacityAtZoom);
    }
    if (opacity === 0 && (shaderModuleProps as any)?.deckShadowMap?.caster) {
      // Invisible extrusions have no shadow.
      setPipelineParameters(options, {depthCompare: 'never', depthWriteEnabled: false});
      return;
    }
    // Without blending, as for picking and shadows, the depth test alone gives the closest surface.
    // A mask has no depth test.
    if (
      isDrawingDepth ||
      !shaderModuleProps?.project ||
      shaderModuleProps.picking?.isActive ||
      parameters?.blend === false ||
      parameters?.depthCompare === 'always'
    ) {
      return;
    }
    if (opacity === 0) {
      // MapLibre draws nothing then. The layer stays pickable, and hides nothing.
      setPipelineParameters(options, {depthWriteEnabled: false});
      return;
    }
    const depthPassCount = depthPassCounts.get(renderPass) ?? 0;
    const group =
      extrusionGroups.get(this) || (this.parent ? extrusionGroups.get(this.parent) : undefined);
    if (!group) {
      if (depthPassCount > 0) {
        setPipelineParameters(options, getDepthBias(options, depthPassCount));
      }
      return;
    }
    // World copies draw one after another in one render pass, each with a viewport of its own.
    const {viewport} = shaderModuleProps.project;
    if (
      group.renderPass !== renderPass ||
      group.viewport !== viewport ||
      group.drawn.has(this)
    ) {
      group.renderPass = renderPass;
      group.viewport = viewport;
      group.drawn.clear();
      drawGroupDepth(group, options, getDepthBias(options, depthPassCount));
      depthPassCounts.set(renderPass, depthPassCount + 1);
      // deck.gl's default bias follows the draw order. All layers of the group take that of the
      // first one, or a color could pass in front of the depth of a closer surface.
      group.colorBias = getDepthBias(options, depthPassCount + 1);
    }
    group.drawn.add(this);
    setPipelineParameters(options, {depthCompare: 'less', ...group.colorBias});
  }
}
