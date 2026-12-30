// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// deck.gl-community
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {getBasemapResourceFetch, type BasemapTransformRequest} from './basemap-request';
import {GLYPH_RANGE_SIZE, parseGlyphRange} from './glyph-pbf';
import type {Glyph} from './glyph-pbf';
import {
  BasemapFetchError,
  getBasemapLoadError,
  type BasemapLoadErrorHandler
} from './basemap-error';
import {canContainClusters, isCluster, toGraphemes} from './graphemes';
import {isLocalGlyph, loadLocalGlyphFont} from './local-glyphs';

/** Options for a {@link GlyphStore}. */
export type GlyphStoreOptions = {
  /** The style's `glyphs` URL, with `{fontstack}` and `{range}`. */
  url: string;
  /** Base URL that a relative `glyphs` URL resolves against, normally the style URL. */
  baseUrl?: string;
  fetch?: typeof fetch;
  fetchOptions?: RequestInit;
  /** Called for each range that fails to load, in place of the warning logged without it. */
  onError?: BasemapLoadErrorHandler;
  /** Changes each glyph range request before it is sent (see `BasemapTransformRequest`). */
  transformRequest?: BasemapTransformRequest | null;
};

/** The last range of the basic plane of Unicode. Most glyph servers have no ranges past it. */
const LAST_BASIC_RANGE = 0xff;

/**
 * Bound on the font stacks a store keeps glyphs for: stacks come from untrusted style and tile
 * data. When full, the stack used least recently is dropped, and loaded again if asked for,
 * unless a consumer retains it (see {@link GlyphStore.retain}).
 */
export const MAX_GLYPH_STACKS = 64;

/** Bound on the font stacks one consumer, such as a label layer, can retain. */
export const MAX_RETAINED_GLYPH_STACKS = 2 * MAX_GLYPH_STACKS;

/**
 * Bound on the font stacks all the consumers of a store can retain together: the store never
 * holds more than these, or {@link MAX_GLYPH_STACKS} when more.
 */
export const MAX_STORE_RETAINED_GLYPH_STACKS = 4 * MAX_GLYPH_STACKS;

/** The glyphs of one font stack. */
type StackEntry = {
  metricVersion?: object;
  /** Each range, by its index, as a map from code point, or null when it failed to load. */
  ranges: Map<number, Map<number, Glyph> | null>;
  requests: Map<number, Promise<void>>;
  /** The load of the stack's web fonts for local glyphs, null once there is none to wait for. */
  localFont?: Promise<void> | null;
};

let lastStoreId = 0;

// A range load or stack eviction can change advances even when the stack count is unchanged.
// Read the existing stack table without changing its eviction order.
const stacksByStore = new WeakMap<GlyphStore, Map<string, StackEntry>>();
const metricVersions = new WeakMap<GlyphStore, object>();

/** Identifies the current glyph metrics without retaining the store or its bitmaps. */
export function getGlyphMetricVersion(store: GlyphStore, fontStack?: string): object | undefined {
  if (fontStack !== undefined) {
    const stacks = stacksByStore.get(store);
    if (stacks) {
      return stacks.get(fontStack)?.metricVersion;
    }
  }
  return metricVersions.get(store);
}

/** The graphemes of a text. Most texts have only characters, and need no list of them. */
function iterateGraphemes(text: string): Iterable<string> {
  return canContainClusters(text) ? toGraphemes(text) : text;
}

/**
 * The glyph ranges of a style's `glyphs` URL, loaded per font stack and range as labels need
 * them, as MapLibre GL JS loads them. The browser's fonts draw the characters of a range that fails
 * to load, as in MapLibre (see `getStyleGlyph`).
 */
