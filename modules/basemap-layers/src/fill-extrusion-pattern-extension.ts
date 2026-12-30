// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {LayerExtension} from '@deck.gl/core';
import type {Layer} from '@deck.gl/core';
import type {ShaderInjection, ShaderPlugin} from '@luma.gl/shaders';
import type {FillPatternGroup} from './fill-pattern';
import {FILL_PATTERN_BUFFER_GROUP} from './fill-style-extensions';
import {isGlobeViewport} from './is-globe-viewport';
import type {StyleFeature} from './style-expression';

/**
 * Common units per meter of wall height, as MapLibre GL JS measures a wall's pattern: a height of
 * `h` meters is `h * 2^z / 65536` pixels at the tile's zoom `z`, at every latitude.
 */
export const FILL_EXTRUSION_PATTERN_HEIGHT_SCALE = 1 / 65536;

/**
 * The offset, in repeats, of a group's pattern (`getFillPatternOffset`) that places its rows as
 * MapLibre GL JS places them: from the top of the world, in pixels at the integer zoom. deck.gl
 * places the rows from the bottom of the world, which is a fraction of a repeat away unless the
 * image height divides the world height. A constant for one image, else per feature.
 */
export function getPatternRowOffset(
  group: FillPatternGroup,
  zoom: number
): [number, number] | ((feature: StyleFeature) => [number, number]) {
  const worldPixels = 512 * 2 ** Math.floor(zoom);
  const getOffset = (name: string, pixelRatio: number): [number, number] => {
    const repeats = (worldPixels * pixelRatio) / group.atlas.mapping[name].height;
    return [0, repeats - Math.floor(repeats)];
  };
  const {getFillPattern, getPixelRatio} = group;
  if (typeof getFillPattern === 'string' && typeof getPixelRatio === 'number') {
    return getOffset(getFillPattern, getPixelRatio);
  }
  const name = (feature: StyleFeature) =>
    typeof getFillPattern === 'string' ? getFillPattern : getFillPattern(feature);
  const ratio = (feature: StyleFeature) =>
    typeof getPixelRatio === 'number' ? getPixelRatio : getPixelRatio(feature);
  return feature => getOffset(name(feature), ratio(feature));
}

/** Projects vertex `index` of a flat array of 3D positions to a flat common space. */
export type FlatPositionProjector = (positions: ArrayLike<number>, index: number) => number[];

/** Whether a column-major model matrix mirrors the ground plane: its x-y part has a negative determinant. */
export function isMirroringMatrix(matrix: ArrayLike<number> | null | undefined): boolean {
  return Boolean(matrix) && matrix![0] * matrix![5] - matrix![1] * matrix![4] < 0;
}

/**
 * The distance of the pattern at the start and at the end of the wall from each vertex to the next, in
 * the units of `project`, two values per vertex. `vertexStarts` has the first vertex of each polygon, and
 * then the number of vertices in use: deck.gl reuses typed arrays, which can hold older values past them.
 *
 * MapLibre GL JS measures the walls of a ring one after the other, clockwise from above for an outer ring.
 * So the next wall is to the left for a viewer in front of a wall. But it measures each wall from left to
 * right, or the pattern would be mirrored. The rings of deck.gl are clockwise in the coordinates of the
 * layer. On a globe and in a projected view, that is the same direction. On a map, the positions are in the
 * coordinates of a tile, from 0 to 1 with y to the south: there, the rings turn the other way.
 *
 * `toMercator` projects a vertex to Web Mercator, on a globe and in a projected view. There, a wall can have
 * more vertices than in its tile. On a map, it is `null`.
 *
 * As in MapLibre GL JS, a wall that is not drawn (`vertexValid` is 0) has no length. On a map, neither has a
 * wall along the line where the polygons of a tile were cut.
 */
