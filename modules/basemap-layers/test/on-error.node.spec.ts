// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/* eslint-disable import/no-extraneous-dependencies */
import {afterEach, describe, expect, test, vi} from 'vitest';
import {LayerManager, WebMercatorViewport} from '@deck.gl/core';
import {load} from '@loaders.gl/core';
import {NullDevice} from '@luma.gl/core/test-utils';
import {BasemapLayer} from '../src/basemap-layer.ts';
import {loadDemTile} from '../src/hillshade-layer.ts';
import {RasterTileLoader} from '../src/raster-tile-loader.ts';
import {BasemapLoadError} from '../src/index.ts';

const TILES_URL = 'https://tiles.example.com';
const GLYPHS = `${TILES_URL}/fonts/{fontstack}/{range}.pbf`;
const VIDEO_URL = `${TILES_URL}/a.mp4`;

/** A fetch that answers `body` for the URLs in `documents` and `status` for anything else. */
function fakeFetch(documents: Record<string, unknown> = {}, status = 404) {
  return vi.fn(async (url: string) =>
    url in documents
      ? new Response(JSON.stringify(documents[url]), {status: 200})
      : new Response('{}', {status})
  ) as unknown as typeof fetch;
}

/**
 * A basemap set up as deck.gl sets up a layer, with an `onError` prop and `props`, in a deck whose
 * `onError` is `deckOnError`.
 */
function basemap(props: Record<string, unknown>) {
  const onError = vi.fn<(error: BasemapLoadError) => boolean | void>();
  const deckOnError = vi.fn();
  const layer: any = new BasemapLayer({id: 'basemap', onError, ...props} as any);
  layer.context = {layerManager: {}, onError: deckOnError};
  layer.internalState = {layer};
  layer.initializeState();
  layer.setState = (partial: Record<string, unknown>) => Object.assign(layer.state, partial);
  layer.updateState({
    props: layer.props,
    oldProps: {style: null},
    changeFlags: {}
  });
  return {layer, onError, deckOnError};
}

/** Waits for the style of `layer` to resolve or fail, and for its sprites. */
async function settled(layer: any) {
  await vi.waitFor(() => {
    expect(layer.state.loadError || layer.state.spriteAtlases).toBeTruthy();
  });
}

