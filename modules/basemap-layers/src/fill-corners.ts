// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {getFillRings} from './fill-rings';
import {getGeoJsonMaxZoom} from './geojson-source';
import type {BasemapSource} from './map-style';
import {createVertexBudget} from './projected-tile-data';
import {type CornerRounding, roundPolygonCorners} from './rounded-corners';
import {getLayoutZoom} from './style-accessor';
import {getCompiledStyleProperty} from './style-expression';
import type {ResolvedBasemapStyleLayer as BasemapStyleLayer} from './style-resolver';
import {setFeatureOrigin} from './tile-geometry';

/** The props of a tile sublayer that tell where its positions are. */
type TileProps = {
  tile: {index: CornerRounding['tile']};
  /** `cartesian` for positions from 0 to 1 across the tile, else longitudes and latitudes. */
  coordinateSystem?: string;
  /** The tile, in a projected view. */
  projectedTile?: unknown;
};

/** The features of a tile with rounded corners, and what they were made for: the distance and the tile. */
type RoundedFeatures = {key: string; features: any[]};

/** The latest rounded features per features of a tile and style layer. */
const roundedFeatureCache = new WeakMap<any[], WeakMap<BasemapStyleLayer, RoundedFeatures>>();

/** The feature of the tile that each feature with rounded corners was made from. */
const sharpFeatures = new WeakMap<object, object>();

/**
 * The feature of the tile that `feature` was made from, if it is one with rounded corners (see
 * `roundFillCorners`), or else `feature`.
 */
export function getSharpFeature(feature: any): any {
  return sharpFeatures.get(feature) ?? feature;
}

/**
 * The zoom at which the shape of a tile is evaluated. As in MapLibre GL JS, that is the zoom of the
 * tile. For a view past the last zoom of the source, MapLibre makes the tile again at each integer zoom.
 */
function getTileZoom(z: number, zoom: number, source: BasemapSource): number {
  const maxZoom = source.type === 'geojson' ? getGeoJsonMaxZoom(source) : (source.maxzoom ?? 22);
  // A source with tiles of 256 pixels has them one zoom above that of the view.
  return z < maxZoom ? z : Math.max(z, getLayoutZoom(zoom + Math.log2(512 / (source.tileSize || 512))));
}

/**
 * The features that a fill draws in a tile: with `fill-rounded-corner-distance`, copies whose
 * polygons have an arc in place of each corner, as in MapLibre GL JS (see `roundPolygonCorners`).
 * The fill, its outline and its pattern all draw the copies. Without the property, `features` itself.
 *
 * The result is reused while the distance is unchanged, so deck.gl does not triangulate the
 * features again at each zoom step. An expression can read the zoom, but not the data.
 */
export function roundFillCorners(
  features: any[],
  styleLayer: BasemapStyleLayer,
  zoom: number,
  source: BasemapSource,
  {tile, coordinateSystem, projectedTile}: TileProps
): any[] {
  if (styleLayer.paint?.['fill-rounded-corner-distance'] === undefined) {
    return features;
  }
  const {x, y, z} = tile.index;
  const distance = Number(
    getCompiledStyleProperty(styleLayer, 'fill-rounded-corner-distance')?.evaluate(
      getTileZoom(z, zoom, source)
    )
  );
  if (!(distance > 0)) {
    return features;
  }
  let byStyleLayer = roundedFeatureCache.get(features);
  if (!byStyleLayer) {
    byStyleLayer = new WeakMap();
    roundedFeatureCache.set(features, byStyleLayer);
  }
  // Two tiles can have the same array, for example from a cache of the application's `fetch`.
  const key = [distance, x, y, z, coordinateSystem, Boolean(projectedTile), features.length].join('/');
  const cached = byStyleLayer.get(styleLayer);
  if (cached?.key === key) {
    return cached.features;
  }
  const rounding: CornerRounding = {
    distance,
    tile: {x, y, z},
    isLngLat: coordinateSystem !== 'cartesian',
    isProjected: Boolean(projectedTile)
  };
  const budget = createVertexBudget();
  const roundPolygon = (rings: number[][][]) =>
    roundPolygonCorners(getFillRings(rings), rounding, budget);
  const rounded = features.map(feature => {
    const {geometry} = feature;
    if (geometry?.type !== 'Polygon' && geometry?.type !== 'MultiPolygon') {
      return feature;
    }
    const coordinates =
      geometry.type === 'Polygon'
        ? roundPolygon(geometry.coordinates)
        : geometry.coordinates.map(roundPolygon);
    const copy = setFeatureOrigin({...feature, geometry: {...geometry, coordinates}}, feature);
    sharpFeatures.set(copy, feature);
    return copy;
  });
  byStyleLayer.set(styleLayer, {key, features: rounded});
  return rounded;
}
