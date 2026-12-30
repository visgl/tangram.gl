// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/* eslint-disable import/no-extraneous-dependencies */
import {afterEach, describe, expect, test, vi} from 'vitest';
import {log} from '@deck.gl/core';
import {_TerrainExtension as TerrainExtension} from '@deck.gl/extensions';
import {getBasemapLayers} from '../src/index.ts';
import {getStyleLayerRuns} from '../src/globe-layers.ts';
import {
  createImageMesh,
  getImageGridCells,
  getImageSourceBounds,
  getImageSourceCorners,
  getImageSourceUrls,
  getImageWarp,
  hasFlippedWinding,
  MAX_IMAGE_GRID_CELLS,
  warpImagePoint,
  type ImageSourceCorners
} from '../src/image-source-layer.ts';
import {lngLatToMercatorWorld} from '../src/projected-viewport.ts';
import {RASTER_COLOR_BLEND_PARAMETERS} from '../src/raster-color-extension.ts';
import {resolveBasemapStyle} from '../src/style-resolver.ts';

const IMAGE_URL = 'https://images.example.com/quadrants.png';
const VIDEO_URLS = ['https://videos.example.com/drone.mp4', 'https://videos.example.com/drone.webm'];

/** The fields of a source that make a `video` of the `image` source of `getImageStyle`. */
const VIDEO = {type: 'video', url: undefined, urls: VIDEO_URLS};

/** Top left, top right, bottom right and bottom left, as the style specification lists them. */
const SKEWED: ImageSourceCorners = [
  [-1, 1.2],
  [1.4, 1],
  [1, -1],
  [-1.2, -0.8]
];

function getImageStyle(source: Record<string, unknown>, paint?: Record<string, unknown>): any {
  return {
    version: 8,
    sources: {overlay: {type: 'image', url: IMAGE_URL, coordinates: SKEWED, ...source}},
    layers: [{id: 'overlay', type: 'raster', source: 'overlay', ...(paint ? {paint} : {})}]
  };
}

function getImageLayer(
  source: Record<string, unknown> = {},
  paint?: Record<string, unknown>,
  mode: 'map' | 'globe' = 'map'
) {
  const layers = getBasemapLayers({
    idPrefix: 'test',
    mode,
    zoom: 5,
    styleDefinition: getImageStyle(source, paint)
  });
  return layers.find((layer: any) => layer.id === 'test-"overlay"') as any;
}