export class GlyphStore {
  /**
   * Names this store among others, as of a style loaded again: a new store for the same URL holds
   * none of the glyphs this one loaded.
   */
  readonly id = ++lastStoreId;
  readonly url: string;
  /**
   * Whether a glyph range failed to load that a new store for the same URL may load. Such a range
   * is not loaded again. A file that the server does not have for a range past the basic plane,
   * such as that of an emoji, does not count: most servers have none of them.
   */
  failed = false;
  private readonly fetch: typeof fetch;
  private readonly fetchOptions?: RequestInit;
  private readonly onError?: BasemapLoadErrorHandler;
  private readonly stacks = new Map<string, StackEntry>();
  /** The font stacks each consumer retains (see `retain`). */
  private readonly retained = new Map<object, Set<string>>();
  /** The number of consumers that retain each font stack retained. */
  private readonly retainCounts = new Map<string, number>();
  /** Called once when a consumer next gives back a font stack (see `onRetainedFreed`). */
  private readonly freedListeners = new Map<object, () => void>();

  constructor({url, baseUrl, fetch: fetchFn, fetchOptions, transformRequest, onError}: GlyphStoreOptions) {
    stacksByStore.set(this, this.stacks);
    this.url = resolveGlyphsUrl(url, baseUrl);
    this.fetch = getBasemapResourceFetch('Glyphs', 'arrayBuffer', {fetch: fetchFn, transformRequest});
    this.fetchOptions = fetchOptions;
    this.onError = onError;
  }

  /**
   * The glyph of a code point: `null` when its range has no glyph for it, and `undefined` while the
   * range is not loaded or when it failed to load. Then `hasGlyphs` is true.
   */
  getGlyph(fontStack: string, codePoint: number): Glyph | null | undefined {
    const range = this.getStack(fontStack, false)?.ranges.get(getGlyphRange(codePoint));
    return range ? (range.get(codePoint) ?? null) : undefined;
  }

  /**
   * Whether the range of every character of `text` is loaded, or has failed, and the fonts of local
   * glyphs are there. The browser's fonts draw the grapheme clusters, which need no range.
   */
  hasGlyphs(fontStack: string, text: string): boolean {
    const stack = this.getStack(fontStack, false);
    // The characters of a range share one check. Only remember it for this call.
    let checkedRange = -1;
    for (const grapheme of iterateGraphemes(text)) {
      const codePoint = grapheme.codePointAt(0)!;
      const range = isCluster(grapheme) ? null : getGlyphRange(codePoint);
      if (range === checkedRange) {
        continue;
      }
      if (range !== null && stack?.ranges.has(range)) {
        checkedRange = range;
      } else if ((range !== null && !isLocalGlyph(codePoint)) || this.loadLocalFont(fontStack)) {
        return false;
      }
    }
    return true;
  }

  /**
   * Loads the ranges of the characters of `texts` that are not loaded yet. Resolves when they are,
   * or have failed; returns null when there is nothing to load.
   */
  load(fontStack: string, texts: Iterable<string>): Promise<void> | null {
    const stack = this.getStack(fontStack, true)!;
    const pending = new Set<Promise<void>>();
    for (const text of texts) {
      for (const grapheme of iterateGraphemes(text)) {
        const codePoint = grapheme.codePointAt(0)!;
        const range = getGlyphRange(codePoint);
        const isDrawnAsCluster = isCluster(grapheme);
        if (!isDrawnAsCluster && stack.ranges.has(range)) {
          continue;
        }
        if (isDrawnAsCluster || isLocalGlyph(codePoint)) {
          const localFont = this.loadLocalFont(fontStack);
          if (localFont) {
            pending.add(localFont);
          }
          continue;
        }
        let request = stack.requests.get(range);
        if (!request) {
          request = this.loadRange(fontStack, range).then(async glyphs => {
            if (!glyphs) {
              await this.loadLocalFont(fontStack);
            }
            stack.ranges.set(range, glyphs);
            stack.metricVersion = {};
            metricVersions.set(this, stack.metricVersion);
            stack.requests.delete(range);
          });
          stack.requests.set(range, request);
        }
        pending.add(request);
      }
    }
    return pending.size ? Promise.all(pending).then(() => {}) : null;
  }

