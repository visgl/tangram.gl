// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {
  DirectionalLight,
  FirstPersonViewport,
  LightingEffect,
  OrthographicViewport,
  WebMercatorViewport,
  _GlobeViewport as GlobeViewport,
  getShaderAssembler
} from '@deck.gl/core';
import {_TerrainExtension as TerrainExtension} from '@deck.gl/extensions';
import {SimpleMeshLayer} from '@deck.gl/mesh-layers';
import {resolveShaderPlugins} from '@luma.gl/shaders';
import {NullDevice} from '@luma.gl/core/test-utils';
import {describe, expect, test} from 'vitest';
import {getFogDistances} from '../src/map-horizon';
import {getTerrainFogUniforms, TerrainFogExtension} from '../src/terrain-fog-extension';

const VIEW = {width: 400, height: 300, longitude: 0, latitude: 0, zoom: 6};
const SKY = {'fog-color': '#ff0000', 'horizon-color': '#0000ff80', 'fog-ground-blend': 0.25};

describe('getFogDistances', () => {
  // `_nearZ` of the fog matrix and `farZ`, over `cameraToCenterDistance`, of the camera
  // of MapLibre GL JS 6.23 with the same camera.
  test.each([
    ['pitch 62', {pitch: 62}, 1, 2.707113056986166],
    ['pitch 75', {pitch: 75}, 1, 6.733333333333371],
    ['pitch 85', {pitch: 85}, 1, 6.706489968692384],
    ['close to the ground', {pitch: 80, latitude: 45, zoom: 19}, 1, 81.71733109623611],
    [
      'above the sea level',
      {pitch: 75, latitude: 45, zoom: 12, position: [0, 0, 2000]},
      2.2722664790345717,
      15.299927625499533
    ],
    [
      'below the sea level',
      {pitch: 75, latitude: 45, zoom: 12, position: [0, 0, -400]},
      0.7455467041930857,
      6.733333333333371
    ],
    ['top padding', {pitch: 75, padding: {top: 100}}, 1, 32.91742917443237],
    ['bottom padding', {pitch: 75, padding: {bottom: 100, left: 40}}, 1, 1.7716593351774774]
  ])('%s: ends the fog at the far plane of MapLibre GL JS', (_name, props: any, near, far) => {
    const viewport = new WebMercatorViewport({
      ...VIEW,
      ...props,
      ...(props.padding && {padding: {top: 0, bottom: 0, left: 0, right: 0, ...props.padding}})
    });
    // deck.gl's camera is 1.5 view heights from the center of the view.
    const distances = getFogDistances(viewport).map(distance => distance / 1.5);
    expect(distances[0]).toBeCloseTo(near, 4);
    expect(distances[1] / far).toBeCloseTo(1, 4);
  });
});

// MapLibre GL JS puts its far plane before the center of the view for the largest of these paddings, and
// draws no map there.
test('the fog does not turn around for a large bottom padding', () => {
  const lengths = [0, 50, 100, 150, 200, 250, 299].map(bottom => {
    const padding = {top: 0, bottom, left: 0, right: 0};
    const [near, far] = getFogDistances(new WebMercatorViewport({...VIEW, pitch: 80, padding}));
    expect(near).toBeCloseTo(1.5, 6);
    return far - near;
  });
  expect(Math.min(...lengths)).toBeGreaterThan(0);
  expect([...lengths].sort((a, b) => b - a)).toEqual(lengths);
});

test('the fog has the same distances in each copy of the world of a repeated map', () => {
  const viewport = new WebMercatorViewport({
    ...VIEW,
    longitude: 179,
    pitch: 75,
    bearing: 90,
    repeat: true
  });
  const [first, ...copies] = viewport.subViewports!.map(getFogDistances);
  expect(copies.length).toBeGreaterThan(0);
  for (const distances of copies) {
    distances.forEach((distance, index) => expect(distance).toBeCloseTo(first[index], 6));
  }
});