/** The bitmap layer an image layer draws, on a device of `deviceType`. */
function renderImage(imageLayer: any, deviceType = 'webgl'): any {
  imageLayer.context = {device: {type: deviceType}};
  imageLayer.internalState = {};
  imageLayer.initializeState();
  const [bitmap] = [imageLayer.renderLayers()].flat();
  return bitmap;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('image source coordinates', () => {
  test('takes four [longitude, latitude] corners', () => {
    expect(getImageSourceCorners({type: 'image', coordinates: SKEWED})).toEqual(SKEWED);
  });

  test.each([
    ['missing', undefined],
    ['not an array', 'corners'],
    ['three corners', SKEWED.slice(0, 3)],
    ['five corners', [...SKEWED, SKEWED[0]]],
    ['a corner with one number', [[0], ...SKEWED.slice(1)]],
    ['a corner with three numbers', [[0, 0, 0], ...SKEWED.slice(1)]],
    ['a corner that is not a number', [['0', 0], ...SKEWED.slice(1)]],
    ['a corner that is not finite', [[Number.NaN, 0], ...SKEWED.slice(1)]],
    ['a corner that is infinite', [[Number.POSITIVE_INFINITY, 0], ...SKEWED.slice(1)]],
    ['a corner past the north of the Web Mercator world', [[0, 85.06], ...SKEWED.slice(1)]],
    ['a corner past the south of the Web Mercator world', [...SKEWED.slice(0, 3), [0, -90]]],
    ['a corner past three worlds of longitude', [[541, 0], ...SKEWED.slice(1)]],
    ['a corner at a huge longitude', [[-1e12, 0], ...SKEWED.slice(1)]]
  ])('rejects coordinates that are %s', (_, coordinates) => {
    expect(getImageSourceCorners({type: 'image', coordinates})).toBeNull();
  });

  test('takes corners at the limits: latitude ±85.051129, longitude ±540', () => {
    const corners: ImageSourceCorners = [
      [-540, 85.051129],
      [540, 85.051129],
      [540, -85.051129],
      [-540, -85.051129]
    ];
    expect(getImageSourceCorners({type: 'image', coordinates: corners})).toEqual(corners);
  });

  test('turns the corners into the bounds of a bitmap layer: bottom left first, counterclockwise', () => {
    const [topLeft, topRight, bottomRight, bottomLeft] = SKEWED;
    expect(getImageSourceBounds(SKEWED)).toEqual([bottomLeft, topLeft, topRight, bottomRight]);
  });
});

/** Where the lines from `a` to `b` and from `c` to `d` cross. */
function intersect(a: number[], b: number[], c: number[], d: number[]): number[] {
  const denominator = (a[0] - b[0]) * (c[1] - d[1]) - (a[1] - b[1]) * (c[0] - d[0]);
  const s = ((a[0] - c[0]) * (c[1] - d[1]) - (a[1] - c[1]) * (c[0] - d[0])) / denominator;
  return [a[0] + s * (b[0] - a[0]), a[1] + s * (b[1] - a[1])];
}

describe('image warp', () => {
  const world = SKEWED.map(corner => lngLatToMercatorWorld(corner));

  test('a rectangle, or any parallelogram, is mapped affinely with one cell', () => {
    const rectangle: any = [
      [-1, 1],
      [1, 1],
      [1, -1],
      [-1, -1]
    ];
    expect(getImageWarp(rectangle)).toEqual([0, 0, 1]);
    expect(createImageMesh(rectangle).vertexCount).toBe(6);
    const parallelogram: any = [
      [-1, 1],
      [1.5, 1],
      [1, -1],
      [-1.5, -1]
    ];
    expect(getImageWarp(parallelogram)).toEqual([0, 0, 1]);
  });

  test('a skewed quad is warped as a perspective view, as MapLibre warps it', () => {
    const warp = getImageWarp(SKEWED);
    expect(warp[2]).toBe(0);
    expect(warp[0]).not.toBe(0);
    // Each corner of the image lands on its corner.
    const [topLeft, topRight, bottomRight, bottomLeft] = world;
    for (const [u, v, corner] of [
      [0, 0, topLeft],
      [1, 0, topRight],
      [1, 1, bottomRight],
      [0, 1, bottomLeft]
    ] as const) {
      const point = warpImagePoint(world, warp, u, v);
      expect(point[0]).toBeCloseTo(corner[0], 9);
      expect(point[1]).toBeCloseTo(corner[1], 9);
    }
    // A perspective view keeps lines straight: the image's center lands where the diagonals cross.
    const center = warpImagePoint(world, warp, 0.5, 0.5);
    const crossing = intersect(topLeft, bottomRight, topRight, bottomLeft);
    expect(center[0]).toBeCloseTo(crossing[0], 9);
    expect(center[1]).toBeCloseTo(crossing[1], 9);
  });

  test('a quad with no perspective view is warped bilinearly', () => {
    const [topLeft, topRight, bottomRight] = SKEWED;
    // The bottom left corner inside the triangle of the others: a concave quad.
    const concave: any = [topLeft, topRight, bottomRight, [0.2, 0.3]];
    expect(getImageWarp(concave)).toEqual([0, 0, 1]);
  });

  test('the mesh of the largest image has at most MAX_IMAGE_GRID_CELLS cells along a side', () => {
    const largest: ImageSourceCorners = [
      [-540, 85],
      [540, 80],
      [540, -85],
      [-540, -80]
    ];
    // A globe's subdivision step of a thousandth of a degree asks for a million cells a side.
    expect(getImageGridCells(largest, 0.001)).toBe(MAX_IMAGE_GRID_CELLS);
    const mesh = createImageMesh(largest, 0.001);
    expect(MAX_IMAGE_GRID_CELLS).toBe(256);
    expect(mesh.vertexCount).toBe(MAX_IMAGE_GRID_CELLS ** 2 * 6);
    expect(mesh.positions.length).toBe((MAX_IMAGE_GRID_CELLS + 1) ** 2 * 3);
    // Below the cap, the step still refines the grid: the quad spans 2.6 degrees, 52 steps.
    expect(createImageMesh(SKEWED, 0.05).vertexCount).toBe(52 ** 2 * 6);
  });

  test('a strongly foreshortened quad blends towards the bilinear warp', () => {
    const [topLeft, topRight] = SKEWED;
    // The bottom edge is far shorter than the top one.
    const blend = getImageWarp([topLeft, topRight, [0.02, -1], [-0.02, -1]] as any)[2];
    expect(blend).toBeGreaterThan(0);
    expect(blend).toBeLessThan(1);
  });

  test('the mesh of a skewed quad follows the warp, with the image uniform in Web Mercator', () => {
    const mesh = createImageMesh(SKEWED);
    const warp = getImageWarp(SKEWED);
    const vertexCount = mesh.positions.length / 3;
    expect(mesh.vertexCount).toBeGreaterThan(6);
    for (let vertex = 0; vertex < vertexCount; vertex += 37) {
      const [u, v] = mesh.texCoords.subarray(vertex * 2, vertex * 2 + 2);
      const expected = warpImagePoint(world, warp, u, v);
      const actual = lngLatToMercatorWorld(mesh.positions.subarray(vertex * 3, vertex * 3 + 2));
      expect(actual[0]).toBeCloseTo(expected[0], 6);
      expect(actual[1]).toBeCloseTo(expected[1], 6);
    }
  });
});

describe('image source layers', () => {
  test('a raster layer over an image source draws in style order', () => {
    const style = getImageStyle({});
    style.layers.unshift({id: 'background', type: 'background'});
    const runs = getStyleLayerRuns(style.layers, style);
    expect(runs.map(run => [run.type, run.id])).toEqual([
      ['background', 'background'],
      ['raster', 'overlay']
    ]);
  });

  test.each([
    ['a latitude that is not a number', [[0, Number.NaN], ...SKEWED.slice(1)]],
    ['a latitude past the Web Mercator world', [[0, 89], ...SKEWED.slice(1)]],
    ['a huge longitude', [[1e15, 0], ...SKEWED.slice(1)]]
  ])('a source with %s is skipped with a warning', (_, coordinates) => {
    const warn = vi.spyOn(log, 'warn');
    expect(getImageLayer({coordinates})).toBeUndefined();
    expect(warn.mock.calls.flat().join(' ')).toContain('image source "overlay"');
  });

  test.each([
    ['without a url', {url: undefined}],
    ['with an empty url', {url: ''}],
    ['without coordinates', {coordinates: undefined}],
    ['with three corners', {coordinates: SKEWED.slice(0, 3)}]
  ])('a source %s is skipped', (_, source) => {
    expect(getImageLayer(source)).toBeUndefined();
  });

  test('draws the image at its corners', () => {
    const imageLayer = getImageLayer();
    expect(imageLayer.props.image).toBe(IMAGE_URL);
    expect(imageLayer.props.corners).toEqual(SKEWED);
    const bitmap = renderImage(imageLayer);
    // `image` is an async prop: the layer loads the URL it was given.
    expect(bitmap.props[Symbol.for('asyncPropOriginal')].image).toBe(IMAGE_URL);
    expect(bitmap.props.bounds).toEqual(getImageSourceBounds(SKEWED));
  });

  // deck.gl gives a layer the state of the last layer that had its id.
  test('has ids that no other layer of a style can have', () => {
    const style = getImageStyle({});
    style.sources.tiles = {type: 'raster', tiles: ['https://tiles.example.com/{z}/{x}/{y}.png']};
    const [overlay] = style.layers;
    style.layers = ['overlay', 'overlay-image'].map(id => ({...overlay, id}));
    const getLayers = (source: string): any[] =>
      getBasemapLayers({
        idPrefix: 'test',
        zoom: 5,
        styleDefinition: {...style, layers: style.layers.map((layer: any) => ({...layer, source}))}
      });
    const images = getLayers('overlay');
    const layers = [...images, ...images.map(layer => renderImage(layer)), ...getLayers('tiles')];
    expect(new Set(layers.map(({id}) => id)).size).toBe(6);
  });

  test('takes raster-opacity, as raster tiles do', () => {
    expect(getImageLayer({}, {'raster-opacity': 0.4}).props.opacity ** (1 / 2.2)).toBeCloseTo(
      0.4,
      10
    );
    expect(getImageLayer().props.opacity).toBe(1);
  });

  test('takes the raster color adjustments, with premultiplied blending on both backends', () => {
    const plain = getImageLayer();
    expect(plain.props.extensions).toEqual([]);
    expect(renderImage(plain).props.parameters).not.toMatchObject(RASTER_COLOR_BLEND_PARAMETERS);

    const paint = {
      'raster-brightness-min': 0.1,
      'raster-brightness-max': 0.9,
      'raster-saturation': -0.5,
      'raster-contrast': 0.3,
      'raster-hue-rotate': 90
    };
    const adjusted = getImageLayer({}, paint);
    expect(adjusted.props.extensions.map((extension: any) => extension.constructor.name)).toEqual([
      'RasterColorExtension'
    ]);
    expect(adjusted.props.rasterColorAdjustments).toEqual({
      brightnessMin: 0.1,
      brightnessMax: 0.9,
      saturation: -0.5,
      contrast: 0.3,
      hueRotate: 90
    });
    expect(renderImage(adjusted).props.parameters).toMatchObject(RASTER_COLOR_BLEND_PARAMETERS);
    expect(renderImage(adjusted, 'webgpu').props.parameters).toMatchObject(
      RASTER_COLOR_BLEND_PARAMETERS
    );
  });

  test.each(['raster-resampling', 'resampling'])('%s: nearest magnifies with the nearest texel', property => {
    const nearest = renderImage(getImageLayer({}, {[property]: 'nearest'}));
    expect(nearest.props.textureParameters).toMatchObject({magFilter: 'nearest'});
    expect(renderImage(getImageLayer()).props.textureParameters).toBeNull();
  });
});

describe('video source layers', () => {
  test('lists the urls of a video, and the url of an image', () => {
    expect(getImageSourceUrls({type: 'video', urls: VIDEO_URLS})).toEqual(VIDEO_URLS);
    expect(getImageSourceUrls({type: 'video', urls: ['', 1, VIDEO_URLS[1]]})).toEqual([VIDEO_URLS[1]]);
    expect(getImageSourceUrls({type: 'video', url: IMAGE_URL})).toEqual([]);
    expect(getImageSourceUrls({type: 'image', url: IMAGE_URL, urls: VIDEO_URLS})).toEqual([IMAGE_URL]);
  });

  test('draws a video as an image, with the raster paint properties', () => {
    const paint = {'raster-opacity': 0.4, 'raster-contrast': 0.5, 'raster-resampling': 'nearest'};
    const image = getImageLayer({}, paint);
    const video = getImageLayer(VIDEO, paint);
    expect(video.props.videoUrls).toEqual(VIDEO_URLS);
    expect(video.props.image).toBe('');
    expect(image.props.videoUrls).toEqual([]);
    for (const name of [
      'corners',
      'opacity',
      'extensions',
      'rasterColorAdjustments',
      'textureParameters',
      'parameters'
    ]) {
      expect(video.props[name], name).toEqual(image.props[name]);
    }
  });

  test.each([
    ['no urls', {urls: undefined}],
    ['an empty list of urls', {urls: []}],
    ['urls that are not strings', {urls: [1, null]}],
    ['one string for its urls', {urls: VIDEO_URLS[0]}],
    ['three corners', {coordinates: SKEWED.slice(0, 3)}]
  ])('a video source with %s is skipped with a warning', (_, source) => {
    const warn = vi.spyOn(log, 'warn');
    expect(getImageLayer({...VIDEO, ...source})).toBeUndefined();
    expect(warn.mock.calls.flat().join(' ')).toContain('video source "overlay" needs urls and four');
  });

  test('a video ends outside the zoom range of its style layer', () => {
    const style = getImageStyle(VIDEO);
    style.layers[0].minzoom = 6;
    const countLayers = (zoom: number) =>
      getBasemapLayers({idPrefix: 'test', mode: 'map', zoom, styleDefinition: style}).length;
    expect([5, 6].map(countLayers)).toEqual([0, 1]);
  });
});

describe('image source winding', () => {
  const [topLeft, topRight, bottomRight, bottomLeft] = SKEWED;
  const MIRRORED = [topRight, topLeft, bottomLeft, bottomRight];

  test('corners listed clockwise on the map keep their winding', () => {
    expect(hasFlippedWinding(SKEWED)).toBe(false);
    expect(hasFlippedWinding(MIRRORED as any)).toBe(true);
  });

  test('a globe culls the front faces of a mirrored image, and the back faces of others', () => {
    expect(getImageLayer({}, undefined, 'globe').props.parameters.cullMode).toBe('back');
    expect(
      getImageLayer({coordinates: MIRRORED}, undefined, 'globe').props.parameters.cullMode
    ).toBe('front');
    expect(getImageLayer({coordinates: MIRRORED}).props.parameters.cullMode).toBe('none');
  });
});

describe('image source loading', () => {
  test('the url resolves against the style url, and is not fetched as TileJSON', async () => {
    const requested: string[] = [];
    const fetch = (async (url: string) => {
      requested.push(url);
      return {ok: true, status: 200, json: async () => getImageStyle({url: 'overlay.png'})};
    }) as unknown as typeof globalThis.fetch;
    const style = await resolveBasemapStyle('https://styles.example.com/v1/style.json', {fetch});
    expect(requested).toEqual(['https://styles.example.com/v1/style.json']);
    expect(style.sources.overlay.url).toBe('https://styles.example.com/v1/overlay.png');
    expect(style.sources.overlay.coordinates).toEqual(SKEWED);
  });

  test('the urls of a video resolve against the style url, and are not fetched', async () => {
    const urls = ['drone.mp4', '/drone.webm', VIDEO_URLS[0]];
    const fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => getImageStyle({...VIDEO, urls})
    }));
    const style = await resolveBasemapStyle('https://styles.example.com/v1/style.json', {
      fetch: fetch as unknown as typeof globalThis.fetch
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(style.sources.overlay.urls).toEqual([
      'https://styles.example.com/v1/drone.mp4',
      'https://styles.example.com/drone.webm',
      VIDEO_URLS[0]
    ]);
  });

  test.each([
    ['an image', ({url}: any) => [url]],
    ['a video', ({urls}: any) => urls]
  ])('an absolute or empty URL of %s keeps its characters', async (name, getUrls) => {
    const urls = ['https://media.example.com/a%252Fb c.png', 'data:image/png;base64,AAAA', ''];
    const baseUrl = 'https://styles.example.com/v1/style.json';
    for (const url of urls) {
      const source = name === 'a video' ? {...VIDEO, urls: [url]} : {url};
      const style = await resolveBasemapStyle(getImageStyle(source), {baseUrl});
      expect(getUrls(style.sources.overlay)).toEqual([url]);
    }
  });
});

