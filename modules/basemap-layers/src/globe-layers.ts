// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {shouldSkipShadowCaster} from './shadow-props';
import type {GlyphStore} from './glyph-store';
import {_getURLFromTemplate as getURLFromTemplate, _Tile2DLayer as Tile2DLayer} from '@deck.gl/geo-layers';
import {parse} from '@loaders.gl/core';
import type {Tileset2D, Tile2D, TileLoadProps} from '@loaders.gl/tiles/tileset-2d';
import {isGlobeViewport} from './is-globe-viewport';
import {getStyleZoom, isGeographicViewport, isProjectedViewport, MERCATOR_WORLD_SIZE} from './projected-viewport';
import {
  createVertexBudget,
  getGlobeCellSize,
  getSourceFeature,
  getTileFeaturesInLngLat,
  getUndividedRing,
  hasTileBuffer,
  setUndividedRing
} from './projected-tile-data';
import {MapPathBatches, getPathOwner, getPathDraw} from './map-path-batches';
import {pathRangeClip} from './path-range-clip';
import {PersistentFillLayer} from './persistent-fill-layer';
import {getSharpFeature, roundFillCorners} from './fill-corners';
import {type CornerRounding, roundPolygonCorners} from './rounded-corners';
import type {FillTile} from './fill-ranges';
import {getFillOutlineRows, getFillRings} from './fill-rings';
import {
  getExtrusionPolygonData,
  getFillPolygonData,
  setRaisedPolygonSource,
  type FillProjection
} from './fill-triangles';
import {getExtrusionRowsInTile, getTileBoxInLngLat, type TileBox} from './extrusion-tile-edges';
import {getPathPositionData} from './path-positions';
import {getFillProjection} from './fill-projection';
import {getTileTaskPool, triangulateTileFills} from './fill-worker';
import {isTileBytes, loadTileWithTask, TileBytesLoader, VectorTileLoader} from './tile-task-loader';
import {isMissingTileError, SparseTileLoader} from './sparse-tile-loader';
import {getBasemapTilesetAdapter} from './projected-tileset';
import {RasterFadeExtension, RasterFadeTileLayer} from './raster-fade';
import {getPassZoom, redrawCovers} from './terrain-cover';
import {getTerrainFilterContext} from './terrain-culling';
import {getSourceTileBounds, getSourceTileTemplates, WORLD_TILE_EXTENT} from './source-tiles';
import {
  MapView,
  type _ConstructorOf,
  type Color,
  type Layer,
  LayerExtension,
  type LayerProps,
  type LayersList,
  type UpdateParameters,
  type PickingInfo,
  type Viewport,
  _deepEqual as deepEqual,
  log
} from '@deck.gl/core';
import {GeoJsonLayer, PathLayer, SolidPolygonLayer} from '@deck.gl/layers';
import {Matrix4} from '@math.gl/core/matrix';
import {ProjectedBackgroundLayer} from './projected-background-layer';
import {RasterTileBitmapLayer} from './projected-bitmap-layer';
import {
  ImageSourceLayer,
  getImageSourceCorners,
  getImageSourceUrls,
  hasFlippedWinding,
  isDrawableImageSource,
  isImageSource,
  type ImageSourceCorners
} from './image-source-layer';
import {BasemapSkyLayer, type BasemapSkyLayerProps} from './atmosphere-layer';
import {GroundFogLayer} from './ground-fog-layer';
import {isCircleTileInCullRect} from './circle-culling';
import {EXTRUSION_HEIGHTS, isExtrusionTileInCullRect, VectorSourceTileset} from './extrusion-heights';
import {
  canMergeCircles,
  createCircleSubLayer,
  getCircleFeature,
  isCircleSubLayer,
  isSortedCircleLayer,
  type MergedCircles,
  mergeCircleSubLayers
} from './circle-layer';
import {
  createHeatmapSubLayer,
  getHeatmapPoints,
  getTilesWithoutDrawnAncestor,
  type HeatmapPoint
} from './heatmap-layer';
import {
  type BasemapFeatureState,
  type FeatureStateLookup,
  getFeatureStateLookup,
  getPickedFeature
} from './feature-state';
import {sortFeaturesByKey} from './sort-key';
import {
  getGeoJsonMaxZoom,
  getGeoJsonTileFeatures,
  getGeoJsonVtOptions,
  isGeoJsonSource,
  type GeoJsonTileOptions
} from './geojson-source';
import {
  type FillPatternGroup,
  getFeaturesWithoutPattern,
  getFillPatternGroups,
  getPatternRuns,
  getExtrusionPatternProps,
  getLinePatternProps,
  getFillPatternProps,
  getFillPatternUpdateTriggers,
  setPatternFeatureSource
} from './fill-pattern';
import {
  ExtrusionTranslateExtension,
  FillPatternExtension,
  type FillPatternFadeProps,
  FillTranslateExtension,
  getFillTranslateProps,
  type FillTranslateAnchor,
  type FillTranslateExtensionProps
} from './fill-style-extensions';
import {DrapedPathLayer, DrapedPolygonLayer} from './draped-geometry';
import {createPaintByZoom, getZoomsInStep} from './paint-by-zoom';
import {PaintTintExtension} from './paint-tint-extension';
import {
  ExtrusionDepthExtension,
  groupExtrusions,
  MAP_FLAT_DEPTH_BIAS
} from './extrusion-depth-extension';
import {FillOutlineLayer} from './fill-outline-layer';
import {GlobeTileClipExtension, type GlobeTileClipExtensionProps} from './globe-tile-clip-extension';
import {getFillRowsToPoles} from './globe-poles';
import {getLayerBlendMode} from './layer-blend';
import {
  createLayerOpacityLayer,
  getExtensionProps,
  isDrawnAsWhole,
  isDrawnWithLayerOpacity,
  isTerrainExtension,
  LayerOpacities,
  type LayerOpacityLayer
} from './layer-opacity-layer';
import type {LayerGroupFilterContext} from './layer-group';
import {ProjectedTileClipExtension} from './projected-tile-clip-extension';
import {TileCovers} from './tile-covers';
import {LineBlurExtension} from './line-blur-extension';
import {addCornerVertices, getCornerPixels, getPathPixelSize} from './line-corners';
import {type LineDash, LineDashExtension, getLineDash} from './line-dash-extension';
import {
  LineGradientExtension,
  type LineGradientRamp,
  getLineClip,
  getLineGradientRamp
} from './line-gradient-extension';
import {LineOffsetExtension} from './line-offset-extension';
import {LinePatternExtension} from './line-pattern-extension';
import {LineRoundLimitExtension} from './line-round-limit-extension';
import {
  getPathShapeProps,
  LineShapeExtension,
  MAX_LINE_SHAPE_MITER_RATIO
} from './line-shape-extension';
import {
  HillshadeTileLayer,
  createSharedDemTileset,
  getDemUnpackVector,
  getHillshadeParameters,
  type DemTileset,
  type DemTilesetOwner
} from './hillshade-layer';
import {ColorReliefTileLayer, createColorRamp, isColorRampVisible} from './color-relief-layer';
import type {LabelPlacement} from './label-placement';
import {MVTLabelLayer, type LabelTile} from './mvt-label-layer';
import {getStyleTerrain, hasTerrainExtension} from './terrain-layer';
import {hasTerrainVisibility} from './terrain-visibility-extension';
import {isSameList} from './util';
import {
  type RasterColorAdjustments,
  RasterColorExtension,
  hasRasterColorAdjustments
} from './raster-color-extension';
import {parseProperties} from './map-style';
import {AntimeridianClipExtension} from './antimeridian-clip-extension';
import {getTileContentLength, type TileContent, TileFilters} from './tile-filter';
import {getAllTileFeatures, isTileFeatures} from './tile-features';
import {setFeatureOrigin} from './tile-geometry';
import {
  STYLE_ZOOM_STEP,
  type PaintProperty,
  type StyleAccessor,
  compileZoomPaintProperty,
  getStyleAccessor,
  getStyleZoomKey,
  getZoomBucket,
  getZoomPaintZoom,
  withOpacity
} from './style-accessor';
import {
  evaluateStyleLight,
  getBoundGlobalState,
  getCompiledStyleProperty,
  getStylePropertyDefault,
  getZoomInterpolationFactor
} from './style-expression';
import {
  DEFAULT_FILL_EXTRUSION_LIGHT,
  type FillExtrusionLight,
  FillExtrusionLightingExtension
} from './fill-extrusion-lighting-extension';
import {FillExtrusionPatternExtension, isMirroringMatrix} from './fill-extrusion-pattern-extension';
import {
  MAX_ZOOM_PAINT_PARTS,
  packNextLinePaint,
  ZOOM_PAINT_FILL_COLOR_ROW,
  ZOOM_PAINT_INTERPOLATION_ROW,
  ZOOM_PAINT_LINE_COLOR_ROW,
  ZOOM_PAINT_LINE_INTERPOLATION_ROW,
  ZOOM_PAINT_WIDTH_ROW,
  ZoomPaint,
  ZoomPaintExtension,
  type ZoomPaintExtensionProps,
  type ZoomPaintValues,
  createZoomPaintValues,
  getZoomPaintOffset,
  keepLastValue,
  ZoomStepCache
} from './zoom-paint-extension';
import type {BasemapGlobeConfig, BasemapInsertion, BasemapLayerProps} from './basemap-layer';
import {type RejectRasterTile, getRasterTileLoader} from './raster-tile-loader';
import {getTileLoadOptions} from './pmtiles-source';
import {type BasemapLoadErrorHandler, getBasemapLoadError} from './basemap-error';
import {DEFAULT_LAYER_FETCH, DEFAULT_MVT_FETCH} from './basemap-protocol';
import {getBasemapTileFetch, type BasemapTransformRequest} from './basemap-request';
import {type ZoomStepBudget, getZoomStepBudget} from './zoom-step-budget';
import type {SpriteAtlas} from './sprite';
import {getSymbolHeightRange} from './symbol-height';
import type {LabelFontFamily} from './text-font';
import {WorldBackgroundLayer} from './world-background-layer';
import type {
  BasemapLoadOptions,
  BasemapSource,
  ResolvedBasemapStyleLayer as BasemapStyleLayer,
  ResolvedBasemapStyle
} from './style-resolver';

/** The mode the sublayers draw in; `BasemapLayer` resolves its `'auto'` mode to one of these. */
type BasemapMode = 'map' | 'globe';

type BasemapLayerConfig = {
  atmosphere: boolean;
  basemap: boolean;
  labels: boolean;
  poleColor?: Color | null;
};

/**
 * Which lights shade `fill-extrusion` layers: `'style'` the style's `light`, as MapLibre GL JS does;
 * `'deck'` the deck.gl lights of a `LightingEffect`, and then only extrusions cast deck.gl shadows.
 */
export type ExtrusionLighting = 'style' | 'deck';

/** The option of `getBasemapLayers` with the light that a `BasemapLayer` shares with its extrusions. */
export const EXTRUSION_LIGHT = Symbol('extrusionLight');

type BasemapLayerGroup = {
  idPrefix?: string;
  mode?: BasemapMode;
  globe?: {config?: BasemapGlobeConfig};
  /** The color of a cap at the north pole in globe mode (see `BasemapLayerProps.poleColor`). */
  poleColor?: Color | null;
  styleDefinition: ResolvedBasemapStyle;
  /** Builds the style at this zoom, also used for WebGL paint outside its viewport zoom step. */
  zoom?: number;
  loadOptions?: BasemapLoadOptions;
  /** Loads the tiles of raster sources (see deck.gl's `fetch` layer prop). */
  fetch?: LayerProps['fetch'];
  /** Changes each tile request before it is sent (see `BasemapLayerProps.transformRequest`). */
  transformRequest?: BasemapTransformRequest | null;
  /** Matches the raster tiles that have no data (see `BasemapLayerProps.rejectRasterTile`). */
  rejectRasterTile?: RejectRasterTile | null;
  /** Receives the tiles that fail to load, in place of the log (see `BasemapLoadError`). */
  onError?: BasemapLoadErrorHandler | null;
  /**
   * Sprites loaded for the style; symbol layers draw `icon-image` from them. `null` means the
   * sprites are still loading: no icons are drawn, and labels are placed as if each symbol had its
   * icon. Omit it, or pass `[]`, for a style without sprites.
   */
  spriteAtlases?: SpriteAtlas[] | null;
  /** Overrides the label font that `text-font` maps to (see `BasemapLayerProps.fontFamily`). */
  fontFamily?: LabelFontFamily | null;
  /** The style's glyphs, which labels are drawn with (see `MVTLabelLayerProps.glyphs`). */
  glyphs?: GlyphStore | null;
  /** The label placement shared by the map's label layers (see `LabelPlacement`). */
  labelPlacement?: LabelPlacement | null;
  /** Keeps line labels in place past the source `maxzoom` (see `BasemapLayerProps`). */
  stableLineLabels?: boolean;
  /** The states that `["feature-state", ...]` reads (see `BasemapLayerProps.featureState`). */
  featureState?: BasemapFeatureState | null;
  /** Makes the features of vector and GeoJSON sources pickable (see `BasemapPickedFeature`). */
  pickable?: LayerProps['pickable'];
  /** Which lights shade the extrusions (see `BasemapLayerProps.extrusionLighting`). */
  extrusionLighting?: ExtrusionLighting;
  /**
   * The evaluated `light` of the style, from `BasemapLayer`. The extrusions keep this object and read
   * it at each draw, so its values can change without new sublayers. It is the same at each call.
   */
  [EXTRUSION_LIGHT]?: FillExtrusionLight;
  /** Externally owned source caches; BasemapLayer supplies and finalizes these. */
  tilesets?: Map<BasemapSource, Tileset2D<any, Viewport>>;
  /**
   * Whether the layers are drawn in a projected view (deck.gl's `_CustomProjectionView`), where a
   * `background` layer fills the screen around the view (see `ProjectedBackgroundLayer`).
   */
  projected?: boolean;
  /** Draw an ordinary background locally for a geographic first-person camera. */
  firstPerson?: boolean;
  /**
   * The stretch limit of the tile selection in a projected view (see
   * `ProjectedTileSelectionOptions.maxStretch`). It applies to the tilesets these layers create.
   */
  projectedMaxStretch?: number;
  /**
   * Extra deck.gl props for the sublayers of some style layers, by style layer (see
   * `BasemapLayerProps.getStyleLayerProps` and `getStyleLayerPropsMap`). Compared by identity:
   * the tiles regenerate when it changes.
   */
  styleLayerProps?: StyleLayerPropsMap | null;
  /**
   * deck.gl layers drawn inside the style order (see `BasemapLayerProps.insertLayers`). An
   * insertion whose `beforeId` names no layer of the style throws an error.
   */
  insertLayers?: BasemapInsertion[] | null;
};

/**
 * Extra deck.gl props for the sublayers that draw one style layer. `extensions` are added after
 * the sublayer's own, and `updateTriggers` are merged with the sublayer's own. `id` and `data`
 * are ignored.
 */
export type StyleLayerSubLayerProps = Partial<LayerProps> & {
  extensions?: LayerExtension[];
  updateTriggers?: Record<string, unknown>;
  [key: string]: unknown;
};

/** Extra sublayer props by style layer; style layers without extra props have no entry. */
export type StyleLayerPropsMap = ReadonlyMap<BasemapStyleLayer, StyleLayerSubLayerProps>;

/**
 * The extra sublayer props of each style layer of `styleDefinition`, from `getProps`, or null when
 * no style layer has any.
 */
export function getStyleLayerPropsMap(
  styleDefinition: ResolvedBasemapStyle,
  getProps: ((styleLayer: BasemapStyleLayer) => StyleLayerSubLayerProps | null | undefined) | null
): StyleLayerPropsMap | null {
  if (!getProps) {
    return null;
  }
  const map = new Map<BasemapStyleLayer, StyleLayerSubLayerProps>();
  for (const styleLayer of styleDefinition.layers || []) {
    const props = getProps(styleLayer);
    if (props) {
      map.set(styleLayer, props);
    }
  }
  return map.size > 0 ? map : null;
}

/** The props that give paint at the zoom of each frame, by the prop of an application that replaces it. */
const PAINT_FUNCTIONS: Record<string, string[]> = {
  opacity: ['getRasterOpacity', 'opacityAtZoom', 'extrusionOpacityAtZoom'],
  intensity: ['intensityAtZoom'],
  getRadius: ['radiusAtZoom'],
  getFillColor: ['paintTintAtZoom', 'fillPatternTintAtZoom']
};

/** Null for each paint function of `layer` that the props of the application replace. */
function getReplacedPaintFunctions(props: object, layer: Layer): Record<string, null> {
  const ownProps = layer.props;
  const {_subLayerProps} = props as {_subLayerProps?: Record<string, object | null> | null};
  // The sublayer that draws the fill of a projected background, or of an extrusion.
  const nestedProps =
    layer instanceof ProjectedBackgroundLayer
      ? _subLayerProps?.fill
      : 'extrusionGroup' in ownProps
      ? _subLayerProps?.['polygons-fill']
      : null;
  const names = [props, nestedProps ?? {}]
    .flatMap(Object.keys)
    .flatMap(name => PAINT_FUNCTIONS[name] ?? []);
  return Object.fromEntries(names.filter(name => name in ownProps).map(name => [name, null]));
}

/**
 * `layers`, the sublayers of one style layer, with its extra props (see
 * `StyleLayerSubLayerProps`). Without extra props, `layers` is returned as it is.
 */
function withStyleLayerProps<T>(layers: T, props: StyleLayerSubLayerProps | undefined): T {
  if (!props || !layers) {
    return layers;
  }
  if (Array.isArray(layers)) {
    return layers.map(layer => withStyleLayerProps(layer, props)) as T;
  }
  const layer = layers as unknown as Layer;
  const {id: _id, data: _data, extensions, updateTriggers, ...rest} = props;
  const ownProps = layer.props as {extensions?: LayerExtension[]; updateTriggers?: object};
  return layer.clone({
    ...rest,
    // These functions give the paint that the extra props replace.
    ...getReplacedPaintFunctions(rest, layer),
    ...(extensions?.length ? {extensions: [...(ownProps.extensions || []), ...extensions]} : {}),
    ...(updateTriggers ? {updateTriggers: {...ownProps.updateTriggers, ...updateTriggers}} : {})
  }) as unknown as T;
}

/**
 * Style layers that draw together, in style order: a background, raster, hillshade or color-relief
 * layer on its own, or consecutive style layers of one vector source, which share one tile layer.
 */
export type StyleLayerRun = {
  type: 'background' | 'raster' | 'hillshade' | 'color-relief' | 'vector';
  /** The deck.gl layer id, without the basemap's id prefix. */
  id: string;
  sourceId?: string;
  source?: BasemapSource;
  styleLayers: BasemapStyleLayer[];
};

/**
 * Logs a diagnostic event at log level 1. The basemap calls this in the frame path, for each tile
 * and style layer. probe.gl's `log.probe` reads `performance.memory`, which is slow in Chrome,
 * before it compares the log level, so the level is compared here first.
 */
function logBasemapRuntimeEvent(message: string, details?: unknown): void {
  if (log.getLevel() < 1) {
    return;
  }
  log.probe(1, `[BasemapLayer] ${message}`, details ?? '')();
}

function logBasemapRuntimeError(message: string, error: unknown, details?: unknown): void {
  log.error(`[BasemapLayer] ${message}`, details || '', error)();
}

/**
 * Gives a tile that failed to load to `onError`, with its URL and index, or logs it without one.
 * With `missingIsEmpty`, a tile that answers 404 is a tile without data, not a failure, as a vector
 * tile is in MapLibre GL JS.
 */
export function reportTileError(
  onError: BasemapLoadErrorHandler | null | undefined,
  error: unknown,
  tile: {index?: unknown} | undefined,
  {source, sourceId, message, details, missingIsEmpty}: {
    source: BasemapSource;
    sourceId?: string;
    message: string;
    details: Record<string, unknown>;
    missingIsEmpty?: boolean;
  }
): void {
  if (!onError) {
    logBasemapRuntimeError(message, error, details);
    return;
  }
  const index = tile?.index as {x: number; y: number; z: number} | undefined;
  const url =
    index && source.tiles
      ? getURLFromTemplate(source.tiles, {index, id: `${index.x}-${index.y}-${index.z}`})
      : null;
  const loadError = getBasemapLoadError('tile', error, {
    sourceId,
    ...(url ? {url} : {}),
    ...(index ? {tile: {x: index.x, y: index.y, z: index.z}} : {})
  });
  if (!(missingIsEmpty && loadError.status === 404)) {
    onError(loadError);
  }
}

/**
 * WebGPU can write depth even when the comparison always passes. A flat background must
 * leave the depth buffer clear for map features on the same plane at a nonzero pitch.
 */
function getBackgroundParameters(mode: BasemapMode) {
  return (
    mode === 'globe'
      ? {depthWriteEnabled: true, depthCompare: 'less-equal', cullMode: 'back'}
      : // No depth test or write: one bias lets the backgrounds share a WebGPU pipeline.
        {depthCompare: 'always', depthWriteEnabled: false, cullMode: 'none', depthBias: 0}
  ) as any;
}

/**
 * How a layer is tested against the depth of the extrusions and deck.gl layers that draw before it:
 * - `shared`: on a map, what is nearer hides it, and it has the depth bias of all these layers. A flat
 *   layer on a globe is not tested.
 * - `ordered`: what is nearer hides it, and it keeps the deck.gl default bias, which follows the draw
 *   order.
 * - `none`: it is not tested, and draws over all layers before it.
 */
type DepthTest = 'shared' | 'ordered' | 'none';

/**
 * On a map, all extrusions share one depth bias (see `getTileParameters`). `ExtrusionDepthExtension`
 * moves those after a translucent extrusion by some units, a small part of the step.
 */
const MAP_EXTRUSION_DEPTH_BIAS = 0;

/**
 * The parameters of a flat layer. Flat layers draw in style order, without writing depth.
 *
 * A flat layer after an extrusion has the depth test `none`, so that it draws over the buildings, as in
 * MapLibre GL JS.
 *
 * On a map, the other flat layers are depth-tested, so that a deck.gl layer that the application draws
 * before the basemap can hide them. A layer drawn after a deck.gl layer of `insertLayers` is `ordered`:
 * the inserted layer can write depth, with the deck.gl default bias of its layer index. The default
 * bias of the later layer draws it over the inserted layer.
 *
 * On the globe, layers tessellate the sphere differently, so a later layer can lie behind an earlier
 * one and fail a depth test: globe layers draw without a depth test, and back-face culling hides the
 * far side. The globe background still writes depth, so the globe hides what is drawn behind it.
 */
function getTileParameters(mode: BasemapMode, depthTest: DepthTest) {
  const cullMode = mode === 'globe' ? 'back' : 'none';
  if (depthTest === 'none' || (depthTest === 'shared' && mode === 'globe')) {
    // Without a depth test or depth write, the bias changes no pixel. On WebGPU, one bias lets
    // these layers share render pipelines, as the flat layers of a map do (see below).
    return {depthCompare: 'always', depthWriteEnabled: false, cullMode, depthBias: 0} as any;
  }
  return {
    depthWriteEnabled: false,
    depthCompare: 'less-equal',
    cullMode,
    // The deck.gl default bias changes with the layer index, and on WebGPU the bias is part of the
    // render pipeline, so each layer compiled its own pipeline. The flat layers of a map share one
    // bias, one step nearer than the first layer of a deck.
    ...(depthTest === 'shared' && {depthBias: MAP_FLAT_DEPTH_BIAS})
  } as any;
}

const BACKGROUND_DATA = [
  [
    [-180, 90],
    [0, 90],
    [180, 90],
    [180, -90],
    [0, -90],
    [-180, -90]
  ]
];

// deck.gl 10 triangulates globe polygons in geocentric space. A single polygon spanning
// the whole sphere has no valid triangulation plane, even with viewport subdivision enabled.
function getGlobeBackgroundPatches(south: number, north: number): number[][][] {
  const polygons: number[][][] = [];
  for (let latitude = south; latitude < north; latitude += 10) {
    const top = Math.min(latitude + 10, north);
    for (let longitude = -180; longitude < 180; longitude += 10) {
      polygons.push([
        [longitude, top],
        [longitude + 10, top],
        [longitude + 10, latitude],
        [longitude, latitude]
      ]);
    }
  }
  return polygons;
}

const GLOBE_BACKGROUND_DATA = getGlobeBackgroundPatches(-90, 90);
/** The color of the globe of a style without a visible `background`. */
const GLOBE_FALLBACK_COLOR: [number, number, number, number] = [10, 24, 46, 255];
const BACKGROUND_NORTH_POLE_DATA = getGlobeBackgroundPatches(85, 90);

/** Whether a layer is a background with an opaque color in the whole view. */
export function isOpaqueBackground(layer: Layer): boolean {
  const {data, getFillColor, opacity, visible, extensions} = layer.props as Layer['props'] & {getFillColor?: unknown};
  return (
    ([BACKGROUND_DATA, GLOBE_BACKGROUND_DATA] as unknown[]).includes(data) &&
    Array.isArray(getFillColor) &&
    getFillColor[3] >= 255 &&
    opacity === 1 &&
    visible &&
    // The images of a pattern can be translucent.
    !extensions?.length
  );
}

const SUPPORTED_TYPES = new Set([
  'background',
  'circle',
  'fill',
  'fill-extrusion',
  'line',
  'symbol',
  'raster',
  'hillshade',
  'heatmap',
  'color-relief'
]);
const DEFAULT_CONFIG: BasemapLayerConfig = {atmosphere: false, basemap: true, labels: true};
const DEFAULT_TEXT_COLOR = [0, 0, 0, 1];
// The style spec's default `line-color` and `fill-extrusion-color`.
const DEFAULT_COLOR = [0, 0, 0, 1];
const TRANSPARENT_COLOR: [number, number, number, number] = [0, 0, 0, 0];
const OPAQUE_WHITE: [number, number, number, number] = [255, 255, 255, 255];

/** `line-dasharray`, shared by every dashed sublayer so deck.gl does not see their extensions change. */
const LINE_DASH_EXTENSION = new LineDashExtension();
/** The dashes of a solid line in a dashed sublayer. */
const SOLID_DASH: StyleAccessor<LineDash> = {value: [0, 0]};
/** `line-offset` and `line-gap-width`, shared for the same reason. */
const OFFSET_EXTENSION = new LineOffsetExtension({offset: true});
const LINE_SHAPE_EXTENSION = new LineShapeExtension();
/** They cut a tile at its edges on a map, on a globe and in a projected view. Shared for the same reason. */
const TILE_CLIP_EXTENSION = new AntimeridianClipExtension();
const GLOBE_TILE_CLIP_EXTENSION = new GlobeTileClipExtension();
const PROJECTED_TILE_CLIP_EXTENSION = new ProjectedTileClipExtension();
const LINE_ROUND_LIMIT_EXTENSION = new LineRoundLimitExtension();
/** `line-blur`, shared for the same reason: by layer, and per feature. */
const LINE_BLUR_EXTENSION = new LineBlurExtension();
const LINE_BLUR_PER_FEATURE_EXTENSION = new LineBlurExtension({perFeature: true});
/** `line-gradient`, shared by every line that draws one. */
const LINE_GRADIENT_EXTENSION = new LineGradientExtension();
/** `line-pattern`, shared for the same reason: with the images that each line fades from, or without. */
const LINE_PATTERN_EXTENSION = new LinePatternExtension();
const LINE_PATTERN_PER_FEATURE_FADE_EXTENSION = new LinePatternExtension({perFeatureFade: true});
const warnedGradientLayers = new Set<string>();
/** The pinned flat polygon WGSL has a position hook but no vertex color hook. */
class ZoomPaintPolygonLayer extends DrapedPolygonLayer {
  static layerName = 'ZoomPaintPolygonLayer';

  getShaders(type: 'top' | 'side') {
    const shaders = super.getShaders(type);
    if (type === 'top') {
      shaders.source = shaders.source.replace(
        'outp.pickingColor = geometry.pickingColor;',
        'DECKGL_FILTER_COLOR(&outp.vColor, geometry);\n  outp.pickingColor = geometry.pickingColor;'
      );
    }
    return shaders;
  }
}

/** The sublayers of a fill's outline: its polygons' rings and its line strings, drawn as lines. */
const FILL_OUTLINE_SUBLAYER_PROPS = {
  'polygons-stroke': {type: FillOutlineLayer},
  linestrings: {type: FillOutlineLayer}
};
const ZOOM_PAINT_FILL_SUBLAYER_PROPS = {'polygons-fill': {type: ZoomPaintPolygonLayer}};
const ZOOM_PAINT_OUTLINED_FILL_SUBLAYER_PROPS = {...FILL_OUTLINE_SUBLAYER_PROPS, ...ZOOM_PAINT_FILL_SUBLAYER_PROPS};

/** `fill-pattern` and `fill-translate`, shared by every fill that sets them. */
const FILL_PATTERN_EXTENSION = new FillPatternExtension();
/** `background-pattern` and `fill-pattern` on a globe, whose polygons have flat parts below the sphere. */
const GLOBE_FILL_PATTERN_EXTENSION = new FillPatternExtension({perPixel: true});
/** The `fill-pattern` of a fill without `fill-outline-color`, whose outline draws the pattern too. */
const OUTLINED_FILL_PATTERN_EXTENSION = new FillPatternExtension({outline: true});
const GLOBE_OUTLINED_FILL_PATTERN_EXTENSION = new FillPatternExtension({outline: true, perPixel: true});
/** An extrusion's pattern. Its walls have room for three attributes of the pattern. */
const EXTRUSION_FILL_PATTERN_EXTENSION = new FillPatternExtension({packed: true});
const FILL_TRANSLATE_EXTENSION = new FillTranslateExtension();
const EXTRUSION_TRANSLATE_EXTENSION = new ExtrusionTranslateExtension();

/** Applies the `raster-*` color adjustments, shared by every raster layer that sets them. */
const RASTER_COLOR_EXTENSION = new RasterColorExtension();
/** `raster-fade-duration` and the parts under other tiles, shared by every raster tile. */
const RASTER_FADE_EXTENSION = new RasterFadeExtension();

/**
 * The texture filters of `raster-resampling: nearest`. MapLibre magnifies with the nearest texel
 * and keeps a linear filter for minification.
 */
const NEAREST_TEXTURE_PARAMETERS = {magFilter: 'nearest'} as const;

/** Extrusions are depth-tested against each other; flat layers draw in style order. */
const EXTRUSION_PARAMETERS = {
  depthWriteEnabled: true,
  depthCompare: 'less-equal',
  cullMode: 'none'
} as any;

/**
 * The parameters of extrusions that color only their closest surface. As in MapLibre GL JS, the
 * faces that look away from the camera are not drawn. deck.gl winds the faces in the data's
 * coordinates: where the model matrix mirrors them, as in a map's tile coordinates, whose y grows
 * south, a face that looks out turns clockwise on the screen.
 */
const CLOSEST_SURFACE_PARAMETERS = {
  ...EXTRUSION_PARAMETERS,
  cullMode: 'back',
  frontFace: 'ccw'
} as any;
const MIRRORED_CLOSEST_SURFACE_PARAMETERS = {
  ...CLOSEST_SURFACE_PARAMETERS,
  frontFace: 'cw'
} as any;

/** The latest evaluated paint per style layer, reused across tiles within one zoom step. */
const paintCache = new WeakMap<
  BasemapStyleLayer,
  {zoomBucket: number; input: unknown; paint: Record<string, any>}
>();

/**
 * Evaluates a style layer's paint at the stepped zoom (see `getZoomBucket`). Every tile
 * regenerated at one step gets the same result, so it is computed once per style layer and step.
 */
function getPaint(layer: BasemapStyleLayer, zoom: number): Record<string, any> {
  const zoomBucket = getZoomBucket(zoom);
  const cached = paintCache.get(layer);
  // A paint transition gives its layer a new `paint` object at each frame.
  if (cached && cached.zoomBucket === zoomBucket && cached.input === layer.paint) {
    return cached.paint;
  }
  const properties = parseProperties(layer, {zoom: zoomBucket});
  const paint = Object.fromEntries(
    properties.map(entry => [Object.keys(entry)[0], Object.values(entry)[0]])
  );
  paintCache.set(layer, {zoomBucket, input: layer.paint, paint});
  return paint;
}

/** The `minzoom`/`maxzoom` limits that `isStyleLayerVisibleAtZoom` compares against. */
export function getStyleZoomLimits(styleLayers: BasemapStyleLayer[]): (number | undefined)[] {
  return styleLayers.flatMap(layer => [layer.minzoom, layer.maxzoom]);
}

/** The types of the layers that MapLibre GL JS draws on a terrain, and under its fog. */
const GROUND_LAYER_TYPES = new Set([
  'background',
  'fill',
  'line',
  'raster',
  'hillshade',
  'color-relief'
]);

/** The index after the last visible style layer that is flat on the ground, or 0 for a style without one. */
function getFogIndex(
  styleLayers: BasemapStyleLayer[],
  isVisible: (styleLayer: BasemapStyleLayer) => boolean
): number {
  let index = styleLayers.length;
  while (
    index > 0 &&
    !(GROUND_LAYER_TYPES.has(styleLayers[index - 1].type) && isVisible(styleLayers[index - 1]))
  ) {
    index--;
  }
  return index;
}

/**
 * The style layers that the fog can be before: at each zoom, the first visible one after the last visible flat
 * layer. They are the same at all zooms, because other runs would make new tile layers.
 */
function getFogCuts(
  styleLayers: BasemapStyleLayer[],
  isVisible: (styleLayer: BasemapStyleLayer, zoom: number) => boolean
): Set<BasemapStyleLayer> {
  const cuts = new Set<BasemapStyleLayer>();
  // Between two limits, the same layers are visible.
  for (const zoom of new Set([0, ...getStyleZoomLimits(styleLayers)])) {
    const isVisibleAtZoom = (layer: BasemapStyleLayer) => isVisible(layer, zoom ?? 0);
    const fogIndex = getFogIndex(styleLayers, isVisibleAtZoom);
    const cut = fogIndex > 0 && styleLayers.slice(fogIndex).find(isVisibleAtZoom);
    if (cut) {
      cuts.add(cut);
    }
  }
  return cuts;
}

/**
 * A style layer is visible unless its `layout.visibility` is `"none"`, and within its own
 * `minzoom`/`maxzoom` only, as in MapLibre. A source's `maxzoom` limits which tiles exist, not
 * which layers draw: past it, the tile layer overzooms. `visibility` is a constant in the style
 * spec, so it is read directly rather than evaluated.
 */
function isStyleLayerVisibleAtZoom(styleLayer: BasemapStyleLayer, zoom: number): boolean {
  if (styleLayer.layout?.visibility === 'none') {
    return false;
  }
  const {minzoom, maxzoom} = styleLayer;
  return (minzoom === undefined || zoom >= minzoom) && (maxzoom === undefined || zoom < maxzoom);
}

function getTileFeatures(data: unknown): TileContent {
  if (Array.isArray(data) || isTileFeatures(data)) {
    return data;
  }

  if (
    data &&
    typeof data === 'object' &&
    Array.isArray((data as {features?: unknown[]}).features)
  ) {
    return (data as {features: unknown[]}).features as any[];
  }

  return [];
}

/** The prop that records which style layer of its run a tile sublayer draws. */
const STYLE_LAYER_INDEX = 'styleLayerIndex';
/** The prop that records the ids of the style layers a tile sublayer draws, for picking. */
const STYLE_LAYER_IDS = 'styleLayerIds';
/**
 * The prop that records, per feature of a sublayer that draws several style layers, the index of
 * its style layer in `STYLE_LAYER_IDS`.
 */
const STYLE_LAYER_PARTS = 'styleLayerParts';
/** The view each label layer draws in, or `null` for every view (see `renderLabelLayers`). */
const labelLayerViews = new WeakMap<Layer, string | null>();

/** The index of the style layer that a sublayer of a tile layer draws. */
function getStyleLayerIndex(layer: Layer): number {
  return (layer.props as Record<string, any>)[STYLE_LAYER_INDEX];
}

/** A view's key in `Tile2DLayer`'s per-view tileset views. */
function getViewKey(viewport: {id?: string} | null | undefined): string {
  return viewport?.id || 'default';
}

/** The prop that tells a tile's `renderSubLayers` whether its vector tile layer auto-highlights. */
const AUTO_HIGHLIGHT = 'styleAutoHighlight';

/**
 * The id of a style layer's sublayer in a tile. Style layer ids are arbitrary strings, and
 * generated layers append `-<suffix>` to it: deck.gl's own composite sublayers and the per-feature
 * line shape groups. Quoting the style layer id as a JSON string ends it at an unescaped quote, so
 * no suffix can turn one style layer's id into another's.
 * Consecutive style layers drawn in one sublayer are named by the JSON array of their ids, which
 * starts with `[` where a single id starts with `"`.
 */
function getStyleSubLayerId(parentId: string, styleLayerId: string | string[]): string {
  return `${parentId}-${JSON.stringify(styleLayerId)}`;
}

/**
 * The prop that hands a tile's `renderSubLayers` the `ZoomPaintContext` of its tile layer, or
 * null where fills and lines cannot take their paint from `ZoomPaintExtension`.
 */
const ZOOM_PAINT_CONTEXT = 'zoomPaintContext';

/**
 * The prop that selects WebGPU paint support for a tile's sublayers.
 */
const WEBGPU_DEVICE = 'webgpuDevice';

/**
 * The prop that tells a tile's sublayer how many vertex attributes the extensions of the application
 * can need (see `countExtensionAttributes`).
 */
const APPLICATION_ATTRIBUTES = 'applicationAttributes';

/** The prop that tells whether a patterned fill can take its paint from a tint (see `getFillPatternTint`). */
const CAN_USE_PATTERN_TINT = 'canUsePatternTint';
/** The prop that tells whether the light can multiply the color of an extrusion by that of the zoom. */
const CAN_USE_EXTRUSION_TINT = 'canUseExtrusionTint';
/** The props of an application with which a tint would give an extrusion a wrong color. */
const UNTINTED_EXTRUSION_PROPS = [
  'getFillColor',
  'extruded',
  'wireframe',
  'autoHighlight',
  'highlightedObjectIndex'
];

/**
 * The props of `getStyleLayerProps` that `ZoomPaintExtension` would replace with the paint of the
 * style, and the limits of a width, which deck.gl applies before that extension sets the width. A
 * sublayer with one of them takes its paint from its attributes.
 */
const ATTRIBUTE_PAINT_PROPS = [
  'getFillColor', 'getLineColor', 'getLineWidth', 'lineWidthMinPixels', 'lineWidthMaxPixels'
];

/** Shared by every fill and line sublayer, so deck.gl does not see their extensions change. */
const ZOOM_PAINT_EXTENSION = new ZoomPaintExtension();

