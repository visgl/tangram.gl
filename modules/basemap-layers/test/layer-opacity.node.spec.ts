// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {
  FirstPersonViewport,
  _GlobeViewport as GlobeViewport,
  type Layer,
  LayerManager,
  MapView,
  OrthographicView,
  type View,
  type Viewport,
  WebMercatorViewport
} from '@deck.gl/core';
import {CollisionFilterExtension, _TerrainExtension as TerrainExtension} from '@deck.gl/extensions';
import type {Device} from '@luma.gl/core';
import {NullDevice} from '@luma.gl/core/test-utils';
import {Matrix4} from '@math.gl/core/matrix';
import {afterEach, describe, expect, test} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {getDrawingLayers, isDrawnInViewport} from '../src/layer-group';
import {
  LayerOpacities,
  LayerOpacityLayer,
  getGroundDepthPlane,
  getLayerTextureFormat
} from '../src/layer-opacity-layer';
import {PersistentFillLayer} from '../src/persistent-fill-layer';

const SIZE = {width: 800, height: 600};
const createViewport = (zoom: number) =>
  new WebMercatorViewport({...SIZE, longitude: 0, latitude: 0, zoom});

const createStyleLayer = (type: string, opacity?: unknown): any => ({
  id: `${type}-${JSON.stringify(opacity)}`,
  type,
  source: 'shapes',
  paint: opacity === undefined ? {} : {[`${type}-layer-opacity`]: opacity}
});
const BY_ZOOM = ['interpolate', ['linear'], ['zoom'], 10, 0, 12, 1];

describe('LayerOpacities', () => {
  test('has the fill and line layers whose opacity is not always 1', () => {
    const opacities = new LayerOpacities(
      [
        createStyleLayer('fill'),
        createStyleLayer('fill', 0.5),
        createStyleLayer('line', 1),
        createStyleLayer('line', 0),
        createStyleLayer('line', BY_ZOOM),
        // Not a property of the style specification.
        createStyleLayer('circle', 0.5)
      ],
      14
    );
    expect([0, 1, 2, 3, 4, 5, 6].map(index => opacities.has(index))).toEqual([
      false,
      true,
      false,
      true,
      true,
      false,
      false
    ]);
    expect(opacities.isEmpty).toBe(false);
    expect([0, 1, 2, 3, 4].map(index => opacities.getOpacity(index))).toEqual([1, 0.5, 1, 0, 1]);
    expect(new LayerOpacities([createStyleLayer('line', 1)], 14).isEmpty).toBe(true);
  });

  test('evaluates a zoom expression at the zoom of the view', () => {
    const opacities = new LayerOpacities([createStyleLayer('line', BY_ZOOM)], 11);
    expect(opacities.getOpacity(0, createViewport(11))).toBeCloseTo(0.5);
    expect(opacities.getOpacity(0, createViewport(11.2))).toBeCloseTo(0.6);
  });

  test('evaluates a zoom expression as the sublayers in a view of another style zoom step', () => {
    const opacities = new LayerOpacities([createStyleLayer('line', BY_ZOOM)], 11.1);
    expect(opacities.getOpacity(0, createViewport(12))).toBeCloseTo(0.55);
    expect(opacities.getOpacity(0)).toBeCloseTo(0.55);
  });

  test('limits the opacity to 0 and 1', () => {
    const opacity = ['interpolate', ['linear'], ['zoom'], 10, -1, 12, 3];
    const atZoom = (zoom: number) =>
      new LayerOpacities([createStyleLayer('line', opacity)], zoom).getOpacity(0);
    expect([10, 10.75, 12].map(atZoom)).toEqual([0, 0.5, 1]);
  });
});

