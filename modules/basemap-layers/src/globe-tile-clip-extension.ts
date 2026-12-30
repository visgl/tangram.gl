// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {LayerExtension, project} from '@deck.gl/core';
import type {DefaultProps, Layer, Viewport} from '@deck.gl/core';
import {PathLayer} from '@deck.gl/layers';
import type {ShaderModule, ShaderPlugin} from '@luma.gl/shaders';
import {Matrix4} from '@math.gl/core/matrix';
import {isGlobeViewport} from './is-globe-viewport';
import {MERCATOR_WORLD_SIZE} from './projected-viewport';

// The features of a vector tile go on past its edges, in a buffer that covers part of the next tile.
// On a map, `ClipExtension` cuts them at the edges, with coordinates that the GPU interpolates in each
// triangle. On a globe, a triangle is flat and lies below the sphere, by a distance that depends on its
// size. Two tiles have different triangles, so their interpolated coordinates differ at a pixel, and a
// tilted or distant tile edge would show a gap, or a line that both tiles draw.
//
// So this extension does not use the triangles. It finds the point of the sphere that the center of the
// pixel shows, and keeps the pixel only if that point is in the tile. The result depends on the view and
// the pixel only: each pixel belongs to exactly one tile, also between tiles of different zoom levels.
// The buffer of a tile covers the pixels that its own triangles, below the sphere, would leave empty.
// Features that end at the edges of their tile, without a buffer, are not cut (`hasGlobeTileBuffer`).

const UNIFORMS = {
  // The point of the near plane at the center of the screen, and its steps to the right and top edges
  origin: 'vec3<f32>',
  originX: 'vec3<f32>',
  originY: 'vec3<f32>',
  // The direction from that point into the scene, and its steps
  ray: 'vec3<f32>',
  rayX: 'vec3<f32>',
  rayY: 'vec3<f32>',
  // The center of the viewport and the steps to its right and top edges, in pixels
  viewport: 'vec4<f32>',
  // On a globe: the directions of the west and east edges. Else: west, south, east, north
  edges: 'vec4<f32>',
  // On a globe: the heights of the south and north edges, the limit of the east edge, and the radius
  limits: 'vec4<f32>',
  // On a globe: the greatest depth of the near side at the start of a ray, and its step along the ray
  depths: 'vec2<f32>',
  // 1 for the tile of level 0 on a globe, which is the whole world
  isWorld: 'f32',
  // 1 for an orthographic camera
  isOrthographic: 'f32'
} as const;

const VERTEX_GLSL = /* glsl */ `\
/**
 * The x, the y and the depth of a clip space position. The depth is w. An orthographic camera has the
 * same w at each distance: there, the depth is z.
 */
vec3 globeTileClip_getPosition(vec4 position) {
  mat4 matrix = project.viewProjectionMatrix;
  bool isOrthographic = vec3(matrix[0][3], matrix[1][3], matrix[2][3]) == vec3(0.0);
  return isOrthographic ? position.xyz : position.xyw;
}
`;