// A tile stroke keeps its own origin and clip bounds. A zero offset lets it use the
// program of the shared outlines. Only the stroke gets this input, never the fill.
const TILE_OUTLINE = {
  type: FillOutlineLayer,
  extensions: [pathRangeClip],
  getPathTile: [0, 0, 0, 1]
};
const ZOOM_PAINT_TILE_OUTLINE = {...TILE_OUTLINE, extensions: [pathRangeClip, ZOOM_PAINT_EXTENSION]};

/** Shared by sublayers that blend two sets of composite paint attributes. */
const COMPOSITE_ZOOM_PAINT_EXTENSION = new ZoomPaintExtension({composite: true});
/** Shared by the lines that draw alone, whose other extensions can take all vertex attributes. */
const SINGLE_STYLE_ZOOM_PAINT_EXTENSION = new ZoomPaintExtension({singleStyle: true});

/** The paint properties `getGeometryPaint` reads. */
const GEOMETRY_PAINT_PROPERTIES = [
  'fill-color',
  'fill-opacity',
  'fill-pattern',
  'fill-outline-color',
  'fill-antialias',
  'line-color',
  'line-opacity',
  'line-width',
  'line-offset',
  'line-gap-width',
  'line-blur'
];

/**
 * The values of `LineOffsetExtension`'s `getOffset`, in its order and in pixels: the offset, which is
 * positive to the right of the direction of a line, the gap and the blur.
 */
const LINE_OFFSET_PROPERTIES: PaintProperty<number>[] = [
  {names: ['line-offset'], combine: ([offset]) => Number(offset) || 0},
  {names: ['line-gap-width'], combine: ([gap]) => Math.max(0, Number(gap) || 0)},
  {names: ['line-blur'], combine: ([blur]) => Math.max(0, Number(blur) || 0)}
];

/**
 * Writes style layers' colors for `ZoomPaintExtension`, in 0-1, with an alpha of -1 where they are
 * per feature. deck.gl draws a color that is the same for a whole layer as it is, and per-object
 * colors in 8 bits: style layers that would have per-object colors in one sublayer have their
 * colors rounded to 8 bits, so that taking them from a texture changes no pixel.
 */
function setZoomPaintColors(
  values: ZoomPaintValues,
  row: number,
  colors: (number[] | undefined)[]
): void {
  const isLayerConstant = colors.every(
    color => color && colors[0] && color.every((channel, index) => channel === colors[0]?.[index])
  );
  colors.forEach((value, part) => {
    // Per-feature colors keep the alpha of -1 that takes them from the attribute.
    if (value) {
      const offset = getZoomPaintOffset(row, part);
      for (let channel = 0; channel < 4; channel++) {
        values[offset + channel] =
          (isLayerConstant ? value[channel] : toUnorm8(value[channel])) / 255;
      }
    }
  });
}

/** Rounds a 0-255 value as deck.gl stores it in an 8 bit color attribute. */
const unorm8 = new Uint8ClampedArray(1);
/** Rounds a channel to the value stored in an unsigned normalized byte. */
function toUnorm8(value: number): number {
  unorm8[0] = value;
  return unorm8[0];
}

/** Compiles the texture paint of one fill or line style layer (see `getGeometryPaintProperties`). */
function compileGeometryZoomPaint(styleLayer: BasemapStyleLayer, hasImageColors: boolean) {
  const properties = getGeometryPaintProperties(styleLayer, hasImageColors);
  const antialias = getCompiledStyleProperty(styleLayer, 'fill-antialias');
  const compile = <T>(property: PaintProperty<T>) => compileZoomPaintProperty(styleLayer, property);
  const width = properties.lineWidth ? compile(properties.lineWidth) : null;
  const offsets = properties.lineWidth ? LINE_OFFSET_PROPERTIES.map(compile) : [];
  const lineColor = compile(properties.lineColor);
  const fillColor = compile(properties.fillColor);
  return {
    width,
    offsets,
    lineColor,
    fillColor,
    outline: (bucket: number) => shouldDrawFillOutline(styleLayer, antialias?.evaluate(bucket)),
    isZoomDependent: [width, ...offsets, lineColor, fillColor, antialias].some(
      property => property?.isZoomDependent
    )
  };
}

type CompiledZoomPaint = ReturnType<typeof compileGeometryZoomPaint>;

/** Writes the layer-wide paint and the composite blend factors of one sublayer into texels. */
function evaluateZoomPaint(
  paints: CompiledZoomPaint[],
  zoom: number,
  bucket: number
): ZoomPaintValues {
  const values = createZoomPaintValues();
  const lineColors: (number[] | undefined)[] = [];
  const fillColors: (number[] | undefined)[] = [];
  const getFactor = (property: Pick<CompiledZoomPaint['lineColor'], 'interpolation'> | null) =>
    getZoomInterpolationFactor(
      property?.interpolation ?? null, zoom, bucket, bucket + STYLE_ZOOM_STEP
    );
  paints.forEach(({width, offsets, lineColor, fillColor, outline}, part) => {
    const lineValues = offsets.map(property => property.evaluate(zoom) ?? 0);
    values.set(
      [width ? width.evaluate(zoom) ?? 1 : Number(outline(bucket)), ...lineValues],
      getZoomPaintOffset(ZOOM_PAINT_WIDTH_ROW, part)
    );
    lineColors.push(lineColor.evaluate(zoom));
    fillColors.push(fillColor.evaluate(zoom));
    values.set(
      [width, lineColor, fillColor].map(getFactor),
      getZoomPaintOffset(ZOOM_PAINT_INTERPOLATION_ROW, part)
    );
    values.set(
      offsets.map(getFactor), getZoomPaintOffset(ZOOM_PAINT_LINE_INTERPOLATION_ROW, part)
    );
  });
  setZoomPaintColors(values, ZOOM_PAINT_LINE_COLOR_ROW, lineColors);
  setZoomPaintColors(values, ZOOM_PAINT_FILL_COLOR_ROW, fillColors);
  return values;
}

/**
 * Evaluates the paint of style layers drawn by one sublayer for `ZoomPaintExtension`: a style
 * layer's width, or 1 where it is per feature, its colors in 0-1, or an alpha of -1 where they
 * are per feature, and the offset, the gap and the blur of a line in pixels, or 0 where they are per
 * feature. Layer-wide paint is evaluated at the supplied zoom, which also determines
 * the blend factors for composite paint between the two enclosing style zoom steps.
 */
export function getZoomPaintValues(styleLayers: BasemapStyleLayer[], zoom: number): ZoomPaintValues {
  const paints = styleLayers.map(styleLayer => compileGeometryZoomPaint(styleLayer, false));
  return evaluateZoomPaint(paints, zoom, getZoomBucket(zoom));
}

/**
 * The paint of one tile layer's fill and line sublayers for `ZoomPaintExtension`: a `ZoomPaint`
 * per sequence of style layers drawn by one sublayer, shared by all tiles. Kept in the tile
 * layer's state.
 */
export class ZoomPaintContext {
  private zoomPaints = new Map<string, {styleLayers: BasemapStyleLayer[]; zoomPaint: ZoomPaint}>();

  /** The style the zoom paints were made for (see `setStyle`). */
  private style: unknown;

  /** The zoom paints no sublayer has asked for since the last style change. */
  private unused = new Set<string>();

  /**
   * Destroys the zoom paints of sequences of style layers that no sublayer drew with since the
   * previous style change. A new style keeps the zoom paints of the style layers it keeps, and its
   * tile sublayers, regenerated, ask for the others again, so at most one style's are left over.
   */
  setStyle(style: unknown): void {
    if (style === this.style) {
      return;
    }
    this.style = style;
    for (const key of this.unused) {
      this.zoomPaints.get(key)?.zoomPaint.destroy();
      this.zoomPaints.delete(key);
    }
    this.unused = new Set(this.zoomPaints.keys());
  }

  /**
   * The `ZoomPaint` of style layers drawn by one sublayer. Its zoom-dependent values are evaluated
   * at the viewport zoom, with blend factors relative to the sublayer's attribute zoom. Values
   * are shared across draws at the same zooms and evaluated again when a paint property is replaced.
   * `hasImageColors` is that of `getGeometryPaintProperties`.
   */
  get(styleLayers: BasemapStyleLayer[], hasImageColors = false): ZoomPaint {
    const key = JSON.stringify([hasImageColors, ...styleLayers.map(layer => layer.id)]);
    this.unused.delete(key);
    const cached = this.zoomPaints.get(key);
    if (
      cached &&
      cached.styleLayers.length === styleLayers.length &&
      cached.styleLayers.every((layer, index) => layer === styleLayers[index])
    ) {
      return cached.zoomPaint;
    }
    // A new style: the sublayers that drew with the previous style layers are gone.
    cached?.zoomPaint.destroy();

    // The paint values the current values were evaluated from, compared at every draw.
    const inputs: unknown[] = [];
    const inputsChanged = () => {
      let index = 0;
      let changed = false;
      for (const layer of styleLayers) {
        for (const name of GEOMETRY_PAINT_PROPERTIES) {
          const input = layer.paint?.[name];
          if (inputs[index] !== input) {
            inputs[index] = input;
            changed = true;
          }
          index++;
        }
      }
      return changed;
    };
    let paints: CompiledZoomPaint[] = [];
    let isZoomDependent = false;
    /** The last values of each zoom step. Paint that does not depend on the zoom has one entry. */
    let last = new ZoomStepCache<{zoom: number; values: ZoomPaintValues}>();
    const zoomPaint = new ZoomPaint((zoom, bucket) => {
      if (inputsChanged() || !paints.length) {
        paints = styleLayers.map(layer => compileGeometryZoomPaint(layer, hasImageColors));
        isZoomDependent = paints.some(paint => paint.isZoomDependent);
        last = new ZoomStepCache();
      }
      const evaluate = () => ({zoom, values: evaluateZoomPaint(paints, zoom, bucket)});
      const entry = last.get(isZoomDependent ? bucket : 0, evaluate);
      if (isZoomDependent && entry.zoom !== zoom) {
        Object.assign(entry, evaluate());
      }
      return entry.values;
    }, styleLayers.length);
    this.zoomPaints.set(key, {styleLayers: [...styleLayers], zoomPaint});
    return zoomPaint;
  }

  /** Releases the textures of every `ZoomPaint`. */
  destroy(): void {
    for (const {zoomPaint} of this.zoomPaints.values()) {
      zoomPaint.destroy();
    }
    this.zoomPaints.clear();
  }
}

function getSubLayerBaseProps(props: any) {
  const {
    pickable,
    visible,
    opacity,
    modelMatrix,
    coordinateSystem,
    coordinateOrigin,
    extensions,
    highlightedObjectIndex,
    highlightColor,
    parameters,
    wrapLongitude,
    [STYLE_LAYER_INDEX]: styleLayerIndex
  } = props;

  return {
    // Recorded for `sortTileSubLayers`, which orders all tiles' sublayers by style layer.
    [STYLE_LAYER_INDEX]: styleLayerIndex,
    pickable,
    visible,
    opacity,
    modelMatrix,
    coordinateSystem,
    coordinateOrigin,
    extensions,
    highlightedObjectIndex,
    highlightColor,
    parameters,
    wrapLongitude,
    // With deck.gl lights, only extrusions cast deck.gl shadows (see `ExtrusionLighting`). Label
    // and heatmap props come from `StyledMVTLayer.getSubLayerProps`, with `shadowEnabled` only.
    ...(props.extrusionLighting === 'deck' || props.shadowEnabled === false
      ? {shadowEnabled: false}
      : {}),
    ...getExtensionProps(props)
  };
}

function getConfig(
  globe?: {config?: BasemapGlobeConfig},
  poleColor: Color | null = null
): BasemapLayerConfig {
  return {...DEFAULT_CONFIG, ...globe?.config, poleColor};
}

const BACKGROUND_TINT_EXTENSION = new PaintTintExtension();

/** The color of a background, RGBA in 0-1, if its color or its opacity depends on the zoom. */
const getBackgroundColorByZoom = createPaintByZoom(
  ['background-color', 'background-opacity'],
  ([color, opacity]) =>
    withOpacity(color ?? getStylePropertyDefault('background-color'), opacity ?? 1).map(
      channel => channel / 255
    )
);
/** The color that multiplies the image of a `background-pattern`. */
const getBackgroundPatternTint = createPaintByZoom(['background-opacity'], ([opacity]) => [
  1, 1, 1, opacity ?? 1
]);

function createBackgroundLayer({
  idPrefix,
  layer,
  zoom,
  mode,
  projected,
  firstPerson,
  spriteAtlases,
  depthTest,
  isGround
}: {
  idPrefix: string;
  layer: BasemapStyleLayer;
  zoom: number;
  mode: BasemapMode;
  projected?: boolean;
  firstPerson?: boolean;
  spriteAtlases?: SpriteAtlas[] | null;
  depthTest: DepthTest;
  /** Whether the background is below all extrusions and deck.gl layers of the basemap. */
  isGround: boolean;
}) {
  const paint = getPaint(layer, zoom);
  const opacity = paint['background-opacity'] ?? 1;
  const data = mode === 'globe' ? GLOBE_BACKGROUND_DATA : BACKGROUND_DATA;
  // A `background-pattern` disables `background-color`: the image supplies the colors and
  // `background-opacity` the opacity, as for a patterned fill. Without its image (sprites loading,
  // or missing) the background draws nothing rather than its color or the default black.
  const hasPattern = paint['background-pattern'] !== undefined;
  const [pattern] = hasPattern
    ? getFillPatternGroups(data, layer, zoom, spriteAtlases, 'background-pattern')
    : [];
  // The paint at the zoom of each frame multiplies white.
  const colorAtZoom = hasPattern ? null : getBackgroundColorByZoom(layer);
  const patternTint = pattern ? getBackgroundPatternTint(layer) : null;
  const zoomPaintGeneration = colorAtZoom || patternTint ? {zoom} : null;
  const getFillColor = hasPattern
    ? pattern
      ? withOpacity([255, 255, 255, 1], patternTint ? 1 : opacity)
      : TRANSPARENT_COLOR
    : colorAtZoom
    ? OPAQUE_WHITE
    : withOpacity(
        (paint['background-color'] ?? getStylePropertyDefault('background-color')) as number[],
        opacity
      );
  // deck.gl gives the state of a layer to the next layer with its id, also to one of another class,
  // and adds an extension's attributes only to a new layer. So each class, each kind of units, and a
  // pattern, which draws once the sprites have loaded, have their own layer.
  const suffix = [
    projected ? 'projected' : firstPerson ? 'ground' : pattern && mode === 'globe' ? 'globe' : null,
    pattern ? 'pattern' : null
  ].filter(Boolean);
  const id = suffix.length
    ? [getStyleSubLayerId(idPrefix, layer.id), ...suffix].join('-')
    : `${idPrefix}-${layer.id}`;
  const parameters =
    depthTest === 'none' ? getTileParameters(mode, depthTest) : getBackgroundParameters(mode);
  // Placed in common space, so the pattern stays anchored to the map, and sized at the integer zoom,
  // as in MapLibre GL JS (see `getFillPatternProps`).
  const patternProps = pattern && {
    extensions: [mode === 'globe' ? GLOBE_FILL_PATTERN_EXTENSION : FILL_PATTERN_EXTENSION],
    ...getFillPatternProps(pattern, zoom),
    ...(patternTint ? {fillPatternTintAtZoom: patternTint, zoomPaintGeneration} : {})
  };
  const colorProps = colorAtZoom && {
    extensions: [BACKGROUND_TINT_EXTENSION],
    paintTintAtZoom: colorAtZoom,
    zoomPaintGeneration
  };

  if (patternProps && mode !== 'globe') {
    // A square around the view rather than the whole world, whose far vertices would leave too
    // little precision to place the pattern at high zoom.
    return new ProjectedBackgroundLayer({
      id,
      geographic: !projected,
      ...patternProps,
      getFillColor: getFillColor as Color,
      isGround,
      parameters
    });
  }

  // A local ground polygon avoids clipping world-scale triangles against the view.
  if (projected || firstPerson) {
    return new ProjectedBackgroundLayer({
      id,
      geographic: firstPerson,
      ...colorProps,
      getFillColor: getFillColor as Color,
      parameters
    });
  }
  return new WorldBackgroundLayer({
    id,
    data,
    getPolygon: d => d,
    filled: true,
    ...patternProps,
    ...colorProps,
    getFillColor,
    isGround,
    parameters
  });
}

/** A raster paint value, or the style specification's default when the layer does not set it. */
function getRasterPaintValue(paint: Record<string, any>, propertyName: string): any {
  return paint[propertyName] ?? getStylePropertyDefault(propertyName);
}

/** The paint properties that `getRasterColorAdjustments` reads. */
const RASTER_COLOR_PROPERTIES = [
  'raster-brightness-min',
  'raster-brightness-max',
  'raster-saturation',
  'raster-contrast',
  'raster-hue-rotate'
];

const getRasterOpacityByZoom = createPaintByZoom(
  ['raster-opacity'],
  ([value]) => value ?? getStylePropertyDefault('raster-opacity')
);
const getRasterColorsByZoom = createPaintByZoom(RASTER_COLOR_PROPERTIES, values =>
  getRasterColorAdjustments(
    Object.fromEntries(RASTER_COLOR_PROPERTIES.map((name, index) => [name, values[index]]))
  )
);

/** The props of a raster layer for its `raster-opacity` and its color adjustments. */
function getRasterPaintProps(layer: BasemapStyleLayer, paint: Record<string, any>, zoom: number) {
  const getRasterOpacity = getRasterOpacityByZoom(layer);
  const getRasterColors = getRasterColorsByZoom(layer);
  const rasterColorAdjustments = getRasterColorAdjustments(paint);
  return {
    // deck.gl draws with `opacity ** (1 / 2.2)`. Undo that, so the alpha is `raster-opacity`, as
    // in MapLibre.
    opacity: getRasterOpacity ? 1 : getRasterPaintValue(paint, 'raster-opacity') ** 2.2,
    getRasterOpacity,
    // In another zoom step, as in a cover of a terrain of the application, the paint is that of this
    // zoom. The change at a step also makes that terrain draw its covers again.
    zoomPaintGeneration: getRasterOpacity || getRasterColors ? {zoom: getZoomBucket(zoom)} : null,
    // The color adjustments are passed down to each tile's bitmap layer. Those that change with the
    // zoom can have their default values at some zooms.
    ...(getRasterColors
      ? {extensions: [RASTER_COLOR_EXTENSION], getRasterColorAdjustments: getRasterColors}
      : hasRasterColorAdjustments(rasterColorAdjustments)
        ? {extensions: [RASTER_COLOR_EXTENSION], rasterColorAdjustments}
        : {})
  };
}

/** `raster-fade-duration` in milliseconds, or 0 if it is not a positive number. */
function getRasterFadeDuration(paint: Record<string, any>): number {
  return Math.max(0, Number(getRasterPaintValue(paint, 'raster-fade-duration')) || 0);
}

function getRasterColorAdjustments(paint: Record<string, any>): RasterColorAdjustments {
  return {
    brightnessMin: getRasterPaintValue(paint, 'raster-brightness-min'),
    brightnessMax: getRasterPaintValue(paint, 'raster-brightness-max'),
    saturation: getRasterPaintValue(paint, 'raster-saturation'),
    contrast: getRasterPaintValue(paint, 'raster-contrast'),
    hueRotate: getRasterPaintValue(paint, 'raster-hue-rotate')
  };
}

/**
 * The `zoomOffset` of vector sources' tiles. MapLibre GL JS draws a vector source with the tiles
 * at the floor of the zoom (and a raster source with those at the rounded zoom, as deck.gl's
 * `TileLayer` does): its styles and labels are laid out for that. Half a zoom down before
 * rounding selects the same tiles.
 */
export const VECTOR_TILE_ZOOM_OFFSET = -0.5;

/**
 * The tile pyramid range of a source. A view whose tiles would have a zoom below `minZoom` has no
 * tiles, unless there is an `extent`. (With `minZoom` 0, deck.gl also draws the root tile on a globe
 * without one.) On a globe, the view zoom goes below 0 near the poles: `GlobeView` lowers the zoom
 * with the latitude, so that the globe keeps its size on screen (zoom 0 at the equator is zoom -2 at
 * latitude 76). A source whose pyramid starts at zoom 0 draws its zoom 0 tiles at any lower zoom, as
 * in MapLibre; the extent, the whole pyramid, selects them.
 */
export function getTilePyramidProps(source: BasemapSource): {
  minZoom: number;
  maxZoom: number;
  extent: number[] | null;
} {
  const minZoom = source.minzoom ?? 0;
  return {
    minZoom,
    maxZoom: source.type === 'geojson' ? getGeoJsonMaxZoom(source) : (source.maxzoom ?? 22),
    extent: minZoom <= 0 ? WORLD_TILE_EXTENT : null
  };
}

/** The `zRange` of the tileset of a source, for the style layers that draw it and the zoom of the view. */
export function getSourceZRange(
  styleLayers: readonly BasemapStyleLayer[],
  zoom: number
): [number, number] | null {
  const hasExtrusion = styleLayers.some(
    layer => layer.type === 'fill-extrusion' && isStyleLayerVisibleAtZoom(layer, zoom)
  );
  const symbolHeights = getSymbolHeightRange(styleLayers, zoom);
  return hasExtrusion && !(symbolHeights && symbolHeights[1] > EXTRUSION_HEIGHTS[1])
    ? EXTRUSION_HEIGHTS
    : symbolHeights;
}

const transformedOptions = new WeakMap<BasemapTransformRequest, WeakMap<object, NonNullable<BasemapLoadOptions>>>();
const emptyLoadOptions = {};

/**
 * `loadOptions` with `transformRequest`, for the loaders that fetch with the basemap load options
 * themselves: raster-dem tiles, and raster tiles with `rejectRasterTile`.
 */
export function withTransformRequest(
  loadOptions: BasemapLoadOptions | undefined,
  transformRequest: BasemapTransformRequest | null | undefined
): BasemapLoadOptions | undefined {
  if (!transformRequest) return loadOptions;
  let byOptions = transformedOptions.get(transformRequest);
  if (!byOptions) {
    byOptions = new WeakMap();
    transformedOptions.set(transformRequest, byOptions);
  }
  const key = loadOptions || emptyLoadOptions;
  let result = byOptions.get(key);
  if (!result) {
    result = {...loadOptions, transformRequest};
    byOptions.set(key, result);
  }
  return result;
}

/**
 * Creates the tileset of a `raster-dem` source: each tile is fetched and decoded once, and shared by
 * every `hillshade` and `color-relief` layer drawn from it. `BasemapLayer` creates and finalizes these itself. Direct
 * `getBasemapLayers` callers that call it on every render pass them in `tilesets`, keyed by source,
 * to keep the tiles across calls, and finalize them when done.
 */
export function createDemTileset(
  source: BasemapSource,
  loadOptions?: BasemapLoadOptions,
  projectedMaxStretch?: number
): DemTileset {
  return createSharedDemTileset(source, getTileLoadOptions(source, loadOptions), {
    ...getTilePyramidProps(source),
    adapter: getBasemapTilesetAdapter(projectedMaxStretch, getSourceTileBounds(source))
  });
}

function createRasterLayer({
  idPrefix,
  layer,
  source,
  zoom,
  mode,
  loadOptions,
  fetch,
  transformRequest,
  rejectRasterTile,
  onError,
  depthTest,
  projectedMaxStretch,
  hidden = false
}: {
  idPrefix: string;
  layer: BasemapStyleLayer;
  source: BasemapSource;
  zoom: number;
  mode: BasemapMode;
  loadOptions?: BasemapLoadOptions;
  fetch?: LayerProps['fetch'];
  transformRequest?: BasemapTransformRequest | null;
  rejectRasterTile?: RejectRasterTile | null;
  onError?: BasemapLoadErrorHandler | null;
  depthTest: DepthTest;
  projectedMaxStretch?: number;
  /** Outside the style layer's zoom range (see `RasterFadeTileLayer`'s `hidden`). */
  hidden?: boolean;
}) {
  const paint = getPaint(layer, zoom);
  // MapLibre magnifies with nearest-neighbour sampling when either property is `nearest`.
  const isNearest =
    getRasterPaintValue(paint, 'raster-resampling') === 'nearest' ||
    getRasterPaintValue(paint, 'resampling') === 'nearest';
  const tilePyramidProps = getTilePyramidProps(source);
  // The tiles of a PMTiles archive load with a `fetch` that reads them from the archive.
  const tileLoadOptions = getTileLoadOptions(source, withTransformRequest(loadOptions, transformRequest));

  // Also selects tiles in a projected view.
  return new RasterFadeTileLayer({
    id: `${idPrefix}-${layer.id}`,
    hidden,
    data: getSourceTileTemplates(source) as string[],
    // Tiles outside the source's `bounds` are not requested.
    adapter: getBasemapTilesetAdapter(projectedMaxStretch, getSourceTileBounds(source)),
    ...tilePyramidProps,
    // Tiles use the basemap fetch and load options, and registered protocol handlers.
    fetch: getBasemapTileFetch(fetch || DEFAULT_LAYER_FETCH, 'image', transformRequest),
    ...(tileLoadOptions ? {loadOptions: tileLoadOptions} : {}),
    // A tile without data is drawn from its nearest ancestor that has data.
    ...(rejectRasterTile
      ? {
          getTileData: getRasterTileLoader(source, {
            sourceId: layer.source || '',
            minZoom: tilePyramidProps.minZoom,
            rejectTile: rejectRasterTile,
            loadOptions: tileLoadOptions
          }).getTileData
        }
      : {}),
    updateTriggers: {getTileData: rejectRasterTile || null},
    tileSize: source.tileSize || 512,
    ...getRasterPaintProps(layer, paint, zoom),
    layerBlendMode: getLayerBlendMode(layer),
    // The texture filter is passed down to each tile's bitmap layer. `RasterFadeTileLayer` adds the
    // anisotropic filter.
    textureParameters: isNearest ? NEAREST_TEXTURE_PARAMETERS : null,
    // MapLibre fades raster tiles into each other when the zoom changes.
    rasterFadeDuration: getRasterFadeDuration(paint),
    renderSubLayers: props => {
      const {west, south, east, north} = (props.tile?.bbox || {}) as {
        west: number;
        south: number;
        east: number;
        north: number;
      };

      // Set by `RasterColorExtension` where its shader runs, which outputs premultiplied colors.
      const blendParameters = (props as {rasterColorBlendParameters?: object | null})
        .rasterColorBlendParameters;

      // In a projected view, the image is drawn with a mesh that follows the projection.
      return new RasterTileBitmapLayer({
        ...props,
        // A texture keeps the filter it was created with, so a filter change needs a new layer.
        id: isNearest ? `${props.id}-nearest` : props.id,
        _imageCoordinateSystem: 'cartesian',
        extensions: [...(props.extensions || []), RASTER_FADE_EXTENSION],
        data: null,
        image: props.data,
        bounds: [west, south, east, north],
        parameters: blendParameters
          ? {...getTileParameters(mode, depthTest), ...blendParameters}
          : getTileParameters(mode, depthTest)
      } as any);
    },
    onTileError: (error, tile) => {
      reportTileError(onError, error, tile, {
        source,
        sourceId: layer.source,
        message: 'Raster tile failed to load',
        details: {layerId: layer.id, sourceId: layer.source}
      });
    },
    parameters: getTileParameters(mode, depthTest)
  });
}

/**
 * A `raster` style layer over an `image` or `video` source: the source's image or video at its four
 * corners, with the raster paint properties of a raster tile layer. As in MapLibre, it draws at
 * every zoom.
 */
function createImageLayer({
  idPrefix,
  layer,
  source,
  zoom,
  mode,
  loadOptions,
  fetch,
  transformRequest,
  depthTest,
  onError
}: {
  idPrefix: string;
  layer: BasemapStyleLayer;
  source: BasemapSource;
  onError?: BasemapLoadErrorHandler | null;
  zoom: number;
  mode: BasemapMode;
  loadOptions?: BasemapLoadOptions;
  fetch?: LayerProps['fetch'];
  transformRequest?: BasemapTransformRequest | null;
  depthTest: DepthTest;
}) {
  const paint = getPaint(layer, zoom);
  const isNearest =
    getRasterPaintValue(paint, 'raster-resampling') === 'nearest' ||
    getRasterPaintValue(paint, 'resampling') === 'nearest';
  const corners = getImageSourceCorners(source) as ImageSourceCorners;
  const urls = getImageSourceUrls(source);
  const isVideo = source.type === 'video';
  const imageLoadOptions = withTransformRequest(loadOptions, transformRequest);
  // MapLibre requests the image of an image source with the resource type 'Image'.
  const loadImage = getBasemapTileFetch(fetch || DEFAULT_LAYER_FETCH, 'image', transformRequest, 'Image');
  // Async, so that an error that `fetch` or `transformRequest` throws is a failed request.
  const fetchImage: typeof loadImage = async (url, context) => loadImage(url, context);
  return new ImageSourceLayer({
    // Quoted: `${idPrefix}-${layer.id}` is the id of raster tiles, and with the name of a sublayer it
    // can be the id of another style layer. deck.gl gives a layer the state of the layer with its id,
    // and would then not end a video.
    id: `${idPrefix}-${JSON.stringify(layer.id)}`,
    ...(isVideo ? {videoUrls: urls, transformRequest} : {image: urls[0]}),
    corners,
    fetch: fetchImage,
    ...(imageLoadOptions ? {loadOptions: imageLoadOptions} : {}),
    ...getRasterPaintProps(layer, paint, zoom),
    layerBlendMode: getLayerBlendMode(layer),
    textureParameters: isNearest ? NEAREST_TEXTURE_PARAMETERS : null,
    rasterFadeDuration: getRasterFadeDuration(paint),
    onError: (error: Error) => {
      if (onError) {
        const details = {sourceId: layer.source, url: urls[0]};
        onError(getBasemapLoadError(isVideo ? 'video' : 'image', error, details));
      } else {
        logBasemapRuntimeError(`${isVideo ? 'Video' : 'Image'} failed to load`, error, {
          layerId: layer.id,
          sourceId: layer.source
        });
      }
      // `onError` gives the error to the deck.
      return true;
    },
    parameters:
      mode === 'globe' && hasFlippedWinding(corners)
        ? {...getTileParameters(mode, depthTest), cullMode: 'front'}
        : getTileParameters(mode, depthTest)
  } as any);
}

/**
 * A `hillshade` style layer over a `raster-dem` source. Its tiles are decoded on the main thread,
 * once for all of the source's hillshade layers, which share `tileset` (see `HillshadeTileLayer`).
 * MapLibre draws nothing at `hillshade-exaggeration: 0`.
 */
function createHillshadeLayer({
  idPrefix,
  layer,
  tileset,
  demTilesetOwner,
  source,
  zoom,
  mode,
  depthTest,
  onError
}: {
  idPrefix: string;
  layer: BasemapStyleLayer;
  onError?: BasemapLoadErrorHandler | null;
  /** The source's decoded tiles (see `createDemTileset`). */
  tileset: DemTileset;
  /** Set when the layer shares a tileset that no `BasemapLayer` owns. */
  demTilesetOwner?: DemTilesetOwner;
  source: BasemapSource;
  zoom: number;
  mode: BasemapMode;
  depthTest: DepthTest;
}) {
  const hillshadeParameters = getHillshadeParameters(getPaint(layer, zoom));
  const isNearest = getRasterPaintValue(getPaint(layer, zoom), 'resampling') === 'nearest';
  const filter = isNearest ? 'nearest' : 'linear';

  return new HillshadeTileLayer({
    id: `${idPrefix}-${layer.id}`,
    data: tileset,
    demTilesetOwner,
    ...getTilePyramidProps(source),
    tileSize: source.tileSize || 512,
    visible: hillshadeParameters.exaggeration !== 0,
    hillshadeParameters,
    hillshadeSubLayerProps: {
      // MapLibre samples the slopes without mipmaps.
      textureParameters: {minFilter: filter, magFilter: filter, mipmapFilter: 'none'},
      parameters: getTileParameters(mode, depthTest)
    },
    onTileError: (error, tile) => {
      reportTileError(onError, error, tile, {
        source,
        sourceId: layer.source,
        message: 'DEM tile failed to load',
        details: {layerId: layer.id, sourceId: layer.source}
      });
    },
    parameters: getTileParameters(mode, depthTest)
  });
}

/**
 * A `color-relief` style layer over a `raster-dem` source, which shares the source's decoded tiles
 * with its other layers (see `createHillshadeLayer`). A ramp that is not an `interpolate`
 * expression is transparent, as in MapLibre, and draws nothing.
 */
function createColorReliefLayer({
  idPrefix,
  layer,
  tileset,
  demTilesetOwner,
  source,
  zoom,
  mode,
  depthTest,
  onError
}: {
  idPrefix: string;
  layer: BasemapStyleLayer;
  /** The source's decoded tiles (see `createDemTileset`). */
  tileset: DemTileset;
  /** Set when the layer shares a tileset that no `BasemapLayer` owns. */
  demTilesetOwner?: DemTilesetOwner;
  source: BasemapSource;
  onError?: BasemapLoadErrorHandler | null;
  zoom: number;
  mode: BasemapMode;
  depthTest: DepthTest;
}) {
  const paint = getPaint(layer, zoom);
  const opacity = (paint['color-relief-opacity'] as number | undefined) ?? 1;
  const colorReliefColor = layer.paint?.['color-relief-color'];
  const globalState = getBoundGlobalState(layer);
  const isNearest = getRasterPaintValue(paint, 'resampling') === 'nearest';
  const filter = isNearest ? 'nearest' : 'linear';

  return new ColorReliefTileLayer({
    id: `${idPrefix}-${layer.id}`,
    data: tileset,
    demTilesetOwner,
    ...getTilePyramidProps(source),
    tileSize: source.tileSize || 512,
    visible:
      opacity > 0 && isColorRampVisible(createColorRamp(colorReliefColor, Infinity, globalState)),
    colorReliefColor,
    colorReliefGlobalState: globalState,
    colorReliefOpacity: opacity,
    colorReliefUnpack: getDemUnpackVector(source),
    colorReliefSubLayerProps: {
      // MapLibre samples the elevations without mipmaps.
      textureParameters: {minFilter: filter, magFilter: filter, mipmapFilter: 'none'},
      parameters: getTileParameters(mode, depthTest)
    },
    onTileError: (error, tile) => {
      reportTileError(onError, error, tile, {
        source,
        sourceId: layer.source,
        message: 'DEM tile failed to load',
        details: {layerId: layer.id, sourceId: layer.source}
      });
    },
    parameters: getTileParameters(mode, depthTest)
  });
}

/**
 * Orders the sublayers of all tiles of a tile layer by style layer, as MapLibre draws each style
 * layer across all tiles before the next: a tile's fills cannot paint over the labels of the tile
 * drawn before it. Within a style layer, tiles keep their order, and so do the sublayers of a tile.
 */
export function sortTileSubLayers<LayerT extends {props: Record<string, any>}>(
  tileSubLayers: (LayerT[] | null | undefined)[]
): LayerT[] {
  // `Array.prototype.sort` is stable.
  return tileSubLayers
    .flatMap(layers => layers || [])
    .sort((a, b) => (a.props[STYLE_LAYER_INDEX] ?? 0) - (b.props[STYLE_LAYER_INDEX] ?? 0));
}

/** The prop that hands a tile's `renderSubLayers` the map to record its label features in. */
const TILE_LABEL_FEATURES = 'tileLabelFeatures';

/** The features of a symbol style layer without any in a tile. */
const NO_FEATURES: any[] = [];

/** The prop that hands a tile's `renderSubLayers` the map to record its heatmap points in. */
const TILE_HEATMAP_POINTS = 'tileHeatmapPoints';

/**
 * Builds the heatmap layers of a run from the points of its drawn tiles, by style layer index;
 * `getSubLayerProps` gives a heatmap layer the tile layer's props.
 */
type RenderHeatmapLayers = (
  pointsByStyleLayer: Map<number, HeatmapPoint[]>,
  getSubLayerProps: (id: string) => Record<string, any>
) => Layer[];

/**
 * Builds the label layers of a run from the label features of its drawn tiles, by style layer
 * index; `getSubLayerProps` gives a label layer the tile layer's props.
 */
type RenderLabelLayers = (
  tilesByStyleLayer: Map<number, LabelTile[]>,
  getSubLayerProps: (id: string) => Record<string, any>,
  /** The style layers whose label layers are kept hidden (see `renderViewLabelLayers`). */
  hidden: Set<number>
) => Layer[];

type VectorTileset = Tileset2D<any[], Viewport>;
type SourceTilesetOwner = {tileset: VectorTileset; consumers: Set<StyledMVTLayer['state']>};

/** A vector tile of the shared tileset, as `Tile2DLayer` renders it. */
type VectorTile = Tile2D<any[]>;

/**
 * The order in which MapLibre GL JS draws the tiles of a layer (the reverse of `compareTileId`): the
 * highest zoom level first, then from north to south, then from west to east.
 */
function compareTileOrder({index: a}: VectorTile, {index: b}: VectorTile): number {
  return b.z - a.z || a.y - b.y || a.x - b.x;
}

/**
 * The id of the style layer a tile or label sublayer drew its feature `index` with: the sublayer's
 * one style layer, or, in a sublayer of several, the style layer of that feature.
 */
function getPickedStyleLayerId(
  props: Record<string, any> | undefined,
  index: number
): string | undefined {
  const ids: string[] | undefined =
    props?.[STYLE_LAYER_IDS] ?? (props?.styleLayer ? [props.styleLayer.id] : undefined);
  const parts: ArrayLike<number> | null | undefined = props?.[STYLE_LAYER_PARTS];
  return ids?.[parts ? parts[index] : 0];
}

/** deck.gl's `PROJECTION_MODE.WEB_MERCATOR`. */
const PROJECTION_MODE_WEB_MERCATOR = 1;
/** deck.gl's `PROJECTION_MODE.WEB_MERCATOR_AUTO_OFFSET`, which a map view uses from zoom 12. */
const PROJECTION_MODE_WEB_MERCATOR_AUTO_OFFSET = 4;

/**
 * The kind of tile geometry that a deck.gl projection mode draws. The two Web Mercator modes
 * draw the same tile-local geometry; any other mode is its own kind.
 */
function getTileGeometryMode(projectionMode: number | undefined): number | 'web-mercator' | undefined {
  return projectionMode === PROJECTION_MODE_WEB_MERCATOR ||
    projectionMode === PROJECTION_MODE_WEB_MERCATOR_AUTO_OFFSET
    ? 'web-mercator'
    : projectionMode;
}

/** A zoom change can hide a style while its tile remains in the cache. */
type MapTileFills = {
  style: unknown;
  active: StyledGeoJsonLayer[];
  hidden: StyledGeoJsonLayer[];
};

