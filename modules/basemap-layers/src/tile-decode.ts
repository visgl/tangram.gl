// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {MVTGeoJSONLoaderWithParser} from '@loaders.gl/tiles/mvt-geojson-loader';

/** The options of the MVT decoder, as `MVTLoader` gets them for a tile (see `TileBytesLoader`). */
export type TileDecodeOptions = {
  coordinates?: 'local' | 'wgs84';
  tileIndex?: {x: number; y: number; z: number};
  layers?: string[];
  layerProperty?: string | number | null;
  sourceLayer?: boolean;
};

/** The geometry types of the features, by their code in `TileTaskFeatures.geometryTypes`. */
export const GEOMETRY_TYPES = [
  'Point',
  'MultiPoint',
  'LineString',
  'MultiLineString',
  'Polygon',
  'MultiPolygon'
] as const;

/** How many arrays a geometry of each type nests above its positions. */
export const GEOMETRY_DEPTHS = [0, 1, 1, 2, 2, 3] as const;

/** Decodes the tile bytes as `MVTLoader` decodes them with the `geojson-table` shape. */
export function decodeTileFeatures(bytes: ArrayBuffer, mvt: TileDecodeOptions): any[] {
  return MVTGeoJSONLoaderWithParser.parseSync(bytes, {mvt}).features as any[];
}
