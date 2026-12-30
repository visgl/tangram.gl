// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {Layer, LayerDrawOptions, Viewport} from '@deck.gl/core';
import type {ClipExtension} from '@deck.gl/extensions';
import type {RenderPipelineParameters} from '@luma.gl/core';
import type {ShaderModule, ShaderPlugin} from '@luma.gl/shaders';
import {FillOutlineLayer} from './fill-outline-layer';
import {getDrawTranslateOffset} from './fill-style-extensions';
import {MERCATOR_WORLD_SIZE} from './projected-viewport';
import {TileClipExtension, type TileClipExtensionProps} from './tile-clip-extension';

// `ClipExtension` gives each pixel at the edge of a tile to the tile that holds the center of the
// pixel. That tile fills the pixel, because its shapes continue in its buffer, past the edge.
//
// At longitude 180, two things are different. Most shapes end there. And with `repeat`, a `MapView`
// draws one copy of the world after another, from west to east, each one with its background first.
// On a canvas with more than one sample per pixel, as that of WebGL, each background covers only
// the samples of a pixel that are in its copy. If one copy alone draws the shapes in the pixel, the
// background of the other copy stays in some samples, or covers what the copy to the west drew: a
// line between the copies.
//
// So both copies draw in a pixel that has samples of both. A triangle that ends at longitude 180
// covers only the samples of the copy to the west, and this copy draws it. A triangle that reaches
// past longitude 180 can cover all samples, and the copy to the east draws it, as the last one.
//
// The copy to the west also draws the opaque pixels of such a triangle. Then no hole shows if the
// copy to the east has other triangles, or puts the edge of the world at a place that is a little
// different. Other pixels draw one time: a translucent pixel would be darker, and in a layer that
// writes its depth, the second copy could fail the depth test.

/** How near an edge is to longitude 180 or to the edge of a tile, in common units: less than the smallest tile. */
const EDGE_TOLERANCE = 1e-6;
/** From the east edge of the world to the next number of 32 bits, in common units. */
const NEXT_NUMBER_DISTANCE = 2 ** -14;
/**
 * The least `worldWidth` of a tile for which the shaders below run. `ClipExtension` moves a position by
 * this width to the place that is nearest to the tile. With two worlds or more, it moves no position.
 * The width is a multiple of this one, and the sum of these flags is the factor.
 */
const SHADER_WORLD_WIDTH = 2 * MERCATOR_WORLD_SIZE;
/** The west edge of the tile is at longitude 180. */
const WEST_EDGE = 1;
/** The east edge of the tile is at longitude 180. */
const EAST_EDGE = 2;
/** Both copies draw the opaque pixels of the tile. */
const DRAW_AGAIN = 4;
/** How deck.gl blends. An opaque pixel replaces the color below it. */
const DECK_BLEND_PARAMETERS = Object.entries({
  blendColorOperation: 'add',
  blendColorSrcFactor: 'src-alpha',
  blendColorDstFactor: 'one-minus-src-alpha',
  blendAlphaOperation: 'add',
  blendAlphaSrcFactor: 'one',
  blendAlphaDstFactor: 'one-minus-src-alpha'
}) as [keyof RenderPipelineParameters, string][];

const hasFlag = /* glsl */ `\
bool antimeridian_hasFlag(int flag) {
  return clip.worldWidth >= ${SHADER_WORLD_WIDTH}.0 &&
    (int(clip.worldWidth / ${SHADER_WORLD_WIDTH}.0 + 0.5) & flag) != 0;
}
`;

const vs = /* glsl */ `\
${hasFlag}
// 1 for a vertex to the east of the west edge (x) and of the east edge (y) of the tile, or 0.
out vec2 antimeridian_pastEdges;

void antimeridian_setEdges(inout vec2 position) {
  // A tenth of a pixel: more than the errors in a tile.
  float tolerance = 0.1 / (project.scale * project.devicePixelRatio);
  antimeridian_pastEdges = vec2(greaterThan(position.x - clip.bounds.xz, vec2(tolerance)));
  if (antimeridian_hasFlag(${EAST_EDGE})) {
    // From longitude 180, because a number of 32 bits is more exact near 0.
    position.x -= clip.bounds.z;
  }
}
`;