// deck.gl-community
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

const CLIP_BOUNDS = [0, 0, 1, 1] as const;

type VectorProps = {
  uniqueIdProperty?: string;
  highlightedFeatureId?: string | number | null;
  /** The opacities and the blend modes of the style layers that draw as a whole (see `LayerOpacityLayer`). */
  layerOpacities?: LayerOpacities | null;
};

/** The label layers of a symbol style layer, and what they were rendered for. */
type RenderedLabelLayers = {
  props: unknown;
  /** The style: another object in each frame of a paint transition, which edits style layers. */
  styleDefinition: unknown;
  /** The zoom step of the layers (see `updateZoomStep`). */
  step: number;
  tiles: LabelTile[];
  isHidden: boolean;
  layers: Layer[];
};

type Comparison = (value: any, last: any) => boolean;

/** Whether two objects have the same entries: the same values, or equal ones by `comparisons`. */
function haveEqualEntries(
  value: Record<string, unknown> | null | undefined,
  last: Record<string, unknown> | null | undefined,
  comparisons: Record<string, Comparison> = {}
): boolean {
  if (value === last) {
    return true;
  }
  if (!value || !last) {
    return false;
  }
  return [...new Set([...Object.keys(value), ...Object.keys(last)])].every(
    name => value[name] === last[name] || comparisons[name]?.(value[name], last[name])
  );
}

/** Compares two lists by their elements. */
const haveEqualElements: Comparison = (value, last) => deepEqual(value, last, 1);

/** The props of a label layer that each render can make again, and that are compared by value. */
const LABEL_PROP_COMPARISONS: Record<string, Comparison> = {
  config: (value, last) => deepEqual(value, last, 2),
  textColor: haveEqualElements,
  collisionPriorityRange: haveEqualElements,
  extensions: haveEqualElements,
  // A new lookup in each render: the same token stands for the same states (see `FeatureStateLookup`).
  featureState: (value, last) => value?.token === last?.token,
  parameters: (value, last) => haveEqualEntries(value, last),
  updateTriggers: (value, last) => haveEqualEntries(value, last)
};

/** Whether the label layers have the same props as the last ones, and so draw the same. */
function areLabelLayersEqual(layers: Layer[], lastLayers: Layer[]): boolean {
  return (
    layers.length === lastLayers.length &&
    layers.every((layer, index) => {
      const [props, lastProps]: any[] = [layer.props, lastLayers[index].props];
      return (
        haveEqualEntries(props, lastProps, LABEL_PROP_COMPARISONS) &&
        // deck.gl keeps the async props, which an extension can also have, in these objects.
        [ASYNC_ORIGINAL_PROPS, ASYNC_RESOLVED_PROPS].every(symbol =>
          haveEqualEntries(props[symbol], lastProps[symbol])
        )
      );
    })
  );
}

/**
 * The most frames that the labels wait for the tiles of a zoom step. In a long zoom gesture on a
 * slow computer, the next step comes before the last tile of the step before.
 */
const MAX_LABEL_WAIT_FRAMES = 12;

/**
 * Deletes the entries of the views that the tile layer does not have now. deck.gl finalizes the
 * layers of a view that goes away, and a finalized layer does not draw again when the view comes
 * back.
 */
function deleteOtherViews(
  byView: Map<string, unknown> | undefined,
  viewKeys: readonly string[]
): void {
  for (const key of byView?.keys() || []) {
    if (!viewKeys.includes(key)) {
      byView!.delete(key);
    }
  }
}

/** Render local MVT features with the transform of the active view. */
export class StyledMVTLayer extends Tile2DLayer<any[], VectorProps> {
  declare state: Tile2DLayer<any[]>['state'] & {
    /** The current zoom step and the update triggers it is for (see `updateZoomStep`). */
    zoomStep?: {
      step: number;
      key: unknown;
      others: unknown[];
      /** Whether this render starts the step. */
      isNew: boolean;
      /** Whether work of the step can wait for a later frame. */
      canWait: boolean;
    };
    /** Whether a prop changed since the last render: the tile layer then makes all sublayers again. */
    didPropsChange?: boolean;
    /** Shown tiles that still draw the sublayers of an earlier zoom step, the oldest first. */
    waitingTiles?: Set<string>;
    /** The tiles shown again in this render, whose kept sublayers can be of any zoom. */
    shownAgainTiles?: Set<string>;
    /** The frames for which the labels have waited for the tiles of a zoom step. */
    labelWaitFrames?: number;
    geographic?: boolean;
    projectionMode?: number;
    hoveredFeatureId?: string | number | null;
    hoveredFeatureLayerName?: string | null;
    hoveredTile?: VectorTile;
    highlightColor?: number[];
    sourceTilesetOwner?: SourceTilesetOwner;
    /** The sublayers last generated for each tile, by tile id. */
    keptTileLayers?: Map<string, Layer[]>;
    /** The inputs of the persistent fills. Only actual outline layers enter the tile cache. */
    tileMapFills?: Map<string, MapTileFills>;
    mapFillLayers?: Map<string, PersistentFillLayer>;
    mapPaths?: MapPathBatches;
    /**
     * The last detached `StyledGeoJsonLayer` of each id, which holds the state for the next
     * layer of that id, as deck.gl moves a matched layer's state (see `detachGeometryLayers`).
     */
    geometrySlots?: Map<string, StyledGeoJsonLayer>;
    /** Hidden tiles whose sublayers were kept rather than regenerated, by tile id. */
    staleTiles?: Set<string>;
    /** The tile object each id stood for at the last render (see `forgetRemovedTiles`). */
    keptTiles?: Map<string, VectorTile>;
    /** Where each view draws a tile over its ancestor. All sublayers share this object. */
    tileCovers?: TileCovers;
    /** The paint textures of the fill and line sublayers (see `ZoomPaintExtension`). */
    zoomPaintContext?: ZoomPaintContext;
    /**
     * The features of each symbol style layer in a tile, by tile id and the style layer's index in
     * its run, as `renderSubLayers` last filtered them. Labels are drawn for all tiles at once, see
     * `renderLabelLayers`. Kept per layer: the tiles are shared with the source's other runs.
     */
    tileLabelFeatures?: Map<string, Map<number, any[]>>;
    /**
     * The label tiles of each symbol style layer, by index, as `renderLabelLayers` last made them,
     * by view (see `getLabelViewKey`).
     */
    labelTiles?: Map<string, Map<number, {key: unknown[]; tiles: LabelTile[]}>>;
    /** The symbol style layers that have a label layer, by view (see `renderViewLabelLayers`). */
    labelStyleLayers?: Map<string, Set<number>>;
    /** The style layers `labelStyleLayers` indexes, and the tileset of their tiles. */
    labelStyle?: unknown;
    labelTileset?: unknown;
    /**
     * The points of each heatmap style layer in a tile, by tile id and the style layer's index in
     * its run, as `renderSubLayers` last recorded them (see `renderHeatmapLayers`).
     */
    tileHeatmapPoints?: Map<string, Map<number, HeatmapPoint[]>>;
    /** The heatmap layers last rendered, with their props and points, by view. */
    heatmapLayers?: Map<
      string,
      {props: unknown; key: unknown[]; points: Map<number, HeatmapPoint[]>; layers: Layer[]}
    >;
    /** The label layers last rendered, by view and style layer index. */
    labelLayers?: Map<string, Map<number, RenderedLabelLayers>>;
    /** The layers of a tile with circles that have a `circle-sort-key`, by tile id (see `renderSortedCircles`). */
    tileSortedCircles?: Map<string, Layer[]>;
    /** The layers last rendered for the sorted circles of all tiles, by id. */
    sortedCircles?: Map<string, MergedCircles>;
    /** The layers last rendered that draw a style layer as a whole, by style layer index. */
    layerOpacityLayers?: Map<number, LayerOpacityLayer>;
  };

  updateState(params: UpdateParameters<this>): void {
    const owner = (this.props as any).sourceTilesetOwner as SourceTilesetOwner | undefined;
    const previous = this.state.sourceTilesetOwner;
    if (owner !== previous) {
      this.releaseSourceTileset();
      owner?.consumers.add(this.state);
      this.state.sourceTilesetOwner = owner;
    }
    const {geographic, projectionMode, tileset} = this.state;
    // The two Web Mercator modes use the same tile geometry across zoom 12.
    this.state.geographic = isGlobeViewport(this.context.viewport);
    this.state.projectionMode = this.context.viewport.projectionMode;
    const geometryChanged =
      this.state.geographic !== geographic ||
      getTileGeometryMode(this.state.projectionMode) !== getTileGeometryMode(projectionMode);
    if (geometryChanged) {
      this.state.tileLayers.clear();
    }
    super.updateState(params);
    // `propsOrDataChanged` also stands for the update triggers.
    const {propsChanged, dataChanged, extensionsChanged} = params.changeFlags;
    this.state.didPropsChange ||= Boolean(propsChanged || dataChanged || extensionsChanged);
    // A new tileset, or a switch between a map, a globe and a projected view, makes every kept
    // sublayer obsolete.
    if (geometryChanged || this.state.tileset !== tileset) {
      this.state.keptTileLayers?.clear();
      this.state.staleTiles?.clear();
      this.state.waitingTiles?.clear();
      this.state.zoomStep = undefined;
      this.state.tileLabelFeatures?.clear();
      this.state.tileHeatmapPoints?.clear();
      this.state.tileSortedCircles?.clear();
      this.state.tileMapFills?.clear();
      this.state.mapFillLayers = undefined;
      this.state.mapPaths = undefined;
    }
  }

  /** Whether a tile is drawn in any view of this layer; every tile is, before the first view. */
  isTileShown(tile: VectorTile): boolean {
    const views = this.state.tilesetViews;
    if (!views?.size) {
      return true;
    }
    for (const view of views.values()) {
      if (view.isTileVisible(tile)) {
        return true;
      }
    }
    return false;
  }

  /**
   * `Tile2DLayer` generates sublayers for every tile of the shared tileset, shown or not,
   * again whenever the update triggers change, which is at every style zoom step, and culls the
   * hidden ones: several times as many tiles as are shown. A hidden tile keeps the sublayers it
   * has instead, and regenerates them when it is shown again. Kept sublayers stay initialized, so
   * showing the tile again updates them rather than creating them.
   */
  renderLayers(): Layer | null | LayersList {
    const {tileset, tileLayers} = this.state;
    if (!this.state.keptTileLayers) {
      this.state.keptTileLayers = new Map();
      this.state.staleTiles = new Set();
    }
    const useMapFills = this.shouldUseMapFills();
    if (useMapFills !== Boolean(this.state.tileMapFills)) {
      this.state.tileMapFills = useMapFills ? new Map() : undefined;
      this.state.mapFillLayers = undefined;
      this.state.mapPaths = undefined;
      tileLayers.clear();
      this.state.keptTileLayers.clear();
      this.state.staleTiles!.clear();
    }
    const kept = this.state.keptTileLayers;
    const stale = this.state.staleTiles!;
    const tiles = tileset?.tiles ?? [];
    this.forgetRemovedTiles(tiles);
    this.updateZoomStep();
    // The path batches see only a tile's id and index, not the loaders.gl tile.
    const shownIds = useMapFills ? new Set<string>() : null;
    const shownAgain = (this.state.shownAgainTiles = new Set<string>());
    for (const tile of tiles) {
      if (this.isTileShown(tile)) {
        shownIds?.add(tile.id);
        if (stale.delete(tile.id)) {
          tileLayers.delete(tile.id);
          shownAgain.add(tile.id);
        }
      } else if (!tileLayers.has(tile.id) && kept.has(tile.id)) {
        tileLayers.set(tile.id, kept.get(tile.id)!);
        stale.add(tile.id);
      }
    }
    this.shareZoomStep(tiles);
    const layers = super.renderLayers();
    for (const tile of tiles) {
      const generated = tileLayers.get(tile.id);
      if (generated && !stale.has(tile.id)) {
        kept.set(tile.id, generated);
      }
    }
    if (!Array.isArray(layers)) {
      return layers;
    }
    const sorted = sortTileSubLayers([
      this.collectMapFills(tiles),
      this.renderSortedCircles(tiles),
      ...(layers as (Layer[] | null)[])
    ]);
    const paths = useMapFills ? (this.state.mapPaths ??= new MapPathBatches()) : null;
    const geometry =
      paths && shownIds ? paths.collect(sorted, tile => shownIds.has(tile.id), isSameProps) : sorted;
    const drawn = this.detachGeometryLayers(geometry);
    groupExtrusions(drawn);
    return [
      ...this.addLayerOpacityLayers(drawn),
      ...this.renderHeatmapLayers(tiles),
      ...this.renderLabelLayers(tiles)
    ];
  }

  /**
   * Adds, after the sublayers of each style layer with a layer opacity or a blend mode (see
   * `LayerOpacities`), the layer that draws them as a whole. `layers` is in style order.
   */
  private addLayerOpacityLayers(layers: Layer[]): Layer[] {
    const {layerOpacities} = this.props;
    const previous = this.state.layerOpacityLayers;
    this.state.layerOpacityLayers = undefined;
    if (!layerOpacities || layerOpacities.isEmpty) {
      return layers;
    }
    // A detached drawing layer does not have the props of its parent.
    const sources = layers.map(layer => detachedGeometryParents.get(layer) ?? layer);
    const indices = sources.map(getStyleLayerIndex);
    const next = new Map<number, LayerOpacityLayer>();
    let group: Layer[] = [];
    const result = layers.flatMap((layer, i) => {
      const index = indices[i];
      if (!layerOpacities.has(index)) {
        return layer;
      }
      const {tile} = sources[i].props as {tile?: VectorTile};
      // The sublayers of a hidden tile, and the map fills that no longer draw, can be older than
      // the props (see `renderLayers` and `collectMapFills`).
      const isShown = layer.props.visible && (!tile || this.isTileShown(tile));
      if (isShown && isDrawnAsWhole(layer)) {
        group.push(layer);
      }
      if (indices[i + 1] === index || group.length === 0) {
        return layer;
      }
      const whole = createLayerOpacityLayer(this, group, layerOpacities, index, previous?.get(index));
      next.set(index, whole);
      group = [];
      return [layer, whole];
    });
    this.state.layerOpacityLayers = next;
    return result;
  }

  /**
   * Counts the zoom steps: the update triggers of the tile sublayers name the style zoom step
   * first. The work of a step can wait for later frames only while no other trigger and no prop
   * changes: a style, sprite, light or feature state change shows in all tiles at once.
   */
  private updateZoomStep(): void {
    const triggers = this.props.updateTriggers?.renderSubLayers;
    const [key, ...others]: unknown[] = Array.isArray(triggers) ? triggers : [triggers];
    const last = this.state.zoomStep;
    const isSame = isSameList(last?.others, others);
    const isNew = !last || !isSame || last.key !== key;
    this.state.zoomStep = {
      step: (last?.step ?? 0) + (isNew ? 1 : 0),
      key,
      others,
      isNew,
      canWait: isSame && !this.state.didPropsChange
    };
    this.state.didPropsChange = false;
  }

  /**
   * Shares the tiles of a zoom step between frames (see `ZoomStepBudget`). The tiles that wait
   * draw their sublayers of an earlier step, which `renderLayers` keeps, for a few frames more.
   */
  private shareZoomStep(tiles: readonly VectorTile[]): void {
    const {tileLayers} = this.state;
    const kept = this.state.keptTileLayers!;
    const waiting = (this.state.waitingTiles ??= new Set());
    const budget = this.getZoomStepBudget();
    budget.begin();
    const shown = new Map(
      tiles.filter(tile => this.isTileShown(tile)).map(tile => [tile.id, tile])
    );
    const {isNew, canWait} = this.state.zoomStep!;
    for (const id of waiting) {
      if (shown.has(id) && kept.has(id)) {
        if (!tileLayers.delete(id) && !isNew) {
          // Cleared for another reason than a zoom step, such as new content: it cannot wait.
          waiting.delete(id);
        }
      } else {
        // A tile hidden while it waits is made again when it is shown.
        waiting.delete(id);
        if (kept.has(id)) {
          this.state.staleTiles!.add(id);
        }
      }
    }
    for (const [id, tile] of shown) {
      if (!tile.content || tileLayers.has(id)) {
        continue;
      }
      const isStep = isNew || waiting.has(id);
      if (canWait && isStep && kept.has(id) && !this.state.shownAgainTiles?.has(id)) {
        waiting.add(id);
      } else {
        waiting.delete(id);
        budget.charge('newTile');
      }
    }
    for (const id of waiting) {
      if (budget.take('tile')) {
        waiting.delete(id);
      } else {
        tileLayers.set(id, kept.get(id)!);
        this.updateZoomPaintGeneration(shown.get(id)!);
      }
    }
    if (waiting.size) {
      this.requestZoomStepFrame();
    }
  }

  /**
   * Gives the kept fill and line sublayers of a waiting tile the zoom of this step, as
   * `getTileGeoJsonLayer` does for a sublayer that it keeps. Else, they draw their paint at the zoom at
   * which they were made, and their lines change their width again when the tile does not wait any more.
   */
  private updateZoomPaintGeneration({id, index}: VectorTile): void {
    const zoom = (this.props as unknown as {getStepZoom: () => number}).getStepZoom();
    const fills = this.state.tileMapFills?.get(id);
    const layers = [this.state.keptTileLayers!.get(id)!, fills?.active ?? [], fills?.hidden ?? []];
    for (const layer of layers.flat()) {
      const {zoomPaintGeneration} = layer.props as {zoomPaintGeneration?: {zoom: number} | null};
      if (zoomPaintGeneration && zoomPaintGeneration.zoom !== zoom) {
        zoomPaintGeneration.zoom = zoom;
        redrawCovers(layer, index);
      }
    }
  }

  /** The budget of all basemap layers of the deck, as they update in the same frame. */
  private getZoomStepBudget(): ZoomStepBudget {
    return getZoomStepBudget(this.context);
  }

  /** Asks for a frame for the work that waits. */
  private requestZoomStepFrame(): void {
    const {state} = this;
    this.getZoomStepBudget().onFrameEnd(() => {
      const layer = this.getCurrentLayer();
      if (layer?.state === state) {
        layer.setNeedsUpdate();
      }
    });
  }

  /**
   * Puts the one drawing layer of a `StyledGeoJsonLayer` in the tree in place of that layer. A
   * composite layer with one child adds a layer that deck.gl matches and updates at each update
   * and walks at each draw and pick. The `StyledGeoJsonLayer` stays the parent of its drawing
   * layer, outside the tree: the draw filter and the picking info pass through it as before (see
   * `_postUpdate`). A layer with more than one drawing layer, or none, stays in the tree.
   */
  private detachGeometryLayers(layers: Layer[]): Layer[] {
    if (!detachesGeometryLayers) {
      return layers;
    }
    const slots = this.state.geometrySlots;
    const next = new Map<string, StyledGeoJsonLayer>();
    const result: Layer[] = [];
    for (const layer of layers) {
      if (!(layer instanceof StyledGeoJsonLayer) || attachedGeometryLayers.has(layer)) {
        result.push(layer);
        continue;
      }
      const previous = slots?.get(layer.id);
      // The same instance has the same props, as in deck.gl, which then renders no new sublayers.
      let drawn = previous === layer ? detachedGeometryLayers.get(layer) : undefined;
      if (!drawn) {
        const rendered = shouldKeepParent(layer) ? [] : tryRenderDetachedGeometryLayers(layer, this, previous);
        if (rendered.length !== 1) {
          // deck.gl initializes it, or moves the state of the layer of this id in the tree.
          attachedGeometryLayers.add(layer);
          detachedGeometryLayers.delete(layer);
          result.push(layer);
          continue;
        }
        drawn = [getDetachedDrawingLayer(layer, rendered[0])];
        detachedGeometryLayers.set(layer, drawn);
        detachedGeometryParents.set(drawn[0], layer);
        if (previous && previous !== layer) {
          // After a partial data update, the unchanged rows keep `previous` as their parent. Its
          // old drawing layer holds older rows with an older parent: do not keep that chain.
          detachedGeometryLayers.set(previous, NO_LAYERS);
        }
      }
      next.set(layer.id, layer);
      result.push(...drawn);
    }
    this.state.geometrySlots = next;
    return result;
  }

  /**
   * deck.gl makes this layer the parent of each sublayer. A detached drawing layer keeps its
   * `StyledGeoJsonLayer` as parent, and that layer gets this one, as in the tree.
   */
  protected _postUpdate(updateParams: UpdateParameters<this>, forceUpdate: boolean): void {
    super._postUpdate(updateParams, forceUpdate);
    for (const layer of this.getSubLayers()) {
      const parent = detachedGeometryParents.get(layer);
      if (parent) {
        parent.context = this.context;
        parent.parent = this;
        layer.parent = parent;
      }
    }
  }

  /** A map fill has a single clip rectangle per tile. Other views can select different tiles. */
  private shouldUseMapFills(): boolean {
    // GlobeView also uses a Web Mercator viewport above zoom 12. Only a single MapView
    // without world copies can use one visibility flag per tile.
    const views = this.context.deck?.getViews?.();
    return views?.length === 1 && views[0] instanceof MapView && !views[0].props.repeat &&
      getTileGeometryMode(this.state.projectionMode) === 'web-mercator' &&
      (this.state.tilesetViews?.size ?? 0) <= 1 && !this.props.autoHighlight &&
      this.props.highlightedFeatureId == null && !this.props.extensions?.length;
  }

  /** Keep the style order, including the outline pass after its fill. */
  private collectMapFills(tiles: readonly VectorTile[]): Layer[] {
    const {tileMapFills} = this.state;
    if (!tileMapFills) return [];
    const groups = new Map<string, {sources: FillTile[]; sample: StyledGeoJsonLayer; isInvisible: boolean}>();
    for (const tile of tiles) {
      const fills = tileMapFills.get(tile.id);
      if (!fills) continue;
      const shown = this.isTileShown(tile);
      for (const layer of [...fills.active, ...fills.hidden]) {
        const visible = shown && !fills.hidden.includes(layer);
        const p = layer.props;
        const id = p.styleLayerIds![0];
        let group = groups.get(id);
        if (!group) {
          group = {sources: [], sample: layer, isInvisible: true};
          groups.set(id, group);
        }
        if (visible) group.sample = layer;
        group.isInvisible &&= Boolean(p.isInvisible);
        group.sources.push({tile, data: p.data as FillTile['data'], color: p.getFillColor as FillTile['color'],
          nextColor: p.getNextFillColor as FillTile['nextColor'], visible, version: layer});
      }
    }
    const previous = this.state.mapFillLayers;
    const next = new Map<string, PersistentFillLayer>();
    this.state.mapFillLayers = next;
    for (const [id, {sources, sample, isInvisible}] of groups) {
      const old = previous?.get(id);
      if (old && old.props.data.length === sources.length &&
        old.props.data.every((prior, i) => prior.version === sources[i].version &&
          prior.tile === sources[i].tile && prior.visible === sources[i].visible)) {
        next.set(id, old);
        continue;
      }
      const p = sample.props;
      next.set(id, new PersistentFillLayer({
        id: `${this.id}-fill-range-${JSON.stringify(id)}`,
        data: sources,
        styleLayerIds: p.styleLayerIds!,
        styleLayerIndex: p.styleLayerIndex!,
        coordinateSystem: 'cartesian',
        // At a tile edge the next fill can cover the previous implicit outline.
        // Pick these two passes in tile order, even if the colors are identical.
        pickable: p.pickable && !p.stroked,
        visible: p.visible && sources.some(tile => tile.visible),
        opacity: p.opacity,
        parameters: p.parameters,
        shadowEnabled: p.shadowEnabled,
        isInvisible,
        zoomPaint: p.zoomPaint ?? undefined,
        zoomPaintBucket: p.zoomPaintBucket ?? undefined,
        zoomPaintGeneration: p.zoomPaintGeneration ?? undefined,
        tileCovers: this.getTileCovers()
      }));
    }
    return [...next.values()];
  }

  /**
   * The views that have their own layers for the tiles that they draw, by key, with the test of a tile.
   * A null key stands for the only view.
   */
  private getDrawnViews(): [string | null, (tile: VectorTile) => boolean][] {
    const views = this.state.tilesetViews;
    return !views || views.size <= 1
      ? [[null, tile => this.isTileShown(tile)]]
      : [...views].map(([viewKey, view]) => [viewKey, tile => view.isTileVisible(tile)]);
  }

  /**
   * The circles of the style layers with a `circle-sort-key` from the data, one layer for each style layer
   * and view: MapLibre GL JS sorts the circles of all tiles. As with the other circles, a tile does not draw
   * its circles where the view draws a tile of a higher zoom level (see `TileCovers`).
   */
  private renderSortedCircles(tiles: readonly VectorTile[]): Layer[] {
    const {tileSortedCircles, sortedCircles: previous, waitingTiles} = this.state;
    if (!tileSortedCircles?.size) {
      this.state.sortedCircles = undefined;
      return [];
    }
    const zoom = getStyleZoom(this.context.viewport);
    const next = new Map<string, MergedCircles>();
    this.state.sortedCircles = next;
    const sortedTiles = tiles
      .filter(tile => tile.content && tileSortedCircles.has(tile.id))
      .sort(compareTileOrder);
    for (const [viewKey, isShown] of this.getDrawnViews()) {
      const covers = this.getTileCovers().getCovers(viewKey ?? '');
      const layersByStyleLayer = new Map<string, Map<VectorTile, Layer>>();
      for (const tile of sortedTiles.filter(isShown)) {
        for (const layer of tileSortedCircles.get(tile.id)!) {
          const styleLayerId = JSON.stringify((layer.props as any)[STYLE_LAYER_IDS][0]);
          const layers = layersByStyleLayer.get(styleLayerId) ?? new Map<VectorTile, Layer>();
          layersByStyleLayer.set(styleLayerId, layers.set(tile, layer));
        }
      }
      for (const [styleLayerId, layers] of layersByStyleLayer) {
        const sources = [...layers].map(([tile, layer]) => ({tile, layer}));
        const near = sources.filter(source => canMergeCircles(sources[0], source, zoom));
        const far = sources.filter(source => !near.includes(source));
        const nearId = `${this.id}-circles-${styleLayerId}${viewKey === null ? '' : `-view-${viewKey}`}`;
        for (const [id, group] of [[nearId, near], [`${nearId}-far`, far]] as const) {
          if (group.length === 0) continue;
          const current = group.find(({tile}) => !waitingTiles?.has(tile.id)) ?? group[0];
          const merged = mergeCircleSubLayers(id, group, current.layer, covers, previous?.get(id));
          const highlight = this.getSubLayerPropsByTile(current.tile, merged.layer);
          const props = merged.layer.props as Record<string, unknown>;
          if (Object.entries(highlight).some(([name, value]) => props[name] !== value)) {
            merged.layer = merged.layer.clone(highlight as any);
          }
          labelLayerViews.set(merged.layer, viewKey);
          next.set(id, merged);
        }
      }
    }
    return [...next.values()].map(({layer}) => layer);
  }

  /** Takes the sorted circles out of the new sublayers of a tile, for `renderSortedCircles`. */
  private keepSortedCircles(tile: VectorTile, subLayers: Layer | null | LayersList): Layer | null | LayersList {
    const circles = Array.isArray(subLayers) ? (subLayers as Layer[]).filter(isSortedCircleLayer) : [];
    if (circles.length === 0) {
      this.state.tileSortedCircles?.delete(tile.id);
      return subLayers;
    }
    this.state.tileSortedCircles ??= new Map();
    this.state.tileSortedCircles.set(tile.id, circles);
    return (subLayers as Layer[]).filter(layer => !circles.includes(layer));
  }

  /**
   * The heatmaps of all drawn tiles, one layer per heatmap style layer and view: MapLibre GL JS
   * sums the kernels of all tiles into one density before it colors it. A heatmap style layer has
   * a run of its own (see `getStyleLayerRuns`), so it draws in style order. Where a drawn tile's
   * ancestor is drawn too, as while the tile's siblings load, only the ancestor's points are
   * drawn, as in MapLibre, so that no point adds to the density twice.
   */
  renderHeatmapLayers(tiles: readonly VectorTile[]): Layer[] {
    const render = (this.props as {renderHeatmapLayers?: RenderHeatmapLayers}).renderHeatmapLayers;
    if (!render) {
      return [];
    }
    this.state.heatmapLayers ||= new Map();
    const drawnViews = this.getDrawnViews();
    deleteOtherViews(
      this.state.heatmapLayers,
      drawnViews.map(([viewKey]) => viewKey ?? '')
    );
    const layers: Layer[] = [];
    for (const [viewKey, isShown] of drawnViews) {
      const drawn = tiles.filter(
        tile => tile.content && isShown(tile) && this.state.tileHeatmapPoints?.has(tile.id)
      );
      const key: unknown[] = [];
      const pointsByStyleLayer = new Map<number, HeatmapPoint[][]>();
      for (const tile of getTilesWithoutDrawnAncestor(drawn)) {
        for (const [styleLayerIndex, points] of this.state.tileHeatmapPoints!.get(tile.id)!) {
          key.push(styleLayerIndex, points);
          let list = pointsByStyleLayer.get(styleLayerIndex);
          if (!list) {
            list = [];
            pointsByStyleLayer.set(styleLayerIndex, list);
          }
          list.push(points);
        }
      }
      // The same layers while the points and props do not change: new instances would be compared
      // and updated at every frame. New props keep the points, so the layers keep their attributes.
      const cacheKey = viewKey ?? '';
      const last = this.state.heatmapLayers.get(cacheKey);
      const isSamePoints = last && isSameList(last.key, key);
      if (isSamePoints && last.props === this.props) {
        layers.push(...last.layers);
        continue;
      }
      const points = isSamePoints
        ? last.points
        : new Map([...pointsByStyleLayer].map(([index, lists]) => [index, lists.flat()]));
      const viewLayers = render(points, id =>
        this.getSubLayerProps({id: viewKey === null ? id : `${id}-view-${viewKey}`})
      );
      for (const layer of viewLayers) {
        labelLayerViews.set(layer, viewKey);
      }
      this.state.heatmapLayers.set(cacheKey, {props: this.props, key, points, layers: viewLayers});
      layers.push(...viewLayers);
    }
    return layers;
  }

  /**
   * The labels of all drawn tiles, one label layer per symbol style layer, drawn after every
   * tile's sublayers: a run has no other style layer after its first symbol layer (see
   * `getStyleLayerRuns`). Each label layer keeps its tiles' list, and so its rows, until a tile is
   * shown or hidden, or its features change.
   */
  renderLabelLayers(tiles: readonly VectorTile[]): Layer[] {
    const views = this.state.tilesetViews;
    // The labels of all tiles change together, after the last tile of a zoom step.
    const waitFrames = this.state.waitingTiles?.size ? (this.state.labelWaitFrames ?? 0) + 1 : 0;
    this.state.labelWaitFrames = waitFrames;
    // Each view draws the labels of the tiles it shows: a tile drawn in one view would otherwise
    // label, and hide the parent labels of, another.
    const isSingleView = !views || views.size <= 1;
    const viewKeys = isSingleView ? [''] : [...views.keys()];
    const {labelTiles, labelStyleLayers, labelLayers} = this.state;
    for (const byView of [labelTiles, labelStyleLayers, labelLayers]) {
      deleteOtherViews(byView, viewKeys);
    }
    if (waitFrames > 0 && waitFrames <= MAX_LABEL_WAIT_FRAMES) {
      const kept = viewKeys.map(key => labelLayers?.get(key));
      if (kept.every(byStyleLayer => byStyleLayer !== undefined)) {
        return kept.flatMap(byStyleLayer =>
          [...byStyleLayer!.values()].flatMap(({layers}) => layers)
        );
      }
    }
    if (isSingleView) {
      return this.renderViewLabelLayers(tiles, null, tile => this.isTileShown(tile));
    }
    return [...views].flatMap(([viewKey, view]) =>
      this.renderViewLabelLayers(tiles, viewKey, tile => view.isTileVisible(tile))
    );
  }

  /** The label layers of the tiles `isShown` accepts, for one view, or for all with `null`. */
  private renderViewLabelLayers(
    tiles: readonly VectorTile[],
    viewKey: string | null,
    isShown: (tile: VectorTile) => boolean
  ): Layer[] {
    const render = (this.props as {renderLabelLayers?: RenderLabelLayers}).renderLabelLayers;
    if (!render) {
      return [];
    }
    const cacheKey = viewKey ?? '';
    this.state.labelTiles ||= new Map();
    this.state.labelLayers ||= new Map();
    const previous = this.state.labelTiles.get(cacheKey) || new Map();
    const next = new Map<number, {key: unknown[]; tiles: LabelTile[]}>();
    const tileSize = (this.props as {tileSize?: number}).tileSize ?? 512;
    const {maxZoom} = this.props;
    const tileMaxZoom = maxZoom != null && Number.isFinite(maxZoom) ? maxZoom : null;
    for (const tile of tiles) {
      const byStyleLayer =
        tile.content && isShown(tile) ? this.state.tileLabelFeatures?.get(tile.id) : null;
      for (const [styleLayerIndex, features] of byStyleLayer || []) {
        let entry = next.get(styleLayerIndex);
        if (!entry) {
          entry = {key: [tileMaxZoom], tiles: []};
          next.set(styleLayerIndex, entry);
        }
        entry.key.push(tile, features);
        entry.tiles.push({
          index: tile.index,
          features,
          tileFeatures: features.length ? this.getSubLayerData(tile.content, tile.index) : null,
          tileBoundingBox: (tile.bbox as LabelTile['tileBoundingBox']) ?? null,
          tileZoom: tile.index?.z ?? null,
          tileMaxZoom,
          tileSize,
          tile
        });
      }
    }
    // A style layer without features in any drawn tile has no label layer, unless it has had one:
    // the drawn tiles change as the view moves, and a style layer whose features are only in
    // tiles at the view's edge loses and regains them. Its label layer is then kept, hidden, with
    // the tiles it last drew, so that neither hiding nor showing it again changes its data, while
    // the style layer is drawn at this zoom and its tiles are of the zoom drawn now or next to it.
    // A drawn tile's sublayers record every symbol layer drawn at its zoom, with or without
    // features, so one that a labelled tile leaves out is outside its zoom range, and is dropped.
    // While no drawn tile is labelled yet, as when they load, the label layer is kept too.
    // Style layer indices name other style layers in another style, and the kept tiles are gone
    // with their tileset: a new style or tileset forgets the label layers kept.
    const style = (this.props as {paintStyle?: unknown}).paintStyle;
    const {tileset} = this.state;
    if (
      !this.state.labelStyleLayers ||
      this.state.labelStyle !== style ||
      this.state.labelTileset !== tileset
    ) {
      this.state.labelStyleLayers = new Map();
      this.state.labelStyle = style;
      this.state.labelTileset = tileset;
    }
    const labelled = this.state.labelStyleLayers.get(cacheKey) || new Set<number>();
    const drawnTiles = tiles.filter(tile => tile.content && isShown(tile));
    const drawnFeatures = drawnTiles
      .map(tile => this.state.tileLabelFeatures?.get(tile.id))
      .filter((byStyleLayer): byStyleLayer is Map<number, any[]> => Boolean(byStyleLayer));
    // Only tiles of the zoom drawn now, or of the next zoom in or out, as across one tile zoom
    // step, are likely to return to the view and draw the kept rows again.
    const drawnZoom = drawnTiles.length ? Math.max(...drawnTiles.map(tile => tile.index.z)) : null;
    const isAtDrawnZoom = (entry: {tiles: LabelTile[]}) =>
      drawnZoom === null ||
      entry.tiles.length === 0 ||
      Math.abs(Math.max(...entry.tiles.map(tile => tile.index.z)) - drawnZoom) <= 1;
    const hidden = new Set<number>();
    for (const styleLayerIndex of labelled) {
      const entry = next.get(styleLayerIndex);
      const last = previous.get(styleLayerIndex);
      const isDrawnAtThisZoom = entry
        ? true
        : drawnFeatures.every(byStyleLayer => byStyleLayer.has(styleLayerIndex));
      if (
        last &&
        isDrawnAtThisZoom &&
        isAtDrawnZoom(last) &&
        (!entry || entry.tiles.every(tile => tile.features.length === 0))
      ) {
        next.set(styleLayerIndex, last);
        hidden.add(styleLayerIndex);
      }
    }
    for (const [styleLayerIndex, entry] of next) {
      if (hidden.has(styleLayerIndex)) {
        continue;
      }
      if (entry.tiles.every(tile => tile.features.length === 0)) {
        next.delete(styleLayerIndex);
        continue;
      }
      const last = previous.get(styleLayerIndex);
      if (last && isSameList(last.key, entry.key)) {
        next.set(styleLayerIndex, last);
      }
    }
    this.state.labelTiles.set(cacheKey, next);
    this.state.labelStyleLayers.set(cacheKey, new Set(next.keys()));
    // Each style layer's label layers stay the same instances while its tiles, whether it is
    // hidden, and this layer's props (with `render`, new at each style zoom step) do not change:
    // new instances would compare and update the label layers at every frame. A hidden label
    // layer keeps its tiles, and its instance, also across zoom steps: it is not drawn, and the
    // instance that shows it again is compared with this one, so it then takes every change made
    // meanwhile. A new style has no hidden label layers (see above).
    const lastLayers = this.state.labelLayers.get(cacheKey);
    const {styleDefinition} = this.props as {styleDefinition?: unknown};
    const byStyleLayer = new Map<number, RenderedLabelLayers>();
    const {step, canWait} = this.state.zoomStep!;
    const isCurrent = (last: RenderedLabelLayers, tiles: LabelTile[], isHidden: boolean) =>
      (last.props === this.props || isHidden) &&
      last.tiles === tiles &&
      last.isHidden === isHidden;
    // The label layers of an earlier zoom step can wait for a later frame, the oldest first.
    const waiting = new Set<number>();
    if (canWait && lastLayers) {
      const budget = this.getZoomStepBudget();
      const old = [...next.keys()]
        .map(index => ({index, last: lastLayers.get(index)}))
        .filter(
          ({index, last}) =>
            last &&
            last.step !== step &&
            !isCurrent(last, next.get(index)!.tiles, hidden.has(index))
        )
        .sort((a, b) => a.last!.step - b.last!.step);
      // Labels that waited too long for the tiles do not also wait for the time the tiles leave:
      // the oldest label layer then changes in each frame.
      let isOverdue = (this.state.labelWaitFrames ?? 0) > MAX_LABEL_WAIT_FRAMES;
      for (const {index} of old) {
        if (isOverdue) {
          budget.charge('label');
          isOverdue = false;
        } else if (!budget.take('label')) {
          waiting.add(index);
        }
      }
      if (waiting.size) {
        this.requestZoomStepFrame();
      }
    }
    const layers: Layer[] = [];
    // In style order, whichever tile first had a style layer.
    for (const [styleLayerIndex, entry] of [...next].sort(([a], [b]) => a - b)) {
      const isHidden = hidden.has(styleLayerIndex);
      let rendered = lastLayers?.get(styleLayerIndex);
      if (
        !rendered ||
        (!waiting.has(styleLayerIndex) && !isCurrent(rendered, entry.tiles, isHidden))
      ) {
        let styleLayerLayers = render(
          new Map([[styleLayerIndex, entry.tiles]]),
          id => this.getSubLayerProps({id: viewKey === null ? id : `${id}-view-${viewKey}`}),
          hidden
        );
        // An application often gives new objects to the basemap that change no label. The last
        // instances then stay. deck.gl would update new ones, because each has new objects too.
        if (
          rendered &&
          rendered.styleDefinition === styleDefinition &&
          areLabelLayersEqual(styleLayerLayers, rendered.layers)
        ) {
          styleLayerLayers = rendered.layers;
        }
        for (const layer of styleLayerLayers) {
          labelLayerViews.set(layer, viewKey);
        }
        rendered = {
          props: this.props,
          styleDefinition,
          step,
          tiles: entry.tiles,
          isHidden,
          layers: styleLayerLayers
        };
      }
      byStyleLayer.set(styleLayerIndex, rendered);
      layers.push(...rendered.layers);
    }
    this.state.labelLayers.set(cacheKey, byStyleLayer);
    return layers;
  }