const FRAGMENT_GLSL = /* glsl */ `\
layout(std140) uniform globeTileClipUniforms {
  vec3 origin;
  vec3 originX;
  vec3 originY;
  vec3 ray;
  vec3 rayX;
  vec3 rayY;
  vec4 viewport;
  vec4 edges;
  vec4 limits;
  vec2 depths;
  float isWorld;
  float isOrthographic;
} globeTileClip;

/** Whether the pixel at a position (see \`globeTileClip_getPosition\`) shows a point in the tile. */
bool globeTileClip_isInTile(vec3 position, float longitude) {
  // The center of the pixel, without the rounding errors of the position: the same in each tile.
  vec2 center = globeTileClip.viewport.xy;
  vec2 size = globeTileClip.viewport.zw;
  float w = globeTileClip.isOrthographic > 0.0 ? 1.0 : position.z;
  vec2 pixel = floor(position.xy / w * size + center) + 0.5;
  vec2 screen = (pixel - center) / size;
  vec3 origin = globeTileClip.origin + globeTileClip.originX * screen.x + globeTileClip.originY * screen.y;
  vec4 edges = globeTileClip.edges;
  float radius = globeTileClip.limits.w;
  if (radius == 0.0) {
    // A flat pass, such as the cover of a terrain. Take the copy of the world nearest to the tile.
    float middle = 0.5 * (edges.x + edges.z);
    origin.x -= ${MERCATOR_WORLD_SIZE}.0 * floor((origin.x - middle) / ${MERCATOR_WORLD_SIZE}.0 + 0.5);
    return all(greaterThanEqual(origin.xy, edges.xy)) && all(lessThan(origin.xy, edges.zw));
  }
  vec3 ray = globeTileClip.ray + globeTileClip.rayX * screen.x + globeTileClip.rayY * screen.y;
  float a = dot(ray, ray);
  float b = dot(origin, ray);
  float c = dot(origin, origin) - radius * radius;
  float discriminant = b * b - a * c;
  // The point of the ray nearest to the center of the globe is between the near and the far side.
  float middle = -b / a;
  // The culling of back faces can keep triangles of the far side. A thin one of a polygon, between an
  // arc and its chord, stands upright on the sphere. The joins of a line turn triangles over where its
  // segments are shorter than the stroke is wide.
  if (discriminant > 0.0 && position.z > globeTileClip.depths.x + globeTileClip.depths.y * middle) {
    return false;
  }
  // A stroke at the limb goes on past the sphere: there, take the point of the ray nearest to it.
  vec3 point = origin + ray * (discriminant > 0.0 ? c / (sqrt(discriminant) - b) : middle);
  // The buffer of the tile of level 0 repeats the other side of the antimeridian. The longitude of a
  // feature goes on past 180 degrees there, so its sign is not that of the point. Past 360 degrees, the
  // sign is the same again.
  if (globeTileClip.isWorld > 0.0 &&
    (abs(longitude) > 270.0 || (abs(longitude) > 90.0 && (longitude > 0.0) != (point.x > 0.0)))) {
    return false;
  }
  return dot(point.xy, edges.xy) >= 0.0 && dot(point.xy, edges.zw) < globeTileClip.limits.z &&
    point.z >= globeTileClip.limits.x && point.z < globeTileClip.limits.y;
}
`;

const WGSL = /* wgsl */ `\
struct GlobeTileClipUniforms {
  origin: vec3<f32>,
  originX: vec3<f32>,
  originY: vec3<f32>,
  ray: vec3<f32>,
  rayX: vec3<f32>,
  rayY: vec3<f32>,
  viewport: vec4<f32>,
  edges: vec4<f32>,
  limits: vec4<f32>,
  depths: vec2<f32>,
  isWorld: f32,
  isOrthographic: f32,
};

@group(0) @binding(auto) var<uniform> globeTileClip: GlobeTileClipUniforms;

// The same functions as in the GLSL shaders. The z of WebGPU starts at 0, not at -w.
fn globeTileClip_getPosition(position: vec4<f32>) -> vec3<f32> {
  let matrix = project.viewProjectionMatrix;
  let isOrthographic = all(vec3<f32>(matrix[0][3], matrix[1][3], matrix[2][3]) == vec3<f32>(0.0));
  return vec3<f32>(position.xy, select(position.w, 2.0 * position.z - position.w, isOrthographic));
}

fn globeTileClip_isInTile(position: vec3<f32>, longitude: f32) -> bool {
  let center = globeTileClip.viewport.xy;
  let size = globeTileClip.viewport.zw;
  let w = select(position.z, 1.0, globeTileClip.isOrthographic > 0.0);
  let pixel = floor(position.xy / w * size + center) + 0.5;
  let screen = (pixel - center) / size;
  var origin = globeTileClip.origin + globeTileClip.originX * screen.x + globeTileClip.originY * screen.y;
  let edges = globeTileClip.edges;
  let radius = globeTileClip.limits.w;
  if (radius == 0.0) {
    let middle = 0.5 * (edges.x + edges.z);
    origin.x -= ${MERCATOR_WORLD_SIZE}.0 * floor((origin.x - middle) / ${MERCATOR_WORLD_SIZE}.0 + 0.5);
    return all(origin.xy >= edges.xy) && all(origin.xy < edges.zw);
  }
  let ray = globeTileClip.ray + globeTileClip.rayX * screen.x + globeTileClip.rayY * screen.y;
  let a = dot(ray, ray);
  let b = dot(origin, ray);
  let c = dot(origin, origin) - radius * radius;
  let discriminant = b * b - a * c;
  let middle = -b / a;
  if (discriminant > 0.0 && position.z > globeTileClip.depths.x + globeTileClip.depths.y * middle) {
    return false;
  }
  let point = origin + ray *
    select(middle, c / (sqrt(max(discriminant, 0.0)) - b), discriminant > 0.0);
  if (globeTileClip.isWorld > 0.0 &&
    (abs(longitude) > 270.0 || (abs(longitude) > 90.0 && (longitude > 0.0) != (point.x > 0.0)))) {
    return false;
  }
  return dot(point.xy, edges.xy) >= 0.0 && dot(point.xy, edges.zw) < globeTileClip.limits.z &&
    point.z >= globeTileClip.limits.x && point.z < globeTileClip.limits.y;
}
`;

