// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {log} from '@deck.gl/core';
import {getErrorStatus} from './basemap-error';
import {sliceTileInWorker} from './fill-worker';
import type {SourceTileIndex} from './source-tiles';
import {isTileBytes, type TileBytes} from './tile-task-loader';
import {sliceVectorTile} from './vector-tile-slice';

/** The most zoom levels above a missing tile where an ancestor is searched, as in MapLibre GL JS. */
export const MAX_ANCESTOR_LEVELS = 10;

/** The most bytes of ancestor tiles that a source keeps for the next missing tiles. */
const MAX_KEPT_BYTES = 16 * 1024 * 1024;

/** What an ancestor without bytes adds to the kept bytes, so that their number has a limit too. */
const ENTRY_BYTES = 1024;

/** Requests one tile of a source. The result is a `TileBytes`, or empty for a tile without data. */
type RequestTile = (tile: {index: SourceTileIndex; id: string; signal: AbortSignal}) => Promise<unknown>;

/**
 * The tile of an ancestor: `missing` if the server does not have it, `empty` for a tile without data, and
 * `decoded` if the `fetch` of the app gave something other than bytes, which is not kept.
 */
type Ancestor = 'missing' | 'empty' | 'decoded' | TileBytes;

/** A missing tile that has an ancestor. */
type SparseTile = {content: TileBytes | null};

type AncestorEntry = {
  promise: Promise<Ancestor>;
  controller: AbortController;
  /** How many tiles wait for the request. */
  waiting: number;
  isSettled: boolean;
  byteLength: number;
  /** The result of the request. */
  ancestor?: Ancestor;
  /** Whether the source loaded this tile itself. */
  exists?: boolean;
};

/**
 * Whether a tile failed because the server does not have it. As in MapLibre GL JS, this is a 404
 * only: a response without content, such as a 204, is a tile that exists and has nothing in it.
 */
export function isMissingTileError(error: unknown): boolean {
  return getErrorStatus(error) === 404;
}

/**
 * Makes the missing tiles of a `sparse` vector source: the part of the nearest ancestor that
 * exists, as MapLibre GL JS does. The search goes up one zoom level at a time, to
 * `MAX_ANCESTOR_LEVELS` levels above the tile, and not below the `minzoom` of the source.
 *
 * MapLibre GL JS requests the ancestors again for each missing tile. Here the tiles share them: a
 * source requests an ancestor one time, also when it is missing, while it is in `MAX_KEPT_BYTES`.
 */
export class SparseTileLoader {
  /** The ancestors by tile id, least recently used first. */
  private readonly entries = new Map<string, AncestorEntry>();
  private keptBytes = 0;
  private hasWarned = false;

  constructor(
    private readonly minZoom: number,
    private readonly requestTile: RequestTile
  ) {}

  /**
   * The content of a missing tile, cut from the nearest ancestor that exists: null if the ancestor has
   * no data. The result is null if there is no such ancestor.
   * Rejects when `signal` cancels the tile, or when an ancestor fails in another way than a 404.
   */
  async load(target: SourceTileIndex, signal?: AbortSignal, getPriority?: () => number): Promise<SparseTile | null> {
    // The tile is itself an ancestor of deeper tiles.
    this.keepMissing(target);
    const lowestZoom = Math.max(target.z - MAX_ANCESTOR_LEVELS, this.minZoom, 0);
    for (let z = target.z - 1; z >= lowestZoom; z--) {
      const scale = 2 ** (target.z - z);
      const index = {x: Math.floor(target.x / scale), y: Math.floor(target.y / scale), z};
      const ancestor = await this.getAncestor(index, signal);
      if (ancestor !== 'missing') {
        try {
          return await this.slice(ancestor, index, target, signal, getPriority);
        } catch (error) {
          // The next tile requests an ancestor that cannot be read again.
          if (!signal?.aborted) {
            this.forget(index, ancestor);
          }
          throw error;
        }
      }
    }
    return null;
  }

  private async slice(
    data: Exclude<Ancestor, 'missing'>,
    ancestor: SourceTileIndex,
    target: SourceTileIndex,
    signal?: AbortSignal,
    getPriority?: () => number
  ): Promise<SparseTile | null> {
    if (data === 'empty') {
      return {content: null};
    }
    if (data === 'decoded') {
      if (!this.hasWarned) {
        this.hasWarned = true;
        log.warn(
          '[BasemapLayer] The `fetch` prop decodes the tiles of a `sparse` source itself, so its missing ' +
            'tiles cannot be cut from their ancestors and stay empty'
        )();
      }
      return null;
    }
    const {bytes, options} = data;
    const mvt = {...options.mvt, tileIndex: target};
    const slice = {ancestor, target, ...(mvt.layers ? {layers: mvt.layers} : {})};
    const isWorkerUsed = (options.core as {worker?: unknown} | undefined)?.worker !== false;
    // The cache keeps the bytes; the worker gets a copy.
    const result =
      isWorkerUsed && bytes.byteLength > 0
        ? await sliceTileInWorker(() => ({bytes: bytes.slice(0), slice}), signal, getPriority)
        : null;
    signal?.throwIfAborted();
    // If the worker cannot read the tile, the error comes from here.
    const cut = result && 'bytes' in result ? result.bytes : sliceVectorTile(bytes, slice);
    return {content: {...data, bytes: cut, options: {...options, mvt, signal}}};
  }

