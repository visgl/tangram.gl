// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {
  LayerManager,
  WebMercatorViewport,
  _GlobeViewport as GlobeViewport,
  type Effect,
  type Layer,
  type PreRenderOptions,
  type Viewport
} from '@deck.gl/core';
import {_TerrainExtension as TerrainExtension} from '@deck.gl/extensions';
import {IconLayer, ScatterplotLayer, SolidPolygonLayer} from '@deck.gl/layers';
import {SimpleMeshLayer} from '@deck.gl/mesh-layers';
import {Tileset2D} from '@loaders.gl/tiles/tileset-2d';
import {NullDevice} from '@luma.gl/core/test-utils';
import {afterEach, beforeEach, describe, expect, test} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {TerrainTileLayer} from '../src/terrain-layer';
import {
  getTerrainFade,
  hasTerrainVisibility,
  TERRAIN_VISIBILITY_EXTENSION,
  TerrainVisibilityEffect
} from '../src/terrain-visibility-extension';

const getView = (props: object = {}) =>
  new WebMercatorViewport({
    id: 'main',
    width: 256,
    height: 256,
    longitude: 0,
    latitude: 0,
    zoom: 2,
    ...props
  });

const GLOBE = new GlobeViewport({id: 'main', width: 256, height: 256, longitude: 0, latitude: 0, zoom: 2});

describe('getTerrainFade', () => {
  /** The clip-space w of the center of a view. */
  function getCenterDepth(viewport: Viewport): number {
    const [x, y, z] = viewport.projectPosition([0, 0, 0]);
    const {viewProjectionMatrix: matrix} = viewport;
    return matrix[3] * x + matrix[7] * y + matrix[11] * z + matrix[15];
  }

  /**
   * The opacity that MapLibre GL JS takes from an anchor for each part of its distance to the camera: 500
   * times the change of its depth, `1 - 0.04 / w`, where `w` is the distance in heights of the view.
   */
  const getReferenceFade = (centerDistance: number) => (500 * 0.04) / centerDistance;

  test.each<[string, Viewport, number]>([
    ['a map', getView(), 1.5],
    ['a pitched map', getView({pitch: 60, zoom: 12}), 1.5],
    ['a map with a small field of view', getView({fovy: 20}), 0.5 / Math.tan(Math.PI / 18)],
    ['a globe', GLOBE, 1.5]
  ])('is that of MapLibre GL JS at the center of %s', (_name, viewport, centerDistance) => {
    const fade = getTerrainFade(viewport) / getCenterDepth(viewport);
    expect(fade).toBeCloseTo(getReferenceFade(centerDistance), 5);
  });

  test('fades a point of a view without a perspective as a point at the center of a map', () => {
    /** The fade of a point behind the ground, `distance` heights of the view from it. */
    const getHiddenPart = (viewport: Viewport, rayLength: number, distance: number) => {
      const share = distance / rayLength;
      return ((getTerrainFade(viewport) / getCenterDepth(viewport)) * share) / (1 - share);
    };
    const flat = getView({orthographic: true});
    expect(getCenterDepth(flat)).toBe(1);
    // The rays of the shader are 1,000 heights long there.
    expect(getHiddenPart(flat, 1000, 0.02)).toBeCloseTo(getHiddenPart(getView(), 1.5, 0.02), 2);
  });
});

