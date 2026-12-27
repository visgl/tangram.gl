// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/** Runtime exports for `@tangram.gl/basemap-layers`. */
export {BasemapLayer} from './basemap-layer';
export type {BasemapTile} from './basemap-layer';
export type {BasemapSourceData} from './basemap-layer';
export type {BasemapInsertion} from './basemap-layer';

export type {
  BasemapGlobeConfig,
  BasemapLayerLoadOptions,
  BasemapLayerProps
} from './basemap-layer';
export type {
  BasemapLoadOptions,
  BasemapSource,
  BasemapStyle,
  BasemapStyleLayer,
  ResolvedBasemapStyle,
  ResolvedBasemapStyleLayer
} from './style-resolver';
export {getStyleView} from './style-view';
export type {StyleProjection, StyleView, StyleViewState} from './style-view';

export {BasemapLoadError} from './basemap-error';
export type {BasemapLoadErrorDetails, BasemapLoadErrorKind} from './basemap-error';
export {DemPixelReadError} from './dem-pixels';
export type {BasemapSourceFeature, QuerySourceFeaturesOptions} from './source-features';
export {pickTerrainSurface} from './terrain-query';
export type {TerrainSurface, TerrainSurfaceHit} from './terrain-query';
export type {
  BasemapFeatureState,
  BasemapPickedFeature,
  FeatureState,
  FeatureStates
} from './feature-state';
export type {BasemapGlobalState} from './global-state';
export {
  createDemTileset,
  getBasemapLayers,
  getGlobeBaseLayers,
  getGlobeTopLayers
} from './globe-layers';
export type {ExtrusionLighting, StyleLayerSubLayerProps} from './globe-layers';
export {getSpriteIconMapping, getSpriteSources, loadSpriteAtlases} from './sprite';
export type {SpriteAtlas, SpriteIconMappingEntry, SpriteSource} from './sprite';
export {getLabelFont} from './text-font';
export type {LabelFont, LabelFontFamily} from './text-font';
export {
  createRasterTileFingerprintFilter,
  getRasterTileFingerprint
} from './raster-tile-fingerprint';
export type {RasterTileIndex, RasterTileResponse, RejectRasterTile} from './raster-tile-loader';
export type {
  BasemapResourceType,
  BasemapTransformedRequest,
  BasemapTransformRequest
} from './basemap-request';
export {GlyphStore} from './glyph-store';
export type {GlyphStoreOptions} from './glyph-store';
export {ProjectedBitmapLayer} from './projected-bitmap-layer';
export {DEFAULT_MAX_STRETCH, getProjectedTileIndices} from './projected-tile-selection';
export type {
  ProjectedTileIndex,
  ProjectedTileSelectionOptions
} from './projected-tile-selection';
export {ProjectedTileLayer, ProjectedTileset2D} from './projected-tileset';
export {getMercatorZoom} from './projected-viewport';
export type {ProjectedViewportLike} from './projected-viewport';
export {registerBasemapProtocol, unregisterBasemapProtocol} from './basemap-protocol';
export type {
  BasemapProtocolHandler,
  BasemapRequestParameters,
  BasemapRequestType,
  BasemapResourceResponse
} from './basemap-protocol';
