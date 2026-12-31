// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {log} from '@deck.gl/core';
import {
  BasemapFetchError,
  getBasemapLoadError,
  type BasemapLoadErrorHandler
} from './basemap-error';
import {derefLayers} from '@maplibre/maplibre-gl-style-spec';
import {
  getBasemapResourceFetch,
  type BasemapResourceType,
  type BasemapTransformRequest
} from './basemap-request';
import {
  BasemapSourceSchema,
  BasemapStyleSchema,
  ResolvedBasemapStyleSchema
} from './map-style-schema';
import {getPMTilesSourceFields, isPMTilesUrl, PMTILES_PROTOCOL} from './pmtiles-source';
import {isBasemapProtocolUrl} from './basemap-protocol';

/**
 * A basemap source entry from a style document.
 */
export type BasemapSource = {
  /** Source kind such as `vector` or `raster`. */
  type?: string;
  /**
   * Optional TileJSON URL used to resolve the source metadata, or a PMTiles archive,
   * `pmtiles://<archive URL>`, whose header resolves it.
   */
  url?: string;
  /** Inline tile templates for the source. */
  tiles?: string[];
  /** Minimum source zoom, when supplied by the style or TileJSON. */
  minzoom?: number;
  /** Maximum source zoom, when supplied by the style or TileJSON. */
  maxzoom?: number;
  /** Tile size in pixels. */
  tileSize?: number;
  /** Additional source properties are preserved verbatim. */
  [key: string]: unknown;
};

/**
 * A style layer entry used by the basemap runtime.
 */
export type BasemapStyleLayer = {
  /** Unique layer identifier. */
  id: string;
  /** Optional concrete style layer type such as `background`, `fill`, `line`, or `raster`. */
  type?: string;
  /** Legacy style layer id whose structural render properties are inherited. */
  ref?: string;
  /** Referenced source identifier. */
  source?: string;
  /** Referenced vector source-layer identifier. */
  'source-layer'?: string;
  /** Optional minimum zoom. */
  minzoom?: number;
  /** Optional maximum zoom. */
  maxzoom?: number;
  /** Optional style-spec filter: an expression, a legacy filter, `true` or `false`. */
  filter?: unknown[] | boolean;
  /** Paint properties from the source style layer. */
  paint?: Record<string, unknown>;
  /** Layout properties from the source style layer. */
  layout?: Record<string, unknown>;
  /** Additional layer properties are preserved verbatim. */
  [key: string]: unknown;
};

/** The source layer that MapLibre GL JS gives to the features of a GeoJSON source. */
export const GEOJSON_SOURCE_LAYER = '_geojsonTileLayer';

/** A style layer after legacy `ref` inheritance has been resolved. */
export type ResolvedBasemapStyleLayer = BasemapStyleLayer & {
  /** Concrete style layer type after optional `ref` inheritance. */
  type: string;
};

/**
 * A MapLibre or Mapbox style document consumed by the basemap runtime.
 */
export type BasemapStyle = {
  /** Style-spec version number. */
  version?: number;
  /** Optional style metadata, of any JSON type. */
  metadata?: unknown;
  /** Named source definitions used by the style. */
  sources?: Record<string, BasemapSource>;
  /** Ordered list of style layers. */
  layers?: BasemapStyleLayer[];
  /** Additional style properties are preserved verbatim. */
  [key: string]: unknown;
};

/**
 * A style document after all sources have been normalized and TileJSON-backed
 * sources have been resolved.
 */
export type ResolvedBasemapStyle = Omit<BasemapStyle, 'sources' | 'layers'> & {
  /** Fully resolved source definitions. */
  sources: Record<string, BasemapSource>;
  /** Style layers copied into a mutable array. */
  layers: ResolvedBasemapStyleLayer[];
};

/**
 * Load options accepted by {@link resolveBasemapStyle}.
 */