describe('getGroundDepthPlane', () => {
  const mercator = {...SIZE, longitude: -122.4, latitude: 37.8, zoom: 14};
  const VIEWPORTS: [string, Viewport][] = [
    ['a map', new WebMercatorViewport(mercator)],
    ['a pitched and turned map', new WebMercatorViewport({...mercator, pitch: 60, bearing: 40})],
    ['a map at zoom 22', new WebMercatorViewport({...mercator, zoom: 22, pitch: 50})],
    ['a map at zoom 0', new WebMercatorViewport({...mercator, zoom: 0, pitch: 30})],
    [
      'an orthographic map',
      new WebMercatorViewport({...mercator, pitch: 45, orthographic: true} as any)
    ],
    [
      'a first-person view',
      new FirstPersonViewport({
        ...SIZE,
        longitude: -122.4,
        latitude: 37.8,
        position: [0, 0, 80],
        pitch: 20,
        near: 0.1,
        far: 5000
      } as any)
    ],
    [
      'a flat view',
      new OrthographicView({id: 'flat'}).makeViewport({
        ...SIZE,
        viewState: {target: [100, 50, 0], zoom: 2}
      })!
    ]
  ];

  test.each(VIEWPORTS)('gives the depth of the ground in %s', (_name, viewport) => {
    const plane = getGroundDepthPlane(viewport)!;
    const matrix = new Matrix4(viewport.viewProjectionMatrix);
    let visible = 0;
    for (const x of [0.1, 0.35, 0.5, 0.8]) {
      for (const y of [0.45, 0.6, 0.75, 0.95]) {
        // A position on the ground at this pixel.
        const position = viewport.unproject([x * SIZE.width, y * SIZE.height], {targetZ: 0});
        const [commonX, commonY] = viewport.projectPosition([position[0], position[1], 0]);
        const clip = matrix.transform([commonX, commonY, 0, 1]);
        if (clip[3] <= 0) {
          continue;
        }
        visible++;
        const [ndcX, ndcY, depth] = clip.map(value => value / clip[3]);
        // One step of the depth bias of a flat layer is 100 units of a 24-bit depth buffer.
        const unit = 2 ** -23;
        const actual = Math.fround(
          Math.fround(plane[0]) * ndcX + Math.fround(plane[1]) * ndcY + Math.fround(plane[2])
        );
        expect(Math.abs(actual - depth) / unit).toBeLessThan(10);
      }
    }
    expect(visible).toBeGreaterThan(7);
  });

  test('is null on a globe, where the ground is not a plane', () => {
    const globe = new GlobeViewport({...SIZE, longitude: 0, latitude: 0, zoom: 2});
    expect(getGroundDepthPlane(globe)).toBeNull();
  });
});

describe('getLayerTextureFormat', () => {
  const createDevice = (isRenderable: boolean) =>
    ({isTextureFormatRenderable: () => isRenderable}) as unknown as Device;

  test('keeps the format of a target with an alpha', () => {
    for (const format of ['rgba8unorm', 'bgra8unorm', 'rgba8unorm-srgb', 'rgba16float'] as const) {
      expect(getLayerTextureFormat(createDevice(true), format)).toBe(format);
    }
  });

  test('takes a format with an alpha for a target without one, or with 2 bits', () => {
    const device = createDevice(true);
    expect(getLayerTextureFormat(device, 'rgb8unorm-webgl')).toBe('rgba8unorm');
    expect(getLayerTextureFormat(device, 'rgb10a2unorm')).toBe('rgba16float');
    expect(getLayerTextureFormat(device, 'rg11b10ufloat')).toBe('rgba16float');
    expect(getLayerTextureFormat(createDevice(false), 'rgb10a2unorm')).toBe('rgba8unorm');
  });
});

