// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {
  LayerManager,
  WebMercatorViewport,
  _GlobeViewport as GlobeViewport,
  type Layer,
  type LayerContext,
  type Viewport
} from '@deck.gl/core';
import {PathStyleExtension} from '@deck.gl/extensions';
import {BitmapLayer} from '@deck.gl/layers';
import {NullDevice} from '@luma.gl/core/test-utils';
import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest';
import {DrapedPathLayer, DrapedPolygonLayer} from '../src/draped-geometry';
import {FillOutlineLayer} from '../src/fill-outline-layer';
import {getBasemapLayers} from '../src/globe-layers';
import {createSharedDemTileset} from '../src/hillshade-layer';
import {ProjectedBitmapLayer} from '../src/projected-bitmap-layer';
import {
  getDrawBearing,
  getDrawView,
  getPassZoom,
  redrawCovers,
  requestFadeFrame,
  TerrainCoverExtension,
  TerrainCoverUpdater,
  TerrainSurfaceExtension
} from '../src/terrain-cover';
import {addTerrainExtensions} from '../src/terrain-layer';

const getView = (zoom: number, props: object = {}) =>
  new WebMercatorViewport({id: 'main', width: 256, height: 256, longitude: 10, latitude: 45, zoom, ...props});

/** The viewport that deck.gl gives to a cover: it has a zoom of its own. */
const getCoverViewport = (zoom: number, latitude = 45.2) =>
  new WebMercatorViewport({
    id: 'main',
    width: 1024,
    height: 1024,
    longitude: 10.3,
    latitude,
    zoom,
    orthographic: true
  });

let viewport: Viewport;
let layers: Layer[];
let context: LayerContext;
let updater: TerrainCoverUpdater;
let covers: ReturnType<typeof createCover>[];
/** The ids of the covers that each frame draws. */
let frames: string[][];
let isUpdateNeeded: boolean;

/** A layer of the deck. */
function createLayer(terrainDrawMode: string, prototype: object = Object.prototype, id = 'layer'): Layer {
  return Object.assign(Object.create(prototype), {
    id,
    props: {},
    state: {terrainDrawMode},
    context,
    setShaderModuleProps: () => {}
  });
}

/** A cover of deck.gl, for a tile of zoom 14 with a distance in tiles from the center of the view. */
function createCover(column: number, row = 0) {
  const [x, y] = [8647 + column, 5893 + row];
  const id = `${column}/${row}`;
  const targetLayer = {id, context, props: {tile: {id, index: {x, y, z: 14}}}} as any;
  return {isDirty: true, isActive: true, layers: ['layer'], targetLayer, renderViewport: getCoverViewport(15)};
}

/** The terrain props of a layer that draws into a cover. */
const COVER = {dummyHeightMap: {}, terrainSkipRender: false};

const getOptions = (view: Viewport, terrain?: object) => ({
  shaderModuleProps: {project: {viewport: view, devicePixelRatio: 1}, terrain}
});

/** The zoom that the draped layers draw the covers with. */
const getCoverZoom = () => getPassZoom(context, {viewport: getCoverViewport(15), renderPass: 'terrain-cover-a'} as any);

const coverExtension = new TerrainCoverExtension();
const surfaceExtension = new TerrainSurfaceExtension();

/** Draws the draped layers into a cover. A cover stays as it is where a layer does not draw. */
function drawCover(cover: (typeof covers)[number], terrain: object = COVER): void {
  for (const layer of layers) {
    const options = getOptions(cover.renderViewport, terrain);
    coverExtension.draw.call(layer, options);
    if (layer === layers[2]) getDrawBearing(layer, options);
  }
}

/** Updates the terrain layer and draws a frame, as deck.gl does. */
async function drawFrame(view = viewport, waitingTiles = new Set<string>()): Promise<void> {
  viewport = view;
  isUpdateNeeded = false;
  updater.update();
  updater.redrawOldCovers(waitingTiles);
  const dirtyCovers = covers.filter(({isDirty}) => isDirty);
  for (const cover of dirtyCovers) {
    drawCover(cover);
    cover.isDirty = false;
  }
  for (const terrainCover of covers) {
    surfaceExtension.draw.call(terrainCover.targetLayer, {shaderModuleProps: {terrain: {terrainCover}}});
  }
  frames.push(dirtyCovers.map(({targetLayer}) => targetLayer.id));
  // The frame ends.
  await Promise.resolve();
}

