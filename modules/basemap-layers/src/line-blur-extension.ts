// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// deck.gl-community
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {LayerExtension} from '@deck.gl/core';
import type {Accessor, Layer} from '@deck.gl/core';
import {isPathLayer} from './line-path-style-extension';
import {getLineBlurWGSL} from './line-style-wgsl';
import {createShaderInjectionPlugin} from './shader-injection-plugin';
import {getLayerPaintZoom} from './zoom-paint-extension';
import type {ZoomPaintExtensionProps} from './zoom-paint-extension';

export type LineBlurExtensionOptions = {
  /**
   * Reads `getBlur` per path, from an attribute. Otherwise `getBlur` must be a constant, which a
   * uniform carries.
   */
  perFeature: boolean;
};

type LineBlurProps = {
  blur: number;
};

/** The blur last handed to each model's shaders. */
const drawnBlurs = new WeakMap<object, number>();

const UNIFORMS = `\
layout(std140) uniform lineBlurUniforms {
  float blur;
} lineBlur;
`;

/**
 * Adds `getBlur` to the `PathLayer`s of a layer drawn with `antialiasing` (for a `GeoJsonLayer`,
 * `lineAntialiasing`): per path, the CSS pixels over which the edges fade out, as MapLibre GL JS
 * draws `line-blur`, and, with a blur of 0, every line's antialiasing. MapLibre fades each edge
 * linearly from the edge, which its antialiasing moves out by half a device pixel, to `blur` plus
 * one device pixel inside it. On deck.gl's antialiased stroke alone, that fade leaves a line
 * narrower than a pixel too faint, so lines without an offset (which is measured in widths) are
 * drawn half a device pixel wider on each side, and faded from their own edge. The fade follows round
 * caps and joins, and the cuts of `LineShapeExtension` at bevels, as in MapLibre. Other sublayers, and layers drawn without `antialiasing`, are left
 * unchanged. `LineOffsetExtension` fades the lines with a `line-offset` or a `line-gap-width`.
 *
 * A layer with a `zoomPaint` (see `ZoomPaintExtension`) takes the blur that is the same for all paths
 * from there at each draw, and blends a blur of each path between two zoom steps.
 */
export class LineBlurExtension extends LayerExtension<LineBlurExtensionOptions> {
  static extensionName = 'LineBlurExtension';
  static defaultProps = {
    getBlur: {type: 'accessor', value: 0}
  };

  constructor({perFeature = false}: Partial<LineBlurExtensionOptions> = {}) {
    super({perFeature});
  }

  initializeState(this: Layer, context: unknown, extension: this) {
    if (isPathLayer(this) && extension.opts.perFeature) {
      this.getAttributeManager()?.addInstanced({
        instanceLineBlur: {size: 1, accessor: 'getBlur', defaultValue: 0}
      });
    }
  }

  draw(
    this: Layer<ZoomPaintExtensionProps & {getBlur?: Accessor<any, number>}>,
    options: Parameters<typeof getLayerPaintZoom>[1],
    extension: this
  ) {
    if (!isPathLayer(this)) {
      return;
    }
    const {zoomPaint, getBlur} = this.props;
    const constant = zoomPaint ? zoomPaint.getBlur(...getLayerPaintZoom(this, options)) : Number(getBlur);
    const blur = extension.opts.perFeature ? 0 : Math.max(0, constant || 0);
    const models = this.getModels();
    if (models.some(model => drawnBlurs.get(model) !== blur)) {
      const lineBlur: LineBlurProps = {blur};
      this.setShaderModuleProps({lineBlur});
      for (const model of models) {
        drawnBlurs.set(model, blur);
      }
    }
  }

