// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {WebMercatorViewport} from '@deck.gl/core';
import type {Layer, UpdateParameters, Viewport} from '@deck.gl/core';
import {PathLayer, SolidPolygonLayer} from '@deck.gl/layers';
import type {GlobeTileClipExtensionProps} from './globe-tile-clip-extension';
import {getLayerViewport, isDrapedLayer, keepLayerViewport} from './terrain-cover';

type DrawOptions = Parameters<Layer['draw']>[0];

type FlatPathState = {
  /** Whether every tessellated position has z = 0. Set after each geometry change. */
  flatPaths?: boolean;
  /** Whether the last update ran in a Web Mercator viewport. Distances from another view differ. */
  mercatorUpdate?: boolean;
  pathTesselator?: {instanceCount: number; get(name: string): ArrayLike<number> | null | undefined};
  subdivisionStep?: number;
  pathProjectionScale?: unknown;
  /** The last viewport that kept the distances, if PathLayer did not see it. */
  keptViewport?: unknown;
};

/** Whether all z values of the tessellated positions (x, y, z per vertex) are zero. */
function hasFlatPositions({pathTesselator}: FlatPathState): boolean {
  const positions = pathTesselator?.get('positions');
  if (!positions) {
    return false;
  }
  // The array can be longer than the positions: deck.gl uses its memory again without clearing it.
  const end = Math.min(pathTesselator!.instanceCount * 3, positions.length);
  for (let i = 2; i < end; i += 3) {
    if (positions[i] !== 0) {
      return false;
    }
  }
  return true;
}

/** Whether a model matrix keeps z = 0 for each position with z = 0. */
function isFlatModelMatrix(modelMatrix: ArrayLike<number> | null | undefined): boolean {
  return !modelMatrix || (modelMatrix[2] === 0 && modelMatrix[6] === 0 && modelMatrix[14] === 0);
}

/** A draped vector layer writes its color in the terrain cover pass. */
export function shouldSkipDrapedGeometry(layer: Layer, options: DrawOptions): boolean {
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

/**
 * The subdivision step of a layer that draws the lines of a tile. On a globe, the lines have all their
 * vertices already (see `getTileFeaturesInLngLat`), and the step is 0.
 */
export function getPathSubdivisionStep(layer: Layer, viewStep: number): number {
  return (layer.props as GlobeTileClipExtensionProps).globeTile ? 0 : viewStep;
}

export class DrapedPathLayer extends PathLayer {
  static layerName = 'DrapedPathLayer';

  activateViewport(viewport: Viewport): void {
    super.activateViewport(getLayerViewport(this, viewport));
  }

  setChangeFlags(flags: Parameters<Layer['setChangeFlags']>[0]): void {
    keepLayerViewport(this);
    super.setChangeFlags(flags);
  }

  getSubdivisionStep(): number {
    return getPathSubdivisionStep(this, super.getSubdivisionStep());
  }

  /**
   * A path-mode dash (`PathStyleExtension({dashMode: 'path'})`) stores the distance along each
   * path. In a Web Mercator viewport at zoom 12 and more, deck.gl calculates it again for every
   * path when the view center or zoom changes. For flat Cartesian paths that is not necessary:
   * the common space scales x and y by 1, so a translation of the origin keeps each distance,
   * and the z scale has no effect when all z values are 0. Below zoom 12 deck.gl uses the exact
   * projection, which also gives the same distances. The covers of a terrain are near the path, and
   * give the same distances for longitudes and latitudes too. Keep the distances when only the
   * viewport changed. Every other change uses the PathLayer update.
   */
  shouldUpdateState(params: UpdateParameters<this>): boolean {
    const {changeFlags} = params;
    const state = this.state as FlatPathState;
    // Test this first. PathLayer calculates the projection uniforms of the layer to compare its key.
    if (!changeFlags.propsOrDataChanged && !changeFlags.extensionsChanged && this.canKeepDashDistances() &&
      state.subdivisionStep === this.getSubdivisionStep()) {
      state.keptViewport = this.getUpdateViewport();
      return false;
    }
    return super.shouldUpdateState(params);
  }

  updateState(params: UpdateParameters<this>) {
    const state = this.state as FlatPathState;
    if (state.keptViewport) {
      // Record the key of the last viewport that kept the distances. PathLayer then does not
      // calculate them again for a viewport change that it did not see.
      if (this.canKeepDashDistances()) {
        state.pathProjectionScale = (this as unknown as {getPathProjectionScale(viewport: unknown): unknown})
          .getPathProjectionScale(state.keptViewport);
      }
      state.keptViewport = undefined;
    }
    super.updateState(params);
    const {changeFlags} = params;
    state.mercatorUpdate = this.context.viewport instanceof WebMercatorViewport;
    if (state.flatPaths === undefined || changeFlags.dataChanged || changeFlags.propsChanged ||
      changeFlags.updateTriggersChanged || changeFlags.extensionsChanged) {
      state.flatPaths = hasFlatPositions(state);
    }
  }

  /** The viewport of an update. Before the update starts, the context can have that of another layer. */
  private getUpdateViewport(): Viewport {
    return this.internalState!.viewport || this.context.viewport;
  }

  /** Whether the dash distances of this layer stay the same for any Web Mercator viewport. */
  private canKeepDashDistances(): boolean {
    const {props} = this;
    const data = props.data as {attributes?: unknown} | null;
    const state = this.state as FlatPathState;
    return Boolean(state.flatPaths && state.mercatorUpdate) &&
      this.getUpdateViewport() instanceof WebMercatorViewport &&
      (props.coordinateSystem === 'cartesian' || isDrapedLayer(this)) &&
      !props.wrapLongitude && !data?.attributes &&
      isFlatModelMatrix(props.modelMatrix as ArrayLike<number> | null) &&
      Boolean(this.getAttributeManager()?.getAttributes().instanceDashOffsets);
  }

  draw(options: DrawOptions) {
    if (!shouldSkipDrapedGeometry(this, options)) {
      super.draw(options);
    }
  }
}

export class DrapedPolygonLayer extends SolidPolygonLayer {
  static layerName = 'DrapedPolygonLayer';

  activateViewport(viewport: Viewport): void {
    super.activateViewport(getLayerViewport(this, viewport));
  }

  setChangeFlags(flags: Parameters<Layer['setChangeFlags']>[0]): void {
    keepLayerViewport(this);
    super.setChangeFlags(flags);
  }

  /**
   * On a globe, the polygons of a tile are cut into cells that are small enough for the zoom level of
   * the tile, whatever the `resolution` of the view is. The number of cells is limited for this size
   * (see `getGlobeCellSize`): a smaller step of the view would give more of them.
   */
  getSubdivisionStep(): number {
    return (this.props as GlobeTileClipExtensionProps).globeCellSize || super.getSubdivisionStep();
  }

  draw(options: DrawOptions) {
    if (!shouldSkipDrapedGeometry(this, options)) {
      super.draw(options);
    }
  }
}