/** Draws the frames that the updater asks for. */
async function drawNextFrames(): Promise<void> {
  while (isUpdateNeeded) {
    await drawFrame();
  }
}

/** The covers of the frames since the last call. */
const takeFrames = () => frames.splice(0);

beforeEach(() => {
  vi.useFakeTimers();
  viewport = getView(12.3);
  frames = [];
  isUpdateNeeded = false;
  const layerManager = {getViewports: () => [viewport], getLayers: () => layers};
  context = {
    layerManager,
    get viewport() {
      return viewport;
    }
  } as any;
  layers = [createLayer('drape'), createLayer('offset'), createLayer('drape', BitmapLayer.prototype)];
  covers = [createCover(0), createCover(1)];
  const terrainLayer = {
    context,
    getCurrentLayer: () => terrainLayer,
    setNeedsUpdate: () => {
      isUpdateNeeded = true;
    }
  } as any;
  updater = new TerrainCoverUpdater(terrainLayer);
});

afterEach(() => {
  updater.finalize();
  vi.useRealTimers();
});

describe('TerrainCoverUpdater', () => {
  /** Waits, and draws the frames that the updater asks for meanwhile. */
  async function wait(milliseconds: number): Promise<void> {
    vi.advanceTimersByTime(milliseconds);
    await drawNextFrames();
  }

  test('the covers show the zoom of the first view at once', async () => {
    await drawFrame();
    expect(getCoverZoom()).toBe(12.3);
    await wait(1000);
    expect(takeFrames()).toEqual([['0/0', '1/0']]);
  });

  test('a map that zooms draws its covers again when it stops', async () => {
    await drawFrame();
    takeFrames();
    for (const zoom of [12.32, 12.36, 12.4]) {
      await drawFrame(getView(zoom));
      await wait(150);
      expect(getCoverZoom()).toBe(12.3);
    }
    expect(takeFrames()).toEqual([[], [], []]);
    await wait(100);
    expect(getCoverZoom()).toBe(12.4);
    expect(takeFrames()).toEqual([['0/0'], ['1/0']]);
    await wait(1000);
    expect(takeFrames()).toEqual([]);
  });

  test('a map that zooms draws its covers again at a style zoom step, where the paint changes', async () => {
    await drawFrame();
    takeFrames();
    await drawFrame(getView(12.51));
    expect(getCoverZoom()).toBe(12.51);
    await wait(1000);
    expect(takeFrames()).toEqual([['0/0'], ['1/0']]);
  });

  test('a map that turns draws only the paint that turns with the view again, when it stops', async () => {
    const getCoverBearing = () => getDrawBearing(layers[2], getOptions(getCoverViewport(15), COVER));
    await drawFrame();
    expect(getCoverBearing()).toBe(0);
    takeFrames();
    for (const bearing of [20, 40, 60]) {
      await drawFrame(getView(12.3, {bearing}));
      await wait(150);
      expect(getCoverBearing()).toBe(0);
    }
    expect(takeFrames()).toEqual([[], [], []]);
    await wait(100);
    expect(getCoverBearing()).toBe(60);
    expect(takeFrames()).toEqual([['0/0'], ['1/0']]);
    // Without such paint, the covers are the same for each bearing.
    layers.pop();
    covers.forEach(cover => {
      cover.renderViewport = getCoverViewport(15);
      cover.isDirty = true;
    });
    await drawFrame();
    takeFrames();
    await drawFrame(getView(12.3, {bearing: 80}));
    await wait(1000);
    expect(takeFrames()).toEqual([[]]);
  });

  test('covers that hold only images are the same at each zoom', async () => {
    layers.splice(0, 2);
    await drawFrame();
    takeFrames();
    await drawFrame(getView(12.8));
    await wait(1000);
    expect(takeFrames()).toEqual([[]]);
  });

  test('covers that hold an image whose paint depends on the zoom are drawn again when the map stops', async () => {
    const image = Object.create(layers[2], {props: {value: {getRasterOpacity: () => 1}}});
    layers.splice(0, layers.length, image);
    await drawFrame();
    takeFrames();
    await drawFrame(getView(12.4));
    await wait(1000);
    expect(takeFrames()).toEqual([[], ['0/0'], ['1/0']]);
  });

  // For example, a line whose width is 0 at the first zoom.
  test('covers whose layers do not show at their zoom are drawn again when the map stops', async () => {
    layers.length = 0;
    const filterCovers = () => {
      for (const {renderViewport} of covers) {
        getPassZoom(context, {viewport: renderViewport, renderPass: 'terrain-cover-a'} as any);
      }
    };
    await drawFrame();
    filterCovers();
    takeFrames();
    await drawFrame(getView(12.4));
    await wait(1000);
    expect(takeFrames()).toEqual([[], ['0/0'], ['1/0']]);
  });

  test('an update without a change of the view does not delay the covers', async () => {
    await drawFrame();
    await drawFrame(getView(12.4));
    for (let update = 0; update < 5; update++) {
      await wait(50);
      await drawFrame();
    }
    expect(getCoverZoom()).toBe(12.4);
  });

  test('a map that only moves, or comes back to its zoom and bearing, keeps its covers', async () => {
    await drawFrame();
    takeFrames();
    await drawFrame(getView(12.3, {longitude: 11, pitch: 40}));
    await drawFrame(getView(12.35, {bearing: 10}));
    await drawFrame(getView(12.3));
    await wait(1000);
    expect(takeFrames()).toEqual([[], [], []]);
  });

  // The next view of a map that zooms comes after a frame that takes longer than the delay.
  test('a slow frame is not a stop of the map', async () => {
    await drawFrame();
    takeFrames();
    for (const zoom of [12.32, 12.36, 12.4]) {
      const frame = drawFrame(getView(zoom));
      vi.advanceTimersByTime(400);
      await frame;
    }
    expect(takeFrames()).toEqual([[], [], []]);
    await wait(200);
    expect(takeFrames()).toEqual([['0/0'], ['1/0']]);
  });

  test('after a zoom step, each frame draws an eighth of the covers, from the center of the view outward', async () => {
    covers = Array.from({length: 20}, (_, index) => createCover(19 - index));
    await drawFrame();
    expect(takeFrames()[0]).toHaveLength(20);
    await drawFrame(getView(12.51));
    await drawNextFrames();
    const drawn = takeFrames();
    expect(drawn.map(({length}) => length)).toEqual([3, 3, 3, 3, 3, 3, 2]);
    const distances = drawn.map(ids => ids.map(id => Number(id.split('/')[0])).sort((a, b) => a - b));
    expect(distances.flat()).toEqual(Array.from({length: 20}, (_, index) => index));
    await wait(1000);
    expect(takeFrames()).toEqual([]);
  });

  test('the covers that wait longest come first', async () => {
    covers = Array.from({length: 16}, (_, index) => createCover(index));
    await drawFrame();
    takeFrames();
    // The map comes to the next style zoom step before all covers show the last one.
    for (const zoom of [12.51, 12.6, 12.76, 12.8, 13.01, 13.1, 13.26, 13.3]) {
      await drawFrame(getView(zoom));
    }
    expect(new Set(takeFrames().flat()).size).toBe(16);
  });

  test('a cover that is new, or that deck.gl draws again, does not wait', async () => {
    covers = Array.from({length: 16}, (_, index) => createCover(index));
    await drawFrame();
    takeFrames();
    covers.push(createCover(20), createCover(21));
    covers[0].isDirty = true;
    await drawFrame(getView(12.51));
    await drawNextFrames();
    const [first, ...others] = takeFrames();
    expect(first).toEqual(['0/0', '1/0', '2/0', '20/0', '21/0']);
    expect(others.flat().sort()).toEqual(covers.slice(3, 16).map(({targetLayer}) => targetLayer.id).sort());
  });

  test('the cover of a tile that waits for its smaller tiles is not drawn again', async () => {
    await drawFrame();
    takeFrames();
    await drawFrame(getView(12.51), new Set(['0/0']));
    expect(takeFrames()).toEqual([['1/0']]);
    // The updater asks for the frame of the smaller tiles.
    expect(isUpdateNeeded).toBe(true);
  });

  test('a pick does not make a cover new', async () => {
    await drawFrame();
    takeFrames();
    await drawFrame(getView(12.51));
    covers.forEach(cover => drawCover(cover, {...COVER, isPickingCover: true}));
    await drawNextFrames();
    expect(takeFrames()).toEqual([['0/0'], ['1/0']]);
  });

  test('a pick of one tile after an update does not change the order of the covers', async () => {
    covers = Array.from({length: 16}, (_, index) => createCover(index));
    await drawFrame();
    takeFrames();
    viewport = getView(12.51);
    // `Deck.setProps` updates the layers before the next frame.
    updater.update();
    updater.redrawOldCovers(new Set());
    const terrain = {terrainCover: covers[15], isPicking: true};
    surfaceExtension.draw.call(covers[15].targetLayer, {shaderModuleProps: {terrain}});
    await drawFrame();
    expect(takeFrames()).toEqual([['0/0', '1/0', '2/0', '3/0']]);
  });

  test('a pick finds the layers in a cover as they show, also in one that waits', async () => {
    await drawFrame();
    await drawFrame(getView(12.51));
    const zooms = covers.map(({renderViewport}) => {
      const options = getOptions(renderViewport, {...COVER, isPickingCover: true});
      const filterContext = {viewport: renderViewport, renderPass: 'terrain-cover-picking-a', isPicking: true};
      return [getDrawView(layers[0], options).viewport.zoom, getPassZoom(context, filterContext as any)];
    });
    expect(zooms).toEqual([[12.51, 12.51], [12.3, 12.3]]);
  });

  describe('a layer that changes its paint after a zoom step', () => {
    // One vector tile can cover the view.
    const index = {x: 4323, y: 2946, z: 13};
    let tileLayer: any;

    beforeEach(() => {
      const sublayers = [createLayer('drape', undefined, 'sublayer'), layers[1]];
      tileLayer = {isComposite: true, context, getSubLayers: () => sublayers};
    });

    test('draws its covers in turns', async () => {
      covers.push(createCover(-1));
      covers.forEach((cover, index) => cover.layers.push(...(index === 1 ? [] : ['sublayer'])));
      await drawFrame();
      takeFrames();
      redrawCovers(tileLayer, index);
      expect(isUpdateNeeded).toBe(false);
      await Promise.resolve();
      await drawNextFrames();
      expect(takeFrames()).toEqual([['0/0'], ['-1/0']]);
    });

    // The layer gets its paint in a later frame than its covers get their zoom.
    test('also draws a cover that left the view, when it shows again', async () => {
      covers.forEach(cover => cover.layers.push('sublayer'));
      await drawFrame();
      await drawFrame(getView(12.51));
      await drawNextFrames();
      takeFrames();
      const [cover] = covers.splice(0, 1);
      await drawFrame();
      redrawCovers(tileLayer, index);
      await Promise.resolve();
      await drawNextFrames();
      expect(takeFrames()).toEqual([[]]);
      covers.push(cover);
      await drawFrame();
      await drawNextFrames();
      expect(takeFrames()).toEqual([[], ['0/0']]);
    });
  });

  test('a fade in a cover asks for frames until it is complete', async () => {
    const clock = {isFading: true};
    const draw = coverExtension.draw;
    vi.spyOn(coverExtension, 'draw').mockImplementation(function drawFading(this: Layer, options: any) {
      draw.call(this, options);
      if (clock.isFading && this === layers[0]) requestFadeFrame(this, options);
    });
    await drawFrame();
    for (let frame = 0; frame < 4; frame++) {
      expect(isUpdateNeeded).toBe(true);
      await drawFrame();
    }
    // Each frame draws one of the two covers.
    expect(takeFrames()).toEqual([['0/0', '1/0'], ['0/0'], ['1/0'], ['0/0'], ['1/0']]);
    clock.isFading = false;
    await drawNextFrames();
    expect(takeFrames()).toEqual([['0/0'], ['1/0']]);
  });

  test('the layers draw the covers of deck.gl as they are after the terrain is gone', async () => {
    await drawFrame();
    await drawFrame(getView(12.35));
    updater.finalize();
    await wait(1000);
    expect(getCoverZoom()).toBe(15);
  });

  test('the last frame before the terrain is gone asks for no other frame', async () => {
    const frame = drawFrame(viewport, new Set(['0/0']));
    updater.finalize();
    await frame;
    expect(isUpdateNeeded).toBe(false);
  });

  test('a basemap that replaces another one keeps the view of the covers', async () => {
    await drawFrame();
    // deck.gl makes the new layers before it finalizes the old ones.
    const nextUpdater = new TerrainCoverUpdater({context, getCurrentLayer: () => null} as any);
    nextUpdater.update();
    updater.finalize();
    expect(getCoverZoom()).toBe(12.3);
    nextUpdater.finalize();
    expect(getCoverZoom()).toBe(15);
  });
});

