// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// deck.gl-community
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {LayerExtension, project} from '@deck.gl/core';
import type {DefaultProps, Layer, LayerContext, UpdateParameters} from '@deck.gl/core';
import {FillStyleExtension, type FillStyleExtensionProps} from '@deck.gl/extensions';
import type {ShaderModule, ShaderPlugin} from '@luma.gl/shaders';
import {
  DEFAULT_PATTERN_FADE_DURATION,
  type PatternFadeClock,
  defaultPatternFadeClock,
  getPatternCrossfade,
  getPatternZoomHistory
} from './pattern-crossfade';
import {getStyleZoom} from './projected-viewport';
import {createShaderInjectionPlugin} from './shader-injection-plugin';

/** Whether a layer's device runs the GLSL injections of these extensions. */
function isGLSLDevice(layer: Layer): boolean {
  return layer.context.device.type !== 'webgpu';
}

/**
 * `fill-translate` in common space. The offset is in pixels on the ground plane, as MapLibre GL
 * JS applies it in tile units: x east and y south on a map, along the local east and south on a
 * globe. Only the clip-space position moves: a pattern is placed by the vertex's own position, so
 * it moves with the fill, as in MapLibre GL JS.
 */
const fillTranslateModule = createShaderInjectionPlugin({
  name: 'fillTranslate',
  dependencies: [project],
  vs: /* glsl */ `\
layout(std140) uniform fillTranslateUniforms {
  vec2 offset;
} fillTranslate;

vec4 fillTranslate_getPosition(vec4 position) {
  vec2 pixels = vec2(fillTranslate.offset.x, -fillTranslate.offset.y);
  if (project.projectionMode == PROJECTION_MODE_GLOBE) {
    // The globe is centred at the origin with its axis along z.
    vec3 up = normalize(position.xyz);
    vec3 east = vec3(-up.y, up.x, 0.0);
    east = length(east) > 0.0 ? normalize(east) : vec3(1.0, 0.0, 0.0);
    vec3 north = cross(up, east);
    position.xyz += (east * pixels.x + north * pixels.y) / project.scale;
  } else {
    position.xy += pixels / project.scale;
  }
  return position;
}
`,
  uniformTypes: {offset: 'vec2<f32>'},
  inject: {
    'vs:DECKGL_FILTER_GL_POSITION': {
      order: -1,
      injection: /* glsl */ `
  if (fillTranslate.offset != vec2(0.0)) {
    position = project_common_position_to_clipspace(fillTranslate_getPosition(geometry.position));
  }
`
    }
  }
});

/** The WGSL uniform and common-space offset shared by fill and circle translation. */
export const fillTranslateModuleWGSL: ShaderModule = {
  name: 'fillTranslate',
  dependencies: [project],
  source: /* wgsl */ `\
struct FillTranslateUniforms {
  offset: vec2<f32>,
};

@group(0) @binding(auto) var<uniform> fillTranslate: FillTranslateUniforms;

// The common position moved by the offset, as the GLSL injection moves it.
fn fillTranslate_getPosition(position: vec4<f32>) -> vec4<f32> {
  let pixels = vec2<f32>(fillTranslate.offset.x, -fillTranslate.offset.y);
  if (project.projectionMode == PROJECTION_MODE_GLOBE) {
    // The globe is centred at the origin with its axis along z.
    let up = normalize(position.xyz);
    var east = vec3<f32>(-up.y, up.x, 0.0);
    east = select(vec3<f32>(1.0, 0.0, 0.0), normalize(east), length(east) > 0.0);
    let north = cross(up, east);
    return vec4<f32>(position.xyz + (east * pixels.x + north * pixels.y) / project.scale, position.w);
  }
  return vec4<f32>(position.xy + pixels / project.scale, position.zw);
}
`,
  uniformTypes: {offset: 'vec2<f32>'}
};