const globeTileClipModule: ShaderModule = {
  name: 'globeTileClip',
  dependencies: [project],
  vs: VERTEX_GLSL,
  fs: FRAGMENT_GLSL,
  source: WGSL,
  uniformTypes: UNIFORMS
};

/**
 * The orders of the injections. The position is the final one, after the other extensions of a line or
 * fill have moved it. The test is before the injection of the terrain, which returns from the hook.
 */
const POSITION_ORDER = 100;
const TEST_ORDER = -100;

const globeTileClipPlugin: ShaderPlugin = {
  name: 'globeTileClip',
  module: globeTileClipModule,
  // `FillOutlineLayer` moves its vertices after the position hook, and sets the variable itself.
  defines: {GLOBE_TILE_CLIP_ENABLED: true},
  // The position (see `globeTileClip_getPosition`), and the longitude of the feature
  interStageVariables: {globeTileClip_position: {type: 'vec4<f32>'}},
  injections: [
    {
      stage: 'vertex',
      target: '#main-end',
      order: POSITION_ORDER,
      glsl: 'globeTileClip_position = vec4(globeTileClip_getPosition(gl_Position), geometry.worldPosition.x);'
    },
    {
      stage: 'vertex',
      target: 'DECKGL_FILTER_GL_POSITION',
      order: POSITION_ORDER,
      wgsl: 'globeTileClip_position = vec4<f32>(globeTileClip_getPosition(*position), geometry.worldPosition.x);'
    },
    {
      stage: 'fragment',
      target: 'DECKGL_FILTER_COLOR',
      order: TEST_ORDER,
      glsl: 'if (!globeTileClip_isInTile(globeTileClip_position.xyz, globeTileClip_position.w)) discard;',
      wgsl: 'if (!globeTileClip_isInTile(globeTileClip_position.xyz, globeTileClip_position.w)) { discard; }'
    }
  ]
};

/** The index of a tile in the grid of Web Mercator tiles: its column, its row and its zoom level. */
export type GlobeTile = readonly [x: number, y: number, z: number];

type Vector3 = [number, number, number];
type Vector4 = [number, number, number, number];

/** The rays of the pixels of a view, in its common space, and the depths along them. See `UNIFORMS`. */
type ScreenRays = {
  origin: Vector3;
  originX: Vector3;
  originY: Vector3;
  ray: Vector3;
  rayX: Vector3;
  rayY: Vector3;
  depths: [number, number];
  isOrthographic: number;
};

/** The uniforms of the tile's edges. See `UNIFORMS`. */
type TileEdges = {edges: Vector4; limits: Vector4};

/** The uniforms of `GlobeTileClipExtension`. See `UNIFORMS`. */
type GlobeTileClipUniforms = ScreenRays & TileEdges & {viewport: Vector4; isWorld: number};

const screenRays = new WeakMap<Viewport, ScreenRays>();

/**
 * The rays of the pixels of a view. The points of a plane of constant depth change linearly on the
 * screen, with a perspective and with an orthographic camera: so do the near and the far end of a ray.
 */
