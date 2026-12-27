// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest';

import type {
  RasterRequest,
  RasterResponse
} from '../examples/layers/basemap-native-crs-raster/raster-messages';
import type {RasterLevel, RasterWindow} from '../examples/layers/basemap-native-crs-raster/raster-window';

/** A stand-in for the module worker: it records the messages and lets a test send replies. */
class FakeWorker {
  static instances: FakeWorker[] = [];
  readonly messages: RasterRequest[] = [];
  terminated = false;
  onmessage: ((event: {data: RasterResponse}) => void) | null = null;
  onerror: ((event: {message: string}) => void) | null = null;

  constructor() {
    FakeWorker.instances.push(this);
  }

  postMessage(message: RasterRequest): void {
    this.messages.push(message);
  }

  terminate(): void {
    this.terminated = true;
  }

  reply(response: RasterResponse): void {
    this.onmessage?.({data: response});
  }

  fail(message: string): void {
    this.onerror?.({message});
  }

  /** The request ID of the newest message of a type. */
  lastRequestId(type: 'open' | 'read'): number {
    const message = this.messages.filter(item => item.type === type).at(-1);
    if (!message || !('requestId' in message)) {
      throw new Error(`No ${type} request`);
    }
    return message.requestId;
  }
}

/** Node has no ImageData. */
class FakeImageData {
  constructor(
    readonly data: Uint8ClampedArray,
    readonly width: number,
    readonly height: number
  ) {}
}

const LEVEL: RasterLevel = {index: 0, width: 4, height: 4, resolution: 10};
const WINDOW = {bounds: [0, 0, 40, 40]} as unknown as RasterWindow;

/** Pixels of one gray value, so that each reply is recognizable. */
function pixels(value: number) {
  return {rgba: new Uint8ClampedArray(4).fill(value), width: 1, height: 1};
}

/** Settles in a few microtasks: a promise that did not settle by then still waits for a reply. */
function settled<T>(promise: Promise<T>): Promise<'pending' | 'resolved' | 'rejected'> {
  const pending = new Promise<'pending'>(resolve => setTimeout(() => resolve('pending'), 0));
  return Promise.race([
    promise.then(
      () => 'resolved' as const,
      () => 'rejected' as const
    ),
    pending
  ]);
}

/** Loads a new copy of the module, so that each test has its own shared worker. */
async function openRaster() {
  const {NativeRaster} = await import('../examples/layers/basemap-native-crs-raster/native-raster');
  const raster = new NativeRaster('https://example.com/raster.tif');
  const worker = FakeWorker.instances.at(-1)!;
  const opened = raster.open();
  worker.reply({type: 'open', requestId: worker.lastRequestId('open'), info: {} as never});
  await opened;
  return {raster, worker};
}

describe('native CRS raster example: raster worker requests', () => {
  beforeEach(() => {
    FakeWorker.instances = [];
    vi.resetModules();
    vi.stubGlobal('Worker', FakeWorker);
    vi.stubGlobal('ImageData', FakeImageData);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test('each reply resolves its own request, also out of order', async () => {
    const {raster, worker} = await openRaster();
    const first = raster.read(WINDOW, LEVEL);
    const firstId = worker.lastRequestId('read');
    const second = raster.read(WINDOW, LEVEL);
    const secondId = worker.lastRequestId('read');

    worker.reply({type: 'read', requestId: secondId, pixels: pixels(2)});
    worker.reply({type: 'read', requestId: firstId, pixels: pixels(1)});

    expect(Array.from((await first).image.data)).toEqual([1, 1, 1, 1]);
    expect(Array.from((await second).image.data)).toEqual([2, 2, 2, 2]);
  });

  test('an abort rejects at once, tells the worker, and ignores a late reply', async () => {
    const {raster, worker} = await openRaster();
    const abort = new AbortController();
    const read = raster.read(WINDOW, LEVEL, abort.signal);
    const requestId = worker.lastRequestId('read');

    abort.abort();
    await expect(read).rejects.toMatchObject({name: 'AbortError'});
    expect(worker.messages.at(-1)).toEqual({type: 'abort', requestId});

    worker.reply({type: 'read', requestId, pixels: pixels(9)});
    const next = raster.read(WINDOW, LEVEL);
    worker.reply({type: 'read', requestId: worker.lastRequestId('read'), pixels: pixels(3)});
    expect(Array.from((await next).image.data)).toEqual([3, 3, 3, 3]);
  });

  test('an error reply rejects only its request', async () => {
    const {raster, worker} = await openRaster();
    const failed = raster.read(WINDOW, LEVEL);
    const failedId = worker.lastRequestId('read');
    const ok = raster.read(WINDOW, LEVEL);
    const okId = worker.lastRequestId('read');

    worker.reply({type: 'error', requestId: failedId, message: 'bad block'});
    worker.reply({type: 'read', requestId: okId, pixels: pixels(4)});

    await expect(failed).rejects.toThrow('bad block');
    expect(Array.from((await ok).image.data)).toEqual([4, 4, 4, 4]);
  });

  test('a worker error rejects the pending requests and the requests after it', async () => {
    const {raster, worker} = await openRaster();
    const pending = raster.read(WINDOW, LEVEL);

    worker.fail('script error');
    await expect(pending).rejects.toThrow('The raster worker failed: script error');

    const later = raster.read(WINDOW, LEVEL);
    expect(await settled(later)).toBe('rejected');
    await expect(later).rejects.toThrow('The raster worker failed: script error');
  });

  test('a new raster gets a new worker after the failed one closes', async () => {
    const {raster, worker} = await openRaster();
    worker.fail('script error');
    raster.finalize();

    const {NativeRaster} = await import('../examples/layers/basemap-native-crs-raster/native-raster');
    const next = new NativeRaster('https://example.com/next.tif');
    const nextWorker = FakeWorker.instances.at(-1)!;
    expect(nextWorker).not.toBe(worker);
    const opened = next.open();
    nextWorker.reply({type: 'open', requestId: nextWorker.lastRequestId('open'), info: {} as never});
    expect(await settled(opened)).toBe('resolved');
  });

  test('the worker stops when the last raster closes', async () => {
    const {raster, worker} = await openRaster();

    raster.finalize();

    expect(worker.messages.at(-1)).toMatchObject({type: 'finalize'});
    expect(worker.terminated).toBe(true);
  });

  test('closing the last raster stops its pending requests and the worker', async () => {
    const {raster, worker} = await openRaster();
    const read = raster.read(WINDOW, LEVEL);
    const requestId = worker.lastRequestId('read');

    raster.finalize();

    expect(await settled(read)).toBe('rejected');
    await expect(read).rejects.toMatchObject({name: 'AbortError'});
    expect(worker.messages).toContainEqual({type: 'abort', requestId});
    expect(worker.terminated).toBe(true);
  });

  test('the worker stays while another raster is open', async () => {
    const {raster, worker} = await openRaster();
    const {NativeRaster} = await import('../examples/layers/basemap-native-crs-raster/native-raster');
    const other = new NativeRaster('https://example.com/other.tif');

    raster.finalize();
    expect(worker.terminated).toBe(false);

    other.finalize();
    expect(worker.terminated).toBe(true);
  });
});
