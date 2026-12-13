// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {Layer} from '@deck.gl/core';
import {PathLayer, SolidPolygonLayer} from '@deck.gl/layers';

type DrawOptions = Parameters<Layer['draw']>[0];

/** A draped vector layer writes its color in the terrain cover pass. */
export function skipsDrapedGeometry(layer: Layer, options: DrawOptions): boolean {
  const terrain = options.shaderModuleProps?.terrain;
  if (!terrain?.dummyHeightMap || terrain.terrainSkipRender !== true) {
    return false;
  }
  const framebuffer = options.renderPass.props.framebuffer;
  return layer.context.device.type === 'webgl' && layer.state.terrainDrawMode === 'drape' &&
    (!framebuffer || framebuffer.handle === null) && !options.shaderModuleProps.picking?.isActive &&
    !terrain.isPicking && !terrain.isPickingCover && !terrain.terrainCover &&
    !terrain.drawToTerrainHeightMap && !terrain.useTerrainHeightMap;
}

export class DrapedPathLayer extends PathLayer {
  static layerName = 'DrapedPathLayer';

  draw(options: DrawOptions) {
    if (!skipsDrapedGeometry(this, options)) {
      super.draw(options);
    }
  }
}

export class DrapedPolygonLayer extends SolidPolygonLayer {
  static layerName = 'DrapedPolygonLayer';

  draw(options: DrawOptions) {
    if (!skipsDrapedGeometry(this, options)) {
      super.draw(options);
    }
  }
}