  /**
   * Keeps the glyphs of `fontStack` for `owner` until it gives the stack back (see `retainOnly`
   * and `release`). A label layer retains the font stack of each label it draws or waits for
   * before it loads any, so that loading some of them does not drop the others: a batch of
   * labels in more than {@link MAX_GLYPH_STACKS} font stacks could otherwise never load.
   *
   * Returns false when the stack cannot be retained: `owner` retains
   * {@link MAX_RETAINED_GLYPH_STACKS} stacks already, or the store's consumers
   * {@link MAX_STORE_RETAINED_GLYPH_STACKS}. Font stacks come from untrusted tile data, so
   * those bounds hold whatever a tile names; a label layer leaves the labels of a font stack it
   * cannot retain undrawn, as those of a glyph range that fails to load.
   */
  retain(owner: object, fontStack: string): boolean {
    let owned = this.retained.get(owner);
    if (owned?.has(fontStack)) {
      return true;
    }
    const count = this.retainCounts.get(fontStack) || 0;
    if (
      (owned?.size ?? 0) >= MAX_RETAINED_GLYPH_STACKS ||
      (!count && this.retainCounts.size >= MAX_STORE_RETAINED_GLYPH_STACKS)
    ) {
      return false;
    }
    if (!owned) {
      owned = new Set();
      this.retained.set(owner, owned);
    }
    owned.add(fontStack);
    this.retainCounts.set(fontStack, count + 1);
    return true;
  }

  /** Gives back the font stacks `owner` retains other than `fontStacks` (see `retain`). */
  retainOnly(owner: object, fontStacks: ReadonlySet<string>): void {
    const owned = this.retained.get(owner);
    if (!owned) {
      return;
    }
    let freed = false;
    for (const fontStack of owned) {
      if (!fontStacks.has(fontStack)) {
        owned.delete(fontStack);
        this.unretain(fontStack);
        freed = true;
      }
    }
    if (!owned.size) {
      this.retained.delete(owner);
    }
    this.evict();
    if (freed) {
      this.generation++;
      const listeners = [...this.freedListeners.values()];
      this.freedListeners.clear();
      for (const listener of listeners) {
        listener();
      }
    }
  }

  /** Gives back the font stacks `owner` retains (see `retain`). */
  release(owner: object): void {
    this.freedListeners.delete(owner);
    this.retainOnly(owner, new Set());
  }

  /**
   * Counts the times a consumer gave back font stacks: a `retain` refused before may succeed
   * once it has changed.
   */
  generation = 0;

  /**
   * Calls `listener` once, the next time a consumer gives back font stacks, in place of the
   * listener `owner` set before; null removes it. A label layer whose font stacks were refused
   * updates again then, to retain and load them.
   */
  onRetainedFreed(owner: object, listener: (() => void) | null): void {
    if (listener) {
      this.freedListeners.set(owner, listener);
    } else {
      this.freedListeners.delete(owner);
    }
  }

  /**
   * The URL of a range: the font names of the stack, each URL-encoded, joined by commas. Font
   * stacks can come from tile data (a data-driven `text-font`), so a name cannot add path
   * segments, a query or a fragment to the URL.
   */
  getRangeUrl(fontStack: string, range: number): string {
    const begin = range * GLYPH_RANGE_SIZE;
    // `encodeURIComponent` keeps dots: a name of only dots would be a `.` or `..` path segment.
    const encoded = fontStack
      .split(',')
      .map(name => (/^\.+$/.test(name) ? name.replace(/\./g, '%2E') : encodeURIComponent(name)))
      .join(',');
    return this.url.replace(/\{(fontstack|range)\}/g, (_, name) =>
      name === 'range' ? `${begin}-${begin + GLYPH_RANGE_SIZE - 1}` : encoded
    );
  }

