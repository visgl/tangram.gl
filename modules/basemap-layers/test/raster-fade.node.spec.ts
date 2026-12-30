// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/* eslint-disable import/no-extraneous-dependencies */
import {_TerrainExtension as TerrainExtension} from '@deck.gl/extensions';
import {NullDevice} from '@luma.gl/core/test-utils';
import {describe, expect, test, vi} from 'vitest';
import {getBasemapLayers} from '../src/index.ts';
import {RasterFadeExtension, RasterFadeTileLayer, getRasterFadeValues} from '../src/raster-fade.ts';
import type {RasterFade} from '../src/raster-tile-refinement.ts';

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
function createFade(props: Partial<RasterFade>, texture: unknown = createTexture()): RasterFade {
  const tile: any = {layers: [{props: {image: texture}}]};
  const parent: RasterFade['parent'] = {tile, topLeft: [0, 0.5], scale: 0.5};
  return {start: 1000, duration: 300, parent, isDeparting: false, ...props};
}

/** A stub bitmap sublayer that records its fade uniforms and its requests. */
function createFadeSublayer(props: Record<string, unknown>, deviceType = 'webgl') {
  const calls = {uniforms: null as any, redraws: 0, updates: 0};
  const layer = {
    context: {device: {type: deviceType}},
    props: {image: 'tile-texture', ...props},
    state: {},
    isLoaded: true,
    parent: {setNeedsUpdate: () => calls.updates++},
    setShaderModuleProps: (moduleProps: any) => {
      calls.uniforms = moduleProps.rasterFade;
    },
    setNeedsRedraw: () => {
      calls.redraws++;
    }
  };
  return {layer, calls, draw: () => RasterFadeExtension.prototype.draw.call(layer as any)};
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
    const props = {rasterFadeClock: clock, rasterFade: createFade({}, texture)};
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
    const destroyed = createTexture();
    destroyed.destroy();
    for (const fade of [
      createFade({}, destroyed),
      createFade({}, 'https://tiles.example.com/0/0/0.png'),
      createFade({parent: {tile: {layers: null} as any, topLeft: [0, 0], scale: 0.5}})
    ]) {
      const {uniforms} = draw({rasterFadeClock: createClock(1000), rasterFade: fade});
      expect(uniforms).toMatchObject({parentMix: 0, opacity: 1, rasterFadeParentTexture: 'tile-texture'});
    }
  });

  test('fades a tile without a parent in from transparent', () => {
    const clock = createClock(1150);
    const props = {rasterFadeClock: clock, rasterFade: createFade({parent: null})};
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

  test('draws a tile without a fade at once', () => {
    const calls = draw({rasterFade: null, rasterCoveredCells: [15, 0]});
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
  /** A tile that is loaded and selected, with the layer that `RasterFadeExtension` draws. */
  function createTile(z: number, x = 0, parent: any = null) {
    const tile = {
      index: {x, y: 0, z},
      parent,
      children: [] as unknown[],
      isLoaded: true,
      isSelected: true,
      isVisible: false,
      content: 'image' as string | null,
      layers: [] as ReturnType<typeof createFadeSublayer>['layer'][]
    };
    parent?.children.push(tile);
    return tile;
  }

  /** A tile layer with stub tiles, after its first update. */
  function createLayer(props: Record<string, unknown>, tiles: ReturnType<typeof createTile>[]) {
    const layer: any = new RasterFadeTileLayer({
      id: 'fade',
      data: TILES_URL,
      renderSubLayers: () => null,
      ...props
    });
    layer.context = {deck: {props: {}, getViewports: () => [{id: 'view'}]}};
    layer.initializeState();
    Object.assign(layer.state, {
      normalizedTileColors: false,
      tileset: {
        tiles,
        get selectedTiles() {
          return tiles.filter(tile => tile.isSelected);
        }
      }
    });
    layer._updateTileset = () => layer.state.refinement.update(tiles);
    const update = () =>
      layer.updateState({props: layer.props, oldProps: layer.props, changeFlags: {}});
    update();
    return {layer: layer as RasterFadeTileLayer, update};
  }

  /** Attaches a tile's drawing sublayer, as `renderLayers` does. */
  function addFadeSublayer(layer: RasterFadeTileLayer, tile: ReturnType<typeof createTile>) {
    const sublayer = createFadeSublayer({
      ...layer.props,
      ...layer.getSubLayerPropsByTile(tile as any),
      image: createTexture()
    });
    tile.layers = [sublayer.layer];
    return sublayer;
  }

  /** A layer after a zoom in from one tile to two of its children, at 500 ms on its clock. */
  function zoomIn(props: Record<string, unknown> = {}) {
    const clock = createClock(500);
    const root = createTile(0);
    const tiles = [root];
    const {layer, update} = createLayer(
      {rasterFadeDuration: 300, rasterFadeClock: clock, ...props},
      tiles
    );
    root.isSelected = false;
    tiles.push(createTile(1, 0, root), createTile(1, 1, root));
    update();
    return {layer, update, clock, root, tiles: tiles.slice(1)};
  }

  test('the layers of a tile take its fade, its covered parts and the opacity', () => {
    const {layer, clock, update, root, tiles} = zoomIn();
    const props = layer.getSubLayerPropsByTile(tiles[1] as any) as any;
    expect(props).toEqual({
      rasterFade: {
        start: 500,
        duration: 300,
        parent: {tile: root, topLeft: [0.5, 0], scale: 0.5},
        isDeparting: false
      },
      rasterCoveredCells: [0, 0],
      opacity: 1
    });
    clock.set(700);
    update();
    // The same object, so that `TileLayer` does not clone the tile's layers at every render.
    expect(layer.getSubLayerPropsByTile(tiles[1] as any)).toBe(props);
    clock.set(800);
    update();
    expect(layer.getSubLayerPropsByTile(tiles[1] as any)).toEqual({...props, rasterFade: null});
  });

  test('a tile takes a new opacity without a new fade', () => {
    const {layer, tiles} = zoomIn();
    const props = layer.getSubLayerPropsByTile(tiles[0] as any) as any;
    (layer as any).props = {...layer.props, opacity: 0.5};
    const next = layer.getSubLayerPropsByTile(tiles[0] as any) as any;
    expect(next).toEqual({...props, opacity: 0.5});
    expect(next.rasterFade).toBe(props.rasterFade);
    expect(layer.getSubLayerPropsByTile(tiles[0] as any)).toBe(next);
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
    // Below the lowest zoom level of the source, the tiles have no layers.
    tiles.forEach(tile => {
      tile.layers = [];
    });
    expect(layer.isLoaded).toBe(true);
  });

  test('is not loaded while a tile fades out', () => {
    const {layer, clock, update, root, tiles} = zoomIn();
    clock.set(1000);
    update();
    tiles.forEach(tile => addFadeSublayer(layer, tile).draw());
    expect(layer.isLoaded).toBe(true);
    root.isSelected = true;
    tiles.forEach(tile => {
      tile.isSelected = false;
    });
    update();
    expect(tiles.map(tile => tile.isVisible)).toEqual([true, true]);
    const sublayers = tiles.map(tile => addFadeSublayer(layer, tile));
    sublayers.forEach(sublayer => sublayer.draw());
    expect(layer.isLoaded).toBe(false);
    clock.set(1300);
    sublayers.forEach(sublayer => sublayer.draw());
    expect(layer.isLoaded).toBe(true);
    update();
    expect(tiles.map(tile => tile.isVisible)).toEqual([false, false]);
  });

  test.each([
    ['a duration of 0', {rasterFadeDuration: 0}],
    ['a terrain', {extensions: [new TerrainExtension()]}]
  ])('tiles do not fade with %s', (_, props) => {
    const {layer, tiles} = zoomIn(props);
    expect(layer.getSubLayerPropsByTile(tiles[0] as any)).toMatchObject({rasterFade: null});
    expect(layer.isLoaded).toBe(true);
  });

  test('a tile that has not loaded takes no props', () => {
    const {layer, tiles} = zoomIn();
    expect(layer.getSubLayerPropsByTile({...tiles[0], content: null} as any)).toBeNull();
  });

  test('finalizeState works before the tile layer is initialized', () => {
    const layer = new RasterFadeTileLayer({id: 'uninitialized'});
    expect(layer.state).toBeUndefined();
    expect(() => layer.finalizeState()).not.toThrow();
  });

  describe('updateState keeps the tile sublayers', () => {
    /** Runs `updateState` from `oldProps` to `props`, and tells whether the tile kept its layers. */
    function keepsTileLayers(oldProps: Record<string, unknown>, props: Record<string, unknown>) {
      const tile = {...createTile(0), layers: ['tile-layer']};
      const options: unknown[] = [];
      const calls: string[] = [];
      const layer: any = createLayer({}, [tile as any]).layer;
      Object.assign(layer.state.tileset, {
        setOptions: (value: unknown) => {
          options.push(value);
          calls.push('setOptions');
        },
        reloadAll: () => {}
      });
      layer._updateTileset = () => calls.push('updateTileset');
      layer._getTilesetOptions = () => ({hidden: props.hidden});
      layer.updateState({
        props: {...layer.props, ...props},
        oldProps: {...layer.props, ...oldProps},
        changeFlags: {propsChanged: 'changed', propsOrDataChanged: 'changed', dataChanged: false, updateTriggersChanged: false}
      });
      return {kept: tile.layers !== null, options, calls};
    }

    test('when only the opacity changes', () => {
      expect(keepsTileLayers({opacity: 1}, {opacity: 0.5}).kept).toBe(true);
    });

    test('when only the duration of the fade changes', () => {
      expect(keepsTileLayers({rasterFadeDuration: 300}, {rasterFadeDuration: 0}).kept).toBe(true);
    });

    test('when only hidden changes, and the tiles are selected again', () => {
      const {kept, options, calls} = keepsTileLayers({hidden: false}, {hidden: true});
      expect(kept).toBe(true);
      expect(options).toEqual([{hidden: true}]);
      // The tileset takes the new option before the tiles are selected in this update, so the
      // layer does not wait for another update to show or hide its tiles.
      expect(calls).toEqual(['setOptions', 'updateTileset']);
    });

    test('when a plain object is made again with the same values', () => {
      expect(keepsTileLayers({parameters: {depthTest: false}}, {parameters: {depthTest: false}}).kept).toBe(true);
    });

    test('not when another prop changes', () => {
      expect(keepsTileLayers({tileSize: 256}, {tileSize: 512}).kept).toBe(false);
      expect(keepsTileLayers({parameters: {depthTest: false}}, {parameters: {depthTest: true}}).kept).toBe(false);
    });
  });
});

describe('raster-fade-duration in a style', () => {
  function renderTile(rasterLayer: any) {
    rasterLayer.context = {device: {type: 'webgl'}};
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