  /**
   * Label layers draw the labels of several tiles, and are not culled by tile; with several views,
   * each view draws its own.
   */
  filterSubLayer(context: any): boolean {
    const {layer} = context;
    if (
      shouldSkipShadowCaster(context) ||
      !isDrawnWithLayerOpacity(context, this.props.layerOpacities, getStyleLayerIndex(layer))
    ) {
      return false;
    }
    const {tile} = layer.props;
    if (tile) {
      if (isProjectedViewport(context.viewport)) {
        // A screen corner can lie outside the projection. Use the selection test here.
        const view = this.state.tilesetViews?.get(context.viewport?.id || 'default');
        return Boolean(view?.isTileVisible(tile));
      }
      const filterContext = getTerrainFilterContext(context);
      const {viewport, cullRect} = filterContext;
      if (cullRect && (isCircleSubLayer(layer) || layer.props.extruded)) {
        // For a pick, deck.gl culls a tile by its ground alone. A circle reaches over the edge of its
        // tile, and an extrusion covers the ground of other tiles.
        return (
          super.filterSubLayer({...filterContext, cullRect: undefined}) &&
          (isCircleSubLayer(layer)
            ? isCircleTileInCullRect(viewport, cullRect, tile.bbox, layer.getReach(viewport))
            : isExtrusionTileInCullRect(viewport, cullRect, tile.bbox))
        );
      }
      return super.filterSubLayer(filterContext);
    }
    const viewKey = labelLayerViews.get(layer);
    return viewKey === null || viewKey === undefined || viewKey === getViewKey(context.viewport);
  }

  /** Always decode locally so the same cache can serve map and globe consumers. */
  getTileData(tile: TileLoadProps): Promise<any[]> {
    const {data, fetch, getTileData} = this.props;
    if (getTileData) {
      return Promise.resolve(getTileData(tile));
    }
    const url = typeof data === 'string' || Array.isArray(data) ? getURLFromTemplate(data, tile) : null;
    if (!url) {
      return Promise.reject(new Error('Invalid MVT URL template'));
    }
    const loadOptions = this.getLoadOptions();
    // Unwrap the table so every view gets the same local feature array.
    return Promise.resolve(
      fetch(url, {
        propName: 'data',
        layer: this,
        signal: tile.signal,
        loadOptions: {
          ...loadOptions,
          mimeType: 'application/x-protobuf',
          mvt: {
            ...loadOptions?.mvt,
            shape: 'geojson-table',
            coordinates: 'local',
            tileIndex: tile.index
          }
        }
      })
    ).then(data => (data?.shape === 'geojson-table' ? data.features : data));
  }

  /** Highlight matching feature IDs across every tile of this consumer. */
  getSubLayerPropsByTile(
    tile: Tile2D<any[]>,
    layer?: Layer
  ) {
    const {uniqueIdProperty, highlightedFeatureId} = this.props;
    const state = this.state;
    const explicit = highlightedFeatureId !== null && highlightedFeatureId !== undefined;
    const featureId = explicit ? highlightedFeatureId : state.hoveredFeatureId;
    /** The tile of a feature, in a layer for the circles of all tiles, which highlights one feature. */
    const {getRowTile} = (layer?.props ?? {}) as {getRowTile?: ((index: number) => unknown) | null};
    // The content of a tile that the tile worker decoded is a `TileFeatures`, not an array.
    const getData = (): any[] =>
      Array.isArray(layer?.props.data) ? layer.props.data : getAllTileFeatures(tile.content) || [];
    const highlightedObjectIndex =
      featureId === null || featureId === undefined
        ? -1
        : getData().findIndex(
            (feature, index) =>
              (uniqueIdProperty ? feature.properties?.[uniqueIdProperty] : feature.id) ===
                featureId &&
              (explicit ||
                (feature.properties?.layerName === state.hoveredFeatureLayerName &&
                  (!getRowTile || getRowTile(index) === state.hoveredTile)))
          );
    return {
      clipBounds: CLIP_BOUNDS,
      tileCovers: this.getTileCovers(),
      highlightedObjectIndex,
      highlightColor: state.highlightColor || this.props.highlightColor
    };
  }

  private getTileCovers(): TileCovers {
    const {state} = this;
    return (state.tileCovers ??= new TileCovers(viewId => {
      const views = state.tilesetViews;
      // The views of some passes, such as those of shadows, have ids of their own.
      const view = views?.get(viewId) ?? (views?.size === 1 ? [...views.values()][0] : null);
      return view?.visibleTiles;
    }));
  }

  /** Keep per-consumer highlight state rather than changing shared tile content. */
  protected _updateAutoHighlight(info: PickingInfo): void {
    const feature = info.object;
    const {uniqueIdProperty} = this.props;
    const highlightColor =
      typeof this.props.highlightColor === 'function'
        ? this.props.highlightColor(info)
        : this.props.highlightColor;
    this.setState({
      hoveredFeatureId: feature
        ? uniqueIdProperty
          ? feature.properties?.[uniqueIdProperty]
          : feature.id
        : null,
      hoveredFeatureLayerName: feature?.properties?.layerName,
      hoveredTile: (info as {sourceTile?: VectorTile}).sourceTile,
      highlightColor
    });
  }

  /**
   * A label carries its feature tile on the pick instead of the sublayer.
   */
  getPickingInfo(params: any): any {
    const owner = getPathOwner(params.sourceLayer, params.info.index);
    if (owner) {
      params.info.index = owner.index;
      params.info.object = owner.object;
      params = {...params, sourceLayer: owner.layer};
    }
    const {sourceLayer} = params;
    // The index of the picked feature in the sublayer's data.
    const index: number = params.info.index;
    let info: any;
    let coordinateSystem = sourceLayer?.props.coordinateSystem;
    if (sourceLayer && !sourceLayer.props.tile) {
      coordinateSystem = isGeographicViewport(this.context.viewport)
        ? 'lnglat'
        : 'cartesian';
      info = super.getPickingInfo({
        ...params,
        sourceLayer: {props: {tile: params.info.tile, coordinateSystem}}
      });
      info.sourceTileSubLayer = sourceLayer;
    } else {
      info = super.getPickingInfo(params);
    }
    if (info.object && info.sourceTile) {
      // The object has the geometry of the tile, without the vertices and the cuts of a view. The picked
      // sublayer can still belong to the previous view.
      const {index: tileIndex, content} = info.sourceTile;
      const picked = getSharpFeature(getCircleFeature(info.object));
      const feature =
        coordinateSystem === 'cartesian' ? picked : getSourceFeature(getAllTileFeatures(content), picked);
      if (feature) {
        info.object = getTileFeaturesInLngLat([feature], tileIndex, null)[0];
      }
    }
    const styleLayerId = getPickedStyleLayerId(sourceLayer?.props, index);
    if (info.object && styleLayerId !== undefined) {
      const {styleSourceId, styleSource} = this.props as {
        styleSourceId?: string;
        styleSource?: BasemapSource;
      };
      info.basemapFeature = getPickedFeature(
        info.object,
        styleSourceId ?? '',
        styleSource,
        styleLayerId
      );
    }
    return info;
  }

  /**
   * A hidden tile that has no sublayers yet gets them when it is shown. A tile's new sublayers can
   * keep those it last rendered (see `getTileGeoJsonLayer`).
   */
  renderSubLayers(props: Parameters<Tile2DLayer<any[]>['renderSubLayers']>[0]) {
    if (!this.isTileShown(props.tile)) {
      this.state.staleTiles?.add(props.tile.id);
      return [];
    }
    this.state.zoomPaintContext ||= new ZoomPaintContext();
    const {zoomPaintContext} = this.state;
    zoomPaintContext.setStyle((this.props as {paintStyle?: unknown}).paintStyle);
    // The tile's label features, recorded as `renderSubLayers` filters them.
    const labelFeatures = new Map<number, any[]>();
    this.state.tileLabelFeatures ||= new Map();
    this.state.tileLabelFeatures.set(props.tile.id, labelFeatures);
    (props as any)[TILE_LABEL_FEATURES] = labelFeatures;
    // The tile's heatmap points, recorded as `renderSubLayers` filters them.
    const heatmapPoints = new Map<number, HeatmapPoint[]>();
    this.state.tileHeatmapPoints ||= new Map();
    this.state.tileHeatmapPoints.set(props.tile.id, heatmapPoints);
    (props as any)[TILE_HEATMAP_POINTS] = heatmapPoints;
    const previous = this.state.keptTileLayers?.get(props.tile.id);
    const style = (this.props as {paintStyle?: unknown}).paintStyle;
    const cached = this.state.tileMapFills?.get(props.tile.id);
    const previousFills = cached && cached.style === style ? [...cached.active, ...cached.hidden] : [];
    const mapFills: StyledGeoJsonLayer[] | undefined = this.state.tileMapFills ? [] : undefined;
    const styledProps = {
      ...props,
      [ZOOM_PAINT_CONTEXT]: zoomPaintContext,
      mapFills,
      [WEBGPU_DEVICE]: this.context.device?.type === 'webgpu',
      [PREVIOUS_TILE_LAYERS]: previous
        ? new Map([...previous, ...previousFills].map((layer: Layer) => [layer.id, layer]))
        : undefined,
      [AUTO_HIGHLIGHT]: Boolean(this.props.autoHighlight)
    } as typeof props;
    if (isProjectedViewport(this.context.viewport)) {
      return this.keepSortedCircles(props.tile, this.renderProjectedSubLayers(styledProps));
    }
    // A tile without content draws nothing, but it still records its map fills below.
    const layers = this.keepSortedCircles(
      props.tile,
      props.data ? this.renderTileSubLayers(styledProps) : null
    );
    if (mapFills) {
      // A parent tile can be drawn briefly at the next style zoom while its children load.
      // Retain its old fill ranges without drawing them, until reuse, style change or eviction.
      const active = new Set(mapFills.map(layer => layer.id));
      this.state.tileMapFills!.set(props.tile.id, {
        style,
        active: mapFills,
        hidden: previousFills.filter(layer => !active.has(layer.id))
      });
    }
    return layers;
  }

  /**
   * The content of a tile, as its sublayers draw it: tile-local geometry on a map, longitude/latitude
   * positions on a globe and in a projected view. On a map, the content of a tile that the tile
   * worker decoded (a `TileFeatures`) stays as it is. The other views draw all features of the tile.
   */
  private getSubLayerData(content: any, index: Tile2D['index']): any[] {
    const {viewport} = this.context;
    const isGlobe = isGlobeViewport(viewport);
    return isGlobe || isProjectedViewport(viewport)
      ? getTileFeaturesInLngLat(
          getAllTileFeatures(content) || [],
          index,
          isGlobe ? 'globe' : 'projected'
        )
      : content;
  }

  /** The sublayers of a tile on a map or on a globe. */
  private renderTileSubLayers(props: Parameters<Tile2DLayer<any[]>['renderSubLayers']>[0]) {
    const {x, y, z} = props.tile.index;
    const scale = MERCATOR_WORLD_SIZE / 2 ** z;
    const globe = isGlobeViewport(this.context.viewport);
    return super.renderSubLayers({
      ...props,
      autoHighlight: false,
      data: this.getSubLayerData(props.data, props.tile.index),
      modelMatrix: globe ? new Matrix4() : new Matrix4().scale([scale, -scale, 1]),
      coordinateOrigin: globe ? [0, 0, 0] : [scale * x, MERCATOR_WORLD_SIZE - scale * y, 0],
      coordinateSystem: globe ? 'lnglat' : 'cartesian',
      // On a globe, the sublayers of lines and fills cut the tile (see `createGeometrySubLayer`).
      ...(globe
        ? {globeTile: [x, y, z], hasTileBuffer: this.hasSourceTileBuffer()}
        : {extensions: [...(props.extensions || []), TILE_CLIP_EXTENSION]})
    });
  }

  /**
   * Whether the tiles of a GeoJSON source have a buffer. The features of a vector tile show it (see
   * `hasTileBuffer`).
   */
  private hasSourceTileBuffer(): boolean | undefined {
    const {styleSource} = this.props as {styleSource?: BasemapSource};
    return styleSource?.type === 'geojson' ? getGeoJsonVtOptions(styleSource).buffer! > 0 : undefined;
  }

  /** Projected views need extra vertices along long lines and rings. */
  private renderProjectedSubLayers(props: Parameters<Tile2DLayer<any[]>['renderSubLayers']>[0]) {
    if (!props.data) return [];
    return super.renderSubLayers({
      ...props,
      autoHighlight: false,
      data: this.getSubLayerData(props.data, props.tile.index),
      modelMatrix: new Matrix4(),
      coordinateOrigin: [0, 0, 0],
      coordinateSystem: 'lnglat',
      // The sublayers of lines, fills and extrusions cut the tile.
      ...{projectedTile: props.tile, hasTileBuffer: this.hasSourceTileBuffer()}
    }) ?? [];
  }

  /** Tile traversal that also selects tiles in a projected view (see `basemapTilesetAdapter`). */
  _getTilesetOptions(): ReturnType<Tile2DLayer<any[]>['_getTilesetOptions']> {
    return {...super._getTilesetOptions(), adapter: getBasemapTilesetAdapter()};
  }

  _onTileLoad(tile: Tile2D<any[]>): void {
    this.forgetTile(tile);
    super._onTileLoad(tile);
  }

  _onTileError(error: Error, tile: Tile2D<any[]>): void {
    this.forgetTile(tile);
    super._onTileError(error, tile);
  }

  _onTileUnload(tile: Tile2D<any[]>): void {
    this.state.keptTiles?.delete(tile.id);
    this.forgetTile(tile);
    super._onTileUnload(tile);
  }

  /**
   * A cache can replace a tile between renders without an unload event.
   * Keep the previous identities to detect that case.
   */
  private forgetRemovedTiles(tiles: readonly VectorTile[]): void {
    const live = new Map(tiles.map(tile => [tile.id, tile]));
    this.state.keptTiles?.forEach((tile, id) => {
      if (live.get(id) !== tile) {
        this.forgetTile(tile);
        this.state.tileLayers.delete(id);
      }
    });
    this.state.keptTiles = live;
  }

  /** Drops a tile's kept sublayers, when its content is replaced or evicted. */
  private forgetTile(tile: VectorTile): void {
    this.state.keptTileLayers?.delete(tile.id);
    this.state.staleTiles?.delete(tile.id);
    this.state.tileLabelFeatures?.delete(tile.id);
    this.state.tileHeatmapPoints?.delete(tile.id);
    this.state.tileSortedCircles?.delete(tile.id);
    this.state.tileMapFills?.delete(tile.id);
  }

  /** Releases the shared tileset and the textures of `ZoomPaintExtension`. */
  finalizeState(): void {
    super.finalizeState();
    this.releaseSourceTileset();
    this.state.zoomPaintContext?.destroy();
  }

  private releaseSourceTileset(): void {
    const owner = this.state.sourceTilesetOwner;
    if (owner) {
      owner.consumers.delete(this.state);
      if (!owner.consumers.size) owner.tileset.finalize();
      this.state.sourceTilesetOwner = undefined;
    }
  }

  /** With deck.gl lights, the labels and heatmaps do not cast deck.gl shadows. */
  getSubLayerProps(sublayerProps?: any): any {
    const props = super.getSubLayerProps(sublayerProps);
    return (this.props as any).extrusionLighting === 'deck' ? {...props, shadowEnabled: false} : props;
  }

  static layerName = 'StyledMVTLayer';
  static defaultProps = {
    /** The zoom that `renderSubLayers` reads. deck.gl does not compare this function. */
    getStepZoom: {type: 'function', value: null, optional: true},
    ...GeoJsonLayer.defaultProps,
    ...Tile2DLayer.defaultProps,
    loaders: [VectorTileLoader],
    fetch: DEFAULT_MVT_FETCH,
    uniqueIdProperty: '',
    highlightedFeatureId: null,
    // A new function at each update, as `renderSubLayers`: compared, it would regenerate every tile.
    renderLabelLayers: {type: 'function', optional: true, value: null, compare: false},
    renderHeatmapLayers: {type: 'function', optional: true, value: null, compare: false},
    // A new object at each update: the tiles regenerate when the style changes.
    layerOpacities: {type: 'object', optional: true, value: null, ignore: true}
  } as any;
}

/** The height of a longitude/latitude position in the projection of a projected view. */
function projectHeight(viewport: any, position: number[]): number {
  const converter = viewport.crs.converter.WGS84;
  return converter.from(converter.normalize(position))[2] ?? 0;
}

/** The polygon of a fill sublayer row: its rings, limited by `getFillRings`. */
const getFillPolygon = (feature: any) => getFillRings(feature.geometry.coordinates);

/**
 * Draws a path sublayer (`lines` or `polygonsOutline` of `GeoJsonLayer`'s sublayer props) from the
 * projected worker's positions in `projection`, in the view's projection, where it has them for
 * every row (see `getPathPositionData`); else from the rows, which deck.gl converts on the CPU,
 * after `editRows`, which also gets the rows that the sublayer draws now. The worker's positions
 * are never far from each other (see `MAX_STEP`).
 */
function updatePathPositions(
  paths: any,
  rows: any[] | undefined,
  projection: string | undefined,
  editRows: (rows: any[], previousRows?: any[]) => any[]
): void {
  const data = rows && projection ? getPathPositionData(rows, projection) : null;
  const pathRows = data ?? (rows && editRows(rows, Array.isArray(paths.data) ? paths.data : undefined));
  if (data) {
    paths.coordinateSystem = projection;
  } else if (pathRows && paths.data !== pathRows) {
    delete paths.coordinateSystem;
  } else {
    return;
  }
  paths.data = pathRows;
  // The binary data replaces all rows.
  delete paths._dataDiff;
}

/**
 * A `GeoJsonLayer` that creates only the sublayers its style layer type draws. Fill, line and
 * fill-extrusion layers draw no points; a line layer draws polygons as their outlines only; and
 * `drawsLineStrings: false` leaves out line strings, which a fill without an outline would draw
 * zero pixels wide. Every sublayer left out would otherwise be updated and drawn at every frame.
 */
class StyledGeoJsonLayer extends GeoJsonLayer<any, ZoomPaintExtensionProps & GlobeTileClipExtensionProps & {
  drawsLineStrings?: boolean;
  /** Whether a fill layer draws, whose outlines are those of the rings that it fills. */
  isFill?: boolean;
  mapFill?: boolean;
  /** Keep the tile and its implicit outline together for picking only. */
  mapFillPickOnly?: boolean;
  styleLayerIds?: string[];
  styleLayerIndex?: number;
  /** The arcs that replace the corners of the polygons. The features keep their corners. */
  fillExtrusionCornerRounding?: CornerRounding | null;
  shadowEnabled?: boolean;
  /** The edges of the tile, for extrusions that nothing cuts there (see `extrusion-tile-edges.ts`). */
  tileBox?: TileBox;
  /** Whether to check the paint at draw and pick time before rendering retained geometry. */
  deferredZoomPaint?: boolean;
  /** The size of a pixel in the paths that get vertices near their corners: `CornerOptions`. */
  linePixelSize?: number;
  /** How far the line of a feature reaches from its path: `CornerOptions`. */
  getLineReach?: number | ((feature: any) => number);
  /** The offset of the line of a feature, at the integer zoom: `CornerOptions`. */
  getLineCornerOffset?: number | ((feature: any) => number);
  /** Whether the fill has an opacity of 0 (see `isInvisibleFill`): the screen shows only its highlight. */
  isInvisible?: boolean;
}> {
  static layerName = 'StyledGeoJsonLayer';

  get isLoaded(): boolean {
    const draw = getPathDraw(this);
    if (draw) {
      return draw.isLoaded;
    }
    // A detached layer has no deck.gl state. Its drawing layer is in the tree.
    const detached = detachedGeometryLayers.get(this);
    return detached ? detached.every(layer => layer.isLoaded) : super.isLoaded;
  }

  /** The drawing layers, also when they are in the tree in place of this layer. */
  getSubLayers(): Layer[] {
    return detachedGeometryLayers.get(this) ?? super.getSubLayers();
  }

  // The declaration build cannot write the inferred type (TS7056), so give it explicitly.
  static defaultProps: typeof GeoJsonLayer.defaultProps & {drawsLineStrings: boolean} = {
    ...GeoJsonLayer.defaultProps,
    drawsLineStrings: true
  };

  protected getSubLayerClass<T extends Layer>(id: string, defaultClass: _ConstructorOf<T>): _ConstructorOf<T>;
  protected getSubLayerClass(id: string, defaultClass: _ConstructorOf<Layer>) {
    const type = super.getSubLayerClass(id, defaultClass);
    if (type === PathLayer) {
      return DrapedPathLayer;
    }
    if (type === SolidPolygonLayer) {
      return DrapedPolygonLayer;
    }
    return type;
  }

  /**
   * Gives the outline of a fill another id than a line. A style edit can change the type of a style
   * layer, and deck.gl gives a layer the state of the layer that had its id, also of another class.
   */
  protected getSubLayerProps(sublayerProps?: any): any {
    const props = super.getSubLayerProps(sublayerProps);
    if (props.type === FillOutlineLayer) {
      // `GeoJsonLayer` finds the `featureType` of a pick from the start of the id.
      props.id = `${props.id}-outline`;
    }
    return props;
  }

  /**
   * `TileLayer` clones each tile sublayer to add the tile's own props. A sublayer kept from the
   * tile's previous sublayers has them already, and stays the same instance.
   */
  clone(newProps: Record<string, unknown>) {
    if (keptTileLayers.has(this)) {
      keptTileLayers.delete(this);
      const props = this.props as Record<string, unknown>;
      if (Object.keys(newProps).every(key => props[key] === newProps[key])) {
        return this;
      }
    }
    const layer = super.clone(newProps);
    const inputs = tileLayerInputs.get(this);
    if (inputs) {
      tileLayerInputs.set(layer, 'tile' in newProps ? inputs : {...inputs, ...newProps});
    }
    return layer;
  }

  /** Keeps the geometry resident while its layer-constant paint is invisible. */
  filterSubLayer(context: Parameters<GeoJsonLayer['filterSubLayer']>[0]): boolean {
    // The shared fill draws the screen pass. Only a pick needs its tile copies.
    if (this.props.mapFill && !context.isPicking &&
      (context.layer instanceof SolidPolygonLayer || this.props.mapFillPickOnly)) {
      return false;
    }
    if (this.props.isInvisible && context.renderPass === 'screen' && !context.isPicking &&
      !(this.props.highlightedObjectIndex! >= 0)) {
      return false;
    }
    const {deferredZoomPaint, zoomPaint, zoomPaintGeneration, zoomPaintBucket, filled, stroked} = this.props;
    return (
      (!deferredZoomPaint ||
        Boolean(zoomPaint?.isVisible(
          getZoomPaintZoom(getPassZoom(this.context, context), zoomPaintGeneration?.zoom),
          zoomPaintBucket ?? undefined,
          filled,
          stroked
        ))) &&
      super.filterSubLayer(context)
    );
  }

  /**
   * A fill draws and outlines at most `MAX_FILL_RINGS` rings of each polygon (see
   * `getFillRings`), also in a sublayer that draws only its outlines. The features and the picked
   * objects keep all rings, and a line layer outlines all of them.
   *
   * A flat fill whose polygons a worker has triangulated (see `triangulateTileFills`) draws the
   * worker's triangles, and deck.gl does not run earcut. In a projected view, the worker's
   * positions are in the view's projection, and deck.gl does not convert them on the CPU. The
   * same holds for the lines and outlines whose paths the projected worker has converted.
   */
  updateState(params: UpdateParameters<this>): void {
    super.updateState(params);
    const state = this.state as {
      binary?: boolean;
      layerProps?: any;
      isFill?: boolean;
      /** The polygons of the features, and the rows that the fill draws (see `getFillRowsToPoles`). */
      polygonRows?: any[];
      fillRows?: any[];
      outlineRows?: any[];
      fillProjection?: string | null;
      pathRows?: {lines?: any[]; polygonsOutline?: any[]};
      pathProjection?: string | null;
      linePixelSize?: number;
      lineReach?: number;
      lineCornerOffset?: number;
    };
    const {binary, layerProps} = state;
    if (binary || !layerProps?.polygons) {
      return;
    }
    const dataChanged = Boolean(params.changeFlags.dataChanged);
    const {extruded, tileBox} = this.props;
    if (dataChanged && extruded && tileBox) {
      const {polygons} = layerProps;
      polygons.data = getExtrusionRowsInTile(polygons.data, tileBox);
      polygons.tileBox = tileBox;
      // The rows of a partial update can have other numbers here and in the last data: update all of them.
      delete polygons._dataDiff;
    }
    if (dataChanged) {
      layerProps.polygons.getPolygon = this.getPolygonAccessor();
      state.polygonRows = layerProps.polygons.data;
      state.outlineRows = layerProps.polygonsOutline?.data;
      state.pathRows = {lines: layerProps.lines?.data};
    }
    // A style edit can change a fill into a line of the same features.
    const {isFill, globeTile} = this.props;
    const outlineChanged = dataChanged || isFill !== state.isFill;
    if (outlineChanged) {
      const {polygonRows, outlineRows, pathRows} = state;
      state.isFill = isFill;
      pathRows!.polygonsOutline =
        isFill && outlineRows ? getFillOutlineRows(outlineRows, polygonRows!) : outlineRows;
      // Also for a fill that draws only its outlines: a new zoom can give it a color, with the same data.
      const fillRows =
        isFill && globeTile ? getFillRowsToPoles(polygonRows!, globeTile) : polygonRows;
      if (fillRows !== (dataChanged ? polygonRows : state.fillRows)) {
        layerProps.polygons.data = fillRows;
        // The rows of a partial update no longer match: update all of them.
        delete layerProps.polygons._dataDiff;
      }
      state.fillRows = fillRows;
    }
    // A projected view of another projection draws the same rows from other positions.
    const projection = this.getWorkerTrianglesProjection();
    if (this.props.mapFill && !this.isPickedWithOutline()) {
      // Another layer draws the fill. This one gets the triangles when it needs them for picking.
      state.fillProjection = undefined;
    } else if (dataChanged || projection !== state.fillProjection) {
      state.fillProjection = projection;
      this.updateFillTriangles(layerProps.polygons, state.fillRows, projection);
    }
    const pathProjection = this.getWorkerPathsProjection();
    const {linePixelSize = 0, getLineReach = 0, getLineCornerOffset = 0, coordinateSystem} = this.props;
    // The accessors of a style are new functions at each update. Their trigger tells a change.
    const [lineReach, lineCornerOffset] = [getLineReach, getLineCornerOffset].map(value =>
      typeof value === 'function' ? undefined : value
    );
    const {updateTriggersChanged} = params.changeFlags;
    if (
      outlineChanged ||
      pathProjection !== state.pathProjection ||
      linePixelSize !== state.linePixelSize ||
      lineReach !== state.lineReach ||
      lineCornerOffset !== state.lineCornerOffset ||
      (updateTriggersChanged && (updateTriggersChanged.all || updateTriggersChanged.getLineReach))
    ) {
      state.pathProjection = pathProjection;
      state.linePixelSize = linePixelSize;
      state.lineReach = lineReach;
      state.lineCornerOffset = lineCornerOffset;
      const corners = {
        pixelSize: linePixelSize,
        isGeographic: coordinateSystem === 'lnglat',
        getReach: getLineReach,
        getOffset: getLineCornerOffset
      };
      for (const key of ['lines', 'polygonsOutline'] as const) {
        if (layerProps[key]) {
          updatePathPositions(layerProps[key], state.pathRows?.[key], pathProjection, (rows, previous) =>
            addCornerVertices(rows, corners, previous)
          );
        }
      }
    }
  }

  /** The accessor of the polygon that the layer draws for a row. */
  private getPolygonAccessor(): (feature: any, info: {index: number}) => number[][][] {
    const {fillExtrusionCornerRounding} = this.props;
    if (!fillExtrusionCornerRounding) {
      return getFillPolygon;
    }
    const rounding = {
      ...fillExtrusionCornerRounding,
      isProjected: isProjectedViewport(this.context.viewport)
    };
    // For the buildings of this sublayer. A pattern has one sublayer for each sprite.
    let budget = createVertexBudget();
    return (feature, {index}) => {
      // deck.gl reads the rows in order, and all of them again for another projection.
      if (index === 0) {
        budget = createVertexBudget();
      }
      return roundPolygonCorners(getFillPolygon(feature), rounding, budget);
    };
  }

  /** Draws the fill from the worker's triangles for `projection`, where it has them, else the rows. */
  private updateFillTriangles(
    polygons: any,
    rows: any[] | undefined,
    projection: string | null | undefined
  ): void {
    let data: any[] | null = null;
    polygons.getPolygon = this.getPolygonAccessor();
    if (rows && projection && this.props.extruded) {
      const {viewport} = this.context;
      const extrusion = getExtrusionPolygonData(rows, projection, position =>
        projectHeight(viewport, position)
      );
      if (extrusion) {
        data = extrusion.data;
        polygons.getPolygon = extrusion.getPolygon;
      }
    } else if (rows && projection !== undefined) {
      data = getFillPolygonData(rows, projection);
    }
    if (data) {
      polygons.data = data;
      polygons._normalize = false;
      if (projection) {
        polygons.coordinateSystem = projection;
      } else {
        delete polygons.coordinateSystem;
      }
    } else if (rows && polygons.data !== rows) {
      polygons.data = rows;
      delete polygons._normalize;
      delete polygons.coordinateSystem;
    } else {
      return;
    }
    // The binary data replaces all rows.
    delete polygons._dataDiff;
  }

  /**
   * Where the fill can draw the worker's triangles: `null` for a flat fill of tile-local
   * positions, which a map view draws without converting them on the CPU; the signature of the
   * projection of a projected view, for a fill or an extrusion of longitude/latitude positions;
   * else `undefined`. A globe, an extrusion in a map view or with rounded corners, and a projected
   * view on WebGPU draw the fill from deck.gl's triangles.
   */
  private getWorkerTrianglesProjection(): string | null | undefined {
    const {filled, extruded, coordinateSystem, fillExtrusionCornerRounding} = this.props;
    if (!filled || fillExtrusionCornerRounding) {
      return undefined;
    }
    if (coordinateSystem === 'cartesian') {
      return extruded ? undefined : null;
    }
    if (coordinateSystem === 'lnglat' && this.context.device?.type !== 'webgpu') {
      return getFillProjection(this.context.viewport)?.crs;
    }
    return undefined;
  }

  /**
   * The signature of the projection of a projected view, in which the lines and outlines of
   * longitude/latitude positions can draw the projected worker's positions; else `undefined`. A
   * map view draws tile-local positions without a conversion on the CPU. A globe, an extrusion and
   * WebGPU draw the paths from deck.gl's conversion.
   */
  private getWorkerPathsProjection(): string | undefined {
    const {extruded, coordinateSystem} = this.props;
    if (extruded || coordinateSystem !== 'lnglat' || this.context.device?.type === 'webgpu') {
      return undefined;
    }
    return getFillProjection(this.context.viewport)?.crs;
  }

  /** Whether a fill that another layer draws (`mapFill`) is still in this layer, for picking. */
  private isPickedWithOutline(): boolean {
    return Boolean(this.props.pickable && this.props.stroked);
  }

  protected shouldRenderSubLayer(subLayerId: string, data: any): boolean {
    if (
      subLayerId.startsWith('points-') ||
      (subLayerId === 'polygons-fill' && (!this.props.filled || (this.props.mapFill && !this.isPickedWithOutline()))) ||
      (subLayerId === 'polygons-stroke' && !this.props.stroked) ||
      (subLayerId === 'linestrings' && !this.props.drawsLineStrings)
    ) {
      return false;
    }
    return super.shouldRenderSubLayer(subLayerId, data);
  }
}

/**
 * The drawing layer of each `StyledGeoJsonLayer` that is not in the deck.gl tree (see
 * `StyledMVTLayer.detachGeometryLayers`). Only a layer with exactly one drawing layer is detached.
 */
const detachedGeometryLayers = new WeakMap<StyledGeoJsonLayer, Layer[]>();
/** The drawing layers of a detached layer that a new layer of the same id has replaced. */
const NO_LAYERS: Layer[] = [];
/** The detached `StyledGeoJsonLayer` that made each drawing layer in this map. */
const detachedGeometryParents = new WeakMap<Layer, StyledGeoJsonLayer>();
/** The `StyledGeoJsonLayer` instances with more than one drawing layer, or none. */
const attachedGeometryLayers = new WeakSet<StyledGeoJsonLayer>();
/** Whether `StyledMVTLayer` detaches one-child geometry layers (see `setGeometryLayerDetach`). */
let detachesGeometryLayers = true;

/**
 * Internal, for tests and measurements: keep every `StyledGeoJsonLayer` in the deck.gl tree, as
 * before the drawing layers were detached. Set it before the layers are created.
 */
export function setGeometryLayerDetach(enabled: boolean): void {
  detachesGeometryLayers = enabled;
}

/**
 * deck.gl keeps an async prop that is given as a URL, a Promise or an async iterable here, until
 * the internal state of a layer in the tree loads it (see `createProps` in `@deck.gl/core`). Until
 * then, the prop reads as its default value.
 */
const ASYNC_ORIGINAL_PROPS = Symbol.for('asyncPropOriginal');

/** deck.gl keeps an async prop that is given as another value here. */
const ASYNC_RESOLVED_PROPS = Symbol.for('asyncPropResolved');

/**
 * Whether `layer` must stay in the tree:
 * - deck.gl resolves some props in the internal state that only a layer in the tree has: an async
 *   prop given as a URL, a Promise or an async iterable (data, or the sprite URL of a line
 *   pattern), and the image of an extension (a line pattern or gradient), which the internal state
 *   makes into a texture for the drawing layers.
 * - A layer draped on terrain picks fewer pixels of its lines without its parent in the tree (see
 *   the terrain picking test in `style-terrain.browser.spec.ts`).
 */
function shouldKeepParent(layer: StyledGeoJsonLayer): boolean {
  const props = layer.props as Record<string | symbol, unknown>;
  const originals = props[ASYNC_ORIGINAL_PROPS] as Record<string, unknown> | undefined;
  if (originals && Object.keys(originals).length > 0) {
    return true;
  }
  for (const extension of layer.props.extensions) {
    if (isTerrainExtension(extension)) {
      return true;
    }
    const defaults = (extension.constructor as {defaultProps?: Record<string, any>}).defaultProps;
    for (const name in defaults) {
      if (defaults[name]?.async && defaults[name].type === 'image' && props[name]) {
        return true;
      }
    }
  }
  return false;
}

/** deck.gl's data comparison for a matched layer (see `diffDataProps` in `@deck.gl/core`). */
function getDataChange(
  props: StyledGeoJsonLayer['props'],
  oldProps: StyledGeoJsonLayer['props']
): UpdateParameters<StyledGeoJsonLayer>['changeFlags']['dataChanged'] {
  const {dataComparator, _dataDiff} = props;
  const changed = dataComparator
    ? !dataComparator(props.data, oldProps.data)
    : props.data !== oldProps.data;
  if (!changed) {
    return false;
  }
  return (_dataDiff?.(props.data, oldProps.data) as {startRow: number; endRow?: number}[]) ||
    'A new data container was supplied';
}

/**
 * `renderDetachedGeometryLayers`, or no layers if it throws. Then `layer` stays in the tree, where
 * deck.gl catches the same error for this layer only and reports it with this layer, as before.
 * An error outside the tree would stop the update of the whole tile layer.
 */
function tryRenderDetachedGeometryLayers(
  layer: StyledGeoJsonLayer,
  owner: Layer,
  previous: StyledGeoJsonLayer | undefined
): Layer[] {
  try {
    return renderDetachedGeometryLayers(layer, owner, previous);
  } catch {
    return [];
  }
}

/**
 * The drawing layers of `layer`, made outside the deck.gl tree with the same `GeoJsonLayer`
 * methods that deck.gl calls: `initializeState`, or the state of `previous`, the last layer of
 * the same id, then `updateState` and `renderLayers`. The drawing layers get the same props,
 * extensions, accessors, update triggers and data as in the tree. A composite layer has no
 * attributes or models, so its extensions have no state to keep.
 */
function renderDetachedGeometryLayers(
  layer: StyledGeoJsonLayer,
  owner: Layer,
  previous: StyledGeoJsonLayer | undefined
): Layer[] {
  layer.context = owner.context;
  // `usesNormalizedColors` and the picking chain read the parent.
  layer.parent = owner;
  let oldProps: StyledGeoJsonLayer['props'];
  let dataChanged: UpdateParameters<StyledGeoJsonLayer>['changeFlags']['dataChanged'];
  if (previous && previous !== layer) {
    layer.state = previous.state;
    oldProps = previous.props;
    dataChanged = getDataChange(layer.props, oldProps);
  } else {
    layer.initializeState();
    oldProps = {} as StyledGeoJsonLayer['props'];
    dataChanged = 'init';
  }
  layer.updateState({
    props: layer.props,
    oldProps,
    context: owner.context,
    changeFlags: {
      dataChanged,
      propsChanged: 'detached',
      updateTriggersChanged: false,
      viewportChanged: false,
      projectionChanged: false,
      stateChanged: false,
      extensionsChanged: false,
      propsOrDataChanged: true,
      somethingChanged: true
    }
  });
  const rendered = [layer.renderLayers()].flat(Infinity as 1) as (Layer | null | false)[];
  const layers = rendered.filter((sublayer): sublayer is Layer => Boolean(sublayer));
  for (const sublayer of layers) {
    sublayer.parent = layer;
  }
  return layers;
}

