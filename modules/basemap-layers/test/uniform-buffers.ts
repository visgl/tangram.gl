// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {DirectionalLight, LightingEffect, type EffectContext} from '@deck.gl/core';
import {_TerrainExtension as TerrainExtension} from '@deck.gl/extensions';
import type {ShaderLayout} from '@luma.gl/core';
import {NullDevice} from '@luma.gl/core/test-utils';
import type {ShaderPlugin} from '@luma.gl/shaders';
import {expect} from 'vitest';
import {FRAGMENT_STAGE, VERTEX_STAGE} from '../src/shader-stages';

// A terrain, the shadows of a light and a mask add uniform blocks to each layer. With more blocks than
// a shader stage permits, the pipeline is not valid, and WebGPU draws nothing of the frame.

/** The uniform buffers that each WebGPU device supports in a stage, `maxUniformBuffersPerShaderStage`. */
const MAX_UNIFORM_BUFFERS = 12;

/** The plugin that a terrain adds to each layer of a deck. */
export function getTerrainPlugin(): ShaderPlugin {
  return (new TerrainExtension().getShaders as () => {plugins: ShaderPlugin[]})().plugins[0];
}

/** The plugins that the shadows of a light add to each layer of a deck. */
export function getShadowPlugins(): ShaderPlugin[] {
  const plugins: ShaderPlugin[] = [];
  const light = new DirectionalLight({direction: [0, 0, -1], castShadows: true});
  new LightingEffect({light}).setup({
    // The shadow renderer accepts only a WebGPU or a WebGL device.
    device: Object.create(new NullDevice({}), {type: {value: 'webgpu'}}),
    deck: {_addDefaultShaderPlugin: (plugin: ShaderPlugin) => plugins.push(plugin)}
  } as unknown as EffectContext);
  return plugins;
}

/** The uniform blocks that a stage of a WGSL shader reads, in its entry point or in a function. */
function getReadBlocks(source: string, stage: 'vertex' | 'fragment'): string[] {
  const declarations = source.replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, '');
  const blocks = [...declarations.matchAll(/var<uniform>\s+(\w+)/g)].map(([, name]) => name);
  const code = declarations.replace(/struct\s+\w+\s*\{[^}]*\}|.*var<uniform>.*/g, '');
  const functions = new Map(
    code
      .split(/\bfn\s+/)
      .slice(1)
      .map(text => [/^\w+/.exec(text)![0], text])
  );
  const names = new Set([new RegExp(`@${stage}\\s+fn\\s+(\\w+)`).exec(code)![1]]);
  // The loop also visits the names that it adds.
  for (const name of names) {
    for (const word of functions.get(name)?.match(/(?<![.\w])[a-zA-Z_]\w*/g) ?? []) {
      if (functions.has(word) || blocks.includes(word)) {
        names.add(word);
      }
    }
  }
  return blocks.filter(block => names.has(block));
}

/**
 * Checks the uniform blocks of a WebGPU model, which must include `expectedBlocks`: each shader stage
 * has at most as many as WebGPU permits, and has all blocks that its shader reads.
 */
export function expectUniformBuffersInLimit(
  {id, source, props}: {id: string; source: string; props: {shaderLayout: ShaderLayout}},
  expectedBlocks: string[]
): void {
  const buffers = props.shaderLayout.bindings.filter(({type}) => type === 'uniform');
  const blocks = buffers.map(({name}) => name);
  expect(blocks, id).toEqual(expect.arrayContaining(expectedBlocks));
  for (const [stage, bit] of [['vertex', VERTEX_STAGE], ['fragment', FRAGMENT_STAGE]] as const) {
    // luma.gl gives a block without a stage to both stages.
    const names = buffers.filter(({visibility = bit}) => visibility & bit).map(({name}) => name);
    expect(names.length, `${stage} stage of ${id}: ${names}`).toBeLessThanOrEqual(MAX_UNIFORM_BUFFERS);
    expect(names, `${stage} stage of ${id}`).toEqual(
      expect.arrayContaining(getReadBlocks(source, stage))
    );
  }
}
