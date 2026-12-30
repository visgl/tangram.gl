// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {ShaderPlugin} from '@luma.gl/shaders';

/** The shaders of a WebGPU layer, as `getShaders` of deck.gl returns them. */
type WGSLShaders = {
  source?: string;
  defines?: Record<string, unknown>;
  plugins?: ShaderPlugin[];
};

type InterStageVariable = {type: string; interpolation?: 'smooth' | 'flat'};

/** The number of components of the types that can share a location. */
const TYPE_SIZES: Record<string, number> = {f32: 1, 'vec2<f32>': 2, 'vec3<f32>': 3, 'vec4<f32>': 4};
const LOCATION_SIZE = 4;

/** Before the code of all plugins, but after the code that luma.gl adds for the packed variables. */
const FIRST = Number.MIN_SAFE_INTEGER + 1;
const LAST = Number.MAX_SAFE_INTEGER;

/** The struct that passes the variables of deck.gl's path shader between the stages. */
const VARYINGS_STRUCT = /struct Varyings \{[^}]*\}/g;
const CONDITIONAL_MEMBERS = /#ifdef (\w+)\n([^#]*)#endif/g;
const VARYINGS_MEMBER = /@location\(\d+\)\s*(@interpolate\(flat\))?\s*(\w+)\s*:\s*([\w<>]+)/g;
/** The other places where the path shader uses the struct as the interface of a stage, one of each. */
const VERTEX_RESULT = /(@vertex\s+fn \w+\([^)]*\) -> )Varyings\b/g;
const VERTEX_RETURN = /\breturn varyings;/g;
const FRAGMENT_PARAMETER = /(@fragment\s+fn \w+\()varyings: Varyings\)/g;
/** An early return of a plugin, which needs the struct as the interface of the vertex stage. */
const EARLY_RETURN = /\breturn\s+Varyings\b/;

/**
 * Puts the inter-stage variables of the WGSL shader of a `PathLayer`, and of its plugins, together in
 * as few locations as possible.
 *
 * WebGPU guarantees 16 locations, and each variable takes one, also a single number. The path shader
 * of deck.gl takes 7 or 8. The properties of a line, the edges of its tile, and a mask, a terrain and
 * the shadows of the application can need more than the others. The pipeline is then not valid.
 *
 * The code of the shader and of the plugins stays the same. The variables of the plugins become module
 * variables, and the struct `Varyings` of the path shader a local variable of each stage. The vertex
 * stage copies their values to vectors of four components at its end, and the fragment stage reads
 * them at its start. The copy is a function, so that a plugin can use the name of a variable for a
 * local one.
 *
 * A path shader of another form keeps its own locations. The plugins must then set their variables in
 * or before the hook `DECKGL_FILTER_GL_POSITION`, the last one of a deck.gl layer, and must not return
 * from it.
 */
