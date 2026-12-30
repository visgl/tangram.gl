// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {log, WebMercatorViewport} from '@deck.gl/core';
import type {DefaultProps, Layer, LayerDrawOptions, UpdateParameters, Viewport} from '@deck.gl/core';
import {PathLayer, SolidPolygonLayer} from '@deck.gl/layers';
import type {Model} from '@luma.gl/engine';
import type {ShaderPlugin} from '@luma.gl/shaders';
import {getInputNames, recordOwnAttributes, updateExtensionState} from './extension-state';
import {MAP_FLAT_DEPTH_BIAS, setPipelineParameters} from './extrusion-depth-extension';
import {hideCutRoofs, hideCutWalls, type TileBox} from './extrusion-tile-edges';
import type {GlobeTileClipExtensionProps} from './globe-tile-clip-extension';
import {correctGlobeTriangles} from './globe-triangulation';
import {packInterStageVariables} from './pack-inter-stage-variables';
import {FRAGMENT_STAGE} from './shader-stages';
import {getLayerViewport, isDrapedLayer, keepLayerViewport} from './terrain-cover';

type DrawLayerOptions = Parameters<Layer['_drawLayer']>[0];

/** The state of a layer with deck.gl's `TerrainExtension`. */
type DrapedState = {
  terrainDrawMode?: string;
  /** Whether the last pass with the props of `TerrainEffect` hid the layer. Not set before a cover drew it. */
  isHiddenByTerrain?: boolean;
};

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

/**
 * Whether a pass can skip a draped layer. deck.gl's `TerrainEffect` draws the layer into the covers, the
 * textures of the terrain. In the other passes, the vertex shader drops each vertex of the layer. But deck.gl
 * calculates all its uniforms there too, runs the `draw` of its extensions and draws its models. This is much
 * work for a style layer with a layer for each tile, so those skip `_drawLayer`.
 *
 * A layer that no cover has drawn skips no pass, because a transition or an extension can wait for a draw.
 */
export function shouldSkipDrapedGeometry(layer: Layer, {shaderModuleProps}: DrawLayerOptions): boolean {
  const state = layer.state as DrapedState;
  const terrain = shaderModuleProps?.terrain;
  if (state.terrainDrawMode !== 'drape') {
    // A basemap whose style loses its terrain keeps the layer.
    state.isHiddenByTerrain = undefined;
  } else if (terrain?.dummyHeightMap) {
    // A pass without the props of the effects, such as that of the shadows, draws with the last ones.
    const {terrainSkipRender: isHidden, terrainCover} = terrain;
    if (terrainCover || isHidden === undefined) {
      state.isHiddenByTerrain = undefined;
    } else if (!isHidden || state.isHiddenByTerrain !== undefined) {
      state.isHiddenByTerrain = isHidden;
    }
  }
  return state.isHiddenByTerrain === true;
}

/**
 * The subdivision step of a layer that draws the lines of a tile. On a globe, the lines have all their
 * vertices already (see `getTileFeaturesInLngLat`), and the step is 0.
 */
export function getPathSubdivisionStep(layer: Layer, viewStep: number): number {
  return (layer.props as GlobeTileClipExtensionProps).globeTile ? 0 : viewStep;
}

/**
 * The declarations of the vertex inputs in a GLSL or a WGSL shader. In WGSL, the inputs of a plugin
 * have a prefix, and the varyings match too.
 */
const VERTEX_INPUT = /(?:\bin\s+(?:\w+\s+)?\w+\s+|@location\(\d+\)\s*(?:_luma_)?)(\w+)\s*[;:]/g;

/** Tells luma.gl which stage of a line reads this block of deck.gl, on WebGPU (see `shader-stages.ts`). */
const pathStagesPlugin: ShaderPlugin = {
  name: 'pathStages',
  module: {
    name: 'pathStages',
    bindingLayout: [{name: 'shadow', group: 2, visibility: FRAGMENT_STAGE}]
  }
};

/**
 * Logs one warning for the lines of a style layer that need more vertex attributes than the device
 * has. Such lines do not draw. The lines of a style fit, but an extension of the application can add
 * attributes, as `DataFilterExtension` does.
 */
