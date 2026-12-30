// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {
  CompositeLayer,
  FilterContext,
  Layer,
  LayerDrawOptions,
  Viewport
} from '@deck.gl/core';

/** The filter context of a layer that another layer draws (see `isDrawnInViewport`). */
export type LayerGroupFilterContext = FilterContext & {isLayerGroupDraw?: boolean};

/** `layer` and all layers below it: each composite layer is before its sublayers. */
export function getLayerTree(layer: Layer): Layer[] {
  return layer.isComposite
    ? [layer, ...(layer as CompositeLayer).getSubLayers().flatMap(getLayerTree)]
    : [layer];
}

/** The layers with models that `layer` draws. */
export function getDrawingLayers(layer: Layer): Layer[] {
  return getLayerTree(layer).filter(({isComposite}) => !isComposite);
}

/**
 * Whether deck.gl draws `layer` in `viewport`, as its layers pass decides: the layer and its
 * parents are visible, and each parent's `filterSubLayer` keeps it, such as that of a tile layer,
 * which hides the tiles that other tiles replace. The deck's `layerFilter` sees only the topmost
 * parent, which all layers of a group share. `renderPass` is the name of deck.gl's pass.
 */
export function isDrawnInViewport(
  layer: Layer,
  viewport: Viewport,
  renderPass = 'screen'
): boolean {
  const {visible, operation} = layer.props;
  if (
    !layer.internalState ||
    !layer.isCoordinateSystemLoaded ||
    !visible ||
    // A layer that is only a mask has no colors.
    !(operation.includes('draw') || operation.includes('terrain'))
  ) {
    return false;
  }
  const context: LayerGroupFilterContext = {
    layer,
    viewport,
    isPicking: false,
    renderPass,
    isLayerGroupDraw: true
  };
  for (let parent = layer.parent as CompositeLayer | null; parent; ) {
    if (
      !parent.isCoordinateSystemLoaded ||
      !parent.props.visible ||
      !parent.filterSubLayer(context)
    ) {
      return false;
    }
    context.layer = parent;
    parent = parent.parent as CompositeLayer | null;
  }
  return true;
}

/**
 * Draws `layers`, which have models, within the draw of another layer that `options` is for. They
 * take the options of that draw, and so the module props of the deck's effects, with their own
 * layer and projection props, as deck.gl's layers pass sets them.
 */
export function drawLayers(
  layers: readonly Layer[],
  options: LayerDrawOptions,
  overrides: {
    /** Another render pass than that of `options`. */
    renderPass?: LayerDrawOptions['renderPass'];
    /** GPU parameters that replace those of the layers. */
    parameters?: Record<string, unknown>;
  }
): void {
  const {shaderModuleProps, uniforms, renderPassParameters, context} = options;
  const renderPass = overrides.renderPass ?? options.renderPass;
  // Effects can keep a reference to the projection props, so these change in place.
  const {project, layer: ownProps} = shaderModuleProps;
  const ownProject = {...project};
  const ownRenderPass = context.renderPass;
  // deck.gl's layers read the render pass from the context.
  context.renderPass = renderPass;
  try {
    for (const layer of layers) {
      const internalState = layer.internalState!;
      const props = internalState.propsInTransition || layer.props;
      shaderModuleProps.layer = props;
      project.modelMatrix = props.modelMatrix;
      project.coordinateSystem = props.coordinateSystem;
      project.sourceCrs = internalState.sourceCrs;
      project.coordinateOrigin = props.coordinateOrigin;
      project.autoWrapLongitude = layer.wrapLongitude;
      const parameters = {...options.parameters, ...props.parameters, ...overrides.parameters};
      try {
        layer._drawLayer({
          renderPass,
          shaderModuleProps,
          uniforms,
          parameters,
          pipelineParameters: parameters,
          renderPassParameters
        });
      } catch (error) {
        layer.raiseError(error as Error, `drawing ${layer}`);
      }
    }
  } finally {
    context.renderPass = ownRenderPass;
    shaderModuleProps.layer = ownProps;
    Object.assign(project, ownProject);
  }
}
