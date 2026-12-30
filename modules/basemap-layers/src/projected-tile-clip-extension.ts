// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {LayerExtension} from '@deck.gl/core';
import type {DefaultProps, Layer, Viewport} from '@deck.gl/core';
import {PathLayer} from '@deck.gl/layers';
import type {ShaderInjection, ShaderModule, ShaderPlugin} from '@luma.gl/shaders';
import {Matrix3} from '@math.gl/core/matrix';
import {getViewportPixels} from './globe-tile-clip-extension';
import {MERCATOR_WORLD_SIZE, mercatorWorldToLngLat} from './projected-viewport';
import type {TileCovers, WorldBox} from './tile-covers';

// The features of a vector tile go on past its edges, in a buffer that covers part of the next tile. In a
// projected view, these edges are curves. This extension tests a pixel against the four curves of a tile.
// The curve of an edge is the line between the ends of the edge, and the distance of the edge from that
// line, a polynomial. The two tiles at an edge have the same numbers for it.
//
// The coordinates that the GPU interpolates in a triangle have a small error, which is not the same in the
// triangles of two tiles. So a pixel on an edge could be in no tile, or in both. As on a globe (see
// `GlobeTileClipExtension`), the shaders find the position of the center of the pixel on the ground. It
// depends on the view and the pixel only, so each pixel belongs to exactly one tile.
//
// The walls and roofs of extrusions are above the ground, so they have the interpolated coordinates. Their
// tiles overlap by a small part of a pixel: a gap would show what is behind the extrusion.

/** The space in the uniforms: for a tile, and for its covers (see `TileCovers`). */
const MAX_TILES = 8;
/** The vectors of the four edges of a tile: for each edge, the line and the polynomial. */
const TILE_VECTORS = 8;

const UNIFORMS = {
  // The point of the ground at the center of the screen, and its steps to the right and top edges, as
  // homogeneous coordinates: x, y and w
  ground: 'vec3<f32>',
  groundX: 'vec3<f32>',
  groundY: 'vec3<f32>',
  // The center of the viewport and the steps to its right and top edges, in pixels
  viewport: 'vec4<f32>',
  // The edges of the tile, then those of its covers, and the sides of them (see `TileEdges`). The side of
  // an edge that does not cut is 0
  edges: ['vec4<f32>', MAX_TILES * TILE_VECTORS],
  sides: ['vec4<f32>', MAX_TILES],
  // The number of tiles in `edges`, or 0 to draw all pixels
  count: 'f32',
  // For extrusions, how far the tiles overlap, in lengths of an edge. For flat layers, 0
  overlap: 'f32'
} as const;

const UNIFORMS_GLSL = /* glsl */ `\
layout(std140) uniform projectedTileClipUniforms {
  vec3 ground;
  vec3 groundX;
  vec3 groundY;
  vec4 viewport;
  vec4 edges[${MAX_TILES * TILE_VECTORS}];
  vec4 sides[${MAX_TILES}];
  float count;
  float overlap;
} projectedTileClip;
`;

const FRAGMENT_GLSL = /* glsl */ `\
${UNIFORMS_GLSL}
bool projectedTileClip_isInEdges(vec2 position, int tile, float overlap) {
  for (int i = 0; i < 4; i++) {
    int index = ${TILE_VECTORS} * tile + 2 * i;
    vec4 line = projectedTileClip.edges[index];
    vec4 curve = projectedTileClip.edges[index + 1];
    float side = projectedTileClip.sides[tile][i];
    vec2 offset = position - line.xy;
    // The share of the line, and the distance from it to the right, in lengths of the line
    float share = clamp(dot(offset, line.zw), 0.0, 1.0);
    float distance = offset.x * line.w - offset.y * line.z;
    bool isRight = distance + side * overlap >= share * (1.0 - share) *
      (curve.x + share * (curve.y + share * (curve.z + share * curve.w)));
    if (side != 0.0 && isRight != (side > 0.0)) {
      return false;
    }
  }
  return true;
}

/** Whether a position is in the tile, and the view draws no tile of a higher zoom level there. */
bool projectedTileClip_isInTile(vec3 position) {
  float overlap = projectedTileClip.overlap;
  vec2 ground = position.xy;
  if (overlap == 0.0) {
    // The center of the pixel, without the rounding errors of the position: the same in each tile.
    vec2 center = projectedTileClip.viewport.xy;
    vec2 size = projectedTileClip.viewport.zw;
    vec2 screen = (floor(position.xy / position.z * size + center) + 0.5 - center) / size;
    vec3 point = projectedTileClip.ground +
      projectedTileClip.groundX * screen.x + projectedTileClip.groundY * screen.y;
    ground = point.xy / point.z;
  }
  for (int tile = 0; tile < int(projectedTileClip.count); tile++) {
    if (projectedTileClip_isInEdges(ground, tile, tile == 0 ? overlap : -overlap) != (tile == 0)) {
      return false;
    }
  }
  return true;
}
`;

