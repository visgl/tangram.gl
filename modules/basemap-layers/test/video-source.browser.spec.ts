// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {MapView, type Deck} from '@deck.gl/core';
import {webgl2Adapter} from '@luma.gl/core/webgl';
import {webgpuAdapter} from '@luma.gl/core/webgpu';
import {afterEach, describe, expect, test, vi} from 'vitest';
import {BasemapLoadError} from '../src/basemap-error';
import {BasemapLayer} from '../src/basemap-layer';
import {VideoTexture} from '../src/video-texture';
import {createBackendRenderer, expectColor, pixel, SIZE} from './backend-paint-tests';
import {
  captureVideos,
  countColors,
  defineVideoSourceTests,
  getVideoStyle,
  isPictureShown,
  stayPaused,
  VIDEO_PICTURES,
  VIDEO_URL,
  waitForFrame
} from './video-source-tests';

// How a video of a style starts, plays, fails and ends. The rendering suite runs the tests of
// `video-source-tests.ts` on WebGPU too.

declare const __TEST_DEVICE__: 'webgl' | 'webgpu';
const deviceType = typeof __TEST_DEVICE__ === 'undefined' ? 'webgl' : __TEST_DEVICE__;
const options = {deviceType, adapters: [webgl2Adapter, webgpuAdapter]};

/** Files that no browser can play. */
const BROKEN_URLS = ['data:video/mp4;base64,AAAA', 'data:video/webm;base64,AAAA'];

/** A file with a millisecond of silence, and no picture. */
const SOUND_URL = 'data:audio/wav;base64,UklGRiwAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQgAAACAgICAgICAgA==';

/** Terrain tiles with the same height at each pixel: a flat surface at the height of the sea. */
const FLAT_TERRAIN = {
  terrain: {source: 'dem'},
  sources: {
    dem: {
      type: 'raster-dem',
      tiles: ['https://dem.test/{z}/{x}/{y}.png'],
      encoding: 'terrarium',
      tileSize: 256,
      maxzoom: 5
    }
  }
};

/** An elevation of 0 in a terrain tile, and the color of the image of an `image` source. */
const IMAGE_COLOR = [128, 0, 0];

/** Answers each request with an image of `IMAGE_COLOR`. */
async function fetchImage(): Promise<Response> {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 256;
  const context = canvas.getContext('2d')!;
  context.fillStyle = `rgb(${IMAGE_COLOR})`;
  context.fillRect(0, 0, 256, 256);
  return new Response(await new Promise<Blob | null>(resolve => canvas.toBlob(resolve)));
}

const render = createBackendRenderer(options);

/** Draws a basemap with a style. */
async function drawBasemap(style: unknown, {zoom = 5, ...props}: Record<string, any> = {}) {
  const layer = new BasemapLayer({
    id: 'basemap',
    style,
    loadOptions: {fetch: fetchImage},
    ...props
  } as any);
  const image = await render([layer], {
    view: new MapView({id: 'video'}),
    viewState: {longitude: 0, latitude: 0, zoom}
  });
  return {image, deck: (layer as any).context.deck as Deck<any>};
}

/** Gives another style, and other props, to the basemap of `deck`. */
function setStyle(deck: Deck<any>, style: unknown, props: Record<string, any> = {}): BasemapLayer {
  const layer = new BasemapLayer({
    id: 'basemap',
    style,
    loadOptions: {fetch: fetchImage},
    ...props
  } as any);
  deck.setProps({layers: [layer]});
  return layer;
}

/** Draws a white page. */
function drawPage(props?: Record<string, any>) {
  const style = getVideoStyle();
  return drawBasemap({...style, layers: style.layers.slice(0, 1)}, props);
}

const isFirstPicture = (image: ImageData) => isPictureShown(image, VIDEO_PICTURES[0]);
const isPage = (image: ImageData) => isPictureShown(image, Array(4).fill([255, 255, 255]));

/** Waits until a function throws no error. The default of Vitest, a second, can be one frame. */
const waitUntil = (check: () => void) => vi.waitFor(check, 10_000);