const fs = /* glsl */ `\
${hasFlag}
in vec2 antimeridian_pastEdges;

// The place where ClipExtension tests the pixel.
vec2 antimeridian_position;
// Whether the copy to the east draws this pixel again.
bool antimeridian_isDrawnAgain = false;

// A strip of FillOutlineLayer covers all samples of each of its pixels.
void antimeridian_setPosition(vec2 position, bool isStrip) {
  antimeridian_position = position;
  if (clip.worldWidth < ${SHADER_WORLD_WIDTH}.0) {
    return;
  }
  vec3 pixelSize = fwidth(vec3(position.x, antimeridian_pastEdges));
  float middle = 0.5 * (clip.bounds.x + clip.bounds.z);
  bool hasWestEdge = antimeridian_hasFlag(${WEST_EDGE});
  bool hasEastEdge = antimeridian_hasFlag(${EAST_EDGE});
  float x = hasEastEdge ? position.x + clip.bounds.z : position.x;
  // The copy to the west has the east edge. The tile of zoom 0 has both edges: take the nearer one.
  bool isWestCopy = hasEastEdge && (!hasWestEdge || x > middle);
  // The distance from longitude 180, above 0 in the tile.
  float edgeDistance = isWestCopy ? -position.x : x - clip.bounds.x;
  bool isInCopy;
  if (abs(edgeDistance) >= 0.38 * pixelSize.x) {
    // This copy has all samples of the pixel or none: they are at most 0.375 pixels from its center.
    // A wall along longitude 180 has the size 0 here, and is in the copy to the east.
    isInCopy = isWestCopy ? edgeDistance > 0.0 : edgeDistance >= 0.0;
  } else {
    // The sum is 0 if no vertex of the triangle is past the copy to the west.
    vec2 reach = antimeridian_pastEdges + pixelSize.yz;
    bool isPastWestCopy = isStrip || (isWestCopy ? reach.y : reach.x) > 0.0;
    antimeridian_isDrawnAgain = isWestCopy && isPastWestCopy;
    isInCopy = isWestCopy ? !isPastWestCopy || antimeridian_hasFlag(${DRAW_AGAIN}) : isPastWestCopy;
  }
  // The tests of the other edges and of the tile covers stay. The east edge is not in the tile.
  float placeInTile =
    isWestCopy ? min(x, clip.bounds.z - ${NEXT_NUMBER_DISTANCE}) : max(x, clip.bounds.x);
  antimeridian_position.x = isInCopy ? placeInTile : clip.bounds.z;
}
`;

const antimeridianModule: ShaderModule = {name: 'antimeridian', vs, fs};

/** Runs after the plugin of `ClipExtension` that cuts geometry. */
function createAntimeridianPlugin(isStrip: boolean): ShaderPlugin {
  return {
    name: 'antimeridian',
    module: antimeridianModule,
    injections: [
      {
        stage: 'vertex',
        target: 'DECKGL_FILTER_GL_POSITION',
        glsl: 'antimeridian_setEdges(clip_commonPosition);'
      },
      {
        // Before an extension or the layer discards a pixel: derivatives are not defined next to it.
        // After `FillOutlineLayer` finds its coordinates.
        stage: 'fragment',
        target: '#main-start',
        order: -150,
        glsl: `antimeridian_setPosition(clip_commonPosition, ${isStrip});`
      },
      {
        // After all changes of the color, also by other extensions. 254.5 of 255 is opaque.
        stage: 'fragment',
        target: '#main-end',
        order: Number.MAX_SAFE_INTEGER,
        glsl: 'if (antimeridian_isDrawnAgain && fragColor.a < 0.998) discard;'
      }
    ]
  };
}

const SHAPE_PLUGIN = createAntimeridianPlugin(false);
const STRIP_PLUGIN = createAntimeridianPlugin(true);

/** The plugin of `ClipExtension`, with its test at `antimeridian_position`. */
function moveClipTest(clipPlugin: ShaderPlugin): ShaderPlugin {
  const {injections} = clipPlugin;
  if (!injections || Array.isArray(injections)) {
    throw new Error('Missing map clip hooks');
  }
  const test = injections['glsl:fs:DECKGL_FILTER_COLOR'];
  return {
    ...clipPlugin,
    injections: {
      ...injections,
      'glsl:fs:DECKGL_FILTER_COLOR': test?.replace('clip_commonPosition', 'antimeridian_position')
    }
  };
}

/**
 * Whether a second draw of an opaque pixel changes nothing: the pixel replaces the color below it, and
 * writes no depth and no stencil. An application can give other parameters to a layer.
 */
function canDrawAgain(parameters: RenderPipelineParameters): boolean {
  return (
    parameters.depthWriteEnabled === false &&
    !Object.keys(parameters).some(name => name.startsWith('stencil')) &&
    DECK_BLEND_PARAMETERS.every(([name, value]) => (parameters[name] ?? value) === value)
  );
}

type ClipProps = ReturnType<ClipExtension['getAggregationShaderProps']>['clip'];

type Box = ClipProps['bounds'];

/** Which edges of a tile are at longitude 180. */
type TileEdges = {hasWestEdge: boolean; hasEastEdge: boolean};

/**
 * The edges of the tile of a layer at longitude 180. From zoom 12, the bounds of `ClipExtension` are
 * distances from the center of the view, so the edges come from the position and the size of the tile.
 */
function getTileEdges(
  {props: {coordinateOrigin, modelMatrix}}: Layer<Required<TileClipExtensionProps>>,
  clip: ClipProps,
  viewport: Viewport
): TileEdges {
  const isCentered = viewport.zoom >= 12;
  const west = isCentered ? coordinateOrigin[0] : clip.bounds[0];
  const east = isCentered ? west + (modelMatrix?.[0] ?? 1) : clip.bounds[2];
  return {
    hasWestEdge: Math.abs(west) < EDGE_TOLERANCE,
    hasEastEdge: Math.abs(east - MERCATOR_WORLD_SIZE) < EDGE_TOLERANCE
  };
}

