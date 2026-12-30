// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// deck.gl-community
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {Deck, MapView} from '@deck.gl/core';
import {TextLayer} from '@deck.gl/layers';
import {Model} from '@luma.gl/engine';
import {webgl2Adapter} from '@luma.gl/core/webgl';
import {expression as styleExpression, latest} from '@maplibre/maplibre-gl-style-spec';
import mvtWorkerUrl from '@loaders.gl/tiles/mvt/mvt-worker.js?url';
import * as maplibregl from 'maplibre-gl';
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import {BasemapLayer, BasemapLoadError} from '../../src/index';
import type {GlyphStore} from '../../src/glyph-store';
import {MVTLabelLayer} from '../../src/mvt-label-layer';
import {
  type MapLibreRenderOptions,
  renderMapLibreScene
} from '../../../../dev/basemap-conformance/src/maplibre';
import {createStableFrameWait, type StableFrameOptions} from '../stable-frame';
import {fromFixtureUrl} from './fixtures';
import {VIEWPORT, type ReferenceScene} from './scenes';

// Both renderers parse tiles in workers served by the test server. MapLibre resolves its worker
// relative to its bundle, which the dependency optimizer moves; loaders.gl defaults to a CDN copy.
maplibregl.setWorkerUrl(maplibreWorkerUrl);

/** One render of a scene. */
export type Render = {
  /** RGBA pixels composited on white, `VIEWPORT.width` by `VIEWPORT.height` times the pixel ratio. */
  pixels: Uint8ClampedArray;
  /** The text of every label the renderer drew (after collision). */
  labels: string[];
  /** Fixture URLs the renderer requested. */
  requests: string[];
  /** Requests that left the page origin, or fixtures that were missing. */
  problems: string[];
  /**
   * Milliseconds until the render was complete. For `BasemapLayer`, both its draws and the font
   * atlases built between them, or its only draw with `hasOneDraw` (see `renderBasemapLayer`).
   */
  duration: number;
  /**
   * `BasemapLayer` only: milliseconds of its first draw alone, from empty font atlases. Not set for a
   * render with `hasOneDraw`.
   */
  firstDrawDuration?: number;
  /** `BasemapLayer` only: primitive layers and model draws of the frame read back. */
  layers?: number;
  draws?: number;
  /**
   * `BasemapLayer` only: the cache keys of the fonts whose atlas its second draw built or grew
   * itself, with characters in the order its tiles loaded, instead of drawing from the atlas built
   * with them sorted (see `resetFontAtlases`). Empty when the frame does not depend on that order.
   */
  unsortedFontAtlases?: string[];
};

/** Milliseconds a render may take. `VITE_REFERENCE_RENDER_TIMEOUT` raises it on a busy machine. */
const RENDER_TIMEOUT = Number((import.meta as any).env?.VITE_REFERENCE_RENDER_TIMEOUT) || 60_000;

function createContainer(): HTMLDivElement {
  const container = document.createElement('div');
  container.style.cssText = `position: absolute; left: 0; top: 0; width: ${VIEWPORT.width}px; height: ${VIEWPORT.height}px;`;
  document.body.append(container);
  return container;
}

/** Options of a render. */
export type RenderOptions = {
  /** Device pixel ratio: the pixels are `VIEWPORT` times this. Default 1. */
  pixelRatio?: number;
  /** Camera pitch, in degrees. Default 0. */
  pitch?: number;
  /** Camera bearing, in degrees. Default 0. */
  bearing?: number;
};

/** Options of a `BasemapLayer` render. */
export type BasemapLayerRenderOptions = RenderOptions & {
  /**
   * Whether to draw the scene one time, for a style without text: the second draw only gives the
   * font atlases a fixed order. The render fails if a layer has a font atlas. Default false.
   */
  hasOneDraw?: boolean;
  /** Whether the view shows copies of the world, as MapLibre GL JS does. Default false. */
  repeat?: boolean;
  /**
   * Runs once the render read back is read, before the deck is finalized: to move the view, say.
   * The deck draws no frame by itself then; `waitForStableFrame` makes it draw every frame until
   * the wait resolves, with the checks of the render, and resolves with the frame composited on
   * white.
   */
  onRendered?: (
    deck: Deck<any>,
    waitForStableFrame: (options: StableFrameOptions) => Promise<ImageData>
  ) => Promise<void>;
};