function getScreenRays(viewport: Viewport): ScreenRays {
  let rays = screenRays.get(viewport);
  if (!rays) {
    const matrix = new Matrix4(viewport.viewProjectionMatrix).invert();
    /** The w of a clip space position at the near plane (-1) or the far plane (1). */
    const getW = (depth: number) => 1 / (matrix[11] * depth + matrix[15]);
    /** The point at the center of the screen, or its step to an edge, at the near or the far plane. */
    const getPoint = (depth: number, column?: 0 | 1): Vector3 =>
      [0, 1, 2].map(row =>
        (column === undefined ? matrix[8 + row] * depth + matrix[12 + row] : matrix[4 * column + row]) *
        getW(depth)
      ) as Vector3;
    const near = [getPoint(-1), getPoint(-1, 0), getPoint(-1, 1)];
    const far = [getPoint(1), getPoint(1, 0), getPoint(1, 1)];
    const length = Math.hypot(...far[0].map((value, axis) => value - near[0][axis])) || 1;
    const [ray, rayX, rayY] = far.map((point, index) =>
      point.map((value, axis) => (value - near[index][axis]) / length) as Vector3
    );
    // The w of an orthographic camera does not change with the depth.
    const isOrthographic = matrix[11] === 0;
    /** What `globeTileClip_getPosition` returns for the depth at the near or the far plane. */
    const getDepth = (depth: number) => (isOrthographic ? depth : getW(depth));
    rays = {
      origin: near[0],
      originX: near[1],
      originY: near[2],
      ray,
      rayX,
      rayY,
      depths: [getDepth(-1), (getDepth(1) - getDepth(-1)) / length],
      isOrthographic: isOrthographic ? 1 : 0
    };
    screenRays.set(viewport, rays);
  }
  return rays;
}

/**
 * The direction in the plane of the equator that points east at a longitude, given as a share of the
 * world from its west edge. A point is east of the meridian where its product with the direction is
 * positive. The two tiles at an edge get the same numbers, also at the antimeridian.
 */
function getEast(share: number): [number, number] {
  const longitude = 2 * Math.PI * (share - Math.floor(share)) - Math.PI;
  return [Math.cos(longitude), Math.sin(longitude)];
}

/** The sine of the latitude at a share of the world from its north edge. */
function getLatitudeSine(share: number): number {
  return Math.tanh(Math.PI * (1 - 2 * share));
}

/** The edges of a tile on a sphere with this radius. The first and the last row go on to the poles. */
function getGlobeEdges([x, y, z]: GlobeTile, radius: number): TileEdges {
  const count = 2 ** z;
  // A meridian and the opposite one divide the sphere in two halves. The tile of level 0 has no edge
  // of this kind, and the two columns of level 1 have one in common, the meridian of longitude 0.
  const west: [number, number] = count > 2 || (count === 2 && x % 2 !== 0) ? getEast(x / count) : [0, 0];
  const hasEast = count > 2 || (count === 2 && x % 2 === 0);
  const east: [number, number] = hasEast ? getEast((x + 1) / count) : [0, 0];
  return {
    edges: [...west, ...east],
    limits: [
      y >= count - 1 ? -2 * radius : radius * getLatitudeSine((y + 1) / count),
      y <= 0 ? 2 * radius : radius * getLatitudeSine(y / count),
      hasEast ? 0 : 1,
      radius
    ]
  };
}

/** The edges of a tile on a flat Web Mercator map. */
function getFlatEdges([x, y, z]: GlobeTile): TileEdges {
  const size = MERCATOR_WORLD_SIZE / 2 ** z;
  return {
    edges: [
      x * size,
      MERCATOR_WORLD_SIZE - (y + 1) * size,
      (x + 1) * size,
      MERCATOR_WORLD_SIZE - y * size
    ],
    limits: [0, 0, 0, 0]
  };
}

/**
 * The center of a viewport and the steps to its right and top edges, in pixels. The pixels of the
 * viewport have their centers at whole numbers plus a half. WebGL drops the fractions of a viewport's
 * position and size, and counts rows from the bottom. WebGPU keeps them, and counts rows from the top.
 */
function getViewportPixels(viewport: Viewport, pixelRatio: number, isWebGPU: boolean): Vector4 {
  const width = viewport.width * pixelRatio;
  const height = viewport.height * pixelRatio;
  if (!isWebGPU) {
    return [Math.trunc(width) / 2, Math.trunc(height) / 2, Math.trunc(width) / 2, Math.trunc(height) / 2];
  }
  const left = viewport.x * pixelRatio;
  const top = viewport.y * pixelRatio;
  return [left - Math.floor(left) + width / 2, top - Math.floor(top) + height / 2, width / 2, -height / 2];
}

/** The tile of level 0. It has no edges on a globe. */
const WORLD_TILE: GlobeTile = [0, 0, 0];

/**
 * How far the triangles of a tile go on past the middle of the globe at its limb, as a share of the
 * radius. The corners of a triangle are on the sphere, so that is the radius of the circle through them:
 * for a cell of a polygon, half of its diagonal. Without cells, the tile and the buffer around it, of
 * one more tile on each side at most, are one cell.
 */