export function getWallDistances(
  positions: ArrayLike<number>,
  vertexValid: ArrayLike<number>,
  vertexStarts: ArrayLike<number>,
  project: FlatPositionProjector,
  toMercator: FlatPositionProjector | null
): Float32Array {
  const count = vertexStarts[vertexStarts.length - 1];
  const lengths = new Float64Array(count);
  let current = count > 0 ? project(positions, 0) : [];
  for (let index = 0; index + 1 < count; index++) {
    const next = project(positions, index + 1);
    if (vertexValid[index] && (toMercator || !isCutWall(positions, index))) {
      lengths[index] = Math.hypot(wrapWorld(next[0] - current[0]), next[1] - current[1]);
    }
    current = next;
  }

  const mercator = toMercator && Array.from({length: count}, (_, index) => toMercator(positions, index));
  const result = new Float32Array(count * 2);
  /** Measures the walls of the ring from the vertex `start` to the vertex `end`. */
  const measureRing = (start: number, end: number): void => {
    let distance = 0;
    if (!mercator) {
      // The ring goes from left to right.
      for (let index = end - 1; index >= start; index--) {
        result[index * 2] = distance;
        distance += lengths[index];
        result[index * 2 + 1] = distance;
      }
      return;
    }
    let first = start;
    for (let last = start; last < end; last++) {
      if (last + 1 < end && isInMiddle(mercator[last + 1], mercator[last], mercator[last + 2])) {
        continue;
      }
      // The wall has the parts from `first` to `last`, from right to left.
      for (let index = last; index >= first; index--) {
        result[index * 2 + 1] = distance;
        distance += lengths[index];
        result[index * 2] = distance;
      }
      first = last + 1;
    }
  };

  for (let polygon = 0; polygon + 1 < vertexStarts.length; polygon++) {
    const polygonEnd = vertexStarts[polygon + 1];
    let start = vertexStarts[polygon];
    for (let index = start + 1; index < polygonEnd; index++) {
      const isRingEnd = !vertexValid[index] && isSamePosition(positions, start, index);
      if (isRingEnd || index + 1 === polygonEnd) {
        measureRing(start, index);
        start = index + 1;
        index = start;
      }
    }
  }
  return result;
}

/**
 * Whether a tile was cut along the wall from a vertex to the next one: the wall is on a line outside the
 * tile. The positions are in the coordinates of the tile.
 */
function isCutWall(positions: ArrayLike<number>, index: number): boolean {
  const x = positions[index * 3];
  const y = positions[index * 3 + 1];
  return (
    (x === positions[index * 3 + 3] && (x < 0 || x > 1)) ||
    (y === positions[index * 3 + 4] && (y < 0 || y > 1))
  );
}

/**
 * Whether a vertex is in the middle between the one before it and the one after it, in Web Mercator. Then the
 * walls at both sides are parts of one wall: `getTileFeaturesInLngLat` divides a long wall into equal parts.
 */
function isInMiddle(vertex: number[], before: number[], after: number[]): boolean {
  const [x0, x1] = [before, after].map(other => wrapWorld(other[0] - vertex[0]));
  const [y0, y1] = [before, after].map(other => other[1] - vertex[1]);
  return Math.hypot(x0 + x1, y0 + y1) <= 1e-6 * Math.hypot(x1 - x0, y1 - y0);
}

/** Whether two vertices of a flat array of 3D positions are at the same place. */
function isSamePosition(positions: ArrayLike<number>, a: number, b: number): boolean {
  return [0, 1, 2].every(axis => positions[a * 3 + axis] === positions[b * 3 + axis]);
}

/** The size of the world in common units. */
const WORLD_SIZE = 512;

/**
 * An x difference the short way round the world. On a globe, x comes from a longitude that jumps
 * from 180 to -180 degrees; no wall is half the world long.
 */
function wrapWorld(dx: number): number {
  return dx - WORLD_SIZE * Math.round(dx / WORLD_SIZE);
}

/** The Web Mercator common position of a longitude and latitude, in degrees. */
function lngLatToCommon(longitude: number, latitude: number): number[] {
  const phi = (latitude * Math.PI) / 180;
  return [
    ((longitude + 180) / 360) * WORLD_SIZE,
    ((Math.PI + Math.log(Math.tan(Math.PI / 4 + phi / 2))) / (2 * Math.PI)) * WORLD_SIZE
  ];
}

/** A layer's projection of its tessellated positions to the common space of the view. */
function getPositionProjector(layer: Layer): FlatPositionProjector {
  const {viewport} = layer.context;
  const {preproject, packedCrs} = layer.state as {preproject?: unknown; packedCrs?: any};
  const position = [0, 0, 0];
  return (positions, index) => {
    position[0] = positions[index * 3];
    position[1] = positions[index * 3 + 1];
    position[2] = positions[index * 3 + 2];
    // As `SolidPolygonLayer` triangulates its polygons where the shader draws them.
    return preproject
      ? (viewport as any).projectPosition(position, {sourceCrs: packedCrs})
      : layer.projectPosition(position, {viewport, autoOffset: false});
  };
}