const WGSL = /* wgsl */ `\
struct ProjectedTileClipUniforms {
  ground: vec3<f32>,
  groundX: vec3<f32>,
  groundY: vec3<f32>,
  viewport: vec4<f32>,
  edges: array<vec4<f32>, ${MAX_TILES * TILE_VECTORS}>,
  sides: array<vec4<f32>, ${MAX_TILES}>,
  count: f32,
  overlap: f32,
};

@group(0) @binding(auto) var<uniform> projectedTileClip: ProjectedTileClipUniforms;

// The same tests as in the GLSL shader.
fn projectedTileClip_isInEdges(position: vec2<f32>, tile: i32, overlap: f32) -> bool {
  for (var i = 0; i < 4; i++) {
    let index = ${TILE_VECTORS} * tile + 2 * i;
    let line = projectedTileClip.edges[index];
    let curve = projectedTileClip.edges[index + 1];
    let side = projectedTileClip.sides[tile][i];
    let offset = position - line.xy;
    let share = clamp(dot(offset, line.zw), 0.0, 1.0);
    let distance = offset.x * line.w - offset.y * line.z;
    let isRight = distance + side * overlap >= share * (1.0 - share) *
      (curve.x + share * (curve.y + share * (curve.z + share * curve.w)));
    if (side != 0.0 && isRight != (side > 0.0)) {
      return false;
    }
  }
  return true;
}

fn projectedTileClip_isInTile(position: vec3<f32>) -> bool {
  let overlap = projectedTileClip.overlap;
  var ground = position.xy;
  if (overlap == 0.0) {
    let center = projectedTileClip.viewport.xy;
    let size = projectedTileClip.viewport.zw;
    let screen = (floor(position.xy / position.z * size + center) + 0.5 - center) / size;
    let point = projectedTileClip.ground +
      projectedTileClip.groundX * screen.x + projectedTileClip.groundY * screen.y;
    ground = point.xy / point.z;
  }
  for (var tile = 0; tile < i32(projectedTileClip.count); tile++) {
    let isOwn = tile == 0;
    if (projectedTileClip_isInEdges(ground, tile, select(-overlap, overlap, isOwn)) != isOwn) {
      return false;
    }
  }
  return true;
}
`;

const projectedTileClipModule: ShaderModule = {
  name: 'projectedTileClip',
  vs: UNIFORMS_GLSL,
  fs: FRAGMENT_GLSL,
  source: WGSL,
  uniformTypes: UNIFORMS
};

/** The orders of the injections, as in `GlobeTileClipExtension`: the final position, and the first test. */
const POSITION_ORDER = 100;
const TEST_ORDER = -100;

const TEST_INJECTION: ShaderInjection = {
  stage: 'fragment',
  target: 'DECKGL_FILTER_COLOR',
  order: TEST_ORDER,
  glsl: 'if (!projectedTileClip_isInTile(projectedTileClip_position)) discard;',
  wgsl: 'if (!projectedTileClip_isInTile(projectedTileClip_position)) { discard; }'
};

const projectedTileClipPlugin: ShaderPlugin = {
  name: 'projectedTileClip',
  module: projectedTileClipModule,
  // For flat layers, the position in clip space: x, y and w. For extrusions, the position on the ground
  interStageVariables: {projectedTileClip_position: {type: 'vec3<f32>'}},
  injections: [
    {
      stage: 'vertex',
      target: '#main-end',
      order: POSITION_ORDER,
      glsl:
        'projectedTileClip_position = projectedTileClip.overlap > 0.0 ? ' +
        'vec3(geometry.position.xy, 0.0) : gl_Position.xyw;'
    },
    {
      stage: 'vertex',
      target: 'DECKGL_FILTER_GL_POSITION',
      order: POSITION_ORDER,
      wgsl:
        'projectedTileClip_position = select((*position).xyw, ' +
        'vec3<f32>(geometry.position.xy, 0.0), projectedTileClip.overlap > 0.0);'
    },
    TEST_INJECTION
  ]
};

/**
 * The plugin of a `PathLayer` on WebGPU. WebGPU guarantees 16 variables between the shader stages, and a
 * line with dashes, an offset, a mask and shadows has 16 without a clip. So this plugin adds none: it gets
 * the position in clip space from the center of the pixel, with w = 1.
 */
