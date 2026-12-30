// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/* eslint-disable import/no-extraneous-dependencies */
import {_TerrainExtension as TerrainExtension} from '@deck.gl/extensions';
import {_Tile2DLayer as Tile2DLayer} from '@deck.gl/geo-layers';
import {NullDevice} from '@luma.gl/core/test-utils';
import {afterEach, describe, expect, type Mock, test, vi} from 'vitest';
import {getBasemapLayers} from '../src/index.ts';
import {RasterFadeExtension, RasterFadeTileLayer, getRasterFadeValues} from '../src/raster-fade.ts';
import type {RasterFade, RasterTileRefinement} from '../src/raster-tile-refinement.ts';

const TILES_URL = 'https://tiles.example.com/{z}/{x}/{y}.png';

/** The tile layer that draws one raster style layer. */
function getRasterLayer(paint?: Record<string, unknown>): any {
  const layers = getBasemapLayers({
    idPrefix: 'test',
    mode: 'map',
    zoom: 5,
    styleDefinition: {
      version: 8,
      sources: {raster: {type: 'raster', tiles: [TILES_URL]}},
      layers: [{id: 'imagery', type: 'raster', source: 'raster', ...(paint ? {paint} : {})}]
    } as any
  });
  return layers.find(layer => layer.id === 'test-imagery');
}

/** A clock that the test moves by hand. */
function createClock(time = 0) {
  const clock = () => time;
  clock.set = (value: number) => {
    time = value;
  };
  return clock;
}

/** A texture as a `BitmapLayer` makes it from the image of a tile. */
const createTexture = () => new NullDevice({}).createTexture({width: 1, height: 1});

/** The fade of a tile into or from the bottom left quarter of the image of another tile. */
function createFade(props: Partial<RasterFade> = {}): RasterFade {
  const tile: any = {id: 'parent'};
  const parent: RasterFade['parent'] = {tile, topLeft: [0, 0.5], scale: 0.5};
  return {start: 1000, duration: 300, parent, isDeparting: false, ...props};
}

/** Views that draw a tile with these fades, by the id of the view. */
function createViews(
  fades: Record<string, RasterFade | null>,
  {coveredCells = [0, 0], texture = null}: {coveredCells?: number[]; texture?: unknown} = {}
) {
  const refinements = Object.entries(fades).map(([id, fade]): [string, RasterTileRefinement] => [
    id,
    {getFade: () => fade, getCoveredCells: () => coveredCells} as any
  ]);
  return {refinements: new Map(refinements), getTexture: () => texture};
}

/** A stub bitmap sublayer that records its fade uniforms and its requests. */
function createFadeSublayer(props: Record<string, unknown>, deviceType = 'webgl') {
  const calls = {uniforms: null as any, opacity: NaN, redraws: 0, updates: 0};
  const layer = {
    context: {device: {type: deviceType}, viewport: {id: 'view'}},
    props: {image: 'tile-texture', tile: {id: 'tile'}, opacity: 1, ...props},
    state: {} as Record<string, unknown>,
    isLoaded: true,
    parent: {setNeedsUpdate: () => calls.updates++},
    setShaderModuleProps: (moduleProps: any) => {
      calls.uniforms = moduleProps.rasterFade ?? calls.uniforms;
      calls.opacity = moduleProps.layer ? moduleProps.layer.opacity ** (1 / 2.2) : calls.opacity;
    },
    setNeedsRedraw: () => {
      calls.redraws++;
    }
  };
  const draw = (viewId = 'view') => {
    layer.context.viewport = {id: viewId};
    RasterFadeExtension.prototype.draw.call(layer as any, {} as any);
  };
  return {layer, calls, draw};
}