defineVideoSourceTests(options);

describe('the video of a source', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('two layers show one video, which plays again and again until the last of them ends', async () => {
    const videos = captureVideos();
    const style = getVideoStyle();
    const [background, overlay] = style.layers;
    const copy = {...overlay, id: 'copy'};
    const {deck} = await drawBasemap({...style, layers: [background, overlay, copy]});
    expect(videos).toHaveLength(1);
    setStyle(deck, {...style, layers: [background, copy]});
    for (const picture of [1, 0]) {
      await waitForFrame(deck, frame => isPictureShown(frame, VIDEO_PICTURES[picture]));
    }
    expect(videos).toHaveLength(1);
    expect(videos[0].paused).toBe(false);
    setStyle(deck, {...style, layers: [background]});
    await waitUntil(() => expect(videos[0].paused).toBe(true));
    expect(videos[0].childElementCount).toBe(0);
  });

  test('ends while its layer is hidden, and then starts again', async () => {
    const videos = captureVideos({play: stayPaused});
    const isHidden = (image: ImageData) => !isFirstPicture(image);
    const {deck} = await drawBasemap(getVideoStyle());
    const hideStyleLayer = () => ({visible: false});
    for (const props of [{visible: false}, {getStyleLayerProps: hideStyleLayer}]) {
      const layer = setStyle(deck, getVideoStyle(), props);
      await waitForFrame(deck, isHidden);
      await waitUntil(() => expect(layer.isLoaded).toBe(true));
      expect(videos.at(-1)!.childElementCount).toBe(0);
      setStyle(deck, getVideoStyle());
      await waitForFrame(deck, isFirstPicture);
    }
    expect(videos).toHaveLength(3);

    const style = getVideoStyle();
    style.layers[1].maxzoom = 5.5;
    setStyle(deck, style);
    for (const [zoom, isExpected] of [
      [6, isHidden],
      [5, isFirstPicture]
    ] as const) {
      deck.setProps({initialViewState: {longitude: 0, latitude: 0, zoom}});
      await waitForFrame(deck, isExpected);
      expect(videos[2].childElementCount).toBe(0);
    }
    expect(videos).toHaveLength(4);
  });

  test('plays the first URL that the browser can play', async () => {
    const videos = captureVideos({play: stayPaused});
    const urls = [BROKEN_URLS[0], VIDEO_URL, `${VIDEO_URL}?last`];
    const {image} = await drawBasemap(getVideoStyle({urls}));
    expect(isFirstPicture(image)).toBe(true);
    expect(videos[0].currentSrc).toBe(VIDEO_URL);
  });

  test('shows nothing before the browser has the first picture', async () => {
    const videos = captureVideos({play: stayPaused});
    const callbacks: (() => void)[] = [];
    vi.spyOn(HTMLVideoElement.prototype, 'requestVideoFrameCallback').mockImplementation(callback =>
      callbacks.push(callback as () => void)
    );
    const style = getVideoStyle();
    const {deck} = await drawPage();
    setStyle(deck, style);
    // Chromium has data of the video now, and gives a black picture until it calls the callback.
    await waitUntil(() => expect(videos[0]?.readyState).toBeGreaterThan(1));
    const layer = setStyle(deck, getVideoStyle({}, {paint: {'raster-opacity': 0.9}}));
    await waitUntil(() => expect(layer.getSubLayers()).toHaveLength(2));
    let image: ImageData | null = null;
    const nextFrame = waitForFrame(deck, frame => Boolean((image = frame)));
    deck.redraw('test');
    await nextFrame;
    expectColor(pixel(image!, SIZE / 2 + 20, SIZE / 2 + 20), [255, 255, 255]);
    expect(layer.isLoaded).toBe(false);
    setStyle(deck, style);
    const firstPicture = waitForFrame(deck, isFirstPicture);
    callbacks.forEach(callback => callback());
    await firstPicture;
  });

  // At the start of a video and when it goes back to its start.
  test.each(['loadeddata', 'seeked'])('shows a picture that comes before its data: %s', async eventName => {
    const videos = captureVideos({play: stayPaused});
    const {requestVideoFrameCallback} = HTMLVideoElement.prototype;
    let frameCount = 0;
    vi.spyOn(HTMLVideoElement.prototype, 'requestVideoFrameCallback').mockImplementation(function (
      this: HTMLVideoElement,
      callback
    ) {
      return requestVideoFrameCallback.call(this, (...args) => {
        callback(...args);
        frameCount++;
      });
    });
    const readyStates = vi
      .spyOn(HTMLMediaElement.prototype, 'readyState', 'get')
      .mockReturnValue(HTMLMediaElement.HAVE_METADATA);
    const {deck} = await drawPage();
    const layer = setStyle(deck, getVideoStyle());
    await waitUntil(() => expect(frameCount).toBe(1));
    readyStates.mockRestore();
    expect(layer.isLoaded).toBe(false);
    const firstPicture = waitForFrame(deck, isFirstPicture);
    videos[0].dispatchEvent(new Event(eventName));
    await firstPicture;
    expect(layer.isLoaded).toBe(true);
    // Not copied again.
    const {image: texture} = (layer.getSubLayers()[1] as any).getSubLayers()[0].props;
    const copyExternalImage = vi.spyOn(Object.getPrototypeOf(texture), 'copyExternalImage');
    videos[0].dispatchEvent(new Event(eventName));
    expect(copyExternalImage).not.toHaveBeenCalled();
  });

  test('loads the URLs of transformRequest, and goes on until they change', async () => {
    const videos = captureVideos({play: stayPaused});
    const getTransformRequest = (videoUrl: string) =>
      vi.fn((url: string) => ({url: url.endsWith('.webm') ? videoUrl : BROKEN_URLS[0]}));
    const urls = ['https://video.test/a.mp4', 'https://video.test/a.webm'];
    const style = getVideoStyle({urls});
    const transformRequest = getTransformRequest(VIDEO_URL);
    const {image, deck} = await drawBasemap(style, {transformRequest});
    expect(isFirstPicture(image)).toBe(true);
    expect(transformRequest.mock.calls).toEqual(urls.map(url => [url, 'Source']));

    const sameUrls = getTransformRequest(VIDEO_URL);
    const layer = setStyle(deck, style, {transformRequest: sameUrls});
    await waitUntil(() => expect(sameUrls).toHaveBeenCalledTimes(2));
    await waitUntil(() => expect(layer.isLoaded).toBe(true));
    const nextFrame = waitForFrame(deck, isFirstPicture);
    deck.redraw('test');
    await nextFrame;
    expect(videos).toHaveLength(1);

    setStyle(deck, style, {transformRequest: getTransformRequest(`${VIDEO_URL}?token=2`)});
    await waitUntil(() => expect(videos).toHaveLength(2));
    await waitForFrame(deck, isFirstPicture);
    expect(videos[0].childElementCount).toBe(0);
  });

  test('a video ends when transformRequest has an error for the next one', async () => {
    const videos = captureVideos({play: stayPaused});
    const onError = vi.fn(() => true);
    const {deck} = await drawBasemap(getVideoStyle(), {onError});
    const cause = new Error('The token is not there');
    const transformRequest = () => {
      throw cause;
    };
    const layer = setStyle(deck, getVideoStyle(), {onError, transformRequest});
    await waitForFrame(deck, isPage);
    await waitUntil(() => expect(layer.isLoaded).toBe(true));
    expect(videos).toHaveLength(1);
    expect(videos[0].childElementCount).toBe(0);
    expect(onError.mock.calls).toMatchObject([[{kind: 'video', cause}]]);
  });

  test('a video that failed starts again when transformRequest gives another URL', async () => {
    const onError = vi.fn(() => true);
    const style = getVideoStyle({urls: ['https://video.test/a.webm']});
    const {deck} = await drawBasemap(style, {onError, transformRequest: () => ({url: BROKEN_URLS[0]})});
    expect(onError).toHaveBeenCalledTimes(1);
    setStyle(deck, style, {onError, transformRequest: () => ({url: VIDEO_URL})});
    await waitForFrame(deck, isFirstPicture);
    expect(onError).toHaveBeenCalledTimes(1);
  });

  test.each([
    ['that the browser cannot play', BROKEN_URLS],
    ['that has only sound', [SOUND_URL]]
  ])('a video %s calls onError once, and the map is loaded', async (_, urls) => {
    const onError = vi.fn(() => true);
    const style = getVideoStyle({urls});
    style.layers.push({...style.layers[1], id: 'copy'});
    const {image} = await drawBasemap(style, {onError});
    expectColor(pixel(image, SIZE / 2, SIZE / 2), [255, 255, 255]);
    expect(onError.mock.calls).toEqual([[expect.any(BasemapLoadError)]]);
    expect(onError.mock.calls).toMatchObject([[{kind: 'video', sourceId: 'overlay', url: urls[0]}]]);
  });

  // An application can wait for `isLoaded` in `onAfterRender`.
  test.each([
    ['fails', (video: HTMLVideoElement) => video.dispatchEvent(new Event('error'))],
    [
      'is refused, and then not loaded',
      (video: HTMLVideoElement) => {
        vi.spyOn(video, 'networkState', 'get').mockReturnValue(HTMLMediaElement.NETWORK_IDLE);
        video.dispatchEvent(new Event('suspend'));
      }
    ]
  ])('the deck draws a frame when a video without a picture %s', async (name, endLoading) => {
    const isRefused = name !== 'fails';
    const videos = captureVideos({
      play: () => (isRefused ? Promise.reject(new DOMException('', 'NotAllowedError')) : stayPaused())
    });
    vi.spyOn(HTMLVideoElement.prototype, 'requestVideoFrameCallback').mockReturnValue(1);
    vi.spyOn(HTMLMediaElement.prototype, 'networkState', 'get').mockReturnValue(
      HTMLMediaElement.NETWORK_LOADING
    );
    const onError = vi.fn(() => true);
    const {deck} = await drawPage();
    const layer = setStyle(deck, getVideoStyle(), {onError});
    await waitUntil(() => expect(videos[0]?.readyState).toBeGreaterThan(1));
    const loadedFrame = waitForFrame(deck, () => layer.isLoaded);
    // The deck draws frames for the new style and for `waitForFrame`, and then stops.
    await new Promise(resolve => setTimeout(resolve, 200));
    expect(layer.isLoaded).toBe(false);
    endLoading(videos[0]);
    await loadedFrame;
    expect(onError).toHaveBeenCalledTimes(isRefused ? 0 : 1);
  });

  test('an error in one deck does not stop the video in another one', async () => {
    const videos = captureVideos({play: stayPaused});
    const {deck} = await drawPage();
    const fail = vi.fn(() => {
      throw new Error('The device is lost');
    });
    const texture = new VideoTexture((deck as any).device, {
      onFrame: fail,
      onUpdateNeeded: fail,
      onError: fail
    });
    const onWindowError = (event: ErrorEvent) => event.preventDefault();
    window.addEventListener('error', onWindowError);
    try {
      texture.setSource({urls: [VIDEO_URL]});
      setStyle(deck, getVideoStyle());
      await waitForFrame(deck, isFirstPicture);
      expect(videos).toHaveLength(1);
      fail.mockClear();
      videos[0].currentTime = 1.5;
      await waitForFrame(deck, frame => isPictureShown(frame, VIDEO_PICTURES[1]));
      expect(fail).toHaveBeenCalled();
    } finally {
      texture.destroy();
      window.removeEventListener('error', onWindowError);
    }
  });

  test('a video that stops with an error keeps its last picture, and calls the current onError', async () => {
    const videos = captureVideos({play: stayPaused});
    const [firstOnError, onError] = [vi.fn(() => true), vi.fn(() => true)];
    const {deck} = await drawBasemap(getVideoStyle(), {onError: firstOnError});
    const layer = new BasemapLayer({id: 'basemap', style: getVideoStyle(), onError} as any);
    deck.setProps({layers: [layer]});
    await waitUntil(() => expect(layer.isLoaded).toBe(true));
    videos[0].dispatchEvent(new Event('error'));
    expect(firstOnError).not.toHaveBeenCalled();
    expect(onError.mock.calls).toMatchObject([[{kind: 'video', sourceId: 'overlay'}]]);
    expect(videos[0].childElementCount).toBe(0);
    expect(layer.isLoaded).toBe(true);
    const nextFrame = waitForFrame(deck, isFirstPicture);
    deck.redraw('test');
    await nextFrame;
  });

  test('the map is loaded when the browser does not play or load a video now', async () => {
    const onError = vi.fn(() => true);
    const videos = captureVideos({
      play: async video => {
        // As an iPhone that saves power.
        video.preload = 'none';
        throw new DOMException('The request is not allowed', 'NotAllowedError');
      }
    });
    const {image} = await drawBasemap(getVideoStyle(), {onError});
    expectColor(pixel(image, SIZE / 2, SIZE / 2), [255, 255, 255]);
    expect(videos[0].readyState).toBe(HTMLMediaElement.HAVE_NOTHING);
    expect(onError).not.toHaveBeenCalled();
  });

  test('an image source can become a video source and an image source again', async () => {
    const videos = captureVideos({play: stayPaused});
    const imageStyle = getVideoStyle({type: 'image', url: 'https://images.test/a.png', urls: undefined});
    const isImage = (image: ImageData) => isPictureShown(image, Array(4).fill(IMAGE_COLOR));
    const {image, deck} = await drawBasemap(imageStyle);
    expect(isImage(image)).toBe(true);
    setStyle(deck, getVideoStyle());
    await waitForFrame(deck, isFirstPicture);
    expect(videos).toHaveLength(1);
    setStyle(deck, imageStyle);
    await waitForFrame(deck, isImage);
    expect(videos[0].childElementCount).toBe(0);
  });

  test('a video stops when its layer gets raster tiles', async () => {
    const videos = captureVideos({play: stayPaused});
    const {deck} = await drawBasemap(getVideoStyle());
    const tiles = {type: 'raster', tiles: ['https://tiles.test/{z}/{x}/{y}.png'], urls: undefined};
    setStyle(deck, getVideoStyle(tiles));
    await waitForFrame(deck, image => isPictureShown(image, Array(4).fill(IMAGE_COLOR)));
    expect(videos[0].childElementCount).toBe(0);
  });

  test('a terrain shows each picture, also in a deck that draws all the time', async () => {
    const videos = captureVideos({play: stayPaused});
    const {image, deck} = await drawBasemap(getVideoStyle({}, FLAT_TERRAIN));
    expect(isFirstPicture(image)).toBe(true);
    videos[0].currentTime = 1.5;
    await waitForFrame(deck, frame => isPictureShown(frame, VIDEO_PICTURES[1]));
    deck.setProps({_animate: true});
    videos[0].currentTime = 0.5;
    await waitForFrame(deck, isFirstPicture);
    deck.setProps({_animate: false});
  });

  test('raster-resampling can change while the video has no picture for a moment', async () => {
    const videos = captureVideos({play: stayPaused});
    // One pixel of the video is 6 pixels wide.
    const {image, deck} = await drawBasemap(getVideoStyle(), {zoom: 7});
    const linearCount = countColors(image);
    const nearestFrame = waitForFrame(
      deck,
      frame => countColors(frame) > 0 && countColors(frame) < linearCount / 2
    );
    // A video goes back to its start at its end.
    const readyStates = vi
      .spyOn(videos[0], 'readyState', 'get')
      .mockReturnValue(HTMLMediaElement.HAVE_METADATA);
    const layer = setStyle(deck, getVideoStyle({}, {paint: {'raster-resampling': 'nearest'}}));
    await waitUntil(() =>
      expect(layer.getSubLayers()[1]?.props).toMatchObject({textureParameters: {magFilter: 'nearest'}})
    );
    readyStates.mockRestore();
    videos[0].currentTime = 1.5;
    await nearestFrame;
    expect(videos).toHaveLength(1);
  });
});
