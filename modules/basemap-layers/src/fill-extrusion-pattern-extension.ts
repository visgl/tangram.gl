// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {LayerExtension} from '@deck.gl/core';
import type {Layer} from '@deck.gl/core';
import type {ShaderInjection, ShaderPlugin} from '@luma.gl/shaders';
import type {FillPatternGroup} from './fill-pattern';
import {isGlobeViewport} from '@tangram.gl/map-utils/viewport';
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

/** Projects vertex `index` of a flat array of 3D positions to Web Mercator common space. */
export type FlatPositionProjector = (positions: ArrayLike<number>, index: number) => number[];

/**
 * The distance along its ring at the start and at the end of the wall from each vertex to the
 * next, in the units of `project`, two values per vertex. A ring starts at 0, as in MapLibre GL
 * JS, after each vertex whose `vertexValid` is 0 (the end of a ring, or an edge that draws no
 * wall), which has no wall: its start and end are equal. `count` is the number of vertices in use:
 * deck.gl reuses typed arrays, which can hold older values past them.
 */
export function getWallDistances(
  positions: ArrayLike<number>,
  vertexValid: ArrayLike<number>,
  project: FlatPositionProjector,
  count = Math.floor(positions.length / 3)
): Float32Array {
  const result = new Float32Array(count * 2);
  let distance = 0;
  let current = count > 0 ? project(positions, 0) : null;
  for (let index = 0; index < count; index++) {
    result[index * 2] = distance;
    const next = index + 1 < count ? project(positions, index + 1) : null;
    if (vertexValid[index] && current && next) {
      distance += Math.hypot(wrapWorld(next[0] - current[0]), next[1] - current[1]);
    } else {
      distance = 0;
    }
    result[index * 2 + 1] = vertexValid[index] ? distance : result[index * 2];
    current = next;
  }
  return result;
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

/**
 * A layer's projection of its tessellated positions to the flat common space that deck.gl places
 * fill patterns in: the view's common space on a map, and Web Mercator on a globe, as
 * `FillPatternExtension` places the roofs' pattern.
 */
function getFlatPositionProjector(layer: Layer): FlatPositionProjector {
  const {viewport} = layer.context;
  const {preproject, packedCrs} = layer.state as {preproject?: unknown; packedCrs?: any};
  const position = [0, 0, 0];
  const toCommon = (positions: ArrayLike<number>, index: number): number[] => {
    position[0] = positions[index * 3];
    position[1] = positions[index * 3 + 1];
    position[2] = positions[index * 3 + 2];
    // As `SolidPolygonLayer` triangulates its polygons where the shader draws them.
    return preproject
      ? (viewport as any).projectPosition(position, {sourceCrs: packedCrs})
      : layer.projectPosition(position, {viewport, autoOffset: false});
  };
  if (!isGlobeViewport(viewport)) {
    return toCommon;
  }
  return (positions, index) => {
    const [longitude, latitude] = viewport.unprojectPosition(toCommon(positions, index));
    return lngLatToCommon(longitude, latitude);
  };
}

/** The attribute updater of `fillExtrusionPatternDistances`, called on the layer. */
function calculateWallDistances(this: Layer, attribute: any): void {
  const {polygonTesselator} = this.state as any;
  attribute.startIndices = polygonTesselator.vertexStarts;
  attribute.value = getWallDistances(
    polygonTesselator.get('positions'),
    polygonTesselator.get('vertexValid'),
    getFlatPositionProjector(this),
    polygonTesselator.instanceCount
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

/** The vertex buffer that the attributes of a patterned extrusion share on WebGPU. */
const PATTERN_BUFFER_GROUP = 'fill-extrusion-pattern';

/** `FillPatternExtension`'s attributes, which it adds before this extension's. */
const PATTERN_ATTRIBUTES = [
  'fillPatternFrames',
  'fillPatternScales',
  'fillPatternOffsets',
  'fillPatternBackgroundColors'
];

/**
 * `FillStyleExtension`'s pattern attributes (deck.gl `fill-style-extension.ts`), in one buffer
 * group. `transform` is its frame lookup, bound to the layer.
 */
function getGroupedPatternAttributes(transform: unknown): Record<string, any> {
  const bufferGroup = PATTERN_BUFFER_GROUP;
  return {
    fillPatternFrames: {
      size: 4,
      stepMode: 'dynamic',
      accessor: 'getFillPattern',
      transform,
      bufferGroup
    },
    fillPatternScales: {
      size: 1,
      stepMode: 'dynamic',
      accessor: 'getFillPatternScale',
      defaultValue: 1,
      bufferGroup
    },
    fillPatternOffsets: {
      size: 2,
      stepMode: 'dynamic',
      accessor: 'getFillPatternOffset',
      bufferGroup
    },
    fillPatternBackgroundColors: {
      size: 4,
      type: 'unorm8',
      semanticType: 'color',
      stepMode: 'dynamic',
      accessor: 'getFillPatternBackgroundColor',
      defaultValue: [0, 0, 0, 255],
      bufferGroup
    }
  };
}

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
        ...(webgpu ? {bufferGroup: PATTERN_BUFFER_GROUP} : {})
      }
    });
    if (webgpu) {
      // The walls would read more vertex buffers than a device must support (8): the pattern's
      // attributes, as `FillStyleExtension` adds them, share one buffer with the distances.
      const transform = attributeManager.attributes.fillPatternFrames?.settings.transform;
      if (transform) {
        attributeManager.remove(PATTERN_ATTRIBUTES);
        attributeManager.add(getGroupedPatternAttributes(transform));
      }
    }
  }
}