/**
 * The uniforms of a tile on a map, from those of `ClipExtension`. Only a tile with an edge at
 * longitude 180 can get other ones, below zoom 12. From zoom 12, deck.gl can draw two copies of the
 * world with a gap between them, of more than a pixel (the errors of 32 bits). There, the buffers of
 * both copies fill the gap.
 *
 * `translation` is how far the layer moves to the east after the cut, in common units, as with
 * `fill-translate`. With copies of the world, a shape ends where its moved position is at longitude 180:
 * there, the buffer of the tile in the next copy continues it.
 */
function getMapClip(
  clip: ClipProps,
  {hasWestEdge, hasEastEdge}: TileEdges,
  viewport: Viewport,
  isMultisampled: boolean,
  parameters: RenderPipelineParameters,
  translation: number
): ClipProps {
  let [west, south, east, north] = clip.bounds;
  if (!clip.worldWidth || !(hasWestEdge || hasEastEdge)) {
    return clip;
  }
  if (viewport.subViewports && translation) {
    // The covers of the tile move with its edges.
    const moveEdges = ([minX, minY, maxX, maxY]: Box): Box => [
      hasWestEdge && Math.abs(minX - west) < EDGE_TOLERANCE ? minX - translation : minX,
      minY,
      hasEastEdge && Math.abs(maxX - east) < EDGE_TOLERANCE ? maxX - translation : maxX,
      maxY
    ];
    const bounds = moveEdges(clip.bounds);
    clip = {
      ...clip,
      bounds,
      ...(clip.polygonSize && {polygon: clip.polygon!.map(moveEdges)})
    };
    [west, south, east, north] = bounds;
  }
  if (viewport.zoom >= 12) {
    return clip;
  }
  if (viewport.subViewports && isMultisampled) {
    const flags =
      (hasWestEdge ? WEST_EDGE : 0) +
      (hasEastEdge ? EAST_EDGE : 0) +
      (canDrawAgain(parameters) ? DRAW_AGAIN : 0);
    return {...clip, worldWidth: flags * SHADER_WORLD_WIDTH};
  }
  if (hasWestEdge && hasEastEdge) {
    // The tile of zoom 0 is as wide as the world, so `ClipExtension` moves its buffer into the tile.
    // Without copies, no other tile draws a wall at longitude 180.
    const eastBound = viewport.subViewports ? east : east + NEXT_NUMBER_DISTANCE;
    return {...clip, worldWidth: 0, bounds: [west, south, eastBound, north]};
  }
  return clip;
}

/**
 * Cuts the sublayers of a vector tile at the edges of the tile, on a map, as `ClipExtension` does.
 * At longitude 180, the shapes of two copies of the world meet without a line between them.
 */
export class AntimeridianClipExtension extends TileClipExtension {
  // Other modules find the extension that cuts a layer at its tile by this name.
  static extensionName = 'ClipExtension';

  getShaders(this: Layer<TileClipExtensionProps>): {plugins: ShaderPlugin[]} {
    const {plugins} = super.getShaders.call(this);
    // A canvas of WebGPU has one sample per pixel.
    if (this.context.device.type === 'webgpu') {
      return {plugins};
    }
    const antimeridianPlugin = this instanceof FillOutlineLayer ? STRIP_PLUGIN : SHAPE_PLUGIN;
    return {
      plugins: plugins.flatMap(plugin =>
        // The other plugin of `ClipExtension` shows or hides a whole instance.
        plugin.interStageVariables?.clip_commonPosition
          ? [moveClipTest(plugin), antimeridianPlugin]
          : [plugin]
      )
    };
  }

  draw(
    this: Layer<Required<TileClipExtensionProps>>,
    options: Pick<LayerDrawOptions, 'renderPass' | 'parameters' | 'shaderModuleProps'>,
    extension: this
  ): void {
    const {device, viewport} = this.context;
    const {parameters} = options;
    const {framebuffer} = options.renderPass.props;
    // A canvas has no handle. The picking pass and the shadow maps use framebuffers with one sample.
    const isMultisampled =
      device.type !== 'webgpu' && (!framebuffer?.handle || framebuffer.props.samples > 1);
    const {clip} = extension.getAggregationShaderProps.call(this);
    // On WebGPU, `ClipExtension` cuts a shape at its drawn position, after the translation. An instance
    // has one position: its tile draws it, also where it moves past longitude 180.
    const translation = this.state.clipByInstance || device.type === 'webgpu'
      ? 0
      : getDrawTranslateOffset(this, options)[0] / viewport.scale;
    this.setShaderModuleProps({
      clip: getMapClip(clip, getTileEdges(this, clip, viewport), viewport, isMultisampled, parameters, translation)
    });
  }
}