describe('requestFadeFrame', () => {
  test('a layer that is not in a cover draws again as usual', async () => {
    await drawFrame();
    const setNeedsRedraw = vi.fn();
    const [draped, raised] = layers.map(layer => Object.assign(layer, {setNeedsRedraw}));
    // The pass of the view does not show a draped layer.
    requestFadeFrame(draped, getOptions(viewport, {...COVER, terrainSkipRender: true}));
    expect(setNeedsRedraw).not.toHaveBeenCalled();
    requestFadeFrame(raised, getOptions(viewport, COVER));
    expect(setNeedsRedraw).toHaveBeenCalledTimes(1);
    // The terrain of the application has no updater.
    updater.finalize();
    requestFadeFrame(draped, getOptions(getCoverViewport(15), COVER));
    expect(setNeedsRedraw).toHaveBeenCalledTimes(2);
  });
});

describe('TerrainCoverExtension', () => {
  const extension = new TerrainCoverExtension();

  /** Draws a layer into two covers, as a pick does: deck.gl does not select their viewports. */
  function pick(layer: any): void {
    for (const zoom of [14, 15]) {
      extension.draw.call(layer, getOptions(getCoverViewport(zoom), COVER));
      expect(layer.internalState.viewport.zoom).toBe(zoom);
    }
  }

  test('a layer has its viewport again after a pick, or the one that the deck gave it meanwhile', async () => {
    updater.update();
    const layer = Object.assign(createLayer('drape'), {
      internalState: {viewport},
      setShaderModuleProps: vi.fn()
    }) as any;
    pick(layer);
    pick(layer);
    await Promise.resolve();
    expect(layer.internalState.viewport).toBe(viewport);
    const nextViewport = getView(13);
    pick(layer);
    layer.internalState.viewport = nextViewport;
    await Promise.resolve();
    expect(layer.internalState.viewport).toBe(nextViewport);
    pick(layer);
    layer.internalState.viewport = viewport;
    pick(layer);
    await Promise.resolve();
    expect(layer.internalState.viewport).toBe(viewport);
  });
});

