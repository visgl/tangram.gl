// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import { MLTLoader } from "@loaders.gl/tiles/mlt";
import type { BasemapLoadOptions, BasemapSource } from "./style-resolver";

/** Selects the MLT loader for a tile whose URL and content type do not name the format. */
const MLT_MIME_TYPE = "application/vnd.maplibre-tile";

/**
 * Whether a source's tiles are MapLibre Tiles (MLT): a `vector` source with `encoding: "mlt"`, as
 * the MapLibre style specification names them. Every other vector source has Mapbox Vector Tiles.
 */
export function isMLTSource(source: BasemapSource | null | undefined): boolean {
    return source?.type === "vector" && source.encoding === "mlt";
}

/** The loaders of a vector source's tiles: `MLTLoader` for MLT, the layer's default for MVT. */
export function getVectorTileLoaders(source: BasemapSource): {
    loaders?: [typeof MLTLoader];
} {
    return isMLTSource(source) ? { loaders: [MLTLoader] } : {};
}

/**
 * The options of the loader of a vector source's tiles: features in tile-local coordinates, as a
 * GeoJSON table, with the source layer of each feature in its `layerName` property, as the MVT
 * loader gives them. For an MLT source they go under the `mlt` key, so the MLT loader reads them.
 * `sourceLayers`, when given, limits the decode to those source layers. Source layers set in the
 * options under the loader's key are left as they are.
 */
export function getVectorTileLoadOptions(
    source: BasemapSource,
    loadOptions: BasemapLoadOptions | undefined,
    sourceLayers?: string[] | null,
): BasemapLoadOptions | undefined {
    const key = isMLTSource(source) ? "mlt" : "mvt";
    const options = (
        loadOptions as
            Record<string, Record<string, unknown> | undefined> | undefined
    )?.[key];
    const layers = options?.layers || sourceLayers || undefined;
    if (key === "mvt") {
        return layers && !options?.layers
            ? ({
                  ...loadOptions,
                  mvt: { ...options, layers },
              } as BasemapLoadOptions)
            : loadOptions;
    }
    return {
        ...loadOptions,
        core: {
            ...(loadOptions as { core?: Record<string, unknown> } | undefined)
                ?.core,
            mimeType: MLT_MIME_TYPE,
        },
        mlt: {
            ...options,
            shape: "geojson-table",
            coordinates: "local",
            layerProperty: "layerName",
            ...(layers ? { layers } : {}),
        },
    } as BasemapLoadOptions;
}
