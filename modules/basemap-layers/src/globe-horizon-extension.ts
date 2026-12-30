// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {getSdfIconWGSLPatches, SdfIconExtension} from './sdf-icon-extension';
import {LayerExtension} from '@deck.gl/core';
import {IconLayer, _TextBackgroundLayer as TextBackgroundLayer} from '@deck.gl/layers';
import type {DefaultProps, Layer, LayerDrawOptions} from '@deck.gl/core';
import type {DataFilterExtensionProps} from '@deck.gl/extensions';
import type {IconLayerProps} from '@deck.gl/layers';
import type {ShaderModule} from '@luma.gl/shaders';
import {globeHorizonModuleGLSL, globeHorizonModuleWGSL} from './globe-horizon-module';
import {hasGlobeLineGlyphs} from './globe-line-glyph-extension';
import {ICON_SAMPLING_PATCHES, iconSamplingModule, isDrawnPixelByPixel} from './icon-sampling';
import {getStyleZoom} from './projected-viewport';
import {createShaderInjectionPlugin} from './shader-injection-plugin';
import {isSymbolDrawHidden, withSymbolPaint} from './symbol-perspective-extension';
import type {SymbolPerspectiveExtensionProps} from './symbol-perspective-extension';
import {getViewMotion} from './view-motion';
import {withWorldCopies} from './world-copies';

/**
 * Hides every vertex of an instance whose anchor (`geometry.position`) the globe hides. Runs after
 * the collision filter's `DECKGL_FILTER_GL_POSITION` injection (`order: 1`), so its sort depth
 * cannot move a hidden quad back into clip space.
 *
 * The globe hides an anchor when a line from the viewer goes through the globe before it reaches
 * the anchor. For an anchor on the surface, this is the horizon. An anchor above the surface
 * (`symbol-height-offset`) also shows past the horizon, and an anchor below the surface shows with
 * the surface above it, as in MapLibre GL JS.
 * - With a perspective camera, deck.gl's `project_globe_is_occluded` tests the line.
 * - An orthographic camera has parallel lines, along the direction in which depth grows. The
 *   fourth row of an orthographic view-projection matrix is `(0, 0, 0, 1)`, and its third row is
 *   that direction. The globe hides an anchor behind its center and inside its outline.
 *
 * With `SymbolTranslateExtension`, which defines `SYMBOL_TRANSLATE`, the anchor is the translated one,
 * as in MapLibre GL JS. The position hook gets it from that extension.
 *
 * The module also removes the depth shift that deck.gl gives to billboards on a globe. The shift
 * keeps the ground from hiding a part of a billboard, but labels draw without a depth test. For an
 * anchor above the surface the shift can be longer than the distance to the camera: the near plane
 * then clips the label.
 */
const globeHorizonModule = createShaderInjectionPlugin({
  name: 'globeHorizon',
  dependencies: [globeHorizonModuleGLSL],
  inject: {
    'vs:#decl': /* glsl */ `
// The billboard layers of deck.gl call the native test, which is perspective-only.
bool globeHorizon_isSymbolOccluded(vec3 anchor) {
#ifdef SYMBOL_TRANSLATE
  anchor = fillTranslate_getPosition(vec4(anchor, 1.0)).xyz;
#endif
  return globeHorizon_isOccluded(anchor);
}
#define project_globe_is_occluded globeHorizon_isSymbolOccluded
#define project_globe_billboard_clipspace(clipPosition, commonPosition) clipPosition
`,
    'vs:DECKGL_FILTER_GL_POSITION': {
      order: 1,
      injection: /* glsl */ `
  if (globeHorizon_isOccluded(geometry.position.xyz)) {
    // Every vertex of the quad lands beyond the far plane, so it is clipped. In the collision
    // pass this keeps a hidden label out of the collision map.
    position = vec4(0.0, 0.0, 2.0, 1.0);
  }
`
    }
  }
});

/**
 * Hides labels and icons whose anchor is behind the globe in a `GlobeView`, in the
 * screen pass and in the collision filter's pass. In other views the shader does nothing. WebGL
 * only: on WebGPU the extension adds no shader code.
 *
 * Added to a composite layer such as `TextLayer`, it reaches the character and background
 * sublayers.
 */
export class GlobeHorizonExtension extends LayerExtension {
  static extensionName = 'GlobeHorizonExtension';

  getShaders(this: Layer) {
    if (this.context.device.type === 'webgpu') {
      return {};
    }
    return {plugins: [globeHorizonModule]};
  }
}

/**
 * The WGSL shaders of a deck.gl billboard layer with the changes of `globeHorizonModule`. deck.gl
 * tests the anchor before the position hook, so its test is replaced, and the depth shift removed. A
 * layer with a `GlobeLineGlyphExtension` has no test, because the extension tests each vertex. It
 * keeps the depth shift, which the extension reads.
 */
export function withGlobeHorizonWGSL<ShadersT extends {source: string; modules: ShaderModule[]}>(
  shaders: ShadersT,
  layer: Layer
): ShadersT {
  const {source, modules} = shaders;
  const test = 'project_globe_is_occluded(anchorCommon)';
  const shift = /project_globe_billboard_clipspace\((\w+), anchorCommon\)/;
  if (!source.includes(test) || !shift.test(source)) {
    throw new Error('The WGSL billboard horizon test or depth shift has changed');
  }
  if (hasGlobeLineGlyphs(layer)) {
    return {...shaders, source: source.replace(test, 'false')};
  }
  return {
    ...shaders,
    source:
      source.replace(test, 'label_isOccluded(anchorCommon)').replace(shift, '$1') +
      /* wgsl */ `
fn label_isOccluded(anchorCommon: vec3<f32>) -> bool {
#ifdef SYMBOL_TRANSLATE
  return globeHorizon_isOccluded(fillTranslate_getPosition(vec4<f32>(anchorCommon, 1.0)).xyz);
#else
  return globeHorizon_isOccluded(anchorCommon);
#endif
}
`,
    modules: [...modules, globeHorizonModuleWGSL]
  };
}