export type BasemapLoadOptions = {
  /** Base URL used to resolve relative source or tile URLs for in-memory styles. */
  baseUrl?: string;
  /** Optional custom fetch implementation. */
  fetch?: typeof fetch;
  /** Optional init object passed to the selected fetch implementation. */
  fetchOptions?: RequestInit;
  /**
   * Resolved sources by `getSourceKey` of their definition and base URL. A source whose key is in
   * the cache is not fetched again. Each resolution replaces the entries with its own sources.
   */
  sourceCache?: Map<string, BasemapSource>;
  /**
   * Called for each source whose TileJSON or GeoJSON data cannot be loaded, in place of the
   * warning that is logged without it.
   */
  onError?: BasemapLoadErrorHandler;
  /**
   * Changes each request before it is sent (see `BasemapTransformRequest`). `BasemapLayer` sets it
   * from its `transformRequest` prop.
   */
  transformRequest?: BasemapTransformRequest | null;
  /** Additional loader options are accepted for forward compatibility. */
  [key: string]: unknown;
} | null;

/**
 * A key of a source's content: its JSON with sorted object keys. Two sources with the same key
 * load the same tiles.
 */
export function getSourceKey(value: unknown): string {
  return JSON.stringify(value, (_key, item) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]]))
      : item
  );
}

/** Resolves a possibly relative URL against the provided base URL. */
function normalizeUrl(url: string | undefined, baseUrl?: string) {
  // A URL with a registered scheme is absolute, in whatever form its handler reads.
  if (!url || isBasemapProtocolUrl(url)) {
    return url;
  }

  try {
    return decodeURI(new URL(url, baseUrl).toString());
  } catch {
    return url;
  }
}

/**
 * Resolves the URL of an image or a video against the provided base URL. An absolute URL keeps its
 * characters, as in MapLibre GL JS: it has no `{z}` for which `normalizeUrl` decodes a URL.
 */
function resolveMediaUrl(url: string, baseUrl?: string): string {
  if (!url || /^[a-z][a-z\d+.-]*:/i.test(url)) {
    return url;
  }
  try {
    return new URL(url, baseUrl).href;
  } catch {
    return url;
  }
}

/** Resolves all tile templates in a source against the source base URL. */
function normalizeTiles(tiles: string[] | undefined, baseUrl?: string) {
  return Array.isArray(tiles) ? tiles.map(tile => normalizeUrl(tile, baseUrl) || tile) : tiles;
}

/** The last path segment of an ArcGIS service root that lists relative tile templates. */
const ARCGIS_SERVICE_ROOT = /\/(VectorTileServer|MapServer)$/i;

/**
 * The base URL for relative tile templates in a TileJSON. An ArcGIS service root, such as
 * `.../VectorTileServer`, lists `tile/{z}/{y}/{x}.pbf` relative to the root as a directory, so a
 * trailing slash is added. Every other TileJSON URL is used as it is, with standard URL resolution.
 */
function getTileJsonTileBaseUrl(tileJsonUrl: string | undefined) {
  if (!tileJsonUrl) {
    return tileJsonUrl;
  }

  try {
    const url = new URL(tileJsonUrl);
    if (ARCGIS_SERVICE_ROOT.test(url.pathname)) {
      url.pathname = `${url.pathname}/`;
    }
    return url.toString();
  } catch {
    return tileJsonUrl;
  }
}

/**
 * Fetches and parses a JSON resource with the `fetch`, `fetchOptions` and `transformRequest` of
 * `loadOptions`.
 */
export async function fetchJson(
  url: string,
  loadOptions: BasemapLoadOptions | undefined,
  resourceType: BasemapResourceType
) {
  const fetchFn = getBasemapResourceFetch(resourceType, 'json', loadOptions || undefined);
  const response = await fetchFn(url, loadOptions?.fetchOptions);

  if (!response.ok) {
    throw new BasemapFetchError(
      `Failed to load basemap resource: ${url} (${response.status})`,
      url,
      response.status
    );
  }

  return await response.json();
}