/**
 * The drawing layer of a detached `StyledGeoJsonLayer`, with the draw index that it had in the
 * tree. deck.gl gives each drawn layer an index (see `layerIndexResolver` in `@deck.gl/core`),
 * which sets the default depth bias that a globe and an inserted layer use. A drawn composite
 * layer takes an index too, and its first sublayer takes the next one. Outside the tree, the
 * parent takes its index without being drawn: `_offset` gives the drawing layer the next index,
 * as before. A parent with its own `_offset` gave its first sublayer its own index.
 */
function getDetachedDrawingLayer(parent: StyledGeoJsonLayer, layer: Layer): Layer {
  if ((layer.props as {_offset?: number})._offset !== undefined) {
    return layer;
  }
  const offset = Number.isFinite((parent.props as {_offset?: number})._offset) ? 0 : 1;
  const drawing = layer.clone({_offset: offset} as Partial<Layer['props']>);
  drawing.parent = parent;
  return drawing;
}

/** The prop that hands a tile's previous sublayers, by id, to `renderSubLayers`. */
const PREVIOUS_TILE_LAYERS = 'previousTileLayers';
/** The props each tile sublayer was created with, for `getTileGeoJsonLayer`. */
const tileLayerInputs = new WeakMap<object, Record<string, unknown>>();
/** Previous tile sublayers that `getTileGeoJsonLayer` has just kept, until `TileLayer` adds them. */
const keptTileLayers = new WeakSet<object>();


/**
 * Whether two prop values are the same to deck.gl: equal, or arrays and plain objects of the
 * same values, or objects that `equals` each other (deck.gl's layer extensions and matrices).
 */
function isSameValue(a: any, b: any, depth = 3): boolean {
  if (a === b) {
    return true;
  }
  if (depth === 0 || !a || !b || typeof a !== 'object' || typeof b !== 'object') {
    return false;
  }
  if (Array.isArray(a) || ArrayBuffer.isView(a)) {
    if (!(Array.isArray(b) || ArrayBuffer.isView(b))) {
      return false;
    }
    const x = a as unknown as ArrayLike<unknown>;
    const y = b as unknown as ArrayLike<unknown>;
    if (x.length !== y.length) {
      return false;
    }
    for (let i = 0; i < x.length; i++) {
      if (!isSameValue(x[i], y[i], depth - 1)) {
        return false;
      }
    }
    return true;
  }
  if (Object.getPrototypeOf(a) !== Object.prototype) {
    return a.constructor === b.constructor && typeof a.equals === 'function' && a.equals(b);
  }
  // Functions in a nested object are not accessors: they must be the same.
  return Object.getPrototypeOf(b) === Object.prototype && isSameProps(a, b, depth - 1, false);
}

/**
 * Whether two sets of layer props are the same to deck.gl. Per-feature accessors (`get*`) that
 * are both functions count as the same, unless `accessors` is false: with the same data, deck.gl
 * reads them again only when their update trigger, compared with the other props, changes.
 */
export function isSameProps(
  a: Record<string, any>,
  b: Record<string, any>,
  depth = 3,
  accessors = true
): boolean {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) {
    return false;
  }
  for (const key of keys) {
    if (!(key in b)) {
      return false;
    }
    const x = a[key];
    const y = b[key];
    const isAccessor =
      accessors && key.startsWith('get') && typeof x === 'function' && typeof y === 'function';
    // deck.gl compares data by identity, and recomputes every accessor for new data.
    if (key === 'data' ? x !== y : !isAccessor && !isSameValue(x, y, depth)) {
      return false;
    }
  }
  return true;
}

/**
 * A fill, line or fill-extrusion sublayer of a tile. Tile sublayers regenerate at every style
 * zoom step, while many of them, a constant fill or a line whose width does not change between
 * the two steps, get the same props as before. Such a sublayer keeps the instance the tile last
 * rendered, which deck.gl then neither diffs nor updates; a new one would be created, cloned by
 * `TileLayer`, matched and diffed, only to change nothing.
 */
function getTileGeoJsonLayer(
  tileProps: any,
  props: Record<string, any>,
  zoomPaintGenerationZoom?: number
): StyledGeoJsonLayer {
  const previous = (tileProps[PREVIOUS_TILE_LAYERS] as Map<string, any> | undefined)?.get(props.id);
  const inputs = previous && tileLayerInputs.get(previous);
  if (inputs && isSameProps(props, inputs)) {
    const generation = previous.props.zoomPaintGeneration;
    if (
      generation &&
      zoomPaintGenerationZoom !== undefined &&
      generation.zoom !== zoomPaintGenerationZoom
    ) {
      // The drawing layers share this value, so reusing them still updates their fallback zoom.
      generation.zoom = zoomPaintGenerationZoom;
      redrawCovers(previous, tileProps.tile.index);
    }
    keptTileLayers.add(previous);
    return previous;
  }
  const layer = new StyledGeoJsonLayer(
    zoomPaintGenerationZoom === undefined
      ? props
      : {...props, zoomPaintGeneration: {zoom: zoomPaintGenerationZoom}}
  );
  tileLayerInputs.set(layer, props);
  return layer;
}

/** Whether a style accessor is a constant, fully transparent color. */
function isTransparent(color: StyleAccessor<number[]>): boolean {
  return typeof color.value !== 'function' && !(color.value[3] > 0);
}

/**
 * The depth test of a circle layer. The ground of a globe does not hide a circle: it rises in front of
 * one that faces the viewer. On a terrain, the circles are at its height, so its mountains hide the
 * circles behind them, also after an extrusion. There, the deck.gl depth bias draws them over an
 * inserted layer before them.
 */
function getCircleDepthTest(
  mode: BasemapMode,
  depthTest: DepthTest,
  isOnTerrain: boolean
): DepthTest {
  return isOnTerrain && (mode === 'globe' || depthTest === 'none') ? 'ordered' : depthTest;
}

function createStyledVectorSubLayer({
  idPrefix,
  sourceId,
  styleLayer,
  features,
  props,
  zoom,
  config,
  mode,
  depthTest,
  collisionPriorityRange,
  spriteAtlases,
  loadOptions,
  fontFamily,
  glyphs,
  labelPlacement,
  stableLineLabels,
  light,
  featureState,
  wrapped,
  lineMetrics,
  styleProps
}: {
  idPrefix: string;
  sourceId: string;
  styleLayer: BasemapStyleLayer;
  features: any[];
  props: any;
  zoom: number;
  config: BasemapLayerConfig;
  mode: BasemapMode;
  depthTest: DepthTest;
  collisionPriorityRange?: [number, number];
  spriteAtlases?: SpriteAtlas[] | null;
  loadOptions?: BasemapLoadOptions;
  fontFamily?: LabelFontFamily | null;
  /** The style's glyphs, which labels are drawn with (see `MVTLabelLayerProps.glyphs`). */
  glyphs?: GlyphStore | null;
  /** The label placement shared by the map's label layers (see `LabelPlacement`). */
  labelPlacement?: LabelPlacement | null;
  /** Keeps line labels in place past the source `maxzoom` (see `BasemapLayerProps`). */
  stableLineLabels?: boolean;
  /** The style's `light`, which shades `fill-extrusion` layers. */
  light?: FillExtrusionLight;
  /** The feature states the style layer's paint reads, if it reads any. */
  featureState?: FeatureStateLookup;
  wrapped: boolean;
  /** Whether the source is a GeoJSON source with `lineMetrics`, which `line-gradient` needs. */
  lineMetrics?: boolean;
  /** Extra props that will be applied to the created sublayer. */
  styleProps?: StyleLayerSubLayerProps;
}) {
  if (features.length === 0) {
    return null;
  }

  if (styleLayer.type === 'symbol') {
    const paint = getPaint(styleLayer, zoom);
    return createSymbolSubLayer({
      props,
      styleLayer,
      features,
      config,
      mode,
      zoom,
      opacity: 1,
      paint,
      collisionPriorityRange,
      spriteAtlases,
      loadOptions,
      fontFamily,
      glyphs,
      labelPlacement,
      stableLineLabels,
      featureState
    });
  }

  if (styleLayer.type === 'circle') {
    const isGlobe = mode === 'globe';
    const isGeographic = isGlobe || props.coordinateSystem === 'lnglat';
    const isOnTerrain = [props.extensions, styleProps?.extensions].some(hasTerrainExtension);
    // `TerrainVisibilityExtension` fades the circles behind the ground, without a depth test. The test
    // stays for the circles after a deck.gl layer of `insertLayers`, which can hide them.
    const fadesOnTerrain = depthTest !== 'ordered' && hasTerrainVisibility(props.extensions);
    const circleDepthTest = fadesOnTerrain ? 'none' : getCircleDepthTest(mode, depthTest, isOnTerrain);
    const baseProps = getSubLayerBaseProps(props);
    return createCircleSubLayer({
      baseProps: {
        ...baseProps,
        [STYLE_LAYER_IDS]: [styleLayer.id],
        ...(props.globeTile && {
          globeTile: props.globeTile,
          extensions: [...(baseProps.extensions || []), TILE_CLIP_EXTENSION]
        })
      },
      // A fill or a line has the plain id, and a style edit can change it into a circle.
      id: `${getStyleSubLayerId(props.id, styleLayer.id)}-circle`,
      styleLayer,
      isGlobe,
      // On a map, the clip of the tile keeps one copy of the circles in the buffers of the tiles.
      globeBounds: isGeographic ? props.tile?.bbox : undefined,
      wrapped,
      features,
      tileFeatures: props.data,
      zoom,
      featureState,
      styleProps,
      translate:
        styleLayer.paint?.['circle-translate'] === undefined
          ? null
          : getTranslateProps(styleLayer, zoom, 'circle'),
      // Without writing depth: a circle's quad, blur and antialiased edge included, would otherwise
      // cut holes in the circles drawn after it. Back-face culling hides the circles that lie on the
      // globe past its horizon. Billboards face the viewer, so ScatterplotLayer's shader hides those.
      depthTested: circleDepthTest === 'ordered',
      hiddenOnTerrainBy:
        isOnTerrain && !fadesOnTerrain ? (depthTest === 'shared' ? 'ground' : 'objects') : 'none',
      getParameters: isDepthTested =>
        getTileParameters(mode, isDepthTested && !fadesOnTerrain ? 'ordered' : circleDepthTest)
    });
  }

  if (styleLayer.type === 'fill-extrusion') {
    return createExtrusionSubLayers({
      props,
      mode,
      depthTest,
      styleLayer,
      features,
      zoom,
      light,
      featureState,
      spriteAtlases
    });
  }

  if (styleLayer.type === 'line') {
    return createLineSubLayers({
      props,
      styleLayer,
      features,
      mode,
      zoom,
      depthTest,
      featureState,
      lineMetrics,
      spriteAtlases
    });
  }

  if (styleLayer.type === 'fill' && styleLayer.paint?.['fill-pattern'] !== undefined) {
    const groups = getFillPatternGroups(features, styleLayer, zoom, spriteAtlases);
    if (groups.length > 0) {
      // A sublayer per run of consecutive fills whose images are in one sprite atlas, so that the
      // runs keep the fills' order (`fill-sort-key`) across atlases.
      const runs = getPatternRuns(features, groups);
      const styles = runs.map(run =>
        getGeometryStyle({
          styleLayer,
          features: run.features,
          zoom,
          depthTest,
          pattern: run.group,
          patternTint: props[CAN_USE_PATTERN_TINT] ? getFillPatternTint(styleLayer, run.group.sdf) : null,
          featureState
        })
      );
      // deck.gl keeps a sublayer while its id stays the same, and initializes the attributes of an
      // extension only on a new one. So the id names the run, and what draws its outline: an edit
      // that adds or removes `fill-pattern` or `fill-outline-color` makes new sublayers.
      const createSubLayer = (style: GeometryStyle, idSuffix: string) =>
        createGeometrySubLayer({props, styles: [style], mode, idSuffix});
      // Features whose image is missing draw no fill, but keep an outline in `fill-outline-color`, as
      // in MapLibre.
      const outlined = hasOutlineColor(styleLayer);
      const unpatterned = outlined ? getFeaturesWithoutPattern(features, groups) : [];
      if (runs.length === 1 && unpatterned.length === 0) {
        return createSubLayer(styles[0], `-pattern-${runs[0].key}${outlined ? '-outline-color' : ''}`);
      }
      // MapLibre GL JS draws all fills of a layer, then all of its outlines (`drawFillAndOutline`).
      // A sublayer draws its fills before its outlines; with more than one sublayer, the runs draw
      // their fills only. The outlines follow: in `fill-outline-color`, one sublayer draws those of
      // all features in their order; without it, a sublayer per run draws them with its images.
      const fills = runs.map(({key}, index) =>
        createSubLayer({...styles[index], drawsLines: false}, `-pattern-${key}`)
      );
      const outlines = outlined
        ? // Without a pattern, the style draws no fill, only the outline.
          [
            createSubLayer(
              getGeometryStyle({styleLayer, features, zoom, depthTest, featureState}),
              '-outline'
            )
          ]
        : runs.map(({key}, index) =>
            createSubLayer({...styles[index], drawsFill: false}, `-pattern-${key}-outline`)
          );
      return [...fills, ...outlines];
    }
  }

  return createGeometrySubLayer({
    props,
    styles: [getGeometryStyle({styleLayer, features, zoom, depthTest, featureState})],
    mode
  });
}

function createVectorLayerGroup({
  idPrefix,
  id,
  sourceId,
  source,
  tileset,
  styleLayers,
  zoom,
  config,
  loadOptions,
  mode,
  sourceTilesetOwner,
  depthTests,
  labelPriorityRanges,
  styleDefinition,
  spriteAtlases,
  fontFamily,
  glyphs,
  labelPlacement,
  stableLineLabels: stableLineLabelsProp,
  styleLayerProps,
  onError,
  featureState,
  pickable,
  extrusionLighting,
  extrusionLight
}: {
  idPrefix: string;
  id: string;
  sourceId: string;
  onError?: BasemapLoadErrorHandler | null;
  source: BasemapSource;
  /** Shared with the source's other runs, if it has any. */
  tileset?: VectorTileset | null;
  sourceTilesetOwner?: SourceTilesetOwner;
  styleLayers: BasemapStyleLayer[];
  zoom: number;
  config: BasemapLayerConfig;
  loadOptions?: BasemapLoadOptions;
  mode: BasemapMode;
  /** The depth test of each of `styleLayers`. */
  depthTests: DepthTest[];
  labelPriorityRanges?: Map<BasemapStyleLayer, [number, number]>;
  /** The resolved style, compared by identity to regenerate tiles when the style changes. */
  styleDefinition?: ResolvedBasemapStyle;
  /** Sprites for `icon-image`; tiles regenerate when they finish loading. */
  spriteAtlases?: SpriteAtlas[] | null;
  /** Label font override; tiles regenerate when it changes. */
  fontFamily?: LabelFontFamily | null;
  /** The style's glyphs, which labels are drawn with (see `MVTLabelLayerProps.glyphs`). */
  glyphs?: GlyphStore | null;
  /** The label placement shared by the map's label layers (see `LabelPlacement`). */
  labelPlacement?: LabelPlacement | null;
  /** Keeps line labels in place past the source `maxzoom` (see `BasemapLayerProps`). */
  stableLineLabels?: boolean;
  /** Extra sublayer props by style layer; tiles regenerate when it changes. */
  styleLayerProps?: StyleLayerPropsMap | null;
  /** The states that `["feature-state", ...]` reads; tiles regenerate when those read change. */
  featureState?: BasemapFeatureState | null;
  /** Makes the features pickable (see `BasemapPickedFeature`). */
  pickable?: LayerProps['pickable'];
  /** Which lights shade the extrusions; tile sublayers read it in `getSubLayerBaseProps`. */
  extrusionLighting?: ExtrusionLighting;
  extrusionLight?: FillExtrusionLight;
}) {
  // MapLibre splits only the overzoomed tiles of `vector` sources, not those of `geojson` ones.
  const stableLineLabels = Boolean(stableLineLabelsProp) || source.type === 'geojson';
  const tileFilters = new TileFilters();
  // The feature states each style layer's paint reads, by style layer index.
  const featureStates = styleLayers.map(styleLayer =>
    getFeatureStateLookup(featureState, sourceId, source, styleLayer)
  );
  const layerOpacities = new LayerOpacities(styleLayers, zoom);

  return new StyledMVTLayer({
    id: `${idPrefix}-${id}`,
    data: tileset || getSourceTileTemplates(source),
    ...{sourceTilesetOwner},
    // The label layers of another style object are new (see `renderViewLabelLayers`).
    ...{styleDefinition},
    ...(pickable ? {pickable} : {}),
    // The tile sublayers read it from the tile layer's props (see `getSubLayerBaseProps`).
    ...(extrusionLighting === 'deck' ? {extrusionLighting} : {}),
    // Name the source of picked features (see `getPickingInfo`).
    styleSourceId: sourceId,
    styleSource: source,
    // The tile pyramid's range; style layers are gated by their own range in renderSubLayers.
    ...getTilePyramidProps(source),
    // The style layers whose paint `ZoomPaintExtension` draws (see `ZoomPaintContext.setStyle`).
    paintStyle: styleDefinition?.layers,
    getStepZoom: () => zoom,
    layerOpacities,
    tileSize: source.tileSize || 512,
    zoomOffset: VECTOR_TILE_ZOOM_OFFSET,
    loadOptions: {
      ...(loadOptions || {}),
      mvt: {
        ...((loadOptions?.mvt as Record<string, unknown> | undefined) || {}),
        shape: 'geojson-table'
      }
    },
    onTileError: (error: unknown, tile?: {index?: unknown}) => {
      reportTileError(onError, error, tile, {
        source,
        sourceId,
        message: 'Vector tile layer failed',
        details: {sourceId},
        missingIsEmpty: true
      });
    },
    onTileLoad: (tile: Parameters<NonNullable<StyledMVTLayer['props']['onTileLoad']>>[0]) => {
      const content = tile.content;
      const count = Array.isArray(content) || isTileFeatures(content) ? getTileContentLength(content) : 0;
      if (count === 0) {
        logBasemapRuntimeEvent('Loaded empty vector tile', {
          sourceId,
          tileIndex: tile.index
        });
      }
    },
    // Each sublayer has its own parameters. A change of these would make the sublayers of all tiles
    // again in one frame.
    parameters: getTileParameters(mode, 'shared'),
    // `renderSubLayers` reads `zoom` and the style: regenerate tile sublayers at each style zoom
    // step (evaluation and filters), at fractional layer limits (visibility), and when the style
    // changes. Two styles can share a source id and so this layer's id; deck.gl compares the
    // style by identity.
    updateTriggers: {
      renderSubLayers: [
        // The first layer after an extrusion changes when the extrusion crosses its zoom limits, also
        // in another run.
        `${getStyleZoomKey(zoom, getStyleZoomLimits(styleLayers))}:${depthTests.indexOf('none')}`,
        // The first layer after a layer of `insertLayers`. The tiles do not wait for this change.
        depthTests.indexOf('ordered'),
        styleDefinition,
        spriteAtlases,
        fontFamily,
        glyphs,
        labelPlacement,
        stableLineLabels,
        styleLayerProps,
        // The states read by the run's paint: only the paint attributes that read them change.
        featureStates.map(lookup => lookup?.token ?? -1).join(',')
      ]
    },
    renderLabelLayers: ((tilesByStyleLayer, getSubLayerProps, hidden) =>
      [...tilesByStyleLayer].flatMap(([styleLayerIndex, tiles]) => {
        const styleLayer = styleLayers[styleLayerIndex];
        // An index the tile layer kept from another style has no style layer here.
        if (!styleLayer) {
          return [];
        }
        const labelLayer = createSymbolSubLayer({
          props: {
            ...getSubLayerProps(`labels-${JSON.stringify(styleLayer.id)}`),
            // A label layer kept without features (see `renderViewLabelLayers`) is not drawn.
            ...(hidden.has(styleLayerIndex) ? {visible: false} : {}),
            [STYLE_LAYER_INDEX]: styleLayerIndex
          },
          styleLayer,
          features: [],
          tiles,
          config,
          mode,
          zoom,
          opacity: 1,
          paint: getPaint(styleLayer, zoom),
          collisionPriorityRange: labelPriorityRanges?.get(styleLayer),
          spriteAtlases,
          loadOptions,
          fontFamily,
          glyphs,
          labelPlacement,
          stableLineLabels,
          featureState: featureStates[styleLayerIndex]
        });
        return withStyleLayerProps(labelLayer, styleLayerProps?.get(styleLayer));
      })) as RenderLabelLayers,
    renderHeatmapLayers: ((pointsByStyleLayer, getSubLayerProps) =>
      [...pointsByStyleLayer].flatMap(([styleLayerIndex, points]) => {
        const styleLayer = styleLayers[styleLayerIndex];
        const layer =
          styleLayer?.type === 'heatmap'
            ? createHeatmapSubLayer({
                props: {
                  ...getSubLayerProps(`heatmap-${JSON.stringify(styleLayer.id)}`),
                  [STYLE_LAYER_INDEX]: styleLayerIndex
                },
                styleLayer,
                points,
                zoom,
                featureState: featureStates[styleLayerIndex]
              })
            : null;
        return layer && styleLayer ? [withStyleLayerProps(layer, styleLayerProps?.get(styleLayer))] : [];
      })) as RenderHeatmapLayers,
    renderSubLayers: (props: Parameters<Tile2DLayer<any[]>['renderSubLayers']>[0]) => {
      const styleProps = props as typeof props & {
        mapFills?: StyledGeoJsonLayer[];
        styleAutoHighlight?: boolean;
        highlightedFeatureId?: string | number | null;
        zoomPaintContext?: ZoomPaintContext | null;
        webgpuDevice?: boolean;
      };
      const features = getTileFeatures(props.data);
      // All style layers of the tile share one filter pass (see `TileFilterPass`).
      const tileFilter = tileFilters.createTilePass(features, {index: (props as any).tile.index});
      const layers: any[] = [];
      // Where the tile layer collects them, a tile's labels are drawn with the other tiles'.
      const labelFeatures = (props as any)[TILE_LABEL_FEATURES] as Map<number, any[]> | undefined;
      // Where the tile layer collects them, a tile's heatmap points are drawn with the others'.
      const heatmapPoints = (props as any)[TILE_HEATMAP_POINTS] as
        | Map<number, HeatmapPoint[]>
        | undefined;
      const highlights =
        Boolean(styleProps[AUTO_HIGHLIGHT]) ||
        (styleProps.highlightedFeatureId !== null && styleProps.highlightedFeatureId !== undefined);
      // Fills and lines take zoom-dependent paint from a texture (see `createGeometrySubLayer`).
      const zoomPaintContext = styleProps[ZOOM_PAINT_CONTEXT];
      /** Whether WebGPU batches are split by support for paint from the zoom paint texture. */
      const webgpuZoomPaint = Boolean(styleProps[WEBGPU_DEVICE] && zoomPaintContext);
      const sharedAttributes = countExtensionAttributes(props.extensions);
      /** The props that select where a sublayer whose style layer has the props `ownProps` takes its paint. */
      // On WebGPU, deck.gl mixes the color of a highlight into that of the fill before the tint.
      const hasTintedHighlight = Boolean(highlights && styleProps[WEBGPU_DEVICE]);
      const getPaintSourceProps = (ownProps?: StyleLayerSubLayerProps) => ({
        [ZOOM_PAINT_CONTEXT]: ATTRIBUTE_PAINT_PROPS.some(name => ownProps?.[name] !== undefined)
          ? null
          : zoomPaintContext,
        [CAN_USE_EXTRUSION_TINT]:
          !hasTintedHighlight &&
          [ownProps, (ownProps as any)?._subLayerProps?.['polygons-fill']].every(
            source => !UNTINTED_EXTRUSION_PROPS.some(name => source?.[name] !== undefined)
          ),
        // A tint would also multiply a color of the application.
        [CAN_USE_PATTERN_TINT]:
          !hasTintedHighlight &&
          ['getFillColor', 'getLineColor', '_subLayerProps'].every(name => ownProps?.[name] === undefined),
        [APPLICATION_ATTRIBUTES]: sharedAttributes + countExtensionAttributes(ownProps?.extensions)
      });
      // Consecutive fills and lines that can share a sublayer (see `getBatchKey`), and the index
      // of the first, which places the batch among all tiles' sublayers (`sortTileSubLayers`).
      let batch: GeometryStyle[] = [];
      let batchIndex = 0;
      const flush = () => {
        if (batch.length > 0) {
          // A style layer with extra props draws alone (see below).
          const ownProps =
            batch.length === 1 ? styleLayerProps?.get(batch[0].styleLayer) : undefined;
          layers.push(
            withStyleLayerProps(
              createGeometrySubLayer({
                props: {
                  ...props,
                  [STYLE_LAYER_INDEX]: batchIndex,
                  mapFills: ownProps ? undefined : styleProps.mapFills,
                  ...getPaintSourceProps(ownProps)
                },
                styles: batch,
                mode
              }),
              // The extra props can give a fill with an opacity of 0 another color.
              ownProps && {isInvisible: false, ...ownProps}
            )
          );
          batch = [];
        }
      };

      styleLayers.forEach((styleLayer, styleLayerIndex) => {
        if (!isStyleLayerVisibleAtZoom(styleLayer, zoom)) {
          return;
        }

        const filteredData = tileFilter.filter(styleLayer, zoom);

        if (getTileContentLength(features) > 0 && filteredData.length === 0) {
          logBasemapRuntimeEvent('Vector tile rendered no matching features', {
            sourceId,
            layerId: styleLayer.id,
            sourceLayer: styleLayer['source-layer'],
            tileIndex: props.tile?.index
          });
        }
        if (filteredData.length === 0) {
          if (styleLayer.type === 'symbol' && labelFeatures) {
            // The tile still covers its parent's labels (see `combineTileRows`).
            labelFeatures.set(styleLayerIndex, NO_FEATURES);
            return;
          }
          // A fill or line without features in this tile does not separate its neighbours. Any
          // other style layer does, even here: it may draw in a neighbouring tile, and all tiles
          // draw it after this batch, as in MapLibre.
          if (styleLayer.type !== 'fill' && styleLayer.type !== 'line') {
            flush();
          }
          return;
        }

        const depthTest = depthTests[styleLayerIndex];
        // A sublayer draws its features in order: a line or fill layer's, in the order of their
        // keys. A fill's antialiasing outline takes the same order, as in MapLibre GL JS.
        const layerFeatures =
          styleLayer.type === 'line'
            ? sortFeaturesByKey(filteredData, styleLayer, 'line-sort-key', zoom)
            : styleLayer.type === 'fill'
              ? roundFillCorners(
                  sortFeaturesByKey(filteredData, styleLayer, 'fill-sort-key', zoom),
                  styleLayer,
                  zoom,
                  source,
                  props as Parameters<typeof roundFillCorners>[4]
                )
              : filteredData;
        const style = getBatchableGeometryStyle(
          styleLayer,
          layerFeatures,
          zoom,
          depthTest,
          featureStates[styleLayerIndex]
        );
        if (style) {
          // A style layer that draws nothing in this tile does not separate its neighbours. A line
          // that draws nothing only because its width is 0 at this zoom step, and takes its width
          // from `ZoomPaintExtension`, is batched as at a step that gives it a width: its sublayer
          // and batch stay the same across the step, and are not made again (see
          // `createGeometrySubLayer`, which hides a sublayer that draws nothing).
          const source = getPaintSourceProps(styleLayerProps?.get(styleLayer));
          if (
            source[ZOOM_PAINT_CONTEXT] &&
            canUseZoomPaint(style, styleProps[WEBGPU_DEVICE], source[APPLICATION_ATTRIBUTES])
          ) {
            keepGeometryPaint(style);
          }
          if (style.drawsFill || style.drawsLines || style.deferredPaint) {
            // A batch draws all of its style layers in one tile before the next tile. Tiles are
            // clipped to their bounds, so that draws the same pixels as each style layer across all
            // tiles in turn. On a globe and in a projected view, features that end at the edges of the
            // tile are not clipped (see `isCutAtTileEdges`): their wide lines reach into the next tile,
            // where a later style layer would draw under a neighbour's earlier one.
            // A highlight colors one object of a sublayer: in a batch, a feature drawn by two
            // style layers would be highlighted only under the second one's copy.
            // A style layer with extra props draws in a sublayer of its own, which takes them, and
            // so does one with a layer opacity or a blend mode, which `LayerOpacityLayer` draws as a whole.
            const key =
              !isCutAtTileEdges(props, styleLayer) || highlights || styleLayerProps?.has(styleLayer) ||
              layerOpacities.has(styleLayerIndex) ||
              !hasFreeAttribute(style, source[APPLICATION_ATTRIBUTES]) ||
              (styleProps.mapFills && style.isFill && !style.hasFillStyle)
                ? null
                : getBatchKey(style, webgpuZoomPaint);
            if (!canBatch(batch, style, key, webgpuZoomPaint)) {
              flush();
              batchIndex = styleLayerIndex;
            }
            batch.push(style);
            if (key === null) {
              flush();
            }
          }
          return;
        }

        if (styleLayer.type === 'symbol' && labelFeatures) {
          // Drawn with the labels of the other tiles, after all tiles' sublayers.
          labelFeatures.set(styleLayerIndex, filteredData);
          return;
        }
        if (styleLayer.type === 'heatmap') {
          // Drawn with the points of the other tiles (see `renderHeatmapLayers`). Tile-local
          // features are drawn in a Cartesian frame; on a globe and in a projected view they are
          // in longitude/latitude.
          heatmapPoints?.set(
            styleLayerIndex,
            getHeatmapPoints(
              filteredData,
              props.tile.index,
              props.coordinateSystem === 'lnglat',
              props.data as object
            )
          );
          return;
        }
        flush();
        const extraProps = styleLayerProps?.get(styleLayer);
        const sublayers = createStyledVectorSubLayer({
          idPrefix,
          sourceId,
          styleLayer,
          features: layerFeatures,
          props: {
            ...props,
            [STYLE_LAYER_INDEX]: styleLayerIndex,
            ...getPaintSourceProps(extraProps)
          },
          zoom,
          config,
          mode,
          depthTest,
          collisionPriorityRange: labelPriorityRanges?.get(styleLayer),
          spriteAtlases,
          loadOptions,
          fontFamily,
          glyphs,
          labelPlacement,
          stableLineLabels,
          light: extrusionLight ?? getFillExtrusionLight(styleDefinition, zoom),
          featureState: featureStates[styleLayerIndex],
          wrapped: source.type === 'geojson',
          lineMetrics: source.type === 'geojson' && Boolean(source.lineMetrics),
          styleProps: extraProps
        });
        layers.push(withStyleLayerProps(sublayers, extraProps));
      });
      flush();

      if (isTileFeatures(features)) {
        features.prepareForZoom(zoom);
      }
      return layers.flat().filter(layer => Boolean(layer)) as any;
    }
  } as any);
}

/** All style-layer `minzoom`/`maxzoom` limits in a style. */
export function getStyleDefinitionZoomLimits(
  styleDefinition: BasemapLayerGroup['styleDefinition']
): (number | undefined)[] {
  return getStyleZoomLimits(styleDefinition.layers || []);
}

export function getBasemapLayers({
  idPrefix = 'basemap',
  mode = 'map',
  globe,
  poleColor,
  styleDefinition,
  zoom = 0,
  loadOptions,
  fetch,
  transformRequest,
  rejectRasterTile,
  onError,
  spriteAtlases,
  fontFamily,
  glyphs,
  labelPlacement,
  stableLineLabels,
  featureState,
  pickable,
  extrusionLighting,
  [EXTRUSION_LIGHT]: extrusionLight,
  tilesets,
  projected,
  firstPerson,
  projectedMaxStretch,
  styleLayerProps,
  insertLayers
}: BasemapLayerGroup) {
  const config = getConfig(globe, poleColor);
  const styleLayers = (styleDefinition.layers || []).filter(layer =>
    SUPPORTED_TYPES.has(layer.type)
  );
  const {insertions, topLayers} = getStyleInsertions(insertLayers, styleDefinition, styleLayers);
  const layers: any[] = [];
  logBasemapRuntimeEvent('Generating basemap layers', {
    mode,
    styleLayerCount: styleLayers.length,
    sourceCount: Object.keys(styleDefinition.sources || {}).length
  });

  // The sky draws in Web Mercator and globe views only, not in projected or first-person views.
  const sky =
    config.atmosphere && !projected && !firstPerson
      ? getSkyProps(styleDefinition, styleLayers, zoom)
      : null;
  // With deck.gl lights, only extrusions cast deck.gl shadows (see `ExtrusionLighting`).
  const castsNoShadow = (layer: Layer) =>
    extrusionLighting === 'deck' ? withStyleLayerProps(layer, {shadowEnabled: false}) : layer;
  layers.push(
    ...getGlobePreLayers({idPrefix, mode, config, styleLayers, zoom, sky}).map(castsNoShadow)
  );

  if (config.basemap) {
    layers.push(
      ...getStyleLayers({
        idPrefix,
        styleLayers,
        styleDefinition,
        zoom,
        config,
        loadOptions,
        fetch,
        transformRequest,
        rejectRasterTile,
        onError,
        mode,
        spriteAtlases,
        fontFamily,
        glyphs,
        labelPlacement,
        stableLineLabels,
        featureState,
        pickable,
        extrusionLighting,
        extrusionLight,
        tilesets,
        projected,
        firstPerson,
        projectedMaxStretch,
        styleLayerProps,
        insertions,
        // On a terrain, the surface has the fog.
        fog: sky && mode === 'map' && !getStyleTerrain(styleDefinition) ? sky.sky : null
      })
    );
  } else {
    layers.push(...insertions.map(insertion => insertion.layers));
  }

  layers.push(
    ...getGlobePostLayers({idPrefix, mode, config, sky}).map(castsNoShadow)
  );
  layers.push(topLayers);

  return (layers.flat(Infinity) as unknown[]).filter(layer => Boolean(layer)) as any[];
}

/** The error of an insertion whose `beforeId` names no layer of the style. */
export function getInsertionError(beforeId: string): Error {
  return new Error(`Cannot insert layers before non-existing style layer "${beforeId}"`);
}

/** deck.gl layers to draw before the style layer at `index` of the drawn style layers. */
type StyleInsertion = {index: number; layers: LayersList};

/**
 * Places each insertion of `insertLayers` in the style, as MapLibre GL JS's
 * `addLayer(layer, beforeId)`: before the first drawn style layer at or after `beforeId`, or after
 * the style's layers when none follows. Insertions without a `beforeId` draw over the whole basemap.
 * Throws for a `beforeId` that names no layer of the style, as `addLayer` reports an error.
 */
export function getStyleInsertions(
  insertLayers: BasemapInsertion[] | null | undefined,
  styleDefinition: ResolvedBasemapStyle,
  styleLayers: BasemapStyleLayer[]
): {insertions: StyleInsertion[]; topLayers: LayersList} {
  const insertions: StyleInsertion[] = [];
  const topLayers: LayersList = [];
  if (!insertLayers?.length) {
    return {insertions, topLayers};
  }
  const allLayers = styleDefinition.layers || [];
  const drawnIndex = new Map(styleLayers.map((layer, index) => [layer, index]));
  for (const {beforeId, layers} of insertLayers) {
    if (beforeId === undefined || beforeId === null) {
      topLayers.push(layers);
      continue;
    }
    const position = allLayers.findIndex(layer => layer.id === beforeId);
    if (position < 0) {
      throw getInsertionError(beforeId);
    }
    let index = styleLayers.length;
    for (let i = position; i < allLayers.length; i++) {
      const drawn = drawnIndex.get(allLayers[i]);
      if (drawn !== undefined) {
        index = drawn;
        break;
      }
    }
    insertions.push({index, layers});
  }
  // A stable sort: insertions before the same style layer keep their order in `insertLayers`.
  insertions.sort((a, b) => a.index - b.index);
  return {insertions, topLayers};
}

/**
 * `getBasemapLayers` with `mode: 'globe'` and the id prefix `'globe-basemap'`.
 *
 * @deprecated Use `getBasemapLayers({...options, mode: 'globe'})`.
 */
export function getGlobeBaseLayers({
  idPrefix = 'globe-basemap',
  ...options
}: Omit<BasemapLayerGroup, 'mode'>) {
  log.deprecated('getGlobeBaseLayers', "getBasemapLayers({...options, mode: 'globe'})")();
  return getBasemapLayers({...options, idPrefix, mode: 'globe'});
}

/**
 * The layers drawn over the globe. None: `getBasemapLayers` draws the atmosphere of the style's
 * `sky` with the other layers.
 */
export function getGlobeTopLayers(_options: {globe?: {config?: BasemapGlobeConfig}} = {}) {
  return [];
}

function createSymbolSubLayer({
  props,
  styleLayer,
  features,
  config,
  mode,
  zoom,
  opacity,
  paint,
  collisionPriorityRange,
  spriteAtlases,
  loadOptions,
  fontFamily,
  glyphs,
  labelPlacement,
  stableLineLabels,
  featureState,
  tiles
}: {
  props: any;
  styleLayer: BasemapStyleLayer;
  features: any[];
  /** The label features of several tiles, drawn together instead of `features`. */
  tiles?: LabelTile[];
  config: BasemapLayerConfig;
  mode: BasemapMode;
  zoom: number;
  opacity: number;
  paint: Record<string, any>;
  collisionPriorityRange?: [number, number];
  spriteAtlases?: SpriteAtlas[] | null;
  loadOptions?: BasemapLoadOptions;
  fontFamily?: LabelFontFamily | null;
  /** The style's glyphs, which labels are drawn with (see `MVTLabelLayerProps.glyphs`). */
  glyphs?: GlyphStore | null;
  /** The label placement shared by the map's label layers (see `LabelPlacement`). */
  labelPlacement?: LabelPlacement | null;
  /** Keeps line labels in place past the source `maxzoom` (see `BasemapLayerProps`). */
  stableLineLabels?: boolean;
  /** The states that `["feature-state", ...]` reads in the paint. */
  featureState?: FeatureStateLookup;
}) {
  return new MVTLabelLayer({
    ...getSubLayerBaseProps(props),
    id: tiles ? props.id : getStyleSubLayerId(props.id, styleLayer.id),
    ...(tiles ? {tiles} : {data: features}),
    config,
    mode,
    styleLayer,
    collisionPriorityRange,
    spriteAtlases,
    // The sprite atlas images load through the same fetch as the style and its tiles.
    iconLoadOptions: loadOptions,
    fontFamily,
    glyphs,
    labelPlacement,
    stableLineLabels,
    tileFeatures: props.data ?? null,
    featureState,
    // Polygon labels outside the tile's own extent are left to the neighbouring tile.
    tileBoundingBox: props.tile?.bbox ?? null,
    // The source limit and tile zoom are both in tile-index zoom.
    tileZoom: props.tile?.index?.z ?? null,
    tileMaxZoom: Number.isFinite(props.maxZoom) ? props.maxZoom : null,
    tileSize: props.tileSize ?? null,
    zoom: getZoomBucket(zoom),
    // The style spec's default `text-color` is black.
    textColor: withOpacity(paint['text-color'] ?? DEFAULT_TEXT_COLOR, opacity),
    billboard: true
  });
}