describe('getRasterFadeValues', () => {
  const getValues = (props: Partial<RasterFade>, elapsed: number) =>
    getRasterFadeValues(createFade(props), 1000 + elapsed);

  test('a tile cross-fades from its parent, staying opaque', () => {
    expect(getValues({}, 0)).toEqual({opacity: 1, mix: 1});
    expect(getValues({}, 75)).toEqual({opacity: 1, mix: 0.75});
    expect(getValues({}, 150)).toEqual({opacity: 1, mix: 0.5});
    expect(getValues({}, 300)).toEqual({opacity: 1, mix: 0});
    expect(getValues({}, 1000)).toEqual({opacity: 1, mix: 0});
  });

  test('a tile that departs cross-fades into its parent, staying opaque', () => {
    expect(getValues({isDeparting: true}, 0)).toEqual({opacity: 1, mix: 0});
    expect(getValues({isDeparting: true}, 75)).toEqual({opacity: 1, mix: 0.25});
    expect(getValues({isDeparting: true}, 300)).toEqual({opacity: 1, mix: 1});
  });

  test('a tile without a parent fades in from transparent', () => {
    expect(getValues({parent: null}, 0)).toEqual({opacity: 0, mix: 0});
    expect(getValues({parent: null}, 75)).toEqual({opacity: 0.25, mix: 0});
    expect(getValues({parent: null}, 150)).toEqual({opacity: 0.5, mix: 0});
    expect(getValues({parent: null}, 300)).toEqual({opacity: 1, mix: 0});
    // A clock that runs back, as a test's can, does not make the tile more than transparent.
    expect(getValues({parent: null}, -10)).toEqual({opacity: 0, mix: 0});
  });

  test('a duration of 0 is the end of the fade', () => {
    expect(getValues({duration: 0}, 0)).toEqual({opacity: 1, mix: 0});
    expect(getValues({duration: 0, parent: null}, 0)).toEqual({opacity: 1, mix: 0});
  });
});

describe('RasterFadeExtension', () => {
  /** Draws the extension on a stub layer and returns its uniforms and requests. */
  function draw(props: Record<string, unknown>, deviceType = 'webgl') {
    const sublayer = createFadeSublayer(props, deviceType);
    sublayer.draw();
    return sublayer.calls;
  }

  test('mixes the texture of the parent in, and redraws until the fade ends', () => {
    const clock = createClock(1000);
    const texture = createTexture();
    const props = {
      rasterFadeClock: clock,
      rasterTileViews: createViews({view: createFade()}, {texture})
    };
    const start = draw(props);
    expect(start.uniforms).toEqual({
      parentTopLeft: [0, 0.5],
      parentScale: 0.5,
      parentMix: 1,
      coveredCells: [0, 0],
      opacity: 1,
      rasterFadeParentTexture: texture
    });
    expect(start).toMatchObject({redraws: 1, updates: 0});
    clock.set(1150);
    const middle = draw(props);
    expect(middle.uniforms.parentMix).toBe(0.5);
    expect(middle).toMatchObject({redraws: 1, updates: 0});
    clock.set(1300);
    const end = draw(props);
    expect(end.uniforms).toMatchObject({parentMix: 0, opacity: 1});
    // The tile layer renders again: it lets go of the parent, or hides a tile that departed.
    expect(end).toMatchObject({redraws: 0, updates: 1});
  });

  test('draws the tile alone if the parent has no texture', () => {
    const {uniforms} = draw({
      rasterFadeClock: createClock(1000),
      rasterTileViews: createViews({view: createFade()})
    });
    expect(uniforms).toMatchObject({parentMix: 0, opacity: 1, rasterFadeParentTexture: 'tile-texture'});
  });

  test('each view draws its own fade', () => {
    const texture = createTexture();
    const views = createViews(
      {first: createFade(), second: createFade({isDeparting: true}), third: null},
      {texture}
    );
    const {calls, draw: drawIn} = createFadeSublayer({
      rasterFadeClock: createClock(1075),
      rasterTileViews: views
    });
    const mixes = ['first', 'second', 'third', 'a view of another pass'].map(viewId => {
      drawIn(viewId);
      return calls.uniforms.parentMix;
    });
    expect(mixes).toEqual([0.75, 0.25, 0, 0]);
  });

  test('fades a tile without a parent in from transparent', () => {
    const clock = createClock(1150);
    const props = {rasterFadeClock: clock, rasterTileViews: createViews({view: createFade({parent: null})})};
    const {uniforms, redraws} = draw(props);
    // The tile's own texture fills the unused binding.
    expect(uniforms).toMatchObject({
      parentMix: 0,
      opacity: 0.5,
      rasterFadeParentTexture: 'tile-texture'
    });
    expect(redraws).toBe(1);
    clock.set(1300);
    expect(draw(props)).toMatchObject({redraws: 0, updates: 0});
  });

  test('gives the opacity of the paint to the layer, which adds a `transparentColor` after it', () => {
    const fade = createFade({parent: null});
    const {layer, calls, draw: drawLayer} = createFadeSublayer({
      rasterFadeClock: createClock(1150),
      rasterTileViews: createViews({view: fade}),
      getRasterOpacity: () => 0.25
    });
    drawLayer();
    expect(calls.uniforms.opacity).toBe(0.5);
    expect(calls.opacity).toBeCloseTo(0.25);
    // Without the function, the layer gets its own opacity again, one time.
    Object.assign(layer.props, {opacity: 0.75 ** 2.2, getRasterOpacity: null});
    drawLayer();
    expect(calls.opacity).toBeCloseTo(0.75);
    calls.opacity = NaN;
    drawLayer();
    expect(calls.opacity).toBeNaN();
  });

  test('draws a tile without a fade at once', () => {
    const calls = draw({rasterTileViews: createViews({view: null}, {coveredCells: [15, 0]})});
    expect(calls.uniforms).toMatchObject({parentMix: 0, opacity: 1, coveredCells: [15, 0]});
    expect(calls).toMatchObject({redraws: 0, updates: 0});
  });

  test.each(['webgl', 'webgpu'])('mixes the parent before color adjustments on %s', type => {
    const extension = new RasterFadeExtension();
    const {plugins} = extension.getShaders.call({context: {device: {type}}} as any);
    const hook = (plugins[0].injections as any[])[0];
    expect(hook.order).toBe(-1);
    expect(type === 'webgpu' ? hook.wgsl : hook.glsl).toContain('rasterFade.parentMix');
  });
});