  /** Loads the web fonts for the local glyphs of a font stack, or returns null when they are there. */
  private loadLocalFont(fontStack: string): Promise<void> | null {
    const stack = this.getStack(fontStack, true)!;
    if (stack.localFont === undefined) {
      const loading = loadLocalGlyphFont(fontStack);
      stack.localFont = loading
        ? loading.then(() => {
            stack.localFont = null;
          })
        : null;
    }
    return stack.localFont;
  }

  /** The glyphs of a range, or null when it fails to load: the browser's fonts draw it then. */
  private async loadRange(fontStack: string, range: number): Promise<Map<number, Glyph> | null> {
    try {
      const glyphs = new Map<number, Glyph>();
      const url = this.getRangeUrl(fontStack, range);
      const response = await this.fetch(url, this.fetchOptions);
      if (!response.ok) {
        throw new BasemapFetchError(`HTTP ${response.status}`, url, response.status);
      }
      for (const glyph of parseGlyphRange(await response.arrayBuffer())) {
        if (getGlyphRange(glyph.id) === range) {
          glyphs.set(glyph.id, glyph);
        }
      }
      return glyphs;
    } catch (error) {
      const status = error instanceof BasemapFetchError ? error.status : 0;
      const isMissingFile = status >= 400 && status < 500;
      if (range <= LAST_BASIC_RANGE || !isMissingFile) {
        this.failed = true;
      }
      if (this.onError) {
        this.onError(
          getBasemapLoadError('glyphs', error, {url: this.getRangeUrl(fontStack, range)})
        );
      } else {
        // biome-ignore lint/suspicious/noConsole: a missing range changes the font of its characters.
        console.warn(`Failed to load glyphs ${this.getRangeUrl(fontStack, range)}`, error);
      }
      return null;
    }
  }

  private getStack(fontStack: string, create: boolean): StackEntry | undefined {
    let stack = this.stacks.get(fontStack);
    if (stack) {
      // Most recently used last.
      this.stacks.delete(fontStack);
      this.stacks.set(fontStack, stack);
    } else if (create) {
      stack = {ranges: new Map(), requests: new Map()};
      this.stacks.set(fontStack, stack);
      this.evict(fontStack);
    }
    return stack;
  }

  /**
   * Drops the font stacks used least recently, beyond the bound, except those retained and
   * `keep`, which is being loaded.
   */
  private evict(keep?: string): void {
    for (const fontStack of this.stacks.keys()) {
      if (this.stacks.size <= MAX_GLYPH_STACKS) {
        return;
      }
      if (fontStack !== keep && !this.isRetained(fontStack)) {
        this.stacks.delete(fontStack);
        metricVersions.set(this, {});
      }
    }
  }

  /** Whether a consumer draws or waits for `fontStack` (see `retain`). */
  isRetained(fontStack: string): boolean {
    return this.retainCounts.has(fontStack);
  }

  private unretain(fontStack: string): void {
    const count = this.retainCounts.get(fontStack)! - 1;
    if (count) {
      this.retainCounts.set(fontStack, count);
    } else {
      this.retainCounts.delete(fontStack);
    }
  }
}

/** The index of the range that holds a code point. */
export function getGlyphRange(codePoint: number): number {
  return Math.floor(codePoint / GLYPH_RANGE_SIZE);
}

/**
 * Resolves a relative `glyphs` URL against the style URL. The template's braces are kept, which
 * `URL` would encode.
 */
function resolveGlyphsUrl(url: string, baseUrl?: string): string {
  if (!baseUrl || /^[a-z][a-z\d+.-]*:/i.test(url)) {
    return url;
  }
  try {
    const resolved = new URL(
      url.replace(/[{}]/g, brace => (brace === '{' ? '%7B' : '%7D')),
      baseUrl
    );
    return resolved.href.replace(/%7B/gi, '{').replace(/%7D/gi, '}');
  } catch {
    return url;
  }
}