/**
 * The dashes of a line. The style specification evaluates `line-dasharray` at integer zooms, and its
 * lengths are in line widths at that zoom. While the zoom changes, the dashes fade from those of the
 * integer zoom next to it. A line that gets its width between two integer zooms has the lengths of the
 * next zoom. MapLibre GL JS, which divides by the width, does not draw it before that zoom.
 */
export function getLineDashAccessor(
  styleLayer: BasemapStyleLayer,
  zoom: number,
  featureState?: FeatureStateLookup
): StyleAccessor<LineDash> {
  const dashZoom = Math.floor(zoom);
  const [{value, updateTrigger}, ...neighbors] = [dashZoom, dashZoom - 1, dashZoom + 1].map(
    evaluationZoom =>
      getStyleAccessor(
        styleLayer, ['line-dasharray', 'line-width'], evaluationZoom, values => values, featureState
      )
  );
  const hasFade = getCompiledStyleProperty(styleLayer, 'line-dasharray')?.isZoomDependent;
  const getDash = (feature?: any) => {
    const [dasharray, width] = typeof value === 'function' ? value(feature) : value;
    const [below, above] =
      hasFade || width === 0
        ? neighbors.map(neighbor =>
            typeof neighbor.value === 'function' ? neighbor.value(feature) : neighbor.value
          )
        : [];
    return getLineDash(width === 0 ? above[1] / 2 : width, dasharray, below?.[0], above?.[0]);
  };
  return {value: typeof value === 'function' ? getDash : getDash(), updateTrigger};
}

/**
 * A line's `line-cap`, `line-join`, `line-miter-limit` and `line-round-limit`. `getPathShapeProps`
 * gives deck.gl's path props for it.
 */
export type LineShape = {
  lineCapRounded: boolean;
  /** Whether the flat cap extends past each path endpoint. */
  lineCapSquare: boolean;
  lineJointRounded: boolean;
  lineMiterLimit: number;
  /**
   * For a round join, `line-round-limit`: a join whose miter is shorter, in half widths, is a
   * miter. 0 for other joins, and for a limit that no miter is below.
   */
  lineRoundLimit: number;
};

/**
 * The largest round limit. The shaders of an offset line measure a miter of at most 100 half widths,
 * and a line that turns back must stay round.
 */
const MAX_LINE_ROUND_LIMIT = 64;

/**
 * Converts `line-cap`, `line-join`, `line-miter-limit` and `line-round-limit` into the shape of a
 * line.
 *
 * LineShapeExtension extends square caps and bevels corners that exceed the miter limit.
 * deck.gl expresses that limit as `miterLimit + 1` half widths. MapLibre uses a limit of
 * 1.05 half widths for an explicit bevel, retaining the miter at shallow turns. A round join
 * below `line-round-limit` is a miter in MapLibre, with the miter limit of the line.
 */
export function getLineShape([cap, join, miterLimit, roundLimit]: unknown[]): LineShape {
  const lineJoin = join ?? getStylePropertyDefault('line-join');
  const limit = Number(miterLimit ?? getStylePropertyDefault('line-miter-limit'));
  const round = Number(roundLimit ?? getStylePropertyDefault('line-round-limit'));
  // A miter is one half width or longer.
  const lineRoundLimit =
    lineJoin === 'round' && round > 1 ? Math.min(round, MAX_LINE_ROUND_LIMIT) : 0;
  const hasMiters = lineJoin === 'miter' || lineRoundLimit > 0;
  const deckMiterLimit = hasMiters && Number.isFinite(limit) ? Math.max(0, limit - 1) : 0;
  return {
    lineCapRounded: (cap ?? getStylePropertyDefault('line-cap')) === 'round',
    lineCapSquare: cap === 'square',
    lineJointRounded: lineJoin === 'round',
    lineMiterLimit: lineJoin === 'bevel' ? 0.05 : deckMiterLimit,
    lineRoundLimit
  };
}

/** The sublayers for a `line` style layer: one, or one per shape when the shape is per feature. */
function createLineSubLayers({
  props,
  styleLayer,
  features,
  mode,
  zoom,
  depthTest,
  featureState,
  lineMetrics,
  spriteAtlases
}: {
  props: any;
  styleLayer: BasemapStyleLayer;
  features: any[];
  mode: BasemapMode;
  zoom: number;
  depthTest: DepthTest;
  featureState?: FeatureStateLookup;
  lineMetrics?: boolean;
  spriteAtlases?: SpriteAtlas[] | null;
}) {
  const lineShape = getLineShapeAccessor(styleLayer, zoom);
  const draw = (lineFeatures: any[], pattern: FillPatternGroup | undefined, idSuffix: string) => {
    const getStyle = (styleFeatures: any[], shape: LineShape) =>
      getGeometryStyle({
        styleLayer,
        features: styleFeatures,
        zoom,
        depthTest,
        lineShape: shape,
        lineMetrics,
        pattern,
        featureState
      });
    if (typeof lineShape.value !== 'function') {
      return createGeometrySubLayer({
        props,
        styles: [getStyle(lineFeatures, lineShape.value)],
        mode,
        idSuffix
      });
    }
    return getLineShapeGroups(lineFeatures, styleLayer, lineShape).map(group =>
      createGeometrySubLayer({
        props,
        styles: [getStyle(group.features, group.shape)],
        mode,
        idSuffix: `${idSuffix}-${group.key}`
      })
    );
  };

  // A patterned line draws a sublayer per run of consecutive lines whose images are in one sprite
  // atlas, so that the runs keep the lines' order (`line-sort-key`) across atlases. Lines whose
  // image is in no loaded sprite draw nothing, as in MapLibre GL JS, and so do all of them while
  // the sprites load.
  if (styleLayer.paint?.['line-pattern'] !== undefined) {
    const groups = getFillPatternGroups(features, styleLayer, zoom, spriteAtlases, 'line-pattern');
    const runs = getPatternRuns(features, groups);
    return runs.flatMap(run =>
      draw(run.features, run.group, runs.length > 1 ? `-pattern-${run.key}` : '')
    );
  }
  return draw(features, undefined, '');
}

function getLineShapeAccessor(styleLayer: BasemapStyleLayer, zoom: number) {
  return getStyleAccessor(
    styleLayer,
    ['line-cap', 'line-join', 'line-miter-limit', 'line-round-limit'],
    zoom,
    getLineShape
  );
}

/**
 * The style of a fill, or of a line with one shape for all features: the style layers that can
 * share a sublayer with their neighbours (see `getBatchKey`). Null for other style layers.
 */
function getBatchableGeometryStyle(
  styleLayer: BasemapStyleLayer,
  features: any[],
  zoom: number,
  depthTest: DepthTest,
  featureState?: FeatureStateLookup
): GeometryStyle | null {
  if (styleLayer.type === 'fill') {
    // A patterned fill draws a sublayer per sprite atlas of its images (see `getFillPatternGroups`).
    return styleLayer.paint?.['fill-pattern'] !== undefined
      ? null
      : getGeometryStyle({styleLayer, features, zoom, depthTest, featureState});
  }
  // A gradient takes its source's `lineMetrics`, which `createStyledVectorSubLayer` checks, and a
  // pattern its sprites.
  if (
    styleLayer.type !== 'line' ||
    styleLayer.paint?.['line-gradient'] !== undefined ||
    styleLayer.paint?.['line-pattern'] !== undefined
  ) {
    return null;
  }
  const lineShape = getLineShapeAccessor(styleLayer, zoom);
  return typeof lineShape.value === 'function'
    ? null
    : getGeometryStyle({
        styleLayer,
        features,
        zoom,
        depthTest,
        lineShape: lineShape.value,
        featureState
      });
}

type LineShapeGroup = {key: string; shape: LineShape; features: any[]};

/** The latest line shape groups per tile content and style layer. */
const lineShapeGroupCache = new WeakMap<
  any[],
  WeakMap<BasemapStyleLayer, {key: unknown[]; groups: LineShapeGroup[]}>
>();

/**
 * Splits features by their per-feature line shape, since deck.gl applies caps and joins to a
 * whole layer. Groups are in the order each shape first appears, so features draw group by group
 * rather than in source order. The groups, and so their feature arrays, are reused while the
 * layout values (and, when they depend on zoom, the style zoom) are unchanged, so deck.gl does not
 * re-tessellate the features at every zoom step.
 */
function getLineShapeGroups(
  features: any[],
  styleLayer: BasemapStyleLayer,
  lineShape: StyleAccessor<LineShape>
): LineShapeGroup[] {
  const key = [
    styleLayer.layout?.['line-cap'],
    styleLayer.layout?.['line-join'],
    styleLayer.layout?.['line-miter-limit'],
    styleLayer.layout?.['line-round-limit'],
    lineShape.updateTrigger
  ];
  let byStyleLayer = lineShapeGroupCache.get(features);
  if (!byStyleLayer) {
    byStyleLayer = new WeakMap();
    lineShapeGroupCache.set(features, byStyleLayer);
  }
  const cached = byStyleLayer.get(styleLayer);
  if (cached && cached.key.every((entry, index) => entry === key[index])) {
    return cached.groups;
  }

  const getShape = lineShape.value as (feature: any) => LineShape;
  const groups = new Map<string, LineShapeGroup>();
  for (const feature of features) {
    const shape = getShape(feature);
    const groupKey = getLineShapeKey(shape);
    let group = groups.get(groupKey);
    if (!group) {
      group = {key: groupKey, shape, features: []};
      groups.set(groupKey, group);
    }
    group.features.push(feature);
  }
  const result = [...groups.values()];
  byStyleLayer.set(styleLayer, {key, groups: result});
  return result;
}

/**
 * The props of `FillTranslateExtension` from a style layer's `<prefix>-translate` and
 * `<prefix>-translate-anchor` (`fill`, `line`, `circle` or `fill-extrusion`): the style
 * specification does not let them depend on feature data. An offset that depends on the zoom is
 * evaluated at the zoom of each frame, and the anchor at the stepped zoom.
 */
function getTranslateProps(
  styleLayer: BasemapStyleLayer,
  zoom: number,
  prefix: 'fill' | 'line' | 'circle' | 'fill-extrusion'
): FillTranslateExtensionProps & {
  fillTranslateAnchor: FillTranslateAnchor;
} {
  const anchor = `${prefix}-translate-anchor`;
  return {
    ...getFillTranslateProps(getCompiledStyleProperty(styleLayer, `${prefix}-translate`)),
    fillTranslateAnchor: getPaint(styleLayer, zoom)[anchor] ?? getStylePropertyDefault(anchor)
  };
}

/**
 * The extensions and props of `fill-pattern` (with the features' images) and `fill-translate`
 * (when the layer sets it, see `getTranslateProps`).
 */
function getFillStyleProps(
  styleLayer: BasemapStyleLayer,
  zoom: number,
  mode: BasemapMode,
  extensions: any[] | undefined,
  pattern: FillPatternGroup | undefined,
  patternTint: PatternTint | null
) {
  const hasTranslate = styleLayer.paint?.['fill-translate'] !== undefined;
  if (!pattern && !hasTranslate) {
    return {};
  }
  const [patternExtension, outlinedPatternExtension] =
    mode === 'globe'
      ? [GLOBE_FILL_PATTERN_EXTENSION, GLOBE_OUTLINED_FILL_PATTERN_EXTENSION]
      : [FILL_PATTERN_EXTENSION, OUTLINED_FILL_PATTERN_EXTENSION];
  return {
    extensions: [
      ...(extensions || []),
      ...(pattern ? [hasOutlineColor(styleLayer) ? patternExtension : outlinedPatternExtension] : []),
      ...(hasTranslate ? [FILL_TRANSLATE_EXTENSION] : [])
    ],
    ...(pattern
      ? {
          ...getFillPatternProps(pattern, zoom),
          fillPatternTintAtZoom: patternTint
        }
      : {}),
    ...(hasTranslate ? getTranslateProps(styleLayer, zoom, 'fill') : {})
  };
}

/** A fill or line style layer's evaluated paint for the features of one tile. */
type GeometryStyle = {
  styleLayer: BasemapStyleLayer;
  features: any[];
  /** The stepped zoom the paint was evaluated at. */
  zoom: number;
  isLine: boolean;
  isFill: boolean;
  drawsFill: boolean;
  drawsLines: boolean;
  /**
   * Fill or line geometry kept for paint that can become visible inside the step or for a line
   * that drew at the previous step. It keeps its place in its sublayer (see `renderSubLayers`).
   */
  deferredPaint?: {fill: boolean; line: boolean} | null;
  /** The feature states the style layer's paint reads, if it reads any. */
  featureState?: FeatureStateLookup;
  fillColor: StyleAccessor<number[]>;
  lineColor: StyleAccessor<number[]>;
  lineWidth: StyleAccessor<number>;
  lineDash: StyleAccessor<LineDash> | null;
  /** The offset, the gap and the blur of a line with an offset or a gap: see `LINE_OFFSET_PROPERTIES`. */
  lineOffset: StyleAccessor<number[]> | null;
  /** The blur of a line without a `lineOffset`, or null without a blur. */
  lineBlur: StyleAccessor<number> | null;
  /** Whether the fill sets `fill-pattern` or `fill-translate`, which take their own extensions. */
  hasFillStyle: boolean;
  /** Whether the line sets `line-translate`, which takes its own extension. */
  hasLineTranslate: boolean;
  lineShape?: LineShape;
  /** The features' `fill-pattern` images; without it, a patterned fill draws no fill. */
  pattern?: FillPatternGroup;
  /** The opacity and the color of the images at the zoom of each frame, if they are not attributes. */
  patternTint: PatternTint | null;
  /** The line's `line-gradient` ramp, which replaces `line-color`. */
  lineGradient: LineGradientRamp | null;
  /**
   * A patterned line's `line-width` at the integer zoom, which its image's height is drawn at
   * along the line, as in MapLibre GL JS.
   */
  linePatternWidth: StyleAccessor<number> | null;
  /** How far the line reaches from its path, for a gradient and a pattern: see `getLineReach`. */
  lineReach: StyleAccessor<number> | null;
  /** The `line-offset` at the integer zoom, for the same lines. */
  lineCornerOffset: StyleAccessor<number> | null;
  depthTest: DepthTest;
};

/** The paint of a fill or line style layer that `ZoomPaintExtension` can apply. */
type GeometryPaint = {
  fillColor: StyleAccessor<number[]>;
  lineColor: StyleAccessor<number[]>;
  lineWidth: StyleAccessor<number>;
  /** Whether a fill draws its outline. */
  hasOutline: boolean;
};

/** Whether a fill sets `fill-outline-color`: its outline then has a color of its own. */
function hasOutlineColor(styleLayer: BasemapStyleLayer): boolean {
  return styleLayer.type === 'fill' && styleLayer.paint?.['fill-outline-color'] !== undefined;
}

/** The fill color used when the style leaves it unset. */
const DEFAULT_FILL_COLOR = getStylePropertyDefault('fill-color') as number[];

/**
 * Describes the widths and colors shared by attributes and texture paint. With `hasImageColors`, a
 * gradient or a pattern gives a line its colors, and `line-opacity` the opacity.
 */
function getGeometryPaintProperties(styleLayer: BasemapStyleLayer, hasImageColors = false) {
  const isLine = styleLayer.type === 'line';
  const ownOutline = hasOutlineColor(styleLayer);
  const lineWidth: PaintProperty<number> | null = isLine
    ? {names: ['line-width'], combine: ([width]) => Math.max(0, Number(width ?? 1))}
    : null;
  const fillColor: PaintProperty<number[]> = {
    names: ['fill-color', 'fill-opacity'],
    combine: ([color, opacity]) => withOpacity(color ?? DEFAULT_FILL_COLOR, opacity ?? 1)
  };
  const lineColor: PaintProperty<number[]> = hasImageColors
    ? {
        names: ['line-opacity'],
        combine: ([opacity]) => withOpacity([255, 255, 255, 1], opacity ?? 1)
      }
    : {
        names: isLine
          ? ['line-color', 'line-opacity']
          : [ownOutline ? 'fill-outline-color' : 'fill-color', 'fill-opacity'],
        combine: ([color, opacity]) =>
          withOpacity(
            color ?? (isLine ? DEFAULT_COLOR : ownOutline ? undefined : DEFAULT_FILL_COLOR),
            opacity ?? 1
          )
      };
  return {lineWidth, lineColor, fillColor};
}

/**
 * Whether the fill draws an antialiasing outline at the evaluated style zoom: in
 * `fill-outline-color` or, without it, as the fill, in `fill-color` or with its `pattern`.
 */
function shouldDrawFillOutline(styleLayer: BasemapStyleLayer, antialias: unknown, pattern?: FillPatternGroup) {
  const drawsFill = styleLayer.paint?.['fill-pattern'] === undefined || pattern !== undefined;
  return (
    styleLayer.type === 'fill' &&
    (hasOutlineColor(styleLayer) || drawsFill) &&
    antialias !== false
  );
}

/** Gives the opacity and the color of a pattern, in 0-1, at a zoom. */
type PatternTint = (zoom: number) => number[];
/**
 * The latest tint of each patterned style layer, for its images with colors and its SDF images, and the
 * compiled properties that the tint evaluates.
 */
const patternTintCache = new WeakMap<
  BasemapStyleLayer,
  Map<boolean, {properties: unknown[]; tint: PatternTint | null}>
>();

/**
 * The opacity of a patterned fill and, for an SDF image, its color, in 0-1 at a zoom, if they depend on
 * the zoom only: `FillPatternExtension` then takes them at each frame, and the attribute is white. Or
 * else null. The function stays the same while the paint does.
 */
function getFillPatternTint(styleLayer: BasemapStyleLayer, sdf: boolean): PatternTint | null {
  const definition = getPatternPaintProperty(sdf);
  const properties = definition.names.map(name => getCompiledStyleProperty(styleLayer, name));
  let tints = patternTintCache.get(styleLayer);
  if (!tints) {
    tints = new Map();
    patternTintCache.set(styleLayer, tints);
  }
  const cached = tints.get(sdf);
  if (cached?.properties.every((property, index) => property === properties[index])) {
    return cached.tint;
  }
  const property = compileZoomPaintProperty(styleLayer, definition);
  const tint =
    property.isZoomDependent && !property.isFeatureDependent
      ? keepLastValue(zoom => property.evaluate(zoom)!.map(channel => channel / 255))
      : null;
  tints.set(sdf, {properties, tint});
  return tint;
}

/**
 * The color that multiplies the images of a patterned fill: the images supply their colors, and
 * `fill-opacity` the opacity. An SDF image has the shape only, and `fill-color` colors it.
 */
function getPatternPaintProperty(sdf: boolean): PaintProperty<number[]> {
  return {
    names: sdf ? ['fill-opacity', 'fill-color'] : ['fill-opacity'],
    combine: ([opacity, color]) =>
      withOpacity(sdf ? (color ?? DEFAULT_FILL_COLOR) : [255, 255, 255, 1], opacity ?? 1)
  };
}

function getGeometryPaint(
  styleLayer: BasemapStyleLayer,
  zoom: number,
  pattern?: FillPatternGroup,
  featureState?: FeatureStateLookup,
  hasImageColors = false,
  patternTint: PatternTint | null = null
): GeometryPaint {
  const properties = getGeometryPaintProperties(styleLayer, hasImageColors);
  /** Builds the lower endpoint attribute for a width or color. */
  const accessor = <T>(property: PaintProperty<T>) =>
    getStyleAccessor(styleLayer, property.names, zoom, property.combine, featureState);

  // A `fill-pattern` disables `fill-color`, except for SDF images: the image supplies the colors and
  // `fill-opacity` the opacity. Without its images (sprites loading, or missing) the fill draws
  // nothing rather than its color or the default black.
  const hasFillPattern = styleLayer.type === 'fill' && styleLayer.paint?.['fill-pattern'] !== undefined;
  const fillColor = hasFillPattern
    ? pattern
      ? patternTint
        ? {value: OPAQUE_WHITE}
        : accessor(getPatternPaintProperty(pattern.sdf))
      : {value: TRANSPARENT_COLOR}
    : accessor(properties.fillColor);
  // MapLibre draws a fill's outline only with `fill-antialias`, in `fill-outline-color` or, without
  // it, in `fill-color`. That outline is more than antialiasing: it closes the cracks between
  // polygons that meet at an edge, and it draws a polygon narrower than a pixel, such as a river at
  // a low zoom, as a line. The outline of a patterned fill draws the pattern.
  const antialias = getCompiledStyleProperty(styleLayer, 'fill-antialias')?.evaluate(getZoomBucket(zoom));
  const hasOutline = shouldDrawFillOutline(styleLayer, antialias, pattern);
  const hasPatternOutline = hasFillPattern && !hasOutlineColor(styleLayer);
  // A fill's outline is MapLibre's 1 pixel antialiasing line.
  return {
    fillColor,
    lineColor: hasPatternOutline ? fillColor : accessor(properties.lineColor),
    lineWidth: properties.lineWidth ? accessor(properties.lineWidth) : {value: hasOutline ? 1 : 0},
    hasOutline
  };
}

/** Whether a gradient or a pattern gives a line its colors (see `getGeometryPaintProperties`). */
function hasLineImage({isLine, lineGradient, pattern}: GeometryStyle): boolean {
  return isLine && Boolean(lineGradient || pattern);
}

/** Builds attributes at the next style zoom for paint that depends on both features and zoom. */
function getNextGeometryPaint(
  style: GeometryStyle
): Partial<Pick<GeometryPaint, 'lineWidth' | 'lineColor' | 'fillColor'>> & {
  lineOffset?: StyleAccessor<number[]>;
} {
  const {styleLayer, zoom, featureState, lineOffset, lineBlur} = style;
  const properties = getGeometryPaintProperties(styleLayer, hasLineImage(style));
  /** Samples the upper endpoint when the combined paint depends on both feature and zoom. */
  const next = <T>(property: PaintProperty<T> | null, current: StyleAccessor<unknown>) => {
    if (!property) {
      return undefined;
    }
    const compiled = property.names.map(name => getCompiledStyleProperty(styleLayer, name));
    if (
      compiled.some(value => value?.isFeatureDependent) &&
      compiled.some(value => value?.isZoomDependent)
    ) {
      const bucket = getZoomBucket(zoom);
      const {value} = getStyleAccessor(
        styleLayer,
        property.names,
        bucket + STYLE_ZOOM_STEP,
        property.combine,
        featureState,
        {exactZoom: true, stepZoom: bucket}
      );
      return {value, updateTrigger: current.updateTrigger};
    }
    return undefined;
  };
  const offsets = lineOffset ?? lineBlur;
  const nextOffsets = offsets
    ? LINE_OFFSET_PROPERTIES.map(property => next(property, offsets)?.value)
    : [];
  return {
    lineWidth: next(properties.lineWidth, style.lineWidth),
    // `canUseZoomPaint` asks for a line before `keepGeometryPaint` tests its visibility.
    lineColor: style.isLine || style.drawsLines || style.deferredPaint?.line
      ? next(properties.lineColor, style.lineColor)
      : undefined,
    fillColor: style.isFill ? next(properties.fillColor, style.fillColor) : undefined,
    // A value that does not blend has the blend factor 0.
    lineOffset: nextOffsets.some(value => value !== undefined)
      ? {
          value: feature =>
            nextOffsets.map(value => (typeof value === 'function' ? value(feature) : 0)),
          updateTrigger: offsets?.updateTrigger
        }
      : undefined
  };
}

/**
 * Whether a line sets a property of `LINE_OFFSET_PROPERTIES` that can differ from 0. A line with a
 * constant 0 draws as one without the property.
 */
function hasLineValue(styleLayer: BasemapStyleLayer, name: string): boolean {
  const property = getCompiledStyleProperty(styleLayer, name);
  return Boolean(
    property &&
      (property.isZoomDependent || property.isFeatureDependent || Number(property.evaluate(0)))
  );
}

function getGeometryStyle({
  styleLayer,
  features,
  zoom,
  depthTest,
  lineShape,
  pattern,
  patternTint = null,
  featureState,
  lineMetrics
}: {
  styleLayer: BasemapStyleLayer;
  features: any[];
  zoom: number;
  depthTest: DepthTest;
  lineShape?: LineShape;
  pattern?: FillPatternGroup;
  patternTint?: PatternTint | null;
  /** The feature states the style layer's paint reads, if it reads any. */
  featureState?: FeatureStateLookup;
  lineMetrics?: boolean;
}): GeometryStyle {
  const isLine = styleLayer.type === 'line';
  const isFill = styleLayer.type === 'fill';

  // As in MapLibre GL JS, a pattern replaces a gradient, and both replace `line-color`: the image
  // or the ramp gives the colors, `line-opacity` the opacity.
  const linePattern = isLine ? pattern : undefined;
  const lineGradient =
    isLine && !linePattern ? getLineGradient(styleLayer, lineMetrics) : null;
  const {fillColor, lineColor, lineWidth, hasOutline} = getGeometryPaint(
    styleLayer, zoom, pattern, featureState, Boolean(lineGradient || linePattern), patternTint
  );
  // Dashes, offsets, a gradient, a pattern and a per-feature blur each take vertex attributes, of
  // which WebGL2 guarantees room for three besides PathLayer's own (see
  // `createSegmentAttributeUpdate`): each takes one. Offsets carry the gap and the blur of each
  // feature, so that every combination fits (see `LinePathStyleExtension`). A pattern draws without
  // dashes, as in MapLibre.
  const hasDashes =
    isLine && styleLayer.paint?.['line-dasharray'] !== undefined && !linePattern;
  const lineDash = hasDashes ? getLineDashAccessor(styleLayer, zoom, featureState) : null;
  const hasOffset =
    isLine &&
    (hasLineValue(styleLayer, 'line-offset') || hasLineValue(styleLayer, 'line-gap-width'));
  const lineOffset = hasOffset
    ? getStyleAccessor(
        styleLayer,
        LINE_OFFSET_PROPERTIES.flatMap(({names}) => names),
        zoom,
        values => LINE_OFFSET_PROPERTIES.map(({combine}, index) => combine([values[index]])),
        featureState
      )
    : null;
  const blur = LINE_OFFSET_PROPERTIES[2];
  const lineBlur =
    isLine && !hasOffset && hasLineValue(styleLayer, 'line-blur')
      ? getStyleAccessor(styleLayer, blur.names, zoom, blur.combine, featureState)
      : null;
  const hasFillStyle =
    isFill &&
    (styleLayer.paint?.['fill-pattern'] !== undefined ||
      styleLayer.paint?.['fill-translate'] !== undefined);
  const hasLineTranslate = isLine && styleLayer.paint?.['line-translate'] !== undefined;

  // A constant transparent color or zero width draws nothing, so its sublayers are left out
  // unless their geometry is kept for continuous zoom paint or batch stability.
  const drawsFill = isFill && !isTransparent(fillColor);
  const drawsLines = (isLine || hasOutline) && !isTransparent(lineColor) && lineWidth.value !== 0;

  return {
    styleLayer,
    features,
    zoom,
    isLine,
    isFill,
    drawsFill,
    drawsLines,
    featureState,
    fillColor,
    lineColor,
    lineWidth,
    lineDash,
    lineOffset,
    lineBlur,
    hasFillStyle,
    hasLineTranslate,
    lineShape,
    pattern,
    patternTint,
    lineGradient,
    linePatternWidth: linePattern
      ? getStyleAccessor(
          styleLayer,
          ['line-width'],
          Math.floor(zoom),
          ([width]) => Math.max(0, Number(width ?? 1)),
          featureState
        )
      : null,
    lineReach: lineGradient || linePattern ? getLineReach(styleLayer, zoom, featureState) : null,
    lineCornerOffset:
      (lineGradient || linePattern) && styleLayer.paint?.['line-offset'] !== undefined
        ? getStyleAccessor(
            styleLayer,
            ['line-offset'],
            Math.floor(zoom),
            ([offset]) => Number(offset ?? 0),
            featureState
          )
        : null,
    depthTest
  };
}

/**
 * How far a line reaches from its path, in pixels at the integer zoom. The vertices near its
 * corners stay the same up to the next integer zoom, and its width can grow faster than the map:
 * the largest reach of the zoom steps counts. A gap can open between two steps. The line then draws
 * its width at both sides of the gap, not half of it at both sides of the path.
 */
function getLineReach(
  styleLayer: GeometryStyle['styleLayer'],
  zoom: number,
  featureState?: FeatureStateLookup
): StyleAccessor<number> {
  const names = ['line-width', 'line-gap-width', 'line-offset'];
  const zoomDependent = names.filter(name => getCompiledStyleProperty(styleLayer, name)?.isZoomDependent);
  const canGapOpen = zoomDependent.includes('line-gap-width');
  const reaches = (zoomDependent.length ? [0, 0.25, 0.5, 0.75, 1] : [0]).map(step =>
    getStyleAccessor(
      styleLayer,
      names,
      Math.floor(zoom) + step,
      ([lineWidth, gap, offset]) => {
        const width = Math.max(0, Number(lineWidth ?? 1));
        const halfWidth = gap > 0 || canGapOpen ? Number(gap ?? 0) / 2 + width : width / 2;
        return (halfWidth + Math.abs(Number(offset ?? 0))) / 2 ** step;
      },
      featureState
    )
  );
  const [{value, updateTrigger}] = reaches;
  const getLargest = (feature?: any) =>
    Math.max(...reaches.map(reach => (typeof reach.value === 'function' ? reach.value(feature) : reach.value)));
  return {value: typeof value === 'function' ? getLargest : getLargest(), updateTrigger};
}

/**
 * The `getOffset` of `LineOffsetExtension`. With `hasZoomPaint`, it is 0 for a value that is the same
 * for all features, which `ZoomPaintExtension` adds.
 */
function getLineOffsetAccessor(
  {styleLayer, lineOffset}: GeometryStyle,
  hasZoomPaint: boolean
): StyleAccessor<number[]> | null {
  if (!lineOffset || !hasZoomPaint) {
    return lineOffset;
  }
  const {value, updateTrigger} = lineOffset;
  if (typeof value !== 'function') {
    return {value: [0, 0, 0]};
  }
  const isPerFeature = LINE_OFFSET_PROPERTIES.map(
    ({names: [name]}) => getCompiledStyleProperty(styleLayer, name)?.isFeatureDependent
  );
  return {
    value: feature => value(feature).map((pixels, index) => (isPerFeature[index] ? pixels : 0)),
    updateTrigger
  };
}

/**
 * The ramp of a line's `line-gradient`, or null without one. As in MapLibre GL JS, a gradient
 * needs a GeoJSON source with `lineMetrics`: MapLibre rejects the style otherwise, and here the
 * line draws in its `line-color`, with a warning.
 */
function getLineGradient(
  styleLayer: BasemapStyleLayer,
  lineMetrics: boolean | undefined
): LineGradientRamp | null {
  if (styleLayer.paint?.['line-gradient'] === undefined) {
    return null;
  }
  if (!lineMetrics) {
    if (!warnedGradientLayers.has(styleLayer.id)) {
      warnedGradientLayers.add(styleLayer.id);
      log.warn(
        `[BasemapLayer] layer "${styleLayer.id}" sets line-gradient, which needs a GeoJSON ` +
          'source with lineMetrics; drawn in line-color'
      )();
    }
    return null;
  }
  return getLineGradientRamp(styleLayer);
}

/**
 * Whether all features of a fill have an opacity of 0 in the whole style zoom step. MapLibre GL JS
 * does not draw this fill, whatever its colors are, but `queryRenderedFeatures` finds its features.
 */
function isInvisibleFill({styleLayer, zoom, patternTint}: GeometryStyle, useZoomPaint: boolean): boolean {
  const opacity = getCompiledStyleProperty(styleLayer, 'fill-opacity');
  if (!opacity || opacity.isFeatureDependent) {
    return false;
  }
  const bucket = getZoomBucket(zoom);
  // Paint at the zoom of each frame changes to the value of the next step. Paint in attributes keeps the
  // value of this step.
  const nextBucket = bucket + STYLE_ZOOM_STEP;
  const followsZoom = useZoomPaint || Boolean(patternTint);
  const stops = opacity.zoomStops.filter(stop => stop > bucket && stop < nextBucket);
  return [bucket, ...(followsZoom ? [...stops, nextBucket] : [])].every(
    zoomInStep => opacity.evaluate(zoomInStep) === 0
  );
}

/** Whether a fill or line needs paint, or its translation, at the viewport zoom. */
function hasZoomPaint(styleLayer: GeometryStyle['styleLayer']): boolean {
  const isZoomDependent = (name: string) =>
    styleLayer.paint?.[name] !== undefined &&
    getCompiledStyleProperty(styleLayer, name)?.isZoomDependent;
  return (
    GEOMETRY_PAINT_PROPERTIES.some(isZoomDependent) ||
    Boolean(isZoomDependent(`${styleLayer.type}-translate`))
  );
}

/** How many vertex attributes the extensions of deck.gl with an `initializeState` add to a line. */
const EXTENSION_ATTRIBUTES: Record<string, (options: any) => number> = {
  BrushingExtension: () => 1,
  CollisionFilterExtension: () => 1,
  DataFilterExtension: ({filterSize, categorySize, fp64}) =>
    (filterSize ? (fp64 ? 2 : 1) : 0) + (categorySize ? 1 : 0),
  FillStyleExtension: () => 0,
  MaskExtension: () => 0,
  PathStyleExtension: ({dash, highPrecisionDash, offset}) =>
    [dash, highPrecisionDash, offset].filter(Boolean).length
};

/**
 * The number of vertex attributes that the extensions of the application add to a line. An extension
 * adds them in its `initializeState`. One that is not from deck.gl counts as two if it has this method.
 */
export function countExtensionAttributes(extensions: LayerExtension[] = []): number {
  return extensions.reduce((count, extension) => {
    if (extension.initializeState === LayerExtension.prototype.initializeState) {
      return count;
    }
    const {extensionName} = extension.constructor as typeof LayerExtension;
    return count + (EXTENSION_ATTRIBUTES[extensionName]?.(extension.opts) ?? 2);
  }, 0);
}

/**
 * Whether a line has a free vertex attribute. `PathLayer` leaves three. The offset or the blur of each
 * feature, the dashes, and the gradient or the pattern take one each, and the extensions of the
 * application can take the others. The free one is for paint that depends on both the features and the
 * zoom, and for the style layer of each feature: a line without it draws alone.
 */
function hasFreeAttribute(style: GeometryStyle, applicationAttributes = 0): boolean {
  const {lineOffset, lineBlur, lineDash, lineGradient, pattern} = style;
  const used = [lineOffset || typeof lineBlur?.value === 'function', lineDash, lineGradient || pattern];
  return !style.isLine || used.filter(Boolean).length + applicationAttributes < 3;
}

/**
 * Whether a geometry style can use paint from the texture. A line that has no free vertex attribute
 * for paint that depends on both the features and the zoom takes the paint of the zoom step.
 */
function canUseZoomPaint(
  style: GeometryStyle,
  webgpu = false,
  applicationAttributes = 0
): boolean {
  // Keep static attribute batches on their existing WebGPU path.
  if (webgpu && (style.lineDash || typeof style.lineWidth.value === 'function' ||
    typeof style.lineColor.value === 'function' || typeof style.fillColor.value === 'function') &&
    !hasZoomPaint(style.styleLayer)) {
    return false;
  }
  // The colors of a patterned fill are those of its images.
  if (style.isFill && style.styleLayer.paint?.['fill-pattern'] !== undefined) {
    return false;
  }
  return (
    hasFreeAttribute(style, applicationAttributes) ||
    !Object.values(getNextGeometryPaint(style)).some(Boolean)
  );
}

/**
 * Keeps otherwise invisible geometry if its paint can appear before the next step. A line whose
 * width is 0 at this zoom step, and which draws at the next step or the previous one, is kept for
 * that step (see `renderSubLayers`). One that draws at neither, as many lines do below the zoom
 * where their width starts, is left out.
 */
function keepGeometryPaint(style: GeometryStyle): void {
  if (style.deferredPaint !== undefined) {
    return;
  }
  style.deferredPaint = null;
  const testFill = style.isFill && !style.drawsFill;
  const testLine = !style.drawsLines && (style.isLine || style.lineWidth.value === 1);
  if (!testFill && !testLine) {
    return;
  }
  /** Evaluates an adjacent step with the same style and feature state as this one. */
  const paintAt = (step: number) =>
    getGeometryPaint(
      style.styleLayer, step, undefined, style.featureState, hasLineImage(style)
    );
  const bucket = getZoomBucket(style.zoom);
  const next = paintAt(bucket + STYLE_ZOOM_STEP);
  const fill = testFill && !isTransparent(next.fillColor);
  let line =
    testLine &&
    (style.lineWidth.value !== 0 || next.lineWidth.value !== 0) &&
    (!isTransparent(style.lineColor) || !isTransparent(next.lineColor));
  if (!line && style.isLine && style.lineWidth.value === 0) {
    // The previous width keeps the batch stable. Only the current and next paint affect visibility.
    const previous = paintAt(bucket - STYLE_ZOOM_STEP);
    line = previous.lineWidth.value !== 0 && !isTransparent(previous.lineColor);
  }
  if (fill || line) {
    style.deferredPaint = {fill, line};
  }
}

/**
 * The key under which consecutive style layers can draw as one sublayer, or null when this one
 * draws alone. Style layers share a sublayer when everything deck.gl applies to a whole layer is
 * the same: a fill without an outline, or a line's cap, join and miter limit. A fill with an
 * outline draws alone, its fill and then its outline: a batch would draw all of its fills before
 * or after all of its outlines, and then hide a later layer's outline below an earlier layer's fill,
 * or draw an earlier layer's outline over a later layer's fill. Solid and dashed
 * lines share a sublayer: the solid ones draw with the dashes of `SOLID_DASH`. So do lines with the
 * same blur, which is a uniform. Lines with an offset, a gap or a blur of each feature, and fills with
 * a pattern or a translation, draw alone.
 */
function getBatchKey(style: GeometryStyle, webgpuZoomPaint = false): string | null {
  const key = getBatchShapeKey(style);
  // On WebGPU a batch takes paint from the texture only when all of its styles can (see
  // `createGeometrySubLayer`). Keep the styles that cannot out of batches with those that can,
  // so that one of them does not stop the others from following the zoom.
  return key !== null && webgpuZoomPaint && !canUseZoomPaint(style, true) ? `${key}-attributes` : key;
}