export function packInterStageVariables<T extends WGSLShaders>(shaders: T): T {
  const {source = '', plugins = []} = shaders;
  const defines = Object.assign({}, ...plugins.map(plugin => plugin.defines), shaders.defines);
  const packedSource = plugins.some(returnsVaryings) ? null : getPackedSource(source);
  const pathVariables = packedSource ? getPathVariables(source, defines) : null;
  const packed = new Map<string, InterStageVariable>();
  for (const {interStageVariables = {}} of plugins) {
    for (const [name, variable] of Object.entries(interStageVariables)) {
      if (TYPE_SIZES[variable.type]) {
        packed.set(name, variable);
      }
    }
  }
  const values = [
    ...(pathVariables ?? []).map(([name, variable]) => [`varyings.${name}`, variable] as const),
    ...packed
  ];
  const interStageVariables: ShaderPlugin['interStageVariables'] = {};
  const writes: string[] = [];
  const reads: string[] = [];
  for (const interpolation of ['smooth', 'flat'] as const) {
    const components = values
      .filter(([, variable]) => (variable.interpolation ?? 'smooth') === interpolation)
      .flatMap(([name, {type}]) =>
        type === 'f32' ? [name] : [...'xyzw'].slice(0, TYPE_SIZES[type]).map(component => `${name}.${component}`)
      );
    for (let first = 0; first < components.length; first += LOCATION_SIZE) {
      const location = `packedVariables_${interpolation}${first / LOCATION_SIZE}`;
      const group = components.slice(first, first + LOCATION_SIZE);
      const padding = Array(LOCATION_SIZE - group.length).fill('0.0');
      interStageVariables[location] = {type: 'vec4<f32>', interpolation};
      writes.push(`${location} = vec4<f32>(${[...group, ...padding].join(', ')});`);
      reads.push(...group.map((value, index) => `${value} = ${location}[${index}];`));
    }
  }
  if (writes.length >= values.length) {
    return shaders;
  }

  const packedPlugin: ShaderPlugin = {
    name: 'packedVariables',
    interStageVariables,
    injections: [
      {
        stage: 'vertex',
        target: '#decl',
        // Both stages share one module scope.
        wgsl: [
          ...[...packed].map(([name, {type}]) => `var<private> ${name}: ${type};`),
          `fn packedVariables_set(${pathVariables ? 'varyings: Varyings' : ''}) {`,
          ...writes.map(write => `  ${write}`),
          '}'
        ].join('\n')
      },
      ...(pathVariables
        ? []
        : [
            {
              stage: 'vertex' as const,
              target: 'DECKGL_FILTER_GL_POSITION',
              order: LAST,
              wgsl: 'packedVariables_set();'
            }
          ]),
      {
        stage: 'fragment',
        target: '#main-start',
        order: FIRST,
        wgsl: [
          ...(pathVariables
            ? ['var varyings: Varyings;', 'varyings.position = packedVaryings.position;']
            : []),
          ...reads
        ].join('\n')
      }
    ]
  };
  return {
    ...shaders,
    ...(pathVariables && {source: packedSource!}),
    plugins: [
      ...plugins.map(plugin => ({
        ...plugin,
        interStageVariables: Object.fromEntries(
          Object.entries(plugin.interStageVariables ?? {}).filter(([name]) => !packed.has(name))
        )
      })),
      packedPlugin
    ]
  };
}

function returnsVaryings({injections = []}: ShaderPlugin): boolean {
  const code = Array.isArray(injections) ? injections.map(({wgsl}) => wgsl) : Object.values(injections);
  return code.some(value => value && EARLY_RETURN.test(value));
}

/** The sources of `getPackedSource`. All layers of a map have the same source, a constant of deck.gl. */
const packedSources = new Map<string, string | null>();

/**
 * The path shader with stages that have no variables: luma.gl adds the packed ones. It is null for a
 * source that does not have the form of deck.gl's path shader.
 */
function getPackedSource(source: string): string | null {
  let packedSource = packedSources.get(source);
  if (packedSource === undefined) {
    const parts = [VARYINGS_STRUCT, VERTEX_RESULT, VERTEX_RETURN, FRAGMENT_PARAMETER];
    packedSource = parts.some(part => source.match(part)?.length !== 1) ? null : source
      .replace(
        VARYINGS_STRUCT,
        struct => `struct PackedVaryings {\n  @builtin(position) position: vec4<f32>,\n}\n\n${struct}`
      )
      .replace(VERTEX_RESULT, '$1PackedVaryings')
      .replace(
        VERTEX_RETURN,
        'packedVariables_set(varyings);\n  return PackedVaryings(varyings.position);'
      )
      .replace(FRAGMENT_PARAMETER, '$1packedVaryings: PackedVaryings)');
    packedSources.set(source, packedSource);
  }
  return packedSource;
}

/** The variables of deck.gl's path shader, or null if one of them cannot share a vector. */
function getPathVariables(
  source: string,
  defines: Record<string, unknown>
): [name: string, variable: InterStageVariable][] | null {
  const [struct] = source.match(VARYINGS_STRUCT)!;
  const members = struct.replace(CONDITIONAL_MEMBERS, (_, name, code) => (defines[name] ? code : ''));
  const variables = [...members.matchAll(VARYINGS_MEMBER)].map(
    ([, flat, name, type]): [string, InterStageVariable] => [
      name,
      {type, interpolation: flat ? 'flat' : 'smooth'}
    ]
  );
  const locations = members.match(/@location/g) ?? [];
  const canPack = !members.includes('#') && variables.length === locations.length &&
    variables.every(([, {type}]) => TYPE_SIZES[type]);
  return canPack ? variables : null;
}