describe.each([
  ['globe', new GlobeViewport({id: 'main', width: 256, height: 256, longitude: 10, latitude: 45, zoom: 10})],
  // A `GlobeView` with this `resolution` is flat from zoom 12.
  ['flat view with a resolution', getView(13, {resolution: 1})]
])('a layer of a %s', (_name, view) => {
  const path = [[10, 45], [10.1, 45], [10.1, 45.1], [10, 45]];
  const pathProps = {data: [path], getPath: (d: unknown) => d, coordinateSystem: 'lnglat'};
  let manager: LayerManager;

  beforeEach(() => {
    manager = new LayerManager(new NullDevice({}), {viewport: view});
  });

  afterEach(() => {
    manager.setLayers([]);
    manager.finalize();
  });

  /** Whether each change of the viewport makes the deck draw another frame. */
  function needsNextFrames(layer: Layer): boolean[] {
    manager.setLayers([layer]);
    layer.activateViewport(getCoverViewport(12));
    return [
      // The tile of the layer has covers at more than one latitude.
      () => layer.activateViewport(getCoverViewport(12, 45.3)),
      () => layer.activateViewport(view),
      () => {
        layer.activateViewport(getCoverViewport(12));
        // `Deck.setProps` does this.
        manager.setViewports([view], [{id: 'main'} as any]);
        manager.updateLayers();
      }
    ].map(changeViewport => {
      layer.getNeedsRedraw({clearRedrawFlags: true});
      changeViewport();
      return Boolean(layer.getNeedsRedraw());
    });
  }

  test.each([
    ['polygons', DrapedPolygonLayer, {data: [path], getPolygon: (d: unknown) => d}],
    ['lines', DrapedPathLayer, pathProps],
    ['dashed lines', DrapedPathLayer, {
      ...pathProps,
      getDashArray: [2, 1],
      extensions: [new PathStyleExtension({dash: true, dashMode: 'path'})]
    }],
    ['outlines', FillOutlineLayer, pathProps],
    ['images', ProjectedBitmapLayer, {bounds: [10, 45, 10.1, 45.1]}]
  ] as [string, new (props: object) => Layer, object][])(
    'keeps the geometry of its covers when it is draped on a terrain: %s',
    (_type, LayerClass, props) => {
      const draped = addTerrainExtensions(new LayerClass({id: 'draped', ...props}), {
        type: 'webgpu',
        isTextureFormatRenderable: () => true
      });
      expect(needsNextFrames(draped)).toEqual([false, false, false]);
      expect(needsNextFrames(new LayerClass({id: 'flat', ...props})).slice(1)).toEqual([true, true]);
    }
  );
});

