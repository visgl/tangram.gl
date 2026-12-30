// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {Device, SamplerProps, Texture} from '@luma.gl/core';
import {transformBasemapRequest, type BasemapTransformRequest} from './basemap-request';

/** A video of a style. */
export type VideoSource = {
  /** One URL for each format: the browser plays the first one that it can play. */
  urls: string[];
  /** Changes each URL before the browser loads it. */
  transformRequest?: BasemapTransformRequest | null;
};

/** The videos that play now: all layers with the same video show the same frame. */
const playingVideos = new Set<PlayingVideo>();

/** Whether two lists have the same URLs. */
function hasSameUrls(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((url, index) => url === b[index]);
}

/**
 * A video that plays as in MapLibre GL JS: without sound, again and again, from the first of its URLs
 * that the browser can play. It sends these events to what shows it:
 *
 * - `frame`: the browser has another frame.
 * - `refusal`: the browser does not play the video now, or then loads no more of it.
 * - `failure`: the browser cannot play the video. The `detail` of the event is an `Error`.
 */
class PlayingVideo extends EventTarget {
  readonly urls: string[];
  readonly element = document.createElement('video');
  /** How many `VideoTexture`s show the video. */
  viewerCount = 0;
  /** Whether the browser does not play the video now, for example to save power. */
  isRefused = false;

  private readonly listeners = new AbortController();
  private frameRequest = 0;
  private hasFrame = false;
  /** Whether the last frame waits for its data. */
  private isFramePending = false;
  private failedUrlCount = 0;

  constructor(urls: string[]) {
    super();
    this.urls = urls;
    const {element} = this;
    element.muted = true;
    element.loop = true;
    // Without this, an iPhone shows the video on the whole screen.
    element.playsInline = true;
    // The GPU can read a video of another origin only with this.
    element.crossOrigin = 'anonymous';
    // Loads the first frame also where the browser does not play the video.
    element.preload = 'auto';

    const {signal} = this.listeners;
    element.addEventListener('error', event => this.onError(event), {signal, capture: true});
    element.addEventListener('loadeddata', () => this.onData(), {signal});
    element.addEventListener('seeked', () => this.showFrame(), {signal});
    element.addEventListener('suspend', () => this.isRefused && this.onRefusal(), {signal});
    // Before the URLs: a browser without this function throws here, and must not start a download.
    this.requestFrame();
    for (const url of urls) {
      const source = document.createElement('source');
      source.src = url;
      element.append(source);
    }
    // Also rejected for a video that the browser cannot play, which has an error event.
    element.play().catch(() => this.onRefusal());
  }

  /**
   * Whether the GPU can read the current frame. Before the browser has shown a frame, it can give a
   * black one. A video has no data for a moment when it goes back to its start.
   */
  get hasCurrentFrame(): boolean {
    return this.hasFrame && this.element.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA;
  }

  stop(): void {
    const {element} = this;
    playingVideos.delete(this);
    element.cancelVideoFrameCallback(this.frameRequest);
    this.listeners.abort();
    element.pause();
    // The browser stops a download and frees the decoder when the video has no source.
    element.replaceChildren();
    element.load();
  }

  private requestFrame(): void {
    this.frameRequest = this.element.requestVideoFrameCallback(() => {
      this.requestFrame();
      this.hasFrame = true;
      this.isFramePending = true;
      this.showFrame();
    });
  }

  /** Sends the last frame once. A frame can come shortly before its data. */
  private showFrame(): void {
    if (this.isFramePending && this.hasCurrentFrame) {
      this.isFramePending = false;
      this.dispatchEvent(new Event('frame'));
    }
  }

  private onData(): void {
    if (this.element.videoWidth > 0) {
      this.showFrame();
    } else {
      this.fail('the file has only sound');
    }
  }

  private onRefusal(): void {
    this.isRefused = true;
    this.dispatchEvent(new Event('refusal'));
  }

  /**
   * A `source` element has an error when the browser cannot load or play its URL, and the browser then
   * tries the next one. The video element has an error when it cannot go on with a video.
   */
  private onError({target}: Event): void {
    if (target === this.element) {
      this.fail(this.element.error?.message || 'the video stopped');
    } else if (++this.failedUrlCount === this.urls.length) {
      this.fail('the browser can play none of its URLs');
    }
  }

  private fail(message: string): void {
    this.stop();
    // One error for all layers: `BasemapLayer` reports it once.
    this.dispatchEvent(new CustomEvent('failure', {detail: new Error(message)}));
  }
}

/** How a video is sampled, as in MapLibre GL JS. */
const DEFAULT_SAMPLER: SamplerProps = {
  minFilter: 'linear',
  magFilter: 'linear',
  addressModeU: 'clamp-to-edge',
  addressModeV: 'clamp-to-edge'
};

/** The functions that a {@link VideoTexture} calls. */
export type VideoTextureCallbacks = {
  /** The texture has a new frame. */
  onFrame: () => void;
  /** `isLoaded` can change, or a frame needs a new texture: call `update` before the next draw. */
  onUpdateNeeded: () => void;
  /** The browser cannot play the video. */
  onError: (error: Error) => void;
};

