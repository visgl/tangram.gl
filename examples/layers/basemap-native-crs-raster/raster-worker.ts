// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/// <reference lib="webworker" />

import {RasterReader} from './raster-reader';
import type {RasterRequest, RasterResponse} from './raster-messages';

// Decodes GeoTIFF blocks away from the main thread, so that a new block does not stop the frames.

const readers = new Map<number, RasterReader>();
const controllers = new Map<number, AbortController>();

const scope = self as unknown as DedicatedWorkerGlobalScope;

scope.onmessage = async (event: MessageEvent<RasterRequest>) => {
  const message = event.data;
  switch (message.type) {
    case 'create':
      readers.set(message.readerId, new RasterReader(message.url, message.tint));
      return;
    case 'finalize':
      readers.get(message.readerId)?.finalize();
      readers.delete(message.readerId);
      return;
    case 'abort':
      controllers.get(message.requestId)?.abort();
      controllers.delete(message.requestId);
      return;
    case 'open':
    case 'read':
      await run(message);
      return;
    default:
  }
};

async function run(message: Extract<RasterRequest, {type: 'open' | 'read'}>): Promise<void> {
  const {requestId} = message;
  const reader = readers.get(message.readerId);
  const controller = new AbortController();
  controllers.set(requestId, controller);
  try {
    if (!reader) {
      throw new Error('The raster is closed');
    }
    if (message.type === 'open') {
      const info = await reader.open(controller.signal);
      post({requestId, type: 'open', info});
    } else {
      const pixels = await reader.read(message.window, controller.signal);
      post({requestId, type: 'read', pixels}, [pixels.rgba.buffer]);
    }
  } catch (error) {
    if (!controller.signal.aborted) {
      post({requestId, type: 'error', message: error instanceof Error ? error.message : String(error)});
    }
  } finally {
    controllers.delete(requestId);
  }
}

function post(response: RasterResponse, transfer: Transferable[] = []): void {
  scope.postMessage(response, transfer);
}
