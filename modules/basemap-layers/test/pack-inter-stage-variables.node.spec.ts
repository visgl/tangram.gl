// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {resolveShaderPlugins} from '@luma.gl/shaders';
import type {ShaderPlugin} from '@luma.gl/shaders';
import {describe, expect, test} from 'vitest';
import {packInterStageVariables} from '../src/pack-inter-stage-variables';

const POSITION: ShaderPlugin = {
  name: 'position',
  vertexInputs: {instanceSide: 'f32'},
  interStageVariables: {side: {type: 'f32'}, position: {type: 'vec3<f32>'}},
  injections: {'wgsl:vs:DECKGL_FILTER_GL_POSITION': 'side = instanceSide;', 'wgsl:fs:#main-start': 'use(side);'}
};
const FRAME: ShaderPlugin = {
  name: 'frame',
  interStageVariables: {
    frame: {type: 'vec2<f32>', interpolation: 'flat'},
    opacity: {type: 'f32', interpolation: 'flat'},
    size: {type: 'vec2<f32>'},
    row: {type: 'u32'}
  }
};

/** The variables of the plugins, and the code at a target in the order in which it runs. */
function resolve(plugins: ShaderPlugin[]) {
  const {interStageVariables, vertexInputs, injections} = resolveShaderPlugins(plugins, 'wgsl');
  const getCode = (target: string) =>
    [...(injections[target] ?? [])].sort((a, b) => a.order - b.order).map(({injection}) => injection);
  return {interStageVariables, vertexInputs, getCode};
}

const pack = (plugins: ShaderPlugin[]) => packInterStageVariables({plugins}).plugins;

describe('the variables of plugins', () => {
  test('go together in vectors', () => {
    const {interStageVariables, vertexInputs, getCode} = resolve(pack([POSITION, FRAME]));
    expect(interStageVariables).toEqual({
      // An integer can not be in a vector of numbers.
      row: {type: 'u32', interpolation: 'flat'},
      packedVariables_smooth0: {type: 'vec4<f32>', interpolation: 'smooth'},
      packedVariables_smooth1: {type: 'vec4<f32>', interpolation: 'smooth'},
      packedVariables_flat0: {type: 'vec4<f32>', interpolation: 'flat'}
    });
    expect(vertexInputs).toEqual({instanceSide: 'f32'});
    expect(getCode('vs:#decl').join('\n').split('\n').slice(0, 5)).toEqual([
      'var<private> side: f32;',
      'var<private> position: vec3<f32>;',
      'var<private> frame: vec2<f32>;',
      'var<private> opacity: f32;',
      'var<private> size: vec2<f32>;'
    ]);
  });

  test('are copied after the plugins set them and before the plugins read them', () => {
    const {getCode} = resolve(pack([POSITION, FRAME]));
    expect(getCode('vs:DECKGL_FILTER_GL_POSITION')).toEqual([
      'side = instanceSide;',
      // Not the copy itself: a plugin can declare a variable with the same name in this hook.
      'packedVariables_set();'
    ]);
    expect(getCode('vs:#decl').join('\n').split('\n').slice(5)).toEqual([
      'fn packedVariables_set() {',
      '  packedVariables_smooth0 = vec4<f32>(side, position.x, position.y, position.z);',
      '  packedVariables_smooth1 = vec4<f32>(size.x, size.y, 0.0, 0.0);',
      '  packedVariables_flat0 = vec4<f32>(frame.x, frame.y, opacity, 0.0);',
      '}'
    ]);
    // Also before a plugin that comes before the others.
    const early: ShaderPlugin = {
      name: 'early',
      injections: [{stage: 'fragment', target: '#main-start', wgsl: 'early(side);', order: -1e9}]
    };
    const [restore, first, use] = resolve(pack([POSITION, FRAME, early])).getCode('fs:#main-start');
    expect(first).toBe('early(side);');
    expect(restore.split('\n').slice(0, 5)).toEqual([
      'side = packedVariables_smooth0[0];',
      'position.x = packedVariables_smooth0[1];',
      'position.y = packedVariables_smooth0[2];',
      'position.z = packedVariables_smooth0[3];',
      'size.x = packedVariables_smooth1[0];'
    ]);
    expect(use).toBe('use(side);');
  });

  test('of the same name go together once', () => {
    const plugins = pack([POSITION, {...POSITION, name: 'copy'}]);
    expect(Object.keys(resolve(plugins).interStageVariables)).toEqual(['packedVariables_smooth0']);
  });

  test('stay as they are when they need as many locations together', () => {
    const plugins = [{name: 'a', interStageVariables: {a: {type: 'vec4<f32>'}}}, {name: 'b'}] as ShaderPlugin[];
    const shaders = {source: '', plugins};
    expect(packInterStageVariables(shaders)).toBe(shaders);
    expect(pack([])).toEqual([]);
  });
});

