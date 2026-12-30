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

/** The layers with models that `layer` draws. */
export function getDrawingLayers(layer: Layer): Layer[] {
  return layer.isComposite
    ? (layer as CompositeLayer).getSubLayers().flatMap(getDrawingLayers)
    : [layer];
}

/**
 * Whether deck.gl draws `layer` in `viewport`, as its layers pass decides: the layer and its
 * parents are visible, and each parent's `filterSubLayer` keeps it, such as that of a tile layer,
 * which hides the tiles that other tiles replace. The deck's `layerFilter` sees only the topmost
 * parent, which all layers of a group share.
 */
export function isDrawnInViewport(layer: Layer, viewport: Viewport): boolean {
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
  const context: FilterContext = {layer, viewport, isPicking: false, renderPass: 'screen'};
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
 * layer and projection props, as deck.gl's layers pass sets them. The GPU parameters of
 * `overrides` replace those of the layers.
 */
export function drawLayers(
  layers: readonly Layer[],
  options: LayerDrawOptions,
  overrides: Record<string, unknown>
): void {
  const {renderPass, shaderModuleProps, uniforms, renderPassParameters} = options;
  // Effects can keep a reference to the projection props, so these change in place.
  const {project, layer: ownProps} = shaderModuleProps;
  const ownProject = {...project};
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
      const parameters = {...options.parameters, ...props.parameters, ...overrides};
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
    shaderModuleProps.layer = ownProps;
    Object.assign(project, ownProject);
  }
}