/**
 * Renders a scene with MapLibre GL JS and reads back the placed labels. The renderer lives in
 * `dev/basemap-conformance`, where other renderers' harnesses can share it.
 */
export function renderMapLibre(
  style: any,
  scene: ReferenceScene,
  options: RenderOptions & Pick<MapLibreRenderOptions, 'elevation'> = {}
): Promise<Render> {
  return renderMapLibreScene(
    {maplibregl, styleSpec: {expression: styleExpression, latest}},
    style,
    scene,
    {
      ...options,
      width: VIEWPORT.width,
      height: VIEWPORT.height
    }
  );
}

/** A label layer whose icons are not pickable, so that a pick means its text was drawn. */
class ProbeLabelLayer extends MVTLabelLayer {
  static layerName = 'ProbeLabelLayer';

  renderIconLayers(...args: any[]) {
    return (super.renderIconLayers as any)(...args).map((layer: any) =>
      layer.clone({pickable: false})
    );
  }
}

/**
 * The glyph store of each `glyphs` URL while `renderBasemapLayer` draws a scene, shared by its two
 * draws. `BasemapLayer` makes a new store each time it loads a style, and keys its font atlases by
 * the store, so the read-back draw would find none of the atlases built from the first draw's.
 */
let sharedGlyphStores: Map<string, GlyphStore> | null = null;

/**
 * `BasemapLayer` with only its label text pickable, so that the labels left after collision can be
 * read back by picking. Drawing is unchanged.
 */
class ProbeBasemapLayer extends BasemapLayer {
  static layerName = 'ProbeBasemapLayer';

  // Takes the glyph store of the render's other draw at the same URL (see `sharedGlyphStores`).
  setState(partialState: any) {
    const glyphs: GlyphStore | null | undefined = partialState?.glyphs;
    if (glyphs && sharedGlyphStores) {
      if (!sharedGlyphStores.has(glyphs.url)) {
        sharedGlyphStores.set(glyphs.url, glyphs);
      }
      partialState = {...partialState, glyphs: sharedGlyphStores.get(glyphs.url)};
    }
    super.setState(partialState);
  }

  renderLayers() {
    const toProbe = (layers: unknown): any[] =>
      ([layers].flat(Infinity) as any[])
        .filter(Boolean)
        .map(subLayer =>
          subLayer instanceof MVTLabelLayer
            ? new ProbeLabelLayer(subLayer.props as any)
            : subLayer.clone({pickable: false})
        );
    return (super.renderLayers() as any[]).map(layer => {
      const {renderSubLayers, renderLabelLayers} = layer.props;
      if (!renderSubLayers) {
        return layer.clone({pickable: false});
      }
      return layer.clone({
        pickable: true,
        renderSubLayers: (props: any) => toProbe(renderSubLayers(props)),
        // Where the tile layer draws each symbol style layer's labels for all its tiles at once.
        ...(renderLabelLayers && {
          renderLabelLayers: (...args: any[]) => toProbe(renderLabelLayers(...args))
        })
      });
    });
  }
}

/**
 * Fixture requests seen by the page since `start`, with their HTTP status. The resource timing
 * buffer is cleared before each render (see `renderBasemapLayer`), so it cannot fill and drop
 * entries.
 */
function getResourceRequests(start: number): Array<{url: string; status: number}> {
  return (performance.getEntriesByType('resource') as PerformanceResourceTiming[])
    .filter(entry => entry.startTime >= start)
    .map(entry => ({
      url: entry.name,
      status: (entry as any).responseStatus ?? 0
    }));
}

/** Ready frames drawn after everything has loaded and before the frame that is read. */
const SETTLE_FRAMES = 1;

/**
 * Whether a frame of the render's deck shows its basemap drawn, beyond the checks of
 * `isFrameReady` (no layer update pending, every layer loaded).
 */