/** Applies `patches` to a shader source, throwing if one does not match: deck.gl changed it. */
export function patchIconShader(source: string, patches: [RegExp, string][]): string {
  return patches.reduce((patched, [pattern, replacement]) => {
    if (!pattern.test(patched)) {
      throw new Error(`LabelIconLayer: the IconLayer shader no longer matches ${pattern}`);
    }
    return patched.replace(pattern, replacement);
  }, source);
}

/** Adds `isNearest` to the uniform block of deck.gl's `IconLayer`. Other modules stay the same. */
function withNearestUniform(module: ShaderModule): ShaderModule {
  if (module.name !== 'icon') {
    return module;
  }
  return {
    ...module,
    vs: patchIconShader(module.vs!, ICON_SAMPLING_PATCHES.uniforms),
    fs: patchIconShader(module.fs!, ICON_SAMPLING_PATCHES.uniforms),
    uniformTypes: {...module.uniformTypes, isNearest: 'f32'}
  };
}

/** Props of {@link LabelIconLayer}. */
export type LabelIconLayerProps<DataT = unknown> = IconLayerProps<DataT> & {
  /**
   * The pixel ratio of the screen on which a pixel of the images is as large as a pixel of the
   * screen. On such a screen, the icons take the nearest pixel of their image, and are as sharp as
   * it, while the map does not zoom or turn and has no pitch, and `symbolSize`, if there is one,
   * draws them at a size of 1. The default, 0, is for icons that are drawn at another size or turned.
   */
  imagePixelRatio?: number;
};

const labelIconDefaultProps: DefaultProps<LabelIconLayerProps> = {
  imagePixelRatio: {type: 'number', value: 0, min: 0},
  // Leaves out only transparent pixels, so that a pointer does not pick them. deck.gl's default,
  // 0.05, also leaves out the faint pixels of an image.
  alphaCutoff: {type: 'number', value: 1 / 512, min: 0, max: 1}
};

/**
 * The icons of labels: an `IconLayer` that reads images as MapLibre GL JS does (see
 * `iconSamplingModule`). WebGL and WebGPU.
 */
export class LabelIconLayer<DataT = unknown, ExtraProps extends {} = {}> extends IconLayer<
  DataT,
  Required<Pick<LabelIconLayerProps<DataT>, 'imagePixelRatio'>> & ExtraProps
> {
  static layerName = 'LabelIconLayer';
  static defaultProps: DefaultProps = labelIconDefaultProps;

  getShaders() {
    const shaders = withWorldCopies(super.getShaders());
    const modules = [...shaders.modules.map(withNearestUniform), iconSamplingModule];
    if (this.context.device.type !== 'webgpu') {
      return {
        ...shaders,
        vs: withSymbolPaint(this, patchIconShader(shaders.vs, ICON_SAMPLING_PATCHES.vs)),
        fs: patchIconShader(shaders.fs, ICON_SAMPLING_PATCHES.fs),
        modules
      };
    }
    const labelShaders = withGlobeHorizonWGSL({...shaders, modules}, this);
    let source = patchIconShader(labelShaders.source, ICON_SAMPLING_PATCHES.wgsl);
    if (this.props.extensions.some(extension => extension instanceof SdfIconExtension)) {
      source = patchIconShader(source, getSdfIconWGSLPatches(this));
    }
    return {...labelShaders, source: withSymbolPaint(this, source)};
  }

  draw(options: LayerDrawOptions): void {
    const {imagePixelRatio, symbolSize, filterEnabled, filterSoftRange, filterTransformSize} = this
      .props as LabelIconLayer['props'] &
      SymbolPerspectiveExtensionProps &
      Partial<DataFilterExtensionProps>;
    const devicePixelRatio = options.shaderModuleProps?.project?.devicePixelRatio ?? 1;
    // Each frame counts, also one that does not use the result.
    const viewMotion = getViewMotion(this.context);
    if (isSymbolDrawHidden(this, options)) {
      return;
    }
    const isNearest =
      (viewMotion === 'none' || viewMotion === 'pan') &&
      isDrawnPixelByPixel(imagePixelRatio, devicePixelRatio, this.context.viewport) &&
      (!symbolSize || symbolSize.getLayerSize(getStyleZoom(this.context.viewport)) === 1) &&
      // deck.gl's `DataFilterExtension` makes icons smaller in the soft part of its range.
      !(filterEnabled && filterSoftRange && filterTransformSize);
    this.setShaderModuleProps({icon: {isNearest: isNearest ? 1 : 0}});
    super.draw(options);
  }
}

export class LabelBackgroundLayer extends TextBackgroundLayer {
  static layerName = 'LabelBackgroundLayer';

  getShaders() {
    const shaders = withWorldCopies(super.getShaders());
    return this.context.device.type === 'webgpu' ? withGlobeHorizonWGSL(shaders, this) : shaders;
  }
}