describe('a style zoom step', () => {
  const sources: any = {
    dem: {type: 'raster-dem', tiles: ['https://dem.test/{z}/{x}/{y}.png'], maxzoom: 8},
    image: {type: 'image', url: 'https://dem.test/image.png', coordinates: [[9, 46], [11, 46], [11, 44], [9, 44]]}
  };
  const loadOptions: any = {fetch: () => new Promise(() => {})};

  test.each([
    ['hillshade', 'dem', {'hillshade-exaggeration': 0.7}],
    ['color-relief', 'dem', {'color-relief-color': ['interpolate', ['linear'], ['elevation'], 0, 'red', 9, 'blue']}],
    ['raster', 'image', {'raster-saturation': 0.5}]
  ])('does not change a %s layer that has the same paint at each zoom', (type, source, paint) => {
    const manager = new LayerManager(new NullDevice({}), {viewport: getView(9)});
    const tilesets: any = new Map([[sources.dem, createSharedDemTileset(sources.dem, loadOptions)]]);
    const styleDefinition: any = {version: 8, sources, layers: [{id: type, type, source, paint}]};
    const [layer, nextLayer] = [9.2, 9.3].map(
      zoom => getBasemapLayers({styleDefinition, zoom, loadOptions, tilesets})[0] as Layer
    );
    const updateState = vi.spyOn(nextLayer, 'updateState');
    manager.setLayers([layer]);
    manager.setLayers([nextLayer]);
    expect(nextLayer.internalState).toBe(layer.internalState);
    expect(updateState).not.toHaveBeenCalled();
    manager.setLayers([]);
    manager.finalize();
  });
});