/** Source types whose `url` is fetched as TileJSON. The `url` of an `image` is the image itself. */
const TILEJSON_SOURCE_TYPES = new Set(['vector', 'raster', 'raster-dem']);

/**
 * TileJSON fields that may fill in a source, as MapLibre picks them. Every other TileJSON field,
 * including `type` and `url`, is ignored.
 */
const TILEJSON_SOURCE_KEYS = [
  'tiles',
  'minzoom',
  'maxzoom',
  'attribution',
  'bounds',
  'scheme',
  'tileSize',
  'encoding',
  'sparse'
] as const;

/** Copies the TileJSON fields a source may take into a fresh object. */
function pickTileJsonFields(tileJson: unknown): Partial<BasemapSource> {
  const fields: Record<string, unknown> = {};
  if (!tileJson || typeof tileJson !== 'object' || Array.isArray(tileJson)) {
    return fields;
  }
  for (const key of TILEJSON_SOURCE_KEYS) {
    if (Object.prototype.hasOwnProperty.call(tileJson, key)) {
      fields[key] = (tileJson as Record<string, unknown>)[key];
    }
  }
  return fields as Partial<BasemapSource>;
}

/**
 * Resolves a GeoJSON source whose `data` is a URL to one whose `data` is the fetched GeoJSON, as
 * MapLibre loads it. Relative URLs resolve against the style's base URL. Throws if the data cannot
 * be fetched or is not a GeoJSON object.
 */
async function resolveGeoJsonSource(
  source: BasemapSource,
  baseUrl: string | undefined,
  loadOptions?: BasemapLoadOptions
): Promise<BasemapSource> {
  if (typeof source.data !== 'string') {
    return {...source};
  }
  return {...source, data: await loadGeoJsonData(source.data, baseUrl, loadOptions)};
}

/**
 * Fetches the GeoJSON of a `geojson` source's `data` URL, as MapLibre loads it. A relative URL
 * resolves against `baseUrl`. Throws if the data cannot be fetched or is not a GeoJSON object.
 */
export async function loadGeoJsonData(
  url: string,
  baseUrl: string | undefined,
  loadOptions?: BasemapLoadOptions
): Promise<object> {
  const dataUrl = normalizeUrl(url, baseUrl) || url;
  const data = await fetchJson(dataUrl, loadOptions, 'Source');
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error(`Invalid GeoJSON: ${dataUrl}`);
  }
  return data;
}

/**
 * Resolves a single source, including optional TileJSON indirection. As in MapLibre, the style's
 * own source properties take precedence over the TileJSON's. Inline `tiles` resolve against the
 * style's base URL and TileJSON `tiles` against the TileJSON URL (see `getTileJsonTileBaseUrl`).
 * Throws if the TileJSON cannot be fetched or the resolved source is invalid.
 */
async function resolveSource(
  source: BasemapSource | undefined,
  baseUrl: string | undefined,
  loadOptions?: BasemapLoadOptions
) {
  if (!source) {
    return source;
  }

  if (source.type === 'geojson') {
    return await resolveGeoJsonSource(source, baseUrl, loadOptions);
  }

  if (source.type === 'image' && typeof source.url === 'string') {
    return {...source, url: resolveMediaUrl(source.url, baseUrl)};
  }
  if (source.type === 'video' && Array.isArray(source.urls)) {
    const urls = source.urls.map(url => (typeof url === 'string' ? resolveMediaUrl(url, baseUrl) : url));
    return {...source, urls};
  }

  if (!source.url || !TILEJSON_SOURCE_TYPES.has(String(source.type))) {
    return source.tiles ? {...source, tiles: normalizeTiles(source.tiles, baseUrl)} : {...source};
  }

  if (isPMTilesUrl(source.url) && !isBasemapProtocolUrl(source.url)) {
    return await resolvePMTilesSource(source, baseUrl, loadOptions);
  }

  const tileJsonUrl = normalizeUrl(source.url, baseUrl);
  const tileJsonFields = pickTileJsonFields(
    await fetchJson(tileJsonUrl || source.url, loadOptions, 'Source')
  );
  const resolvedSource: BasemapSource = {
    ...tileJsonFields,
    ...source,
    url: tileJsonUrl,
    tiles: source.tiles
      ? normalizeTiles(source.tiles, baseUrl)
      : normalizeTiles(
          tileJsonFields.tiles as string[] | undefined,
          getTileJsonTileBaseUrl(tileJsonUrl)
        )
  };

  const result = BasemapSourceSchema.safeParse(resolvedSource);
  if (!result.success) {
    throw new Error(`Invalid TileJSON: ${tileJsonUrl} (${result.error.issues[0]?.message})`);
  }
  if (!resolvedSource.tiles?.length) {
    throw new Error(`TileJSON has no tiles: ${tileJsonUrl}`);
  }
  return resolvedSource;
}