function getBatchShapeKey(style: GeometryStyle): string | null {
  if (style.isFill) {
    return style.drawsLines || style.deferredPaint?.line || style.hasFillStyle ? null : 'fill';
  }
  if (
    style.lineOffset ||
    typeof style.lineBlur?.value === 'function' ||
    style.lineGradient ||
    style.pattern ||
    style.hasLineTranslate ||
    !style.lineShape
  ) {
    return null;
  }
  // The style value of the blur, as two blurs that are the same at one zoom can differ at the next.
  const blur =
    style.lineBlur === null ? '' : `-blur-${JSON.stringify(style.styleLayer.paint?.['line-blur'])}`;
  return `line-${getLineShapeKey(style.lineShape)}${blur}`;
}

function getLineShapeKey({
  lineCapRounded,
  lineCapSquare,
  lineJointRounded,
  lineMiterLimit,
  lineRoundLimit
}: LineShape): string {
  // Keep the existing sublayer ID suffixes for butt and round caps.
  const cap = lineCapSquare ? 'square' : lineCapRounded;
  if (!lineJointRounded) {
    return `${cap}-false-${lineMiterLimit}`;
  }
  // The shader reads the round limit as a 32-bit float: limits that are equal there share a key.
  const roundLimit = Math.fround(lineRoundLimit);
  // Keep the suffixes of round joins too, which have the default round limit and miter limit.
  const isDefaultRound =
    roundLimit === Math.fround(Number(getStylePropertyDefault('line-round-limit'))) &&
    lineMiterLimit === Number(getStylePropertyDefault('line-miter-limit')) - 1;
  // Without a round limit, the limit is 0 and so is the miter limit.
  return isDefaultRound ? `${cap}-true-0` : `${cap}-true-${lineMiterLimit}-${roundLimit}`;
}

/** Whether features include polygons and lines, per tile content and style layer. */
const geometryKindCache = new WeakMap<any[], {polygons: boolean; lines: boolean; length: number}>();

function getGeometryKinds(features: any[]): {polygons: boolean; lines: boolean} {
  let kinds = geometryKindCache.get(features);
  // Content edited in place is looked at again.
  if (!kinds || kinds.length !== features.length) {
    kinds = {polygons: false, lines: false, length: features.length};
    for (const feature of features) {
      const type = feature.geometry?.type;
      kinds.polygons ||=
        type === 'Polygon' || type === 'MultiPolygon' || type === 'GeometryCollection';
      kinds.lines ||=
        type === 'LineString' || type === 'MultiLineString' || type === 'GeometryCollection';
    }
    geometryKindCache.set(features, kinds);
  }
  return kinds;
}

/**
 * Whether `style` can draw in the same sublayer as `batch`, after it. A sublayer draws its
 * features in order, so a batch draws each style layer's features after the previous one's, as
 * MapLibre draws the style layers in turn. The exception is a line sublayer, which draws polygon
 * outlines before line strings: a style layer's polygons cannot follow an earlier one's lines. A
 * batch has no more style layers than `ZoomPaintExtension` can give their paint.
 */
function canBatch(
  batch: GeometryStyle[],
  style: GeometryStyle,
  key: string | null,
  webgpuZoomPaint = false
): boolean {
  if (
    batch.length === 0 ||
    batch.length === MAX_ZOOM_PAINT_PARTS ||
    key === null ||
    getBatchKey(batch[0], webgpuZoomPaint) !== key
  ) {
    return false;
  }
  return !(
    style.isLine &&
    getGeometryKinds(style.features).polygons &&
    batch.some(part => getGeometryKinds(part.features).lines)
  );
}

type FeatureBatch = {
  parts: any[][];
  /** Each part's length when the batch was made: parts edited in place are batched again. */
  lengths: number[];
  data: any[];
  partIndices: Uint16Array;
};

/** The latest concatenated features per tile content and batch. */
const featureBatchCache = new WeakMap<any[], Map<string, FeatureBatch>>();

/**
 * The features of a batch's style layers, in order, and the index of the style layer each one
 * belongs to. The result is reused while every style layer's features are unchanged, so deck.gl
 * does not re-tessellate the batch at every zoom step.
 */
function getFeatureBatch(tileFeatures: any[], id: string, parts: any[][]): FeatureBatch {
  let byId = featureBatchCache.get(tileFeatures);
  if (!byId) {
    byId = new Map();
    featureBatchCache.set(tileFeatures, byId);
  }
  const cached = byId.get(id);
  if (
    cached &&
    cached.parts.length === parts.length &&
    cached.parts.every(
      (features, index) => features === parts[index] && cached.lengths[index] === features.length
    )
  ) {
    return cached;
  }
  const data = parts.flat();
  const partIndices = new Uint16Array(data.length);
  let start = 0;
  parts.forEach((features, index) => {
    partIndices.fill(index, start, start + features.length);
    start += features.length;
  });
  const batch = {parts, lengths: parts.map(features => features.length), data, partIndices};
  byId.set(id, batch);
  return batch;
}

/**
 * One accessor for the features of several style layers: a constant when every style layer's
 * value is the same constant, otherwise a function that applies each feature's own style layer's
 * accessor. Its update trigger changes when any style layer's value or trigger changes.
 */
export function mergeStyleAccessors<T>(
  accessors: StyleAccessor<T>[],
  partIndices: ArrayLike<number>
): {value: T | ((feature: any, info: {index: number}) => T); updateTrigger?: unknown} {
  if (accessors.length === 1) {
    return accessors[0];
  }
  const values = accessors.map(accessor => accessor.value);
  // Tagged, so that a constant and a per-feature trigger of the same text differ.
  const keys = accessors.map(accessor =>
    typeof accessor.value === 'function'
      ? `f:${JSON.stringify(accessor.updateTrigger ?? null)}`
      : `c:${JSON.stringify(accessor.value)}`
  );
  if (values.every(value => typeof value !== 'function') && keys.every(key => key === keys[0])) {
    return {value: values[0] as T};
  }
  return {
    value: (feature: any, {index}: {index: number}) => {
      const value = values[partIndices[index]];
      return typeof value === 'function' ? (value as (feature: any) => T)(feature) : value;
    },
    updateTrigger: keys.join('|')
  };
}

/**
 * Whether a tile cuts the lines and polygons of a style layer at its edges. On a globe and in a projected
 * view, features that end at the edges, without a buffer, are not cut (see `GlobeTileClipExtension`).
 */
function isCutAtTileEdges(props: any, styleLayer: BasemapStyleLayer): boolean {
  return (
    !(props.globeTile || props.projectedTile) ||
    (props.hasTileBuffer ??
      hasTileBuffer(getTileFeatures(props.data) as any[], styleLayer['source-layer']))
  );
}

/** The props that cut the lines and polygons of a style layer in a projected view. */
function getProjectedTileClipProps(props: any, styleLayer: BasemapStyleLayer) {
  return {
    projectedTile: props.projectedTile,
    hasProjectedTileBuffer: isCutAtTileEdges(props, styleLayer)
  };
}

/**
 * The sublayer for one fill or line style layer, or for consecutive style layers that share a
 * batch key (see `getBatchKey`), drawn one after another.
 */
function createGeometrySubLayer({
  props,
  styles: allStyles,
  mode,
  idSuffix = ''
}: {
  props: any;
  styles: GeometryStyle[];
  mode: BasemapMode;
  idSuffix?: string;
}) {
  // Paint that is the same for all features of a style layer is taken from a texture (see
  // `ZoomPaintExtension`). Composite paint blends two attributes using factors from that texture.
  // Patterned fills keep their paint in attributes.
  const zoomPaintContext = props[ZOOM_PAINT_CONTEXT] as ZoomPaintContext | null | undefined;
  const useZoomPaint = Boolean(
    zoomPaintContext &&
    (props[WEBGPU_DEVICE]
      ? allStyles.every(style => canUseZoomPaint(style, true, props[APPLICATION_ATTRIBUTES])) &&
        allStyles.some(({styleLayer}) => hasZoomPaint(styleLayer))
      : canUseZoomPaint(allStyles[0], false, props[APPLICATION_ATTRIBUTES]))
  );
  if (useZoomPaint) {
    allStyles.forEach(keepGeometryPaint);
  }
  // Without the texture, style layers that draw nothing at the bucket zoom are left out.
  const styles = allStyles.filter(
    style => style.drawsFill || style.drawsLines || (useZoomPaint && style.deferredPaint)
  );
  if (styles.length === 0) {
    return null;
  }
  const [first] = styles;
  // A batch draws lines when any of its style layers does, or keeps lines at width 0. A sublayer
  // kept only for deferred paint is hidden while its paint draws nothing at the viewport zoom.
  const drawsFill = styles.some(
    style => style.drawsFill || (useZoomPaint && style.deferredPaint?.fill)
  );
  const drawsLines = styles.some(
    style => style.drawsLines || (useZoomPaint && style.deferredPaint?.line)
  );
  const deferredZoomPaint =
    useZoomPaint && !styles.some(style => style.drawsFill || style.drawsLines);
  const {
    isFill,
    lineShape,
    lineOffset,
    depthTest,
    lineBlur,
    hasFillStyle,
    hasLineTranslate,
    pattern,
    lineGradient,
    linePatternWidth,
    lineReach,
    lineCornerOffset,
    zoom
  } = first;
  const linePattern = isFill ? undefined : pattern;
  if (!drawsFill && !drawsLines) {
    return null;
  }
  const baseProps = getSubLayerBaseProps(props);
  const tileClipExtension = props.globeTile
    ? GLOBE_TILE_CLIP_EXTENSION
    : props.projectedTile
      ? PROJECTED_TILE_CLIP_EXTENSION
      : null;
  const tileExtensions = tileClipExtension
    ? [...(baseProps.extensions || []), tileClipExtension]
    : baseProps.extensions;
  // The tile's content keys the batches of its features.
  const tileFeatures = getTileFeatures(props.data) as any[];
  // A batch is named after all of its style layers (see `getStyleSubLayerId`).
  const styleLayerIds =
    styles.length === 1 ? first.styleLayer.id : styles.map(style => style.styleLayer.id);
  const {data, partIndices} =
    styles.length === 1
      ? {data: first.features, partIndices: []}
      : getFeatureBatch(
          tileFeatures,
          JSON.stringify(styleLayerIds),
          styles.map(style => style.features)
        );
  const merge = <T>(get: (style: GeometryStyle) => StyleAccessor<T>) =>
    mergeStyleAccessors(styles.map(get), partIndices);
  const zoomPaint =
    zoomPaintContext && useZoomPaint
      ? zoomPaintContext.get(styles.map(style => style.styleLayer), hasLineImage(first))
      : null;
  const perFeature = <T>(accessor: StyleAccessor<T>, constant: T): StyleAccessor<T> =>
    zoomPaint && typeof accessor.value !== 'function' ? {value: constant} : accessor;
  const fillColor = merge(style => perFeature(style.fillColor, TRANSPARENT_COLOR));
  const lineColor = merge(style => perFeature(style.lineColor, TRANSPARENT_COLOR));
  // The width attribute scales the texture's width of its style layer, which is 1 where it is per
  // feature.
  const lineWidth = merge(style => perFeature(style.lineWidth, 1));
  const nextPaint = zoomPaint
    ? styles.map(getNextGeometryPaint)
    : [];
  const hasComposite = nextPaint.some(paint => Object.values(paint).some(Boolean));
  /** Merges upper endpoint attributes with the current value for parts that do not blend. */
  const mergeNext = <T>(
    next: (paint: (typeof nextPaint)[number]) => StyleAccessor<T> | undefined,
    current: (style: GeometryStyle) => StyleAccessor<T>,
    constant: T
  ) =>
    mergeStyleAccessors(
      styles.map(
        (style, index) =>
          (nextPaint[index] && next(nextPaint[index])) ?? perFeature(current(style), constant)
      ),
      partIndices
    );
  const nextLineWidth = mergeNext(paint => paint.lineWidth, style => style.lineWidth, 1);
  const nextLineColor =
    mergeNext(paint => paint.lineColor, style => style.lineColor, TRANSPARENT_COLOR);
  const nextFillColor = hasComposite && isFill
    ? mergeNext(paint => paint.fillColor, style => style.fillColor, TRANSPARENT_COLOR)
    : undefined;
  // A line with an offset draws alone.
  const nextLineOffset = nextPaint[0]?.lineOffset ?? {value: [0, 0, 0]};
  /** Packs each feature's style part and the paint of its lines at the next zoom step. */
  const getNextLinePaint = (feature: any, info: {index: number}) => {
    const get = <T>(value: T | ((feature: any, info: {index: number}) => T)) =>
      typeof value === 'function' ? (value as (feature: any, info: {index: number}) => T)(feature, info) : value;
    return packNextLinePaint(
      partIndices[info.index] ?? 0,
      get(nextLineWidth.value),
      get(nextLineOffset.value),
      get(nextLineColor.value)
    );
  };
  const lineDash = styles.some(style => style.lineDash)
    ? merge(style => style.lineDash ?? SOLID_DASH)
    : null;
  const hasFeatureBlur = typeof lineBlur?.value === 'function';
  const drawsAlone = lineOffset || hasFeatureBlur || lineGradient || linePattern ||
    !hasFreeAttribute(first, props[APPLICATION_ATTRIBUTES]);
  const zoomPaintExtension = hasComposite
    ? COMPOSITE_ZOOM_PAINT_EXTENSION
    : drawsAlone
      ? SINGLE_STYLE_ZOOM_PAINT_EXTENSION
      : ZOOM_PAINT_EXTENSION;

  // The texture has the values that are the same for all features: the attribute is 0 for them.
  const getOffset = getLineOffsetAccessor(first, Boolean(zoomPaint));
  // MapLibre fades a line's edges, over its blur and a device pixel, from half a device pixel past
  // the line: a line narrower than a pixel still draws, fainter. `LineBlurExtension` draws that
  // fade, without a blur too, and `LineOffsetExtension` that of a line with a `lineOffset`;
  // deck.gl draws lines without antialiasing aliased, and drops most of a line narrower than a
  // pixel. A fill's outline is MapLibre's aliased 1 device pixel line, drawn as a line primitive by
  // `FillOutlineLayer`.
  const fadesLines = drawsLines && !isFill;
  const drawsOutline = drawsLines && isFill;
  const subLayerTypes = zoomPaint && isFill && props[WEBGPU_DEVICE]
    ? (drawsOutline ? ZOOM_PAINT_OUTLINED_FILL_SUBLAYER_PROPS : ZOOM_PAINT_FILL_SUBLAYER_PROPS)
    : (drawsOutline ? FILL_OUTLINE_SUBLAYER_PROPS : undefined);
  // Avoid a second WebGL program link. The first component of getPathTile
  // selects style part zero, so other paint layouts keep their stroke shader.
  const shareOutline = drawsOutline && props.mapFills && !props[WEBGPU_DEVICE] && styles.length === 1 &&
    !hasFillStyle && !hasComposite && baseProps.extensions?.length === 1 &&
    baseProps.extensions[0] === TILE_CLIP_EXTENSION;
  // `line-translate` takes the extension of `fill-translate`, which moves any vertex.
  const translatesLine = !isFill && hasLineTranslate;
  // LineOffsetExtension draws the joins of an offset line. The default miter limit is reachable, so
  // sharp turns of other lines still need the shape shader to change the join to a flip bevel.
  // A round join whose miter is shorter than `line-round-limit` is that miter. The shape shader bevels
  // it when it is longer than the miter limit, which only a round limit above that limit allows.
  const hasRoundLimit = Boolean(fadesLines && lineShape?.lineRoundLimit && !lineOffset);
  const needsLineShape =
    fadesLines && lineShape &&
    (lineShape.lineCapSquare ||
      (!lineOffset && !lineShape.lineJointRounded && lineShape.lineMiterLimit + 1 < MAX_LINE_SHAPE_MITER_RATIO) ||
      (hasRoundLimit && lineShape.lineRoundLimit > lineShape.lineMiterLimit + 1));
  const linePatternProps =
    linePattern && linePatternWidth
      ? {
          ...getLinePatternProps(linePattern, zoom),
          getLinePatternWidth: linePatternWidth.value
        }
      : null;
  const geometryExtensions =
    lineDash || lineOffset || fadesLines || zoomPaint || translatesLine
      ? [
          ...(tileExtensions || []),
          ...(lineOffset ? [OFFSET_EXTENSION] : []),
          ...(lineDash ? [LINE_DASH_EXTENSION] : []),
          // Before the fade, which widens the stroke once its width is final.
          ...(zoomPaint ? [zoomPaintExtension] : []),
          ...(fadesLines && !lineOffset
            ? [hasFeatureBlur ? LINE_BLUR_PER_FEATURE_EXTENSION : LINE_BLUR_EXTENSION]
            : []),
          ...(needsLineShape ? [LINE_SHAPE_EXTENSION] : []),
          ...(hasRoundLimit ? [LINE_ROUND_LIMIT_EXTENSION] : []),
          ...(lineGradient ? [LINE_GRADIENT_EXTENSION] : []),
          ...(linePatternProps
            ? [
                typeof linePatternProps.getLinePatternFades === 'function'
                  ? LINE_PATTERN_PER_FEATURE_FADE_EXTENSION
                  : LINE_PATTERN_EXTENSION
              ]
            : []),
          ...(translatesLine ? [FILL_TRANSLATE_EXTENSION] : [])
        ]
      : null;
  // `fill-pattern` and `fill-translate` add their extensions to these, so an outlined fill keeps
  // its outline's.
  const fillStyleProps =
    isFill && hasFillStyle
      ? getFillStyleProps(
          first.styleLayer,
          zoom,
          mode,
          geometryExtensions ?? tileExtensions,
          pattern,
          first.patternTint
        )
      : {};

  const isInvisible = styles.every(style => isInvisibleFill(style, useZoomPaint));

  const layerProps = {
    ...baseProps,
    id: `${getStyleSubLayerId(props.id, styleLayerIds)}${idSuffix}`,
    [STYLE_LAYER_IDS]: styles.map(style => style.styleLayer.id),
    [STYLE_LAYER_PARTS]: styles.length === 1 ? null : partIndices,
    data,
    stroked: drawsLines,
    filled: drawsFill,
    // Keep a separate outline color next to its own tile fill. At a shared edge a
    // later tile's fill can cover the previous outline when the view is tilted.
    ...(props.mapFills && drawsFill && isFill && !hasFillStyle && styles.length === 1 &&
      (!drawsLines || first.styleLayer.paint?.['fill-outline-color'] === undefined)
      ? {mapFill: true} : {}),
    ...(isInvisible ? {isInvisible} : {}),
    // A fill's line strings draw only as its 1 pixel outline.
    drawsLineStrings: drawsLines,
    isFill,
    getFillColor: isFill ? (fillColor.value as any) : [0, 0, 0, 0],
    getLineColor: lineColor.value as any,
    getLineWidth: lineWidth.value as any,
    extensions: geometryExtensions ?? tileExtensions,
    ...(props.globeTile
      ? {
          globeTile: props.globeTile,
          globeCellSize: getGlobeCellSize(tileFeatures, props.globeTile[2]),
          // All style layers of a batch are cut.
          hasGlobeTileBuffer: isCutAtTileEdges(props, first.styleLayer)
        }
      : {}),
    ...(props.projectedTile && getProjectedTileClipProps(props, first.styleLayer)),
    ...(subLayerTypes ? {
      _subLayerProps: shareOutline
        ? {...subLayerTypes, 'polygons-stroke': zoomPaint ? ZOOM_PAINT_TILE_OUTLINE : TILE_OUTLINE}
        : subLayerTypes
    } : {}),
    ...(zoomPaint
      ? {
          zoomPaint,
          // Invisible retained paint is skipped in drawing, picking and highlighting.
          ...(deferredZoomPaint ? {deferredZoomPaint} : {}),
          ...(hasComposite
            ? {
                zoomPaintBucket: getZoomBucket(zoom),
                getNextLinePaint,
                ...(nextFillColor ? {getNextFillColor: nextFillColor.value} : {})
              }
            : {}),
          getStylePart:
            styles.length === 1
              ? 0
              : (_feature: any, {index}: {index: number}) => partIndices[index]
        }
      : {}),
    lineAntialiasing: fadesLines,
    // `LineBlurExtension` takes the blur that is the same for all features from the texture too.
    ...(fadesLines && !lineOffset
      ? {getBlur: lineBlur ? perFeature(lineBlur, 0).value : 0}
      : {}),
    ...fillStyleProps,
    ...(lineGradient
      ? {
          lineGradientImage: lineGradient.image,
          textureParameters: lineGradient.textureParameters,
          getLineClip
        }
      : {}),
    ...(lineReach
      ? {
          linePixelSize: getPathPixelSize(
            props.tile.index.z, zoom, baseProps.coordinateSystem === 'lnglat'
          ),
          getLineReach: lineReach.value,
          ...(lineCornerOffset && {getLineCornerOffset: lineCornerOffset.value})
        }
      : {}),
    ...linePatternProps,
    ...(translatesLine
      ? getTranslateProps(first.styleLayer, zoom, 'line')
      : {}),
    ...(getOffset ? {getOffset: getOffset.value} : {}),
    ...(lineDash
      ? {
          getLineDash: lineDash.value as any,
          lineDashZoom: Math.floor(zoom),
          lineDashCornerPixels: getCornerPixels(props.tile.index.z, zoom)
        }
      : {}),
    updateTriggers: {
      getFillColor: isFill ? fillColor.updateTrigger : undefined,
      // The group's accessors change with its features, which are new data in that case.
      ...(pattern ? getFillPatternUpdateTriggers(zoom) : {}),
      getLineColor: lineColor.updateTrigger,
      getLineWidth: lineWidth.updateTrigger,
      ...(hasComposite
        ? {
            getNextLinePaint: [nextLineWidth, nextLineColor, nextLineOffset].map(
              accessor => accessor.updateTrigger
            ),
            getNextFillColor: nextFillColor?.updateTrigger
          }
        : {}),
      getLineDash: lineDash?.updateTrigger,
      getOffset: getOffset?.updateTrigger,
      getBlur: lineBlur?.updateTrigger,
      getLinePattern: linePattern ? Math.floor(zoom) : undefined,
      getLinePatternFades: linePattern ? Math.floor(zoom) : undefined,
      getLinePatternWidth: linePatternWidth?.updateTrigger,
      // The reach reads the offset too.
      getLineReach: lineReach?.updateTrigger
    },
    lineWidthUnits: 'pixels',
    lineWidthMinPixels: 0,
    lineCapRounded: false,
    lineJointRounded: false,
    ...lineShape,
    ...(lineShape ? getPathShapeProps(lineShape) : {}),
    getPointRadius: 0,
    pointRadiusMinPixels: 0,
    parameters: getTileParameters(mode, depthTest)
  };
  // The paint that these extensions evaluate at each frame changes with the zoom step in a terrain cover.
  const followsZoom = Boolean(
    zoomPaint ||
      (layerProps as FillTranslateExtensionProps).fillTranslateAtZoom ||
      (layerProps as FillPatternFadeProps).fillPatternTintAtZoom
  );
  const layer = getTileGeoJsonLayer(props, layerProps, followsZoom ? zoom : undefined);
  if (layer.props.mapFill) {
    props.mapFills.push(layer);
    return drawsLines ? layer : null;
  }
  return layer;
}

/**
 * The latest features raised to their `fill-extrusion-base`, per tile content and style layer:
 * the paint values they were raised for, the base of each feature, and the raised features.
 */
const raisedFeatureCache = new WeakMap<
  any[],
  WeakMap<BasemapStyleLayer, {key: unknown[]; bases: number[]; features: any[]}>
>();

function raiseCoordinates(coordinates: any, base: number): any {
  if (typeof coordinates[0] === 'number') {
    return [coordinates[0], coordinates[1], base];
  }
  const raised = coordinates.map((child: any) => raiseCoordinates(child, base));
  // A projected view draws the worker's triangles of the polygon at the new height. The corners of
  // its rings are rounded without the vertices that were added for the view.
  setRaisedPolygonSource(raised, coordinates);
  const undivided = getUndividedRing(coordinates);
  if (undivided) {
    setUndividedRing(raised, {...undivided, ring: raiseCoordinates(undivided.ring, base)});
  }
  return raised;
}

function isPolygonFeature(feature: any): boolean {
  const geometryType = feature.geometry?.type;
  return geometryType === 'Polygon' || geometryType === 'MultiPolygon';
}

/**
 * Returns the features with their polygons raised to `fill-extrusion-base`: deck.gl extrudes a
 * polygon from its own `z` by `getElevation`. Features with a base of 0 are returned as they are,
 * and so is the array when every base is 0. The result is reused while the base of each feature
 * is unchanged, also when the paint changes: a height transition changes the paint at each frame,
 * and new data makes deck.gl tessellate every polygon again.
 */
function getRaisedFeatures(
  features: any[],
  styleLayer: BasemapStyleLayer,
  base: StyleAccessor<number>
): any[] {
  const {value} = base;
  if (value === 0) {
    return features;
  }
  const key = [
    styleLayer.paint?.['fill-extrusion-base'],
    styleLayer.paint?.['fill-extrusion-height'],
    typeof value === 'function' ? base.updateTrigger : value
  ];
  let byStyleLayer = raisedFeatureCache.get(features);
  if (!byStyleLayer) {
    byStyleLayer = new WeakMap();
    raisedFeatureCache.set(features, byStyleLayer);
  }
  const cached = byStyleLayer.get(styleLayer);
  if (cached && cached.key.every((entry, index) => entry === key[index])) {
    return cached.features;
  }

  const bases = features.map(feature =>
    isPolygonFeature(feature) ? (typeof value === 'function' ? value(feature) : value) : 0
  );
  if (cached && cached.bases.every((featureBase, index) => featureBase === bases[index])) {
    cached.key = key;
    return cached.features;
  }
  let raisedAny = false;
  const raised = features.map((feature, index) => {
    const featureBase = bases[index];
    if (featureBase === 0) {
      return feature;
    }
    raisedAny = true;
    const geometry = {
      ...feature.geometry,
      coordinates: raiseCoordinates(feature.geometry.coordinates, featureBase)
    };
    const raisedFeature = setFeatureOrigin({...feature, geometry}, feature);
    // A data-driven `fill-extrusion-pattern` keeps the images of the feature for its copy.
    setPatternFeatureSource(raisedFeature, feature);
    return raisedFeature;
  });
  const result = raisedAny ? raised : features;
  byStyleLayer.set(styleLayer, {key, bases, features: result});
  return result;
}

function getExtrusionBounds(height: unknown, base: unknown): [number, number] {
  const top = Math.max(0, Number(height ?? 0) || 0);
  return [Math.min(Math.max(0, Number(base ?? 0) || 0), top), top];
}

type ExtrusionSubLayerOptions = {
  props: any;
  /** On a map, extrusions share one depth bias. */
  mode?: BasemapMode;
  depthTest: DepthTest;
  styleLayer: BasemapStyleLayer;
  features: any[];
  zoom: number;
  light?: FillExtrusionLight;
  /** The feature states the style layer's paint reads, if it reads any. */
  featureState?: FeatureStateLookup;
  /** The sprites of `fill-extrusion-pattern`. */
  spriteAtlases?: SpriteAtlas[] | null;
};

/**
 * How `fill-extrusion-rounded-corner-distance` rounds the buildings of a tile, or null if it does
 * not. The style specification has no expressions for it.
 */
function getCornerRounding(
  {layout}: BasemapStyleLayer,
  {tile, coordinateSystem}: {tile: {index: CornerRounding['tile']}; coordinateSystem?: string}
): CornerRounding | null {
  const distance = layout?.['fill-extrusion-rounded-corner-distance'];
  if (typeof distance !== 'number' || !(distance > 0)) {
    return null;
  }
  const {x, y, z} = tile.index;
  return {distance, tile: {x, y, z}, isLngLat: coordinateSystem !== 'cartesian'};
}

/**
 * Draws a `fill-extrusion` style layer. With `fill-extrusion-pattern`, it draws a sublayer per
 * sprite of the features' images (see `getFillPatternGroups`), and nothing for features whose
 * image is in no loaded sprite, as in MapLibre GL JS; it draws nothing while the sprites load.
 */
function createExtrusionSubLayers(options: ExtrusionSubLayerOptions) {
  const {styleLayer, features, zoom, spriteAtlases} = options;
  if (styleLayer.paint?.['fill-extrusion-pattern'] === undefined) {
    return createExtrusionSubLayer(options);
  }
  const groups = getFillPatternGroups(
    features,
    styleLayer,
    zoom,
    spriteAtlases,
    'fill-extrusion-pattern'
  );
  return groups.map(pattern =>
    createExtrusionSubLayer({...options, features: pattern.features}, pattern)
  );
}

/**
 * Draws a `fill-extrusion` style layer as extruded polygons, from `fill-extrusion-base` to
 * `fill-extrusion-height`, in meters. A `fill-extrusion-opacity` that depends on the feature is the
 * alpha of the fill color; another one is that of the layer. As in MapLibre, the alpha of
 * `fill-extrusion-color` is ignored. With a `pattern`, the roofs and walls draw its images in place of
 * `fill-extrusion-color`, shaded by the light.
 *
 * As in MapLibre, only the closest surface gets a color with an opacity below 1 and with a
 * pattern, whose images can be translucent (see `ExtrusionDepthExtension`): through a transparent
 * pixel, the map below shows, and not the buildings behind.
 */
function createExtrusionSubLayer(
  {
    props,
    mode,
    depthTest,
    styleLayer,
    features,
    zoom,
    light = DEFAULT_FILL_EXTRUSION_LIGHT,
    featureState
  }: ExtrusionSubLayerOptions,
  pattern?: FillPatternGroup
) {
  const paint = getPaint(styleLayer, zoom);
  const hasFeatureOpacity = Boolean(
    getCompiledStyleProperty(styleLayer, 'fill-extrusion-opacity')?.isFeatureDependent
  );
  const base = getStyleAccessor(
    styleLayer,
    ['fill-extrusion-height', 'fill-extrusion-base'],
    zoom,
    ([height, baseValue]) => getExtrusionBounds(height, baseValue)[0],
    featureState
  );
  const elevation = getStyleAccessor(
    styleLayer,
    ['fill-extrusion-height', 'fill-extrusion-base'],
    zoom,
    ([height, baseValue]) => {
      const [bottom, top] = getExtrusionBounds(height, baseValue);
      return top - bottom;
    },
    featureState
  );
  const baseProps = getSubLayerBaseProps(props);
  // `fill-extrusion-translate` moves the whole extrusion, walls and roof, on the ground.
  const translates = styleLayer.paint?.['fill-extrusion-translate'] !== undefined;

  const cornerRounding = getCornerRounding(styleLayer, props);
  // Rounded corners need a new sublayer for another distance and for another light: deck.gl reads
  // the polygons again only for new data, and adds an extension's attributes only to a new layer.
  const id = [
    getStyleSubLayerId(props.id, styleLayer.id),
    ...(cornerRounding
      ? ['rounded', cornerRounding.distance, props.extrusionLighting ?? 'style']
      : [])
  ].join('-');
  const mirrored = isMirroringMatrix(props.modelMatrix);
  const deckLighting = props.extrusionLighting === 'deck';
  // A pattern's colors come from the style light's shading (see `FILL_EXTRUSION_PATTERN`), so a
  // patterned extrusion keeps the style light, also with deck.gl lights.
  const styleLighting = !deckLighting || Boolean(pattern);
  const wallOcclusion = getWallOcclusionValues(WALL_OCCLUSION_PROPERTIES.map(name => paint[name]));
  // As in MapLibre, the shaders have the ambient occlusion only if it can show. A value that depends on the
  // zoom can show at another zoom: another extension makes deck.gl compute all attributes again.
  const hasWallOcclusion = WALL_OCCLUSION_PROPERTIES.every(
    (name, index) =>
      wallOcclusion[index] > 0 || getCompiledStyleProperty(styleLayer, name)?.isZoomDependent
  );
  const lightingExtension = getLightingExtension({
    smoothWalls: Boolean(cornerRounding),
    hasPattern: Boolean(cornerRounding && pattern),
    wallOcclusion: hasWallOcclusion
  });
  const opacityByZoom = getExtrusionOpacityByZoom(styleLayer);
  // In a step in which the opacity does not change, opaque extrusions need no depth pass.
  const changesOpacity =
    opacityByZoom &&
    new Set(getZoomsInStep(styleLayer, 'fill-extrusion-opacity', zoom).map(opacityByZoom)).size > 1;
  // As for raster tiles: deck.gl draws with `opacity ** (1 / 2.2)`.
  const layerOpacity = changesOpacity || hasFeatureOpacity ? 1 : paint['fill-extrusion-opacity'] ?? 1;
  const opacity = (baseProps.opacity ?? 1) * layerOpacity ** 2.2;
  // The light shades the color of the zoom.
  const colorAtZoom =
    pattern || !styleLighting || !props[CAN_USE_EXTRUSION_TINT] ? null : getExtrusionColorByZoom(styleLayer);
  // A pattern's images supply the colors, and the light multiplies them. A color that depends on the
  // zoom multiplies white.
  const isWhite = Boolean(pattern || colorAtZoom);
  const color = getStyleAccessor(
    styleLayer,
    [
      ...(isWhite ? [] : ['fill-extrusion-color']),
      ...(hasFeatureOpacity ? ['fill-extrusion-opacity'] : [])
    ],
    zoom,
    values => {
      const rgb = isWhite ? OPAQUE_WHITE : values[0] ?? DEFAULT_COLOR;
      return getExtrusionColor(rgb, hasFeatureOpacity ? values[values.length - 1] : 1);
    },
    featureState
  );
  // The colors of a style layer that can be translucent draw on the closest surface only.
  const isTranslucent = Boolean(pattern) || hasFeatureOpacity;
  let parameters = EXTRUSION_PARAMETERS;
  if (opacity < 1 || isTranslucent || changesOpacity) {
    parameters = mirrored ? MIRRORED_CLOSEST_SURFACE_PARAMETERS : CLOSEST_SURFACE_PARAMETERS;
  }
  if (mode === 'map' && depthTest !== 'ordered') {
    parameters = {...parameters, depthBias: MAP_EXTRUSION_DEPTH_BIAS};
  }

  return getTileGeoJsonLayer(props, {
    ...baseProps,
    // A patterned sublayer never takes the id of a plain one: deck.gl adds an extension's
    // attributes only to a new layer, so a style that adds a pattern needs a new sublayer.
    id: pattern ? `${id}-pattern-${pattern.atlasIndex}` : id,
    [STYLE_LAYER_IDS]: [styleLayer.id],
    data: getRaisedFeatures(features, styleLayer, base),
    opacity,
    extrusionOpacityAtZoom: changesOpacity ? opacityByZoom : null,
    zoomPaintGeneration: {zoom},
    extrusionGroup: styleLayer.id,
    isExtrusionTranslucent: isTranslucent,
    extruded: true,
    filled: true,
    stroked: false,
    drawsLineStrings: false,
    wireframe: false,
    // On a map, `ClipExtension` cuts the extrusions of a tile.
    ...(props.globeTile ? {tileBox: getTileBoxInLngLat(props.globeTile)} : {}),
    getFillColor: color.value as any,
    getElevation: elevation.value as any,
    updateTriggers: {
      getFillColor: color.updateTrigger,
      // The raised features stay the same data while a height transition changes the paint at
      // each frame (see `getRaisedFeatures`): the paint values make deck.gl update elevations.
      getElevation: [
        elevation.updateTrigger,
        styleLayer.paint?.['fill-extrusion-height'],
        styleLayer.paint?.['fill-extrusion-base']
      ],
      ...(pattern ? getFillPatternUpdateTriggers(zoom) : {})
    },
    getPointRadius: 0,
    pointRadiusMinPixels: 0,
    parameters,
    // Extrusions cast deck.gl shadows, but not those that the style fades out.
    ...(deckLighting || opacity === 0 ? {shadowEnabled: opacity > 0} : {}),
    ...(props.projectedTile && getProjectedTileClipProps(props, styleLayer)),
    extensions: [
      // Always present: a new list of extensions makes deck.gl compute all attributes again, and
      // the opacity can change with the zoom.
      hasFeatureOpacity ? FEATURE_OPACITY_DEPTH_EXTENSION : EXTRUSION_DEPTH_EXTENSION,
      ...(baseProps.extensions || []),
      ...(props.projectedTile ? [PROJECTED_TILE_CLIP_EXTENSION] : []),
      // The pattern before the light, which shades it in the fragment stage on WebGPU.
      ...(pattern ? [EXTRUSION_FILL_PATTERN_EXTENSION] : []),
      ...(styleLighting ? [lightingExtension] : []),
      ...(pattern
        ? [cornerRounding ? SMOOTH_EXTRUSION_PATTERN_EXTENSION : FILL_EXTRUSION_PATTERN_EXTENSION]
        : []),
      ...(translates ? [EXTRUSION_TRANSLATE_EXTENSION] : [])
    ],
    ...(pattern ? getExtrusionPatternProps(pattern, zoom) : {}),
    ...(translates ? getTranslateProps(styleLayer, zoom, 'fill-extrusion') : {}),
    ...(cornerRounding ? {fillExtrusionCornerRounding: cornerRounding} : {}),
    ...(styleLighting
      ? {
          fillExtrusionLight: light,
          fillExtrusionColorAtZoom: colorAtZoom,
          fillExtrusionVerticalGradient: paint['fill-extrusion-vertical-gradient'] ?? true,
          ...(hasWallOcclusion
            ? {
                fillExtrusionWallOcclusion: wallOcclusion,
                fillExtrusionWallOcclusionAtZoom: getWallOcclusionByZoom(styleLayer)
              }
            : {})
        }
      : {})
  });
}

/**
 * The fill color of an extrusion, with its opacity as the alpha. Only an opacity of 0 gives an alpha of 0:
 * such an extrusion hides nothing (see `ExtrusionDepthExtension`).
 */
function getExtrusionColor([r, g, b]: number[], opacity: unknown): [number, number, number, number] {
  const share = Math.min(Math.max(Number(opacity ?? 1), 0), 1);
  return [r, g, b, share > 0 ? Math.max(1, Math.round(share * 255)) : 0];
}

/** `fill-extrusion-color` in 0-1. Its alpha is ignored, as in MapLibre. */
const getExtrusionColorByZoom = createPaintByZoom(['fill-extrusion-color'], ([color]) => [
  ...(color ?? DEFAULT_COLOR).slice(0, 3).map((channel: number) => channel / 255), 1
]);
const getExtrusionOpacityByZoom = createPaintByZoom(
  ['fill-extrusion-opacity'],
  ([opacity]) => opacity ?? 1
);