describe('RasterFadeTileLayer', () => {
  /** The fields of a loaders.gl tile that the layer reads. */
  function createTile(z: number, x = 0, parent: any = null) {
    const id = `${x}-0-${z}`;
    const tile = {id, index: {x, y: 0, z}, parent, children: [] as unknown[], isSettled: true, content: 'image'};
    parent?.children.push(tile);
    return tile;
  }
  type TestTile = ReturnType<typeof createTile>;

  /** A tile layer with stub tiles, whose views select tiles, after its first update. */
  function createLayer(
    props: Record<string, unknown>,
    tiles: TestTile[],
    selections: Record<string, TestTile[]>
  ) {
    const layer: any = new RasterFadeTileLayer({
      id: 'fade',
      data: TILES_URL,
      renderSubLayers: () => null,
      ...props
    });
    layer.context = {deck: {props: {}, getViewports: () => Object.keys(selections).map(id => ({id}))}};
    layer.setNeedsRedraw = vi.fn();
    layer.initializeState();
    const tileset = {
      tiles,
      get selectedTiles() {
        return [...new Set(Object.values(selections).flat())];
      },
      attachConsumer: vi.fn(),
      updateConsumer: vi.fn(),
      setOptions: vi.fn()
    };
    /** Selects the tiles of the views, as `_Tile2DLayer.updateState` does. */
    const updateViews = vi.spyOn(Tile2DLayer.prototype, 'updateState').mockImplementation(() => {
      layer.state.tileset = tileset;
      const views = Object.entries(selections).map(([id, selectedTiles]) => {
        const isLoaded = selectedTiles.every(({isSettled}) => isSettled);
        return [id, {selectedTiles, visibleTiles: [], isLoaded}] as const;
      });
      layer.state.tilesetViews = new Map(views);
    });
    const update = (nextProps: Record<string, unknown> = {}, changeFlags: Record<string, unknown> = {}) => {
      const oldProps = layer.props;
      // The other props come from the prototype, as the defaults of a layer do.
      const values = Object.entries(nextProps).map(([name, value]) => [name, {value, enumerable: true}]);
      layer.props = Object.create(oldProps, Object.fromEntries(values));
      layer.updateState({props: layer.props, oldProps, changeFlags});
    };
    update();
    return {layer: layer as RasterFadeTileLayer & {setNeedsRedraw: Mock}, update, updateViews, tileset};
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const getFade = (layer: RasterFadeTileLayer, tile: TestTile, viewId = 'view') =>
    layer.state.refinements.get(viewId)!.getFade(tile as any);
  const isVisible = (layer: RasterFadeTileLayer, tile: TestTile, viewId = 'view') =>
    layer.filterSubLayer({layer: {props: {tile}}, viewport: {id: viewId}} as any);

  /** Attaches a tile's drawing sublayer, as `renderLayers` does. */
  function addFadeSublayer(layer: RasterFadeTileLayer, tile: TestTile) {
    const sublayer = createFadeSublayer({
      ...layer.getSubLayerPropsByTile(),
      rasterFadeClock: layer.props.rasterFadeClock,
      tile,
      image: createTexture()
    });
    layer.state.tileLayers.set(tile.id, [sublayer.layer as any]);
    return sublayer;
  }

  /** A layer after a zoom in from one tile to two of its children, at 500 ms on its clock. */
  function zoomIn(props: Record<string, unknown> = {}) {
    const clock = createClock(500);
    const root = createTile(0);
    const tiles = [root];
    const selections = {view: [root]};
    const created = createLayer(
      {rasterFadeDuration: 300, rasterFadeClock: clock, ...props},
      tiles,
      selections
    );
    const children = [createTile(1, 0, root), createTile(1, 1, root)];
    tiles.push(...children);
    selections.view = children;
    created.update();
    return {...created, clock, root, selections, tiles: children};
  }

  test('a tile fades until the first update after the end', () => {
    const {layer, clock, update, root, tiles} = zoomIn();
    const fade = getFade(layer, tiles[1]);
    expect(fade).toEqual({
      start: 500,
      duration: 300,
      parent: {tile: root, topLeft: [0.5, 0], scale: 0.5},
      isDeparting: false
    });
    expect(layer.setNeedsRedraw).toHaveBeenCalled();
    layer.setNeedsRedraw.mockClear();
    clock.set(700);
    update();
    expect(getFade(layer, tiles[1])).toBe(fade);
    expect(layer.setNeedsRedraw).not.toHaveBeenCalled();
    clock.set(800);
    update();
    expect(getFade(layer, tiles[1])).toBeNull();
  });

  test('the layers of a tile take the views and the opacity', () => {
    const {layer, update} = zoomIn();
    const {rasterTileViews} = layer.getSubLayerPropsByTile();
    expect(rasterTileViews!.refinements).toBe(layer.state.refinements);
    update({opacity: 0.5});
    const props = layer.getSubLayerPropsByTile();
    expect(props).toEqual({
      opacity: 0.5,
      getRasterOpacity: null,
      getRasterColorAdjustments: null,
      zoomPaintGeneration: null,
      rasterTileViews
    });
    // The same object, so that a fade does not make the tile's layers again.
    expect(props.rasterTileViews).toBe(rasterTileViews);
  });

  test('a tile fades from the texture of the layer of the other tile', () => {
    const {layer, root} = zoomIn();
    const {getTexture} = layer.getSubLayerPropsByTile().rasterTileViews!;
    expect(getTexture(root as any)).toBeNull();
    const {image} = addFadeSublayer(layer, root).layer.props as any;
    expect(getTexture(root as any)).toBe(image);
    image.destroy();
    expect(getTexture(root as any)).toBeNull();
  });

  test('each view has its own tiles and fades', () => {
    const clock = createClock(500);
    const root = createTile(0);
    const child = createTile(1, 0, root);
    const tiles = [root, child];
    const selections: Record<string, TestTile[]> = {first: [root], second: [child]};
    const {layer, update} = createLayer({rasterFadeDuration: 300, rasterFadeClock: clock}, tiles, selections);
    const getVisible = (viewId: string) => tiles.map(tile => isVisible(layer, tile, viewId));
    expect(getVisible('first')).toEqual([true, false]);
    expect(getVisible('second')).toEqual([false, true]);
    expect(getVisible('another view')).toEqual([false, false]);
    selections.second = [root];
    update();
    expect(getVisible('second')).toEqual([true, true]);
    expect(getFade(layer, child, 'second')).toMatchObject({isDeparting: true, parent: {tile: root}});
    expect(getFade(layer, child, 'first')).toBeNull();
    delete selections.second;
    update();
    expect([...layer.state.refinements.keys()]).toEqual(['first']);
  });

  test('the cache keeps the tiles that fade out, and five times the selected tiles', () => {
    const {layer, clock, update, root, selections, tiles, tileset} = zoomIn();
    clock.set(1000);
    update();
    selections.view = [root];
    update();
    const {refinementConsumer} = layer.state;
    expect(tileset.attachConsumer.mock.calls).toEqual([[refinementConsumer]]);
    const [consumer, selected, used] = tileset.updateConsumer.mock.lastCall!;
    expect([consumer, selected]).toEqual([refinementConsumer, []]);
    expect(new Set(used)).toEqual(new Set([root, ...tiles]));
    expect(tileset.setOptions).toHaveBeenLastCalledWith({maxCacheSize: 5});
    selections.view = Array.from({length: 30}, (_, x) => createTile(5, x));
    update();
    expect(tileset.setOptions).toHaveBeenLastCalledWith({maxCacheSize: 150});
    expect(layer._getTilesetOptions()).toMatchObject({maxCacheSize: 150});
    // A hidden layer keeps its cache.
    selections.view = [];
    update();
    expect(layer._getTilesetOptions()).toMatchObject({maxCacheSize: 150});
  });

  test('a sublayer forgets the fades of a view that left the deck', () => {
    const {layer, update, root, selections} = zoomIn();
    const views: Record<string, TestTile[]> = selections;
    views.other = [root];
    update();
    const {layer: sublayer, draw} = addFadeSublayer(layer, root);
    const getViewIds = () => [...(sublayer.state.drawnRasterFades as Map<string, unknown>).keys()];
    draw('view');
    draw('other');
    expect(getViewIds()).toEqual(['view', 'other']);
    delete views.other;
    update();
    draw('view');
    expect(getViewIds()).toEqual(['view']);
  });

  test('the layers of a tile take new paint functions, and keep an equal zoom', () => {
    const {layer, update} = zoomIn();
    const props = layer.getSubLayerPropsByTile();
    const paint = {getRasterOpacity: () => 1, getRasterColorAdjustments: () => null};
    const zoomPaintGeneration = {zoom: 2.25};
    update({...paint, zoomPaintGeneration} as any);
    expect(layer.getSubLayerPropsByTile()).toEqual({...props, ...paint, zoomPaintGeneration});
    update({zoomPaintGeneration: {zoom: 2.25}} as any);
    expect(layer.getSubLayerPropsByTile().zoomPaintGeneration).toBe(zoomPaintGeneration);
    update({zoomPaintGeneration: {zoom: 2.5}} as any);
    expect(layer.getSubLayerPropsByTile().zoomPaintGeneration).toEqual({zoom: 2.5});
  });

  test('is loaded once the end of all fades has been drawn', () => {
    const {layer, clock, tiles} = zoomIn();
    const [first, second] = tiles.map(tile => addFadeSublayer(layer, tile));
    expect(layer.isLoaded).toBe(false);
    clock.set(799);
    first.draw();
    second.draw();
    expect(layer.isLoaded).toBe(false);
    clock.set(800);
    // The clock is at the end of the fades, and the last frame is not.
    expect(layer.isLoaded).toBe(false);
    first.draw();
    expect(layer.isLoaded).toBe(false);
    second.draw();
    expect(layer.isLoaded).toBe(true);
  });

  test('is loaded with its tiles if deck.gl does not draw them', () => {
    const {layer, tiles} = zoomIn();
    tiles.forEach(tile => addFadeSublayer(layer, tile));
    expect(layer.isLoaded).toBe(false);
    // An application hides the basemap.
    layer.parent = {props: {visible: false}} as any;
    expect(layer.isLoaded).toBe(true);
    layer.parent = null;
    expect(layer.isLoaded).toBe(false);
    // The deck has no view, for example while its canvas is hidden.
    const getViewports = vi.spyOn(layer.context.deck!, 'getViewports').mockReturnValue([]);
    expect(layer.isLoaded).toBe(true);
    getViewports.mockRestore();
    expect(layer.isLoaded).toBe(false);
    // The tiles have no layers.
    tiles.forEach(tile => layer.state.tileLayers.set(tile.id, []));
    expect(layer.isLoaded).toBe(true);
  });

  test('is not loaded while a tile fades out', () => {
    const {layer, clock, update, root, selections, tiles} = zoomIn();
    clock.set(1000);
    update();
    const sublayers = tiles.map(tile => addFadeSublayer(layer, tile));
    sublayers.forEach(sublayer => sublayer.draw());
    expect(layer.isLoaded).toBe(true);
    selections.view = [root];
    update();
    expect(tiles.map(tile => isVisible(layer, tile))).toEqual([true, true]);
    sublayers.forEach(sublayer => sublayer.draw());
    expect(layer.isLoaded).toBe(false);
    clock.set(1300);
    sublayers.forEach(sublayer => sublayer.draw());
    expect(layer.isLoaded).toBe(true);
    update();
    expect(tiles.map(tile => isVisible(layer, tile))).toEqual([false, false]);
  });

  test.each([
    ['a duration of 0', {rasterFadeDuration: 0}],
    ['a terrain', {extensions: [new TerrainExtension()]}]
  ])('tiles do not fade with %s', (_, props) => {
    const {layer, tiles} = zoomIn(props);
    expect(getFade(layer, tiles[0])).toBeNull();
    expect(layer.isLoaded).toBe(true);
  });

  describe('updateState keeps the tile sublayers', () => {
    /** Updates a layer from `oldProps` to `props`, and tells whether deck.gl keeps the sublayers. */
    function updateProps(oldProps: Record<string, unknown>, props: Record<string, unknown>) {
      const tile = createTile(0);
      const {update, updateViews, tileset} = createLayer(oldProps, [tile], {view: [tile]});
      updateViews.mockClear();
      tileset.setOptions.mockClear();
      update(props, {propsChanged: 'changed', propsOrDataChanged: 'changed'});
      const {changeFlags} = updateViews.mock.lastCall![0];
      return {kept: !changeFlags.propsOrDataChanged, updateViews, tileset};
    }
    const keepsTileLayers = (...parameters: Parameters<typeof updateProps>) => updateProps(...parameters).kept;

    test('when only the opacity changes', () => {
      expect(keepsTileLayers({opacity: 1}, {opacity: 0.5})).toBe(true);
    });

    test('when only the duration of the fade changes', () => {
      expect(keepsTileLayers({rasterFadeDuration: 300}, {rasterFadeDuration: 0})).toBe(true);
    });

    test('when only hidden changes, and the tiles are selected again', () => {
      const {kept, updateViews, tileset} = updateProps({hidden: false}, {hidden: true});
      expect(kept).toBe(true);
      expect(tileset.setOptions).toHaveBeenCalledTimes(1);
      const options = expect.objectContaining({visibleMinZoom: Infinity});
      expect(tileset.setOptions).toHaveBeenCalledWith(options, {replace: true});
      // The tileset takes the new option before the tiles are selected in this update, so the
      // layer does not wait for another update to show or hide its tiles.
      const [[optionOrder], [updateOrder]] = [tileset.setOptions, updateViews].map(
        ({mock}) => mock.invocationCallOrder
      );
      expect(optionOrder).toBeLessThan(updateOrder);
    });

    test('when a plain object is made again with the same values', () => {
      expect(keepsTileLayers({parameters: {depthTest: false}}, {parameters: {depthTest: false}})).toBe(true);
    });

    test('not when another prop changes', () => {
      expect(keepsTileLayers({tileSize: 256}, {tileSize: 512})).toBe(false);
      expect(keepsTileLayers({parameters: {depthTest: false}}, {parameters: {depthTest: true}})).toBe(false);
    });
  });
});

describe('raster-fade-duration in a style', () => {
  function renderTile(rasterLayer: any) {
    rasterLayer.context = {device: {type: 'webgl', features: new Set()}};
    return rasterLayer.props.renderSubLayers({
      ...rasterLayer.props,
      ...rasterLayer.getSubLayerProps({id: 'tile'}),
      id: 'test-imagery-tile',
      data: null,
      tile: {index: {x: 0, y: 0, z: 5}, bbox: {west: 0, south: 0, east: 1, north: 1}}
    });
  }

  test.each([
    ["MapLibre's 300 ms", undefined, 300],
    ['the value of the style', {'raster-fade-duration': 0}, 0]
  ])('is %s', (_, paint, duration) => {
    const layer = getRasterLayer(paint);
    expect(layer).toBeInstanceOf(RasterFadeTileLayer);
    expect(layer.props.rasterFadeDuration).toBe(duration);
    // Also without a fade, the extension leaves out the parts of a tile under other tiles.
    const {extensions} = renderTile(layer).props;
    expect(extensions.some((e: any) => e instanceof RasterFadeExtension)).toBe(true);
  });
});