/**
 * Resolves a source whose `url` is a PMTiles archive, `pmtiles://<archive URL>`, from the archive's
 * header, as MapLibre GL JS's `pmtiles` protocol does: its tiles are read from the archive (see
 * `getPMTilesSourceFields`). The archive URL resolves against the style's base URL. As with a
 * TileJSON, the style's own source properties take precedence.
 */
async function resolvePMTilesSource(
  source: BasemapSource,
  baseUrl: string | undefined,
  loadOptions?: BasemapLoadOptions
): Promise<BasemapSource> {
  const archiveUrl = String(source.url).slice(PMTILES_PROTOCOL.length);
  const resolvedArchiveUrl = normalizeUrl(archiveUrl, baseUrl) || archiveUrl;
  const archiveFields = await getPMTilesSourceFields(
    resolvedArchiveUrl,
    String(source.type),
    loadOptions
  );
  return {
    ...archiveFields,
    ...source,
    url: `${PMTILES_PROTOCOL}${resolvedArchiveUrl}`,
    tiles: source.tiles ? normalizeTiles(source.tiles, baseUrl) : archiveFields.tiles
  };
}

/**
 * Whether a source failure means the whole load was cancelled. The caller's signal decides; an
 * `AbortError` is also treated as a cancellation. A timeout raised inside a custom `fetch`
 * (`TimeoutError`) is an ordinary source failure, unless it aborted the caller's own signal.
 */
function isLoadCancelled(error: unknown, loadOptions?: BasemapLoadOptions) {
  return (
    Boolean(loadOptions?.fetchOptions?.signal?.aborted) || (error as Error)?.name === 'AbortError'
  );
}

/**
 * The styles that `resolveBasemapStyle` returned, with the URL that their relative `sprite` and
 * `glyphs` URLs resolve against. A WeakMap, not a property: the brand adds no field to the style,
 * and a copy of the style is not branded.
 */
const resolvedStyleBaseUrls = new WeakMap<object, string | undefined>();

/** Brands `style` as resolved, with the URL that its relative URLs resolve against. */
export function markResolvedBasemapStyle<T extends ResolvedBasemapStyle>(
  style: T,
  baseUrl: string | undefined
): T {
  resolvedStyleBaseUrls.set(style, baseUrl);
  return style;
}

/**
 * Whether `style` is a style that `resolveBasemapStyle` or `MapStyleLoader` returned, and that
 * `BasemapLayer` thus draws without resolving it again. A copy of a resolved style is not one.
 */
export function isResolvedBasemapStyle(style: unknown): style is ResolvedBasemapStyle {
  return typeof style === 'object' && style !== null && resolvedStyleBaseUrls.has(style);
}

/** The URL that the relative URLs of a resolved style resolve against, if it has one. */
export function getResolvedBasemapStyleBaseUrl(style: ResolvedBasemapStyle): string | undefined {
  return resolvedStyleBaseUrls.get(style);
}

