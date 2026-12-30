// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {Deck, type DeckProps, type Layer, type View, type Viewport} from '@deck.gl/core';
import type {Adapter} from '@luma.gl/core';
import {expect} from 'vitest';
import {getBasemapLayers} from '../src/index';
import {isLayerDrawnIn} from '../src/layer-visibility';
import {readFrame} from './stable-frame';

/** The `raster-fade-duration` of a style that does not set it, in milliseconds. */
export const FADE_DURATION = 300;

/** The size of the tiles of `getRasterStyle` on the screen, in pixels. */
export const TILE_SIZE = 128;

/** The colors of the tiles of each zoom level, from zoom level 0. */
const ZOOM_COLORS = [
  [200, 60, 60],
  [60, 200, 60],
  [60, 60, 200],
  [200, 200, 60],
  [60, 200, 200],
  [200, 60, 200]
];

/** The color of a tile. In one zoom level, tiles side by side have different colors. */
export function getTileColor(z: number, x = 0, y = 0): number[] {
  return ZOOM_COLORS[z % ZOOM_COLORS.length].map(value => value + ((x + y) % 2) * 30);
}

/** The color between two colors. */
export function mixColors(from: number[], to: number[], part: number): number[] {
  return from.map((value, channel) => value + (to[channel] - value) * part);
}

export const wait = (milliseconds: number) =>
  new Promise<void>(resolve => {
    setTimeout(resolve, milliseconds);
  });

/** Draws the image of a tile on a canvas of 8 by 8 pixels. */
export type DrawTile = (context: CanvasRenderingContext2D, z: number, x: number, y: number) => void;

/** Raster tiles that the page draws. A request for a tile waits until the test makes it available. */
export class RasterTileService {
  private readonly waiting = new Map<string, () => void>();
  private isAvailable = (_key: string) => true;

  /** Without `drawTile`, a tile has the color that `getTileColor` returns. */
  constructor(
    private readonly drawTile: DrawTile = (context, z, x, y) => {
      context.fillStyle = `rgb(${getTileColor(z, x, y)})`;
      context.fillRect(0, 0, 8, 8);
    }
  ) {}

  /** Sets which tiles arrive, now and when they are requested later. A key is `z/x/y`. */
  setAvailable(isAvailable: (key: string) => boolean): void {
    this.isAvailable = isAvailable;
    for (const [key, resolve] of this.waiting) {
      if (isAvailable(key)) {
        this.waiting.delete(key);
        resolve();
      }
    }
  }

  /** Whether a tile does not arrive. */
  isHeld(z: number, x: number, y: number): boolean {
    return !this.isAvailable(`${z}/${x}/${y}`);
  }

  /** Whether a request waits for a tile. */
  hasWaitingRequest(): boolean {
    return this.waiting.size > 0;
  }

  /** The tile of a URL that ends with `z/x/y`. */
  async load(url: string): Promise<HTMLCanvasElement> {
    const key = url.split('/').slice(-3).join('/');
    if (!this.isAvailable(key)) {
      await new Promise<void>(resolve => {
        this.waiting.set(key, resolve);
      });
    }
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 8;
    const [z, x, y] = key.split('/').map(Number);
    this.drawTile(canvas.getContext('2d')!, z, x, y);
    return canvas;
  }
}

/** Returns a style for the URL template of the tiles. */
export type GetStyle = (tileUrl: string, paint?: Record<string, unknown>) => any;

/** A style with one raster layer. */
export const getRasterStyle: GetStyle = (tileUrl, paint = {}) => ({
  version: 8,
  sources: {imagery: {type: 'raster', tiles: [tileUrl], tileSize: TILE_SIZE}},
  layers: [{id: 'imagery', type: 'raster', source: 'imagery', paint}]
});

/**
 * A style with one raster layer over an `image` source. The image is the image of a tile, and it lies
 * on 30 by 30 degrees around a point.
 */
export function getImageStyle([longitude, latitude]: number[], tile = '0/0/0'): GetStyle {
  const [west, south, east, north] = [longitude - 15, latitude - 15, longitude + 15, latitude + 15];
  const coordinates = [
    [west, north],
    [east, north],
    [east, south],
    [west, south]
  ];
  return (tileUrl, paint = {}) => ({
    version: 8,
    sources: {imagery: {type: 'image', url: tileUrl.replace('{z}/{x}/{y}', tile), coordinates}},
    layers: [{id: 'imagery', type: 'raster', source: 'imagery', paint}]
  });
}

export type RasterFadeDeckOptions = {
  deviceType: 'webgl' | 'webgpu';
  adapters: Adapter[];
  /** The height of the canvas, in pixels. */
  size: number;
  /** The width of the canvas, in pixels. Default: `size`. */
  width?: number;
  mode?: 'map' | 'globe';
  view: View | View[];
  /** With several views, the state of each view by its id. */
  viewState: Record<string, unknown>;
  getStyle?: GetStyle;
  /** The paint properties of the raster layer. */
  paint?: Record<string, unknown>;
  service?: RasterTileService;
  /** The `layerFilter` of the deck. */
  layerFilter?: DeckProps['layerFilter'];
};

/** A deck with one raster layer. Its fades have a clock that the test moves. */
export class RasterFadeDeck {
  readonly service: RasterTileService;
  readonly errors: string[] = [];
  /** The frames that the deck drew. */
  frameCount = 0;
  /** The last frame that `drawFrame` returned, as a PNG data URL. */
  lastFrame: string | null = null;