/** The attribute updater of `fillExtrusionPatternDistances`, called on the layer. */
function calculateWallDistances(this: Layer, attribute: any): void {
  const {polygonTesselator} = this.state as any;
  // The attribute of the layer (its name on WebGPU and on WebGL), which is updated before this one. The
  // tesselator does not know the walls that a layer hides.
  const {vertexValid, instanceVertexValid} = this.getAttributeManager()!.getAttributes();
  const {viewport} = this.context;
  const toCommon = getPositionProjector(this);
  const toMercator: FlatPositionProjector = (positions, index) => {
    const [longitude, latitude] = viewport.unprojectPosition(toCommon(positions, index));
    return lngLatToCommon(longitude, latitude);
  };
  attribute.startIndices = polygonTesselator.vertexStarts;
  attribute.value = getWallDistances(
    polygonTesselator.get('positions'),
    (vertexValid ?? instanceVertexValid).value!,
    polygonTesselator.vertexStarts,
    // The space where `FillPatternExtension` places the pattern of the roofs.
    isGlobeViewport(viewport) ? toMercator : toCommon,
    isMirroringMatrix(this.props.modelMatrix as ArrayLike<number> | null) ? null : toMercator
  );
}

/** The wall's pattern coordinates, in common units, from the distances and the wall's height. */
const WALL_UV = `vec2(fillExtrusionPattern_distance, -fillExtrusionPattern_height * ${FILL_EXTRUSION_PATTERN_HEIGHT_SCALE.toExponential()})`;

const FRAGMENT_INJECTIONS_GLSL: ShaderInjection[] = [
  // The vertex color is the light (see `FILL_EXTRUSION_PATTERN` in the lighting extension), which
  // `FillPatternExtension` replaces with the pattern: it multiplies the pattern instead.
  {
    stage: 'fragment',
    target: 'DECKGL_FILTER_COLOR',
    order: -1,
    glsl: /* glsl */ `
  vec3 fillExtrusionPattern_light = color.rgb;
`
  },
  {
    stage: 'fragment',
    target: 'DECKGL_FILTER_COLOR',
    order: 1,
    glsl: /* glsl */ `
  color.rgb *= fillExtrusionPattern_light;
`
  }
];

/**
 * Places the pattern of a wall along the wall and up it, as MapLibre GL JS does: x is the distance
 * along the ring from its start and y the height above the ground. A roof keeps the pattern of
 * `FillPatternExtension`, which this follows (`order: 2`, after the globe placement).
 */
const fillExtrusionPattern: ShaderPlugin = {
  name: 'fillExtrusionPattern',
  module: {
    name: 'fillExtrusionPattern',
    vs: /* glsl */ `\
in vec2 fillExtrusionPatternDistances;
bool fillExtrusionPattern_isWall;
float fillExtrusionPattern_along;
float fillExtrusionPattern_distance;
float fillExtrusionPattern_height;
`
  },
  injections: [
    {
      stage: 'vertex',
      target: '#main-start',
      // The attributes are declared in the layer's own shaders, which only `main` follows.
      glsl: /* glsl */ `
#ifdef IS_SIDE_VERTEX
  fillExtrusionPattern_isWall = true;
  // The vertex's place between the start (0) and the end (1) of the wall from vertex to vertex.
#if RING_WINDING_ORDER_CW == 1
  fillExtrusionPattern_along = positions.x;
#else
  fillExtrusionPattern_along = 1.0 - positions.x;
#endif
  fillExtrusionPattern_height = vertexPositions.z + elevations * positions.y;
#else
  fillExtrusionPattern_isWall = false;
#endif
`
    },
    {
      stage: 'vertex',
      target: 'DECKGL_FILTER_GL_POSITION',
      order: 2,
      glsl: /* glsl */ `
  if (fill.patternEnabled && fillExtrusionPattern_isWall) {
    fillExtrusionPattern_distance = mix(
      fillExtrusionPatternDistances.x,
      fillExtrusionPatternDistances.y,
      fillExtrusionPattern_along
    );
    vec2 fillExtrusionPattern_frame = fill.patternUnitScale * fillPatternScales * fillPatternFrames.zw;
    fill_uv = ${WALL_UV} / fillExtrusionPattern_frame + fillPatternOffsets;
  }
`
    },
    ...FRAGMENT_INJECTIONS_GLSL
  ]
};