function checkVertexAttributes(layer: Layer, {source, vs}: Model): void {
  const limit = layer.context.device.limits.maxVertexAttributes;
  // The geometry of the model has one attribute, the corners of a segment.
  const attributes = Object.values(layer.getAttributeManager()!.getAttributes());
  const names = ['positions', ...getInputNames(attributes)];
  if (names.length <= limit) {
    return;
  }
  // Only those that the shader declares count.
  const inputs = new Set(Array.from((source || vs).matchAll(VERTEX_INPUT), match => match[1]));
  const count = names.filter(name => inputs.has(name)).length;
  if (count > limit) {
    const {styleLayerIds} = (layer.parent?.props ?? {}) as {styleLayerIds?: string[]};
    log.warn(
      `[BasemapLayer] The lines of "${styleLayerIds?.join('", "') ?? layer.id}" need ${count} ` +
        `vertex attributes. This device has ${limit}, and does not draw them. Give an extension with ` +
        'vertex attributes of its own, such as DataFilterExtension, to other style layers only (see ' +
        'getStyleLayerProps).'
    )();
  }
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
   * Leaves WebGPU locations and uniform buffers for the extensions of the application, a terrain and
   * shadows.
   */
  getShaders() {
    const shaders = super.getShaders();
    return this.context.device.type === 'webgpu'
      ? packInterStageVariables({...shaders, plugins: [...(shaders.plugins ?? []), pathStagesPlugin]})
      : shaders;
  }

  protected _getModel() {
    const model = super._getModel();
    checkVertexAttributes(this, model);
    return model;
  }

  initializeState() {
    super.initializeState();
    recordOwnAttributes(this);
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
    updateExtensionState(this);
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

  _drawLayer(options: DrawLayerOptions): void {
    if (!shouldSkipDrapedGeometry(this, options)) {
      super._drawLayer(options);
    }
  }
}

/** The own props of `DrapedPolygonLayer`. */
export type DrapedPolygonLayerProps = {
  /** Whether the layer is the ground of a map, below all its extrusions. */
  isGround?: boolean;
};

export class DrapedPolygonLayer extends SolidPolygonLayer<any, DrapedPolygonLayerProps> {
  static layerName = 'DrapedPolygonLayer';
  static defaultProps: DefaultProps<any> = {isGround: false};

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

  initializeState() {
    super.initializeState();
    // The tesselator has no public function for the triangles of one polygon.
    correctGlobeTriangles(this.state.polygonTesselator as any);
    recordOwnAttributes(this);
  }

  updateState(params: UpdateParameters<this>) {
    updateExtensionState(this);
    super.updateState(params);
  }

  _drawLayer(options: DrawLayerOptions): void {
    if (!shouldSkipDrapedGeometry(this, options)) {
      super._drawLayer(options);
    }
  }

  protected calculateVertexValid(attribute: any): void {
    super.calculateVertexValid(attribute);
    this.hideCutFaces(attribute, hideCutWalls);
  }

  protected calculateIndices(attribute: any): void {
    super.calculateIndices(attribute);
    this.hideCutFaces(attribute, hideCutRoofs);
  }

  /** With a `tileBox`, extrusions have no faces where the polygons of the tile were cut. */
  private hideCutFaces(attribute: any, hideFaces: typeof hideCutWalls): void {
    const {extruded, tileBox} = this.props as {extruded?: boolean; tileBox?: TileBox};
    const positions = this.state.polygonTesselator.get('positions');
    if (extruded && tileBox && positions && attribute.value) {
      // The array belongs to the tesselator, which other code reads too: change a copy.
      const value = attribute.value.slice();
      hideFaces(positions, value, tileBox);
      attribute.value = value;
    }
  }

  /**
   * With `repeat`, a `MapView` draws one copy of the world after another, and all copies share a depth
   * buffer. The ground of a map has no depth test, so on a pitched map it would cover the extrusions
   * that stand in front of it in the copy to the west. From the second copy, the ground has the depth
   * test of the flat layers that draw over it (see `getTileParameters`).
   */
  draw(options: LayerDrawOptions): void {
    if (this.props.isGround) {
      const viewport = options.shaderModuleProps?.project?.viewport;
      const copies = this.context.viewport.subViewports;
      if (viewport && copies && copies.indexOf(viewport) > 0) {
        setPipelineParameters(options, {depthCompare: 'less-equal', depthBias: MAP_FLAT_DEPTH_BIAS});
      }
    }
    super.draw(options);
  }
}