describe('TerrainVisibilityEffect', () => {
  let views: Viewport[];
  let manager: LayerManager;
  let effect: TerrainVisibilityEffect;

  beforeEach(() => {
    views = [getView()];
    const deck = {getViewports: () => views, _addDefaultEffect: () => {}};
    manager = new LayerManager(new NullDevice({}), {viewport: views[0], deck} as any);
    effect = new TerrainVisibilityEffect();
  });

  afterEach(() => {
    manager.setLayers([]);
    manager.finalize();
  });

  /** A terrain with 100 m, 200 m, 300 m and 400 m from the west to the east, and layers on it. */
  async function drawTerrain(): Promise<Layer[]> {
    const data = new Tileset2D({
      getTileData: async ({index}: any) => ({
        dim: 2,
        elevations: new Float32Array(4).fill(100 * (index.x + 1))
      })
    } as any);
    const extensions = [TERRAIN_VISIBILITY_EXTENSION];
    const layers = [
      new TerrainTileLayer({id: 'terrain', data, exaggeration: 1} as any),
      new ScatterplotLayer({id: 'circles', data: [], extensions}),
      new IconLayer({id: 'icons', data: [], extensions}),
      new IconLayer({id: 'other-icons', data: []}),
      new SolidPolygonLayer({id: 'polygons', data: [], extensions})
    ];
    manager.setLayers(layers);
    for (let index = 0; index < 10; index++) {
      for (const viewport of views) {
        manager.activateViewport(viewport);
        for (const layer of manager.getLayers()) layer.activateViewport(viewport);
        while (manager.needsUpdate()) manager.updateLayers();
      }
      await new Promise(resolve => setTimeout(resolve, 0));
    }
    return manager.getLayers();
  }

  const render = (layers: Layer[], pass = 'screen') =>
    effect.preRender({layers, viewports: views, pass} as unknown as PreRenderOptions);

  /** The fade and the highest ground that a layer gets in a view. */
  function getRange(id: string, viewport = views[0]): [number, number] | undefined {
    manager.activateViewport(viewport);
    const layer = manager.getLayers().find(candidate => candidate.id === id)!;
    return effect.getShaderModuleProps(layer)?.terrain.heightMapRange;
  }

  /** The height of the ground of a map in common units, at the outer edges of the tiles in the view. */
  const getMapHeight = (meters: number) =>
    getView().projectPosition([0, 66.51326044311186, meters])[2];

  test('gives symbols and circles the fade and the highest ground of their view', async () => {
    const [main, other] = (views = [getView(), getView({id: 'other', longitude: 90, pitch: 30, zoom: 2.2})]);
    render(await drawTerrain());
    for (const id of ['circles', 'icons']) {
      // The view shows the tiles of 200 m and 300 m. Next to the tile of 400 m, the ground is at 350 m.
      expect(getRange(id, main)).toEqual([getTerrainFade(main), expect.closeTo(getMapHeight(350), 8)]);
      expect(getRange(id, other)).toEqual([getTerrainFade(other), expect.closeTo(getMapHeight(400), 8)]);
    }
    expect(getRange('other-icons'), 'a layer without the extension').toBeUndefined();
    expect(getRange('polygons'), 'a layer without an anchor').toBeUndefined();
  });

  test('knows the highest ground of a globe', async () => {
    views = [GLOBE];
    render(await drawTerrain());
    const [sea, top] = [0, 300].map(meters => Math.hypot(...GLOBE.projectPosition([0, 0, meters])));
    expect(getRange('icons')).toEqual([getTerrainFade(GLOBE), expect.closeTo(top - sea, 8)]);
  });

  test('keeps the highest ground in a pick', async () => {
    const layers = await drawTerrain();
    const symbols = layers.filter(({id}) => id === 'icons');
    render(symbols, 'picking:query');
    expect(getRange('icons')![1], 'before the first frame').toBeGreaterThan(1e5);
    render(layers);
    const range = getRange('icons');
    expect(range![1]).toBeGreaterThan(0);
    // The layers of a pick can be without the terrain, or without a part of it.
    const tile = layers.find(({props}) => (props as {mesh?: unknown}).mesh)!;
    for (const picked of [symbols, [tile, ...symbols]]) {
      render(picked, 'picking:query');
      expect(getRange('icons')).toEqual(range);
    }
  });

  test('expects each height in a pick after deck.gl drew another canvas', async () => {
    const canvases = [getView({id: 'first'}), getView({id: 'second'})];
    views = canvases;
    const layers = await drawTerrain();
    // deck.gl draws each canvas on its own.
    for (const view of canvases) {
      views = [view];
      render(layers);
    }
    views = [canvases[0]];
    render(layers, 'picking:query');
    expect(getRange('icons')![1]).toBeGreaterThan(1e5);
  });

  test('expects each height from a terrain of the application', async () => {
    const layers = await drawTerrain();
    render(layers);
    const range = getRange('icons')!;
    const mesh: any = {elevationRange: [0, 9000]};
    render([...layers, new SimpleMeshLayer({id: 'object', data: [], mesh})]);
    expect(getRange('icons'), 'with another mesh').toEqual(range);
    render([...layers, new SimpleMeshLayer({id: 'ground', data: [], mesh, operation: 'terrain+draw'})]);
    expect(getRange('icons')![1], 'with another terrain').toBeGreaterThan(1e5);
  });

  test('forgets a view that the deck does not draw anymore', async () => {
    const old = getView({id: 'old'});
    views = [old, getView()];
    const layers = await drawTerrain();
    render(layers);
    expect(getRange('icons', old)).toBeDefined();
    views = views.slice(1);
    render(layers);
    expect(getRange('icons', old)).toBeUndefined();
    expect(getRange('icons')).toBeDefined();
    effect.cleanup();
    expect(getRange('icons')).toBeUndefined();
  });
});

describe('BasemapLayer', () => {
  const STYLE = {
    version: 8,
    sources: {
      dem: {type: 'raster-dem', tiles: ['https://dem.test/{z}/{x}/{y}.png'], encoding: 'terrarium'},
      streets: {type: 'vector', tiles: ['https://tiles.test/{z}/{x}/{y}.pbf']}
    },
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#ffffff'}},
      {id: 'places', type: 'circle', source: 'streets', 'source-layer': 'places'}
    ]
  };

  test.each<[string, object, object, boolean]>([
    ['a terrain', {terrain: {source: 'dem'}}, {}, true],
    ['no terrain', {}, {}, false],
    ['a terrain extension of the app only', {}, {extensions: [new TerrainExtension()]}, false]
  ])('fades symbols behind the ground: %s', (_name, terrain, props, expected) => {
    const effects: Effect[] = [];
    const deck = {getViewports: () => [getView()], _addDefaultEffect: (effect: Effect) => effects.push(effect)};
    const style: any = {...STYLE, ...terrain};
    const basemap = new BasemapLayer({id: 'test', style, ...props} as any);
    basemap.initializeState();
    basemap.state.resolvedStyle = style;
    basemap.context = {viewport: getView(), deck, device: {type: 'webgpu'}} as any;
    const layers = (basemap.renderLayers() as Layer[]).filter(layer => !(layer instanceof TerrainTileLayer));
    expect(layers.length).toBeGreaterThan(1);
    expect(layers.map(layer => hasTerrainVisibility(layer.props.extensions))).toEqual(layers.map(() => expected));
    expect(effects.some(effect => effect instanceof TerrainVisibilityEffect)).toBe(expected);
    basemap.finalizeState();
  });
});