describe('image source fade', () => {
  /** An image layer whose image is loaded, and a function that draws it at a time of its clock. */
  function createLayer(props: Record<string, unknown> = {}, image: unknown = {}) {
    let time = 0;
    const layer: any = getImageLayer().clone({rasterFadeClock: () => time, ...props});
    layer.context = {deck: {props: {}, getViewports: () => [{id: 'view'}]}};
    const bitmap = renderImage(layer);
    bitmap.parent = layer;
    const isAsyncPropLoading = () => false;
    layer.internalState = {isAsyncPropLoading, subLayers: [bitmap]};
    bitmap.internalState = {isAsyncPropLoading, hasAsyncProp: () => true, getAsyncProp: () => image};
    bitmap.state = {};
    const draw = (nextTime: number): number => {
      time = nextTime;
      return layer.updateFade();
    };
    return {layer, draw};
  }

  test('takes raster-fade-duration', () => {
    expect(getImageLayer().props.rasterFadeDuration).toBe(300);
    expect(getImageLayer({}, {'raster-fade-duration': 0}).props.rasterFadeDuration).toBe(0);
  });

  test('starts with the first draw, and the layer is loaded once its end has been drawn', () => {
    const {layer, draw} = createLayer();
    expect(layer.isLoaded).toBe(false);
    expect(draw(1000)).toBe(0);
    expect(draw(1150)).toBe(0.5);
    expect(layer.isLoaded).toBe(false);
    expect(draw(1300)).toBe(1);
    expect(layer.isLoaded).toBe(true);
  });

  test('a longer duration does not start it again', () => {
    const {layer, draw} = createLayer();
    draw(1000);
    draw(1300);
    const {layer: longer, draw: drawLonger} = createLayer({rasterFadeDuration: 1000});
    // As when deck.gl gives the state of a layer to the next one with its id.
    longer.state = layer.state;
    expect(longer.isLoaded).toBe(true);
    expect(drawLonger(1400)).toBe(1);
  });

  test('an empty response is loaded without a draw', () => {
    expect(createLayer({}, null).layer.isLoaded).toBe(true);
  });

  test('a layer that deck.gl does not draw is loaded with its image', () => {
    const {layer} = createLayer();
    // An application hides the basemap.
    layer.parent = {props: {visible: false}};
    expect(layer.isLoaded).toBe(true);
  });

  test.each([
    ['a duration of 0', {rasterFadeDuration: 0}],
    ['a terrain', {extensions: [new TerrainExtension()]}]
  ])('the image does not fade with %s', (_, props) => {
    const {layer, draw} = createLayer(props);
    expect(layer.isLoaded).toBe(true);
    expect(draw(1000)).toBe(1);
  });
});