/** The WGSL of `fillTranslateModule`. */
const fillTranslatePluginWGSL: ShaderPlugin = {
  name: 'fillTranslate',
  module: fillTranslateModuleWGSL,
  injections: [
    {
      stage: 'vertex',
      target: 'DECKGL_FILTER_GL_POSITION',
      order: -1,
      wgsl: /* wgsl */ `
  if (any(fillTranslate.offset != vec2<f32>(0.0))) {
    *position = project_common_position_to_clipspace(fillTranslate_getPosition(geometry.position));
  }
`
    }
  ]
};

/** The anchor of `fill-translate`. */
export type FillTranslateAnchor = 'map' | 'viewport';

/** The props of `FillTranslateExtension`. */
export type FillTranslateExtensionProps = {
  /** `fill-translate`: the offset in pixels, x right and y down. */
  fillTranslate?: [number, number];
  /** `fill-translate-anchor`: `'map'` turns the offset with the map, `'viewport'` keeps it on screen. */
  fillTranslateAnchor?: FillTranslateAnchor;
};

/**
 * Returns the ground offset of `fill-translate` in pixels, x east and y south, at a map bearing in
 * degrees. A `'viewport'` offset is turned by the bearing, so it keeps its direction on screen,
 * as in MapLibre GL JS.
 */