  /** The tile of an ancestor: from the cache, from a request that runs, or from a new request. */
  private async getAncestor(index: SourceTileIndex, signal?: AbortSignal): Promise<Ancestor> {
    signal?.throwIfAborted();
    const id = getTileId(index);
    let entry = this.entries.get(id);
    if (entry) {
      this.entries.delete(id);
      this.entries.set(id, entry);
    } else {
      entry = this.request(index, id);
    }
    if (entry.isSettled) {
      return entry.promise;
    }
    entry.waiting++;
    let onAbort: (() => void) | undefined;
    try {
      const aborted = new Promise<never>((_, reject) => {
        onAbort = () => reject(signal!.reason);
        signal?.addEventListener('abort', onAbort, {once: true});
      });
      return await Promise.race([entry.promise, aborted]);
    } finally {
      signal?.removeEventListener('abort', onAbort!);
      entry.waiting--;
      // No tile needs the request any more.
      if (entry.waiting === 0 && !entry.isSettled) {
        this.remove(id, entry);
        entry.controller.abort();
      }
    }
  }

  private request(index: SourceTileIndex, id: string): AncestorEntry {
    const controller = new AbortController();
    const entry: AncestorEntry = {
      promise: Promise.resolve()
        .then(() => this.requestTile({index, id, signal: controller.signal}))
        .then(
          (data): Ancestor => (isTileBytes(data) ? data : data ? 'decoded' : 'empty'),
          (error): Ancestor => {
            if (isMissingTileError(error)) {
              return 'missing';
            }
            // The next tile requests it again.
            entry.isSettled = true;
            this.remove(id, entry);
            throw error;
          }
        )
        .then(ancestor => {
          this.settle(id, entry, ancestor);
          return ancestor;
        }),
      controller,
      waiting: 0,
      isSettled: false,
      byteLength: 0
    };
    // A request that all its tiles left can still fail.
    entry.promise.catch(() => {});
    this.entries.set(id, entry);
    return entry;
  }

  /** The source loaded this tile itself: an earlier or a running search does not make it missing. */
  setExists(index: SourceTileIndex): void {
    const entry = this.entries.get(getTileId(index));
    if (entry) {
      entry.exists = true;
      this.forget(index, 'missing');
    }
  }

  /** Forgets a tile if this is its kept result: the next search requests it again. */
  private forget(index: SourceTileIndex, ancestor: Ancestor): void {
    const id = getTileId(index);
    const entry = this.entries.get(id);
    if (entry?.ancestor === ancestor) {
      this.remove(id, entry);
    }
  }

  /**
   * Keeps that the server does not have a tile. This answer replaces an earlier one, and the answer of a
   * request that runs: only the tiles that wait for that request get it.
   */
  private keepMissing(index: SourceTileIndex): void {
    const id = getTileId(index);
    const previous = this.entries.get(id);
    if (previous?.ancestor !== 'missing') {
      if (previous) {
        this.remove(id, previous);
      }
      const entry: AncestorEntry = {
        promise: Promise.resolve<Ancestor>('missing'),
        controller: new AbortController(),
        waiting: 0,
        isSettled: false,
        byteLength: 0
      };
      this.entries.set(id, entry);
      this.settle(id, entry, 'missing');
    }
  }

  private settle(id: string, entry: AncestorEntry, ancestor: Ancestor): void {
    entry.isSettled = true;
    entry.ancestor = ancestor;
    if (this.entries.get(id) !== entry) {
      return;
    }
    if (entry.exists && ancestor === 'missing') {
      this.remove(id, entry);
      return;
    }
    entry.byteLength = ENTRY_BYTES + (typeof ancestor === 'string' ? 0 : ancestor.bytes.byteLength);
    this.keptBytes += entry.byteLength;
    for (const [oldId, old] of this.entries) {
      if (this.keptBytes <= MAX_KEPT_BYTES) {
        break;
      }
      if (old.isSettled) {
        this.remove(oldId, old);
      }
    }
  }

  private remove(id: string, entry: AncestorEntry): void {
    if (this.entries.get(id) === entry) {
      this.entries.delete(id);
      this.keptBytes -= entry.byteLength;
    }
  }
}

function getTileId({x, y, z}: SourceTileIndex): string {
  return `${x}-${y}-${z}`;
}