  private readonly canvas = document.createElement('canvas');
  private readonly deck: Deck<any>;
  private readonly options: RasterFadeDeckOptions;
  private time = 0;
  private capture: ((frame: ImageData) => void) | null = null;

  constructor(options: RasterFadeDeckOptions) {
    const {deviceType, adapters, size, width = size, view, viewState, layerFilter} = options;
    const {getStyle = getRasterStyle} = options;
    this.service = options.service ?? new RasterTileService();
    this.options = options;
    const {canvas} = this;
    canvas.style.cssText = `position: absolute; left: 0; top: 0; width: ${width}px; height: ${size}px;`;
    document.body.append(canvas);
    this.deck = new Deck<any>({
      canvas,
      width,
      height: size,
      useDevicePixels: false,
      deviceProps: {type: deviceType, adapters},
      onDeviceInitialized: device => expect(device.type).toBe(deviceType),
      views: view,
      viewState,
      layerFilter,
      layers: this.createLayers(getStyle),
      onError: error => {
        this.errors.push(String(error?.message ?? error));
      },
      onAfterRender: () => {
        this.frameCount++;
        const {capture} = this;
        this.capture = null;
        if (capture) {
          this.lastFrame = canvas.toDataURL('image/png');
          capture(readFrame(this.deck, width, size, '#ffffff'));
        }
      }
    });
  }

  setView(viewState: Record<string, unknown>): void {
    this.deck.setProps({viewState});
  }

  setViews(views: View[]): void {
    this.deck.setProps({views});
  }

  getViewports(): Viewport[] {
    return this.deck.getViewports();
  }

  setStyle(getStyle: GetStyle): void {
    this.deck.setProps({layers: this.createLayers(getStyle)});
  }

  /**
   * Draws the view at a time of the clock, in milliseconds. The frame shows all the tiles of the view
   * that the service has.
   */
  async drawFrame(time: number): Promise<ImageData> {
    this.time = time;
    const start = Date.now();
    for (;;) {
      // A frame after a change of the view selects the tiles of the view. So this tests before the
      // frame and after it.
      const isSettled = this.isSettled();
      const frame = await this.captureFrame();
      if (isSettled && this.isSettled()) {
        return frame;
      }
      if (Date.now() - start > 60_000) {
        throw new Error('The tiles did not load');
      }
      await wait(20);
    }
  }

  /** Whether the deck will draw one more frame without a change of the test. */
  needsFrame(): boolean {
    const {layerManager} = this.deck as any;
    return Boolean(this.deck.needsRedraw()) || Boolean(layerManager.needsUpdate());
  }

  /** Whether all layers are loaded. */
  isLoaded(): boolean {
    return this.getLayers().every(layer => layer.isLoaded);
  }

  /** The zoom levels of the tiles that the deck draws in one of its views, lowest first. */
  getDrawnZooms(viewIndex = 0): number[] {
    const viewport = this.deck.getViewports()[viewIndex];
    const tiles = this.getLayers()
      .filter(layer => !layer.isComposite && isLayerDrawnIn(layer, viewport))
      .map(layer => (layer.props as any).tile)
      .filter(tile => tile?.content);
    return [...new Set<number>(tiles.map(tile => tile.index.z))].sort((a, b) => a - b);
  }

  finalize(): void {
    this.deck.finalize();
    this.canvas.remove();
  }

  private createLayers(getStyle: GetStyle): Layer[] {
    const {mode = 'map', paint} = this.options;
    const layers: Layer[] = getBasemapLayers({
      idPrefix: 'basemap',
      mode,
      zoom: 0,
      fetch: (async (url: string) => createImageBitmap(await this.service.load(url))) as any,
      styleDefinition: getStyle('https://tiles.test/{z}/{x}/{y}', paint)
    });
    return layers.map((layer: any) => layer.clone({rasterFadeClock: () => this.time}));
  }

  private getLayers(): Layer[] {
    return (this.deck as any).layerManager?.getLayers() ?? [];
  }

  /** The selected tiles of each view of each tile layer. */
  private getSelections(): any[][] {
    return this.getLayers().flatMap((layer: any) =>
      [...(layer.state?.tilesetViews?.values() ?? [])].map(view => view.selectedTiles ?? [])
    );
  }

  private isSettled(): boolean {
    const {layerManager} = this.deck as any;
    const layers = this.getLayers();
    if (!layers.length || layerManager.needsUpdate()) {
      return false;
    }
    const selections = this.getSelections();
    const pipelines = layers.flatMap(layer => layer.getModels().map(model => model.pipeline));
    return (
      (!selections.length || selections.some(tiles => tiles.length)) &&
      selections
        .flat()
        .every(({isSettled, index: {z, x, y}}) => isSettled || this.service.isHeld(z, x, y)) &&
      // The image of an `image` source.
      (this.service.hasWaitingRequest() ||
        layers.every((layer: any) => !layer.internalState.isAsyncPropLoading())) &&
      // WebGL links a pipeline when it is first drawn, and does not report it as pending.
      (this.options.deviceType === 'webgl' || pipelines.every(pipeline => !pipeline?.isPending))
    );
  }

  private captureFrame(): Promise<ImageData> {
    return new Promise(resolve => {
      this.capture = resolve;
      this.deck.redraw('capture');
    });
  }
}