export function getFillTranslateOffset(
  translate: readonly [number, number],
  anchor: FillTranslateAnchor,
  bearing: number
): [number, number] {
  const [x, y] = translate;
  if (anchor !== 'viewport' || !bearing) {
    return [x, y];
  }
  const angle = (bearing * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return [x * cos - y * sin, x * sin + y * cos];
}

/**
 * Offsets a fill and its outline by `fill-translate` pixels, anchored to the map or to the
 * viewport by `fill-translate-anchor`, on WebGL and WebGPU.
 *
 * Added to a `GeoJsonLayer`, it reaches the polygon fill and outline sublayers.
 */
export class FillTranslateExtension extends LayerExtension {
  static extensionName = 'FillTranslateExtension';
  static defaultProps = {
    fillTranslate: {type: 'array', value: [0, 0], compare: true},
    fillTranslateAnchor: 'map'
  };

  getShaders(this: Layer) {
    return {plugins: [isGLSLDevice(this) ? fillTranslateModule : fillTranslatePluginWGSL]};
  }

  draw(this: Layer<FillTranslateExtensionProps>) {
    const {fillTranslate = [0, 0], fillTranslateAnchor = 'map'} = this.props;
    const bearing = (this.context.viewport as {bearing?: number}).bearing || 0;
    this.setShaderModuleProps({
      fillTranslate: {
        offset: getFillTranslateOffset(fillTranslate, fillTranslateAnchor, bearing)
      }
    });
  }
}

/**
 * After `fillTranslateModule` (both `order: -1`, in that order, before the label placement and
 * globe horizon tests hide a quad): on a globe, applies deck.gl's billboard depth adjustment at the
 * translated anchor of a billboarded symbol, and hides it there when the globe occludes it.
 */
const symbolTranslateGlobeModule = createShaderInjectionPlugin({
  name: 'symbolTranslateGlobe',
  dependencies: [project],
  vs: /* glsl */ `\
layout(std140) uniform symbolTranslateGlobeUniforms {
  float billboard;
} symbolTranslateGlobe;
`,
  uniformTypes: {billboard: 'f32'},
  inject: {
    'vs:DECKGL_FILTER_GL_POSITION': {
      order: -1,
      injection: /* glsl */ `
  if (fillTranslate.offset != vec2(0.0) && symbolTranslateGlobe.billboard > 0.5) {
    vec4 symbolTranslate_moved = fillTranslate_getPosition(geometry.position);
    if (project_globe_is_occluded(symbolTranslate_moved.xyz)) {
      position = vec4(0.0, 0.0, 2.0, 1.0);
    } else {
      position = project_globe_billboard_clipspace(position, symbolTranslate_moved.xyz);
    }
  }
`
    }
  }
});

/** The WGSL position hook receives the full glyph or icon vertex, including its quad offset. */
const symbolTranslatePluginWGSL: ShaderPlugin = {
  name: 'symbolTranslateGlobe',
  module: {
    name: 'symbolTranslateGlobe',
    dependencies: [fillTranslateModuleWGSL],
    source: /* wgsl */ `struct SymbolTranslateGlobeUniforms {billboard: f32};
@group(0) @binding(auto) var<uniform> symbolTranslateGlobe: SymbolTranslateGlobeUniforms;`,
    uniformTypes: {billboard: 'f32'}
  },
  injections: [{
    stage: 'vertex',
    target: 'DECKGL_FILTER_GL_POSITION',
    order: -1,
    wgsl: /* wgsl */ `
  if (any(fillTranslate.offset != vec2<f32>(0.0)) && (*position).w != 0.0) {
    let anchor = geometry.position;
    let moved = fillTranslate_getPosition(anchor);
    var oldClip = project_common_position_to_clipspace(anchor);
    var newClip = project_common_position_to_clipspace(moved);
    if (symbolTranslateGlobe.billboard > 0.5) {
      oldClip = project_globe_billboard_clipspace(oldClip, anchor.xyz);
      newClip = project_globe_billboard_clipspace(newClip, moved.xyz);
    }
    // Keep the offset of each corner and preserve the hidden vertices of clipped glyphs.
    if (symbolTranslateGlobe.billboard > 0.5 &&
        (project_globe_is_occluded(anchor.xyz) || project_globe_is_occluded(moved.xyz))) {
      *position = vec4<f32>(0.0, 0.0, 2.0, 1.0);
    } else {
      *position += newClip - oldClip;
    }
  }
`
  }]
};

/**
 * `text-translate` and `icon-translate` with their anchors for the label sublayers (`IconLayer`,
 * and through `TextLayer` its character and background layers): the offset of
 * `FillTranslateExtension`, which moves a symbol's anchor on the ground, turned with the map or
 * with the viewport, as MapLibre GL JS moves it in tile units. Billboards keep their pixel offsets
 * on screen around the moved anchor. The WGSL position hook moves the completed quad by the
 * difference between its old and new anchors in clip space.
 */
export class SymbolTranslateExtension extends FillTranslateExtension {
  static extensionName = 'SymbolTranslateExtension';

  getShaders(this: Layer) {
    return {plugins: isGLSLDevice(this) ? [fillTranslateModule, symbolTranslateGlobeModule] : [symbolTranslatePluginWGSL]};
  }

  draw(this: Layer<FillTranslateExtensionProps & {billboard?: boolean}>) {
    FillTranslateExtension.prototype.draw.call(this);
    this.setShaderModuleProps({
      symbolTranslateGlobe: {billboard: this.props.billboard === false ? 0 : 1}
    });
  }
}

/**
 * On a globe, places the pattern by the vertex's Web Mercator position instead of `FillStyleExtension`'s
 * common position, whose x and y lie in the globe's equatorial plane: the pattern then keeps its
 * size and shape across the globe, and stays continuous across tiles, as on a map. Runs after
 * `FillStyleExtension`'s injection (`order: 1`), with the pattern size in common units.
 */
const globePatternModule = createShaderInjectionPlugin({
  name: 'globeFillPattern',
  dependencies: [project],
  inject: {
    'vs:DECKGL_FILTER_GL_POSITION': {
      order: 1,
      injection: /* glsl */ `
  if (project.projectionMode == PROJECTION_MODE_GLOBE && fill.patternEnabled && !fill.procedural) {
    vec2 globePattern_frame = fill.patternUnitScale * fillPatternScales * fillPatternFrames.zw;
    // Pattern atlases use top-left coordinates; Web Mercator y grows northward.
    fill_uv = project_mercator_(geometry.worldPosition.xy) / globePattern_frame * vec2(1.0, -1.0);
    fill_uv += fillPatternOffsets;
  }
`
    }
  }
});

/**
 * deck.gl 10.0.0-alpha.1's WGSL pattern places the pattern with
 * `project_common_position_to_flat_continuous(geometry.position, ...)`, which takes a `vec3<f32>`,
 * so its vertex shader does not compile. This copy of its plugin passes `geometry.position.xyz`.
 * Where the call is already correct, the plugin is returned unchanged.
 */
const BROKEN_FLAT_POSITION = 'project_common_position_to_flat_continuous(geometry.position,';
const FIXED_FLAT_POSITION = 'project_common_position_to_flat_continuous(geometry.position.xyz,';
const fixedPatternPlugins = new WeakMap<ShaderPlugin, ShaderPlugin>();

function fixPatternPluginWGSL(plugin: ShaderPlugin): ShaderPlugin {
  const {injections} = plugin;
  if (!injections || Array.isArray(injections)) {
    return plugin;
  }
  const key = 'wgsl:vs:DECKGL_FILTER_GL_POSITION';
  if (!injections[key]?.includes(BROKEN_FLAT_POSITION)) {
    return plugin;
  }
  let fixed = fixedPatternPlugins.get(plugin);
  if (!fixed) {
    fixed = {
      ...plugin,
      injections: {
        ...injections,
        [key]: injections[key].replaceAll(BROKEN_FLAT_POSITION, FIXED_FLAT_POSITION)
      }
    };
    fixedPatternPlugins.set(plugin, fixed);
  }
  return fixed;
}

const FILL_FADE_UNIFORMS = /* glsl */ `\
layout(std140) uniform fillFadeUniforms {
  bool enabled;
  bool zoomIn;
  float fromScale;
  float t;
} fillFade;
`;

/**
 * The cross-fade of an image pattern between integer zooms (see `pattern-crossfade.ts`), after
 * MapLibre GL JS's `fill_pattern` shaders: the "from" image is sampled next to the "to" image that
 * `FillStyleExtension` samples, and the two are mixed, premultiplied, by `fillFade.t`. The "from"
 * image is placed as the "to" image is, at its own size times `fillFade.fromScale`. It runs after
 * the globe placement (`order: 3`), and mixes before later fragment injections (`order: 0.5`).
 */
const fillFadeModule: ShaderPlugin = {
  name: 'fillFade',
  module: {
    name: 'fillFade',
    dependencies: [project],
    vs: /* glsl */ `\
${FILL_FADE_UNIFORMS}
in vec4 fillPatternFadeInFrames;
in vec4 fillPatternFadeOutFrames;
in vec4 fillPatternFadeTransforms;
out vec2 fillFade_uv;
out vec4 fillFade_bounds;
`,
    fs: /* glsl */ `\
${FILL_FADE_UNIFORMS}
in vec2 fillFade_uv;
in vec4 fillFade_bounds;
`,
    uniformTypes: {enabled: 'i32', zoomIn: 'i32', fromScale: 'f32', t: 'f32'}
  },
  injections: [
    {
      stage: 'vertex',
      target: 'DECKGL_FILTER_GL_POSITION',
      order: 3,
      glsl: /* glsl */ `
  if (fillFade.enabled && fill.patternEnabled && !fill.procedural) {
    vec4 fillFade_frame = fillFade.zoomIn ? fillPatternFadeInFrames : fillPatternFadeOutFrames;
    // The "from" image's size relative to the "to" image's scale, and its row offset.
    vec2 fillFade_transform = fillFade.zoomIn
      ? fillPatternFadeTransforms.xz
      : fillPatternFadeTransforms.yw;
    vec2 fillFade_toFrame = fill.patternUnitScale * fillPatternScales * fillPatternFrames.zw;
    vec2 fillFade_fromFrame = fill.patternUnitScale * fillPatternScales * fillFade_transform.x *
      fillFade.fromScale * fillFade_frame.zw;
    // The "to" image's coordinates, in repeats of the "from" image.
    fillFade_uv = (fill_uv - fillPatternOffsets) * (fillFade_toFrame / fillFade_fromFrame);
    if (project.projectionMode != PROJECTION_MODE_GLOBE) {
      // On a map, FillStyleExtension drops multiples of the "to" image's size from the origin:
      // restore the part of them that is not a multiple of the "from" image's size.
      vec2 fillFade_dropped = fill.uvCoordinateOrigin - mod(fill.uvCoordinateOrigin, fillFade_toFrame);
      vec2 fillFade_shift = mod(fillFade_dropped, fillFade_fromFrame) / fillFade_fromFrame;
      fillFade_shift.y *= fill.flipY ? 1.0 : -1.0;
      fillFade_uv += fillFade_shift;
    }
    fillFade_uv.y += fillFade_transform.y;
    fillFade_bounds = fillFade_frame / vec4(fill.patternTextureSize, fill.patternTextureSize);
  }
`
    },
    {
      stage: 'fragment',
      target: 'DECKGL_FILTER_COLOR',
      order: -2,
      glsl: /* glsl */ `
  vec4 fillFade_baseColor = color;
`
    },
    {
      // After FillStyleExtension's pattern (order 0), before the extrusion light (order 1).
      stage: 'fragment',
      target: 'DECKGL_FILTER_COLOR',
      order: 0.5,
      glsl: /* glsl */ `
  if (fillFade.enabled && fill.patternEnabled && !fill.procedural && fillFade.t < 1.0) {
    vec2 fillFade_texCoords = fillFade_bounds.xy + fillFade_bounds.zw * fract(fillFade_uv);
    vec4 fillFade_grad = fillFade_bounds.zwzw * vec4(dFdx(fillFade_uv), dFdy(fillFade_uv));
    vec4 fillFade_from = textureGrad(
      fill_patternTexture, fillFade_texCoords, fillFade_grad.xy, fillFade_grad.zw
    );
    // Mixed premultiplied, as MapLibre GL JS mixes its premultiplied images.
    float fillFade_fromAlpha = fillFade_baseColor.a * fillFade_from.a;
    float fillFade_alpha = mix(fillFade_fromAlpha, color.a, fillFade.t);
    vec3 fillFade_rgb = mix(fillFade_from.rgb * fillFade_fromAlpha, color.rgb * color.a, fillFade.t);
    color = vec4(fillFade_alpha > 0.0 ? fillFade_rgb / fillFade_alpha : color.rgb, fillFade_alpha);
  }
`
    }
  ]
};

// Sample the previous image before any fragment discard. The fill plugin applies
// the layer opacity and the background to the mixed image.
const fillFadeWGSL: ShaderPlugin = {
  name: 'fillFade',
  module: {
    name: 'fillFade',
    uniformTypes: {enabled: 'i32', zoomIn: 'i32', fromScale: 'f32', t: 'f32'},
    source: /* wgsl */ `
struct FillFadeUniforms {
  enabled: i32,
  zoomIn: i32,
  fromScale: f32,
  t: f32,
};
@group(0) @binding(auto) var<uniform> fillFade: FillFadeUniforms;
`
  },
  vertexInputs: {
    fillPatternFadeInFrames: 'vec4<f32>',
    fillPatternFadeOutFrames: 'vec4<f32>',
    fillPatternFadeTransforms: 'vec4<f32>'
  },
  interStageVariables: {
    fillFade_uv: {type: 'vec2<f32>'},
    fillFade_bounds: {type: 'vec4<f32>'}
  },
  injections: {
    'wgsl:vs:DECKGL_FILTER_GL_POSITION': /* wgsl */ `
if (fillFade.enabled != 0 && fill.patternEnabled != 0 && fillFade.t < 1.0) {
  let zoomIn = fillFade.zoomIn != 0;
  let previous = select(fillPatternFadeOutFrames, fillPatternFadeInFrames, zoomIn);
  let transform = select(fillPatternFadeTransforms.yw, fillPatternFadeTransforms.xz, zoomIn);
  let scale = fill.patternUnitScale * fillPatternScales;
  let toSize = scale * fillPatternFrames.zw;
  let fromSize = scale * transform.x * fillFade.fromScale * previous.zw;
  fillFade_uv = (fill_uv - fillPatternOffsets) * (toSize / fromSize);
  if (project.projectionMode != PROJECTION_MODE_GLOBE &&
      project.projectionMode != PROJECTION_MODE_GLOBE_METER_OFFSETS) {
    // Restore the part of the origin that is not a multiple of the previous frame.
    let dropped = toSize * floor(fill.uvCoordinateOrigin / toSize);
    fillFade_uv += fract(dropped / fromSize) * vec2<f32>(1.0, select(-1.0, 1.0, fill.flipY != 0));
  }
  fillFade_uv.y += transform.y;
  fillFade_bounds = previous / vec4<f32>(fill.patternTextureSize, fill.patternTextureSize);
}
`,
    'wgsl:fs:#main-start': /* wgsl */ `
if (fillFade.enabled != 0 && fill.patternEnabled != 0 && fillFade.t < 1.0) {
  let uv = fillFade_bounds.xy + fillFade_bounds.zw * fract(fillFade_uv);
  let previous = textureSampleGrad(
    fill_patternTexture, fill_patternTextureSampler, uv,
    fillFade_bounds.zw * dpdx(fillFade_uv), fillFade_bounds.zw * dpdy(fillFade_uv)
  );
  let current = fill_sampledPattern;
  let alpha = mix(previous.a, current.a, fillFade.t);
  let rgb = mix(previous.rgb * previous.a, current.rgb * current.a, fillFade.t);
  fill_sampledPattern = vec4<f32>(select(current.rgb, rgb / alpha, alpha > 0.0), alpha);
}
`
  }
};

/** The props of `FillPatternExtension`'s cross-fade, besides `FillStyleExtension`'s. */
export type FillPatternFadeProps<DataT = any> = {
  /** The image a view that zoomed in fades from; none turns the cross-fade off. */
  getFillPatternFadeIn?: string | ((object: DataT) => string) | null;
  /** The image a view that zoomed out fades from. */
  getFillPatternFadeOut?: string | ((object: DataT) => string) | null;
  /**
   * `[zoomIn, zoomOut, zoomInOffset, zoomOutOffset]`: each "from" image's size relative to the
   * pattern scale of `getFillPatternScale`, and its vertical offset, in its own repeats.
   */
  getFillPatternFadeTransform?:
    | readonly [number, number, number, number]
    | ((object: DataT) => readonly [number, number, number, number]);
  /** The fade duration in milliseconds, as MapLibre GL JS's `fadeDuration`. 0 fades at once. */
  fillPatternFadeDuration?: number;
  /** The clock the fade is measured on. Default: `performance.now`. */
  fillPatternFadeClock?: PatternFadeClock;
};

/** The options of `FillPatternExtension`. */
export type FillPatternExtensionOptions = {
  /**
   * Whether to cross-fade the pattern between integer zooms (default `true`). It takes three
   * attributes, which an extrusion's walls have no room for: WebGL 2 guarantees 16.
   */
  crossfade?: boolean;
};

/**
 * `FillStyleExtension` with image patterns, on WebGL and WebGPU. On a globe, the pattern is placed
 * by the vertex's Web Mercator position: by `globePatternModule` on WebGL, and by deck.gl's own
 * WGSL on WebGPU. The pattern cross-fades between integer zooms with the "from" images
 * of `getFillPatternFadeIn` and `getFillPatternFadeOut`, as in MapLibre GL JS (see
 * `pattern-crossfade.ts`).
 */
export class FillPatternExtension extends FillStyleExtension {
  static extensionName = 'FillPatternExtension';
  static defaultProps: DefaultProps<FillStyleExtensionProps & FillPatternFadeProps> = {
    ...FillStyleExtension.defaultProps,
    getFillPatternFadeIn: {type: 'accessor', value: null},
    getFillPatternFadeOut: {type: 'accessor', value: null},
    getFillPatternFadeTransform: {type: 'accessor', value: [1, 1, 0, 0]},
    fillPatternFadeDuration: DEFAULT_PATTERN_FADE_DURATION,
    fillPatternFadeClock: {type: 'function', value: defaultPatternFadeClock}
  };

  /** Whether the pattern cross-fades between integer zooms. */
  readonly crossfade: boolean;

  constructor({crossfade = true}: FillPatternExtensionOptions = {}) {
    super({pattern: true});
    this.crossfade = crossfade;
    // Compared by `equals`, so that layers with and without the cross-fade differ.
    (this.opts as FillPatternExtensionOptions).crossfade = crossfade;
  }

  /** Whether the cross-fade draws on this layer. */
  private hasCrossfade(layer: Layer): boolean {
    return this.crossfade && this.isEnabled(layer as any);
  }

  getShaders(this: Layer, extension: this): any {
    const shaders = super.getShaders.call(this, extension);
    return (
      shaders && {
        ...shaders,
        plugins: isGLSLDevice(this)
          ? [
              ...(shaders.plugins ?? []),
              globePatternModule,
              ...(extension.crossfade ? [fillFadeModule] : [])
            ]
          : [...(shaders.plugins ?? []).map(fixPatternPluginWGSL), ...(extension.crossfade ? [fillFadeWGSL] : [])]
      }
    );
  }

  initializeState(this: Layer, context: LayerContext, extension: this): void {
    super.initializeState.call(this as any, context, extension);
    if (!extension.hasCrossfade(this)) {
      return;
    }
    const getPatternFrame = extension.getPatternFrame.bind(this as any);
    this.getAttributeManager()!.add({
      fillPatternFadeInFrames: {
        size: 4,
        stepMode: 'dynamic',
        bufferGroup: 'fillFade',
        accessor: 'getFillPatternFadeIn',
        transform: getPatternFrame
      },
      fillPatternFadeOutFrames: {
        size: 4,
        stepMode: 'dynamic',
        bufferGroup: 'fillFade',
        accessor: 'getFillPatternFadeOut',
        transform: getPatternFrame
      },
      fillPatternFadeTransforms: {
        size: 4,
        stepMode: 'dynamic',
        bufferGroup: 'fillFade',
        accessor: 'getFillPatternFadeTransform',
        defaultValue: [1, 1, 0, 0]
      }
    });
  }

  updateState(this: Layer, params: UpdateParameters<Layer>, extension: this): void {
    super.updateState.call(this as any, params, extension);
    const {props, oldProps} = params as any;
    if (
      extension.hasCrossfade(this) &&
      props.fillPatternMapping &&
      props.fillPatternMapping !== oldProps.fillPatternMapping
    ) {
      this.getAttributeManager()!.invalidate('getFillPatternFadeIn');
      this.getAttributeManager()!.invalidate('getFillPatternFadeOut');
    }
  }

  /**
   * The size that the origin is reduced by. The cross-fade's "from" images are twice or half the
   * "to" image's size, so with it the size is doubled: a multiple of both.
   */
  getCommonFrame(props: any): [number, number] | null {
    const frame = super.getCommonFrame(props);
    return frame && this.crossfade ? [frame[0] * 2, frame[1] * 2] : frame;
  }

  draw(this: Layer<FillPatternFadeProps>, params: any, extension: this): void {
    super.draw.call(this as any, params, extension);
    if (!extension.hasCrossfade(this)) {
      return;
    }
    const {viewport} = this.context;
    const zoom = getStyleZoom(viewport);
    const now = (this.props.fillPatternFadeClock || defaultPatternFadeClock)();
    const history = getPatternZoomHistory(this.context, viewport.id);
    history.update(zoom, now);
    const fade = getPatternCrossfade(zoom, history, now, this.props.fillPatternFadeDuration);
    const enabled = Boolean(this.props.getFillPatternFadeIn);
    this.setShaderModuleProps({
      fillFade: {enabled, zoomIn: fade.zoomIn, fromScale: fade.fromScale, t: fade.t}
    } as any);
    if (enabled && fade.timeFactor < 1) {
      this.setNeedsRedraw();
    }
  }
}