function getLimbReach([, , z]: GlobeTile, cellSize: number): number {
  return (Math.SQRT1_2 * (cellSize || (3 * 360) / 2 ** z) * Math.PI) / 180;
}

/**
 * Returns the uniforms for a tile in a view. With `isCut: false`, the tile is not cut at its edges. With
 * `isStroke: true`, the layer draws strokes: on the near side, none goes on past the middle of the globe.
 */
export function getGlobeTileClipUniforms({
  tile,
  isCut = true,
  isStroke = false,
  cellSize = 0,
  viewport,
  pixelRatio = 1,
  isWebGPU = false
}: {
  tile: GlobeTile;
  isCut?: boolean;
  isStroke?: boolean;
  cellSize?: number;
  viewport: Viewport;
  pixelRatio?: number;
  isWebGPU?: boolean;
}): GlobeTileClipUniforms {
  const cutTile = isCut ? tile : WORLD_TILE;
  const rays = getScreenRays(viewport);
  const [startDepth, depthStep] = rays.depths;
  const radius = isGlobeViewport(viewport) ? Math.hypot(...viewport.projectPosition([0, 0, 0])) : 0;
  return {
    ...rays,
    ...(radius ? getGlobeEdges(cutTile, radius) : getFlatEdges(cutTile)),
    viewport: getViewportPixels(viewport, pixelRatio, isWebGPU),
    depths: [startDepth + (isStroke ? 0 : depthStep * radius * getLimbReach(tile, cellSize)), depthStep],
    isWorld: isCut && tile[2] === 0 ? 1 : 0
  };
}

/** The props of `GlobeTileClipExtension`. */
export type GlobeTileClipExtensionProps = {
  /** The tile that the layer draws. */
  globeTile?: GlobeTile;
  /** The size of the cells that the polygons of the tile are cut into, in degrees, or 0 for none. */
  globeCellSize?: number;
  /**
   * Whether the features go on past the edges of the tile, in a buffer. Features without a buffer end
   * at the edges, and are not cut: their triangles, a little below the sphere, would leave gaps.
   */
  hasGlobeTileBuffer?: boolean;
};

type DrawOptions = {
  shaderModuleProps?: {
    project?: {viewport?: Viewport; devicePixelRatio?: number};
    deckShadowMap?: {caster?: number};
  };
};

/** Uniforms that keep each pixel. */
const NO_LIMITS: Partial<GlobeTileClipUniforms> = {
  edges: [0, 0, 0, 0],
  limits: [-1e30, 1e30, 1, 1],
  depths: [1e30, 0],
  isWorld: 0
};

/**
 * Cuts the lines and fills of a vector tile at the edges of the tile, on a globe. Each pixel of the
 * globe belongs to one tile, so features in the buffers of the tiles are not drawn twice.
 *
 * For flat geometry on the surface only: a raised position is above the ground of another tile.
 */
export class GlobeTileClipExtension extends LayerExtension {
  static extensionName = 'GlobeTileClipExtension';
  static defaultProps: DefaultProps<GlobeTileClipExtensionProps> = {
    globeTile: {type: 'array', value: [0, 0, 0], compare: true},
    globeCellSize: 0,
    hasGlobeTileBuffer: true
  };

  getShaders() {
    return {plugins: [globeTileClipPlugin]};
  }

  draw(this: Layer<Required<GlobeTileClipExtensionProps>>, {shaderModuleProps}: DrawOptions): void {
    const {device, viewport} = this.context;
    const {globeTile, globeCellSize, hasGlobeTileBuffer} = this.props;
    // The view of the pass: the cover of a terrain has a flat one.
    const {viewport: passViewport = viewport, devicePixelRatio} = shaderModuleProps?.project ?? {};
    // A shadow map shows the layer from a light, not along the rays of the view.
    const isShadowMap = Boolean(shaderModuleProps?.deckShadowMap?.caster);
    this.setShaderModuleProps({
      globeTileClip: {
        ...getGlobeTileClipUniforms({
          tile: globeTile,
          isCut: hasGlobeTileBuffer,
          isStroke: (this as Layer) instanceof PathLayer,
          cellSize: globeCellSize,
          viewport: passViewport,
          pixelRatio: devicePixelRatio,
          isWebGPU: device.type === 'webgpu'
        }),
        ...(isShadowMap && NO_LIMITS)
      }
    });
  }
}
