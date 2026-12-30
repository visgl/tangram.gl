// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {Layer, LayerContext, LayerExtension, UpdateParameters} from '@deck.gl/core';
import {PathStyleExtension} from '@deck.gl/extensions';
import type {PathStyleExtensionOptions, PathStyleExtensionProps} from '@deck.gl/extensions';
import type {ShaderPlugin} from '@luma.gl/shaders';
import {
  createSegmentAttributeUpdate,
  getAccessorValue,
  getSegmentProgress,
  updateSharedConstants
} from './line-metrics';

/**
 * An attribute of `PathStyleExtension` that also carries other values of its path.
 *
 * WebGL2 and WebGPU guarantee 16 vertex attributes, and a `PathLayer` with dashes and offsets uses
 * all of them. The value of another line property then takes a component of one of these.
 */
export type PackedPathAttribute = {
  /** The attribute's name in `PathStyleExtension`. */
  name: 'instanceDashArrays' | 'instanceOffsets';
  /** The shader input that holds all the values. */
  input: string;
  /** The components of `input` that hold the value of `PathStyleExtension`. */
  components: 'x' | 'xy';
  /** The number of values. */
  size: 3 | 4;
  /** The accessors of the values, and how to fill the attribute from more than one. */
  accessor: string | string[];
  update?: ReturnType<typeof createSegmentAttributeUpdate>;
};

/** The options of `LinePathStyleExtension`. */
export type LinePathStyleExtensionOptions = PathStyleExtensionOptions & {
  /**
   * Whether the dashes also carry the `line-progress` at the start and end of each segment.
   * `LineGradientExtension` then reads it there, and takes no vertex attribute.
   */
  lineProgress?: boolean;
};

const DASHES_WITH_LINE_PROGRESS: PackedPathAttribute = {
  name: 'instanceDashArrays',
  input: 'instanceDashArrayAndProgress',
  components: 'xy',
  size: 4,
  accessor: ['getPath', 'getDashArray', 'getLineClip'],
  update: createSegmentAttributeUpdate(
    (distances, row) => [
      ...getAccessorValue(row.props.getDashArray, row),
      ...getSegmentProgress(distances, row)
    ],
    {isMercator: true}
  )
};

/**
 * `PathStyleExtension` for lines that need more values per path than there are vertex attributes:
 * some of its attributes carry them (see `PackedPathAttribute`).
 */
export class LinePathStyleExtension extends PathStyleExtension {
  static extensionName = 'LinePathStyleExtension';
  static defaultProps = {
    ...PathStyleExtension.defaultProps,
    getLineClip: {type: 'accessor', value: [0, 1]}
  };

  constructor({lineProgress = false, ...options}: LinePathStyleExtensionOptions = {}) {
    super(options);
    // deck.gl compares the options to find whether a layer needs another shader.
    Object.assign(this.opts, {lineProgress});
  }

  /** The attributes that carry other values too. */
  getPackedAttributes(): PackedPathAttribute[] {
    return hasLineProgress(this) ? [DASHES_WITH_LINE_PROGRESS] : [];
  }

  /** Add the packed attributes first: `PathStyleExtension` adds only those that it does not find. */
  initializeState(this: Layer<PathStyleExtensionProps>, context: LayerContext, extension: this) {
    const attributeManager = isPathLayer(this) ? this.getAttributeManager() : null;
    for (const {name, input, size, accessor, update} of extension.getPackedAttributes()) {
      attributeManager?.addInstanced({
        [name]: {size, accessor, ...(update ? {update} : {}), shaderAttributes: {[input]: {}}}
      });
    }
    super.initializeState.call(this, context, extension);
  }

  /** Fill the packed attributes again for another constant. */
  updateState(
    this: Layer<PathStyleExtensionProps>,
    params: UpdateParameters<Layer<PathStyleExtensionProps>>,
    extension: this
  ) {
    super.updateState.call(this, params, extension);
    if (isPathLayer(this)) {
      const accessors = extension.getPackedAttributes().flatMap(({accessor}) => accessor);
      updateSharedConstants(this, params, accessors);
    }
  }

  /** Let the shader of `PathStyleExtension` read its values from the packed inputs. */
  getShaders(this: Layer<PathStyleExtensionProps>, extension: this) {
    const shaders = super.getShaders.call(this, extension);
    const packed = isPathLayer(this) ? extension.getPackedAttributes() : [];
    if (packed.length === 0) {
      return shaders;
    }
    const plugins = (shaders.plugins as ShaderPlugin[]).map(plugin =>
      packed.reduce(replaceVertexInput, plugin)
    );
    return {
      ...shaders,
      plugins:
        this.context.device.type === 'webgpu'
          ? [...plugins, ...packed.map(createUnpackPluginWGSL)]
          : plugins
    };
  }
}

/** Whether a layer has a `PathLayer`'s paths. */
export function isPathLayer(layer: Layer): boolean {
  return 'pathTesselator' in (layer.state || {});
}

function hasLineProgress(extension: LayerExtension): boolean {
  return Boolean((extension.opts as LinePathStyleExtensionOptions | undefined)?.lineProgress);
}

/** Whether the dashes of a layer carry the `line-progress` of each segment. */
export function hasDashedLineProgress(layer: Layer): boolean {
  return (layer.props?.extensions ?? []).some(hasLineProgress);
}

/**
 * Whether the offset of a layer carries the gap edge and the blur of each path, as that of
 * `GapCapOffsetExtension`. The offset of a `PathStyleExtension` of the application does not.
 */
export function hasPackedOffset(layer: Layer): boolean {
  return (layer.props?.extensions ?? []).some(
    extension =>
      extension instanceof LinePathStyleExtension &&
      extension.getPackedAttributes().some(({name}) => name === 'instanceOffsets')
  );
}

/** Declares a packed input in place of the attribute of `PathStyleExtension`. */
function replaceVertexInput(
  plugin: ShaderPlugin,
  {name, input, size, components}: PackedPathAttribute
): ShaderPlugin {
  const {[name]: _replaced, ...vertexInputs} = plugin.vertexInputs ?? {};
  return {
    ...plugin,
    vertexInputs: {...vertexInputs, [input]: `vec${size}<f32>`},
    module: {
      ...plugin.module,
      name: plugin.name,
      vs: `${plugin.module?.vs ?? ''}\n#define ${name} ${input}.${components}\n`
    }
  };
}

/** The attribute of `PathStyleExtension` as a variable: WGSL has no macros. */
function createUnpackPluginWGSL({name, input, components}: PackedPathAttribute): ShaderPlugin {
  return {
    name: `${input}Values`,
    injections: {
      'wgsl:vs:#decl': `var<private> ${name}: ${components === 'x' ? 'f32' : 'vec2<f32>'};`,
      'wgsl:vs:#main-start': `${name} = ${input}.${components};`
    }
  };
}