function style(overrides: Record<string, unknown>) {
  return {version: 8, sources: {}, layers: [], ...overrides};
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('BasemapLayer onError', () => {
  test('a style URL that fails calls onError once, with kind style', async () => {
    vi.stubGlobal('fetch', fakeFetch({}, 404));
    const styleUrl = `${TILES_URL}/missing-style.json`;
    const {layer, onError} = basemap({style: styleUrl});
    await settled(layer);
    expect(onError).toHaveBeenCalledTimes(1);
    const [event] = onError.mock.calls[0];
    expect(event).toBeInstanceOf(BasemapLoadError);
    expect(event).toMatchObject({kind: 'style', url: styleUrl, status: 404});
    expect(event.cause).toBe(layer.state.loadError);
  });

  test('a style URL loads with the fetch and fetchOptions of loadOptions', async () => {
    const globalFetch = vi.fn(async () => new Response('{}', {status: 500}));
    vi.stubGlobal('fetch', globalFetch);
    const styleUrl = `${TILES_URL}/style.json`;
    const fetchFn = fakeFetch({[styleUrl]: style({})});
    const fetchOptions = {headers: {Authorization: 'Bearer token'}};
    const {layer, onError} = basemap({style: styleUrl, loadOptions: {fetch: fetchFn, fetchOptions}});
    await settled(layer);
    expect(onError).not.toHaveBeenCalled();
    expect(layer.state.resolvedStyle).toBeTruthy();
    expect(globalFetch).not.toHaveBeenCalled();
    expect(fetchFn).toHaveBeenCalledWith(styleUrl, expect.objectContaining(fetchOptions));
  });

  test('a source TileJSON that answers 404 calls onError once, with kind source', async () => {
    const tileJsonUrl = `${TILES_URL}/streets.json`;
    const {layer, onError} = basemap({
      style: style({sources: {streets: {type: 'vector', url: tileJsonUrl}}}),
      loadOptions: {fetch: fakeFetch()}
    });
    await settled(layer);
    expect(layer.state.resolvedStyle).toBeTruthy();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0][0]).toMatchObject({
      kind: 'source',
      sourceId: 'streets',
      url: tileJsonUrl,
      status: 404
    });
  });

  test('a sprite that answers 404 calls onError once, with kind sprite', async () => {
    const {layer, onError} = basemap({
      style: style({sprite: `${TILES_URL}/sprite`}),
      loadOptions: {fetch: fakeFetch()}
    });
    await settled(layer);
    expect(layer.state.spriteAtlases).toEqual([]);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0][0]).toMatchObject({
      kind: 'sprite',
      url: `${TILES_URL}/sprite.json`,
      status: 404
    });
  });

  test('a missing glyph range calls onError once, with kind glyphs', async () => {
    const {layer, onError} = basemap({
      style: style({glyphs: GLYPHS}),
      loadOptions: {fetch: fakeFetch()}
    });
    await settled(layer);
    await layer.state.glyphs.load('Noto Sans Regular', ['Paris']);
    // A range that failed is not requested again.
    await layer.state.glyphs.load('Noto Sans Regular', ['Paris']);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0][0]).toMatchObject({
      kind: 'glyphs',
      url: `${TILES_URL}/fonts/Noto%20Sans%20Regular/0-255.pbf`,
      status: 404
    });
  });

  test('a glyph range of a style that was replaced does not call onError', async () => {
    let answer!: (response: Response) => void;
    const fetchFn = vi.fn(async (url: string) =>
      url.endsWith('.pbf')
        ? await new Promise<Response>(resolve => {
            answer = resolve;
          })
        : new Response('{}', {status: 404})
    ) as unknown as typeof fetch;
    const {layer, onError} = basemap({
      style: style({glyphs: GLYPHS}),
      loadOptions: {fetch: fetchFn}
    });
    await settled(layer);
    const loading = layer.state.glyphs.load('Noto Sans Regular', ['Paris']);
    await vi.waitFor(() => expect(answer).toBeDefined());
    layer.loadStyle(style({}), null);
    answer(new Response(null, {status: 404}));
    await loading;
    expect(onError).not.toHaveBeenCalled();
  });

  // Sublayers load these sources, so the tests need all layers of the basemap.
  describe('image and video sources', () => {
    let manager: LayerManager;
    afterEach(() => manager.finalize());

    /** Draws a basemap with one source until `isDone` does not throw. */
    async function drawSource(
      source: Record<string, unknown>,
      {paint, ...props}: Record<string, unknown>,
      isDone: () => void
    ) {
      const layer = new BasemapLayer({
        id: 'basemap',
        style: style({
          sources: {overlay: {coordinates: [[0, 1], [1, 1], [1, 0], [0, 0]], ...source}},
          layers: [{id: 'overlay-layer', type: 'raster', source: 'overlay', paint}]
        }),
        ...props
      } as any);
      manager.setLayers([layer]);
      await vi.waitFor(() => {
        while (manager.needsUpdate()) manager.updateLayers();
        isDone();
      });
      return layer;
    }

    function createManager() {
      const deckOnError = vi.fn();
      manager = new LayerManager(new NullDevice({}), {
        viewport: new WebMercatorViewport({width: 128, height: 128, longitude: 0, latitude: 0, zoom: 5})
      });
      manager.setProps({onError: deckOnError});
      return deckOnError;
    }

    const IMAGE = {type: 'image', url: `${TILES_URL}/a.png`};

    test.each([
      ['image', 'only the layer onError, which returns true', IMAGE, {url: IMAGE.url, status: 500}, true, 0],
      ['image', 'the layer onError and the deck onError', IMAGE, {url: IMAGE.url, status: 500}, undefined, 1],
      // A video needs a `document`, which Node and workers do not have.
      ['video', 'the layer onError and the deck onError', {type: 'video', urls: [VIDEO_URL]}, {url: VIDEO_URL}, undefined, 1]
    ])('a failed %s calls %s, once, and the map is loaded', async (kind, _, source, details, isHandled, deckCallCount) => {
      const deckOnError = createManager();
      const onError = vi.fn(() => isHandled);
      const props = {onError, loadOptions: {fetch: fakeFetch({}, 500)}};
      const layer = await drawSource(source, props, () => expect(onError).toHaveBeenCalled());
      const error = {kind, sourceId: 'overlay', ...details};
      expect(onError).toHaveBeenCalledTimes(1);
      expect(onError.mock.calls[0]).toEqual([expect.any(BasemapLoadError)]);
      expect(onError.mock.calls[0]).toMatchObject([error]);
      expect(deckOnError).toHaveBeenCalledTimes(deckCallCount);
      if (deckCallCount) expect(deckOnError.mock.calls[0][0]).toMatchObject(error);
      expect(layer.isLoaded).toBe(true);
    });

    test.each(['transformRequest', 'fetch'])('an error of %s is a failed image', async name => {
      const deckOnError = createManager();
      const cause = new Error('The token is not there');
      const props = {
        [name]: () => {
          throw cause;
        }
      };
      await drawSource(IMAGE, props, () => expect(deckOnError).toHaveBeenCalled());
      expect(deckOnError.mock.calls).toMatchObject([[{kind: 'image', url: IMAGE.url, cause}, {}]]);
    });

    /** Draws an image that fails, then an edit of it until `isDone` does not throw. */
    async function editFailedImage(
      source: Record<string, unknown>,
      props: Record<string, unknown>,
      isDone: (fetch: any) => void
    ) {
      const deckOnError = createManager();
      const fetch = vi.fn(() => new Promise<Response>(() => {}));
      fetch.mockImplementationOnce(fakeFetch({}, 500) as any);
      const loadOptions = {fetch};
      await drawSource(IMAGE, {loadOptions}, () => expect(deckOnError).toHaveBeenCalled());
      if (props.loadOptions) props = {loadOptions: {...loadOptions}};
      return drawSource({...IMAGE, ...source}, {loadOptions, ...props}, () => isDone(fetch));
    }

    test.each([
      ['its url', {url: `${TILES_URL}/b.png`}, {}],
      ['loadOptions', {}, {loadOptions: {}}],
      ['transformRequest', {}, {transformRequest: () => undefined}]
    ])('an image that failed loads again after an edit of %s', async (_, source, props) => {
      const layer = await editFailedImage(source, props, fetch => expect(fetch).toHaveBeenCalledTimes(2));
      expect(layer.isLoaded).toBe(false);
    });

    test('an image that failed loads again when its onError changes the request', async () => {
      createManager();
      const fetch = vi.fn(() => new Promise<Response>(() => {}));
      fetch.mockImplementationOnce(fakeFetch({}, 500) as any);
      const onError = vi.fn(() => {
        const layer = manager.getLayers().find(({id}) => id === 'basemap') as BasemapLayer;
        manager.setLayers([layer.clone({loadOptions: {fetch: fetch as any}})]);
        return true;
      });
      const isDone = () => expect(fetch).toHaveBeenCalledTimes(2);
      await drawSource(IMAGE, {onError, loadOptions: {fetch}}, isDone);
      expect(onError).toHaveBeenCalledTimes(1);
    });

    test('an image that failed does not load again with another filter', async () => {
      const paint = {'raster-resampling': 'nearest'};
      const layer = await editFailedImage({}, {paint}, fetch => {
        const image = manager.getLayers().find(({id}) => id.endsWith('"overlay-layer"'));
        expect(image?.props).toMatchObject({textureParameters: {magFilter: 'nearest'}});
        expect(fetch).toHaveBeenCalledTimes(1);
      });
      expect(layer.isLoaded).toBe(true);
      // deck.gl counts a bitmap whose image failed as loading.
      expect(manager.getLayers().every(({isLoaded}) => isLoaded)).toBe(true);
    });

    test('an error of a draw is not a failed image', async () => {
      const deckOnError = createManager();
      const onError = vi.fn();
      const fetch = vi.fn(() => new Promise<Response>(() => {}));
      await drawSource(IMAGE, {onError, loadOptions: {fetch}}, () => expect(fetch).toHaveBeenCalled());
      const bitmap = manager.getLayers().find(({id}) => id.endsWith('"overlay-layer"-image'))!;
      bitmap.raiseError(new Error('context lost'), 'drawing');
      expect(onError).not.toHaveBeenCalled();
      expect(deckOnError.mock.calls).toMatchObject([[{message: 'drawing: context lost'}, bitmap]]);
    });
  });

  describe('tiles', () => {
    const SOURCES = {
      streets: {type: 'vector', tiles: [`${TILES_URL}/streets/{z}/{x}/{y}.mvt`]},
      relief: {type: 'raster', tiles: [`${TILES_URL}/relief/{z}/{x}/{y}.png`]},
      terrain: {type: 'raster-dem', tiles: [`${TILES_URL}/terrain/{z}/{x}/{y}.png`]}
    };
    const LAYERS = [
      {id: 'water', type: 'fill', source: 'streets', 'source-layer': 'water'},
      {id: 'relief', type: 'raster', source: 'relief'},
      {id: 'roads', type: 'line', source: 'streets', 'source-layer': 'road'},
      {id: 'shade', type: 'hillshade', source: 'terrain'}
    ];

    async function renderedBasemap() {
      const result = basemap({style: style({sources: SOURCES, layers: LAYERS})});
      await settled(result.layer);
      return {...result, sublayers: result.layer.renderLayers().flat(Infinity) as any[]};
    }

    /** The error that loaders.gl rejects with for a response of `status`. */
    async function fetchError(url: string, status: number): Promise<Error> {
      const fetchFn = fakeFetch({}, status);
      const loader = {name: 'test', extensions: ['png'], parse: async () => null} as any;
      const options = {core: {fetch: fetchFn}};
      return await load(url, loader, options).then(
        () => {
          throw new Error('expected the load to fail');
        },
        (error: Error) => error
      );
    }

    test('a raster tile that answers 500 calls onError once, with kind tile', async () => {
      const {sublayers, onError} = await renderedBasemap();
      const relief = sublayers.find(sublayer => sublayer.id === 'basemap-relief');
      const url = `${TILES_URL}/relief/3/1/2.png`;
      const error = await fetchError(url, 500);
      relief.props.onTileError(error, {index: {x: 1, y: 2, z: 3}});
      expect(onError).toHaveBeenCalledTimes(1);
      expect(onError.mock.calls[0][0]).toMatchObject({
        kind: 'tile',
        sourceId: 'relief',
        url,
        status: 500,
        tile: {x: 1, y: 2, z: 3},
        cause: error
      });
    });

    test('the loaders of DEM tiles and of rejectRasterTile keep the HTTP status', async () => {
      const {sublayers, onError} = await renderedBasemap();
      const tile = {index: {x: 1, y: 2, z: 3}};
      const demUrl = `${TILES_URL}/terrain/3/1/2.png`;
      const demError = await loadDemTile(demUrl, [256, 1, 1 / 256, -32768], {
        loadOptions: {fetch: fakeFetch({}, 404)}
      }).catch((error: Error) => error);
      sublayers.find(sublayer => sublayer.id === 'basemap-shade').props.onTileError(demError, tile);

      const rasterLoader = new RasterTileLoader({
        tiles: SOURCES.relief.tiles,
        sourceId: 'relief',
        rejectTile: () => false,
        loadOptions: {fetch: fakeFetch({}, 503)}
      });
      const rasterError = await Promise.resolve(rasterLoader.getTileData(tile as any)).catch(
        (error: Error) => error
      );
      const relief = sublayers.find(sublayer => sublayer.id === 'basemap-relief');
      relief.props.onTileError(rasterError, tile);

      expect(onError.mock.calls.map(([error]) => [error.kind, error.url, error.status])).toEqual([
        ['tile', demUrl, 404],
        ['tile', `${TILES_URL}/relief/3/1/2.png`, 503]
      ]);
    });

    test('a failed vector tile calls onError once for all the layers of its source', async () => {
      const {sublayers, onError} = await renderedBasemap();
      const vectorLayers = sublayers.filter(sublayer =>
        String(sublayer.id).startsWith('basemap-streets')
      );
      // The source's two runs share one tileset, which reports a failed tile to each of them.
      expect(vectorLayers).toHaveLength(2);
      const error = await fetchError(`${TILES_URL}/streets/3/1/2.mvt`, 500);
      const tile = {index: {x: 1, y: 2, z: 3}};
      for (const vectorLayer of vectorLayers) {
        vectorLayer.props.onTileError(error, tile);
      }
      expect(onError).toHaveBeenCalledTimes(1);
      expect(onError.mock.calls[0][0]).toMatchObject({
        kind: 'tile',
        sourceId: 'streets',
        status: 500,
        tile: {x: 1, y: 2, z: 3}
      });
    });

    test('a vector tile that answers 404 has no data, and does not call onError', async () => {
      // As in MapLibre GL JS. A raster tile that answers 404 is a failure, as there.
      const {sublayers, onError} = await renderedBasemap();
      const streets = sublayers.find(sublayer => String(sublayer.id).startsWith('basemap-streets'));
      const error = await fetchError(`${TILES_URL}/streets/3/1/2.mvt`, 404);
      streets.props.onTileError(error, {index: {x: 1, y: 2, z: 3}});
      expect(onError).not.toHaveBeenCalled();
    });

    test('an aborted tile does not call onError', async () => {
      const {sublayers, onError, deckOnError} = await renderedBasemap();
      const relief = sublayers.find(sublayer => sublayer.id === 'basemap-relief');
      const abort = new AbortController();
      abort.abort();
      relief.props.onTileError(abort.signal.reason, {index: {x: 1, y: 2, z: 3}});
      expect(abort.signal.reason.name).toBe('AbortError');
      expect(onError).not.toHaveBeenCalled();
      expect(deckOnError).not.toHaveBeenCalled();
    });
  });

  test('without a layer onError, the deck onError receives the failure', async () => {
    const {layer, deckOnError} = basemap({
      onError: null,
      style: style({sprite: `${TILES_URL}/sprite`}),
      loadOptions: {fetch: fakeFetch()}
    });
    await settled(layer);
    expect(deckOnError).toHaveBeenCalledTimes(1);
    const [error, source] = deckOnError.mock.calls[0];
    expect(error).toMatchObject({kind: 'sprite', url: `${TILES_URL}/sprite.json`});
    expect(source).toBe(layer);
  });

  test('a layer onError that returns true keeps the failure from the deck onError', async () => {
    const {layer, onError, deckOnError} = basemap({
      style: style({sprite: `${TILES_URL}/sprite`}),
      loadOptions: {fetch: fakeFetch()}
    });
    onError.mockReturnValue(true);
    await settled(layer);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(deckOnError).not.toHaveBeenCalled();
  });
});