describe('getDrawView', () => {
  test.each([
    [13, 12.3],
    [15, 12.3],
    // deck.gl has another projection mode from zoom 12.
    [12, 11.2],
    [11, 12.3]
  ])('a cover with zoom %d shows the same box at the zoom of the view, %d', (coverZoom, zoom) => {
    viewport = getView(zoom);
    updater.update();
    const coverViewport = getCoverViewport(coverZoom);
    const view = getDrawView(layers[0], getOptions(coverViewport, COVER));
    expect(view.viewport.zoom).toBe(zoom);
    expect(view.viewport.width * view.pixelRatio!).toBeCloseTo(1024, 6);
    view.viewport.getBounds().forEach((value, index) => {
      expect(value).toBeCloseTo(coverViewport.getBounds()[index], 6);
    });
    expect(view.viewport.projectionMode).toBe(coverViewport.projectionMode);
    expect(getDrawView(layers[0], getOptions(coverViewport, COVER))).toBe(view);
  });

  test('all other passes have their own viewport', () => {
    updater.update();
    const coverViewport = getCoverViewport(15);
    const screenPass = getOptions(viewport, {...COVER, terrainSkipRender: true});
    expect(getDrawView(layers[0], screenPass)).toEqual({viewport, pixelRatio: 1});
    expect(getDrawView(layers[0], getOptions(viewport))).toEqual({viewport, pixelRatio: 1});
    // A layer at the height of the terrain is not in the covers.
    expect(getDrawView(layers[1], getOptions(coverViewport, COVER)).viewport).toBe(coverViewport);
    const filterContext = {viewport: coverViewport, renderPass: 'screen'} as any;
    expect(getPassZoom(context, filterContext)).toBe(15);
    viewport = getView(12.3, {bearing: 25});
    expect(getDrawBearing(layers[0], screenPass)).toBe(25);
  });
});