  getShaders(this: Layer, extension: this) {
    if (!isPathLayer(this)) {
      return {};
    }
    const {perFeature} = extension.opts;
    const defines = {LINE_BLUR_ENABLED: true, LINE_BLUR_PER_FEATURE: perFeature};
    if (this.context.device.type === 'webgpu') {
      return {plugins: [getLineBlurWGSL(perFeature)], defines};
    }
    // deck.gl appends these to the layer's and other extensions' code for the same hooks.
    // `edgePixels` is PathLayer's signed distance to the stroke's edge in device pixels, and
    // `fragColor.a` already carries its `smoothedge(0.0, edgePixels)` coverage, which this
    // replaces with MapLibre's linear fade. `smoothedge` is 0 only where MapLibre's fade is 0.
    // The fade measures its own distances, as `edgePixels` does but in Euclidean pixels: the
    // length of the coordinate's screen gradient rather than `fwidth`, which is up to 1.41 times
    // longer on diagonal lines and round caps, where it would shorten the fade. The body uses
    // `vPathPosition.x` rather than its absolute value, whose gradient falls to 0 across the
    // middle of the stroke, where a blur wider than the line keeps it translucent in MapLibre.
    // Gradients are taken before any fragment of the quad is discarded.
    const lineBlur = createShaderInjectionPlugin({
      name: 'lineBlur',
      inject: {
        'vs:#decl': `${UNIFORMS}
#ifdef LINE_BLUR_PER_FEATURE
in float instanceLineBlur;
// \`ZoomPaintExtension\` blends this value between two zoom steps.
float lineBlur_pixels;
#endif
out float lineBlur_blur;
out float lineBlur_padPixels;
`,
        'vs:#main-start': `
#ifdef LINE_BLUR_PER_FEATURE
  lineBlur_pixels = instanceLineBlur;
#endif
`,
        // MapLibre's fade reaches half a device pixel past the line. The stroke is drawn that much
        // wider on each side, and the fade measured from the line's own edge, so that a line
        // narrower than a pixel draws as in MapLibre: with multisampling, the fade would otherwise
        // be cut at the stroke's edge. Offsets are measured in the drawn width, so offset lines keep
        // their width.
        'vs:DECKGL_FILTER_SIZE': `
  lineBlur_padPixels = 0.0;
#ifndef PATH_STYLE_OFFSET
  if (size.x > 0.0) {
    // \`size\` is half the stroke's width.
    vec2 lineBlur_pad = vec2(0.5 / project.devicePixelRatio);
    size.xy += path.billboard ? lineBlur_pad : project_pixel_size(lineBlur_pad);
    lineBlur_padPixels = 0.5;
  }
#endif
`,
        'vs:#main-end': `
#ifdef LINE_BLUR_PER_FEATURE
  lineBlur_blur = lineBlur_pixels;
#else
  lineBlur_blur = lineBlur.blur;
#endif
  // In device pixels.
  lineBlur_blur *= project.devicePixelRatio;
`,
        'fs:#decl': `${UNIFORMS}
in float lineBlur_blur;
in float lineBlur_padPixels;
`,
        'fs:#main-start': `
  float lineBlur_bodyGradient = max(
    length(vec2(dFdx(vPathPosition.x), dFdy(vPathPosition.x))), 1e-6
  );
  float lineBlur_cornerCoord = length(vCornerOffset);
  // Around the corner's center, neighboring pixels can have the same distance from it, so take the
  // gradient of the offset along its own direction, not the difference of the distances.
  vec2 lineBlur_cornerDirection = vCornerOffset / max(lineBlur_cornerCoord, 1e-6);
  float lineBlur_cornerGradient = max(
    length(vec2(
      dot(dFdx(vCornerOffset), lineBlur_cornerDirection),
      dot(dFdy(vCornerOffset), lineBlur_cornerDirection)
    )),
    1e-6
  );
`,
        'fs:#main-end': `
#ifdef ANTIALIASING
  float lineBlur_coverage = smoothedge(0.0, edgePixels);
  // In device pixels, as edgePixels. A round cap or join is bounded by both its circle and the
  // stroke's width, as PathLayer bounds it.
  float lineBlur_edgePixels = (1.0 - abs(vPathPosition.x)) / lineBlur_bodyGradient;
  if (isRound && isCorner) {
    lineBlur_edgePixels = min(
      lineBlur_edgePixels, (1.0 - lineBlur_cornerCoord) / lineBlur_cornerGradient
    );
  }
#if defined(LINE_SHAPE_CUTS) && !defined(PATH_STYLE_OFFSET)
  // The cut edge of a bevel fades too. Across the triangle that MapLibre draws there, from the cut to
  // the inner corner, the fade is as long as across the line. A flip bevel (0) has no fade.
  for (int i = 0; i < 2; i++) {
    float lineBlur_cut = lineShape_cut[i];
    if (lineBlur_cut > 0.0 && lineBlur_cut <= 1.0) {
      float lineBlur_height = lineBlur_cut + 1.0 / lineBlur_cut;
      lineBlur_edgePixels = min(
        lineBlur_edgePixels,
        2.0 * (lineBlur_cut - lineShape_beyond[i]) / lineBlur_height / lineBlur_bodyGradient
      );
    }
  }
#endif
  lineBlur_edgePixels -= lineBlur_padPixels;
  // Picking colors keep the coverage PathLayer gave them.
  float lineBlur_fade = lineBlur_coverage;
  if (lineBlur_coverage > 0.0 && !bool(picking.isActive)) {
    lineBlur_fade = clamp(
      (lineBlur_edgePixels + 0.5) / (lineBlur_blur + 1.0), 0.0, 1.0
    );
    fragColor.a *= lineBlur_fade / lineBlur_coverage;
  }
#endif
`
      },
      uniformTypes: {blur: 'f32'}
    });
    return {plugins: [lineBlur], defines};
  }
}
