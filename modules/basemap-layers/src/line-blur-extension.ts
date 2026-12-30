// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// deck.gl-community
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {LayerExtension} from '@deck.gl/core';
import type {Accessor, Layer} from '@deck.gl/core';
import {lineFadePlugin} from './line-fade';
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
 * draws `line-blur`, and, with a blur of 0, every line's antialiasing. The line is drawn half a
 * device pixel wider on each side, and fades linearly from this edge inwards (see `lineFadePlugin`).
 * The fade follows round caps and joins, and the cuts of `LineShapeExtension` at bevels, as in
 * MapLibre. Other sublayers, and layers drawn without `antialiasing`, are left unchanged.
 * `LineOffsetExtension` fades the lines with a `line-offset` or a `line-gap-width`.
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
      return {plugins: [lineFadePlugin, getLineBlurWGSL(perFeature)], defines};
    }
    // deck.gl appends these to the layer's and other extensions' code for the same hooks.
    // `edgePixels` is PathLayer's signed distance to the stroke's edge in device pixels, and
    // `fragColor.a` already carries its `smoothedge(0.0, edgePixels)` coverage, which this
    // replaces with MapLibre's linear fade. `smoothedge` is 0 only where MapLibre's fade is 0.
    // The fade measures its own distances, with the gradient of `vPathPosition.x` rather than that
    // of its absolute value, which falls to 0 across the middle of the stroke, where a blur wider
    // than the line keeps it translucent in MapLibre. Gradients are taken before any fragment of
    // the quad is discarded.
    const lineBlur = createShaderInjectionPlugin({
      name: 'lineBlur',
      inject: {
        'vs:#decl': `${UNIFORMS}
#ifdef LINE_BLUR_PER_FEATURE
in float instanceLineBlur;
// \`ZoomPaintExtension\` blends this value between two zoom steps.
float lineBlur_pixels;
#endif
`,
        'vs:#main-start': `
#ifdef LINE_BLUR_PER_FEATURE
  lineBlur_pixels = instanceLineBlur;
#endif
`,
        // An offset of the application is measured in the drawn width, so its lines keep their width.
        'vs:DECKGL_FILTER_SIZE': `
#ifdef LINE_BLUR_PER_FEATURE
  lineFade_blur = lineBlur_pixels;
#else
  lineFade_blur = lineBlur.blur;
#endif
#if defined(ANTIALIASING) && !defined(PATH_STYLE_OFFSET)
  if (size.x > 0.0) {
    // \`size\` is half the stroke's width.
    vec2 lineBlur_pad = vec2(0.5 / project.devicePixelRatio);
    size.xy += path.billboard ? lineBlur_pad : project_pixel_size(lineBlur_pad);
  }
#endif
`,
        // Before a mask of the application discards fragments.
        'fs:#main-start': {order: -1, injection: `
  vec2 lineBlur_across = vec2(dFdx(vPathPosition.x), dFdy(vPathPosition.x));
  float lineBlur_scale = lineFade_getScale(
    lineFade_position, lineBlur_across, vec2(dFdx(vPathPosition.y), dFdy(vPathPosition.y))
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
`},
        'fs:#main-end': `
#ifdef ANTIALIASING
  float lineBlur_coverage = smoothedge(0.0, edgePixels);
  // Picking colors keep the coverage PathLayer gave them.
  if (lineBlur_coverage > 0.0 && !bool(picking.isActive)) {
    // In half widths. A round cap or join is bounded by both its circle and the stroke's width, as
    // PathLayer bounds it.
    float lineBlur_inside = 1.0 - abs(vPathPosition.x);
    if (isRound && isCorner) {
      lineBlur_inside = min(
        lineBlur_inside,
        (1.0 - lineBlur_cornerCoord) * length(lineBlur_across) / lineBlur_cornerGradient
      );
    }
#ifdef PATH_STYLE_OFFSET
    // This stroke is not wider, and the fade starts half a pixel outside of it.
    lineBlur_inside += 0.5 * length(lineBlur_across);
#elif defined(LINE_SHAPE_CUTS)
    // The cut edge of a bevel fades too. Across the triangle that MapLibre draws there, from the cut
    // to the inner corner, the fade is as long as across the line. A flip bevel (0) has no fade.
    for (int i = 0; i < 2; i++) {
      float lineBlur_cut = lineShape_cut[i];
      if (lineBlur_cut > 0.0 && lineBlur_cut <= 1.0) {
        lineBlur_inside = min(
          lineBlur_inside,
          2.0 * (lineBlur_cut - lineShape_beyond[i]) / (lineBlur_cut + 1.0 / lineBlur_cut)
        );
      }
    }
#endif
    fragColor.a *= clamp(lineBlur_inside * lineBlur_scale, 0.0, 1.0) / lineBlur_coverage;
  }
#endif
`
      },
      uniformTypes: {blur: 'f32'}
    });
    return {plugins: [lineFadePlugin, lineBlur], defines};
  }
}