/**
 * The style layers of a style with the properties that a legacy `ref` layer inherits. A layer of a
 * GeoJSON source can name `GEOJSON_SOURCE_LAYER` as its source layer, as in MapLibre GL JS. The
 * features have no source layer here, so the name is removed.
 */
export function resolveStyleLayers(
  layers: BasemapStyleLayer[] | undefined,
  sources: Record<string, BasemapSource>
): ResolvedBasemapStyleLayer[] {
  const resolved = derefLayers([...(layers || [])] as Parameters<
    typeof derefLayers
  >[0]) as ResolvedBasemapStyleLayer[];
  return resolved.map(layer => {
    const {'source-layer': sourceLayer, ...rest} = layer;
    return sourceLayer === GEOJSON_SOURCE_LAYER && sources[layer.source || '']?.type === 'geojson'
      ? (rest as ResolvedBasemapStyleLayer)
      : layer;
  });
}

/**
 * Resolves a basemap style input into a style object whose sources contain
 * directly consumable tile templates and source metadata. `BasemapLayer` draws the result
 * without resolving it again (see `isResolvedBasemapStyle`).
 */
export async function resolveBasemapStyle(
  style: string | BasemapStyle,
  loadOptions?: BasemapLoadOptions
): Promise<ResolvedBasemapStyle> {
  const styleDefinition = BasemapStyleSchema.parse(
    typeof style === 'string'
      ? await fetchJson(style, loadOptions, 'Style')
      : structuredClone(style)
  );
  const baseUrl = typeof style === 'string' ? style : loadOptions?.baseUrl;
  const resolvedSources: Record<string, BasemapSource> = {};
  const sourceCache = loadOptions?.sourceCache;
  const cachedSources = new Map<string, BasemapSource>();

  await Promise.all(
    Object.entries(styleDefinition.sources || {}).map(async ([sourceId, source]) => {
      const key = sourceCache ? getSourceKey([source, baseUrl]) : '';
      try {
        const resolvedSource =
          sourceCache?.get(key) ?? ((await resolveSource(source, baseUrl, loadOptions)) || {});
        resolvedSources[sourceId] = resolvedSource;
        cachedSources.set(key, resolvedSource);
      } catch (error) {
        if (isLoadCancelled(error, loadOptions)) {
          throw loadOptions?.fetchOptions?.signal?.aborted
            ? (loadOptions.fetchOptions.signal.reason ?? error)
            : error;
        }
        // One source that cannot be loaded must not fail the whole style. A source that also
        // lists its own `tiles` keeps them; otherwise it keeps no tile templates, and the layers
        // that use it are skipped. A GeoJSON source whose data cannot be loaded keeps no data.
        const inlineTiles = source?.tiles?.length
          ? normalizeTiles(source.tiles, baseUrl)
          : undefined;
        if (loadOptions?.onError) {
          const url = typeof source?.data === 'string' ? source.data : source?.url;
          loadOptions.onError(
            getBasemapLoadError('source', error, {sourceId, url: normalizeUrl(url, baseUrl)})
          );
        } else {
          log.warn(
            `[BasemapLayer] Source "${sourceId}" could not be loaded; ${
              inlineTiles ? 'using its inline tiles' : 'its layers are skipped'
            }: ${String((error as Error)?.message ?? error)}`
          )();
        }
        resolvedSources[sourceId] =
          source?.type === 'geojson'
            ? {...source, data: undefined}
            : {...source, url: undefined, tiles: inlineTiles};
      }
    })
  );
  if (sourceCache) {
    sourceCache.clear();
    for (const [key, source] of cachedSources) sourceCache.set(key, source);
  }

  const resolved = ResolvedBasemapStyleSchema.parse({
    ...styleDefinition,
    sources: resolvedSources,
    layers: resolveStyleLayers(styleDefinition.layers, resolvedSources)
  });
  return markResolvedBasemapStyle(resolved, baseUrl);
}