function isBasemapDrawn(deck: Deck<any>): boolean {
  const layerManager = (deck as any).layerManager;
  const basemap = layerManager.getLayers({layerIds: ['basemap']})[0];
  const resolvedStyle = basemap?.state?.resolvedStyle;
  // A tile layer reports loaded before it has selected any tiles.
  const tileLayers = layerManager.getLayers().filter((layer: any) => layer.state?.tileset);
  // A style whose sources have no tiles (an image over a background) draws no tile layer.
  const hasTiles = Object.values(resolvedStyle?.sources || {}).some(
    (source: any) => source?.tiles || source?.type === 'geojson'
  );
  return Boolean(
    resolvedStyle &&
      (!resolvedStyle.sprite || basemap.state.spriteAtlases) &&
      (tileLayers.length > 0 || !hasTiles) &&
      tileLayers.every((layer: any) => layer.state.tileset.selectedTiles) &&
      // Labels along lines are placed by a length estimate until their web font has loaded, and
      // again once it has: a frame read before then shows the estimate. The deck draws every
      // frame during a wait, so a font that loads without changing a layer is still drawn.
      document.fonts.status === 'loaded'
  );
}

/**
 * Fonts a scene may draw without one evicting another from deck.gl's font atlas cache (3 by
 * default), which would rebuild the evicted font's atlas in another order.
 */
const FONT_ATLAS_CACHE_LIMIT = 64;

/** A font of the text layers of a draw: its atlas manager, characters and atlases. */
type FontAtlas = {
  /** deck.gl's font atlas cache key of the font. */
  key: string;
  /** The font atlas manager of one of the layers, with the font's settings, key and renderer. */
  manager: {
    props: Record<string, unknown>;
    setProps(props: Record<string, unknown>): void;
    atlas?: object;
  };
  characters: Set<string>;
  /** The atlases the layers drew from: more than one where a layer holds an earlier atlas. */
  atlases: Set<object>;
};

/**
 * A field of deck.gl's font atlas manager that the prebuild reads. These are private, so a deck.gl
 * release may rename one: then no font would be found, nothing prebuilt, and the order check would
 * pass without checking anything. Throws instead.
 */
function getPrivateField(object: any, field: string, owner: string): any {
  const value = object?.[field];
  if (value === undefined || value === null) {
    throw new Error(
      `deck.gl ${owner} has no \`${field}\`: the font atlas prebuild reads private deck.gl ` +
        'fields; update getFontAtlases for this deck.gl version'
    );
  }
  return value;
}

/**
 * The fonts the text layers among `layers` draw, with every character any of them holds. A layer
 * not updated since its font gained characters still holds an earlier atlas of that font.
 */
export function getFontAtlases(layers: any[]): FontAtlas[] {
  // By deck.gl's font atlas cache key, which the layers of one font share.
  const fonts = new Map<string, FontAtlas>();
  for (const layer of layers) {
    // Every `TextLayer` builds its font's atlas when it first updates, with or without data.
    if (!(layer instanceof TextLayer)) {
      continue;
    }
    const manager = getPrivateField(layer.state, 'fontAtlasManager', 'TextLayer state');
    const key: string = getPrivateField(manager, '_key', 'FontAtlasManager');
    const mapping = getPrivateField(manager, 'mapping', 'FontAtlasManager');
    let font = fonts.get(key);
    if (!font) {
      font = {key, manager, characters: new Set(), atlases: new Set()};
      fonts.set(key, font);
    }
    font.atlases.add(getPrivateField(manager, 'atlas', 'FontAtlasManager'));
    for (const character of Object.keys(mapping)) {
      font.characters.add(character);
    }
  }
  return [...fonts.values()];
}

/**
 * Throws when a draw drew labels but reports no font atlas: the atlases were not found, and the
 * read-back draw's atlas order would go unchecked.
 */
function checkFontAtlases({labels, fontAtlases}: BasemapLayerDraw): void {
  if (labels.length > 0 && fontAtlases.length === 0) {
    throw new Error(
      `BasemapLayer drew ${labels.length} labels from no font atlas that getFontAtlases found`
    );
  }
}

/**
 * Empties deck.gl's font atlas cache, then builds the given atlases with their characters sorted.
 * `TextLayer` keeps one atlas per font for all its layers and appends each character where the
 * last ended, in the order the layers first draw them: the order their tiles load, after the
 * characters of earlier renders on the page. Small text samples the atlas's mipmaps, whose texels
 * average blocks aligned to the texture, not to the glyph, so a glyph moved to another place in
 * the atlas draws different pixels along its edges. Returns the atlases built.
 */