describe('the sublayers of a style layer with a layer opacity', () => {
  let manager: LayerManager | null = null;

  afterEach(() => {
    manager?.setLayers([]);
    manager?.finalize();
    manager = null;
  });

  const RING = [[0.1, 0.1], [0.9, 0.1], [0.9, 0.9], [0.1, 0.1]];
  const fetchTile = async () => [
    {
      type: 'Feature',
      properties: {layerName: 'land'},
      geometry: {type: 'Polygon', coordinates: [RING]}
    },
    {
      type: 'Feature',
      properties: {layerName: 'road'},
      geometry: {type: 'LineString', coordinates: RING}
    }
  ];
  const createLayer = (id: string, type: 'fill' | 'line', paint: object = {}): any => ({
    id,
    type,
    source: 'tiles',
    'source-layer': type === 'fill' ? 'land' : 'road',
    paint
  });
  const createBasemap = (mode: 'map' | 'globe', layers: unknown[], props: object = {}) =>
    new BasemapLayer({
      ...props,
      id: 'basemap',
      mode,
      pickable: true,
      fetch: fetchTile,
      style: {
        version: 8,
        sources: {tiles: {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']}},
        layers
      }
    } as any);

  /** Updates the layers until all tiles have loaded. */
  async function loadTiles(): Promise<void> {
    for (let i = 0; i < 20; i++) {
      await new Promise(resolve => setTimeout(resolve, 0));
      while (manager!.needsUpdate()) {
        manager!.updateLayers();
      }
    }
  }

  /** Opens a basemap over four tiles, and gives its drawing layers after the tiles loaded. */
  async function mount(
    basemap: BasemapLayer,
    viewport: Viewport,
    /** The views of the deck, if the test needs a deck. */
    views?: View[],
    viewports = [viewport]
  ): Promise<() => Layer[]> {
    const layerManager = new LayerManager(new NullDevice({}), {viewport});
    manager = layerManager;
    if (views) {
      layerManager.context.deck = {
        getViews: () => views,
        getViewports: () => viewports,
        _addDefaultEffect: () => {}
      } as any;
    }
    layerManager.setProps({
      onError: (error: Error) => {
        throw error;
      }
    });
    layerManager.setLayers([basemap]);
    await loadTiles();
    return () => layerManager.getLayers().filter(({isComposite}) => !isComposite);
  }

  /** Moves the view, as a deck does for the layers that it draws. */
  function moveTo(viewport: Viewport): void {
    manager!.activateViewport(viewport);
    for (const layer of manager!.getLayers()) {
      layer.activateViewport(viewport);
    }
  }

  const VIEWS = {
    map: new WebMercatorViewport({...SIZE, longitude: 0, latitude: 0, zoom: 1}),
    globe: new GlobeViewport({...SIZE, longitude: 0, latitude: 0, zoom: 1})
  };

  /** The style layer that a drawing layer or one of its parents draws. */
  function getStyleLayerIndex(layer: Layer): number {
    for (let each: Layer | null = layer; each; each = each.parent) {
      const {styleLayerIndex} = each.props as {styleLayerIndex?: number};
      if (styleLayerIndex !== undefined) {
        return styleLayerIndex;
      }
    }
    return -1;
  }

  /** Whether deck.gl draws `layer` in a pass, as its layers pass decides. */
  function isDrawn(layer: Layer, viewport: Viewport, renderPass: string): boolean {
    const isPicking = renderPass.startsWith('picking');
    const operation = renderPass === 'mask' ? 'mask' : 'draw';
    if (
      !layer.props.visible ||
      !layer.props.operation.includes(operation) ||
      (isPicking && !layer.props.pickable)
    ) {
      return false;
    }
    const context = {layer, viewport, isPicking, renderPass};
    for (let parent = layer.parent as any; parent; parent = parent.parent) {
      if (!parent.props.visible || !parent.filterSubLayer(context)) {
        return false;
      }
      context.layer = parent;
    }
    return true;
  }

  const isWhole = (layer: Layer) => layer instanceof LayerOpacityLayer;

  test.each(['map', 'globe'] as const)('draw as a whole in style order on a %s', async mode => {
    const viewport = VIEWS[mode];
    const getLayers = await mount(
      createBasemap(mode, [
        createLayer('land', 'fill', {'fill-color': '#0f0', 'fill-layer-opacity': 0.5}),
        createLayer('casing', 'line', {'line-width': 9}),
        createLayer('road', 'line', {'line-width': 5, 'line-layer-opacity': 0.25})
      ]),
      viewport
    );
    // Not the background and the polar cap of a globe.
    const layers = getLayers().filter(layer => getStyleLayerIndex(layer) >= 0);
    const indices = layers.map(getStyleLayerIndex);
    expect(indices).toEqual([...indices].sort());
    expect(new Set(indices)).toEqual(new Set([0, 1, 2]));

    // The layer that draws a style layer as a whole comes after all of its sublayers.
    for (const index of [0, 2]) {
      const group = layers.filter((_, i) => indices[i] === index);
      expect(group.map(isWhole)).toEqual(group.map((_, i) => i === group.length - 1));
      expect(group.length).toBeGreaterThan(1);
    }
    expect(layers.filter((layer, i) => indices[i] === 1 && isWhole(layer))).toEqual([]);

    const getDrawn = (renderPass: string) =>
      layers.filter(layer => isDrawn(layer, viewport, renderPass));
    const isInWhole = (layer: Layer) => getStyleLayerIndex(layer) !== 1;
    // On the screen, the sublayers do not draw on their own.
    expect(getDrawn('screen').filter(isInWhole).every(isWhole)).toBe(true);
    expect(getDrawn('screen').filter(isWhole)).toHaveLength(2);
    expect(getDrawn('screen').map(getStyleLayerIndex)).toContain(1);
    // They are picked on their own, without the opacity.
    expect(getDrawn('picking:hover').some(isWhole)).toBe(false);
    expect(new Set(getDrawn('picking:hover').map(getStyleLayerIndex))).toEqual(new Set([0, 1, 2]));
  });

  test.each(['draw', 'terrain+draw'])('of a raster with a blend mode draw as a whole: %s', async operation => {
    const viewport = VIEWS.map;
    const basemap = new BasemapLayer({
      id: 'basemap',
      pickable: true,
      fetch: async () => ({width: 1, height: 1, data: new Uint8Array(4)}),
      getStyleLayerProps: () => ({operation, pickable: true}),
      style: {
        version: 8,
        sources: {tiles: {type: 'raster', tiles: ['https://tiles.example.com/{z}/{x}/{y}.png']}},
        layers: [
          {id: 'tiles', type: 'raster', source: 'tiles', paint: {'raster-layer-blend': 'multiply'}}
        ]
      }
    } as any);
    const getLayers = await mount(basemap, viewport);
    const isTile = (layer: Layer) => 'tile' in layer.props && !isWhole(layer);
    const getDrawn = (renderPass: string) =>
      getLayers().filter(layer => isDrawn(layer, viewport, renderPass));
    expect(getDrawn('picking:hover').some(isWhole)).toBe(false);
    expect(getDrawn('picking:hover').filter(isTile).length).toBeGreaterThan(0);
    // A surface for other layers draws on its own: `TerrainEffect` needs it.
    const isSurface = operation !== 'draw';
    expect(getDrawn('screen').some(isTile)).toBe(isSurface);
    expect(getLayers().filter(isWhole)).toHaveLength(isSurface ? 0 : 1);
    expect(getDrawn('screen').filter(isWhole)).toHaveLength(isSurface ? 0 : 1);
  });

  test('draw on their own at 1, and not at all at 0', async () => {
    const opacity = ['step', ['zoom'], 0, 1.1, 0.5, 1.2, 1];
    const getLayers = await mount(
      createBasemap('map', [createLayer('road', 'line', {'line-layer-opacity': opacity})]),
      VIEWS.map
    );
    const layers = getLayers();
    const getDrawn = (zoom: number) => {
      const viewport = new WebMercatorViewport({...SIZE, longitude: 0, latitude: 0, zoom});
      return new Set(layers.filter(layer => isDrawn(layer, viewport, 'screen')).map(isWhole));
    };
    expect(getDrawn(1)).toEqual(new Set([]));
    expect(getDrawn(1.1)).toEqual(new Set([true]));
    expect(getDrawn(1.2)).toEqual(new Set([false]));
  });

  const terrainExtension = new TerrainExtension();

  // `TerrainEffect` drapes the layers that the screen pass keeps. Its textures have another zoom.
  test.each([
    [0.5, 1],
    [1, 0.5]
  ])('draw on a terrain with one opacity in a step from %d to %d', async (below, above) => {
    const opacity = ['step', ['zoom'], below, 1.1, above];
    const getLayers = await mount(
      createBasemap('map', [createLayer('road', 'line', {'line-layer-opacity': opacity})], {
        getStyleLayerProps: () => ({extensions: [terrainExtension]})
      }),
      VIEWS.map
    );
    const layers = getLayers();
    const screen = new WebMercatorViewport({...SIZE, longitude: 0, latitude: 0, zoom: 1.2});
    const cover = new WebMercatorViewport({...SIZE, longitude: 0, latitude: 0, zoom: 2});
    const draped = layers.filter(layer => isDrawn(layer, screen, 'screen'));
    const drawn = draped.filter(layer => isDrawn(layer, cover, 'terrain-cover-1'));
    expect(drawn.length).toBeGreaterThan(0);
    expect(new Set(drawn.map(isWhole))).toEqual(new Set([below < 1]));
  });

  test.each(['map', 'globe'] as const)('draw as a whole after a %s loses its terrain', async mode => {
    const createLand = (extensions: TerrainExtension[]) =>
      createBasemap(mode, [createLayer('land', 'fill', {'fill-layer-opacity': 0.5})], {
        getStyleLayerProps: () => ({extensions}),
        updateTriggers: {getStyleLayerProps: extensions.length}
      });
    const getLayers = await mount(createLand([terrainExtension]), VIEWS[mode]);
    const getDrawn = () => {
      const layers = getLayers().filter(layer => getStyleLayerIndex(layer) >= 0);
      return new Set(layers.filter(layer => isDrawn(layer, VIEWS[mode], 'screen')).map(isWhole));
    };
    expect(getDrawn()).toEqual(new Set([false, true]));

    // The sublayers keep the state that the extension gave them.
    manager!.setLayers([createLand([])]);
    await loadTiles();
    expect(getDrawn()).toEqual(new Set([true]));
  });

  test.each([
    ['mask', 'a map', []],
    ['draw+mask', 'a map', []],
    // `TerrainEffect` does not keep a mask from the screen, so they stay out of its pass.
    ['mask', 'a terrain', [terrainExtension]],
    ['draw+mask', 'a terrain', [terrainExtension]]
  ])('draw as a mask on their own with operation %s on %s', async (operation, _name, extensions) => {
    const getLayers = await mount(
      createBasemap('map', [createLayer('land', 'fill', {'fill-layer-opacity': 0.5})], {
        getStyleLayerProps: () => ({operation, extensions})
      }),
      VIEWS.map
    );
    const layers = getLayers();
    const getDrawn = (renderPass: string) =>
      new Set(layers.filter(layer => isDrawn(layer, VIEWS.map, renderPass)).map(isWhole));
    expect(getDrawn('mask')).toEqual(new Set([false]));
    expect(getDrawn('screen')).toEqual(new Set(operation === 'mask' ? [] : [true]));
    // The layer that draws them as a whole is no mask, and leaves out those that are only a mask.
    expect(layers.filter(isWhole).map(({props}) => props.operation)).toEqual(
      operation === 'mask' ? [] : ['draw']
    );
    const isInGroup = (layer: Layer) => !isWhole(layer) && isDrawnInViewport(layer, VIEWS.map);
    expect(layers.some(isInGroup)).toBe(operation !== 'mask');
  });

  test('draw on their own as a surface for `TerrainExtension`', async () => {
    const getLayers = await mount(
      createBasemap('map', [createLayer('land', 'fill', {'fill-layer-opacity': 0.5})], {
        getStyleLayerProps: () => ({operation: 'terrain+draw'})
      }),
      VIEWS.map
    );
    const drawn = getLayers().filter(layer => isDrawn(layer, VIEWS.map, 'screen'));
    expect(new Set(drawn.map(isWhole))).toEqual(new Set([false]));
  });

  test('give the props of their extensions to the layer that draws them', async () => {
    const getLayers = await mount(
      createBasemap('map', [createLayer('road', 'line', {'line-layer-opacity': 0.5})], {
        getStyleLayerProps: () => ({
          extensions: [new CollisionFilterExtension(), terrainExtension],
          collisionGroup: 'roads'
        })
      }),
      VIEWS.map
    );
    // `CollisionFilterEffect` reads them from the layer that deck.gl draws.
    const [whole] = getLayers().filter(isWhole);
    expect(whole.props).toMatchObject({collisionEnabled: true, collisionGroup: 'roads'});
    // `TerrainEffect` reads the state that a `TerrainExtension` gives to the layer.
    expect(whole.props.extensions).toEqual([terrainExtension]);
    expect(whole.state).toMatchObject({terrainDrawMode: 'drape'});
  });

  test('leave out the hidden tiles, whose sublayers can have older props', async () => {
    const extensions = [new CollisionFilterExtension()];
    const createRoads = (collisionGroup: string) =>
      createBasemap('map', [createLayer('road', 'line', {'line-layer-opacity': 0.5})], {
        getStyleLayerProps: () => ({extensions, collisionGroup}),
        updateTriggers: {getStyleLayerProps: collisionGroup}
      });
    const getLayers = await mount(createRoads('old'), VIEWS.map);
    const getWhole = () => getLayers().find(isWhole)!.props as any;
    expect(getWhole().collisionGroup).toBe('old');

    moveTo(new WebMercatorViewport({...SIZE, longitude: 0, latitude: 0, zoom: 3}));
    await loadTiles();
    // The tiles of zoom 1 stay in the cache.
    const getGroups = () =>
      new Set(getLayers().map(({props}) => (props as any).collisionGroup).filter(Boolean));
    manager!.setLayers([createRoads('new')]);
    await loadTiles();
    expect(getGroups()).toEqual(new Set(['old', 'new']));
    expect(getWhole().collisionGroup).toBe('new');
    expect(getWhole().layers.map(({props}: Layer) => (props as any).collisionGroup)).not.toContain(
      'old'
    );
  });

  test('leave out the map fills that no longer draw', async () => {
    const createLand = (props?: object) =>
      createBasemap('map', [createLayer('land', 'fill', {'fill-layer-opacity': 0.5})], props);
    const getLayers = await mount(createLand(), VIEWS.map, [new MapView({id: 'map'})]);
    const getWhole = () => getLayers().find(isWhole)!.props as any;
    const isMapFill = (layer: Layer) => layer instanceof PersistentFillLayer;
    expect(getWhole().layers.some(isMapFill)).toBe(true);

    // Fills with an extension are no map fills. Those from before stay, and draw nothing.
    const extensions = [new CollisionFilterExtension()];
    manager!.setLayers([
      createLand({
        getStyleLayerProps: () => ({extensions, collisionGroup: 'land'}),
        updateTriggers: {getStyleLayerProps: 'land'}
      })
    ]);
    await loadTiles();
    expect(getLayers().some(isMapFill)).toBe(true);
    expect(getWhole().collisionGroup).toBe('land');
    expect(getWhole().layers.every(({props}: Layer) => props.visible)).toBe(true);
  });

  test('keep the layer that draws them while the view moves over the same tiles', async () => {
    const road = createLayer('road', 'line', {'line-layer-opacity': 0.5});
    const getLayers = await mount(createBasemap('map', [road]), VIEWS.map);
    const [whole] = getLayers().filter(isWhole);
    expect(whole).toBeDefined();

    moveTo(new WebMercatorViewport({...SIZE, longitude: 3, latitude: 0, zoom: 1}));
    manager!.updateLayers();
    expect(getLayers().filter(isWhole)).toEqual([whole]);
  });

  test('are ready for the first view that they draw in before the layer that draws them', async () => {
    // Each view shows tiles that the other does not show.
    const viewports = [-20, 20].map(
      longitude =>
        new WebMercatorViewport({...SIZE, id: `at ${longitude}`, longitude, latitude: 0, zoom: 4})
    );
    const getLayers = await mount(
      createBasemap('map', [createLayer('road', 'line', {'line-layer-opacity': 0.5})]),
      viewports[0],
      viewports.map(({id}) => new MapView({id})),
      viewports
    );
    viewports.forEach(moveTo);
    await loadTiles();

    const whole = getLayers().find(isWhole) as LayerOpacityLayer;
    const getTiles = (viewport: Viewport) =>
      whole.props.layers.flatMap(getDrawingLayers).filter(layer => isDrawnInViewport(layer, viewport));
    const [left, right] = viewports.map(getTiles);
    expect(left.length).toBeGreaterThan(0);
    expect(right.length).toBe(left.length);
    expect(left.filter(layer => right.includes(layer))).toEqual([]);

    const getViewports = (layers: Layer[]) =>
      new Set(layers.map(({internalState}) => internalState!.viewport));
    // deck.gl calls this one time before it opens the render pass of the first view.
    whole.activateViewport(viewports[0]);
    expect(getViewports(left)).toEqual(new Set([viewports[0]]));
    expect(getViewports(right)).toEqual(new Set([viewports[1]]));

    // A pass that draws a texture has its own viewport, with the id of the view.
    const texture = new WebMercatorViewport({...SIZE, id: viewports[1].id, longitude: 9, latitude: 9, zoom: 5});
    whole.activateViewport(texture);
    expect(getViewports(left)).toEqual(new Set([viewports[0]]));
    expect(getViewports(right)).toEqual(new Set([texture]));
  });

  test('go to another opacity over the transition of the style', async () => {
    const road = createLayer('road', 'line', {'line-layer-opacity': 0.5});
    const getLayers = await mount(createBasemap('map', [road]), VIEWS.map);
    const {timeline} = manager!.context;
    const getOpacities = () =>
      getLayers()
        .filter(isWhole)
        .map(({props}) => (props as any).layerOpacities.getOpacity(0));
    expect(getOpacities()).toEqual([0.5]);

    timeline.setTime(5000);
    manager!.setLayers([createBasemap('map', [createLayer('road', 'line')])]);
    expect(getOpacities()).toEqual([0.5]);
    timeline.setTime(5150);
    manager!.updateLayers();
    const [opacity] = getOpacities();
    expect(opacity).toBeGreaterThan(0.5);
    expect(opacity).toBeLessThan(1);
    timeline.setTime(5300);
    manager!.updateLayers();
    expect(getOpacities()).toEqual([]);
    expect(getLayers().some(layer => isDrawn(layer, VIEWS.map, 'screen'))).toBe(true);
  });
});