/**
 * The WGSL of `fillExtrusionPattern`. The lighting's WGSL shades the pattern in the fragment
 * stage, after `FillPatternExtension` (see `createExtrusionSubLayer`), so no fragment code is
 * added.
 */
const fillExtrusionPatternWGSL: ShaderPlugin = {
  name: 'fillExtrusionPattern',
  module: {
    name: 'fillExtrusionPattern',
    source: /* wgsl */ `\
var<private> fillExtrusionPattern_isWall: bool;
var<private> fillExtrusionPattern_along: f32;
var<private> fillExtrusionPattern_height: f32;
`
  },
  vertexInputs: {fillExtrusionPatternDistances: 'vec2<f32>'},
  injections: [
    {
      stage: 'vertex',
      target: '#main-start',
      wgsl: /* wgsl */ `
#ifdef NON_INSTANCED_MODEL
  fillExtrusionPattern_isWall = false;
#else
  fillExtrusionPattern_isWall = true;
  fillExtrusionPattern_along = select(
    1.0 - attributes.positions.x,
    attributes.positions.x,
    RING_WINDING_ORDER_CW
  );
  fillExtrusionPattern_height =
    attributes.vertexPositions.z + attributes.elevations * attributes.positions.y;
#endif
`
    },
    {
      stage: 'vertex',
      target: 'DECKGL_FILTER_GL_POSITION',
      order: 2,
      wgsl: /* wgsl */ `
  if (fill.patternEnabled != 0 && fillExtrusionPattern_isWall) {
    let fillExtrusionPattern_distance = mix(
      fillExtrusionPatternDistances.x,
      fillExtrusionPatternDistances.y,
      fillExtrusionPattern_along
    );
    let fillExtrusionPattern_frame = fill.patternUnitScale * fillPatternScales * fillPatternFrames.zw;
    fill_uv = ${WALL_UV.replace('vec2(', 'vec2<f32>(')} / fillExtrusionPattern_frame + fillPatternOffsets;
  }
`
    }
  ]
};

function isExtrudedPolygonLayer(layer: Layer): boolean {
  const state = layer.state as Record<string, unknown> | undefined;
  return Boolean(state && 'polygonTesselator' in state && (layer.props as any).extruded);
}

/**
 * `fill-extrusion-pattern` on the extruded `SolidPolygonLayer`s of a layer, with
 * `FillPatternExtension` before and `FillExtrusionLightingExtension` after it in the layer's
 * extensions. `FillPatternExtension` draws the pattern on the roofs; this extension places it on
 * the walls, along each ring and up the wall, as MapLibre GL JS does, and has the light multiply
 * the pattern. On WebGL and WebGPU.
 */
export class FillExtrusionPatternExtension extends LayerExtension {
  static extensionName = 'FillExtrusionPatternExtension';

  isEnabled(layer: Layer): boolean {
    return isExtrudedPolygonLayer(layer);
  }

  getShaders(this: Layer, extension: this): any {
    if (!extension.isEnabled(this)) {
      return null;
    }
    return {
      plugins: [
        this.context.device.type === 'webgpu' ? fillExtrusionPatternWGSL : fillExtrusionPattern
      ],
      defines: {FILL_EXTRUSION_PATTERN: 1}
    };
  }

  initializeState(this: Layer, _context: unknown, extension: this) {
    if (!extension.isEnabled(this)) {
      return;
    }
    const attributeManager = this.getAttributeManager()!;
    const webgpu = this.context.device.type === 'webgpu';
    attributeManager.add({
      fillExtrusionPatternDistances: {
        size: 2,
        stepMode: 'dynamic',
        accessor: 'getPolygon',
        update: calculateWallDistances,
        // The buffer of the pattern's attributes: the walls would read more vertex buffers than a
        // device must support (8).
        ...(webgpu ? {bufferGroup: FILL_PATTERN_BUFFER_GROUP} : {})
      }
    });
  }
}