function resetFontAtlases(atlases: FontAtlas[] = []): Set<object> {
  // Setting the limit replaces the cache with an empty one.
  TextLayer.fontAtlasCacheLimit = FONT_ATLAS_CACHE_LIMIT;
  const built = new Set<object>();
  for (const {manager, characters} of atlases) {
    // Through the manager of a layer of the first draw, whose cache key and font renderer may be
    // its layer's own: a `LabelTextLayer` keys its atlases apart from `TextLayer`'s, and a new
    // manager would build them under `TextLayer`'s key, where no label layer looks.
    manager.setProps({characterSet: [...characters].sort()});
    built.add(manager.atlas!);
  }
  return built;
}

/**
 * Renders a scene with `BasemapLayer` in a deck.gl `MapView` and reads back the drawn labels. The
 * scene is drawn twice: once to learn the characters of each font, and once, read back, from font
 * atlases holding those characters in a fixed order (see `resetFontAtlases`), so that the pixels
 * do not depend on the order the tiles loaded nor on the scenes drawn before. With `hasOneDraw`, a
 * scene without text is drawn once.
 */
export async function renderBasemapLayer(
  style: any,
  scene: ReferenceScene,
  layerProps: Record<string, unknown> = {},
  {hasOneDraw = false, ...options}: BasemapLayerRenderOptions = {},
  draw = drawBasemapLayer
): Promise<Render> {
  const start = performance.now();
  resetFontAtlases();
  if (hasOneDraw) {
    const {fontAtlases, ...render} = await draw(style, scene, layerProps, options);
    if (render.labels.length > 0 || fontAtlases.length > 0) {
      throw new Error('BasemapLayer drew text in a render with `hasOneDraw`: it needs two draws');
    }
    return {...render, unsortedFontAtlases: [], duration: performance.now() - start};
  }
  sharedGlyphStores = new Map();
  let first: BasemapLayerDraw;
  let prebuilt: Set<object>;
  let second: BasemapLayerDraw;
  try {
    first = await draw(structuredClone(style), scene, layerProps, {
      ...options,
      onRendered: undefined
    });
    checkFontAtlases(first);
    prebuilt = resetFontAtlases(first.fontAtlases);
    second = await draw(style, scene, layerProps, options);
    checkFontAtlases(second);
  } finally {
    sharedGlyphStores = null;
  }
  const {fontAtlases, ...render} = second;
  return {
    ...render,
    unsortedFontAtlases: fontAtlases
      .filter(({atlases}) => [...atlases].some(atlas => !prebuilt.has(atlas)))
      .map(({key}) => key),
    duration: performance.now() - start,
    firstDrawDuration: first.duration,
    requests: [...new Set([...first.requests, ...render.requests])],
    problems: [...new Set([...first.problems, ...render.problems])]
  };
}

/** One `BasemapLayer` render of a scene, with the font atlases its text layers drew from. */
export type BasemapLayerDraw = Render & {fontAtlases: FontAtlas[]};