const projectedPathClipPlugin: ShaderPlugin = {
  ...projectedTileClipPlugin,
  interStageVariables: {},
  injections: [
    // Both stages share one module, and luma.gl adds declarations at one of the two targets only.
    {
      stage: 'vertex',
      target: '#decl',
      wgsl: 'var<private> projectedTileClip_position: vec3<f32>;'
    },
    {
      stage: 'fragment',
      target: '#main-start',
      wgsl:
        'projectedTileClip_position = vec3<f32>((varyings.position.xy - projectedTileClip.viewport.xy) / ' +
        'projectedTileClip.viewport.zw, 1.0);'
    },
    TEST_INJECTION
  ]
};

type Vector2 = [number, number];
type Vector3 = [number, number, number];
type Vector4 = [number, number, number, number];

/** What the extension reads of a tile. */
type ProjectedTile = {index: {x: number; y: number; z: number}};

/** The curve of a tile edge, in the common space of a projected view. */
type TileEdge = {
  start: Vector2;
  /** The vector to the end, divided by the square of its length. */
  direction: Vector2;
  /**
   * The distance of the edge from the line, in lengths of the line, is this polynomial of the share of
   * the line, multiplied by `share * (1 - share)`. It is 0 at the start and at the end.
   */
  curve: Vector4;
};

/** The west, east, north and south edges of a tile, and the side of each that the tile is on. */
type TileEdges = {
  edges: TileEdge[];
  /** 1 for a tile on the right side, seen from the start of the edge, or -1. */
  sides: Vector4;
};

/** For a tile that is not cut at its edges. */
const NO_EDGES: TileEdges = {
  edges: Array.from({length: 4}, () => ({start: [0, 0], direction: [0, 0], curve: [0, 0, 0, 0]})),
  sides: [0, 0, 0, 0]
};

/** The points of an edge that the curve goes through, besides its ends: they make the error the smallest. */
const CURVE_POINTS = [0.134, 0.366, 0.634, 0.866];
/** Between those points, the error is the greatest near these points. */
const TEST_POINTS = [0.25, 0.5, 0.75];
/** The greatest error, in lengths of the edge: a quarter of a pixel for an edge of 512 pixels. */
const MAX_CURVE_ERROR = 1 / 2048;
/** How far the extrusions of a tile go on past its edges, in pixels: the error of their coordinates. */
const EXTRUSION_OVERLAP = 1 / 128;

/** The distance of a point from an edge, in lengths of the edge. It is above 0 on the right side. */
export function getDistance({start, direction, curve}: TileEdge, point: Vector2): number {
  const x = point[0] - start[0];
  const y = point[1] - start[1];
  const share = Math.min(1, Math.max(0, x * direction[0] + y * direction[1]));
  return (
    x * direction[1] - y * direction[0] -
    share * (1 - share) * curve.reduceRight((sum, coefficient) => sum * share + coefficient, 0)
  );
}

/** Finds the curve of an edge from its points, or returns null if the edge is not such a curve. */
function getTileEdge(getPoint: (share: number) => Vector2): TileEdge | null {
  const start = getPoint(0);
  const end = getPoint(1);
  const vector = [end[0] - start[0], end[1] - start[1]];
  const length = vector[0] ** 2 + vector[1] ** 2;
  const edge: TileEdge = {
    start,
    direction: [vector[0] / length, vector[1] / length],
    curve: [0, 0, 0, 0]
  };
  const {curve, direction} = edge;
  // Interpolate with Newton's divided differences.
  const shares = CURVE_POINTS.map((point, index) => {
    const position = getPoint(point);
    const share =
      (position[0] - start[0]) * direction[0] + (position[1] - start[1]) * direction[1];
    curve[index] = getDistance({...edge, curve: [0, 0, 0, 0]}, position) / (share * (1 - share));
    return share;
  });
  for (let order = 1; order < 4; order++) {
    for (let index = 3; index >= order; index--) {
      curve[index] = (curve[index] - curve[index - 1]) / (shares[index] - shares[index - order]);
    }
  }
  // Then find the coefficients of the powers of the share.
  for (let first = 2; first >= 0; first--) {
    for (let index = first; index < 3; index++) {
      curve[index] -= shares[first] * curve[index + 1];
    }
  }
  // A comparison with a value that is not a number is false.
  return TEST_POINTS.every(point => Math.abs(getDistance(edge, getPoint(point))) <= MAX_CURVE_ERROR)
    ? edge
    : null;
}

