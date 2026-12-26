// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {Bounds} from './grid';
import type {RasterInfo} from './raster-reader';
import type {RasterRequest, RasterResponse} from './raster-messages';
import type {RasterLevel, RasterTint, RasterWindow} from './raster-window';

export type {RasterInfo} from './raster-reader';

/** A block of pixels of a raster, ready to draw. */
export type RasterImage = {
  /** The pixels, as RGBA. */
  image: ImageData;
  /** The bounds of the block in the coordinate reference system of the raster. */
  bounds: Bounds;
  /** The level that the block was read from. */
  level: RasterLevel;
};

type Pending = {
  readerId: number;
  resolve: (response: RasterResponse) => void;
  reject: (error: Error) => void;
};

function createAbortError(): DOMException {
  return new DOMException('Aborted', 'AbortError');
}

/** One worker decodes the blocks of all rasters, away from the main thread. */
class RasterWorker {
  private worker: Worker | null = null;
  private readonly pending = new Map<number, Pending>();
  private nextId = 1;
  private readers = 0;
  /** Set when the worker failed: requests reject with it at once until the last reader closes. */
  private failure: Error | null = null;

  createReader(url: string, tint?: RasterTint): number {
    const readerId = this.nextId++;
    this.readers++;
    this.post({type: 'create', readerId, url, tint});
    return readerId;
  }

  /** Closes a reader. Its pending requests reject, and the last reader stops the worker. */
  finalizeReader(readerId: number): void {
    for (const [requestId, pending] of this.pending) {
      if (pending.readerId === readerId) {
        this.pending.delete(requestId);
        this.post({type: 'abort', requestId});
        pending.reject(createAbortError());
      }
    }
    this.post({type: 'finalize', readerId});
    this.readers--;
    if (this.readers === 0) {
      // The next reader starts a new worker, also after a worker error.
      this.worker?.terminate();
      this.worker = null;
      this.failure = null;
    }
  }

  /** Sends a request and resolves with the response. An abort rejects at once. */
  request(
    message: {type: 'open'; readerId: number} | {type: 'read'; readerId: number; window: RasterWindow},
    signal?: AbortSignal
  ): Promise<RasterResponse> {
    if (signal?.aborted) {
      return Promise.reject(signal.reason ?? createAbortError());
    }
    if (this.failure) {
      return Promise.reject(this.failure);
    }
    const requestId = this.nextId++;
    return new Promise<RasterResponse>((resolve, reject) => {
      const onAbort = () => {
        this.pending.delete(requestId);
        this.post({type: 'abort', requestId});
        reject(signal?.reason ?? createAbortError());
      };
      signal?.addEventListener('abort', onAbort, {once: true});
      this.pending.set(requestId, {
        readerId: message.readerId,
        resolve: response => {
          signal?.removeEventListener('abort', onAbort);
          resolve(response);
        },
        reject: error => {
          signal?.removeEventListener('abort', onAbort);
          reject(error);
        }
      });
      this.post({...message, requestId});
    });
  }

  private post(message: RasterRequest): void {
    if (!this.failure) {
      this.getWorker().postMessage(message);
    }
  }

  private getWorker(): Worker {
    if (!this.worker) {
      const worker = new Worker(new URL('./raster-worker.ts', import.meta.url), {
        type: 'module',
        name: 'Native CRS raster decode'
      });
      worker.onmessage = (event: MessageEvent<RasterResponse>) => {
        const response = event.data;
        const pending = this.pending.get(response.requestId);
        this.pending.delete(response.requestId);
        if (!pending) {
          return;
        }
        if (response.type === 'error') {
          pending.reject(new Error(response.message));
        } else {
          pending.resolve(response);
        }
      };
      worker.onerror = event => {
        const error = new Error(`The raster worker failed: ${event.message}`);
        this.failure = error;
        for (const pending of this.pending.values()) {
          pending.reject(error);
        }
        this.pending.clear();
        worker.terminate();
      };
      this.worker = worker;
    }
    return this.worker;
  }
}

let sharedWorker: RasterWorker | null = null;

/**
 * Reads blocks of pixels from a Cloud Optimized GeoTIFF with HTTP range requests. A worker reads
 * and decodes the blocks, so that the frames continue while a block loads.
 */
export class NativeRaster {
  /** The URL of the GeoTIFF. */
  readonly url: string;
  private readonly worker: RasterWorker;
  private readonly readerId: number;
  private opened = false;
  private finalized = false;

  constructor(url: string, tint?: RasterTint) {
    this.url = url;
    sharedWorker ||= new RasterWorker();
    this.worker = sharedWorker;
    this.readerId = this.worker.createReader(url, tint);
  }

  /** Reads the header of the file. */
  async open(signal?: AbortSignal): Promise<RasterInfo> {
    const response = await this.worker.request({type: 'open', readerId: this.readerId}, signal);
    if (response.type !== 'open') {
      throw new Error(`${this.url}: unexpected response from the raster worker`);
    }
    this.opened = true;
    return response.info;
  }

  /** Reads one block of whole pixels. The file's pixels are not resampled. */
  async read(window: RasterWindow, level: RasterLevel, signal?: AbortSignal): Promise<RasterImage> {
    if (!this.opened) {
      throw new Error('Call open() before read()');
    }
    const response = await this.worker.request(
      {type: 'read', readerId: this.readerId, window},
      signal
    );
    if (response.type !== 'read') {
      throw new Error(`${this.url}: unexpected response from the raster worker`);
    }
    const {rgba, width, height} = response.pixels;
    return {image: new ImageData(rgba, width, height), bounds: window.bounds, level};
  }

  /** Stops the requests of the source. */
  finalize(): void {
    if (!this.finalized) {
      this.finalized = true;
      this.worker.finalizeReader(this.readerId);
    }
  }
}