async function drawBasemapLayer(
  style: any,
  scene: ReferenceScene,
  layerProps: Record<string, unknown>,
  {pixelRatio = 1, pitch = 0, bearing = 0, repeat = false, onRendered}: BasemapLayerRenderOptions
): Promise<BasemapLayerDraw> {
  const parent = createContainer();
  // Start at the final physical size: resizing a newly created WebGL canvas can
  // leave the driver's viewport at 1x while luma's state cache reports 2x.
  // Warm second-pass resources can reach readback before that state is corrected.
  const canvas = document.createElement('canvas');
  canvas.width = VIEWPORT.width * pixelRatio;
  canvas.height = VIEWPORT.height * pixelRatio;
  canvas.style.width = `${VIEWPORT.width}px`;
  canvas.style.height = `${VIEWPORT.height}px`;
  parent.append(canvas);
  performance.clearResourceTimings();
  performance.setResourceTimingBufferSize(100_000);
  const start = performance.now();
  let deck: Deck<any> | null = null;
  // Model draws per frame (every pass: collision maps, shadows and the screen).
  let draws = 0;
  let frameDraws = 0;
  const frameWait = createStableFrameWait({
    getDeck: () => deck,
    width: VIEWPORT.width * pixelRatio,
    height: VIEWPORT.height * pixelRatio,
    background: '#ffffff',
    isReady: isBasemapDrawn
  });
  // The deck draws every frame while a wait runs, after it has updated its layers, and no frame
  // after: a test of `onRendered` draws the frames it needs itself.
  const waitForStableFrame = async (options: StableFrameOptions): Promise<ImageData> => {
    deck!.setProps({_animate: true});
    try {
      return await frameWait.waitForStableFrame(options);
    } finally {
      deck!.setProps({_animate: false});
    }
  };
  const modelDraw = Model.prototype.draw;
  Model.prototype.draw = function countedDraw(this: Model, ...args: Parameters<Model['draw']>) {
    draws++;
    return modelDraw.apply(this, args);
  };
  try {
    deck = new Deck({
      ...frameWait.deckProps,
      parent,
      canvas,
      width: VIEWPORT.width,
      height: VIEWPORT.height,
      useDevicePixels: pixelRatio === 1 ? false : pixelRatio,
      deviceProps: {type: 'webgl', adapters: [webgl2Adapter]},
      onDeviceInitialized: device => {
        if (device.type !== 'webgl') frameWait.fail(new Error(`Expected WebGL. Got ${device.type}.`));
      },
      views: new MapView({repeat}),
      initialViewState: {
        longitude: scene.center[0],
        latitude: scene.center[1],
        zoom: scene.zoom,
        pitch,
        bearing
      },
      layers: [
        new ProbeBasemapLayer({
          id: 'basemap',
          style,
          loadOptions: {mvt: {workerUrl: mvtWorkerUrl}},
          // Placed at every frame, as MapLibre with `fadeDuration: 0`.
          labelPlacementInterval: 0,
          ...layerProps
        })
      ],
      onAfterRender: () => {
        frameDraws = draws;
        draws = 0;
        frameWait.deckProps.onAfterRender();
      },
      onError: error => {
        // The fixtures hold only the tiles a scene draws. Another raster-dem tile answers 404:
        // it draws nothing, in both renderers, and is not a render failure.
        const tile = error instanceof BasemapLoadError && error.kind === 'tile';
        if (tile && error.status === 404) {
          return;
        }
        frameWait.fail(error);
      }
    });
    // The wait resolves in the `onAfterRender` of the frame it reads, and the deck draws its next
    // frame in a later animation frame: until then, the deck and the counts are those of the frame
    // read.
    const {data: pixels} = await frameWait
      .waitForStableFrame({frames: SETTLE_FRAMES + 1, timeout: RENDER_TIMEOUT})
      .catch(error => {
        throw new Error(`BasemapLayer render: ${error.message}`, {cause: error});
      });
    const readDraws = frameDraws;
    const layers = (deck as any).layerManager.getLayers();
    const frameLayers = layers.filter(
      (layer: any) => !layer.isComposite && layer.props.visible
    ).length;
    const fontAtlases = getFontAtlases(layers);

    const {width, height} = VIEWPORT;
    const labels = new Set<string>();
    for (const info of (deck as any).pickObjects({
      x: 0,
      y: 0,
      width,
      height
    })) {
      const labelLayer = info.sourceTileSubLayer;
      if (labelLayer instanceof ProbeLabelLayer && info.object) {
        // In logical order, as MapLibre's text is read back: the drawn text of a label with
        // right-to-left characters is in the order it is drawn.
        const text = labelLayer.getUnwrappedLabelText(info.object);
        if (text) {
          labels.add(String(text));
        }
      }
    }

    deck.setProps({_animate: false});
    await onRendered?.(deck!, waitForStableFrame);
    const resources = getResourceRequests(start);
    const problems = resources
      .filter(({url}) => !url.startsWith(location.origin))
      .map(({url}) => `Off-origin request: ${url}`);
    for (const {url, status} of resources) {
      if (fromFixtureUrl(url) && status >= 400) {
        problems.push(`Missing fixture (${status}): ${url}`);
      }
    }
    return {
      pixels,
      labels: [...labels],
      requests: resources.map(({url}) => url).filter(url => fromFixtureUrl(url)),
      problems,
      duration: performance.now() - start,
      layers: frameLayers,
      draws: readDraws,
      fontAtlases
    };
  } finally {
    frameWait.cancel();
    Model.prototype.draw = modelDraw;
    (deck as Deck<any> | null)?.finalize();
    parent.remove();
  }
}
