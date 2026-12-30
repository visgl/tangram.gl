// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {LayerExtension} from '@deck.gl/core';
import type {Layer} from '@deck.gl/core';
import type {ShaderInjection, ShaderPlugin} from '@luma.gl/shaders';
import {FILL_PATTERN_BUFFER_GROUP} from './fill-style-extensions';
import {type FlatPositionProjector, getFlatPositionProjector, wrapWorld} from './flat-positions';

/**
 * Common units of a Web Mercator map per meter of wall height, as MapLibre GL JS measures a wall's
 * pattern: a height of `h` meters is `h * 2^z / 65536` pixels at the tile's zoom `z`, at every
 * latitude.
 */
export const FILL_EXTRUSION_PATTERN_HEIGHT_SCALE = 1 / 65536;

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

/** The distances of the pattern along the walls of a layer, for an attribute (see `getWallDistances`). */
export function getLayerWallDistances(layer: Layer): Float32Array {
  const {polygonTesselator} = layer.state as any;
  // The attribute of the layer (its name on WebGPU and on WebGL), which is updated before those of its
  // extensions. The tesselator does not know the walls that a layer hides.
  const {vertexValid, instanceVertexValid} = layer.getAttributeManager()!.getAttributes();
  return getWallDistances(
    polygonTesselator.get('positions'),
    (vertexValid ?? instanceVertexValid).value!,
    polygonTesselator.vertexStarts,
    getFlatPositionProjector(layer),
    isMirroringMatrix(layer.props.modelMatrix as ArrayLike<number> | null)
      ? null
      : getFlatPositionProjector(layer, true)
  );
}

/** The attribute updater of `fillExtrusionPatternDistances`, called on the layer. */
function calculateWallDistances(this: Layer, attribute: any): void {
  attribute.startIndices = (this.state as any).polygonTesselator.vertexStarts;
  attribute.value = getLayerWallDistances(this);
}

/**
 * The wall's pattern coordinates, in common units, from the distances and the wall's height. In a
 * projected view, `fill.patternUnitScale` converts the units of the Web Mercator map.
 */
const WALL_UV = `vec2(
      fillExtrusionPattern_distance,
      -fillExtrusionPattern_height * ${FILL_EXTRUSION_PATTERN_HEIGHT_SCALE.toExponential()} * fill.patternUnitScale
    )`;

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
 * along the ring from its start and y the height above the ground. The image that the pattern fades from
 * has the same start. A roof keeps the pattern of `FillPatternExtension`, which this follows (`order: 4`,
 * after the globe placement and the cross-fade). `distances` is the attribute with the distances along
 * the ring.
 */
const createPatternGLSL = (distances: string): ShaderPlugin => ({
  name: 'fillExtrusionPattern',
  module: {
    name: 'fillExtrusionPattern',
    vs: /* glsl */ `\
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
      order: 4,
      glsl: /* glsl */ `
  if (fill.patternEnabled && fillExtrusionPattern_isWall) {
    fillExtrusionPattern_distance =
      mix(${distances}.x, ${distances}.y, fillExtrusionPattern_along);
    vec2 fillExtrusionPattern_frame = fill.patternUnitScale * fillPatternScales * fillPatternFrames.zw;
    vec2 fillExtrusionPattern_uv = ${WALL_UV} / fillExtrusionPattern_frame;
    fill_uv = fillExtrusionPattern_uv + fillPatternOffsets;
    fillFade_uv = fillExtrusionPattern_uv * fillFade_sizeRatio + vec2(0.0, fillFade_rowOffset);
  }
`
    },
    ...FRAGMENT_INJECTIONS_GLSL
  ]
});

/**
 * The WGSL of `createPatternGLSL`. The lighting's WGSL shades the pattern in the fragment
 * stage, after `FillPatternExtension` (see `createExtrusionSubLayer`), so no fragment code is
 * added.
 */
const createPatternWGSL = (distances: string): ShaderPlugin => ({
  name: 'fillExtrusionPattern',
  module: {
    name: 'fillExtrusionPattern',
    source: /* wgsl */ `\
var<private> fillExtrusionPattern_isWall: bool;
var<private> fillExtrusionPattern_along: f32;
var<private> fillExtrusionPattern_height: f32;
`
  },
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
    let fillExtrusionPattern_distance =
      mix(${distances}.x, ${distances}.y, fillExtrusionPattern_along);
    let fillExtrusionPattern_frame = fill.patternUnitScale * fillPatternScales * fillPatternFrames.zw;
    let fillExtrusionPattern_uv = ${WALL_UV.replace('vec2(', 'vec2<f32>(')} / fillExtrusionPattern_frame;
    fill_uv = fillExtrusionPattern_uv + fillPatternOffsets;
    fillFade_uv = fillExtrusionPattern_uv * fillFade_sizeRatio + vec2<f32>(0.0, fillFade_rowOffset);
  }
`
    }
  ]
});

function isExtrudedPolygonLayer(layer: Layer): boolean {
  const state = layer.state as Record<string, unknown> | undefined;
  return Boolean(state && 'polygonTesselator' in state && (layer.props as any).extruded);
}

/**
 * `fill-extrusion-pattern` on the extruded `SolidPolygonLayer`s of a layer, with a `packed`
 * `FillPatternExtension` before and `FillExtrusionLightingExtension` after it in the layer's
 * extensions. `FillPatternExtension` draws the pattern on the roofs, and its cross-fade; this extension
 * places both images on the walls, along each ring and up the wall, as MapLibre GL JS does, and has the
 * light multiply the pattern. On WebGL and WebGPU.
 *
 * With `smoothWalls`, the `FillExtrusionLightingExtension` of the layer has the option too, and its
 * attribute has the distances along the rings.
 */
export class FillExtrusionPatternExtension extends LayerExtension<{smoothWalls: boolean}> {
  static extensionName = 'FillExtrusionPatternExtension';

  constructor({smoothWalls = false}: {smoothWalls?: boolean} = {}) {
    super({smoothWalls});
  }

  isEnabled(layer: Layer): boolean {
    return isExtrudedPolygonLayer(layer);
  }

  getShaders(this: Layer, extension: this): any {
    if (!extension.isEnabled(this)) {
      return null;
    }
    const createPlugin =
      this.context.device.type === 'webgpu' ? createPatternWGSL : createPatternGLSL;
    return {
      plugins: [
        extension.opts.smoothWalls
          ? createPlugin('fillExtrusionWallEnds.zw')
          : {
              ...createPlugin('fillExtrusionPatternDistances'),
              vertexInputs: {fillExtrusionPatternDistances: 'vec2<f32>'}
            }
      ],
      defines: {FILL_EXTRUSION_PATTERN: 1}
    };
  }

  initializeState(this: Layer, _context: unknown, extension: this) {
    if (!extension.isEnabled(this) || extension.opts.smoothWalls) {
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