/**
 * Finds the edges of a tile, or of tiles side by side, in a projected view. Returns null if they do not
 * enclose the tile: the projection can have no position for a part of it, or a cut in it.
 */
function findTileEdges({west, north, east, south}: WorldBox, viewport: Viewport): TileEdges | null {
  /** The point at a share of the width and of the height of the tile. */
  const getPoint = (column: number, row: number): Vector2 => {
    const x = MERCATOR_WORLD_SIZE * (west + column * (east - west));
    const y = MERCATOR_WORLD_SIZE * (1 - north - row * (south - north));
    const [pointX, pointY] = viewport.projectPosition([...mercatorWorldToLngLat([x, y]), 0]);
    return [pointX, pointY];
  };
  try {
    // The tile on the other side of an edge finds the same points for it, in the same order.
    const edges = [
      getTileEdge(share => getPoint(0, share)),
      getTileEdge(share => getPoint(1, share)),
      getTileEdge(share => getPoint(share, 0)),
      getTileEdge(share => getPoint(share, 1))
    ];
    if (!edges.every(edge => edge !== null)) {
      return null;
    }
    const center = getPoint(0.5, 0.5);
    const sides = edges.map(edge => (getDistance(edge, center) > 0 ? 1 : -1)) as Vector4;
    const isEnclosed = TEST_POINTS.every(column =>
      TEST_POINTS.every(row => {
        const point = getPoint(column, row);
        return edges.every((edge, index) => getDistance(edge, point) * sides[index] > 0);
      })
    );
    return isEnclosed ? {edges, sides} : null;
  } catch {
    // The projection can throw for a position outside of its domain.
    return null;
  }
}

/** The edges of each tile and cover, by the projection of the view. They do not depend on the camera. */
const tileEdges = new WeakMap<object, WeakMap<object, TileEdges | null>>();

/** The edges of a tile or a cover in a projected view, or null for one that is not cut. */
export function getTileEdges(tile: ProjectedTile | WorldBox, viewport: Viewport): TileEdges | null {
  const projection = (viewport as Viewport & {crs: object}).crs;
  let edgesByProjection = tileEdges.get(tile);
  if (!edgesByProjection) {
    edgesByProjection = new WeakMap();
    tileEdges.set(tile, edgesByProjection);
  }
  let edges = edgesByProjection.get(projection);
  if (edges === undefined) {
    edges = findTileEdges('index' in tile ? getTileBox(tile) : tile, viewport);
    edgesByProjection.set(projection, edges);
  }
  return edges;
}

const getTileBox = ({index: {x, y, z}}: ProjectedTile): WorldBox => {
  const count = 2 ** z;
  return {west: x / count, north: y / count, east: (x + 1) / count, south: (y + 1) / count};
};

/** The edges of the tiles that a view draws over a part of a tile. */
function getCoverEdges(tile: ProjectedTile, tileCovers: TileCovers, viewport: Viewport): TileEdges[] {
  const {west, north, east, south} = getTileBox(tile);
  const isOverTile = (box: WorldBox) =>
    box.west < east && west < box.east && box.north < south && north < box.south;
  const covers = tileCovers.getCovers(viewport.id, east - west).filter(isOverTile);
  // A tile has the same numbers here as in its own layers. The edges of tiles side by side have other
  // numbers, with a difference of up to 0.01 pixels at zoom level 3. So join tiles only to save space.
  const tiles = covers.flatMap(cover => cover.tiles).filter(coverTile => isOverTile(getTileBox(coverTile)));
  return (tiles.length < MAX_TILES ? tiles : covers)
    .map(cover => getTileEdges(cover, viewport))
    .filter(edges => edges !== null);
}

/** What the shaders need to find the position on the ground at a pixel of a view (see `UNIFORMS`). */
type Ground = {
  /** The vectors for the uniform `edges`. The layers of a tile share them. */
  edgeVectors: WeakMap<TileEdges, Vector4[]>;
  /**
   * The vector from the origin of the positions in the shaders, near the center of the view, to the origin
   * of the common space.
   */
  offset: Vector2;
  uniforms: {ground: Vector3; groundX: Vector3; groundY: Vector3};
};

const grounds = new WeakMap<Viewport, Ground>();