/** A texture with the current frame of a video, which plays from `setSource` to `destroy`. */
export class VideoTexture {
  /** The current frame of the video, or null before `update` had one. */
  texture: Texture | null = null;

  private readonly device: Device;
  private readonly callbacks: VideoTextureCallbacks;
  private source: VideoSource = {urls: []};
  /** The URLs of the last video, after `transformRequest`. */
  private urls: string[] = [];
  /** The video, or null after it failed. */
  private video: PlayingVideo | null = null;
  private listeners = new AbortController();
  private sampler = DEFAULT_SAMPLER;
  /** The current frame, for a WebGPU device (see `copyFrame`). */
  private canvas: OffscreenCanvas | null = null;

  constructor(device: Device, callbacks: VideoTextureCallbacks) {
    this.device = device;
    this.callbacks = callbacks;
  }

  /**
   * Whether the texture has a frame, or gets none now: the video failed, or the browser does not play
   * it and loads no more of it.
   */
  get isLoaded(): boolean {
    const {texture, video} = this;
    return (
      Boolean(texture) ||
      !video ||
      (video.isRefused && video.element.networkState !== HTMLMediaElement.NETWORK_LOADING)
    );
  }

  /**
   * Plays the video of a source. If the URLs are the same after `transformRequest`, the current video
   * goes on: many applications make a new function each time they render.
   */
  setSource(source: VideoSource): void {
    const {transformRequest} = source;
    const isSameSource =
      transformRequest === this.source.transformRequest && hasSameUrls(source.urls, this.source.urls);
    if (isSameSource) return;
    this.source = source;
    const lastUrls = this.urls;
    this.urls = [];
    try {
      this.urls = source.urls.map(url => transformBasemapRequest(transformRequest, url, 'Source').url);
      if (!hasSameUrls(this.urls, lastUrls)) {
        this.destroy();
        this.openVideo();
      }
    } catch (error) {
      // An error of `transformRequest`, or for example a worker, which has no `document`.
      this.destroy();
      this.callbacks.onError(error as Error);
    }
  }

  /**
   * Makes a texture of the current frame if the last one has another size or filter. Without a current
   * frame, the next one calls `onUpdateNeeded`.
   */
  update(textureParameters?: SamplerProps | null): void {
    this.sampler = {...DEFAULT_SAMPLER, ...textureParameters};
    const {device, sampler, texture, video} = this;
    if (!video?.hasCurrentFrame || this.isTextureCurrent(video.element)) {
      return;
    }
    const {videoWidth: width, videoHeight: height} = video.element;
    const next = device.createTexture({format: 'rgba8unorm', width, height, mipLevels: 1, sampler});
    this.copyFrame(next, video.element);
    texture?.destroy();
    this.texture = next;
  }

  /** Stops the video, if nothing else shows it. */
  destroy(): void {
    this.closeVideo();
    this.texture?.destroy();
    this.texture = null;
    this.canvas = null;
  }

  private openVideo(): void {
    const {callbacks, urls} = this;
    const video =
      [...playingVideos].find(playing => hasSameUrls(playing.urls, urls)) ?? new PlayingVideo(urls);
    playingVideos.add(video);
    video.viewerCount++;
    this.video = video;
    this.listeners = new AbortController();
    const {signal} = this.listeners;
    video.addEventListener('frame', () => this.showFrame(video.element), {signal});
    video.addEventListener('refusal', callbacks.onUpdateNeeded, {signal});
    video.addEventListener(
      'failure',
      event => {
        // The last frame stays.
        this.closeVideo();
        callbacks.onUpdateNeeded();
        callbacks.onError((event as CustomEvent<Error>).detail);
      },
      {signal}
    );
  }

  private closeVideo(): void {
    const {video} = this;
    if (video) {
      this.video = null;
      this.listeners.abort();
      if (--video.viewerCount === 0) video.stop();
    }
  }

  /** Whether the texture has the size of the video, and the filter of the last `update`. */
  private isTextureCurrent({videoWidth, videoHeight}: HTMLVideoElement): boolean {
    const {texture, sampler} = this;
    return (
      texture?.width === videoWidth &&
      texture.height === videoHeight &&
      texture.sampler.props.magFilter === sampler.magFilter
    );
  }

  /**
   * Copies the current frame of a video into a texture of its size. WebGPU converts the colors of a
   * video in another way than WebGL and a canvas: up to 9 of 255 in a channel. So it gets a canvas.
   */
  private copyFrame(texture: Texture, element: HTMLVideoElement): void {
    if (this.device.type !== 'webgpu') {
      texture.copyExternalImage({image: element});
      return;
    }
    const {width, height} = texture;
    if (this.canvas?.width !== width || this.canvas.height !== height) {
      this.canvas = new OffscreenCanvas(width, height);
    }
    const context = this.canvas.getContext('2d')!;
    // A video can be transparent.
    context.clearRect(0, 0, width, height);
    context.drawImage(element, 0, 0, width, height);
    texture.copyExternalImage({image: this.canvas});
  }

  private showFrame(element: HTMLVideoElement): void {
    if (this.isTextureCurrent(element)) {
      this.copyFrame(this.texture!, element);
      this.callbacks.onFrame();
    } else {
      this.callbacks.onUpdateNeeded();
    }
  }
}
