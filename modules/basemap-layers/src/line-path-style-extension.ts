// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {Layer, LayerContext} from '@deck.gl/core';
import {PathStyleExtension} from '@deck.gl/extensions';
import type {PathStyleExtensionProps} from '@deck.gl/extensions';
import type {ShaderPlugin} from '@luma.gl/shaders';

/**
 * An attribute of `PathStyleExtension` that also carries other values of its path.
 *
 * WebGL2 and WebGPU guarantee 16 vertex attributes, and a `PathLayer` with an offset, dashes and a
 * gradient uses all of them. The value of another line property then takes a component of the offset.
 */
export type PackedPathAttribute = {
  /**
   * The attribute's name in `PathStyleExtension`. In the shader it is a global variable. The
   * extension that packs the attribute sets it from the values, before `PathStyleExtension` reads it.
   */
  name: 'instanceOffsets';
  /** The shader input that holds all the values. */
  input: string;
  /** The number of values. */
  size: 3 | 4;
  /** The accessor of the values. */
  accessor: string;
};

/**
 * `PathStyleExtension` for lines that need more values per path than there are vertex attributes:
 * some of its attributes carry them (see `PackedPathAttribute`).
 */
export class LinePathStyleExtension extends PathStyleExtension {
  static extensionName = 'LinePathStyleExtension';

  /** The attributes that carry other values too. */
  getPackedAttributes(): PackedPathAttribute[] {
    return [];
  }

  /** Add the packed attributes first: `PathStyleExtension` adds only those that it does not find. */
  initializeState(this: Layer<PathStyleExtensionProps>, context: LayerContext, extension: this) {
    const attributeManager = isPathLayer(this) ? this.getAttributeManager() : null;
    for (const {name, input, size, accessor} of extension.getPackedAttributes()) {
      attributeManager?.addInstanced({
        [name]: {size, accessor, shaderAttributes: {[input]: {}}}
      });
    }
    super.initializeState.call(this, context, extension);
  }

  /** Give the shader of `PathStyleExtension` variables in place of its attributes. */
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
          ? [...plugins, ...packed.map(createVariablePluginWGSL)]
          : plugins
    };
  }
}

/** Whether a layer has a `PathLayer`'s paths. */
export function isPathLayer(layer: Layer): boolean {
  return 'pathTesselator' in (layer.state || {});
}

/** Declares a packed input and a variable in place of the attribute of `PathStyleExtension`. */
function replaceVertexInput(
  plugin: ShaderPlugin,
  {name, input, size}: PackedPathAttribute
): ShaderPlugin {
  const {[name]: _replaced, ...vertexInputs} = plugin.vertexInputs ?? {};
  return {
    ...plugin,
    vertexInputs: {...vertexInputs, [input]: `vec${size}<f32>`},
    module: {
      ...plugin.module,
      name: plugin.name,
      vs: `${plugin.module?.vs ?? ''}\nfloat ${name};\n`
    }
  };
}

/** The attribute of `PathStyleExtension` as a variable, for WebGPU. */
function createVariablePluginWGSL({name, input}: PackedPathAttribute): ShaderPlugin {
  return {
    name: `${input}Values`,
    injections: {'wgsl:vs:#decl': `var<private> ${name}: f32;`}
  };
}