const WALL_OCCLUSION_PROPERTIES = [
  'fill-extrusion-ambient-occlusion-wall-intensity',
  'fill-extrusion-ambient-occlusion-wall-radius'
];
/** The intensity, 0-1, and the radius in meters, or their defaults. */
const getWallOcclusionValues = ([intensity, radius]: any[]): number[] => [intensity ?? 0, radius ?? 3];
const getWallOcclusionByZoom = createPaintByZoom(WALL_OCCLUSION_PROPERTIES, getWallOcclusionValues);

const lightingExtensions = new Map<string, FillExtrusionLightingExtension>();

/**
 * The light of extrusions with these options. Every extrusion sublayer shares it, so deck.gl does not see
 * their extensions change. For rounded corners (`smoothWalls`), the light goes smoothly around them.
 */
function getLightingExtension(
  options: FillExtrusionLightingExtension['opts']
): FillExtrusionLightingExtension {
  const key = JSON.stringify(options);
  let extension = lightingExtensions.get(key);
  if (!extension) {
    extension = new FillExtrusionLightingExtension(options);
    lightingExtensions.set(key, extension);
  }
  return extension;
}

/** Shared as the extensions of the light. */
const EXTRUSION_DEPTH_EXTENSION = new ExtrusionDepthExtension();
/** For a `fill-extrusion-opacity` that depends on the feature. */
const FEATURE_OPACITY_DEPTH_EXTENSION = new ExtrusionDepthExtension({hidesTransparent: true});
/** `fill-extrusion-pattern`'s walls and light, shared by every patterned extrusion. */
const FILL_EXTRUSION_PATTERN_EXTENSION = new FillExtrusionPatternExtension();
/** For buildings with rounded corners. */
const SMOOTH_EXTRUSION_PATTERN_EXTENSION = new FillExtrusionPatternExtension({smoothWalls: true});

/** The latest evaluated `light` per style `light` object, reused within one zoom step. */
const fillExtrusionLightCache = new WeakMap<
  object,
  {zoomBucket: number; light: FillExtrusionLight}
>();

/**
 * Returns a style's `light` at the stepped zoom, the same object while it is unchanged, so tile
 * sublayers are kept. A style without `light` takes the style spec's default.
 */
export function getFillExtrusionLight(
  styleDefinition: ResolvedBasemapStyle | undefined,
  zoom: number
): FillExtrusionLight {
  const styleLight = styleDefinition?.light;
  if (!styleLight || typeof styleLight !== 'object') {
    return DEFAULT_FILL_EXTRUSION_LIGHT;
  }
  const zoomBucket = getZoomBucket(zoom);
  const cached = fillExtrusionLightCache.get(styleLight);
  if (cached && cached.zoomBucket === zoomBucket) {
    return cached.light;
  }
  const evaluated = evaluateStyleLight(styleLight, zoomBucket);
  const {anchor, position} = evaluated;
  const isNumbers = (value: unknown, length: number): value is number[] =>
    Array.isArray(value) &&
    value.length >= length &&
    value.slice(0, length).every(entry => Number.isFinite(entry));
  // As in MapLibre, a translucent color gives less light.
  const getColor = (value: unknown): [number, number, number] | null => {
    if (!isNumbers(value, 4)) {
      return null;
    }
    const scale = value[3] / 255;
    return [value[0] * scale, value[1] * scale, value[2] * scale];
  };
  const getIntensity = (value: unknown): number | null =>
    Number.isFinite(value) ? Math.min(Math.max(value as number, 0), 1) : null;
  const defaults = DEFAULT_FILL_EXTRUSION_LIGHT;
  // Values of the wrong type (the expression engine passes a constant through) take the default.
  const light: FillExtrusionLight = {
    anchor: anchor === 'map' ? 'map' : 'viewport',
    position: isNumbers(position, 3) ? [position[0], position[1], position[2]] : defaults.position,
    color: getColor(evaluated.color) ?? defaults.color,
    intensity: getIntensity(evaluated.intensity) ?? defaults.intensity,
    ambientColor: getColor(evaluated['ambient-color']),
    ambientIntensity: getIntensity(evaluated['ambient-intensity'])
  };
  fillExtrusionLightCache.set(styleLight, {zoomBucket, light});
  return light;
}

/** deck.gl's `CollisionFilterExtension` supports priorities from -1000 to 1000. */
const COLLISION_PRIORITY_RANGE: [number, number] = [-1000, 1000];

/**
 * Splits the collision priority range into one band per symbol layer, in style order. All labels
 * share one collision group, so a later style layer's band is above an earlier one's: MapLibre
 * places symbol layers from the top of the style down, and `symbol-sort-key` only orders labels
 * within a layer.
 */
function getLabelPriorityRanges(
  styleLayers: BasemapStyleLayer[]
): Map<BasemapStyleLayer, [number, number]> {
  const symbolLayers = styleLayers.filter(layer => layer.type === 'symbol');
  const [min, max] = COLLISION_PRIORITY_RANGE;
  const width = (max - min) / Math.max(symbolLayers.length, 1);
  return new Map(
    symbolLayers.map((layer, index) => [layer, [min + index * width, min + (index + 1) * width]])
  );
}

/** Whether a style layer is drawn from vector tiles: a `symbol` layer only with labels on. */
/**
 * Whether `getBasemapLayers` draws a style layer with these globe toggles: a supported type, with
 * the basemap on, and labels on for a symbol layer. Style visibility and zoom are not checked.
 */
export function isDrawnStyleLayer(
  layer: BasemapStyleLayer,
  globe?: {config?: BasemapGlobeConfig}
): boolean {
  const config = getConfig(globe);
  return (
    config.basemap &&
    SUPPORTED_TYPES.has(layer.type) &&
    (layer.type !== 'symbol' || config.labels)
  );
}

function isVectorStyleLayer(layer: BasemapStyleLayer, config: BasemapLayerConfig): boolean {
  return layer.type === 'symbol'
    ? config.labels
    : layer.type === 'fill' ||
        layer.type === 'fill-extrusion' ||
        layer.type === 'line' ||
        layer.type === 'circle' ||
        layer.type === 'heatmap';
}

/**
 * Whether a source's layers draw from vector tiles: a vector source with tile templates, or a
 * GeoJSON source with data, which is cut into tiles on the client (see `getGeoJsonTileFeatures`).
 */
export function isVectorTileSource(source: BasemapSource | undefined): boolean {
  return source?.type === 'geojson'
    ? isGeoJsonSource(source)
    : Boolean(source?.tiles) && source?.type === 'vector';
}

/** Loads a tile with one of the loaders of its source. */
type LoadVectorTile = (
  tileLoader: StyledMVTLayer,
  tile: TileLoadProps,
  getPriority?: () => number
) => Promise<any>;

/**
 * Loads the tiles of a `sparse` source. A tile that the server does not have is cut from its nearest
 * ancestor (see `SparseTileLoader`). It is then as another tile of the same loader: bytes for the tile
 * worker, or features. `loader` is the loader of the source that gives features.
 */
function getSparseTileLoad(source: BasemapSource, loader: StyledMVTLayer): LoadVectorTile {
  let sparseTiles: SparseTileLoader | undefined;
  const mvtOptions = (loader.props.loadOptions as {mvt?: Record<string, unknown>} | undefined)?.mvt;
  const workerUrl = mvtOptions?.workerUrl;
  const createSparseTiles = () => {
    // The same requests, but the bytes of the tiles. The worker of the app would decode them.
    const bytesLoader = new StyledMVTLayer({
      ...loader.props,
      loaders: [TileBytesLoader],
      loadOptions: {...loader.props.loadOptions, mvt: {...mvtOptions, workerUrl: undefined}}
    } as any);
    bytesLoader.context = loader.context;
    return new SparseTileLoader(source.minzoom ?? 0, tile => bytesLoader.getTileData(tile as TileLoadProps));
  };
  return async (tileLoader, tile, getPriority) => {
    try {
      const data = await tileLoader.getTileData(tile);
      // The server can have a tile now that was missing for an earlier search.
      sparseTiles?.setExists(tile.index);
      return data;
    } catch (error) {
      if (!isMissingTileError(error)) {
        throw error;
      }
      sparseTiles ??= createSparseTiles();
      const sparseTile = await sparseTiles.load(tile.index, tile.signal, getPriority);
      // Without an ancestor, the tile is empty.
      const content = sparseTile?.content ?? null;
      if (!content || (tileLoader !== loader && !workerUrl)) {
        return content;
      }
      if (content.bytes.byteLength === 0) {
        return [];
      }
      const {options} = content;
      const table: any = await parse(content.bytes, VectorTileLoader as any, {
        ...options,
        mvt: {...options.mvt, ...(workerUrl ? {workerUrl} : {})}
      } as any);
      return table.features;
    }
  };
}

/**
 * The `getTileData` of a vector tile source's tileset: `loader` fetches and decodes a vector
 * source's tiles, and a GeoJSON source's tiles are cut from its data, in the same tile-local
 * coordinates. `geoJson` says how: a view that shows latitudes past the edges of Web Mercator
 * tiles, projected or a globe, cuts GeoJSON at them (see `GeoJsonTileOptions`).
 */
export function getVectorTileLoader(
  source: BasemapSource,
  loader: StyledMVTLayer,
  geoJson?: GeoJsonTileOptions,
  fills?: VectorTileFillOptions,
  tileTask?: VectorTileTaskOptions
): (tile: Parameters<StyledMVTLayer['getTileData']>[0]) => Promise<any> {
  if (source.type === 'geojson') {
    return tile => getGeoJsonTileFeatures(source, tile.index, geoJson);
  }
  const loadTile: LoadVectorTile =
    source.sparse === true ? getSparseTileLoad(source, loader) : (tileLoader, tile) => tileLoader.getTileData(tile);
  if (!fills && !tileTask) {
    return tile => loadTile(loader, tile);
  }
  return async tile => {
    const getPriority =
      fills?.getPriority && tile.index ? () => fills.getPriority!(tile.index) : undefined;
    let features: any;
    // In a map view, the tile worker decodes the tile, runs its filters and triangulates its
    // fills, where it can start (see `TileTask`).
    if (tileTask?.enabled() && fills?.target()?.projection === null && getTileTaskPool()) {
      const data = await loadTile(tileTask.loader, tile, getPriority);
      if (!isTileBytes(data)) {
        // A `fetch` of the app's that decodes the tile itself.
        features = data;
      } else {
        const content = await loadTileWithTask(data, tileTask.styleLayers, tile.signal, getPriority, {
          viewZoom: tileTask.zoom?.(),
          sourceMaxZoom: source.maxzoom,
          source
        });
        if (!Array.isArray(content)) {
          return content;
        }
        features = content;
      }
    } else {
      features = await loadTile(loader, tile, getPriority);
    }
    // In a map view and a projected view, the fills of the tile are triangulated in a worker
    // before it is drawn.
    const target = !fills || tile.signal?.aborted ? null : fills.target();
    if (target) {
      const {projection} = target;
      // A projected view draws the densified longitude/latitude features of the tile.
      const fillFeatures =
        projection && Array.isArray(features) && tile.index
          ? getTileFeaturesInLngLat(features, tile.index)
          : features;
      // A projected view also converts the tile's lines and rings in the worker.
      const pathSourceLayers = projection && fills!.pathSourceLayers ? fills!.pathSourceLayers() : undefined;
      await triangulateTileFills(
        fillFeatures,
        fills!.sourceLayers(projection !== null),
        projection,
        pathSourceLayers,
        tile.signal,
        getPriority
      );
    }
    return features;
  };
}

/**
 * Whether a vector source's tiles are decoded and filtered in the tile worker (see `TileTask`),
 * read when each tile starts to load. It is used in a map view only, where `fills.target()` has no
 * projection.
 */
export type VectorTileTaskOptions = {
  /** Whether the tile worker can make the tile's content: false when the app reads it. */
  enabled: () => boolean;
  /** A loader of the source that keeps the tile's bytes (see `TileBytesLoader`). */
  loader: StyledMVTLayer;
  /** The style layers of the source, whose filters the worker runs. */
  styleLayers: () => readonly BasemapStyleLayer[];
  /** The style zoom of the view (see `getTileFilterZooms`), if there is a view. */
  zoom?: () => number | undefined;
};

/**
 * Whether a vector source's tiles have their fills triangulated in a worker (see
 * `triangulateTileFills`), read when each tile has loaded.
 */
export type VectorTileFillOptions = {
  /**
   * Where the tiles are drawn, if a fill can draw the worker's triangles there: in a map view
   * (no projection), or in a projected view (its projection). Null on a globe, which draws the
   * fills from positions that deck.gl cuts and triangulates.
   */
  target: () => {projection: FillProjection | null} | null;
  /**
   * The source layers whose polygons are triangulated, or null for all: those of fill layers and,
   * in a projected view, of extrusions, which draw the worker's triangles there only.
   */
  sourceLayers: (projected: boolean) => ReadonlySet<string> | null;
  /**
   * The source layers whose lines and rings line layers and fill outlines draw, or null for all
   * (see `getPathSourceLayers`). In a projected view, the worker converts their positions too.
   */
  pathSourceLayers?: () => ReadonlySet<string> | null;
  /**
   * The priority of a tile among the tiles that wait for a fill worker, read when a worker is
   * free: the lowest starts first (see `TileCenterPriority`). Without it, tiles start in the
   * order they arrive.
   */
  getPriority?: (index: {x: number; y: number; z: number}) => number;
};

/**
 * The source layers of `source` that its flat fills draw (`fill` layers), or null when such a
 * layer names none. Their polygons are triangulated in a worker (see `VectorTileFillOptions`).
 */
export function getFillSourceLayers(
  styleLayers: readonly BasemapStyleLayer[],
  styleDefinition: ResolvedBasemapStyle,
  source: BasemapSource,
  types: readonly string[] = ['fill']
): Set<string> | null {
  const names = new Set<string>();
  for (const layer of styleLayers) {
    if (!types.includes(layer.type) || styleDefinition.sources?.[layer.source as string] !== source) {
      continue;
    }
    const sourceLayer = layer['source-layer'];
    if (typeof sourceLayer !== 'string') {
      return null;
    }
    names.add(sourceLayer);
  }
  return names;
}

/**
 * The source layers of `source` whose lines and rings path sublayers draw: those of its `line`
 * layers, and of its `fill` layers, which draw outlines. Null when such a layer names none. In a
 * projected view their positions are converted in a worker (see `VectorTileFillOptions`).
 */
export function getPathSourceLayers(
  styleLayers: readonly BasemapStyleLayer[],
  styleDefinition: ResolvedBasemapStyle,
  source: BasemapSource
): Set<string> | null {
  return getFillSourceLayers(styleLayers, styleDefinition, source, ['line', 'fill']);
}

/**
 * The source layers drawn from each vector source, over all of its runs, sorted; `null` for a
 * source with a style layer that names none. Tiles decode only these: OpenMapTiles tiles, for
 * one, carry house numbers and peaks that few styles draw, and points of interest, most of a
 * street-level tile, that a style without them, or with labels off, does not draw.
 */
export function getRunSourceLayers(runs: StyleLayerRun[]): Map<BasemapSource, string[] | null> {
  const names = new Map<BasemapSource, Set<string> | null>();
  for (const run of runs) {
    if (run.type !== 'vector') {
      continue;
    }
    let set = names.has(run.source!) ? names.get(run.source!) : new Set<string>();
    for (const layer of run.styleLayers) {
      const sourceLayer = layer['source-layer'];
      if (typeof sourceLayer !== 'string') {
        set = null;
      }
      set?.add(sourceLayer as string);
    }
    names.set(run.source!, set ?? null);
  }
  return new Map([...names].map(([source, set]) => [source, set ? [...set].sort() : null]));
}

/**
 * The source layers each vector source of a style decodes (see `getRunSourceLayers`). With the
 * basemap off they are those it would draw, so that turning it off and on keeps the tiles.
 */
export function getStyleSourceLayers(
  styleDefinition: ResolvedBasemapStyle,
  globe?: {config?: BasemapGlobeConfig}
): Map<BasemapSource, string[] | null> {
  const config = getConfig(globe);
  const styleLayers = (styleDefinition.layers || []).filter(layer =>
    SUPPORTED_TYPES.has(layer.type)
  );
  return getRunSourceLayers(getStyleLayerRuns(styleLayers, styleDefinition, config));
}

/**
 * The style layers drawn from each vector source of a style, over all of its runs, in style
 * order: the tile worker runs their filters (see `VectorTileTaskOptions`).
 */
export function getStyleSourceStyleLayers(
  styleDefinition: ResolvedBasemapStyle,
  globe?: {config?: BasemapGlobeConfig}
): Map<BasemapSource, BasemapStyleLayer[]> {
  const config = getConfig(globe);
  const styleLayers = (styleDefinition.layers || []).filter(layer =>
    SUPPORTED_TYPES.has(layer.type)
  );
  const bySource = new Map<BasemapSource, BasemapStyleLayer[]>();
  for (const run of getStyleLayerRuns(styleLayers, styleDefinition, config)) {
    if (run.type === 'vector') {
      bySource.set(run.source!, [...(bySource.get(run.source!) || []), ...run.styleLayers]);
    }
  }
  return bySource;
}

/**
 * `loadOptions` for a vector source's tiles, decoding only `sourceLayers` when given. Source
 * layers set in `loadOptions.mvt.layers` are left as they are.
 */
export function getSourceLoadOptions(
  loadOptions: BasemapLoadOptions | undefined,
  sourceLayers: string[] | null | undefined
): BasemapLoadOptions | undefined {
  const mvt = (loadOptions as {mvt?: Record<string, unknown>} | undefined)?.mvt;
  if (!sourceLayers || mvt?.layers) {
    return loadOptions;
  }
  return {...loadOptions, mvt: {...mvt, layers: sourceLayers}} as BasemapLoadOptions;
}

/**
 * Splits the style into runs that draw in style order, as in MapLibre: each background, raster,
 * hillshade and color-relief layer on its own, and consecutive layers of one vector source together, so that a
 * raster layer between two vector layers draws between them. Layers that cannot draw (a source
 * without tiles, labels turned off) do not split a run. Runs do not depend on zoom, so the tile
 * layers keep their ids and tiles when a layer leaves its zoom range. Background, raster,
 * hillshade and color-relief runs have their style layer's id. The first run of a source has the
 * source id as its id, unless such a run already has that id; later runs, and a first run whose source id is
 * taken, add the quoted id of their first style layer.
 *
 * A style layer in `cutBefore` starts a new run, so that deck.gl layers can draw between it and the
 * layers before it (see `BasemapLayerProps.insertLayers`). A cut at a layer that draws nothing
 * applies to the next layer that draws.
 */
export function getStyleLayerRuns(
  styleLayers: BasemapStyleLayer[],
  styleDefinition: ResolvedBasemapStyle,
  config: BasemapLayerConfig = DEFAULT_CONFIG,
  cutBefore: ReadonlySet<BasemapStyleLayer> = new Set()
): StyleLayerRun[] {
  const runs: StyleLayerRun[] = [];
  let cut = false;
  const sourceIds = new Set<string>();
  const reservedIds = new Set([
    ...Object.keys(styleDefinition.sources || {}),
    ...styleLayers.map(layer => layer.id)
  ]);
  const getSource = (layer: BasemapStyleLayer) =>
    layer.source ? styleDefinition.sources?.[layer.source as string] : undefined;
  // deck.gl matches layers by id, so a vector run must not take a background or raster run's id.
  const singleLayerRunIds = new Set(
    styleLayers
      .filter(
        layer =>
          layer.type === 'background' ||
          ((layer.type === 'raster' ||
            layer.type === 'hillshade' ||
            layer.type === 'color-relief') &&
            getSource(layer)?.tiles) ||
          (layer.type === 'raster' && isDrawableImageSource(getSource(layer)))
      )
      .map(layer => layer.id)
  );
  for (const layer of styleLayers) {
    const sourceId = layer.source as string | undefined;
    const source = getSource(layer);
    const runCount = runs.length;
    cut ||= cutBefore.has(layer);
    if (layer.type === 'background') {
      runs.push({type: 'background', id: layer.id, styleLayers: [layer]});
    } else if (layer.type === 'raster') {
      if (source?.tiles || isDrawableImageSource(source)) {
        runs.push({type: 'raster', id: layer.id, sourceId, source, styleLayers: [layer]});
      } else if (isImageSource(source)) {
        const urlName = source.type === 'video' ? 'urls' : 'a url';
        // Logged once per message: the runs are built again on each update.
        log.warn(
          `[BasemapLayer] Skipping raster layer "${layer.id}": ${source.type} source "${sourceId}" needs ${urlName} and four [longitude, latitude] coordinates within the Web Mercator world`
        )();
      } else {
        logBasemapRuntimeEvent('Skipping style layer without resolved tiles', {
          layerId: layer.id,
          sourceId
        });
      }
    } else if (layer.type === 'hillshade' || layer.type === 'color-relief') {
      if (source?.tiles && source.type === 'raster-dem') {
        runs.push({type: layer.type, id: layer.id, sourceId, source, styleLayers: [layer]});
      } else {
        logBasemapRuntimeEvent(`Skipping ${layer.type} layer without a raster-dem source`, {
          layerId: layer.id,
          sourceId
        });
      }
    } else if (isVectorStyleLayer(layer, config) && sourceId && isVectorTileSource(source)) {
      const last = runs[runs.length - 1];
      // Labels draw after all of their run's other layers, so a layer after a label starts a run.
      const followsLabel =
        layer.type !== 'symbol' &&
        last?.styleLayers.some(styleLayer => styleLayer.type === 'symbol');
      // A heatmap draws all of its tiles' points at once (see `renderHeatmapLayers`), so it has a
      // run of its own.
      const isHeatmapRun =
        layer.type === 'heatmap' ||
        last?.styleLayers.some(styleLayer => styleLayer.type === 'heatmap');
      if (
        last?.type === 'vector' &&
        last.sourceId === sourceId &&
        !followsLabel &&
        !isHeatmapRun &&
        !cut
      ) {
        last.styleLayers.push(layer);
      } else {
        let id = sourceId;
        if (sourceIds.has(sourceId) || singleLayerRunIds.has(sourceId)) {
          id = `${sourceId}-${JSON.stringify(layer.id)}`;
          while (reservedIds.has(id)) id += '-run';
          reservedIds.add(id);
        }
        runs.push({
          type: 'vector',
          id,
          sourceId,
          source,
          styleLayers: [layer]
        });
        sourceIds.add(sourceId);
      }
    }
    // The layer that the cut applies to starts a run.
    if (runs.length !== runCount) {
      cut = false;
    }
  }
  return runs;
}

/**
 * The deck.gl layers of the style's background, raster and vector layers, in style order. A run
 * draws only while one of its layers is visible at `zoom`. A vector run keeps all of its style
 * layers, visible or not: its tile regeneration key must change when any of them crosses its own
 * limits, and `renderSubLayers` gates each layer by zoom.
 */
function getStyleLayers({
  idPrefix,
  styleLayers,
  styleDefinition,
  zoom,
  config,
  loadOptions,
  fetch,
  transformRequest,
  rejectRasterTile,
  onError,
  mode,
  spriteAtlases,
  fontFamily,
  glyphs,
  labelPlacement,
  stableLineLabels,
  featureState,
  pickable,
  extrusionLighting,
  extrusionLight,
  tilesets,
  projected,
  firstPerson,
  projectedMaxStretch,
  styleLayerProps,
  insertions = [],
  fog = null
}: {
  featureState?: BasemapFeatureState | null;
  pickable?: LayerProps['pickable'];
  extrusionLighting?: ExtrusionLighting;
  extrusionLight?: FillExtrusionLight;
  projected?: boolean;
  firstPerson?: boolean;
  projectedMaxStretch?: number;
  styleLayerProps?: StyleLayerPropsMap | null;
  /** deck.gl layers to draw between the runs, sorted by index (see `getStyleInsertions`). */
  insertions?: StyleInsertion[];
  /** The style's `sky` if its fog is on the flat ground. */
  fog?: unknown;
  idPrefix: string;
  styleLayers: BasemapStyleLayer[];
  styleDefinition: ResolvedBasemapStyle;
  zoom: number;
  config: BasemapLayerConfig;
  loadOptions?: BasemapLoadOptions;
  fetch?: LayerProps['fetch'];
  transformRequest?: BasemapTransformRequest | null;
  rejectRasterTile?: RejectRasterTile | null;
  onError?: BasemapLoadErrorHandler | null;
  mode: BasemapMode;
  spriteAtlases?: SpriteAtlas[] | null;
  fontFamily?: LabelFontFamily | null;
  /** The style's glyphs, which labels are drawn with (see `MVTLabelLayerProps.glyphs`). */
  glyphs?: GlyphStore | null;
  /** The label placement shared by the map's label layers (see `LabelPlacement`). */
  labelPlacement?: LabelPlacement | null;
  /** Keeps line labels in place past the source `maxzoom` (see `BasemapLayerProps`). */
  stableLineLabels?: boolean;
  tilesets?: Map<BasemapSource, Tileset2D<any, Viewport>>;
}) {
  const labelPriorityRanges = getLabelPriorityRanges(
    styleLayers.filter(layer => isVectorStyleLayer(layer, config))
  );
  const cutBefore = new Set(
    insertions.map(insertion => styleLayers[insertion.index]).filter(layer => Boolean(layer))
  );
  let fogIndex = 0;
  if (fog) {
    const isVisible = (layer: BasemapStyleLayer, layerZoom: number) =>
      isStyleLayerVisibleAtZoom(layer, layerZoom) && styleLayerProps?.get(layer)?.visible !== false;
    fogIndex = getFogIndex(styleLayers, layer => isVisible(layer, zoom));
    for (const layer of getFogCuts(styleLayers, isVisible)) {
      cutBefore.add(layer);
    }
  }
  const allRuns = getStyleLayerRuns(styleLayers, styleDefinition, config, cutBefore);
  const runs = allRuns.filter(
    run =>
      // A raster tile layer outside its zoom range stays, hidden (see `RasterFadeTileLayer`).
      (run.type === 'raster' && !isImageSource(run.source) && run.styleLayers[0].layout?.visibility !== 'none') ||
      run.styleLayers.some(layer => isStyleLayerVisibleAtZoom(layer, zoom))
  );
  const styleLayerIndex = new Map(styleLayers.map((layer, index) => [layer, index]));

  // Flat layers after an extrusion draw over the buildings. On a map, the layers after an inserted
  // deck.gl layer are depth-tested against it (see `getTileParameters`).
  const extrusionIndex = styleLayers.findIndex(
    layer =>
      layer.type === 'fill-extrusion' &&
      isStyleLayerVisibleAtZoom(layer, zoom) &&
      styleLayerProps?.get(layer)?.visible !== false
  );
  const firstInsertion = insertions.find(({layers}) => [layers as unknown].flat(Infinity).some(Boolean));
  const insertionIndex = mode === 'map' && firstInsertion ? firstInsertion.index : Infinity;
  // The first background writes the depth of the ground of a globe, also after an extrusion.
  const groundIndex = styleLayers.findIndex(
    layer => layer.type === 'background' && isStyleLayerVisibleAtZoom(layer, zoom)
  );
  const isAfterExtrusion = (layer: BasemapStyleLayer) =>
    extrusionIndex >= 0 && styleLayerIndex.get(layer)! > extrusionIndex;
  // The ground of a map is below all extrusions and inserted layers. Extrusions outside of their zoom
  // range count too: a waiting tile can still show them. An application can give a layer a depth test.
  const groundEnd = styleLayers.findIndex(
    layer =>
      layer.type === 'fill-extrusion' ||
      Object.keys(styleLayerProps?.get(layer)?.parameters ?? {}).some(name => name.startsWith('depth'))
  );
  const isGround = (layer: BasemapStyleLayer) => {
    const index = styleLayerIndex.get(layer)!;
    return mode === 'map' && index < insertionIndex && (groundEnd < 0 || index < groundEnd);
  };
  const getDepthTest = (layer: BasemapStyleLayer): DepthTest => {
    const index = styleLayerIndex.get(layer)!;
    if (isAfterExtrusion(layer) && layer.type !== 'fill-extrusion' && index !== groundIndex) {
      return 'none';
    }
    return index >= insertionIndex ? 'ordered' : 'shared';
  };

  const ownedTilesets = new Map<BasemapSource, SourceTilesetOwner>();
  const ownedDemTilesets = new Map<BasemapSource, DemTilesetOwner>();
  let sourceLayers: Map<BasemapSource, string[] | null> | undefined;
  const createRunLayer = (run: StyleLayerRun) => {
    const [layer] = run.styleLayers;
    if (run.type === 'background') {
      return createBackgroundLayer({
        idPrefix,
        layer,
        zoom,
        mode,
        projected,
        firstPerson,
        spriteAtlases,
        depthTest: getDepthTest(layer),
        isGround: isGround(layer)
      });
    }
    if (run.type === 'raster' && isImageSource(run.source)) {
      return createImageLayer({
        idPrefix,
        layer,
        source: run.source,
        zoom,
        mode,
        loadOptions,
        fetch,
        transformRequest,
        onError,
        depthTest: getDepthTest(layer)
      });
    }
    if (run.type === 'raster') {
      return createRasterLayer({
        idPrefix,
        layer,
        source: run.source!,
        zoom,
        mode,
        loadOptions,
        fetch,
        transformRequest,
        rejectRasterTile,
        onError,
        depthTest: getDepthTest(layer),
        projectedMaxStretch,
        hidden: !isStyleLayerVisibleAtZoom(layer, zoom)
      });
    }
    if (run.type === 'hillshade' || run.type === 'color-relief') {
      // One tileset per raster-dem source, shared by its hillshade and color-relief layers.
      let owner: DemTilesetOwner | undefined;
      let tileset = tilesets?.get(run.source!);
      if (!tileset) {
        owner = ownedDemTilesets.get(run.source!);
        if (!owner) {
          owner = {
            tileset: createDemTileset(
              run.source!,
              withTransformRequest(loadOptions, transformRequest),
              projectedMaxStretch
            ),
            consumers: new Set()
          };
          ownedDemTilesets.set(run.source!, owner);
        }
        tileset = owner.tileset;
      }
      return (run.type === 'hillshade' ? createHillshadeLayer : createColorReliefLayer)({
        idPrefix,
        layer,
        tileset,
        demTilesetOwner: owner,
        source: run.source!,
        zoom,
        mode,
        depthTest: getDepthTest(layer),
        onError
      });
    }
    let tileset = tilesets?.get(run.source!);
    let owner: SourceTilesetOwner | undefined;
    if (!tileset) {
      owner = ownedTilesets.get(run.source!);
      if (!owner) {
        // Tiles decode the source layers of all of the source's runs, at every zoom.
        sourceLayers ??= getRunSourceLayers(allRuns);
        const fillSourceLayers = getFillSourceLayers(
          allRuns.flatMap(other => other.styleLayers),
          styleDefinition,
          run.source!
        );
        const loader = new StyledMVTLayer({
          data: getSourceTileTemplates(run.source!)!,
          fetch: getBasemapTileFetch(DEFAULT_MVT_FETCH, 'arrayBuffer', transformRequest),
          loadOptions: getTileLoadOptions(
            run.source!,
            getSourceLoadOptions(withTransformRequest(loadOptions, transformRequest), sourceLayers.get(run.source!))
          )
        });
        const ownedTileset: VectorTileset = new VectorSourceTileset({
          ...loader._getTilesetOptions(),
          adapter: getBasemapTilesetAdapter(projectedMaxStretch, getSourceTileBounds(run.source!)),
          zRange: getSourceZRange(
            runs.filter(other => other.source === run.source).flatMap(other => other.styleLayers),
            zoom
          ),
          ...getTilePyramidProps(run.source!),
          tileSize: run.source!.tileSize || 512,
          zoomOffset: VECTOR_TILE_ZOOM_OFFSET,
          getTileData: getVectorTileLoader(
            run.source!,
            loader,
            {clipToMercatorRange: mode === 'globe' || Boolean(projected)},
            {
              // These layers do not know the projection of a projected view.
              target: () => (mode === 'map' && !projected && !firstPerson ? {projection: null} : null),
              sourceLayers: () => fillSourceLayers
            }
          )
        });
        owner = {tileset: ownedTileset, consumers: new Set()};
        ownedTilesets.set(run.source!, owner);
      }
      tileset = owner.tileset;
    }
    return createVectorLayerGroup({
      idPrefix,
      id: run.id,
      sourceId: run.sourceId!,
      source: run.source!,
      tileset,
      sourceTilesetOwner: owner,
      styleLayers: run.styleLayers,
      depthTests: run.styleLayers.map(getDepthTest),
      zoom,
      config,
      loadOptions,
      mode,
      labelPriorityRanges,
      styleDefinition,
      spriteAtlases,
      fontFamily,
      glyphs,
      labelPlacement,
      stableLineLabels,
      styleLayerProps,
      onError,
      featureState,
      pickable,
      extrusionLighting,
      extrusionLight
    });
  };

  const layers: LayersList = [];
  let hasFog = fogIndex > 0;
  // The fog is before the style layer of an index, and before the layers inserted there.
  const addFogBefore = (index: number) => {
    if (hasFog && fogIndex <= index) {
      hasFog = false;
      const fogLayer = new GroundFogLayer({id: `${idPrefix}:root-fog`, sky: fog});
      layers.push(
        extrusionLighting === 'deck' ? withStyleLayerProps(fogLayer, {shadowEnabled: false}) : fogLayer
      );
    }
  };
  let nextInsertion = 0;
  for (const run of runs) {
    // No run spans an insertion: runs are cut at each insertion's style layer.
    const runIndex = styleLayerIndex.get(run.styleLayers[0])!;
    while (nextInsertion < insertions.length && insertions[nextInsertion].index <= runIndex) {
      addFogBefore(insertions[nextInsertion].index);
      layers.push(insertions[nextInsertion++].layers);
    }
    addFogBefore(runIndex);
    layers.push(
      withStyleLayerProps(
        // With deck.gl lights, only extrusions cast deck.gl shadows (see `ExtrusionLighting`).
        withStyleLayerProps(
          createRunLayer(run),
          run.type !== 'vector' && extrusionLighting === 'deck' ? {shadowEnabled: false} : undefined
        ),
        run.type === 'vector' ? undefined : styleLayerProps?.get(run.styleLayers[0])
      )
    );
  }
  for (const insertion of insertions.slice(nextInsertion)) {
    addFogBefore(insertion.index);
    layers.push(insertion.layers);
  }
  addFogBefore(Infinity);
  return layers;
}

/**
 * The props of the sky layers of a style: its `sky`, which the layers evaluate at the zoom of the
 * view, and its `light`, or null for a style without `sky`, which draws no sky, as in MapLibre GL JS.
 */
function getSkyProps(
  styleDefinition: ResolvedBasemapStyle,
  styleLayers: BasemapStyleLayer[],
  zoom: number
): Omit<BasemapSkyLayerProps, 'pass'> | null {
  const {sky} = styleDefinition;
  if (!sky || typeof sky !== 'object') {
    return null;
  }
  const {anchor, position} = getFillExtrusionLight(styleDefinition, zoom);
  return {
    sky,
    zoom,
    light: {anchor, position},
    globeColor: getGlobeColor(styleLayers, zoom),
    globeColorAtZoom: getGlobeColorByZoom(styleLayers, zoom)
  };
}

/** The last visible `background` of a style. */
function getLastBackground(styleLayers: BasemapStyleLayer[], zoom: number) {
  return styleLayers
    .filter(layer => layer.type === 'background' && isStyleLayerVisibleAtZoom(layer, zoom))
    .pop();
}

/** Gives the color of `getGlobeColor` in 0-1 if it depends on the zoom. */
function getGlobeColorByZoom(styleLayers: BasemapStyleLayer[], zoom: number) {
  const background = getLastBackground(styleLayers, zoom);
  return background && background.paint?.['background-pattern'] === undefined
    ? getBackgroundColorByZoom(background)
    : null;
}

/**
 * The color of the ground of a globe: of the last visible `background`, or of the fallback when
 * none is visible. Null for a pattern or a translucent background, which the sky does not draw.
 */
function getGlobeColor(styleLayers: BasemapStyleLayer[], zoom: number): number[] | null {
  const background = getLastBackground(styleLayers, zoom);
  if (!background) {
    return GLOBE_FALLBACK_COLOR;
  }
  const paint = getPaint(background, zoom);
  if (paint['background-pattern'] !== undefined) {
    return null;
  }
  const color = withOpacity(
    (paint['background-color'] ?? getStylePropertyDefault('background-color')) as number[],
    paint['background-opacity'] ?? 1
  );
  return color[3] === 255 ? color : null;
}

function getGlobePreLayers({
  idPrefix,
  mode,
  config,
  styleLayers,
  zoom,
  sky
}: {
  idPrefix: string;
  mode: BasemapMode;
  config: BasemapLayerConfig;
  styleLayers: BasemapStyleLayer[];
  zoom: number;
  sky: Omit<BasemapSkyLayerProps, 'pass'> | null;
}) {
  const layers = [];

  if (sky) {
    layers.push(new BasemapSkyLayer({id: `${idPrefix}-root-sky`, pass: 'sky', ...sky}));
  }

  // A hidden or out-of-range background draws nothing, so it does not replace the fallback.
  const hasBackground = styleLayers.some(
    layer => layer.type === 'background' && isStyleLayerVisibleAtZoom(layer, zoom)
  );
  if (mode === 'globe' && !hasBackground) {
    layers.push(
      new DrapedPolygonLayer({
        id: `${idPrefix}-background-fallback`,
        data: GLOBE_BACKGROUND_DATA,
        getPolygon: d => d,
        filled: true,
        getFillColor: GLOBE_FALLBACK_COLOR,
        parameters: getBackgroundParameters(mode)
      })
    );
  }

  return layers;
}

function getGlobePostLayers({
  idPrefix,
  mode,
  config,
  sky
}: {
  idPrefix: string;
  mode: BasemapMode;
  config: BasemapLayerConfig;
  sky: Omit<BasemapSkyLayerProps, 'pass'> | null;
}) {
  const layers = [];

  const {poleColor} = config;
  if (mode === 'globe' && config.basemap && poleColor) {
    layers.push(
      new DrapedPolygonLayer({
        id: `${idPrefix}-background-north-pole`,
        data: BACKGROUND_NORTH_POLE_DATA,
        getPolygon: d => d,
        filled: true,
        getFillColor: [poleColor[0], poleColor[1], poleColor[2], poleColor[3] ?? 255],
        parameters: getBackgroundParameters(mode)
      })
    );
  }

  if (mode === 'globe' && sky) {
    layers.push(new BasemapSkyLayer({id: `${idPrefix}-root-atmosphere`, pass: 'atmosphere', ...sky}));
  }

  return layers;
}