describe('getTerrainFogUniforms', () => {
  test('fades in between a pitch of 60 and 70 degrees', () => {
    const opacities = [0, 60, 62.5, 65, 70, 85].map(
      pitch => getTerrainFogUniforms(new WebMercatorViewport({...VIEW, pitch}), SKY).opacity
    );
    expect(opacities).toEqual([0, 0, 0.25, 0.5, 1, 1]);
  });

  test('gives premultiplied colors in linear light, and the start of the fog', () => {
    const viewport = new WebMercatorViewport({...VIEW, pitch: 75});
    const {fogColor, horizonColor, range} = getTerrainFogUniforms(viewport, SKY);
    expect(fogColor).toEqual([1, 0, 0, 1]);
    const half = (128 / 255) ** 2.2;
    [0, 0, half, half].forEach((value, channel) => expect(horizonColor[channel]).toBeCloseTo(value, 6));
    const [near, scale, fogStart, horizonStart] = range;
    // Depth 0 at the center of the view, and 1 at the far plane.
    const far = getFogDistances(viewport)[1];
    expect(near).toBeCloseTo(1.5, 6);
    expect(scale * (1 - near / far)).toBeCloseTo(1, 6);
    expect(fogStart).toBe(0.25);
    // The default of the style specification.
    expect(horizonStart).toBe(0.8);
  });

  test('keeps the fog color up to the horizon with a `horizon-fog-blend` of 1', () => {
    const viewport = new WebMercatorViewport({...VIEW, pitch: 75});
    const {fogColor, horizonColor} = getTerrainFogUniforms(viewport, {...SKY, 'horizon-fog-blend': 1});
    expect(horizonColor).toEqual(fogColor);
  });

  test('evaluates the sky at the zoom of the view', () => {
    const sky = {'fog-ground-blend': ['interpolate', ['linear'], ['zoom'], 5, 0.2, 7, 0.4]};
    for (const [zoom, fogStart] of [[5, 0.2], [5.5, 0.25], [6, 0.3]]) {
      const viewport = new WebMercatorViewport({...VIEW, zoom, pitch: 75});
      expect(getTerrainFogUniforms(viewport, sky).range[2]).toBeCloseTo(fogStart, 6);
    }
  });

  test('computes the fog of a view once for each sky', () => {
    const viewport = new WebMercatorViewport({...VIEW, pitch: 75});
    const uniforms = getTerrainFogUniforms(viewport, SKY);
    expect(getTerrainFogUniforms(viewport, SKY)).toBe(uniforms);
    const other = getTerrainFogUniforms(viewport, {...SKY, 'fog-ground-blend': 0.5});
    expect(other.range[2]).toBe(0.5);
  });

  test('draws no fog in other views, nor for a fog that starts at the far plane', () => {
    const views = [
      new GlobeViewport({...VIEW, zoom: 6, pitch: 75} as any),
      new FirstPersonViewport({...VIEW, pitch: 75}),
      new OrthographicViewport({width: 400, height: 300}),
      new WebMercatorViewport({...VIEW, pitch: 75, orthographic: true})
    ];
    for (const viewport of views) {
      expect(getTerrainFogUniforms(viewport, SKY).opacity).toBe(0);
    }
    const map = new WebMercatorViewport({...VIEW, pitch: 75});
    expect(getTerrainFogUniforms(map, {...SKY, 'fog-ground-blend': 1}).opacity).toBe(0);
  });
});

/** The shader plugin that a `LightingEffect` with shadows adds to every layer. */
function getShadowPlugin(): unknown {
  const plugins: unknown[] = [];
  const deck = {
    _addDefaultShaderPlugin: (plugin: unknown) => plugins.push(plugin),
    _removeDefaultShaderPlugin: () => {}
  };
  // The shadow renderer takes a device of this type only.
  const device = Object.create(new NullDevice({}), {type: {value: 'webgpu'}});
  const context: any = {device, deck};
  const effect = new LightingEffect({
    sun: new DirectionalLight({castShadows: true, direction: [1, 0, -1]})
  });
  effect.setup(context);
  effect.cleanup(context);
  expect(plugins).toHaveLength(1);
  return plugins[0];
}

/** The function that holds `code`, in the WGSL of a mesh with the fog extension. */
function getFunction(code: string, defaultShaderPlugins: unknown[]): string {
  const layer: any = Object.create(SimpleMeshLayer.prototype);
  layer.props = {extensions: [new TerrainFogExtension()]};
  layer.state = {};
  layer.context = {
    device: {type: 'webgpu'},
    viewport: {projectionMode: 0},
    defaultShaderModules: [],
    defaultShaderPlugins
  };
  const shaders = layer.getShaders();
  const plugins = resolveShaderPlugins(shaders.plugins, 'wgsl');
  const {source} = (getShaderAssembler('wgsl') as any).assembleWGSLShader({
    platformInfo: {
      type: 'webgpu',
      shaderLanguage: 'wgsl',
      shaderLanguageVersion: 300,
      gpu: 'test',
      features: new Set()
    },
    source: shaders.source,
    modules: [...shaders.modules, ...plugins.modules],
    defines: {...plugins.defines, ...shaders.defines},
    pluginInjectionTargets: plugins.injectionTargets,
    pluginInjections: plugins.injections,
    pluginVertexInputs: plugins.vertexInputs,
    pluginInterStageVariables: plugins.interStageVariables
  });
  const index = source.indexOf(code);
  expect(index, code).toBeGreaterThan(0);
  // Injected code has closing braces at the start of a line too.
  return source.slice(source.lastIndexOf('\nfn ', index), source.indexOf('\nfn ', index));
}

// The ground shows the shadows that its draped layers received: this filter would add them again.
test('on WebGPU, the fog takes the color of the ground from before the shadow filter', () => {
  const terrainPlugin = (new TerrainExtension().getShaders as () => {plugins: unknown[]})().plugins[0];
  const shadowPlugin = getShadowPlugin();
  for (const plugins of [[terrainPlugin, shadowPlugin], [shadowPlugin, terrainPlugin]]) {
    const filter = getFunction('terrainFog_groundColor = *color', plugins);
    const [save, firstShadow, lastShadow, fog] = [
      filter.indexOf('terrainFog_groundColor = *color'),
      filter.indexOf('deckShadowMap'),
      filter.lastIndexOf('deckShadowMap'),
      filter.indexOf('*color = terrainFog_apply(terrainFog_groundColor')
    ];
    expect(firstShadow).toBeGreaterThan(save);
    expect(fog).toBeGreaterThan(lastShadow);
  }
});