/** The ground of a view: the same for all layers with longitudes and latitudes. */
function getGround(layer: Layer, viewport: Viewport): Ground {
  let ground = grounds.get(viewport);
  if (!ground) {
    const [x, y] = layer.projectPosition([0, 0, 0], {viewport, coordinateSystem: 'cartesian'});
    const m = viewport.viewProjectionMatrix;
    /** A row of the matrix from the ground, relative to the origin of the shaders, to clip space. */
    const getRow = (row: number): Vector3 => [
      m[row],
      m[4 + row],
      m[12 + row] - x * m[row] - y * m[4 + row]
    ];
    const rows = [getRow(0), getRow(1), getRow(3)];
    const inverse = new Matrix3([0, 1, 2].flatMap(column => rows.map(row => row[column]))).invert();
    // Take the point at the center of the screen as the unit of the homogeneous coordinates.
    const [groundX, groundY, center] = [0, 3, 6].map(
      column => [0, 1, 2].map(row => inverse[column + row] / inverse[8]) as Vector3
    );
    ground = {
      edgeVectors: new WeakMap(),
      offset: [x, y],
      uniforms: {ground: center, groundX, groundY}
    };
    grounds.set(viewport, ground);
  }
  return ground;
}

/** The lines and polynomials of the edges of a tile, relative to the origin of the shaders. */
function getEdgeVectors({edgeVectors, offset}: Ground, tile: TileEdges): Vector4[] {
  let vectors = edgeVectors.get(tile);
  if (!vectors) {
    vectors = tile.edges.flatMap(({start, direction, curve}): Vector4[] => [
      [start[0] + offset[0], start[1] + offset[1], ...direction],
      curve
    ]);
    edgeVectors.set(tile, vectors);
  }
  return vectors;
}

/** The props of `ProjectedTileClipExtension`. */
export type ProjectedTileClipExtensionProps = {
  /** The tile that the features of the layer are in, or null for a layer that is not cut. */
  projectedTile?: ProjectedTile | null;
  /**
   * Whether the features go on past the edges of the tile, in a buffer. Features without a buffer end at
   * the edges, and are not cut: their edges are straight between two vertices, so the cut would leave gaps.
   */
  hasProjectedTileBuffer?: boolean;
  /** The tiles that a view draws over the tile of the layer. */
  tileCovers?: TileCovers | null;
};

type DrawOptions = {
  shaderModuleProps?: {project?: {viewport?: Viewport; devicePixelRatio?: number}};
};

/**
 * Cuts the lines and polygons of a vector tile at the edges of the tile, in a projected view. Also leaves
 * out the parts where the view draws a tile of a higher zoom level. Circles have one tile each (see
 * `createCircleSubLayer`).
 */
export class ProjectedTileClipExtension extends LayerExtension {
  static extensionName = 'ProjectedTileClipExtension';
  static defaultProps: DefaultProps<ProjectedTileClipExtensionProps> = {
    projectedTile: {type: 'object', value: null, optional: true, compare: false},
    hasProjectedTileBuffer: true,
    tileCovers: {type: 'object', value: null, optional: true, compare: false}
  };

  getShaders(this: Layer) {
    const isWebGPUPath = this.context.device.type === 'webgpu' && this instanceof PathLayer;
    return {plugins: [isWebGPUPath ? projectedPathClipPlugin : projectedTileClipPlugin]};
  }

  draw(
    this: Layer<Required<ProjectedTileClipExtensionProps>>,
    {shaderModuleProps}: DrawOptions
  ): void {
    const {device, viewport} = this.context;
    const {projectedTile, hasProjectedTileBuffer, tileCovers} = this.props;
    const covers =
      projectedTile && tileCovers ? getCoverEdges(projectedTile, tileCovers, viewport) : [];
    const ownEdges =
      projectedTile && hasProjectedTileBuffer ? getTileEdges(projectedTile, viewport) : null;
    if (!ownEdges && !covers.length) {
      this.setShaderModuleProps({projectedTileClip: {count: 0}});
      return;
    }
    const tiles = [ownEdges ?? NO_EDGES, ...covers].slice(0, MAX_TILES);
    const {viewport: passViewport = viewport, devicePixelRatio = 1} = shaderModuleProps?.project ?? {};
    const ground = getGround(this, passViewport);
    this.setShaderModuleProps({
      projectedTileClip: {
        ...ground.uniforms,
        viewport: getViewportPixels(passViewport, devicePixelRatio, device.type === 'webgpu'),
        edges: tiles.flatMap(tile => getEdgeVectors(ground, tile)),
        sides: tiles.map(({sides}) => sides),
        count: tiles.length,
        overlap: (this.props as {extruded?: boolean}).extruded
          ? (EXTRUSION_OVERLAP / viewport.scale) *
            Math.hypot(...tiles[tiles.length - 1].edges[0].direction)
          : 0
      }
    });
  }
}