describe('the variables of the path shader', () => {
  /** The parts of the path shader of deck.gl that `packInterStageVariables` reads. */
  const SOURCE = `
struct Varyings {
  @location(10) @interpolate(flat) pickingColor: vec3<f32>,
  @builtin(position) position: vec4<f32>,
  @location(0) offset: vec2<f32>,
#ifdef DASH_ENABLED
  // [position along the segment, its length]
  @location(8) dash: vec2<f32>,
#endif
};

@vertex
fn vertexMain(attributes: Attributes) -> Varyings {
  var varyings: Varyings;
  return varyings;
}

@fragment
fn fragmentMain(varyings: Varyings) -> @location(0) vec4<f32> {
  return vec4<f32>(varyings.offset, 0.0, 1.0);
}
`;

  test('share the vectors of the plugins, and stay in a local struct', () => {
    const {source, plugins} = packInterStageVariables({source: SOURCE, plugins: [POSITION, FRAME]});
    const {interStageVariables, getCode} = resolve(plugins);
    expect(Object.keys(interStageVariables).sort()).toEqual([
      'packedVariables_flat0', 'packedVariables_flat1', 'packedVariables_smooth0', 'packedVariables_smooth1', 'row'
    ]);
    expect(source).toContain('struct PackedVaryings {\n  @builtin(position) position: vec4<f32>,\n}');
    expect(source).toContain('fn vertexMain(attributes: Attributes) -> PackedVaryings {');
    // At the end of the stage, and so after each hook.
    expect(source).toContain(
      'packedVariables_set(varyings);\n  return PackedVaryings(varyings.position);'
    );
    expect(getCode('vs:DECKGL_FILTER_GL_POSITION')).toEqual(['side = instanceSide;']);
    expect(getCode('vs:#decl').join('\n')).toContain(`\
fn packedVariables_set(varyings: Varyings) {
  packedVariables_smooth0 = vec4<f32>(varyings.offset.x, varyings.offset.y, side, position.x);
  packedVariables_smooth1 = vec4<f32>(position.y, position.z, size.x, size.y);
  packedVariables_flat0 = vec4<f32>(varyings.pickingColor.x, varyings.pickingColor.y, varyings.pickingColor.z, frame.x);
  packedVariables_flat1 = vec4<f32>(frame.y, opacity, 0.0, 0.0);
}`);
    expect(source).toContain('fn fragmentMain(packedVaryings: PackedVaryings) -> @location(0)');
    // Before the code of the plugins, which can read the struct.
    const [restore, use] = getCode('fs:#main-start');
    expect(restore.split('\n').slice(0, 4)).toEqual([
      'var varyings: Varyings;',
      'varyings.position = packedVaryings.position;',
      'varyings.offset.x = packedVariables_smooth0[0];',
      'varyings.offset.y = packedVariables_smooth0[1];'
    ]);
    expect(use).toBe('use(side);');
  });

  test('are those that the defines of the shader and of its plugins leave', () => {
    const getSetter = (defines: ShaderPlugin['defines'], plugin?: ShaderPlugin) => {
      const plugins = [POSITION, ...(plugin ? [plugin] : [])];
      return resolve(packInterStageVariables({source: SOURCE, plugins, defines}).plugins).getCode('vs:#decl')[0];
    };
    const plain = 'vec4<f32>(varyings.offset.x, varyings.offset.y, side, position.x)';
    const dashed = 'vec4<f32>(varyings.offset.x, varyings.offset.y, varyings.dash.x, varyings.dash.y)';
    expect(getSetter({})).toContain(plain);
    expect(getSetter({DASH_ENABLED: true})).toContain(dashed);
    const plugin: ShaderPlugin = {name: 'dash', defines: {DASH_ENABLED: true}};
    expect(getSetter({}, plugin)).toContain(dashed);
    // As in luma.gl, the defines of the shader replace those of the plugins.
    expect(getSetter({DASH_ENABLED: false}, plugin)).toContain(plain);
  });

  test('keep their locations when a plugin returns from the vertex stage', () => {
    const plugin: ShaderPlugin = {
      name: 'cull',
      injections: {'wgsl:vs:#main-start': 'if (attributes.size == 0.0) { return Varyings(); }'}
    };
    const {source, plugins} = packInterStageVariables({source: SOURCE, plugins: [POSITION, FRAME, plugin]});
    expect(source).toBe(SOURCE);
    expect(plugins).toEqual(pack([POSITION, FRAME, plugin]));
  });

  test.each([
    ['a vertex stage with another result', '-> Varyings', '-> Output'],
    ['another return', 'return varyings;', 'return finish(varyings);'],
    ['two returns', 'return varyings;', 'if (isHidden) { return varyings; }\n  return varyings;'],
    ['another fragment input', 'fn fragmentMain(varyings: Varyings)', 'fn fragmentMain(input: Varyings)'],
    ['another condition', '#ifdef DASH_ENABLED', '#ifndef DASH_ENABLED'],
    ['a type that is not of floats', '@location(0) offset: vec2<f32>', '@location(0) offset: vec2<i32>'],
    ['another interpolation', '@interpolate(flat)', '@interpolate(flat, either)']
  ])('keep their locations in a shader with %s', (_name, before, after) => {
    const source = SOURCE.replace(before, after);
    expect(source).not.toBe(SOURCE);
    const shaders = packInterStageVariables({source, plugins: [POSITION, FRAME]});
    expect(shaders.source).toBe(source);
    expect(shaders.plugins).toEqual(pack([POSITION, FRAME]));
  });
});
