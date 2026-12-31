// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {CompositeLayer, WebMercatorViewport} from '@deck.gl/core';
import {withShadowEnabled} from './shadow-props';
import {isGlobeViewport} from './is-globe-viewport';
import {getUpdateViewport, isLayerDrawnIn} from './layer-visibility';
import {
  getProjectedPlaneAngle,
  getStyleZoom,
  isGeographicViewport,
  isPositionDrawn,
  isProjectedViewport
} from './projected-viewport';
import type {
  DefaultProps,
  Layer,
  LayerContext,
  LayerExtension,
  UpdateParameters,
  Viewport
} from '@deck.gl/core';
import {
  acquireSharedLabelPlacement,
  getSharedLabelPlacementKey,
  LabelPlacement,
  LabelPlacementExtension,
  releaseSharedLabelPlacement,
  type PlacementGround,
  type PlacementLayer,
  type PlacementShape,
  type PlacementSymbol,
  PLACEMENT_VIEWPORT_PADDING,
  type SymbolPlacementRules
} from './label-placement';
import type {OverlapMode} from './grid-index';
import {_TerrainExtension as TerrainExtension} from '@deck.gl/extensions';
import {hasTerrainExtension} from './terrain-layer';
import type {Device} from '@luma.gl/core';
import {GeoJsonLayer} from '@deck.gl/layers';
import {bindLabelAnchor, LabelTextLayer, POINT_GLYPH_MODE} from './label-text-layer';
import type {LabelTextJustify} from './label-text-layer';
import type {FeatureStateLookup} from './feature-state';
import {SharedTextureSet} from './shared-texture';
import {TerrainVisibilityExtension} from './terrain-visibility-extension';
import {getSymbolHeight} from './symbol-height';
import {isSameList} from './util';
import {createCameraFilterTest} from './camera-filter';
import {getFilterZoom, getLayoutZoom, getZoomBucket, withOpacity} from './style-accessor';
import {
  colorToArray,
  getBoundGlobalStateId,
  getCameraFilter,
  getCompiledStyleProperty,
  getStylePropertyDefault,
  type CompiledStyleProperty,
  type StyleFilterEvaluator
} from './style-expression';
import {
  getIconPartName,
  getSpriteImageNames,
  getStretchIconMapping,
  isStretchableIcon,
  resolveSpriteIcon,
  warnMissingIcon
} from './sprite';
import {getScreenHeights, getSymbolOrder, type SymbolOrder} from './symbol-order';
import {
  fitIconToText,
  getFittedIconCollisionBox,
  getIconQuadBox,
  getIconQuads,
  getIconQuadSides
} from './icon-text-fit';
import type {FittedIcon, IconTextFit} from './icon-text-fit';
import {StretchIconLayer} from './stretch-icon-layer';
import type {ResolvedSpriteIcon, SpriteAtlas} from './sprite';
import {GlobeHorizonExtension, LabelIconLayer} from './globe-horizon-extension';
import {
  getFillTranslateAtZoom,
  getFillTranslateOffset,
  getFillTranslateProps,
  type FillTranslateAnchor,
  getGlobeTranslatedPosition,
  SymbolTranslateExtension
} from './fill-style-extensions';
import {GLOBE_RADIUS} from './globe-horizon-module';
import type {FillTranslateExtensionProps} from './fill-style-extensions';
import {GlobeLineAngleExtension, isPointingLeft} from './globe-line-angle-extension';
import {
  getSymbolOpacity,
  getSymbolPaintDataValue,
  SYMBOL_PAINT_NAMES,
  SymbolPaint
} from './symbol-paint';
import {
  getGlobePath,
  getGlobePlanePoint,
  getGlobePlaneZoom,
  getLatitudeSine,
  GlobeLineGlyphExtension
} from './globe-line-glyph-extension';
import {
  getLinePerspective,
  getPlanePerspective,
  getScreenPerspective,
  getSymbolReferenceDepth,
  SymbolPerspectiveExtension,
  type SymbolPerspectiveExtensionProps
} from './symbol-perspective-extension';
import {
  canWriteVertically,
  getVerticalLayout,
  getVerticalLine,
  getVerticalText,
  type TextCodec,
  type VerticalLayout,
  type VerticalLine
} from './vertical-text';
import {
  getAlignedProjection,
  SymbolAlignmentExtension,
  type SymbolAlignment,
  type SymbolProjection
} from './symbol-alignment-extension';
import {SymbolSize} from './symbol-size';
import {isGeographicFirstPersonViewport} from './projected-background-layer';
import {getVerticesInTile} from './projected-tile-data';
import {DEFAULT_TEXT_FONT, getTextLayerFontWeight, resolveLabelFont} from './text-font';
import {SdfIconExtension} from './sdf-icon-extension';
import {createHaloTable, LabelHaloExtension} from './label-halo-extension';
import {getHaloBlurGamma, TextHaloBlurExtension} from './text-halo-blur-extension';
import {
  GLYPH_FONT_SETTINGS,
  getGlyphCharacterMeasurer,
  getGlyphFontRenderer
} from './glyph-font-renderer';
import {getGlyphMetricVersion, type GlyphStore} from './glyph-store';
import {
  canNeedFontCharacters,
  decodeFontCharacter,
  decodeFontText,
  encodeFontCharacter,
  isFontCharacter,
  needsFontCharacter
} from './font-characters';
import {toGraphemes} from './graphemes';
import {
  getCircleSpacing,
  getPathCircles,
  shouldFlip,
  shouldFlipVertical,
  shouldWriteVertically,
  placeLineGlyphs,
  placeLineGlyphsOnScreen,
  type LabelLine,
  type LineGlyphs
} from './line-glyphs';
import {
  canUseLetterSpacing,
  canMeasureText,
  forgetCharacterWidths,
  layOutStyledText,
  getCharacterWidthsRevision,
  getCharacterWidthMeasurer,
  orderBidirectionalText,
  transformText,
  wrapText
} from './text-layout';
import type {WrapBudget} from './text-layout';
import {ImageTextLayer} from './text-image-layer';
import {
  getSpriteRevision,
  getTextImage,
  hasImageExpression,
  MIN_TEXT_SIZE,
  replaceImageCharacters
} from './text-images';
import {
  getFormattedText,
  getSectionAdvance,
  getTurnCenters,
  SHAPING_OFFSET,
  getSectionsHeight,
  getSectionsText,
  hasFormatExpression,
  hasSectionColor,
  reorderTextSections,
  type FormattedText,
  type TextSections
} from './text-sections';
import {
  DEFAULT_POLE_SEARCH_SEGMENT_TESTS,
  getPoleOfInaccessibility,
  type PoleSearchBudget
} from '@math.gl/geometry/polygon';
import type {LabelFont, LabelFontFamily} from './text-font';
import {
  DEFAULT_LINE_ANCHOR_STEPS,
  clipLine,
  getLineAnchors,
  getUprightAngle,
  mergeLines,
  getSplitPlacementSteps,
  getSplitSteps,
  isInsideTilePart,
  splitLine,
  type LineAnchorBudget
} from './line-placement';

type GeometryType =
  | 'Point'
  | 'MultiPoint'
  | 'LineString'
  | 'MultiLineString'
  | 'Polygon'
  | 'MultiPolygon'
  | string;

type FeatureGeometry = {
  type: GeometryType;
  coordinates: any;
};

type FeatureLike = {
  geometry: FeatureGeometry;
  properties?: Record<string, any>;
};

/**
 * One quad of a label row's icon, fitted to its text (`part`), or the whole icon at its own size
 * for a row without text (`part` null). It inherits the row's fields, such as `position` and
 * `__source`, so accessors of rows read it as its row.
 */
type FittedIconPiece = LabelRow & {row: LabelRow; rowIndex: number; part: number | null};

type LabelRow = {
  __source?: {object: FeatureLike; index: number};
  position: number[];
  /** For labels along a line: the line's direction, in degrees counter-clockwise from east. */
  angle?: number;
  /** For labels along a line: the line, along which their glyphs are placed (see `getLineGlyphs`). */
  line?: RowLine;
  /**
   * With `text-variable-anchor` or two values of `text-writing-mode`, a point label has a row per
   * variant (see `getTextVariants`), in order, one after the other in `labelData`: the index of this
   * row's variant (0, the default, for the first row, which also draws the icon) and their number.
   */
  textAnchorIndex?: number;
  textAnchorCount?: number;
};

/**
 * The line a row's label is placed along: its vertices in pixels at the placement zoom (shared by
 * every row on the line), where the anchor lies on it, and that zoom.
 */
type RowLine = LabelLine & {zoom: number};

function areNumbersEqual(a?: ArrayLike<number>, b?: ArrayLike<number>): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (!Object.is(a[i], b[i])) return false;
  }
  return true;
}

/** Whether two lists of rows of a tile have the same labels at the same places. */
export function areTileRowsEqual(previous: LabelRow[], rows: LabelRow[]): boolean {
  // The rows on a line share its vertices, so these are compared once for the line.
  let lastLines: [ArrayLike<number>?, ArrayLike<number>?] = [];
  let areLastEqual = true;
  const areLinesEqual = (old?: ArrayLike<number>, points?: ArrayLike<number>) => {
    if (old !== lastLines[0] || points !== lastLines[1]) {
      lastLines = [old, points];
      areLastEqual = areNumbersEqual(old, points);
    }
    return areLastEqual;
  };
  return previous.length === rows.length && rows.every((row, i) => {
    const old = previous[i];
    return old.__source?.object === row.__source?.object &&
      old.__source?.index === row.__source?.index &&
      old.textAnchorIndex === row.textAnchorIndex && old.textAnchorCount === row.textAnchorCount &&
      Object.is(old.angle, row.angle) && areNumbersEqual(old.position, row.position) &&
      areNumbersEqual((old as any).world, (row as any).world) &&
      areNumbersEqual((old as any).pixel, (row as any).pixel) &&
      old.line?.zoom === row.line?.zoom && old.line?.segment === row.line?.segment &&
      Object.is(old.line?.t, row.line?.t) && areLinesEqual(old.line?.points, row.line?.points);
  });
}

type StyleLayerLike = {
  filter?: unknown;
  layout?: Record<string, any>;
  paint?: Record<string, any>;
};

type LabelConfig = {
  labels?: boolean;
};

/**
 * Props accepted by {@link MVTLabelLayer}.
 */
export type MVTLabelLayerProps = {
  /** Decoded vector-tile features or a feature-collection-like object. */
  data?: {features?: FeatureLike[]} | FeatureLike[];
  /** Label rendering enablement for the current basemap mode. */
  config: LabelConfig;
  /** Style layer that contributes label rules. */
  styleLayer?: StyleLayerLike;
  /** Zoom level used to evaluate style expressions. */
  zoom?: number;
  /** The states that `["feature-state", ...]` reads in the paint of `styleLayer`. */
  featureState?: FeatureStateLookup | null;
  /** Text fill color. */
  textColor?: number[];
  /**
   * `[min, max)`: this layer's band in its style. `BasemapLayer` gives each symbol style layer its
   * own band, rising with style order; labels are placed from the highest band down (see
   * `LabelPlacement`).
   */
  collisionPriorityRange?: [number, number];
  /** Text size units forwarded to `TextLayer`. */
  labelSizeUnits?: 'pixels' | 'meters' | 'common';
  /**
   * Overrides the font derived from the style layer's `text-font`: a CSS family list, or a
   * function from the `text-font` names to a family list or {@link LabelFont} fields.
   */
  fontFamily?: LabelFontFamily | null;
  /**
   * The glyphs of the style's `glyphs` URL, which labels are drawn with, as in MapLibre GL JS. A
   * tile's labels are placed once the glyphs of their text have loaded. Without it, labels are
   * drawn with the browser's fonts that `text-font` maps to.
   */
  glyphs?: GlyphStore | null;
  /** Enables billboard rendering in the text sublayer. */
  billboard?: boolean;
  /** When `true`, renders the source geometries for debugging. */
  renderGeometry?: boolean;
  /** Additional extension instances passed through to the text sublayer. */
  extensions?: any[];
  /** Active basemap mode. */
  mode?: 'map' | 'globe';
  /**
   * The placement shared with the other label layers of the map, which decides which labels and
   * icons are drawn (see {@link LabelPlacement}). Label layers without one share one per deck.
   */
  labelPlacement?: LabelPlacement | null;
  /**
   * Sprites loaded for the style; `icon-image` names resolve against them. `null` while they are
   * loading: no icons are drawn, and text is placed as if each symbol had its icon, so labels do
   * not change placement rules when the sprites arrive.
   */
  spriteAtlases?: SpriteAtlas[] | null;
  /** Load options for the sprite atlas images, so they use the same fetch as the style. */
  iconLoadOptions?: Record<string, unknown> | null;
  /** The content of the tile that the features are from (see `getVerticesInTile`). */
  tileFeatures?: object | null;
  /**
   * The tile's own bounding box, as deck.gl's `TileLayer` reports it. In longitude/latitude (globe
   * tiles), polygon labels outside it are dropped, so a polygon in two tiles' buffers is labelled
   * by one tile. Tile-local coordinates always use the tile's `[0, 1)` square.
   */
  tileBoundingBox?: {west: number; south: number; east: number; north: number} | null;
  /** The tile's index zoom. Defaults to the integer map zoom adjusted for the tile size. */
  tileZoom?: number | null;
  /**
   * The source's deepest tile zoom (`maxzoom`), in tile-index zoom like `tileZoom`.
   * Coarser tiles never overzoom.
   */
  tileMaxZoom?: number | null;
  /** The tile's size in pixels at its own zoom. Default: 512. */
  tileSize?: number | null;
  /**
   * Keeps labels along lines at their places at the zooms past `tileMaxZoom` (see
   * `BasemapLayerProps.stableLineLabels`). Default `false`.
   */
  stableLineLabels?: boolean;
  /**
   * The label features of several tiles, labelled together in one layer instead of `data`: each
   * tile's anchors are placed as for a layer of its own, using its `tileFeatures`,
   * `tileBoundingBox`, `tileZoom`, `tileMaxZoom` and `tileSize`, then drawn in longitude/latitude.
   * Pass the same array while the tiles stay the same. A tile keeps its anchors while its features
   * and placement inputs stay the same. See {@link LabelTile}.
   */
  tiles?: LabelTile[] | null;
};

/** The label features of one tile, for {@link MVTLabelLayerProps.tiles}. */
export type LabelTile = {
  /** The tile's index, which places tile-local coordinates in the world. */
  index: {x: number; y: number; z: number};
  /** The tile's features of the style layer. */
  features: FeatureLike[];
  /** The content of the tile that `features` are from (see `getVerticesInTile`). */
  tileFeatures?: object | null;
  tileBoundingBox?: {
    west: number;
    south: number;
    east: number;
    north: number;
  } | null;
  tileZoom?: number | null;
  /**
   * The source's deepest tile zoom (`maxzoom`), in tile-index zoom like `tileZoom`.
   * Coarser tiles never overzoom.
   */
  tileMaxZoom?: number | null;
  tileSize?: number | null;
  /** Returned as `info.tile` when a label of the tile is picked. */
  tile?: unknown;
};

/** The anchors of one tile of a {@link MVTLabelLayerProps.tiles} layer. */
type TileRows = {
  labelBlock?: LabelBlock;
  features: FeatureLike[];
  anchorKey: string;
  placement: string;
  /** The text and font the glyphs were loaded for (see `getGlyphKey`). */
  glyphKey: string;
  /** The tile the rows report when picked (see `LabelTile.tile`). */
  tile: unknown;
  rows: LabelRow[];
  /** The font stacks of the rows' text, which the layer retains in its glyph store. */
  fontStacks: ReadonlySet<string>;
  /** Whether the tile drew no rows at the last update, because glyphs of its text had not loaded. */
  hidden?: boolean;
  /**
   * The glyph store's `generation` when it refused to retain a font stack of the tile's text, whose
   * labels are then left out of the rows; the rows are placed again once it has changed.
   */
  refusedGeneration?: number;
};

// A tile can leave the style zoom range and lose its layer. Keep five road placements and four other placements
// per feature array and style layer in order of use. Never retain a deck.gl row's parent layer here.
const MAX_LABEL_STYLES_PER_TILE = 16;
const MAX_PLACEMENTS_PER_STYLE = 4;
const MAX_LINE_TEXT_PLACEMENTS = 5;
type LabelBlock = {
  key: string;
  metricVersion?: object;
  atlas?: SpriteAtlas;
  anchors: {row: LabelRow; index: number}[];
  columns?: {trigger: string; sizes: Float32Array; offsets: Float32Array; angles: Float32Array};
};
const labelBlocks = new WeakMap<FeatureLike[], Map<string, LabelBlock[]>>();

// Keep one result per live feature across tile and layer changes. A new row still reads
// the current style and feature values. No cached result owns a tile or placement slot.
type PointWrap = {
  /** The glyph metric version (see `getGlyphMetricVersion`) the text was measured with. */
  version: object;
  font: string;
  text: string;
  maxWidth: number;
  spacing: number;
  /** The wrap budget steps the text cost. */
  steps: number;
  wrapped: string;
};
const pointWraps = new WeakMap<FeatureLike, PointWrap>();

/** Whether each compiled `text-field` has a `format` expression (see `hasFormattedText`). */
const formattedProperties = new WeakMap<CompiledStyleProperty, boolean>();

/** Whether a section of each compiled `text-field` may have its own color (see `hasSectionColors`). */
const coloredProperties = new WeakMap<CompiledStyleProperty, boolean>();
/** Whether each compiled `text-field` can have images (see `hasTextImages`). */
const imageProperties = new WeakMap<CompiledStyleProperty, boolean>();

/** Adds a value to the set of a key. */
function addToSet(sets: Map<string, Set<string>>, key: string, value: string): void {
  const set = sets.get(key);
  if (set) {
    set.add(value);
  } else {
    sets.set(key, new Set([value]));
  }
}

/** The tile-local `[0, 1)` square, as `ClipExtension` clips tile sublayers to it by anchor. */
const TILE_SQUARE = [0, 0, 1, 1];

/** `tileKey` of an index. */
function getTileKey(x: number, y: number, z: number): string {
  return `${x},${y},${z}`;
}

/**
 * How far before a tile edge a label anchor belongs to the tile after it, in tile widths. An anchor
 * on the edge can be a rounding error before it, after a conversion to longitude and latitude and
 * back. The steps of tile coordinates are much larger.
 */
const TILE_EDGE_TOLERANCE = 1e-6;

/** The column or the row of the tile at zoom `z` that a world coordinate is in. */
function getTileNumber(world: number, z: number): number {
  return Math.floor(world * 2 ** z + TILE_EDGE_TOLERANCE);
}

/**
 * The rows of every tile of `tiles`, from `tileRows`, without those of a tile whose anchor lies in
 * a deeper tile of the set: while a tile's children load, the tile is drawn in their place, and
 * where a child has loaded, the child's labels replace the parent's. `geographic` says whether the
 * rows are in longitude/latitude; otherwise they are already converted, see `getTileRowsInWorld`.
 */
export function combineTileRows(tiles: LabelTile[], tileRows: LabelRow[][]): LabelRow[] {
  const keys = new Set(tiles.map(({index: {x, y, z}}) => getTileKey(x, y, z)));
  const maxZ = Math.max(...tiles.map(tile => tile.index.z));
  const combined: LabelRow[] = [];
  tiles.forEach((tile, tileIndex) => {
    const rows = tileRows[tileIndex];
    const {z} = tile.index;
    if (z >= maxZ) {
      // One at a time: a tile can have more labels than a call can have arguments.
      for (const row of rows) {
        combined.push(row);
      }
      return;
    }
    for (const row of rows) {
      // Tile-local anchors keep their exact world position: one converted to longitude/latitude
      // and back can land on the wrong side of a tile edge.
      const [wx, wy] = (row as {world?: number[]}).world ?? lngLatToWorld(row.position);
      let covered = false;
      for (let childZ = z + 1; childZ <= maxZ && !covered; childZ++) {
        covered = keys.has(getTileKey(getTileNumber(wx, childZ), getTileNumber(wy, childZ), childZ));
      }
      if (!covered) {
        combined.push(row);
      }
    }
  });
  return combined;
}

/**
 * Draw parameters of the text, icon and anchor mark sublayers. Labels draw over the map without a depth test.
 * Their screen-space quads wind clockwise, so `GlobeView`'s default `cullMode: 'back'` would cull
 * every one of them; they are drawn with culling off, in every view.
 */
const LABEL_PARAMETERS = {
  depthCompare: 'always',
  // Without this, the deck.gl default writes depth, and a label quad can hide a later map layer.
  depthWriteEnabled: false,
  // Without a depth test or depth write, the bias changes only `@builtin(position).z`, which the
  // label shaders do not read. One bias lets all label draws share a WebGPU pipeline; the deck.gl
  // default bias changes with the layer index.
  depthBias: 0,
  cullMode: 'none'
} as const;

/**
 * Without a depth test, labels on the far side of a globe would draw through it. This extension
 * hides those whose anchor is beyond the horizon (and `getPlacementSymbols` places none of them).
 */
const GLOBE_HORIZON_EXTENSION = new GlobeHorizonExtension();
/** Draws text along lines on the sphere of a globe. It hides each part that is beyond the horizon. */
const GLOBE_LINE_GLYPH_EXTENSION = new GlobeLineGlyphExtension();

/** Draws each label sublayer's objects where the shared placement placed them. */
const LABEL_PLACEMENT_EXTENSION = new LabelPlacementExtension();
/** Shared by every translated text and icon sublayer, so deck.gl does not see their extensions change. */
const SYMBOL_TRANSLATE_EXTENSION = new SymbolTranslateExtension();

/** `text-overlap` / `icon-overlap`, or `*-allow-overlap` where that is unset, as MapLibre reads them. */
function getOverlapMode(overlap: unknown, allowOverlap: unknown): OverlapMode {
  if (overlap === 'always' || overlap === 'never' || overlap === 'cooperative') {
    return overlap;
  }
  return allowOverlap ? 'always' : 'never';
}

/**
 * The box `[x1, y1, x2, y2]` around a box turned by `degrees` counter-clockwise about 0, 0, then
 * taken to the screen by `project`, if the symbol is aligned (see `getAlignedProjection`).
 */
function getTurnedBounds(
  box: number[],
  degrees: number,
  project?: SymbolProjection | null
): number[] {
  if (!degrees && !project) {
    return box;
  }
  const radians = (degrees * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  let [x1, y1, x2, y2] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of [
    [box[0], box[1]],
    [box[2], box[1]],
    [box[0], box[3]],
    [box[2], box[3]]
  ]) {
    // Screen y points down, so a counter-clockwise turn is negative there.
    const mx = x * cos + y * sin;
    const my = -x * sin + y * cos;
    const [tx, ty] = project ? project(mx, my) : [mx, my];
    x1 = Math.min(x1, tx);
    y1 = Math.min(y1, ty);
    x2 = Math.max(x2, tx);
    y2 = Math.max(y2, ty);
  }
  return [x1, y1, x2, y2];
}

/**
 * How a pixel offset in the map plane at `anchor` lands on the screen, as deck.gl draws a layer
 * with `billboard: false`. Writes the derivative of the place on the screen for a pixel to the right
 * and for a pixel down in the map plane, `[ax, ay, bx, by]`, to `out`.
 */
function getMapPlaneToScreen(viewport: any, {x, y, depth}: SymbolAnchor, out: number[]): void {
  const m = viewport.pixelProjectionMatrix as number[];
  const step = 1 / ((viewport.scale || 1) * depth);
  out[0] = (m[0] - x * m[3]) * step;
  out[1] = (m[1] - y * m[3]) * step;
  out[2] = (x * m[7] - m[4]) * step;
  out[3] = (y * m[7] - m[5]) * step;
}

/**
 * The direction a globe view draws a direction on the map in, at a longitude, latitude and height:
 * `radians` counter-clockwise from east there, to counter-clockwise on the screen (y up), as
 * `GlobeLineAngleExtension` turns a billboard along a line to it. With `keepUpright`, a direction
 * that points left is turned by another half turn, as the extension keeps labels upright.
 */
function getGlobeDrawnAngle(
  viewport: any,
  position: number[],
  radians: number,
  keepUpright: boolean
): number {
  const [lng, lat, height = 0] = position;
  const step = 1e-4;
  const cosLat = Math.max(Math.cos((lat * Math.PI) / 180), 1e-6);
  const [ax, ay] = viewport.project([lng, lat, height]);
  const [bx, by] = viewport.project([
    lng + (step * Math.cos(radians)) / cosLat,
    lat + step * Math.sin(radians),
    height
  ]);
  const dx = bx - ax;
  const angle = Math.atan2(ay - by, dx);
  return keepUpright && isPointingLeft(dx, by - ay) ? angle + Math.PI : angle;
}

/** Project a map-plane direction into the billboard's screen plane. */
function getMercatorDrawnAngle(toScreen: number[], angle: number, keepUpright: boolean): number {
  const [ax, ay, bx, by] = toScreen;
  const x = ax * Math.cos(angle) - bx * Math.sin(angle);
  const y = ay * Math.cos(angle) - by * Math.sin(angle);
  const projected = Math.atan2(-y, x);
  return keepUpright && isPointingLeft(x, y) ? projected + Math.PI : projected;
}

/** Where the anchor of a symbol, or of its text or icon, is in a viewport. */
type SymbolAnchor = {
  /** In common space, where the view needs it. */
  common: number[] | null;
  /** On the screen, in pixels. */
  x: number;
  y: number;
  /** Clip-space w. */
  depth: number;
  /** The anchor at sea level, where a terrain raised this one. The shaders use it for size and angle. */
  sea?: SymbolAnchor;
  clipZ: number;
  /** Whether it is beyond the horizon of a globe, or outside the depth range of the view. */
  occluded: boolean;
};

/**
 * The common-space position that `text-translate` or `icon-translate` moves an anchor at `common` to,
 * as `SymbolTranslateExtension` moves it: by `offset` pixels on the ground (x east, y south, already
 * turned for a `viewport` anchor; see `getFillTranslateOffset`).
 */
function getTranslatedAnchor(
  viewport: {scale: number; zoom: number},
  common: number[],
  offset: readonly [number, number],
  globe: boolean
): number[] {
  if (globe) {
    return getGlobeTranslatedPosition(common, offset, viewport.zoom);
  }
  const [cx, cy, cz = 0] = common;
  const scale = viewport.scale || 1;
  return [cx + offset[0] / scale, cy - offset[1] / scale, cz];
}

/**
 * Scales the height of a common-space position in a first-person view, in place, for the latitude
 * of the position. The shaders and `WebMercatorViewport` scale a height for its own latitude, and
 * `FirstPersonViewport` for the latitude of the camera.
 */
function scaleFirstPersonHeight(viewport: any, latitude: number, common: number[]): number[] {
  if (isGeographicFirstPersonViewport(viewport)) {
    const getCosine = (degrees: number) => Math.cos((degrees * Math.PI) / 180);
    common[2] *= getCosine(viewport.latitude ?? 0) / getCosine(latitude);
  }
  return common;
}

/** Projects a point of common space with a viewport's `pixelProjectionMatrix`. */
function projectAnchor(m: number[], common: number[]): SymbolAnchor {
  const [x, y, z = 0] = common;
  const depth = m[3] * x + m[7] * y + m[11] * z + m[15];
  return {
    common,
    x: (m[0] * x + m[4] * y + m[8] * z + m[12]) / depth,
    y: (m[1] * x + m[5] * y + m[9] * z + m[13]) / depth,
    depth,
    clipZ: m[2] * x + m[6] * y + m[10] * z + m[14],
    occluded: false
  };
}

/** Whether deck.gl's `TerrainExtension` can move symbols to a terrain on a device. */
function isHeightMapSupported(device: Device): boolean {
  return device.type === 'webgpu' || device.isTextureFormatRenderable('rgba32float');
}

/** The kind of the common space of a viewport: in each kind, a place on the ground has one position. */
function getCommonSpaceKind(viewport: any): string {
  if (isGlobeViewport(viewport)) {
    return 'globe';
  }
  return isProjectedViewport(viewport) ? `projected:${viewport.crs?.signature}` : 'map';
}

/** The height in common space of a meter at a longitude and latitude. */
function getMeterRise(viewport: Viewport, [x, y]: number[], globe: boolean): number {
  // A meter alone has only a few digits against the radius of a globe.
  const height = 1000;
  const raised = viewport.projectPosition([x, y, height]);
  const rise = globe
    ? Math.hypot(...raised) - GLOBE_RADIUS
    : scaleFirstPersonHeight(viewport, y, raised as number[])[2];
  return rise / height;
}

/** A common-space position, moved up by `rise`. */
function getRaisedPosition([x, y, z = 0]: number[], rise: number, globe: boolean): number[] {
  if (globe) {
    const scale = 1 + rise / Math.hypot(x, y, z);
    return [x * scale, y * scale, z * scale];
  }
  return [x, y, z + rise];
}

/**
 * The size on the screen of a symbol that faces the viewer, against its own size. The shader sets the
 * size for the depth at sea level. The view then draws a symbol that a terrain raises nearer to it.
 */
function getDrawnPerspective(
  referenceDepth: number,
  {depth, sea}: SymbolAnchor,
  getPerspective = getScreenPerspective
): number {
  const perspective = getPerspective(referenceDepth, sea?.depth ?? depth);
  return sea && referenceDepth > 0 && depth > 0 && sea.depth > 0 ? (perspective * sea.depth) / depth : perspective;
}

/** What placement needs of a label layer's rows that does not change with the view. */
type PlacementGeometry = {
  key: unknown[];
  rules: SymbolPlacementRules;
  /**
   * Indices into `labelData`, in placement order. A label with variable anchors is placed from its
   * first row, and its other rows follow it (see `LabelRow.textAnchorIndex`).
   */
  order: number[];
  /** The rank of each row (see `PlacementSymbol.rank`). */
  ranks: Uint32Array;
  textBoxes: Float64Array;
  /** Each row's `text-offset` in pixels, `x, y`, which its text box includes. */
  textOffsets: Float64Array;
  iconBoxes: Float64Array;
  textPadding: number;
  /** See `getPlacementCommons`. */
  commons?: {kind: string; positions: Float64Array};
  /** The height of the ground at each row on a terrain (see `getPlacementRises`). */
  rises?: {kind: string; revision: string; values: Float64Array; perMeter: Float64Array};
};

/** MapLibre GL JS's `perspectiveRatioCutoff`: symbols drawn smaller than this are not placed. */
const PERSPECTIVE_CUTOFF = 0.6;

/** The index of the feature of each row of `labelData`, in which the rows of a feature adjoin. */
function getFeatureRanks(labelData: readonly LabelRow[]): Uint32Array {
  const ranks = new Uint32Array(labelData.length);
  for (let i = 1; i < labelData.length; i++) {
    const feature = (labelData[i] as any).__source?.object;
    const isSame = feature && feature === (labelData[i - 1] as any).__source?.object;
    ranks[i] = ranks[i - 1] + (isSame ? 0 : 1);
  }
  return ranks;
}

/** A tile's place in MapLibre's placement order: deeper tiles first, then by x, then y. */
function compareTiles(a: any, b: any): number {
  const ia = a?.index;
  const ib = b?.index;
  if (!ia || !ib) {
    return 0;
  }
  return ib.z - ia.z || ia.x - ib.x || ia.y - ib.y;
}

/** Turn billboards along lines as a globe or a map draws the lines (`getLineAngleExtensions`). */
const [GLOBE_LINE_ANGLE_EXTENSIONS, MAP_LINE_ANGLE_EXTENSIONS] = [{}, {mercator: true}].map(
  view => ({
    free: new GlobeLineAngleExtension({...view, keepUpright: false}),
    upright: new GlobeLineAngleExtension({...view, keepUpright: true}),
    // Text kept upright turns around without its `text-offset` (see `withLineDirection`).
    uprightText: new GlobeLineAngleExtension({...view, keepUpright: true, keepOffsetSide: true}),
    // The box of a label whose glyphs have their own places on the screen.
    box: new GlobeLineAngleExtension({...view, keepUpright: false, isBoxOnly: true}),
    uprightBox: new GlobeLineAngleExtension({
      ...view,
      keepUpright: true,
      keepOffsetSide: true,
      isBoxOnly: true
    }),
    // Icons with `icon-rotate`.
    rotated: new GlobeLineAngleExtension({...view, keepUpright: false, rotated: true}),
    rotatedUpright: new GlobeLineAngleExtension({...view, keepUpright: true, rotated: true})
  })
);

/** Draw symbols by the zoom and by the depth of their anchor (see `getSymbolSizeProps`). */
const SYMBOL_PERSPECTIVE_EXTENSIONS = {
  damped: new SymbolPerspectiveExtension(),
  constant: new SymbolPerspectiveExtension({isConstant: true}),
  none: new SymbolPerspectiveExtension({isDepthUsed: false})
};

/** By rotation and pitch alignment, shared so that deck.gl does not see the extensions change. */
const SYMBOL_ALIGNMENT_EXTENSIONS = {
  map: {
    map: new SymbolAlignmentExtension({rotation: 'map', pitch: 'map'}),
    viewport: new SymbolAlignmentExtension({rotation: 'map', pitch: 'viewport'})
  },
  viewport: {
    map: new SymbolAlignmentExtension({rotation: 'viewport', pitch: 'map'}),
    // Not drawn: a billboard as it is.
    viewport: new SymbolAlignmentExtension({rotation: 'viewport', pitch: 'viewport'})
  }
};
/** How deck.gl draws a layer with `billboard: false` on a map. */
const MAP_PLANE_ALIGNMENT: SymbolAlignment = {rotation: 'map', pitch: 'map'};

/** One quad of an icon stretched by `icon-text-fit`, as a `StretchIconLayer` draws it. */
type FittedIconPart = {
  /** The mapping entry of the quad's part of the image (see `getStretchIconMapping`). */
  name: string;
  /** Height in pixels. */
  size: number;
  /**
   * `getIconStretch`: the width over the image part's aspect ratio at `size`, and what is beyond the
   * sides of the part.
   */
  stretch: [number, number, number];
  /** The quad's center in pixels from the anchor, before the icon turns. */
  offset: [number, number];
};

/** `text-anchor` / `icon-anchor` as a horizontal and vertical fraction from the center. */
const ANCHOR_FRACTIONS: Record<string, [number, number]> = {
  center: [0, 0],
  left: [-0.5, 0],
  right: [0.5, 0],
  top: [0, -0.5],
  bottom: [0, 0.5],
  'top-left': [-0.5, -0.5],
  'top-right': [0.5, -0.5],
  'bottom-left': [-0.5, 0.5],
  'bottom-right': [0.5, 0.5]
};

/** `text-anchor` as deck.gl `TextLayer` text anchor and alignment baseline. */
function getTextAnchorProps(anchor: unknown): {
  textAnchor: 'start' | 'middle' | 'end';
  alignmentBaseline: 'top' | 'center' | 'bottom';
} {
  const [x, y] = ANCHOR_FRACTIONS[String(anchor)] || ANCHOR_FRACTIONS.center;
  return {
    textAnchor: x < 0 ? 'start' : x > 0 ? 'end' : 'middle',
    alignmentBaseline: y < 0 ? 'top' : y > 0 ? 'bottom' : 'center'
  };
}

/**
 * MapLibre GL JS's shift of the vertical offset of variable anchors, in ems: the offset is to the
 * edge of the text box horizontally, but to the glyphs' baseline vertically, which MapLibre takes
 * to be 7 of the 24 units of an em from the box's edge (`variable_text_anchor.ts`).
 */
const VARIABLE_ANCHOR_BASELINE = 7 / 24;

/** A label anchor with variable anchors: the anchor, and its offset in ems of `text-size`. */
export type TextAnchorOffset = {anchor: string; offset: [number, number]};

/**
 * The offset of text at `anchor`, in ems, from `text-radial-offset` (`radial`) or from the size of
 * `text-offset`, as MapLibre GL JS's `evaluateVariableOffset`: away from the anchor point, in the
 * anchor's direction, with the vertical baseline shift.
 */
export function getVariableAnchorOffset(
  anchor: string,
  offset: number[],
  radial: boolean
): [number, number] {
  const [ax, ay] = ANCHOR_FRACTIONS[anchor] || ANCHOR_FRACTIONS.center;
  let x: number;
  let y: number;
  if (radial) {
    const distance = Math.max(0, Number(offset[0]) || 0);
    // A corner anchor is offset along the diagonal.
    const along = ax && ay ? distance / Math.SQRT2 : distance;
    x = ax ? along : 0;
    y = ay ? along : 0;
  } else {
    x = ax ? Math.abs(Number(offset[0]) || 0) : 0;
    y = ay ? Math.abs(Number(offset[1]) || 0) : 0;
  }
  // `left` (ax < 0) moves the text right of the point, `top` (ay < 0) below it.
  return [
    ax < 0 ? x : ax > 0 ? -x : 0,
    ay < 0 ? y - VARIABLE_ANCHOR_BASELINE : ay > 0 ? -y + VARIABLE_ANCHOR_BASELINE : 0
  ];
}

type MVTLabelLayerState = {
  /** The placement this layer registered with, and its own when it has none from its props. */
  placement?: LabelPlacement | null;
  /**
   * What the placement holds for this layer. deck.gl makes a new layer instance at each render
   * and hands it the same state, so the placement holds this object, which points at the
   * current instance.
   */
  placementHandle?: PlacementLayer & {layer: MVTLabelLayer};
  /** The deck whose shared placement this layer uses, without a `labelPlacement` prop. */
  sharedPlacementKey?: object | null;
  /** The shared placement of `sharedPlacementKey`. */
  sharedPlacement?: LabelPlacement | null;
  /** The first of this layer's placement slots (see `getPlacementSlotAccessor`). */
  placementSlotBase?: number;
  /** Changes with every update, so a placement made before it is made again. */
  placementRevision?: number;
  /**
   * Changes whenever the rows change, and with them the slot of each symbol, so that the placement
   * places them at once (see `PlacementLayer.getPlacementSlotRevision`).
   */
  placementSlotRevision?: number;
  /** The rows `placementSlotRevision` was counted for. */
  placementSlotRows?: LabelRow[];
  /** See `getPlacementGeometry`. */
  placementGeometry?: PlacementGeometry;
  placementRowBoxes?: {key: unknown[]; boxes: WeakMap<LabelRow, Float64Array>};
  /** Each row's icon parts with `icon-text-fit` (see `getFittedIconParts`). */
  fittedIconParts?: {key: unknown[]; parts: (FittedIconPart[] | null)[]; revision: number};
  /** The data of each fitted icon layer, by its id (see `getFittedIconPieces`). */
  fittedIconPieces?: Map<string, {key: unknown[]; pieces: FittedIconPiece[]}>;
  placementCommons?: {kind: string; positions: WeakMap<LabelRow, number[]>};
  /** The slot accessor of the rows of `labelData`, here `rows`, from `placementSlotBase`. */
  placementSlots?: {rows: LabelRow[]; base: number; accessor: (row: LabelRow) => number};
  /** Flattened label rows generated from the current tile data. */
  labelData?: LabelRow[];
  /** `labelData` in draw order, the order every text and icon sublayer holds it in (see `getRows`). */
  textRows?: {
    source: LabelRow[];
    /** The values the order depends on (see `getDrawOrder`). */
    key: unknown[];
    rows: LabelRow[];
    /** The index in `rows` of each row of `labelData`. */
    indices: Uint32Array;
  };
  /** The bearing step the rows are ordered for, of a layer ordered by height on the screen. */
  orderBearing?: number;
  /** The non-data inputs `labelData` was computed with; a change recomputes it. */
  anchorKey?: string;
  /** The text and font `labelData`'s glyphs were loaded for (see `getGlyphKey`). */
  glyphKey?: string;
  /** The map bearing, in `BEARING_STEP` steps, that upright line labels were turned for. */
  bearingStep?: number;
  firstPersonText?: boolean;
  /** How the sublayers draw text along lines (see `getLineTextDrawing`). */
  lineTextDrawing?: LineTextDrawing | null;
  /** 1 while the layer waits for glyphs of the labels' text to load (see `hasLabelGlyphs`). */
  glyphLoads?: number;
  /** The glyph store the layer waits on while `glyphLoads` is 1. */
  glyphLoadStore?: unknown;
  /**
   * The glyph store's `generation` when it refused a font stack of `labelData`'s text, for a
   * layer of one tile's `data` (see `TileRows.refusedGeneration`).
   */
  refusedGeneration?: number;
  /** The CSS font of labels along lines last seen loading; see `isLineTextFontLoading`. */
  loadingFont?: string;
  /**
   * Each row's glyphs along its line, with what they were placed for, by the id of the view they
   * were placed in, the first view placed in first (see `getLineGlyphs`).
   */
  lineGlyphs?: Map<string, WeakMap<LabelRow, LineGlyphEntry>>;
  /** The halos of the label rows. */
  halos?: LabelHalos;
  /** The rows in draw order, style inputs and font atlas `halos` was computed with. */
  haloKey?: [LabelRow[] | undefined, string];
  /**
   * Label text for the current text update trigger and label rows, per feature, and the wrap
   * budget left for them. deck.gl reads each label's text several times per update; the cache
   * keeps every read the same once the budget runs out, and wraps each label once.
   */
  labelText?: {
    /** The text trigger, the rows and the font the text was wrapped for. */
    key: [string, LabelRow[] | undefined, string];
    budget: WrapBudget;
    labels: WeakMap<FeatureLike, string | undefined>;
    /** The sections of the labels with formatted text (see `getLabelSections`). */
    sections: WeakMap<FeatureLike, TextSections>;
    /** Per label row, whether it has text (see `getRowsWithText`). */
    rowsWithText?: boolean[];
    /** The rows, in draw order, of `rowsWithText`. */
    rowsWithTextSource?: LabelRow[];
  };
  /** The sprite textures of the icon layers, shared with other label layers. */
  iconTextures?: SharedTextureSet;
  /**
   * Style property values by compiled property, for the zoom and the feature states they were
   * evaluated with, by feature (see `evaluateStyleProperty`).
   */
  styleValues?: WeakMap<
    CompiledStyleProperty,
    {
      zoom: number;
      stateToken: number;
      images?: string[];
      values: WeakMap<FeatureLike, unknown>;
    }
  >;
  /** See `getSymbolSize`. */
  symbolSizes?: {text?: SymbolSize; icon?: SymbolSize};
  /** See `getSymbolPaint`. */
  symbolPaints?: {text?: SymbolPaint; icon?: SymbolPaint};
  /** In a `tiles` layer: each tile's anchors, by tile index, and the tiles they were combined for. */
  tileRows?: Map<string, TileRows>;
  rowTiles?: LabelTile[];
  /**
   * In a `tiles` layer: the world box its rows were kept in (see `getLabelRowArea`), or null when
   * it keeps all rows.
   */
  rowArea?: number[] | null;
  /**
   * In a `tiles` layer: the first row of the tiles before `rowArea` filters them, whose feature
   * gives a data-driven `text-font` (see `getFont`), so that a pan does not change the font.
   */
  fontRow?: LabelRow;
  /** The filter of a style layer if it reads the camera, else null: each placement applies it. */
  cameraFilter?: {styleLayer: StyleLayerLike | undefined; evaluator: StyleFilterEvaluator | null};
  iconData?: {rows: LabelRow[]; trigger: string; atlas: SpriteAtlas; data: LabelRow[]};
};

/** A label halo as deck.gl `TextLayer` draws it: an SDF outline color, width and blur. */
export type LabelHalo = {
  /** Halo color, RGBA with alpha in 0-255. */
  outlineColor: number[];
  /** `TextLayer` `outlineWidth` (see {@link getOutlineWidth}). */
  outlineWidth: number;
  /** `TextHaloBlurExtension` `textHaloBlurGamma` (see {@link getHaloBlurGamma}). */
  outlineBlur: number;
};

type LabelHalos = {
  /** The halo of all labels; null when they have none, or when `table` has their halos. */
  halo: LabelHalo | null;
  /**
   * The halo of each label for `LabelHaloExtension`, when they are not all the same, or when a new
   * feature state can change one of them.
   */
  table: Float32Array | null;
};

/** The paint properties that give a label its halo. */
const HALO_PROPERTIES = ['text-halo-color', 'text-halo-width', 'text-halo-blur', 'text-opacity'];

function isSameHalo(a: LabelHalo | null, b: LabelHalo | null): boolean {
  if (!a || !b) {
    return a === b;
  }
  return (
    a.outlineWidth === b.outlineWidth &&
    a.outlineBlur === b.outlineBlur &&
    a.outlineColor.every((value, index) => value === b.outlineColor[index])
  );
}

/**
 * Font atlas settings for label text. Glyphs are drawn as signed distance fields, so `TextLayer`
 * can outline them for `text-halo-*`. The distance field reaches as far as the widest halo:
 * MapLibre caps `text-halo-width` at a quarter of the text size, 16 pixels of a 64-pixel glyph.
 * `TextLayer` outlines no further out than `(0.75 - smoothing) * radius` pixels, 15.6 here, and
 * its halo edge fades over another `smoothing * radius` pixels, which the `buffer` keeps.
 * `TextLayer` draws the glyph edge at a fixed distance value, so a `cutoff` below the default 0.25
 * moves the drawn edge `(0.25 - cutoff) * radius` pixels outward, and the halo with it. At 0.24,
 * small text matches the stroke weight of a plain bitmap atlas more closely.
 */
const LABEL_FONT_SETTINGS = {
  sdf: true,
  fontSize: 64,
  buffer: 18,
  radius: 24,
  cutoff: 0.24,
  smoothing: 0.1
};

const GLYPH_FONT_RENDERER_FACTORIES = new WeakMap<GlyphStore, Map<string, () => unknown>>();

/**
 * The font stack of a layer whose `text-font` depends on the data: it has no glyphs, so every
 * character has a code of its own (see `getFontEncoder`), and neither the font atlas nor the text
 * depends on which label comes first.
 */
const DATA_DRIVEN_FONT_STACK = '';

/** `TextLayer`'s `_getFontRenderer` for a font stack of a glyph store, the same each time. */
function getGlyphFontRendererFactory(glyphs: GlyphStore, fontStack: string): () => unknown {
  let factories = GLYPH_FONT_RENDERER_FACTORIES.get(glyphs);
  if (!factories) {
    factories = new Map();
    GLYPH_FONT_RENDERER_FACTORIES.set(glyphs, factories);
  }
  let factory = factories.get(fontStack);
  if (!factory) {
    factory = () => getGlyphFontRenderer(glyphs, fontStack);
    factories.set(fontStack, factory);
  }
  return factory;
}

/** Shared by every text sublayer, so deck.gl does not see their extensions change. */
const TEXT_HALO_BLUR_EXTENSION = new TextHaloBlurExtension();

/** Shared by every icon sublayer with SDF images, so deck.gl does not see extensions change. */
const SDF_ICON_EXTENSION = new SdfIconExtension();

/** Shared by every text sublayer whose labels have different halos. */
const LABEL_HALO_EXTENSION = new LabelHaloExtension();

/**
 * `TextLayer` draws an outline of width `w` at `0.75 * w` atlas pixels outside the drawn glyph
 * edge, whatever the `cutoff`.
 */
const SDF_OUTLINE_SCALE = 0.75;

/**
 * Converts a `text-halo-width`, in pixels, to `TextLayer`'s `outlineWidth` for text of `textSize`
 * pixels, in an atlas of `fontSize` pixels per em. An atlas pixel is `textSize / fontSize` screen pixels, so the same halo needs a wider
 * outline on smaller text. As in MapLibre, the halo is at most a quarter of the text size.
 */
export function getOutlineWidth(
  haloWidth: number,
  textSize: number,
  fontSize: number = LABEL_FONT_SETTINGS.fontSize
): number {
  const atlasPixels = (Math.min(haloWidth, textSize / 4) * fontSize) / textSize;
  return atlasPixels / SDF_OUTLINE_SCALE;
}

/**
 * Glyphs along lines are placed again whenever the zoom crosses a step of `1 / LINE_GLYPH_ZOOM_STEPS`:
 * between steps, the line is scaled by less than 0.6% under its text.
 */
const LINE_GLYPH_ZOOM_STEPS = 128;

/**
 * On a pitched map, the distances between glyphs along a line also depend on the depth of the
 * label's anchor. Its glyphs are placed again when they change by a step of
 * `1 / LINE_GLYPH_DEPTH_STEPS` zoom levels: between steps, the line is scaled by at most 2.2%
 * under its text.
 */
const LINE_GLYPH_DEPTH_STEPS = 16;

/**
 * On a globe, the scale of the map at a label changes as the view moves, with the depth of the label
 * and with the latitude of the center. Its glyphs are placed again when it changes by a step of
 * `1 / LINE_GLYPH_GLOBE_STEPS` zoom levels: between steps, the line is scaled by at most 1.1% under
 * its text.
 */
const LINE_GLYPH_GLOBE_STEPS = 32;

/**
 * A row's glyphs along its line: `dx, dy, angle, mode` per character (see `LineGlyphPlacement`),
 * and the path its collision circles follow, `x, y` pixels from the anchor, or null when the text
 * does not fit on the line unturned. Text that must turn but does not fit turned keeps the unturned
 * path, with every glyph hidden.
 */
type RowLineGlyphs = {glyphs: Float32Array; path: number[] | null};

/**
 * A row's glyphs along its line at one zoom step, both ways round: `layout` is the unturned
 * placement (null when the text does not fit on the line), from which `getLineGlyphs` decides which
 * way the label reads; `turned` is null when `text-keep-upright` never turns it. `getVertical` gives
 * the same for text that is written down where its line is steep, and is null for text that never is.
 */
type RowGlyphPlacements = {
  count: number;
  layout: LineGlyphs | null;
  unturned: RowLineGlyphs;
  turned: RowLineGlyphs | null;
  getVertical:
    | (() => {layout: LineGlyphs | null; unturned: RowLineGlyphs; turned: RowLineGlyphs})
    | null;
};

/** The glyphs of a row in a view, and what `getLineGlyphs` placed them for. */
type LineGlyphEntry = {
  styleKey: string;
  /** The zoom of the size of the text, or 0 for a size that does not depend on the zoom. */
  sizeZoom: number;
  /** Null for a row without text. */
  text: LineText | null;
  /**
   * The zoom of the glyphs on a map or a globe (`getRowGlyphZoom`), with their `GroundScales`, or what
   * the places on the screen are for (`getScreenGlyphKey`).
   */
  key: unknown;
  placements: RowGlyphPlacements | null;
};

/** What the places of the glyphs of a label along a line need of its text (see `layOutLineText`). */
type LineText = {
  /** As `LineGlyphText`, for each character that has a place along the line. */
  offsets: number[];
  /** The index in the label of the character of each offset. */
  indexes: number[];
  /** The number of characters of the label, with its line breaks. */
  characterCount: number;
  lineOffsetX: number;
  lineOffsetY: number;
  /** `text-keep-upright`. */
  keepUpright: boolean;
  /** Whether each glyph is upright on its line (`text-rotation-alignment: viewport-glyph`). */
  hasUprightGlyphs: boolean;
  /** `text-rotate`, in radians clockwise. */
  turn: number;
  /**
   * The center of this turn for each character: how far below the place on the line it is, in pixels.
   * Null for glyphs that are not turned, and not written down.
   */
  centers: number[] | null;
  /** How far the middle of a line of text of one size is below the center of the turn, in pixels. */
  middle: number;
  /**
   * For text that is written down its line: how far the center of each character is from its place, in
   * pixels along the line, and whether it stays upright.
   */
  down?: {shift: number; isUpright: boolean}[];
  /** The same text written down its line where the line is steep, or null for text that never is. */
  getVertical: (() => LineText) | null;
};

/** How the size of the glyphs of a label on a map or a globe changes (see `getGroundScales`). */
type GroundScales = {
  /** Multiplies the places of the glyphs along the line. */
  places: number;
  /** The size of a glyph `y` pixels below the anchor, against its own size. */
  getGlyph: (y: number) => number;
  /** Changes with the scales. */
  key: string;
};

/**
 * How the text of labels along lines is drawn, as MapLibre GL JS draws its alignment:
 * - `map`: each glyph has its place on the line, in the plane of a flat map;
 * - `globe`: the same on the sphere of a globe (see `GlobeLineGlyphExtension`);
 * - `screen`: each glyph has its place on the line as the view draws it, and faces the viewer;
 * - `straight`: the label is turned to the segment of its anchor.
 */
type LineTextDrawing = 'map' | 'globe' | 'screen' | 'straight';

/**
 * Work done placing glyphs along lines, for benchmarks: rows placed, cached placements reused and
 * collision paths taken to the screen.
 */
export const LINE_GLYPH_STATS = {rows: 0, cacheHits: 0, placementPaths: 0};

/** The most views a label layer keeps the glyphs along lines of, as a main map and a minimap. */
const MAX_LINE_GLYPH_VIEWS = 4;

/**
 * Bearing step, in degrees, at which labels along lines are re-checked for `text-keep-upright`
 * while the map rotates. A label may read upside down by up to this much before it turns.
 */
const BEARING_STEP = 5;

/** Pitch step, in degrees, at which labels along lines are re-checked for text written down. */
const PITCH_STEP = 5;

/**
 * Average glyph advance, in ems, used to estimate a label's length when placing it along a line
 * where the text cannot be measured: without a canvas, or while the label font loads.
 */
const LINE_LABEL_EM_PER_CHARACTER = 0.6;

/** Advance, in ems, of a wide character (CJK, Hangul, fullwidth forms), which is about square. */
const LINE_LABEL_EM_PER_WIDE_CHARACTER = 1;

/** Code point ranges of wide characters: East Asian scripts and fullwidth forms. */
const WIDE_CHARACTER_RANGES: [number, number][] = [
  [0x1100, 0x115f],
  [0x2e80, 0xa4cf],
  [0xac00, 0xd7a3],
  [0xf900, 0xfaff],
  [0xfe30, 0xfe4f],
  [0xff00, 0xff60],
  [0xffe0, 0xffe6],
  [0x20000, 0x3fffd]
];

/** The estimated length of `text` in ems: about square for wide characters, narrower for others. */
export function getTextLengthEms(text: string): number {
  let ems = 0;
  for (const character of text) {
    const code = character.codePointAt(0)!;
    const wide = WIDE_CHARACTER_RANGES.some(([start, end]) => code >= start && code <= end);
    ems += wide ? LINE_LABEL_EM_PER_WIDE_CHARACTER : LINE_LABEL_EM_PER_CHARACTER;
  }
  return ems;
}

/**
 * Turns `offset`, `[x, y]` in pixels with y pointing down, by `angle` degrees counter-clockwise,
 * as deck.gl's `IconLayer` turns an icon by its `getAngle`.
 */
export function rotatePixelOffset([x, y]: number[], angle: number): [number, number] {
  if (!angle) {
    return [x, y];
  }
  const radians = (angle * Math.PI) / 180;
  const [cos, sin] = [Math.cos(radians), Math.sin(radians)];
  return [cos * x + sin * y, cos * y - sin * x];
}

/**
 * `getPixelOffset` for icons turned by `getAngle`. `IconLayer` turns an icon about its center and
 * then adds its pixel offset; MapLibre turns the whole icon, `icon-anchor` and `icon-offset`
 * included, about the anchor point. Turning the offset by the icon's angle does the same.
 */
function withIconAngle(
  getPixelOffset: (row: LabelRow, info: {index: number}) => [number, number],
  getAngle: ((row: LabelRow) => number) | null
): (row: LabelRow, info: {index: number}) => [number, number] {
  return getAngle
    ? (row, info) => rotatePixelOffset(getPixelOffset(row, info), getAngle(row))
    : getPixelOffset;
}

/**
 * `getPixelOffset` for text turned to the line it is placed along. MapLibre moves such text by
 * `text-offset` along and across the line's own direction, so the offset stays on the same side
 * of the line when `text-keep-upright` turns the text around. `TextLayer` adds the pixel offset
 * after turning the text, so the offset is turned here, by the line's direction.
 */
function withLineDirection(
  getPixelOffset: (row: LabelRow, info: {index: number}) => [number, number],
  turnsWithLine: boolean
): (row: LabelRow, info: {index: number}) => [number, number] {
  return turnsWithLine
    ? (row, info) => rotatePixelOffset(getPixelOffset(row, info), row.angle ?? 0)
    : getPixelOffset;
}

/** Whether a direction on the screen is steeper than 45 degrees. MapLibre then writes text down. */
function isPointingDown([x, y]: [number, number]): boolean {
  return Math.abs(y) > Math.abs(x);
}

/**
 * The glyphs of a label along a line as its sublayers draw them (see `LineGlyphPlacement`), hidden
 * without `placed`: the place and the angle of each glyph, `x, y, angle`.
 *
 * `scales` takes the places to where the shaders draw them. `text-rotate` turns each glyph about its own
 * center, as in MapLibre GL JS, and not about its place on the line.
 */
function getRowGlyphs(
  {offsets, indexes, characterCount, hasUprightGlyphs, turn, centers, middle, down}: LineText,
  placed: Float32Array | null,
  scales: Pick<GroundScales, 'places' | 'getGlyph'> | null
): Float32Array {
  const glyphs = new Float32Array(characterCount * 4);
  for (let i = 0; i < characterCount; i++) {
    glyphs[i * 4 + 3] = -1;
  }
  for (let i = 0; placed && i < offsets.length; i++) {
    let x = placed[i * 3];
    let y = placed[i * 3 + 1];
    let angle = hasUprightGlyphs ? 0 : placed[i * 3 + 2];
    let mode = 1;
    if (scales) {
      x *= scales.places;
      y *= scales.places;
    }
    if (turn || down) {
      const scale = scales ? scales.getGlyph(y) : 1;
      const along = (down?.[i].shift ?? 0) * scale;
      const center = centers ? centers[i] * scale : 0;
      const [cos, sin] = turn ? [Math.cos(turn), Math.sin(turn)] : [1, 0];
      // From the center of the turn to the point about which the shaders turn the glyph.
      let [px, py] = [along, -center];
      if (down?.[i].isUpright) {
        // The shaders turn the height of the character in the text to the direction of the line, but
        // this height is across the line.
        const height = center + middle * scale;
        [px, py] = [along - height, middle * scale];
      }
      const [dx, dy] = rotatePixelOffset(
        [cos * px - sin * py, center + sin * px + cos * py],
        angle
      );
      x += dx;
      y += dy;
      angle -= (turn * 180) / Math.PI;
      // An upright character is turned against the line, which runs down.
      angle += down?.[i].isUpright ? 90 : 0;
      // The shaders of a globe would give the glyph the size that it has at the new place.
      mode = scales ? scale / scales.getGlyph(y) : 1;
    }
    glyphs.set([x, y, angle, mode], indexes[i] * 4);
  }
  return glyphs;
}

/**
 * What the places of glyphs on the screen of `viewport`, from the anchor of their label, depend on: the
 * viewport itself, or a text for a view that draws all parts of a map at the same scale. Such a view can
 * move without a change of these places.
 */
function getScreenGlyphKey(viewport: any): unknown {
  const m = viewport.pixelProjectionMatrix as number[];
  if (isGlobeViewport(viewport) || m[3] !== 0 || m[7] !== 0) {
    return viewport;
  }
  return [m[0], m[1], m[4], m[5], m[11], m[15], getSymbolReferenceDepth(viewport)].join();
}

/**
 * Whether a symbol's text or icon turns with the line it is placed along: with
 * `*-rotation-alignment: map`, or `auto` (the default) under line placement, as in MapLibre.
 */
function isAlignedToMap(alignment: unknown, placement: string): boolean {
  return alignment === 'map' || ((alignment ?? 'auto') === 'auto' && isLinePlacement(placement));
}

/**
 * `text-rotation-alignment` and `text-pitch-alignment`, or those of the icon, as MapLibre GL JS
 * resolves them (`SymbolStyleLayer.recalculate`): `auto` rotation is `map` along lines and
 * `viewport` at points, and `auto` pitch takes the resolved rotation.
 */
export function getResolvedAlignment(
  rotation: unknown,
  pitch: unknown,
  placement: string
): SymbolAlignment {
  const resolvedRotation = isAlignedToMap(rotation, placement) ? 'map' : 'viewport';
  const resolvedPitch =
    pitch === 'map' || pitch === 'viewport' ? pitch : resolvedRotation;
  return {rotation: resolvedRotation, pitch: resolvedPitch};
}

/**
 * How a symbol is drawn for its resolved alignment: as the layer's `billboard` prop draws it
 * (`billboard`), flat in the map plane of a flat map (`map-plane`), or as a billboard that
 * `SymbolAlignmentExtension` aligns in the shader.
 */
type SymbolDrawing = 'billboard' | 'map-plane' | SymbolAlignment;

/** A function that calls `compute` the first time, and returns its result each time. */
function once<T>(compute: () => T): () => T {
  let result: {value: T} | null = null;
  return () => (result ??= {value: compute()}).value;
}

/**
 * The length on the screen of a line down the ground in the center of a view, for a length of 1. It
 * changes in steps of the pitch, as the direction in which labels read in steps of the bearing.
 */
function getGroundTilt(viewport: {pitch?: number} | undefined): number {
  const radians = (Math.round((viewport?.pitch || 0) / PITCH_STEP) * PITCH_STEP * Math.PI) / 180;
  // The pitch of a first-person view is measured from the horizon.
  return isGeographicFirstPersonViewport(viewport) ? Math.abs(Math.sin(radians)) : Math.cos(radians);
}

/** One way to draw a label at a point: at a variable anchor or none, and written in a direction. */
type TextVariant = {anchor: TextAnchorOffset | null; isVertical: boolean};

/** The alignment that turns or tilts a symbol in a view, or null for a billboard as it is. */
function getDrawnAlignment(drawing: SymbolDrawing, isGlobe: boolean): SymbolAlignment | null {
  if (drawing === 'map-plane') {
    return isGlobe ? null : MAP_PLANE_ALIGNMENT;
  }
  return drawing === 'billboard' ? null : drawing;
}

/**
 * How a symbol at a point is drawn in `viewport`. A symbol that is not on the ground (`hasHeight`)
 * can reach the near plane or the far plane. In the map plane, it takes a `SymbolAlignmentExtension`:
 * all of it then has the depth of its anchor, and the planes do not cut it.
 */
function getSymbolDrawing(
  alignment: SymbolAlignment,
  viewport: any,
  hasHeight: boolean
): SymbolDrawing {
  const {rotation, pitch} = alignment;
  if (rotation === 'viewport' && pitch === 'viewport') {
    return 'billboard';
  }
  return rotation === 'map' && pitch === 'map' && !isGlobeViewport(viewport) && !hasHeight
    ? 'map-plane'
    : alignment;
}

/**
 * Work, in point-to-segment distance tests, that polygon label searches may spend per tile and
 * style layer. Tile geometry is untrusted; past this budget, remaining polygons get no label.
 */
const TILE_POLE_SEARCH_SEGMENT_TESTS = 2e7;

/**
 * Work, in steps along lines and vertices checked for bends, that labels along lines may spend
 * per tile and style layer. Past this budget, remaining placements on the tile are skipped.
 */
const TILE_LINE_ANCHOR_STEPS = 1e6;

/**
 * Line-breaking steps (see `WrapBudget`) that label wrapping may spend per tile and style layer
 * each time the labels' text is evaluated: about 60 labels of the longest wrapped length in
 * ideographs, far more than real labels need. Past it, labels are drawn unwrapped.
 */
const TILE_WRAP_BUDGET_STEPS = 2e6;

const geoJsonDefaultProps = {...GeoJsonLayer.defaultProps} as Omit<
  typeof GeoJsonLayer.defaultProps,
  'data'
>;
delete (geoJsonDefaultProps as typeof GeoJsonLayer.defaultProps).data;

const functionIds = new WeakMap<object, number>();
let lastFunctionId = 0;

/** A stable number per function object, so a replaced function changes an update trigger. */
function getFunctionId(value: object): number {
  let id = functionIds.get(value);
  if (id === undefined) {
    id = ++lastFunctionId;
    functionIds.set(value, id);
  }
  return id;
}

/**
 * Replaces style-spec token placeholders in a label template.
 */
function resolveTokenString(template: unknown, properties?: Record<string, any>): string | null {
  if (typeof template !== 'string') {
    return null;
  }

  return template.replace(/\{([^}]+)\}/g, (_, token) => {
    const value = properties?.[token];
    return value === null || value === undefined ? '' : String(value);
  });
}

/** Returns the first vertex of each part of a line, where MapLibre places a point label. */
function getLineStarts({type, coordinates}: {type: string; coordinates: any}): number[][] {
  const parts: number[][][] = type === 'LineString' ? [coordinates] : coordinates;
  return parts.flatMap(part => part.slice(0, 1));
}

/**
 * MapLibre places a point label on a polygon at its pole of inaccessibility, found to within 16
 * units of the tile's 8192-unit extent.
 */
const POLE_PRECISION_TILE_FRACTION = 16 / 8192;

/**
 * Returns one point-label anchor per polygon, at its pole of inaccessibility. Tile-local
 * coordinates are planar already; longitude/latitude (globe tiles) are searched in Web Mercator
 * world units, with the precision of a tile at `zoom`, and converted back. Each search draws on
 * the shared `budget`; once it is spent, the remaining polygons get no anchor. Anchors outside
 * `bounds` (`[minX, minY, maxX, maxY)`, the tile's own extent) are dropped, so a polygon that lies
 * in the buffer of two tiles is labelled once.
 */
function getPolygonAnchors(
  polygons: number[][][][],
  geographic: boolean,
  zoom: number,
  budget: PoleSearchBudget,
  bounds: number[] | null
): number[][] {
  const precision = geographic
    ? POLE_PRECISION_TILE_FRACTION / 2 ** Math.max(0, Math.floor(zoom))
    : POLE_PRECISION_TILE_FRACTION;
  const anchors: number[][] = [];
  for (const polygon of polygons) {
    if (!Array.isArray(polygon) || polygon.length === 0) {
      continue;
    }
    const rings = geographic ? polygon.map(ring => ring.map(lngLatToWorld)) : polygon;
    // One polygon may spend at most the single-search default, and never more than the tile has.
    const polygonBudget = {
      segmentTests: Math.min(DEFAULT_POLE_SEARCH_SEGMENT_TESTS, budget.segmentTests)
    };
    const start = polygonBudget.segmentTests;
    const pole = getPoleOfInaccessibility(rings, precision, polygonBudget);
    budget.segmentTests -= start - polygonBudget.segmentTests;
    if (!pole) {
      continue;
    }
    const anchor = geographic ? worldToLngLat(pole) : pole;
    if (!bounds || isAnchorInTile(anchor, bounds, geographic)) {
      anchors.push(anchor);
    }
  }
  return anchors;
}

/** Half-open bounds test, so a point on a shared tile edge belongs to exactly one tile. */
function isInsideBounds([x, y]: number[], [minX, minY, maxX, maxY]: number[]): boolean {
  return x >= minX && x < maxX && y >= minY && y < maxY;
}

/**
 * Whether an anchor is in the tile with `bounds` (see `getTileBounds`). An anchor on the edge of two
 * tiles is in the tile to the east or south of the edge, as in MapLibre GL JS. For longitude and
 * latitude, the rule is that of `getTileNumber`.
 */
function isAnchorInTile(anchor: number[], bounds: number[], geographic: boolean): boolean {
  if (!geographic) {
    return isInsideBounds(anchor, bounds);
  }
  const [west, south, east, north] = bounds;
  const [minX, minY] = lngLatToWorld([west, north]);
  const [maxX, maxY] = lngLatToWorld([east, south]);
  const tolerance = TILE_EDGE_TOLERANCE * (maxX - minX);
  const [x, y] = lngLatToWorld(anchor);
  return isInsideBounds([x + tolerance, y + tolerance], [minX, minY, maxX, maxY]);
}

/** Whether a point lies strictly inside bounds, off their edges. */
function isStrictlyInsideBounds([x, y]: number[], [minX, minY, maxX, maxY]: number[]): boolean {
  return x > minX && x < maxX && y > minY && y < maxY;
}

/** Longitude/latitude to Web Mercator world units, `[0, 1]` across the world. */
function lngLatToWorld([lng, lat]: number[]): number[] {
  const latitude = Math.max(-85.051129, Math.min(85.051129, lat));
  const y = Math.log(Math.tan(Math.PI / 4 + (latitude * Math.PI) / 360));
  return [(lng + 180) / 360, 0.5 - y / (2 * Math.PI)];
}

function worldToLngLat([x, y]: number[]): number[] {
  const latitude = (360 / Math.PI) * Math.atan(Math.exp((0.5 - y) * 2 * Math.PI)) - 90;
  return [x * 360 - 180, latitude];
}

/**
 * Screen pixels around a map view within which a `tiles` layer keeps its label rows. Placement
 * places only the symbols that reach within `PLACEMENT_VIEWPORT_PADDING` of the view. A row stays
 * kept while its anchor is within `LABEL_ROW_REFRESH_MARGIN` of the view, so only a label that
 * reaches more than 380 pixels from its anchor can lose its part in the view, or no longer hide a
 * label there. Labels sized in meters or common units grow with zoom, and keep all rows.
 */
export const LABEL_ROW_MARGIN = 800;

/**
 * The layer keeps its rows again when the view with this margin leaves the area kept, or when the
 * area is larger than the view with twice `LABEL_ROW_MARGIN`, as after a zoom in. This margin is
 * the least margin that kept rows have around the view.
 */
export const LABEL_ROW_REFRESH_MARGIN = 480;

/**
 * The Web Mercator world box (`[minX, minY, maxX, maxY]`, `[0, 1]` across the world) of the screen
 * of a single flat map view with `margin` pixels around it, or null when rows are not filtered: in
 * a globe, projected or first-person view, with several views, when a corner of the screen with the
 * margin is above the horizon of a pitched view, or when the box crosses the antimeridian.
 */
export function getLabelRowArea(
  viewport: Viewport | undefined,
  margin: number,
  viewCount = 1
): number[] | null {
  if (
    viewCount !== 1 ||
    !(viewport instanceof WebMercatorViewport) ||
    isGlobeViewport(viewport) ||
    isProjectedViewport(viewport) ||
    isGeographicFirstPersonViewport(viewport)
  ) {
    return null;
  }
  // Every label layer checks the same viewport at each frame: calculate each box once.
  let boxes = rowAreas.get(viewport);
  if (!boxes) {
    boxes = new Map();
    rowAreas.set(viewport, boxes);
  }
  let area = boxes.get(margin);
  if (area === undefined) {
    area = getViewportBox(viewport, margin);
    boxes.set(margin, area);
  }
  return area;
}

/** The label row area boxes of each viewport, by margin (see `getLabelRowArea`). */
const rowAreas = new WeakMap<Viewport, Map<number, number[] | null>>();

/** `getLabelRowArea` of a flat Web Mercator viewport, not cached. */
function getViewportBox(viewport: WebMercatorViewport, margin: number): number[] | null {
  const {width, height} = viewport;
  const m = viewport.pixelProjectionMatrix;
  const box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const corner of [
    [-margin, -margin],
    [width + margin, -margin],
    [-margin, height + margin],
    [width + margin, height + margin]
  ]) {
    const lngLat = viewport.unproject(corner);
    // A corner above the horizon meets the ground behind the camera (w <= 0). This also holds when
    // `padding` moves the principal point away from the screen center.
    const [px, py, pz] = viewport.projectPosition(lngLat);
    if (!(m[3] * px + m[7] * py + m[11] * (pz || 0) + m[15] > 0)) {
      return null;
    }
    const [x, y] = lngLatToWorld(lngLat);
    box[0] = Math.min(box[0], x);
    box[1] = Math.min(box[1], y);
    box[2] = Math.max(box[2], x);
    box[3] = Math.max(box[3], y);
  }
  return box.every(Number.isFinite) && box[0] >= 0 && box[2] <= 1 ? box : null;
}

/** Whether box `outer` holds box `inner`. */
function isBoxInside(outer: number[], inner: number[]): boolean {
  return (
    outer[0] <= inner[0] && outer[1] <= inner[1] && outer[2] >= inner[2] && outer[3] >= inner[3]
  );
}

/**
 * What the line placements of one tile and style layer share: how label text is measured, in ems,
 * and the anchors placed so far per label text (see `isNearSameText`).
 */
type LinePlacementContext = {
  measureText: (text: string, scales?: number[]) => number;
  placed: Map<string, number[][]>;
  /** Whether text that can be written vertically is written down along steep lines. */
  isWrittenDown: boolean;
};

/**
 * The deepest tile zoom to which an overzoomed tile is split to place labels along lines: MapLibre
 * splits up to `maxZoom - zoomLevelsToOverscale`, 22 and 4 by default.
 */
const MAX_SPLIT_TILE_ZOOM = 18;

/**
 * The most steps that the split of one line of an overzoomed tile may take. A line that needs more
 * is laid out whole, as with `stableLineLabels`. Else the split alone could spend the placement
 * budget, and the line would have no labels.
 */
const MAX_LINE_SPLIT_STEPS = DEFAULT_LINE_ANCHOR_STEPS / 8;

/**
 * MapLibre's `anchorIsTooClose`: whether `point` lies within `distance` of an anchor already
 * placed for `text`; if not, the point is recorded. Anchors are kept in a grid of `distance`
 * cells, so each check reads a few cells, rather than every anchor of the same text.
 */
function isNearSameText(
  placed: Map<string, number[][]>,
  text: string,
  [x, y]: number[],
  distance: number
): boolean {
  if (!(distance > 0) || !Number.isFinite(x / distance) || !Number.isFinite(y / distance)) {
    return false;
  }
  const column = Math.floor(x / distance);
  const row = Math.floor(y / distance);
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      for (const [px, py] of placed.get(`${column + dx},${row + dy},${text}`) || []) {
        if (Math.hypot(px - x, py - y) < distance) {
          return true;
        }
      }
    }
  }
  const key = `${column},${row},${text}`;
  const cell = placed.get(key);
  if (cell) {
    cell.push([x, y]);
  } else {
    placed.set(key, [[x, y]]);
  }
  return false;
}

function isLinePlacement(placement: string): boolean {
  return placement === 'line' || placement === 'line-center';
}

/**
 * The lines that `symbol-placement: line` and `line-center` label: as in MapLibre GL JS, the lines
 * of a feature or the rings of its polygons.
 */
function getLabelLines({geometry}: FeatureLike): number[][][] {
  switch (geometry?.type) {
    case 'LineString':
      return [geometry.coordinates];
    case 'MultiLineString':
    case 'Polygon':
      return geometry.coordinates || [];
    case 'MultiPolygon':
      return (geometry.coordinates || []).flat();
    default:
      return [];
  }
}

/** The size, in pixels, at which MapLibre GL JS lays out glyphs, and the icons along lines. */
const GLYPH_SIZE = 24;

/** The rows whose `part` (text or icon) is drawn by the same sublayers, with the same collision. */
type SymbolPartGroup = {
  /** Appended to the ids of the group's sublayers. */
  idSuffix: string;
  /** Per row, whether the row is in the group; `null` when every row is. */
  rows: boolean[] | null;
};

/** `accessor` for the rows in `rows` and `fallback` for the others; `accessor` when `rows` is null. */
function createRowsAccessor<T>(
  rows: boolean[] | null,
  accessor: (row: LabelRow, info: {index: number}) => T,
  fallback: T
): (row: LabelRow, info: {index: number}) => T {
  return rows ? (row, info) => (rows[info.index] ? accessor(row, info) : fallback) : accessor;
}

/**
 * Renders label text for decoded vector-tile features, with optional geometry
 * passthrough for debugging.
 */
export class MVTLabelLayer extends CompositeLayer<MVTLabelLayerProps> {
  /** Deck.gl layer name. */
  static layerName = 'MVTLabelLayer';

  /** Default props for {@link MVTLabelLayer}. */
  static defaultProps: DefaultProps<MVTLabelLayerProps> = {
    ...geoJsonDefaultProps,
    billboard: true,
    renderGeometry: false,
    labelSizeUnits: 'pixels',
    fontFamily: null,
    glyphs: null,
    stableLineLabels: false
  };

  /** Current label-row state. */
  state: MVTLabelLayerState = undefined!;

  /** Not loaded while the glyphs of its labels load: their tiles are not labelled yet. */
  get isLoaded(): boolean {
    return super.isLoaded && !this.state?.glyphLoads;
  }

  /** The tile whose anchors are being placed, in a `tiles` layer; see `getTileProps`. */
  private placingTile: LabelTile | null = null;

  /**
   * The writing modes, and the text variants of each feature (see `getTextVariants`): each row reads
   * them several times. They are not in the state, which an accessor of a replaced layer still
   * reads: it would write the variants of its own style there.
   */
  private writingModes: string[] | null = null;
  private textVariants = new WeakMap<object, TextVariant[]>();

  /** The tile props that anchors are placed with: the tile being placed, or this layer's. */
  getTileProps(): Pick<
    MVTLabelLayerProps,
    'tileFeatures' | 'tileBoundingBox' | 'tileZoom' | 'tileMaxZoom' | 'tileSize'
  > {
    return this.placingTile ?? this.props;
  }

  /** A picked label of a `tiles` layer reports its tile. */
  getPickingInfo(params: any): any {
    const row = params.info?.object;
    const info: any = super.getPickingInfo(params);
    if (row?.__tile) {
      info.tile = row.__tile;
    }
    return info;
  }

  /**
   * The image name `icon-image` gives a feature, with its tokens resolved: empty for none. While the
   * sprites load, an `["image", ...]` expression still names its image, which is not available yet.
   */
  getIconImageName(feature: FeatureLike): string {
    const iconImage = this.getStyleProperty('icon-image');
    if (!iconImage) {
      return '';
    }
    const value = iconImage.evaluate(
      this.getPropertyZoom(iconImage),
      feature,
      getSpriteImageNames(this.props.spriteAtlases)
    );
    const isExpression = Array.isArray(this.props.styleLayer?.layout?.['icon-image']);
    return value === null || value === undefined
      ? ''
      : isExpression || iconImage.isFeatureDependent
        ? String(value)
        : resolveTokenString(String(value), feature.properties) || '';
  }

  /**
   * Resolves `icon-image` for a feature against the loaded sprites. Legacy `{token}` names are
   * resolved as in `text-field`. Returns `null`, and warns once per name, when no sprite has it.
   */
  getIcon(feature: FeatureLike): ResolvedSpriteIcon | null {
    const name = this.getIconImageName(feature);
    if (!name) {
      return null;
    }
    const icon = resolveSpriteIcon(this.props.spriteAtlases || undefined, name);
    if (!icon) {
      warnMissingIcon(name);
    }
    return icon;
  }

  /**
   * `text-size` or `icon-size` from the integer zoom to the next one. The data of the symbols has
   * the size of `SymbolSize.getDataSize`, and `SymbolPerspectiveExtension` draws them at their size
   * at the zoom of the view.
   */
  getSymbolSize(part: 'text' | 'icon'): SymbolSize {
    const property = this.getStyleProperty(`${part}-size`);
    const zoom = getLayoutZoom(this.props.zoom || 0);
    let size = this.state?.symbolSizes?.[part];
    if (!size || size.property !== property || size.zoom !== zoom) {
      size = new SymbolSize(property, Number(getStylePropertyDefault(`${part}-size`)), zoom);
      if (this.state) {
        this.state.symbolSizes = {...this.state.symbolSizes, [part]: size};
      }
    }
    return size;
  }

  /** `icon-size` of a feature's icon, at the size of its data (see `getSymbolSize`). */
  getIconScale(feature: FeatureLike): number {
    return this.getSymbolSize('icon').getDataSize(feature);
  }

  /** Icon height in pixels: the image's CSS-pixel height scaled by `icon-size` (see `getIconScale`). */
  getIconSize(feature: FeatureLike): number {
    const icon = this.getIcon(feature);
    if (!icon) {
      return 0;
    }
    return (icon.entry.height / icon.entry.pixelRatio) * this.getIconScale(feature);
  }

  /**
   * Icon color: `icon-color` for SDF images, white otherwise (deck.gl draws unmasked icons in
   * their own colors), with `icon-opacity` as alpha.
   */
  getIconColor(feature: FeatureLike): number[] {
    const opacity = getSymbolOpacity(this.evaluateStyleProperty('icon-opacity', feature));
    const icon = this.getIcon(feature);
    const color = icon?.entry.mask
      ? (this.evaluateStyleProperty('icon-color', feature) as number[] | undefined) || [0, 0, 0, 1]
      : [255, 255, 255, 1];
    return withOpacity(color, opacity);
  }

  /**
   * `SdfIconExtension` `getSdfIcon`: `[1, icon-size, icon-halo-width, icon-halo-blur]` for an SDF
   * image, and `[0, 1, 0, 0]` for any other image, which MapLibre draws without a halo.
   */
  getSdfIcon(feature: FeatureLike): [number, number, number, number] {
    if (!this.getIcon(feature)?.entry.mask) {
      return [0, 1, 0, 0];
    }
    const width = Number(this.evaluateStyleProperty('icon-halo-width', feature) ?? 0);
    const blur = Number(this.evaluateStyleProperty('icon-halo-blur', feature) ?? 0);
    return [1, this.getIconScale(feature), Math.max(width, 0) || 0, Math.max(blur, 0) || 0];
  }

  /**
   * `SdfIconExtension` `getSdfIconHaloColor`: `icon-halo-color` with `icon-opacity` as alpha, for
   * an SDF image with a positive `icon-halo-width`. Transparent otherwise: MapLibre draws no halo
   * at a width of 0 (the default) and none for other images.
   */
  getIconHaloColor(feature: FeatureLike): number[] {
    const [sdf, , width] = this.getSdfIcon(feature);
    if (!sdf || !(width > 0)) {
      return [0, 0, 0, 0];
    }
    const color = this.evaluateStyleProperty('icon-halo-color', feature) as number[] | undefined;
    const opacity = getSymbolOpacity(this.evaluateStyleProperty('icon-opacity', feature));
    return withOpacity(color, opacity);
  }

  /**
   * Icon pixel offset: `icon-anchor` places that edge or corner of the icon on the point, and
   * `icon-offset` shifts it by pixels scaled with `icon-size`, as in MapLibre. `scale` is the
   * `icon-size`: by default, that of the data.
   */
  getIconPixelOffset(
    feature: FeatureLike,
    scale = this.getIconScale(feature)
  ): [number, number] {
    const icon = this.getIcon(feature);
    if (!icon) {
      return [0, 0];
    }
    const width = (icon.entry.width / icon.entry.pixelRatio) * scale;
    const height = (icon.entry.height / icon.entry.pixelRatio) * scale;
    const [ax, ay] =
      ANCHOR_FRACTIONS[String(this.evaluateStyleProperty('icon-anchor', feature) ?? 'center')] ||
      ANCHOR_FRACTIONS.center;
    const offset = (this.evaluateStyleProperty('icon-offset', feature) as number[] | undefined) || [
      0, 0
    ];
    return [-ax * width + offset[0] * scale, -ay * height + offset[1] * scale];
  }

  /**
   * Text pixel offset from `text-offset`, which is in ems of `text-size`, or from a non-zero
   * `text-radial-offset`, which MapLibre GL JS takes instead, in the direction of `text-anchor`.
   * A layer with variable anchors takes its offset from its anchor at placement, which MapLibre
   * does only for point labels, so its line labels have none. `size` is the text size: by default,
   * that of the data.
   */
  getLabelPixelOffset(
    feature: FeatureLike,
    size = this.getLabelSize(feature)
  ): [number, number] {
    if (
      this.getStyleProperty('text-variable-anchor-offset') ||
      this.getStyleProperty('text-variable-anchor')
    ) {
      return [0, 0];
    }
    const radial = Number(this.evaluateStyleProperty('text-radial-offset', feature)) || 0;
    if (radial) {
      const anchor = String(this.evaluateStyleProperty('text-anchor', feature) ?? 'center');
      const [x, y] = getVariableAnchorOffset(anchor, [radial], true);
      return [x * size, y * size];
    }
    const offset = this.evaluateStyleProperty('text-offset', feature) as number[] | undefined;
    if (!offset) {
      return [0, 0];
    }
    return [offset[0] * size, offset[1] * size];
  }

  /**
   * The anchors a point label tries, in order, with their offsets in ems, from
   * `text-variable-anchor-offset`, or from `text-variable-anchor` with `text-radial-offset` (when
   * the layer sets it) or `text-offset`, as MapLibre GL JS's `getTextVariableAnchorOffset`; `null`
   * without variable anchors or along lines.
   */
  getTextAnchors(feature: FeatureLike, placement?: string): TextAnchorOffset[] | null {
    if (
      (!this.getStyleProperty('text-variable-anchor-offset') &&
        !this.getStyleProperty('text-variable-anchor')) ||
      isLinePlacement(placement ?? this.getSymbolPlacement())
    ) {
      return null;
    }
    const anchorOffsets = this.evaluateStyleProperty('text-variable-anchor-offset', feature);
    if (Array.isArray(anchorOffsets) && anchorOffsets.length >= 2) {
      const result: TextAnchorOffset[] = [];
      for (let i = 0; i + 1 < anchorOffsets.length; i += 2) {
        const anchor = String(anchorOffsets[i]);
        const [x = 0, y = 0] = (anchorOffsets[i + 1] as number[]) || [];
        const baseline = anchor.startsWith('top')
          ? -VARIABLE_ANCHOR_BASELINE
          : anchor.startsWith('bottom')
            ? VARIABLE_ANCHOR_BASELINE
            : 0;
        result.push({anchor, offset: [Number(x) || 0, (Number(y) || 0) + baseline]});
      }
      return result;
    }
    const anchors = this.evaluateStyleProperty('text-variable-anchor', feature);
    if (!Array.isArray(anchors) || !anchors.length) {
      return null;
    }
    // The style spec says not to set both offsets; MapLibre takes the radial one when it is set.
    const radial = Boolean(this.getStyleProperty('text-radial-offset'));
    const offset = radial
      ? [Number(this.evaluateStyleProperty('text-radial-offset', feature)) || 0]
      : ((this.evaluateStyleProperty('text-offset', feature) as number[] | undefined) ?? [0, 0]);
    return anchors.map(anchor => ({
      anchor: String(anchor),
      offset: getVariableAnchorOffset(String(anchor), offset, radial)
    }));
  }

  /** `text-writing-mode` at the integer zoom, for labels at points sized in pixels. */
  private getWritingModes(): string[] {
    if (!this.writingModes) {
      const property = this.getStyleProperty('text-writing-mode');
      const modes =
        property &&
        this.props.labelSizeUnits === 'pixels' &&
        !isLinePlacement(this.getSymbolPlacement())
          ? this.evaluateStyleProperty('text-writing-mode')
          : null;
      this.writingModes = Array.isArray(modes) ? [...new Set(modes.map(String))] : [];
    }
    return this.writingModes;
  }

  /** Whether a label of this layer can be drawn vertically. */
  private canDrawVertically(): boolean {
    return this.getWritingModes().includes('vertical');
  }

  /**
   * The ways a point label can be drawn, in the order in which placement tries them: each writing
   * mode that its text allows, at each variable anchor.
   */
  getTextVariants(feature: FeatureLike, placement?: string): TextVariant[] {
    let variants = this.textVariants.get(feature);
    if (!variants) {
      const anchors = this.getTextAnchors(feature, placement) ?? [null];
      const directions =
        this.canDrawVertically() &&
        // Formatted text with its own sizes, colors, fonts or images is horizontal.
        !this.getFormattedLabel(feature)?.sections &&
        canWriteVertically(this.getUnwrappedLabelText(feature) || '')
          ? this.getWritingModes().map(mode => mode === 'vertical')
          : [false];
      variants = directions.flatMap(isVertical => anchors.map(anchor => ({anchor, isVertical})));
      this.textVariants.set(feature, variants);
    }
    return variants;
  }

  /** The way a row's label is drawn (see `LabelRow.textAnchorIndex`). */
  private getRowVariant(row: LabelRow): TextVariant {
    const variants = this.getTextVariants((row as any).__source?.object ?? row);
    return variants[Math.min(row.textAnchorIndex ?? 0, variants.length - 1)];
  }

  /** Whether a row's label is written vertically. */
  private isRowVertical(row: LabelRow): boolean {
    return this.canDrawVertically() && this.getRowVariant(row).isVertical;
  }

  /** The variable anchor a row's label is drawn at, or `null`. */
  getRowTextAnchor(row: LabelRow): TextAnchorOffset | null {
    if (this.canDrawVertically()) {
      return this.getRowVariant(row).anchor;
    }
    const anchors = this.getTextAnchors((row as any).__source?.object ?? row);
    return anchors ? anchors[Math.min(row.textAnchorIndex ?? 0, anchors.length - 1)] : null;
  }

  /** The characters a row draws: the label, or its vertical form. */
  private getRowText(row: LabelRow): string | undefined {
    const label = this.getLabel((row as any).__source?.object ?? row);
    return label && this.isRowVertical(row) ? getVerticalText(label, this.getTextCodec()) : label;
  }

  /** The graphemes that the characters of a label stand for (see `encodeFontCharacter`). */
  private getTextCodec(): TextCodec {
    const {glyphs} = this.props;
    const decode = (character: string) => decodeFontCharacter(glyphs, '', character);
    return {
      decode: character => decode(character).character,
      encode: (grapheme, character) =>
        isFontCharacter(character)
          ? encodeFontCharacter(glyphs, decode(character).fontStack, grapheme)
          : grapheme
    };
  }

  /**
   * A row's anchor as a fraction of its label box (see `ANCHOR_FRACTIONS`). MapLibre turns vertical
   * text with its anchor and its offset, except for variable anchors.
   */
  private getRowAnchorFractions(row: LabelRow): [number, number] {
    const [ax, ay] = ANCHOR_FRACTIONS[this.getRowAnchor(row)] || ANCHOR_FRACTIONS.center;
    return this.isRowVertical(row) && !this.getRowTextAnchor(row) ? [-ay, ax] : [ax, ay];
  }

  /** The layout of a row's vertical label, in ems. */
  private getRowVerticalLayout(
    row: LabelRow,
    measure: (character: string) => number
  ): VerticalLayout {
    const feature = (row as any).__source?.object ?? row;
    const label = this.getLabel(feature) || '';
    const spacing = this.getLetterSpacing(feature, decodeFontText(this.props.glyphs, label));
    return getVerticalLayout(label, measure, spacing, this.getLineHeight(), this.getTextCodec());
  }

  /** The width and height in pixels of a row's label (see `measureLabel`). */
  private measureRowLabel(
    row: LabelRow,
    measure: (character: string) => number,
    lineHeight: number
  ): [number, number] {
    const feature = (row as any).__source?.object ?? row;
    if (!this.isRowVertical(row)) {
      return this.measureLabel(feature, measure, lineHeight);
    }
    const size = this.getSymbolSize('text').getLayoutSize(feature);
    const {width, height} = this.getRowVerticalLayout(row, measure);
    return [width * size, height * size];
  }

  /**
   * The box of a row's vertical label without its offset: `x, y, width, height` in ems from the
   * point of the label, y down. Null for a row that is not vertical.
   */
  private getVerticalBox(row: LabelRow): [number, number, number, number] | null {
    if (!this.isRowVertical(row)) {
      return null;
    }
    const {width, height} = this.getRowVerticalLayout(row, this.getCharacterMeasurer());
    const [ax, ay] = this.getRowAnchorFractions(row);
    return [-(ax + 0.5) * width, -(ay + 0.5) * height, width, height];
  }

  /**
   * Where each character of a row's vertical label is drawn, as `getLineGlyphs` of `LabelTextLayer`.
   * Null for a row that is not vertical.
   */
  private getVerticalGlyphs(row: LabelRow): Float32Array | null {
    const box = this.getVerticalBox(row);
    if (!box) {
      return null;
    }
    const size = this.getLabelSize((row as any).__source?.object ?? row);
    const {glyphs} = this.getRowVerticalLayout(row, this.getCharacterMeasurer());
    const [left, top, width] = box;
    const [dx, dy] = this.getRowPixelOffset(row);
    const turn = this.getTextRotateAngle()?.(row) ?? 0;
    const values = new Float32Array(glyphs.length * 4);
    glyphs.forEach(({x, y, angle}, i) => {
      const offset = [(left + width + x) * size + dx, (top + y) * size + dy];
      values.set([...rotatePixelOffset(offset as [number, number], turn), angle + turn, POINT_GLYPH_MODE], i * 4);
    });
    return values;
  }

  /** The `text-anchor` a row's label is drawn at: its variable anchor, or the feature's. */
  getRowAnchor(row: LabelRow): string {
    const variable = this.getRowTextAnchor(row);
    return variable
      ? variable.anchor
      : String(this.evaluateStyleProperty('text-anchor', (row as any).__source?.object ?? row));
  }

  /**
   * A row's text pixel offset at a text size: its variable anchor's, or the feature's
   * (`getLabelPixelOffset`).
   */
  getRowPixelOffset(
    row: LabelRow,
    size = this.getLabelSize((row as any).__source?.object ?? row)
  ): [number, number] {
    const variable = this.getRowTextAnchor(row);
    if (!variable) {
      const [x, y] = this.getLabelPixelOffset((row as any).__source?.object ?? row, size);
      return this.isRowVertical(row) ? [-y, x] : [x, y];
    }
    // MapLibre GL JS shifts the text by half its padded box (`calculateVariableLayoutShift`), so
    // `text-padding` moves the text away from the point too.
    const [ax, ay] = ANCHOR_FRACTIONS[variable.anchor] || ANCHOR_FRACTIONS.center;
    const padding = 2 * this.getTextPadding();
    return [variable.offset[0] * size - ax * padding, variable.offset[1] * size - ay * padding];
  }

  /**
   * Whether this layer's symbols can be above or below their anchors: `symbol-height-offset` needs
   * `symbol-placement: point`, as in MapLibre GL JS.
   */
  hasSymbolHeight(): boolean {
    const offset = this.getStyleProperty('symbol-height-offset');
    if (!offset || isLinePlacement(this.getSymbolPlacement())) {
      return false;
    }
    return (
      offset.isZoomDependent ||
      offset.isFeatureDependent ||
      getSymbolHeight(offset.evaluate(0)) !== 0
    );
  }

  /** The accessor of the position of a row's symbol: `symbol-height-offset` above its anchor. */
  private getPositionAccessor(): (row: LabelRow) => [number, number] | [number, number, number] {
    if (!this.hasSymbolHeight()) {
      return row => row.position as [number, number];
    }
    return row => {
      const feature = (row as any).__source?.object ?? row;
      const height = getSymbolHeight(this.evaluateStyleProperty('symbol-height-offset', feature));
      const [x, y, z = 0] = row.position;
      return [x, y, z + height];
    };
  }

  /** The update trigger of `getPositionAccessor`. */
  private getPositionTrigger(): string {
    return this.getStyleUpdateTrigger('symbol-height-offset', 'symbol-placement');
  }

  /**
   * Whether the heights are above sea level (`symbol-height-anchor: absolute`) and not above the
   * ground. The ground is at sea level where the basemap has no terrain.
   */
  private isAboveSeaLevel(): boolean {
    const zoom = getZoomBucket(this.props.zoom || 0);
    return this.getStyleProperty('symbol-height-anchor')?.evaluate(zoom) === 'absolute';
  }

  /**
   * The extensions of the basemap for the text and icon sublayers. `TerrainExtension` moves symbols
   * to the height of the terrain, so symbols at a height above sea level do not take it.
   * `TerrainVisibilityExtension` needs its height map, so these symbols do not fade behind the ground.
   */
  private getSymbolExtensions(): LayerExtension[] {
    const {extensions = []} = this.props;
    return this.isAboveSeaLevel()
      ? extensions.filter(
          extension =>
            !(extension instanceof TerrainExtension || extension instanceof TerrainVisibilityExtension)
        )
      : extensions;
  }

  /** Whether a terrain moves the symbols to its surface, whose height comes from `getPlacementRises`. */
  private isOnTerrain(): boolean {
    return this.getSymbolExtensions().some(extension => extension instanceof TerrainExtension);
  }

  /**
   * The first props of a text or icon sublayer. The sublayers on a terrain have their own ids:
   * deck.gl keeps the terrain state of a layer with its id, also after the terrain is removed.
   */
  private getSymbolSubLayerProps(id: string): any {
    const props = this.getSubLayerProps({id});
    return this.isOnTerrain() ? {...props, id: `${this.props.id}-terrain-${id}`} : props;
  }

  /** `text-padding`, in pixels. */
  getTextPadding(): number {
    const padding = Number(
      this.evaluateStyleProperty('text-padding') ?? getStylePropertyDefault('text-padding')
    );
    return Math.max(0, padding) || 0;
  }

  /**
   * The zoom at which a style property is evaluated for the data: the integer zoom for layout, and
   * the stepped zoom for paint (see `getZoomBucket`). The shaders draw `text-size` and `icon-size`,
   * and paint that depends on the zoom only, at the zoom of the view (see `getSymbolSize` and
   * `getSymbolPaint`).
   */
  getPropertyZoom(property: CompiledStyleProperty): number {
    const zoom = this.props.zoom || 0;
    return property.isLayout ? getLayoutZoom(zoom) : getZoomBucket(zoom);
  }

  /**
   * Update trigger for accessors that read `propertyNames`: the properties' style values, plus the
   * zoom of those that depend on zoom (see `getPropertyZoom`), the global state bound to the style
   * layer when any of them reads `["global-state", ...]` (see `bindStyleGlobalState`), and the
   * feature states when any of them reads `["feature-state", ...]`. A value edited in place, a new
   * zoom for a zoom-dependent value, or a new state for a value that reads it, re-evaluates the
   * accessor; other zoom changes do not. The data of paint that the shaders take at the zoom of the
   * view does not depend on the zoom (see `getSymbolPaint`).
   */
  getStyleUpdateTrigger(...propertyNames: string[]): string {
    const {styleLayer} = this.props;
    const values = propertyNames.map(name => {
      const value = styleLayer?.layout?.[name] ?? styleLayer?.paint?.[name];
      return value === undefined ? '' : JSON.stringify(value);
    });
    const zooms = new Set<number>();
    let globalState = '';
    let featureStates = '';
    for (const name of propertyNames) {
      const property = this.getStyleProperty(name);
      if (property?.isZoomDependent && this.getPaintDataValue(name, property) === undefined) {
        zooms.add(this.getPropertyZoom(property));
      }
      if (property?.isGlobalStateDependent) {
        globalState = `global-${getBoundGlobalStateId(styleLayer)}|`;
      }
      if (property?.isStateDependent) {
        featureStates = `state-${this.props.featureState?.token ?? 0}|`;
      }
    }
    return `${globalState}${featureStates}${[...zooms].join()}|${values.join('|')}`;
  }

  /** Update triggers for the icon accessors (see `getStyleUpdateTrigger`). */
  getIconUpdateTriggers(): Record<string, string> {
    const getTrigger = (...propertyNames: string[]) => this.getStyleUpdateTrigger(...propertyNames);
    const angle = `${this.state?.bearingStep}|${getTrigger(
      'icon-rotate',
      'icon-keep-upright',
      'icon-rotation-alignment',
      'icon-pitch-alignment'
    )}`;
    return {
      getIcon: getTrigger('icon-image'),
      getSize: getTrigger('icon-image', 'icon-size'),
      getSizeRange: getTrigger('icon-size'),
      getColor: getTrigger('icon-image', 'icon-color', 'icon-opacity'),
      getSdfIcon: getTrigger('icon-image', 'icon-size', 'icon-halo-width', 'icon-halo-blur'),
      getSdfIconHaloColor: getTrigger(
        'icon-image',
        'icon-halo-color',
        'icon-halo-width',
        'icon-opacity'
      ),
      // Turned icons turn their offset too (see `withIconAngle`).
      getPixelOffset: `${angle}|${getTrigger('icon-image', 'icon-size', 'icon-anchor', 'icon-offset')}`,
      getAngle: angle
    };
  }

  /** Supply uniform point label values to both the character and picking sublayers. */
  private getPointTextConstants(): {getSize?: number; getPixelOffset?: [number, number]} {
    const feature = this.getRows()[0]?.__source?.object;
    if (
      !feature ||
      !this.props.tiles ||
      this.getSymbolPlacement() !== 'point' ||
      // The offset of a vertical label turns with it (see `getRowPixelOffset`).
      this.canDrawVertically() ||
      !this.getStyleProperty('icon-image') ||
      this.getStyleProperty('text-rotate') ||
      this.getStyleProperty('text-variable-anchor') ||
      this.getStyleProperty('text-variable-anchor-offset') ||
      ['text-size', 'text-offset', 'text-anchor', 'text-radial-offset'].some(
        name => this.getStyleProperty(name)?.isFeatureDependent
      )
    ) {
      return {};
    }
    return {
      getSize: this.getLabelSize(feature),
      getPixelOffset: this.getLabelPixelOffset(feature)
    };
  }

  /** Combine tile columns in draw order (see `getRows`). Keep placement slots dynamic. */
  private getIconData(
    atlas: SpriteAtlas,
    trigger: string,
    getAngle: ((row: LabelRow) => number) | null
  ): LabelRow[] {
    const rows = this.getRows();
    const {rowTiles, tileRows, iconData} = this.state;
    if (!rowTiles || !tileRows || !rows.length) return rows;
    if (iconData?.rows === rows && iconData.trigger === trigger && iconData.atlas === atlas) {
      return iconData.data;
    }
    // The columns of the tiles are in the reverse of `labelData`.
    const isReversed = this.getSymbolOrder() === 'none';
    const reversed = isReversed ? rows : [...this.state.labelData!].reverse();
    const blocks: {block: LabelBlock; source: LabelRow[]}[] = [];
    let length = 0;
    for (let i = rowTiles.length - 1; i >= 0; i--) {
      const {x, y, z} = rowTiles[i].index;
      const entry = tileRows.get(getTileKey(x, y, z));
      const block = entry?.labelBlock;
      if (
        !entry ||
        !block ||
        block.atlas !== atlas ||
        entry.rows.length !== block.anchors.length
      ) {
        return rows;
      }
      blocks.push({block, source: entry.rows});
      length += block.anchors.length;
    }
    // Mixed zoom and projection clipping can remove individual anchors.
    const clipped = length !== rows.length;
    if (clipped && this.getSymbolPlacement() !== 'point') return rows;
    length = rows.length;
    const sizes = new Float32Array(length);
    const angles = new Float32Array(length);
    const offsets = new Float32Array(length * 2);
    let start = 0;
    for (const {block, source} of blocks) {
      const count = block.anchors.length;
      if (block.columns?.trigger !== trigger) {
        const columns = {
          trigger,
          sizes: new Float32Array(count),
          angles: new Float32Array(count),
          offsets: new Float32Array(count * 2)
        };
        for (let i = 0; i < count; i++) {
          const row = source[count - i - 1];
          const feature = row.__source!.object;
          const angle = getAngle?.(row) ?? 0;
          columns.sizes[i] = this.getIconSize(feature);
          columns.angles[i] = angle;
          const offset = this.getIconPixelOffset(feature);
          columns.offsets.set(getAngle ? rotatePixelOffset(offset, angle) : offset, 2 * i);
        }
        block.columns = columns;
      }
      if (clipped) {
        // Both filters preserve row order. Match by identity so repeated features
        // and anchors at a tile edge keep their own offsets and picking slots.
        const columns = block.columns;
        for (let i = 0; i < count; i++) {
          if (source[count - i - 1] !== reversed[start]) continue;
          sizes[start] = columns.sizes[i];
          angles[start] = columns.angles[i];
          offsets[2 * start] = columns.offsets[2 * i];
          offsets[2 * start + 1] = columns.offsets[2 * i + 1];
          start++;
        }
        continue;
      }
      sizes.set(block.columns.sizes, start);
      angles.set(block.columns.angles, start);
      offsets.set(block.columns.offsets, 2 * start);
      start += count;
    }
    if (start !== length) return rows;
    const drawIndices = isReversed ? null : this.getDrawIndices();
    const toDrawOrder = (values: Float32Array, size: number) => {
      if (!drawIndices) return values;
      const sorted = new Float32Array(values.length);
      for (let i = 0; i < length; i++) {
        for (let k = 0; k < size; k++) {
          sorted[drawIndices[length - 1 - i] * size + k] = values[i * size + k];
        }
      }
      return sorted;
    };
    const data = Object.assign(rows.slice(), {
      attributes: {
        getSize: {value: toDrawOrder(sizes, 1), size: 1},
        getAngle: {value: toDrawOrder(angles, 1), size: 1},
        getPixelOffset: {value: toDrawOrder(offsets, 2), size: 2}
      }
    });
    this.state.iconData = {rows, trigger, atlas, data};
    return data;
  }

  /**
   * One `IconLayer` per sprite that this layer's icons come from. Each holds every label row, so
   * an icon has the same row index, and so the same placement slot, as its own label. Rows whose
   * icon is in another sprite, or in none, draw nothing. With `icon-text-fit`, a sprite's layer
   * holds the quads of its rows' icons instead, each in its row's placement slot.
   *
   * `icon-image` is evaluated once per row. Each sprite's layer evaluates the other style
   * properties only for its own rows and gives every other row constants, so the style evaluation
   * across all layers is linear in the rows. The instance count is rows times the sprites a tile
   * uses (twice that when the rules differ), and only the style's `sprite` list adds sprites: tile
   * data cannot.
   */
  renderIconLayers(icons: (ResolvedSpriteIcon | null)[] = this.getRowIcons()): any[] {
    const {iconLoadOptions, billboard, spriteAtlases} = this.props;
    const labelRows = this.getRows();
    const atlases = new Set<SpriteAtlas>();
    for (const icon of icons) {
      if (icon) {
        atlases.add(icon.atlas);
      }
    }
    // The images in the text use the same textures.
    this.retainIconAtlases(this.hasTextImages() ? new Set(spriteAtlases) : atlases);
    if (!atlases.size) {
      return [];
    }
    const groups = this.getSymbolPartGroups('icon', () => this.getRowsWithText());
    const {
      props: angleProps,
      getAngle,
      getRotation,
      extensions: angleExtensions
    } = this.getIconAngleProps();
    const textFit = this.getStyleProperty('text-field') ? this.getIconTextFit() : 'none';
    const fitted = textFit === 'none' ? null : this.getFittedIconParts(icons, textFit);
    const iconTranslate = this.getSymbolTranslateProps('icon');
    const getPosition = this.getPositionAccessor();
    // deck.gl adds an extension's attributes only to a new layer: icons with the attribute of
    // `getLineRotation` are layers of their own.
    // A prefix: the id of a sprite, which ends the layer id, can be any text.
    const rotatedPrefix = angleExtensions.some(
      extension => extension instanceof GlobeLineAngleExtension && extension.opts.rotated
    )
      ? 'rotated-'
      : '';
    const iconSize = this.getSymbolSizeProps('icon');
    const imagePixelRatio = this.getImagePixelRatio(icons);
    // Sprite ids are arbitrary strings, so `${id}${idSuffix}` (and a copy's `-overlap`) can repeat
    // another sprite's id; a repeated id gets a number.
    const ids = new Set<string>();
    const getUniqueId = (id: string) => {
      let unique = id;
      for (let n = 2; ids.has(unique) || ids.has(`${unique}-overlap`); n++) {
        unique = `${id}-${n}`;
      }
      ids.add(unique).add(`${unique}-overlap`);
      return unique;
    };
    return groups.flatMap(({idSuffix, rows}) =>
      [...atlases].flatMap(atlas => {
        const isOwnRow = (index: number) => icons[index]?.atlas === atlas && (!rows || rows[index]);
        const hasSdfIcons = icons.some(
          (icon, index) => icon?.entry.mask && isOwnRow(index)
        );
        // Accessors over every row: `fallback` for rows whose icon is not in this layer.
        const forOwnRows = <T>(accessor: (feature: FeatureLike) => T, fallback: T) => {
          const getValue = this.getSubLayerAccessor(accessor) as any;
          return (row: LabelRow, info: {index: number}) =>
            isOwnRow(info.index) ? getValue(row, info) : fallback;
        };
        const props = {
          data: labelRows,
          imagePixelRatio,
          iconAtlas: this.getIconAtlas(atlas) as any,
          loadOptions: iconLoadOptions || undefined,
          billboard,
          ...angleProps,
          ...(getAngle ? {getAngle} : {}),
          ...(getRotation ? {getLineRotation: getRotation} : {}),
          sizeUnits: 'pixels' as const,
          parameters: LABEL_PARAMETERS,
          extensions: [
            ...this.getSymbolExtensions(),
            LABEL_PLACEMENT_EXTENSION,
            GLOBE_HORIZON_EXTENSION,
            ...angleExtensions,
            ...iconSize.extensions,
            ...iconTranslate.extensions,
            // Only for sprites with SDF images among the rows: other icons draw without it.
            ...(hasSdfIcons ? [SDF_ICON_EXTENSION] : [])
          ],
          ...iconSize.props,
          ...iconTranslate.props,
          ...this.getPlacementProps(1),
          getPosition,
          getColor: forOwnRows(feature => this.getIconColor(feature), [0, 0, 0, 0]) as any,
          ...(hasSdfIcons
            ? {
                getSdfIcon: forOwnRows(
                  feature => this.getSdfIcon(feature),
                  [0, 1, 0, 0] as [number, number, number, number]
                ),
                getSdfIconHaloColor: forOwnRows(
                  feature => this.getIconHaloColor(feature),
                  [0, 0, 0, 0]
                )
              }
            : {})
        };
        const iconTriggers = this.getIconUpdateTriggers();
        const updateTriggers = {
          ...iconTriggers,
          getPosition: this.getPositionTrigger(),
          getPlacementSlot: this.getLabelUpdateTriggers().getPlacementSlot,
          getLineRotation: iconTriggers.getAngle,
          // The sprite list decides which rows `icon-image` resolves into this sprite, and which
          // rows have text decides the group's rows. The latter's change between split and
          // unsplit groups also refreshes the rows masked out before.
          all: [atlas, spriteAtlases, rows ? this.getLabelUpdateTriggers().getText : null]
        };
        const getIconSize = forOwnRows(feature => this.getIconSize(feature), 0);
        const getIconOffset = forOwnRows(
          feature => this.getIconPixelOffset(feature),
          [0, 0] as [number, number]
        );
        if (!fitted) {
          return [
            new LabelIconLayer({
              ...this.getSymbolSubLayerProps(getUniqueId(`${rotatedPrefix}icons-${atlas.id}${idSuffix}`)),
              ...props,
              data: rows
                ? labelRows
                : this.getIconData(
                    atlas,
                    // The accessors that the columns replace. The colors are not among them.
                    [iconTriggers.getSize, iconTriggers.getAngle, iconTriggers.getPixelOffset].join(),
                    getAngle
                  ),
              iconMapping: atlas.mapping,
              getIcon: ((_: LabelRow, {index}: {index: number}) =>
                isOwnRow(index) ? icons[index]!.name : null) as any,
              getSize: getIconSize as any,
              getPixelOffset: withIconAngle(getIconOffset, getAngle) as any,
              updateTriggers
            })
          ];
        }
        // One layer of the quads of the icons fitted to their text: each icon's quads one after the
        // other, in row order, so that an icon is drawn whole before the next one, as MapLibre GL JS
        // draws its icon quads. A row without a fitted icon draws its icon at its own size.
        const {parts, revision} = fitted;
        const id = getUniqueId(`${rotatedPrefix}icons-fit-${atlas.id}${idSuffix}`);
        const pieces = this.getFittedIconPieces(id, parts, icons, rows, atlas);
        const getPart = (piece: FittedIconPiece) =>
          piece.part === null ? null : parts[piece.rowIndex]![piece.part]!;
        // Row accessors, called with the piece's row and the row's index.
        const onRow =
          <T>(accessor: (row: LabelRow, info: {index: number}) => T) =>
          (piece: FittedIconPiece, info: {index: number}) =>
            accessor(piece.row, {...info, index: piece.rowIndex});
        const getPlacementSlot = this.getPlacementSlotAccessor();
        return [
          new StretchIconLayer({
            ...this.getSymbolSubLayerProps(id),
            ...props,
            data: pieces,
            getColor: onRow(props.getColor) as any,
            ...(props.getSdfIcon
              ? {
                  getSdfIcon: onRow(props.getSdfIcon),
                  getSdfIconHaloColor: onRow(props.getSdfIconHaloColor!)
                }
              : {}),
            getPlacementSlot:
              typeof getPlacementSlot === 'function'
                ? (piece: FittedIconPiece) => getPlacementSlot(piece.row)
                : getPlacementSlot,
            iconMapping: getStretchIconMapping(atlas),
            getIcon: ((piece: FittedIconPiece) =>
              getPart(piece)?.name ?? icons[piece.rowIndex]!.name) as any,
            getSize: ((piece: FittedIconPiece, info: {index: number}) =>
              getPart(piece)?.size ?? onRow(getIconSize)(piece, info)) as any,
            getIconStretch: (piece: FittedIconPiece) => getPart(piece)?.stretch ?? [1, 1, 0],
            getPixelOffset: withIconAngle(
              (piece, info) =>
                getPart(piece as FittedIconPiece)?.offset ??
                onRow(getIconOffset)(piece as FittedIconPiece, info),
              getAngle
            ) as any,
            updateTriggers: {
              ...updateTriggers,
              getIcon: `${iconTriggers.getIcon}|${revision}`,
              getSize: `${iconTriggers.getSize}|${revision}`,
              getIconStretch: revision,
              getPixelOffset: `${iconTriggers.getPixelOffset}|${revision}`
            }
          })
        ];
      })
    );
  }

  /**
   * The `imagePixelRatio` of the layers that draw `icons`, one for each row: the pixel ratio of
   * their images, or 0 when MapLibre GL JS always samples them linearly. It does so for images that
   * do not all have one ratio, also from several sprites, for an `icon-rotate` other than 0, for an
   * `icon-size` or an `icon-rotate` that depends on the data, and for icons in the plane of the map.
   * MapLibre GL JS compares the images of a tile, and this those of all tiles of the layer. The
   * layers compare the `icon-size` of each frame with 1 (see `LabelIconLayer`).
   */
  getImagePixelRatio(icons: (ResolvedSpriteIcon | null)[]): number {
    const isTurned =
      this.getStyleProperty('icon-rotate')?.isFeatureDependent ||
      Number(this.evaluateStyleProperty('icon-rotate') ?? 0) !== 0;
    const pixelRatio = icons.find(Boolean)?.entry.pixelRatio ?? 0;
    return !this.getStyleProperty('icon-size')?.isFeatureDependent &&
      !isTurned &&
      this.getAlignment('icon').pitch === 'viewport' &&
      icons.every(icon => !icon || icon.entry.pixelRatio === pixelRatio)
      ? pixelRatio
      : 0;
  }

  /**
   * The data of a fitted icon layer: the quads of each row whose icon is in `atlas`, and in the
   * group's `rows`, in row order (see `FittedIconPiece`). It is kept while its inputs stay the
   * same, so the layer's attributes are not made again at each render.
   */
  getFittedIconPieces(
    id: string,
    parts: (FittedIconPart[] | null)[],
    icons: (ResolvedSpriteIcon | null)[],
    rows: boolean[] | null | undefined,
    atlas: SpriteAtlas
  ): FittedIconPiece[] {
    const labelRows = this.getRows();
    // `parts` is made again whenever the rows' icons can change (see `getFittedIconParts`).
    const key = [labelRows, parts, rows, atlas];
    this.state.fittedIconPieces ||= new Map();
    const cached = this.state.fittedIconPieces.get(id);
    if (cached && cached.key.every((value, index) => value === key[index])) {
      return cached.pieces;
    }
    const pieces: FittedIconPiece[] = [];
    const addPiece = (row: LabelRow, rowIndex: number, part: number | null) =>
      pieces.push(Object.assign(Object.create(row), {row, rowIndex, part}));
    labelRows.forEach((row, rowIndex) => {
      if (icons[rowIndex]?.atlas !== atlas || (rows && !rows[rowIndex])) {
        return;
      }
      const rowParts = parts[rowIndex];
      if (!rowParts) {
        addPiece(row, rowIndex, null);
        return;
      }
      for (let part = 0; part < rowParts.length; part++) {
        addPiece(row, rowIndex, part);
      }
    });
    this.state.fittedIconPieces.set(id, {key, pieces});
    return pieces;
  }

  /**
   * The label rows in the order every text and icon sublayer holds them: `labelData` in reverse,
   * or for symbols that can overlap, the order of `symbol-z-order` (see `getSymbolOrder`).
   * Every per-row array that these sublayers index (row icons, rows with text, halos) is in this
   * order. The placement has its own order (see `getPlacementGeometry`), and a row keeps its
   * placement slot in each draw order (see `getPlacementSlotAccessor`).
   */
  getRows(): LabelRow[] {
    const {labelData} = this.state;
    if (!labelData) {
      return [];
    }
    return this.getDrawOrder(labelData).rows;
  }

  /** The index in `getRows()` of each row of `labelData`. */
  getDrawIndices(): Uint32Array {
    return this.getDrawOrder(this.state.labelData || []).indices;
  }

  /** The rows in draw order, kept while the rows and what orders them are the same. */
  private getDrawOrder(labelData: LabelRow[]): {rows: LabelRow[]; indices: Uint32Array} {
    const {textRows} = this.state;
    const symbolOrder = this.getSymbolOrder();
    const key = [
      symbolOrder,
      symbolOrder === 'viewport-y' ? this.getViewportYKey() : null,
      symbolOrder === 'sort-key' ? this.getStyleUpdateTrigger('symbol-sort-key') : null
    ];
    if (textRows?.source === labelData && isSameList(textRows.key, key)) {
      return textRows;
    }
    const order = this.getSortedRowIndices(labelData, symbolOrder);
    const indices = new Uint32Array(order.length);
    order.forEach((index, drawIndex) => {
      indices[index] = drawIndex;
    });
    let rows = order.map(index => labelData[index]);
    if (textRows && isSameList(textRows.rows, rows)) {
      // The same array keeps the sublayers' data.
      rows = textRows.rows;
    }
    this.state.textRows = {source: labelData, key, rows, indices};
    return this.state.textRows;
  }

  /** The indices of `labelData` in draw order, for symbols ordered by `symbolOrder`. */
  private getSortedRowIndices(labelData: LabelRow[], symbolOrder: SymbolOrder): number[] {
    const order = labelData.map((_, index) => index);
    if (symbolOrder === 'none') {
      return order.reverse();
    }
    if (symbolOrder === 'viewport-y') {
      const screenHeights = this.getRowScreenHeights(labelData);
      const features = getFeatureRanks(labelData);
      return order.sort(
        (a, b) => screenHeights[a] - screenHeights[b] || features[b] - features[a] || a - b
      );
    }
    const keys = symbolOrder === 'sort-key' ? this.getSortKeys(labelData) : null;
    const tiles = labelData.map(row => (row as any).__tile);
    return order.sort(
      (a, b) => (keys ? keys[a] - keys[b] : 0) || compareTiles(tiles[b], tiles[a]) || a - b
    );
  }

  /** What `getRowScreenHeights` depends on besides the rows. */
  private getViewportYKey(): string {
    const viewport: any = this.context?.viewport;
    const projection = isProjectedViewport(viewport) ? viewport.crs?.signature : '';
    return `${this.state.orderBearing}|${Math.floor(this.props.zoom || 0)}|${projection}`;
  }

  /** The height on the screen of each row, for the bearing step (see `getScreenHeights`). */
  private getRowScreenHeights(labelData: LabelRow[]): Float64Array {
    const {tiles, zoom} = this.props;
    const viewport: any = this.context?.viewport;
    const isLocal = !tiles && !isGeographicViewport(viewport);
    const positions = labelData.map(row => {
      if (isLocal) {
        return row.position;
      }
      if (isProjectedViewport(viewport)) {
        // Common space is 512 units wide, with y up.
        const [x, y] = viewport.projectPosition([row.position[0], row.position[1], 0]);
        return [x / 512, 1 - y / 512];
      }
      return (row as {world?: number[]}).world ?? lngLatToWorld(row.position);
    });
    return getScreenHeights(positions, this.state.orderBearing || 0, isLocal ? 0 : zoom || 0);
  }

  /** The `symbol-sort-key` of each row. */
  private getSortKeys(labelData: LabelRow[]): Float64Array {
    return Float64Array.from(
      labelData,
      row =>
        Number(
          this.evaluateStyleProperty('symbol-sort-key', (row as any).__source?.object ?? row)
        ) || 0
    );
  }

  /** How the layer's symbols are ordered where they can overlap. */
  getSymbolOrder(): SymbolOrder {
    const evaluate = (name: string) => this.evaluateStyleProperty(name);
    const canOverlap =
      getOverlapMode(evaluate('text-overlap'), evaluate('text-allow-overlap')) !== 'never' ||
      getOverlapMode(evaluate('icon-overlap'), evaluate('icon-allow-overlap')) !== 'never' ||
      Boolean(evaluate('text-ignore-placement')) ||
      Boolean(evaluate('icon-ignore-placement'));
    return getSymbolOrder(
      evaluate('symbol-z-order'),
      Boolean(this.getStyleProperty('symbol-sort-key')?.isFeatureDependent),
      canOverlap
    );
  }

  /** Whether `symbol-z-order` places the lowest symbols on the screen first. */
  private isPlacedByViewportY(): boolean {
    return this.evaluateStyleProperty('symbol-z-order') === 'viewport-y';
  }

  /** Whether the order of the symbols depends on the bearing. */
  private isOrderedByViewportY(): boolean {
    return this.isPlacedByViewportY() || this.getSymbolOrder() === 'viewport-y';
  }

  /** The bearing in the steps at which symbols are ordered again. */
  private getOrderBearing(viewport: any = this.context?.viewport): number {
    return Math.round((viewport?.bearing || 0) / BEARING_STEP) * BEARING_STEP;
  }

  /**
   * Per label row, whether it has text (see `getLabel`). The result is kept with the label text
   * cache, so it is evaluated once per text update trigger and label rows, not on every render.
   */
  getRowsWithText(): boolean[] {
    const rows = this.getRows();
    const labelText = this.state.labelText;
    if (labelText?.rowsWithText && labelText.rowsWithTextSource === rows) {
      return labelText.rowsWithText;
    }
    const rowsWithText = rows.map(
      row => this.getLabel((row as any).__source?.object ?? row) !== undefined
    );
    if (labelText) {
      labelText.rowsWithText = rowsWithText;
      labelText.rowsWithTextSource = rows;
    }
    return rowsWithText;
  }

  /**
   * The texture of a sprite's image, shared by the icon layers of every label layer, or its URL
   * while it is not decoded. deck.gl would otherwise upload the image for each icon layer.
   */
  getIconAtlas(atlas: SpriteAtlas): unknown {
    const {device} = this.context;
    if (typeof atlas.image === 'string' || !device) {
      return atlas.image;
    }
    if (!this.state.iconTextures) {
      // The shaders of the icons read the image itself (see `iconSamplingModule`).
      this.state.iconTextures = new SharedTextureSet(device, {maxMipLevels: 1});
    }
    return this.state.iconTextures.get(atlas.image);
  }

  /** Releases the sprite textures that the icon layers no longer draw from. */
  retainIconAtlases(atlases: Set<SpriteAtlas>): void {
    this.state.iconTextures?.retainOnly([...atlases].map(atlas => atlas.image as object));
  }

  /**
   * Each label row's icon, resolved against the loaded sprites (see `getIcon`), or all `null`
   * while the layer has no `icon-image` or no sprites.
   */
  getRowIcons(): (ResolvedSpriteIcon | null)[] {
    const rows = this.getRows();
    if (!this.props.spriteAtlases?.length || !this.getStyleProperty('icon-image')) {
      return rows.map(() => null);
    }
    // A label with variable anchors draws its icon from its first row only.
    return rows.map(row =>
      row.textAnchorIndex ? null : this.getIcon((row as any).__source?.object ?? row)
    );
  }

  /**
   * The groups of rows each part is drawn by: one group of every row, since placement decides per
   * symbol which parts draw (see `LabelPlacement`).
   */
  getSymbolPartGroups(_part: 'text' | 'icon', _hasOtherPart: () => boolean[]): SymbolPartGroup[] {
    // Placement decides per symbol; every row is drawn by one sublayer per part.
    return [{idSuffix: '', rows: null}];
  }

  /** Returns a compiled `layout` or `paint` property of the style layer, if it sets one. */
  private getStyleProperty(propertyName: string): CompiledStyleProperty | null {
    const {styleLayer} = this.props;
    return styleLayer ? getCompiledStyleProperty(styleLayer, propertyName) : null;
  }

  /**
   * The constant that the data has for paint that the shaders take at the zoom of the view (see
   * `getSymbolPaintDataValue`), or undefined for a property whose value is in the data. The shaders
   * have one color for all characters. So `text-color` is in the data when a section of the text may
   * have a color of its own.
   */
  private getPaintDataValue(propertyName: string, property: CompiledStyleProperty): unknown {
    const value = getSymbolPaintDataValue(propertyName, property);
    return value !== undefined && propertyName === 'text-color' && this.hasSectionColors()
      ? undefined
      : value;
  }

  /**
   * Evaluates a style property at its zoom (see `getPropertyZoom`), for a feature if it depends on
   * one. The value is kept for the feature until that zoom, the property or the feature states that
   * it reads change: a `tiles` layer makes its rows again whenever a tile is shown or hidden, and the
   * rows of the other tiles keep their features, so their values are not evaluated again. Paint that
   * the shaders take at the zoom of the view has a constant instead (see `getPaintDataValue`).
   */
  private evaluateStyleProperty(propertyName: string, feature?: FeatureLike): unknown {
    const property = this.getStyleProperty(propertyName);
    if (!property) {
      return undefined;
    }
    const paintValue = this.getPaintDataValue(propertyName, property);
    if (paintValue !== undefined) {
      return paintValue;
    }
    const zoom = this.getPropertyZoom(property);
    // `coalesce` takes the first image that a sprite has.
    const images =
      propertyName === 'text-field' && this.props.spriteAtlases && this.hasTextImages()
        ? getSpriteImageNames(this.props.spriteAtlases)
        : undefined;
    const featureState = property.isStateDependent ? this.props.featureState : null;
    if (!this.state || !feature || typeof feature !== 'object') {
      return property.evaluate(zoom, feature, images, feature && featureState?.get(feature));
    }
    const stateToken = featureState?.token ?? 0;
    this.state.styleValues ||= new WeakMap();
    let cache = this.state.styleValues.get(property);
    if (
      !cache ||
      cache.zoom !== zoom ||
      cache.images !== images ||
      cache.stateToken !== stateToken
    ) {
      cache = {zoom, images, stateToken, values: new WeakMap()};
      this.state.styleValues.set(property, cache);
    }
    if (cache.values.has(feature)) {
      return cache.values.get(feature);
    }
    const value = property.evaluate(zoom, feature, images, featureState?.get(feature));
    cache.values.set(feature, value);
    return value;
  }

  /**
   * The CSS font of this layer's labels, from `text-font`, or the style spec's default font when
   * the layer does not set it, with the `fontFamily` override applied. `TextLayer` takes one CSS
   * font per layer, so a data-driven `text-font` is evaluated for the first label feature only.
   * With `glyphs`, see `getFontEncoder`.
   */
  getFont(): LabelFont {
    const textFont = this.getStyleProperty('text-font');
    const row = (this.state?.fontRow ?? this.state?.labelData?.[0]) as
      | (LabelRow & {__source?: {object: FeatureLike}})
      | undefined;
    const value = textFont?.evaluate(this.getPropertyZoom(textFont), row?.__source?.object);
    const fontStack = Array.isArray(value) && value.length ? value.map(String) : DEFAULT_TEXT_FONT;
    return resolveLabelFont(fontStack, this.props.fontFamily);
  }

  /**
   * The `text-font` stack of a feature's label as glyph URLs name it, its fonts joined by commas:
   * of the first label row's feature when none is given, as `getFont`.
   */
  getFontStack(feature?: FeatureLike): string {
    const textFont = this.getStyleProperty('text-font');
    if (!feature && this.props.glyphs && textFont?.isFeatureDependent) {
      return DATA_DRIVEN_FONT_STACK;
    }
    const row = (this.state?.fontRow ?? this.state?.labelData?.[0]) as
      | (LabelRow & {__source?: {object: FeatureLike}})
      | undefined;
    const value = textFont?.evaluate(
      this.getPropertyZoom(textFont),
      feature || row?.__source?.object
    );
    return (Array.isArray(value) && value.length ? value.map(String) : DEFAULT_TEXT_FONT).join(',');
  }

  /** `TextLayer`'s font atlas settings: of the style's glyphs, or of the browser's fonts. */
  getFontSettings(): typeof LABEL_FONT_SETTINGS {
    return this.props.glyphs ? GLYPH_FONT_SETTINGS : LABEL_FONT_SETTINGS;
  }

  /**
   * The characters that stand for the graphemes of a label in the font atlas of the layer, one for
   * each. The atlas holds the glyphs of the layer's font stack (`getFontStack`): graphemes of other
   * font stacks, from a data-driven `text-font` or from the sections of formatted text, and those of
   * more than one code point have codes of their own. Null when every character of `text` stands
   * for itself.
   */
  getFontEncoder(
    feature: FeatureLike,
    text: string,
    fonts?: (string | null)[]
  ): ((grapheme: string, index?: number) => string) | null {
    const {glyphs} = this.props;
    const hasCodes = canNeedFontCharacters(text);
    // CSS fonts are one for the layer.
    const hasFonts =
      Boolean(glyphs) &&
      (fonts?.some(Boolean) || Boolean(this.getStyleProperty('text-font')?.isFeatureDependent));
    if (!hasCodes && !hasFonts) {
      return null;
    }
    const layerStack = glyphs ? this.getFontStack() : '';
    const labelStack = hasFonts ? this.getFontStack(feature) : layerStack;
    if (
      !hasCodes &&
      labelStack === layerStack &&
      !fonts?.some(font => font && font !== layerStack)
    ) {
      return null;
    }
    return (grapheme, index = 0) => {
      const fontStack = (hasFonts && fonts?.[index]) || labelStack;
      return fontStack === layerStack && !needsFontCharacter(grapheme)
        ? grapheme
        : encodeFontCharacter(glyphs, fontStack, grapheme);
    };
  }

  /** The font stacks a label is drawn in, with the texts of each: their glyphs must load. */
  getLabelFontTexts(feature: FeatureLike): Map<string, Set<string>> {
    const texts = new Map<string, Set<string>>();
    const text = this.getUnwrappedLabelText(feature);
    if (!text) {
      return texts;
    }
    const labelStack = this.getFontStack(feature);
    const sections = this.getFormattedLabel(feature)?.sections;
    if (!sections?.images && !sections?.fonts.some(Boolean)) {
      // A line break has no glyph.
      const lines = new Set(text.trim().split(/[\n\r]+/));
      if (this.canDrawVertically() && canWriteVertically(text)) {
        // Punctuation has another form in vertical text.
        lines.add(getVerticalText(text));
      }
      return texts.set(labelStack, lines);
    }
    toGraphemes(text).forEach((grapheme, index) => {
      if (/^[\n\r]/.test(grapheme) || sections.images?.[index]) {
        return;
      }
      // Each grapheme alone: those of two sections could be a cluster together.
      const fontStack = sections.fonts[index] || labelStack;
      addToSet(texts, fontStack, grapheme);
    });
    return texts;
  }

  /** The advance of a character in ems, in the font or glyphs the labels are drawn with. */
  getCharacterMeasurer(): (character: string) => number {
    const {glyphs} = this.props;
    if (glyphs) {
      return getGlyphCharacterMeasurer(glyphs, this.getFontStack());
    }
    const font = this.getFont();
    return getCharacterWidthMeasurer(getTextLayerFontWeight(font), font.fontFamily);
  }

  /**
   * `TextLayer`'s font props: the style's glyphs of the layer's font stack, drawn by their own
   * font renderer into an atlas of their own, or the CSS font.
   */
  getFontProps(font: LabelFont = this.getFont()): Record<string, unknown> {
    const {glyphs} = this.props;
    if (glyphs) {
      const fontStack = this.getFontStack();
      return {
        // MapLibre GL JS samples its 24 px glyphs without mipmaps.
        atlasMipLevels: 1,
        // and smooths their edges over the same device pixels at every text size.
        edgeGammaCapped: false,
        fontSettings: GLYPH_FONT_SETTINGS,
        // The atlas's cache key: deck.gl keys font atlases by their font and settings, not by
        // `_getFontRenderer`. The store's id keeps a new store for the same URL from drawing with
        // the atlas of the old one; layers of one store share its atlases.
        fontFamily: `glyphs ${glyphs.id} ${glyphs.url} ${fontStack}`,
        fontWeight: 400,
        _getFontRenderer: getGlyphFontRendererFactory(glyphs, fontStack)
      };
    }
    return {
      fontSettings: LABEL_FONT_SETTINGS,
      fontFamily: font.fontFamily,
      fontWeight: getTextLayerFontWeight(font)
    };
  }

  /**
   * What the label text is drawn with: the font stack of the style's glyph store, or the CSS font.
   * A new store for the same URL may hold other glyphs, so text is measured again with it.
   */
  getFontKey(): string {
    const {glyphs} = this.props;
    return glyphs
      ? `${glyphs.id}|${glyphs.url}|${this.getFontStack()}`
      : JSON.stringify(this.getFont());
  }

  /**
   * The inputs that choose the glyphs of the label text: the glyph store, as a new one for the same
   * URL has none of the old one's glyphs loaded, the style's glyphs, and `text-field`,
   * `text-transform` and `text-font`, with the integer zoom when any of them depends on zoom.
   * Point anchors do not depend on them, so rows kept for unchanged anchors check their glyphs
   * again when this changes: a new zoom can change the text to another glyph range or font stack.
   */
  getGlyphKey(): string {
    const {glyphs} = this.props;
    if (!glyphs) {
      return '';
    }
    const trigger = this.getStyleUpdateTrigger('text-field', 'text-transform', 'text-font');
    // Vertical text has the vertical forms of its punctuation (see `getLabelFontTexts`).
    return `${glyphs.id}|${glyphs.url}|${trigger}${this.getTextImageKey()}|${this.getWritingModes().join()}`;
  }

  /**
   * `features` without those whose label text is in a font stack of `refused` (see
   * `hasLabelGlyphs`). Their rows are left out rather than drawn without glyphs: `TextLayer` would
   * draw their characters into the font atlas as empty cells, and keep drawing them so once the
   * store retains the font stack and its glyphs load.
   */
  removeRefusedLabels(features: FeatureLike[], refused: ReadonlySet<string>): FeatureLike[] {
    return refused.size
      ? features.filter(
          feature => !Array.from(this.getLabelFontTexts(feature).keys()).some(s => refused.has(s))
        )
      : features;
  }

  /**
   * Whether the glyphs of the label text of `features` have loaded, with the style's glyphs. When
   * they have not, they are requested, and the layer updates once they have, as MapLibre GL JS
   * places a tile's symbols once their glyphs have loaded.
   *
   * The layer retains the font stack of each feature's text in the store, before it loads any,
   * and adds it to `fontStacks`: loading the glyphs of some font stacks then cannot drop those of
   * others that the layer draws or waits for. A feature whose font stack the store will not
   * retain (see `GlyphStore.retain`) is not waited for: its label is left undrawn, as that of a
   * glyph range that fails to load, so that the labels of the other features settle. Its font
   * stack is added to `refused`, and its row left out (see `removeRefusedLabels`).
   */
  hasLabelGlyphs(
    features: FeatureLike[],
    fontStacks: Set<string>,
    refused: Set<string> = new Set()
  ): boolean {
    const {glyphs} = this.props;
    if (!glyphs || !this.getStyleProperty('text-field')) {
      return true;
    }
    const texts = new Map<string, Set<string>>();
    const linePlacement = isLinePlacement(this.getSymbolPlacement());
    for (const feature of features) {
      // Line placement does not label points, and a line or polygon past the edge of the world gets
      // no label (see `getLabelAnchors`): do not load their glyphs.
      if (!feature.geometry || (linePlacement && feature.geometry.type.endsWith('Point'))) {
        continue;
      }
      for (const [fontStack, labelTexts] of this.getLabelFontTexts(feature)) {
        if (!glyphs.retain(this.state, fontStack)) {
          refused.add(fontStack);
          continue;
        }
        fontStacks.add(fontStack);
        for (const text of labelTexts) {
          if (!glyphs.hasGlyphs(fontStack, text)) {
            addToSet(texts, fontStack, text);
          }
        }
      }
    }
    if (!texts.size) {
      return true;
    }
    const loads: Promise<void>[] = [];
    for (const [fontStack, stackTexts] of texts) {
      const loading = glyphs.load(fontStack, stackTexts);
      if (loading) {
        loads.push(loading);
      }
    }
    // The layer waits for one load at a time: updates meanwhile request what they need, and the
    // update once it has loaded checks again. A new glyph store replaces the wait on the old one,
    // whose loads may never finish.
    const state = this.state;
    if (loads.length && !(state.glyphLoads && state.glyphLoadStore === glyphs)) {
      state.glyphLoads = 1;
      state.glyphLoadStore = glyphs;
      Promise.all(loads).then(() => {
        // Unless the layer was finalized, or given another store, meanwhile.
        if (state.glyphLoadStore !== glyphs) {
          return;
        }
        state.glyphLoads = 0;
        state.glyphLoadStore = undefined;
        if (this.state === state) {
          this.setNeedsUpdate();
        }
      });
    }
    return false;
  }

  /**
   * Extracts the label text for a decoded feature. Legacy `{token}` placeholders are
   * resolved only in literal and zoom-function values, as in the style specification.
   * Applies `text-transform` and Arabic shaping, balanced `text-max-width` wrapping for point
   * labels, and the reordering of right-to-left text into the order it is drawn. The text has one
   * character for each grapheme: some have codes of their own (`getFontEncoder`).
   */
  getLabel(feature: FeatureLike): string | undefined {
    // `updateState` discards these when the text's update trigger or the font changes. A label is
    // read about five times per update of its rows, so the text is not built again to find it.
    const labels = this.state?.labelText?.labels;
    const kept = labels?.get(feature);
    if (kept !== undefined) {
      return kept || undefined;
    }
    const formatted = this.getFormattedLabel(feature);
    if (formatted?.sections) {
      const {text, sections} = this.layOutFormattedLabel(feature, formatted.text, formatted.sections);
      this.state?.labelText?.sections.set(feature, sections);
      labels?.set(feature, text);
      return text || undefined;
    }
    let label = this.getUnwrappedLabelText(feature);
    if (label) {
      const encode = this.getFontEncoder(feature, label);
      if (this.getSymbolPlacement() === 'point') {
        const maxWidth = Number(
          this.evaluateStyleProperty('text-max-width', feature) ??
            getStylePropertyDefault('text-max-width')
        );
        // As in MapLibre, each character's advance includes the letter spacing.
        const spacing = this.getLetterSpacing(feature, label);
        const entry = this.state?.labelText;
        const {tiles, glyphs} = this.props;
        // The key of the text (`entry.key`) names the font of the layer, not that of a feature.
        const version =
          tiles &&
          glyphs &&
          entry &&
          !(encode && this.getStyleProperty('text-font')?.isFeatureDependent)
            ? getGlyphMetricVersion(glyphs)
            : undefined;
        const cached = version && pointWraps.get(feature);
        if (
          cached &&
          entry &&
          cached.version === version &&
          cached.font === entry.key[2] &&
          cached.text === label &&
          cached.maxWidth === maxWidth &&
          cached.spacing === spacing &&
          cached.steps <= entry.budget.steps
        ) {
          // Charge the same work in row order so later labels wrap exactly as on a miss.
          entry.budget.steps -= cached.steps;
          label = cached.wrapped;
        } else {
          const before = entry?.budget.steps;
          let measure: ((character: string) => number) | undefined;
          const wrapped = wrapText(
            label,
            maxWidth,
            grapheme => {
              measure ??= this.getCharacterMeasurer();
              return measure(encode ? encode(grapheme) : grapheme) + spacing;
            },
            entry?.budget
          );
          // A zero cost includes labels skipped because the budget ran out.
          if (version && entry && before !== undefined && before > entry.budget.steps) {
            pointWraps.set(feature, {
              version,
              font: entry.key[2],
              text: label,
              maxWidth,
              spacing,
              steps: before - entry.budget.steps,
              wrapped
            });
          }
          label = wrapped;
        }
      } else {
        // As MapLibre, a label along a line is drawn along it in the order it is read.
        label = orderBidirectionalText(label);
      }
      if (encode) {
        label = toGraphemes(label).map(grapheme => encode(grapheme)).join('');
      }
      labels?.set(feature, label);
    }
    return label || undefined;
  }

  /** Whether `text-field` has a `format` expression. An edited value is compiled, and read, again. */
  hasFormattedText(): boolean {
    const textField = this.getStyleProperty('text-field');
    if (!textField) {
      return false;
    }
    let hasFormat = formattedProperties.get(textField);
    if (hasFormat === undefined) {
      hasFormat = hasFormatExpression(this.props.styleLayer?.layout?.['text-field']);
      formattedProperties.set(textField, hasFormat);
    }
    return hasFormat;
  }

  /** Whether a section of `text-field` may have a `text-color` of its own. */
  private hasSectionColors(): boolean {
    const textField = this.getStyleProperty('text-field');
    if (!textField) {
      return false;
    }
    let hasColors = coloredProperties.get(textField);
    if (hasColors === undefined) {
      hasColors = hasSectionColor(this.props.styleLayer?.layout?.['text-field']);
      coloredProperties.set(textField, hasColors);
    }
    return hasColors;
  }

  /** Whether the text of the labels can have images (see `ImageTextLayer`). */
  hasTextImages(): boolean {
    const textField = this.getStyleProperty('text-field');
    if (!textField) {
      return false;
    }
    let hasImages = imageProperties.get(textField);
    if (hasImages === undefined) {
      hasImages = hasImageExpression(this.props.styleLayer?.layout?.['text-field']);
      imageProperties.set(textField, hasImages);
    }
    return hasImages;
  }

  /**
   * What the images in the text depend on, besides the style and the features: the sprites, and
   * the zoom and the global state of the text size at which they have their own size (see
   * `getTextImageSize`). Empty for text without images.
   */
  getTextImageKey(): string {
    if (!this.hasTextImages()) {
      return '';
    }
    const {spriteAtlases, styleLayer, zoom} = this.props;
    const size = this.getStyleProperty('text-size');
    return [
      '|images',
      getSpriteRevision(spriteAtlases),
      size?.isZoomDependent && Math.floor(zoom || 0),
      size?.isGlobalStateDependent && getBoundGlobalStateId(styleLayer)
    ].join(' ');
  }

  /**
   * The text size at which the images in a label have their own size. As in MapLibre, it is
   * `text-size` at the integer zoom: between two integer zooms, the images grow with the text. Where
   * the text is not visible at that zoom, the images have their own size at the next integer zoom.
   */
  getTextImageSize(feature: FeatureLike): number {
    const property = this.getStyleProperty('text-size');
    const size = property?.isZoomDependent
      ? Number(property.evaluate(Math.floor(this.props.zoom || 0), feature))
      : 0;
    return size >= MIN_TEXT_SIZE ? size : this.getSymbolSize('text').getLayoutSize(feature);
  }

  /**
   * The label text of a feature whose `text-field` is a `format` expression, before wrapping and
   * in logical order, and the style of its characters, if any has one of its own. As in MapLibre,
   * text that can have images waits for the sprites.
   */
  getFormattedLabel(feature: FeatureLike): FormattedText | null {
    if (!this.hasFormattedText()) {
      return null;
    }
    const {spriteAtlases} = this.props;
    const hasImages = this.hasTextImages();
    if (hasImages && spriteAtlases === null) {
      return {text: '', sections: null};
    }
    return getFormattedText(
      this.evaluateStyleProperty('text-field', feature),
      this.evaluateStyleProperty('text-transform', feature),
      colorToArray,
      hasImages
        ? name => getTextImage(name, spriteAtlases, this.getTextImageSize(feature))
        : undefined
    );
  }

  /** Wraps and orders formatted text as `getLabel` does, with the sections of its characters. */
  private layOutFormattedLabel(
    feature: FeatureLike,
    text: string,
    sections: TextSections
  ): {text: string; sections: TextSections} {
    const isPoint = this.getSymbolPlacement() === 'point';
    const maxWidth = isPoint
      ? Number(
          this.evaluateStyleProperty('text-max-width', feature) ??
            getStylePropertyDefault('text-max-width')
        )
      : null;
    const spacing = this.getLetterSpacing(feature, text);
    const encode = this.getFontEncoder(feature, text, sections.fonts);
    const {images} = sections;
    // MapLibre breaks the lines at the text size of the next integer zoom, with images of their own
    // size. In the boxes of the labels, the images have the share of the text that they have here.
    const layoutSize = images ? this.getSymbolSize('text').getLayoutSize(feature) : 0;
    const imageScale = layoutSize > 0 ? this.getTextImageSize(feature) / layoutSize : 1;
    let measure: ((character: string) => number) | undefined;
    let layout = layOutStyledText(
      text,
      maxWidth,
      (grapheme, index) => {
        const image = images?.[index];
        if (image) {
          return image.icon ? image.width * imageScale + spacing : 0;
        }
        measure ??= this.getCharacterMeasurer();
        const character = encode ? encode(grapheme, index) : grapheme;
        return measure(character) * sections.scales[index] + spacing;
      },
      this.state?.labelText?.budget,
      images && (index => Boolean(images[index]))
    );
    if (images) {
      layout = replaceImageCharacters(layout, images);
    }
    const isCentered = this.getTextAnchors(feature) !== null;
    const characters = encode
      ? layout.graphemes.map((grapheme, i) => {
          const source = layout.sources[i];
          // An image has no font.
          return images?.[source] ? grapheme : encode(grapheme, source);
        })
      : layout.graphemes;
    return {
      text: characters.join(''),
      sections: {...reorderTextSections(sections, layout.sources), isCentered}
    };
  }

  /**
   * The style of each character of `getLabel`, for a `format` expression with sizes or colors
   * of its own, else null.
   */
  getLabelSections(feature: FeatureLike): TextSections | null {
    if (!this.hasFormattedText()) {
      return null;
    }
    const kept = this.state?.labelText;
    if (kept) {
      this.getLabel(feature);
      return kept.sections.get(feature) ?? null;
    }
    const formatted = this.getFormattedLabel(feature);
    return formatted?.sections
      ? this.layOutFormattedLabel(feature, formatted.text, formatted.sections).sections
      : null;
  }

  /**
   * A feature's label text, with `text-transform` and Arabic shaping applied, before wrapping and
   * in logical order: its code points are those whose glyphs are drawn.
   */
  getUnwrappedLabelText(feature: FeatureLike): string | undefined {
    const textField = this.getStyleProperty('text-field');
    if (!textField) {
      return undefined;
    }
    const formatted = this.getFormattedLabel(feature);
    if (formatted) {
      return formatted.text || undefined;
    }
    const value = this.evaluateStyleProperty('text-field', feature);
    const text = value === null || value === undefined ? '' : String(value);
    const isExpression = Array.isArray(this.props.styleLayer?.layout?.['text-field']);
    const label =
      isExpression || textField.isFeatureDependent
        ? text
        : resolveTokenString(text, feature.properties);
    // The lines are trimmed when they are laid out: an empty first line takes room.
    return label?.trim()
      ? transformText(label, this.evaluateStyleProperty('text-transform', feature))
      : undefined;
  }

  /**
   * `text-letter-spacing` of a feature's label `text`, in ems, before its characters have codes. As
   * in MapLibre, text in a cursive script is not letter-spaced.
   */
  getLetterSpacing(feature: FeatureLike, text: string): number {
    const spacing = Number(
      this.evaluateStyleProperty('text-letter-spacing', feature) ??
        getStylePropertyDefault('text-letter-spacing')
    );
    return Number.isFinite(spacing) && spacing && canUseLetterSpacing(text) ? spacing : 0;
  }

  /**
   * `text-justify` of a feature's label. MapLibre centers the lines of labels along lines.
   */
  getTextJustify(feature: FeatureLike): LabelTextJustify {
    if (isLinePlacement(this.getSymbolPlacement())) {
      return 'center';
    }
    const justify = this.evaluateStyleProperty('text-justify', feature);
    return justify === 'auto' || justify === 'left' || justify === 'right' ? justify : 'center';
  }

  /**
   * The font size that a feature's label has in the data (see `getSymbolSize`). A label also
   * collides at this size (see `measureLabel`).
   */
  getLabelSize(feature: FeatureLike): number {
    return this.getSymbolSize('text').getDataSize(feature);
  }

  /**
   * Returns the text color for a decoded feature label, from `text-color` and `text-opacity`.
   * Falls back to the `textColor` prop, then to the style spec's default black, when the style
   * layer does not set `text-color`.
   */
  getLabelColor(feature: FeatureLike): number[] {
    const textColor = this.evaluateStyleProperty('text-color', feature) as number[] | undefined;
    const opacity = getSymbolOpacity(this.evaluateStyleProperty('text-opacity', feature));
    if (textColor) {
      return withOpacity(textColor, opacity);
    }

    // The style spec's default `text-color` is black.
    const fallbackColor = this.props.textColor || [0, 0, 0, 255];
    return opacity === 1 ? fallbackColor : withOpacity(fallbackColor, opacity);
  }

  /**
   * The color of a label as `LabelTextLayer` reads it: `getLabelColor`, or one color per character
   * where a section of a `format` expression has a `text-color`, with `text-opacity`.
   */
  getCharacterColors(feature: FeatureLike): number[] | number[][] {
    const color = this.getLabelColor(feature);
    const sections = this.getLabelSections(feature);
    if (!(sections?.images || sections?.colors.some(Boolean)) || !this.getLabel(feature)) {
      return color;
    }
    const opacity = getSymbolOpacity(this.evaluateStyleProperty('text-opacity', feature));
    // An image has its own colors, but a distance field has the color of the text.
    const imageColor = withOpacity([255, 255, 255, 1], opacity);
    return sections.colors.map((sectionColor, i) => {
      if (sections.images?.[i]?.icon?.entry.mask === false) {
        return imageColor;
      }
      return sectionColor ? withOpacity(sectionColor, opacity) : color;
    });
  }

  /**
   * Returns the halo of a decoded feature label from `text-halo-color`, `text-halo-width` and
   * `text-halo-blur`, or `null` when it has none: a width of 0 (the default) or a transparent color
   * (the default). The color is faded by the same `text-opacity` as the text, so a hidden or faded
   * label leaves no halo.
   */
  getLabelHalo(feature: FeatureLike): LabelHalo | null {
    const width = Number(this.evaluateStyleProperty('text-halo-width', feature) ?? 0);
    const size = this.getLabelSize(feature);
    if (!(width > 0) || !(size > 0)) {
      return null;
    }
    const color = this.evaluateStyleProperty('text-halo-color', feature) as number[] | undefined;
    const opacity = getSymbolOpacity(this.evaluateStyleProperty('text-opacity', feature));
    const outlineColor = withOpacity(color, opacity).map(Math.round);
    if (!(outlineColor[3] > 0)) {
      return null;
    }
    const blur = Number(this.evaluateStyleProperty('text-halo-blur', feature) ?? 0);
    return {
      outlineColor,
      outlineWidth: getOutlineWidth(width, size, this.getFontSettings().fontSize),
      outlineBlur: getHaloBlurGamma(blur, size, this.getFontSettings())
    };
  }

  /** Whether a new feature state can change the halo of a label. */
  private areHalosStateDependent(): boolean {
    const width = this.getStyleProperty('text-halo-width');
    // One width of 0 for every label, also the default, leaves them all without a halo.
    const canHaveHalos =
      width?.isFeatureDependent || Number(this.evaluateStyleProperty('text-halo-width')) > 0;
    return (
      canHaveHalos && HALO_PROPERTIES.some(name => this.getStyleProperty(name)?.isStateDependent)
    );
  }

  /**
   * The halos of label rows in draw order (see `getRows`): one for all of them or, when they are not
   * the same, the halo of each. A label without a halo never gets one: a hidden label stays hidden.
   * Halos that read `["feature-state", ...]` are always in a table: the text sublayer then keeps its
   * extensions, and with them its attributes, when one label gets another halo.
   */
  getLabelHalos(rows: LabelRow[]): LabelHalos {
    const halos = rows.map(row => this.getLabelHalo((row as any).__source?.object ?? row));
    const [halo = null] = halos;
    if (!this.areHalosStateDependent() && halos.every(other => isSameHalo(other, halo))) {
      return {halo, table: null};
    }
    const {radius} = this.getFontSettings();
    const drawnHalos = halos.map(
      rowHalo =>
        rowHalo && {
          color: rowHalo.outlineColor,
          width: (rowHalo.outlineWidth * SDF_OUTLINE_SCALE) / radius,
          blur: rowHalo.outlineBlur
        }
    );
    return {halo: null, table: createHaloTable(drawnHalos)};
  }

  /** Update triggers for the text accessors (see `getStyleUpdateTrigger`). */
  getLabelUpdateTriggers(): Record<string, string> {
    const getTrigger = (...propertyNames: string[]) => this.getStyleUpdateTrigger(...propertyNames);
    const {fontFamily, glyphs} = this.props;
    const fontFamilyKey =
      typeof fontFamily === 'function'
        ? `fn${getFunctionId(fontFamily)}`
        : JSON.stringify(fontFamily ?? null);

    return {
      getText: `${getTrigger(
        'text-field',
        'text-transform',
        'text-max-width',
        'text-letter-spacing',
        'symbol-placement',
        'text-font',
        'text-writing-mode',
        // Formatted text is laid out about its middle with variable anchors (see `TextSections`).
        ...(this.hasFormattedText() ? ['text-variable-anchor', 'text-variable-anchor-offset'] : [])
      )}|${fontFamilyKey}${
        // Each store gives the clusters and the characters of other font stacks codes of its own.
        glyphs ? `|${glyphs.id}` : ''
      }${this.getTextImageKey()}`,
      getPosition: this.getPositionTrigger(),
      getSize: getTrigger('text-size'),
      getSizeRange: getTrigger('text-size'),
      // The sections of a `format` expression have colors of their own.
      getColor: this.hasFormattedText()
        ? getTrigger('text-color', 'text-opacity', 'text-field')
        : getTrigger('text-color', 'text-opacity'),
      // A layer's slots move when it needs more of them, and its rows take other slots when they
      // change places in `labelData`.
      getPlacementSlot: `${this.state?.placementSlotBase ?? -1}|${this.state?.placementSlotRevision ?? 0}`,
      // Text along a line turns its offset by the line (see `withLineDirection`).
      getPixelOffset: getTrigger(
        'text-offset',
        'text-radial-offset',
        'text-anchor',
        'text-variable-anchor',
        'text-variable-anchor-offset',
        // Labels with variable anchors are moved by their padding too (see `getRowPixelOffset`).
        'text-padding',
        'text-size',
        'text-rotation-alignment',
        'text-rotate',
        'symbol-placement',
        // The offset of a vertical label turns with it (see `getRowPixelOffset`).
        ...(this.canDrawVertically() ? ['text-writing-mode', 'text-field'] : [])
      ),
      getAngle: `${this.state?.bearingStep}|${getTrigger(
        'text-keep-upright',
        'text-rotation-alignment',
        'text-pitch-alignment',
        'text-rotate',
        'symbol-placement'
      )}`,
      // Also lays out the lines of each label (see `LabelTextLayer`).
      getTextAnchor: getTrigger(
        'text-anchor',
        'text-variable-anchor',
        'text-variable-anchor-offset',
        'text-justify',
        'symbol-placement'
      ),
      getAlignmentBaseline: getTrigger(
        'text-anchor',
        'text-variable-anchor',
        'text-variable-anchor-offset',
        'symbol-placement'
      )
    };
  }

  /**
   * The layer's `symbol-placement`. It is not data-driven, so it is evaluated once per style layer
   * rather than per feature.
   */
  getSymbolPlacement(): string {
    const placement = this.evaluateStyleProperty('symbol-placement');
    return typeof placement === 'string' ? placement : 'point';
  }

  /**
   * Line height in ems. It is not data-driven in the spec, so one value per style layer and
   * integer zoom is exact.
   */
  getLineHeight(): number {
    return Number(
      this.evaluateStyleProperty('text-line-height') ?? getStylePropertyDefault('text-line-height')
    );
  }

  /**
   * The width and height in pixels of a feature's label: its widest line, with letter spacing
   * between characters, by its lines at `text-line-height`. As in MapLibre GL JS, it collides at its
   * size at the next integer zoom (see `SymbolSize.getLayoutSize`): at z3.6, at its z4 size.
   */
  measureLabel(
    feature: FeatureLike,
    measure: (character: string) => number,
    lineHeight: number
  ): [number, number] {
    const label = this.getLabel(feature) || '';
    const size = this.getSymbolSize('text').getLayoutSize(feature);
    const spacing = this.getLetterSpacing(feature, decodeFontText(this.props.glyphs, label));
    const sections = this.getLabelSections(feature);
    const lines = label.split('\n');
    let textWidth = 0;
    let index = 0;
    for (const line of lines) {
      const characters = Array.from(line);
      let lineWidth = 0;
      for (const character of characters) {
        lineWidth += getSectionAdvance(sections, index++, measure(character));
      }
      // The line break.
      index++;
      lineWidth += Math.max(0, characters.length - 1) * spacing;
      textWidth = Math.max(textWidth, lineWidth);
    }
    const height = sections
      ? getSectionsHeight(label, sections.scales, lineHeight, sections.images)
      : lines.length * lineHeight;
    return [textWidth * size, height * size];
  }

  /** The width of the widest line of `text` in ems, with `spacing` between its characters. */
  private measureWidestLine(
    text: string,
    measureText: (text: string, scales?: number[]) => number,
    spacing: number,
    sections: TextSections | null
  ): number {
    let width = 0;
    let start = 0;
    for (const line of text.split('\n')) {
      const {length} = Array.from(line);
      let advance = measureText(line, sections?.scales.slice(start, start + length));
      for (const image of sections?.images?.slice(start, start + length) ?? []) {
        advance += image?.width ?? 0;
      }
      width = Math.max(width, advance + Math.max(0, length - 1) * spacing);
      start += length + 1;
    }
    return width;
  }

  /** `icon-text-fit`, or `none` for a value that is not known. */
  getIconTextFit(): IconTextFit {
    const value = this.evaluateStyleProperty('icon-text-fit');
    return value === 'width' || value === 'height' || value === 'both' ? value : 'none';
  }

  /**
   * A row's icon stretched to its text by `icon-text-fit` (see `fitIconToText`), at `icon-size` 1.
   * As in MapLibre, the text box is the one laid out for collision (see `measureLabel`), with
   * `text-anchor` and `text-offset`. `icon-anchor` is not read.
   */
  getFittedIcon(
    row: LabelRow,
    icon: ResolvedSpriteIcon,
    textFit: IconTextFit,
    measure: (character: string) => number,
    lineHeight: number
  ): FittedIcon {
    const feature = (row as any).__source?.object ?? row;
    const [w, h] = this.measureRowLabel(row, measure, lineHeight);
    const [ax, ay] = this.getRowAnchorFractions(row);
    const [dx, dy] = this.getRowPixelOffset(
      row,
      this.getSymbolSize('text').getLayoutSize(feature)
    );
    const left = -(ax + 0.5) * w + dx;
    const top = -(ay + 0.5) * h + dy;
    const padding = (
      (this.evaluateStyleProperty('icon-text-fit-padding') ??
        getStylePropertyDefault('icon-text-fit-padding')) as number[]
    ).map(value => Number(value) || 0);
    const offset = (this.evaluateStyleProperty('icon-offset', feature) as number[] | undefined) || [
      0, 0
    ];
    return fitIconToText(
      icon.entry,
      {left, top, right: left + w, bottom: top + h},
      textFit,
      padding,
      offset,
      this.getSymbolSize('icon').getLayoutSize(feature)
    );
  }

  /**
   * The parts each label row's icon is drawn in with `icon-text-fit`, in `getRows` order: for a row
   * with text, one per quad of its fitted icon (see `getIconQuads`); `null` for a row whose icon is
   * drawn at its own size (it has no text) or that has no icon. Kept while the rows, their text,
   * the sprites, the style's layout values, the font's measured widths and the integer zoom are the
   * same; `revision` changes when they are made again.
   */
  getFittedIconParts(
    icons: (ResolvedSpriteIcon | null)[],
    textFit: IconTextFit
  ): {parts: (FittedIconPart[] | null)[]; revision: number} {
    const {spriteAtlases, styleLayer, fontFamily} = this.props;
    const rows = this.getRows();
    const zoom = getLayoutZoom(this.props.zoom || 0);
    const key = [
      rows,
      this.state.labelText,
      spriteAtlases,
      styleLayer,
      fontFamily,
      this.getFontKey(),
      this.getLineGlyphWidthsRevision()(),
      zoom,
      ...(styleLayer?.layout ? Object.entries(styleLayer.layout).flat() : [])
    ];
    const cached = this.state.fittedIconParts;
    if (cached && isSameList(cached.key, key)) {
      return cached;
    }
    const rowsWithText = this.getRowsWithText();
    const measure = this.getCharacterMeasurer();
    const lineHeight = this.getLineHeight();
    const parts = rows.map((row, index) => {
      const icon = icons[index];
      if (!icon || !rowsWithText[index]) {
        return null;
      }
      const feature = (row as any).__source?.object ?? row;
      const iconSize = this.getIconScale(feature);
      const fitted = this.getFittedIcon(row, icon, textFit, measure, lineHeight);
      const layoutSize = this.getSymbolSize('icon').getLayoutSize(feature);
      const quads = getIconQuads(icon.entry, fitted, layoutSize);
      const stretchable = isStretchableIcon(icon.entry);
      return quads.map((quad, quadIndex): FittedIconPart => {
        const box = getIconQuadBox(quad, iconSize);
        // The size of a pixel of the image.
        const scaleX = Math.max(0, box.right - box.left) / quad.image.width;
        const scaleY = Math.max(0, box.bottom - box.top) / quad.image.height;
        return {
          name: stretchable ? getIconPartName(icon.name, quadIndex) : icon.name,
          // `IconLayer` sizes an icon by the height of its mapping, keeping its aspect ratio unless
          // stretched. The mapping of a whole image does not have the border that the quad has.
          size: scaleY * (stretchable ? quad.image.height : icon.entry.height),
          stretch: [scaleY > 0 ? scaleX / scaleY : 1, 1, getIconQuadSides(quad, icon.entry)],
          offset: [(box.left + box.right) / 2, (box.top + box.bottom) / 2]
        };
      });
    });
    const result = {key, parts, revision: (cached?.revision ?? 0) + 1};
    this.state.fittedIconParts = result;
    return result;
  }

  /**
   * The tile's own extent in feature coordinates: the `[0, 1)` square for tile-local coordinates,
   * the tile's longitude/latitude box for globe tiles, or null when it is not known.
   */
  getTileBounds(geographic: boolean): number[] | null {
    if (!geographic) {
      return [0, 0, 1, 1];
    }
    const bbox = this.getTileProps().tileBoundingBox;
    return bbox && Number.isFinite(bbox.west)
      ? [bbox.west, bbox.south, bbox.east, bbox.north]
      : null;
  }

  /**
   * Extracts candidate label anchor positions from a feature geometry, for
   * `symbol-placement: point`; the other placements label lines and the rings of polygons, and no
   * points (see `getLineLabelPlacements`). Points are labelled where they are, each part of a line at
   * its first vertex, and each polygon at its pole of inaccessibility, as in MapLibre. A line or a
   * polygon gets no label from this tile if that point lies outside it. `geographic` says whether
   * coordinates are longitude/latitude (globe tiles) or tile-local. `budget` bounds the polygon
   * searches; pass one budget for all features of a tile.
   */
  getLabelAnchors(
    feature: FeatureLike,
    geographic: boolean = isGeographicViewport(this.context?.viewport),
    budget: PoleSearchBudget = {segmentTests: TILE_POLE_SEARCH_SEGMENT_TESTS}
  ): number[][] {
    // A line or polygon past the edge of the world has no geometry in a projected view.
    if (!feature.geometry) {
      return [];
    }
    const {type, coordinates} = feature.geometry;
    const zoom = this.props.zoom || 0;
    switch (type) {
      case 'Point':
        return [coordinates];
      case 'MultiPoint':
        return coordinates;
      case 'LineString':
      case 'MultiLineString':
        return getVerticesInTile(feature, this.getTileProps().tileFeatures ?? [], getLineStarts);
      case 'Polygon':
      case 'MultiPolygon':
        return getPolygonAnchors(
          type === 'Polygon' ? [coordinates] : coordinates,
          geographic,
          zoom,
          budget,
          this.getTileBounds(geographic)
        );
      default:
        return [];
    }
  }

  /**
   * Returns the placement zoom for line labels and the tile's pixel size at that zoom.
   * The tile's own zoom accounts for its size. For a 256 px tile it is one less than its index zoom.
   * At the source's deepest tile level, or if the limit is unknown, placement can scale up to
   * the integer map zoom. Coarser tiles always use their own zoom.
   *
   * As MapLibre does by default, an overzoomed tile is split `splitLevels` times into four parts, up
   * to tile zoom `MAX_SPLIT_TILE_ZOOM`, and labels are placed in each part on its own. Past it, and
   * at all these zooms with `stableLineLabels`, a part is laid out `overscaling` times larger. A line
   * whose split needs more than `MAX_LINE_SPLIT_STEPS` is not split.
   */
  getLinePlacementScale(): {
    zoom: number;
    tileZoom: number;
    tileSize: number;
    splitLevels: number;
    overscaling: number;
  } {
    const mapZoom = Math.floor(this.props.zoom || 0);
    const tileProps = this.getTileProps();
    const size = tileProps.tileSize || 512;
    const tileZoom = tileProps.tileZoom ?? mapZoom + Math.log2(512 / size);
    const ownZoom = tileZoom - Math.log2(512 / size);
    const {tileMaxZoom} = tileProps;
    const canOverzoom =
      tileMaxZoom == null || !Number.isFinite(tileMaxZoom) || tileZoom >= tileMaxZoom;
    const zoom = canOverzoom ? Math.max(ownZoom, mapZoom) : ownZoom;
    const overzoom = zoom - ownZoom;
    const splitLevels = this.props.stableLineLabels
      ? 0
      : Math.floor(Math.max(0, Math.min(overzoom, MAX_SPLIT_TILE_ZOOM - tileZoom)));
    return {
      zoom,
      tileZoom,
      tileSize: size * 2 ** overzoom,
      splitLevels,
      overscaling: 2 ** (overzoom - splitLevels)
    };
  }

  /**
   * Measures the text of labels along lines, in ems, with the font `TextLayer` draws it in. Without
   * a canvas, or while that font is still loading (the browser would measure a fallback font), the
   * length is estimated from the character count instead (`getTextLengthEms`), and the layer
   * updates, placing the labels again, once the font has loaded.
   */
  getLineTextMeasurer(): (text: string, scales?: number[]) => number {
    if (!this.props.glyphs && (!canMeasureText() || this.isLineTextFontLoading())) {
      return (text, scales) =>
        scales
          ? Array.from(text).reduce((ems, c, i) => ems + getTextLengthEms(c) * scales[i], 0)
          : getTextLengthEms(text);
    }
    const measure = this.getCharacterMeasurer();
    return (text, scales) => {
      let ems = 0;
      let index = 0;
      for (const character of text) {
        ems += measure(character) * (scales?.[index++] ?? 1);
      }
      return ems;
    };
  }

  /**
   * Whether the label font is still loading in the document. The first time it is seen loading,
   * a load is requested, and the layer updates when it is done.
   */
  isLineTextFontLoading(font: LabelFont = this.getFont()): boolean {
    const fonts = typeof document !== 'undefined' ? document.fonts : undefined;
    const fontWeight = getTextLayerFontWeight(font);
    const css = `${fontWeight} 16px ${font.fontFamily}`;
    if (!fonts || fonts.check(css)) {
      return false;
    }
    if (this.state && this.state.loadingFont !== css) {
      this.state.loadingFont = css;
      fonts.load(css).then(
        () => {
          // Widths measured meanwhile, as for wrapping, are of a fallback font.
          forgetCharacterWidths(fontWeight, font.fontFamily);
          // Unless the layer was finalized meanwhile (see `finalizeState`).
          if (this.state?.loadingFont === css) {
            this.setNeedsUpdate();
          }
        },
        () => {}
      );
    }
    return true;
  }

  /**
   * Label anchors along the lines of a feature, or the rings of its polygons, for
   * `symbol-placement: line` or `line-center`, with the direction of the line at each. Lines are
   * measured in pixels at the tile's zoom (see `getLinePlacementScale`), where `symbol-spacing`,
   * `text-max-angle` and the label's `text-letter-spacing` are evaluated. As in MapLibre, the
   * label's length, the window its bends are summed in and the first label's offset come from
   * `text-size` at zoom 18, the same for every tile; where that size is 0, the size at the tile's
   * zoom is used. An icon has a length too, which `text-size` scales. The text is measured by
   * `context.measureText`. Anchors outside the tile's own extent are left to the neighbouring tile.
   * With `line` placement, lines are clipped to the tile's extent first, as in MapLibre, and a
   * label is dropped within half a `symbol-spacing` of an earlier label with the same text on the
   * tile (`context.placed`); `line-center` measures the whole line. Each feature draws on the
   * shared `budget`, at most `DEFAULT_LINE_ANCHOR_STEPS` of it. `lines` replaces the lines of a
   * feature that others were joined to (see `getMergedLines`).
   */
  getLineLabelPlacements(
    feature: FeatureLike,
    geographic: boolean,
    placement: string,
    budget: LineAnchorBudget = {steps: TILE_LINE_ANCHOR_STEPS},
    context: LinePlacementContext = this.getLinePlacementContext(),
    lines: number[][][] = getLabelLines(feature)
  ): {position: number[]; angle: number; line: RowLine}[] {
    if (!lines.length || !(budget.steps > 0)) {
      return [];
    }
    const {zoom, tileZoom, tileSize, splitLevels, overscaling} = this.getLinePlacementScale();
    const evaluate = (name: string, at = zoom) =>
      Number(this.getStyleProperty(name)?.evaluate(at, feature) ?? getStylePropertyDefault(name));
    const maxTextSize = evaluate('text-size', 18);
    const textSize = maxTextSize > 0 ? maxTextSize : evaluate('text-size');
    const text = this.getLabel(feature);
    // Icons are known once the sprites have loaded; the anchors are recomputed then.
    const icon = this.props.spriteAtlases?.length ? this.getIcon(feature) : null;
    // One feature may spend at most the single-feature default, and never more than the tile has.
    const featureBudget = {steps: Math.min(DEFAULT_LINE_ANCHOR_STEPS, budget.steps)};
    const start = featureBudget.steps;
    // Measuring the text costs a step per character.
    featureBudget.steps -= text?.length || 0;
    const isTextMeasured = Boolean(text) && featureBudget.steps > 0;
    // As MapLibre's shaping, the letter spacing follows every character but the last. MapLibre
    // lays symbols out at the tile's zoom, so the spacing is the one at the placement zoom, not
    // at the map's.
    const letterSpacing = text && canUseLetterSpacing(decodeFontText(this.props.glyphs, text))
      ? evaluate('text-letter-spacing') : 0;
    const textLength =
      text && isTextMeasured
        ? this.measureWidestLine(
            text,
            context.measureText,
            Number.isFinite(letterSpacing) ? letterSpacing : 0,
            this.getLabelSections(feature)
          ) * textSize
        : 0;
    // MapLibre places text that can be written down along a steep line by the length it has there.
    const labelLength =
      textLength > 0 && context.isWrittenDown && this.canWriteDown(feature, text!)
        ? getVerticalLine(text!, context.measureText, letterSpacing || 0, this.getTextCodec()).length *
          textSize
        : textLength;
    // MapLibre measures the icon at `icon-size` 1, or stretched to the text by `icon-text-fit` for
    // the `icon-size` of the layout, and scales it with the text: an icon has its own length at a
    // `text-size` of 24 pixels.
    let iconWidth = icon ? icon.entry.width / icon.entry.pixelRatio : 0;
    const textFit = this.getStyleProperty('icon-text-fit')?.evaluate(zoom);
    if (icon && text && (textFit === 'width' || textFit === 'both')) {
      const [, right, , left] = (this.getStyleProperty('icon-text-fit-padding')?.evaluate(zoom) ??
        getStylePropertyDefault('icon-text-fit-padding')) as number[];
      const emWidth = textSize > 0 ? textLength / textSize : 0;
      const layoutIconSize = evaluate('icon-size', zoom + 1);
      iconWidth =
        (emWidth * evaluate('text-size', zoom + 1) + left + right) /
        (layoutIconSize > 0 ? layoutIconSize : 1);
    }
    const iconLength = (iconWidth * textSize) / GLYPH_SIZE;
    const spacing = evaluate('symbol-spacing');
    const options = {
      placement: placement === 'line-center' ? ('line-center' as const) : ('line' as const),
      spacing,
      maxAngle: evaluate('text-max-angle'),
      textSize,
      hasText: Boolean(text),
      overscaling,
      // As MapLibre's `getShapedLabelLength`.
      labelLength: Math.max(labelLength, iconLength)
    };
    // A feature without text and icon has no symbol. As in MapLibre, a `text-size` of 0 has one.
    const hasSymbol = Boolean(icon) || isTextMeasured;
    // `tileSize` is the tile's size at the placement zoom, so the world is `2 ** tileZoom` tiles
    // across: globe coordinates, `[0, 1]` across the world, take the overzoom factor only once.
    const scale = geographic ? tileSize * 2 ** tileZoom : tileSize;
    const bounds = this.getTileBounds(geographic);
    // A line on an edge of the tile can be just outside it after its conversion to longitude and
    // latitude.
    const margin = geographic && bounds ? TILE_EDGE_TOLERANCE * (bounds[2] - bounds[0]) : 0;
    const clipBounds =
      options.placement === 'line' && bounds
        ? bounds.map((value, index) => value + (index < 2 ? -margin : margin))
        : null;
    const toPixel = (point: number[]) => {
      const [x, y] = geographic ? lngLatToWorld(point) : point;
      return [x * scale, y * scale];
    };
    // The tile in pixels, where MapLibre splits it. Latitude and y have opposite directions.
    const corners = clipBounds && [toPixel(clipBounds.slice(0, 2)), toPixel(clipBounds.slice(2))];
    const tileBox =
      corners && splitLevels > 0
        ? [
            corners[0][0],
            Math.min(corners[0][1], corners[1][1]),
            corners[1][0],
            Math.max(corners[0][1], corners[1][1])
          ]
        : null;
    // MapLibre's `anchorIsTooClose`: labels of the same text repeat no closer than this.
    const repeatDistance = options.placement === 'line' && text ? spacing / 2 : 0;
    const repeatText = decodeFontText(this.props.glyphs, text || '');
    // Each part of a split tile drops its own repeated labels, as a tile does. The labels of a line
    // that is not split count in the parts that they are in.
    const getRepeatKey = ([x, y]: number[]) => {
      if (!tileBox) {
        return repeatText;
      }
      const count = 2 ** splitLevels;
      // A label on the right or bottom edge of the tile is in the last part.
      const getIndex = (value: number, min: number, max: number) =>
        Math.min(count - 1, Math.floor(((value - min) / (max - min)) * count));
      const column = getIndex(x, tileBox[0], tileBox[2]);
      const row = getIndex(y, tileBox[1], tileBox[3]);
      return `${column},${row},${repeatText}`;
    };

    const placements = lines.flatMap(line => {
      if (!hasSymbol || !Array.isArray(line) || line.length < 2 || featureBudget.steps <= 0) {
        return [];
      }
      const parts = clipBounds ? clipLine(line, clipBounds) : [line];
      return parts.flatMap(part => {
        if (featureBudget.steps <= 0) {
          return [];
        }
        const tileLine = part.map(toPixel);
        // Decided before any label is placed, so that a line that is too long to split costs no
        // more than without splits, and its labels reach its end.
        const isSplit =
          tileBox !== null &&
          getSplitSteps(tileLine, tileBox, splitLevels) <= MAX_LINE_SPLIT_STEPS &&
          // Twice the estimate: a line that crosses the same edges many times needs more.
          2 * getSplitPlacementSteps(tileLine, tileBox, splitLevels, spacing) <=
            featureBudget.steps;
        const pieces: {line: number[][]; box: number[] | null}[] =
          isSplit
            ? splitLine(tileLine, tileBox, splitLevels, featureBudget)
            : [{line: tileLine, box: null}];
        const lineOptions = {
          ...options,
          overscaling: isSplit ? overscaling : overscaling * 2 ** splitLevels
        };
        return pieces.flatMap(({line: pixels, box}) => {
          const isContinued = box
            ? !isStrictlyInsideBounds(pixels[0], box)
            : Boolean(bounds) && !isStrictlyInsideBounds(part[0], bounds!);
          let points: Float64Array | null = null;
          return (
          getLineAnchors(pixels, {...lineOptions, isContinued, budget: featureBudget})
            .map(({segment, t, angle}) => {
              const [a, b] = [pixels[segment], pixels[segment + 1]];
              const pixel = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
              // Interpolated in Web Mercator, where the line was measured.
              const position = geographic
                ? worldToLngLat([pixel[0] / scale, pixel[1] / scale])
                : [pixel[0] / scale, pixel[1] / scale];
              // The line's vertices, shared by the rows on it.
              points ||= Float64Array.from(pixels.flat());
              return {position, angle, pixel, line: {points, segment, t, zoom}};
            })
            // Only anchors in the tile count as placed, as MapLibre's lie in the tile.
            .filter(
              ({position, pixel}) =>
                (!bounds || isAnchorInTile(position, bounds, geographic)) &&
                (!box || !tileBox || isInsideTilePart(pixel, box, tileBox))
            )
            .filter(
              ({pixel}) =>
                !repeatDistance ||
                !isNearSameText(context.placed, getRepeatKey(pixel), pixel, repeatDistance)
            )
            .map(({position, angle, line}) => ({position, angle, line}))
          );
        });
      });
    });
    budget.steps -= start - Math.max(0, featureBudget.steps);
    return placements;
  }

  /** What the line placements of one tile and style layer share; see `getLineLabelPlacements`. */
  getLinePlacementContext(): LinePlacementContext {
    return {
      measureText: this.getLineTextMeasurer(),
      placed: new Map(),
      isWrittenDown:
        this.getAlignment('text').rotation === 'map' &&
        this.evaluateStyleProperty('text-keep-upright') !== false
    };
  }

  /**
   * The text of a line feature for `getMergedLines`. As in MapLibre, lines with the same text join,
   * whatever their fonts and images. An image can change the order of the words of right-to-left
   * text, and the spaces that are trimmed: where labels can have images, the text is not laid out.
   */
  private getMergedLineText(feature: FeatureLike): string | undefined {
    const text = this.hasTextImages()
      ? getSectionsText(
          this.evaluateStyleProperty('text-field', feature),
          this.evaluateStyleProperty('text-transform', feature)
        )
      : null;
    if (text !== null) {
      return text;
    }
    const label = this.getLabel(feature);
    return label && decodeFontText(this.props.glyphs, label);
  }

  /**
   * For `symbol-placement: line`, the line features with the same label text whose ends meet,
   * joined as MapLibre does (see `mergeLines`): per feature, the lines to place its labels along,
   * or `null` for a feature with all its lines joined into others. As in MapLibre, the rings of
   * polygons join as lines do, and each line of a feature joins on its own.
   */
  getMergedLines(features: FeatureLike[]): (number[][][] | null)[] {
    return mergeLines(
      features.map(feature => {
        const lines = getLabelLines(feature);
        return {text: lines.length ? this.getMergedLineText(feature) : null, lines};
      })
    );
  }

  /**
   * Label rows for every anchor of `features`: `symbol-placement` is evaluated once, and one
   * search budget is shared by all polygons of the tile. With `line` or `line-center` placement,
   * features get rows along their lines, or the rings of their polygons, each with the direction
   * of the line.
   */
  getLabelData(features: FeatureLike[], geographic: boolean): LabelRow[] {
    const placement = this.getSymbolPlacement();
    const budget = {segmentTests: TILE_POLE_SEARCH_SEGMENT_TESTS};
    const lineBudget = {steps: TILE_LINE_ANCHOR_STEPS};
    const lineContext = isLinePlacement(placement) ? this.getLinePlacementContext() : undefined;
    const merged = placement === 'line' ? this.getMergedLines(features) : null;
    const rows = features.flatMap((feature, index) =>
      isLinePlacement(placement)
        ? this.getLineLabelPlacements(
            feature,
            geographic,
            placement,
            lineBudget,
            lineContext,
            merged ? merged[index] || [] : undefined
          ).map(row => this.getSubLayerRow(row, feature, index))
        : this.getLabelAnchors(feature, geographic, budget).flatMap(position => {
            // A row per variant, so that each is laid out and drawn on its own, and placement
            // shows the one it places the label as (see `getPlacementSymbols`).
            const count = this.getTextVariants(feature, placement).length;
            if (count < 2) {
              return [this.getSubLayerRow({position}, feature, index)];
            }
            return Array.from({length: count}, (_, textAnchorIndex) =>
              this.getSubLayerRow(
                {position, textAnchorIndex, textAnchorCount: count} as LabelRow,
                feature,
                index
              )
            );
          })
    );
    // A projected view moves a position outside the area of use of its projection to the edge of
    // that area: a label there would show on the edge, far from its place. Checked once for each
    // row, when the rows of a tile are made.
    const viewport = this.context?.viewport;
    return isProjectedViewport(viewport)
      ? rows.filter(row => isPositionDrawn(viewport, row.position))
      : rows;
  }

  /**
   * The inputs besides the tile data that the anchors depend on: `symbol-placement`, the
   * coordinate mode, the tile's extent and, for geographic polygon anchors, the search precision's
   * zoom. Labels along lines also depend on the placement scale and on the style values that size
   * and space them.
   */
  getAnchorKey(geographic: boolean): string {
    const placement = this.getSymbolPlacement();
    return JSON.stringify([
      placement,
      geographic,
      geographic && placement === 'point' ? Math.floor(this.props.zoom || 0) : null,
      // The rows a projected view keeps depend on its projection (see `getLabelData`).
      isProjectedViewport(this.context?.viewport) ? this.context.viewport.crs?.signature : null,
      this.getTileBounds(geographic),
      // The number of rows of a point label (see `getLabelData`).
      isLinePlacement(placement)
        ? null
        : [
            this.getStyleUpdateTrigger(
              'text-variable-anchor',
              'text-variable-anchor-offset',
              'text-writing-mode'
            ),
            // Whether a label can be vertical depends on its text.
            this.canDrawVertically() ? this.getStyleUpdateTrigger('text-field') : null
          ],
      isLinePlacement(placement)
        ? [
            this.getLinePlacementScale(),
            this.getStyleUpdateTrigger('text-field', 'text-transform', 'icon-image'),
            this.getTextImageKey(),
            (this.props.spriteAtlases || []).map(atlas => atlas.id),
            // With the integer zoom when any of them depends on zoom: placements measured at one
            // zoom do not fit the next.
            this.getStyleUpdateTrigger(
              'text-size',
              'icon-size',
              'icon-text-fit',
              'icon-text-fit-padding',
              'symbol-spacing',
              'text-max-angle',
              'text-letter-spacing',
              'text-keep-upright',
              'text-rotation-alignment'
            ),
            // The text is measured in the label font, once it has loaded.
            ...(this.getStyleProperty('text-field')
              ? this.props.glyphs
                ? [this.getFontKey(), this.getStyleUpdateTrigger('text-font')]
                : [this.getFont(), this.isLineTextFontLoading()]
              : [])
          ]
        : null
    ]);
  }

  /**
   * The map bearing in `BEARING_STEP` steps, against which upright line labels are turned. It is 0
   * for the billboards of a globe, which the shader turns on the screen.
   */
  getBearingStep(
    viewport: {bearing?: number; projectionMode?: number} | undefined = this.context?.viewport
  ): number {
    if (!viewport || (isGlobeViewport(viewport) && this.getLineTextDrawing(viewport) !== 'globe')) {
      return 0;
    }
    return Math.round((viewport.bearing || 0) / BEARING_STEP) * BEARING_STEP;
  }

  /**
   * Labels along lines turn upright as the map rotates (`text-keep-upright`), so a layer of them
   * updates when the bearing crosses a `BEARING_STEP`.
   */
  shouldUpdateState(params: UpdateParameters<this>): boolean {
    const viewport = getUpdateViewport(this, params.context);
    return (
      super.shouldUpdateState(params) ||
      (params.changeFlags.viewportChanged &&
        (isGeographicFirstPersonViewport(viewport) !== Boolean(this.state.firstPersonText) ||
          (this.state.lineTextDrawing !== undefined &&
            this.getLineTextDrawing(viewport) !== this.state.lineTextDrawing) ||
          (this.isTurnedWithLines() && this.getBearingStep(viewport) !== this.state.bearingStep) ||
          (this.isOrderedByViewportY() &&
            this.getOrderBearing(viewport) !== this.state.orderBearing) ||
          this.shouldUpdateRowArea(viewport)))
    );
  }

  /**
   * The area a `tiles` layer keeps its rows in for the current view: the view with
   * `LABEL_ROW_MARGIN`. When the view has moved out of the last area, as in a pan, the area also
   * takes a second margin on each side the view moves to, so that the rows change about every
   * 1,120 pixels of a pan, not every 320.
   */
  getNextRowArea(): number[] | null {
    const viewport = this.context?.viewport;
    const views = this.getViewCount();
    const area = getLabelRowArea(viewport, LABEL_ROW_MARGIN, views);
    const previous = this.state.rowArea;
    if (!area || !previous) {
      return area;
    }
    const inner = getLabelRowArea(viewport, LABEL_ROW_REFRESH_MARGIN, views);
    const ahead = getLabelRowArea(viewport, 2 * LABEL_ROW_MARGIN, views);
    if (!inner || !ahead || isBoxInside(previous, inner)) {
      return area;
    }
    const dx = area[0] + area[2] - previous[0] - previous[2];
    const dy = area[1] + area[3] - previous[1] - previous[3];
    const box = [...area];
    if (dx > 0) box[2] = ahead[2];
    if (dx < 0) box[0] = ahead[0];
    if (dy > 0) box[3] = ahead[3];
    if (dy < 0) box[1] = ahead[1];
    return box;
  }

  /**
   * Whether the labels stay within a fixed number of pixels of their anchors on the ground. Labels
   * sized in meters or common units grow with zoom without limit, and raised symbols are drawn away
   * from their anchors, so no pixel margin holds them: the layer then keeps all rows.
   */
  hasLabelsNearAnchors(): boolean {
    return (this.props.labelSizeUnits ?? 'pixels') === 'pixels' && !this.hasSymbolHeight();
  }

  /** The number of views of the deck, to which a `tiles` layer's row area applies only when 1. */
  getViewCount(): number {
    return this.context?.deck?.getViewports().length ?? 1;
  }

  /**
   * Whether a `tiles` layer must keep its rows again for `viewport`: the view with
   * `LABEL_ROW_REFRESH_MARGIN` leaves the area of the rows kept, the area is larger than the view
   * with twice `LABEL_ROW_MARGIN`, or the view starts or stops filtering rows.
   */
  shouldUpdateRowArea(viewport: Viewport | undefined = this.context?.viewport): boolean {
    // A hidden layer keeps its rows until it is shown again, when its props change.
    if (!this.props.tiles || !this.props.visible || this.state.rowArea === undefined) {
      return false;
    }
    const area = this.state.rowArea;
    const views = this.getViewCount();
    // The same test as `updateTileRows`, so that a view the filter does not apply to keeps its rows.
    const filters =
      this.hasLabelsNearAnchors() && Boolean(getLabelRowArea(viewport, LABEL_ROW_MARGIN, views));
    if (!area || !filters) {
      return Boolean(area) !== filters;
    }
    const inner = getLabelRowArea(viewport, LABEL_ROW_REFRESH_MARGIN, views);
    // In a pitched view the wider box can reach the horizon; the area is then not too large.
    const outer = getLabelRowArea(viewport, 2 * LABEL_ROW_MARGIN, views);
    return (
      !inner ||
      !isBoxInside(area, inner) ||
      Boolean(
        outer && (area[2] - area[0] > outer[2] - outer[0] || area[3] - area[1] > outer[3] - outer[1])
      )
    );
  }

  /**
   * Whether the text or icons of this layer turn with the lines they are placed along (see
   * `getLineLabelProps` and `getIconAngleProps`). Only then do they depend on the bearing. Text
   * needs a `text-field`, and icons an `icon-image` and loaded sprites.
   */
  isTurnedWithLines(): boolean {
    const placement = this.getSymbolPlacement();
    if (!isLinePlacement(placement)) {
      return false;
    }
    return (
      (Boolean(this.getStyleProperty('text-field')) &&
        isAlignedToMap(this.evaluateStyleProperty('text-rotation-alignment'), placement)) ||
      (Boolean(this.getStyleProperty('icon-image')) &&
        Boolean(this.props.spriteAtlases?.length) &&
        isAlignedToMap(this.getIconRotationAlignment(), placement))
    );
  }

  /** `icon-rotation-alignment`. MapLibre GL JS reads a value that depends on the data as `auto`. */
  private getIconRotationAlignment(): unknown {
    const name = 'icon-rotation-alignment';
    return this.getStyleProperty(name)?.isFeatureDependent
      ? 'auto'
      : this.evaluateStyleProperty(name);
  }

  /** First-person viewport pitch can be combined with map-relative rotation. */
  shouldUseMercatorLineBillboard(viewport: unknown = this.context?.viewport): boolean {
    return this.props.billboard !== false &&
      isGeographicFirstPersonViewport(viewport) &&
      this.evaluateStyleProperty('text-pitch-alignment') === 'viewport';
  }

  /**
   * Text layer props for labels along lines: each label is turned to its line, upright when
   * `text-keep-upright` is set (the default). On a flat map they are drawn in the map plane, as
   * MapLibre does with the `auto` `text-rotation-alignment` and `text-pitch-alignment` of line
   * placement. With viewport pitch alignment, and on a globe, they are billboards, whose extensions
   * draw them along the line.
   */
  getLineLabelProps(): Record<string, unknown> {
    const drawing = this.getLineTextDrawing();
    // With `text-rotation-alignment: viewport` the text stays upright on screen, as a billboard.
    if (!drawing) {
      return {};
    }
    const bearingStep = this.getBearingStep();
    // Recorded without setState: this only tracks what the angles were computed for.
    this.state.bearingStep = bearingStep;
    const keepUpright =
      (this.evaluateStyleProperty('text-keep-upright') ??
        getStylePropertyDefault('text-keep-upright')) !== false;
    const viewport = this.context?.viewport;
    const geographic = isGlobeViewport(viewport);
    // A line's angle is measured in Web Mercator space. A projected view draws the map plane in
    // another projection, where the line has another direction.
    const getLineAngle = isProjectedViewport(viewport)
      ? (row: LabelRow) => getProjectedPlaneAngle(viewport, row.position, row.angle ?? 0)
      : (row: LabelRow) => row.angle ?? 0;
    return {
      billboard: geographic
        ? this.props.billboard
        : drawing === 'screen' || this.shouldUseMercatorLineBillboard(viewport),
      getAngle: (row: LabelRow) => getUprightAngle(getLineAngle(row), bearingStep, keepUpright)
    };
  }

  /** The resolved alignment of the text or the icons (see `getResolvedAlignment`). */
  private getAlignment(part: 'text' | 'icon'): SymbolAlignment {
    return getResolvedAlignment(
      part === 'icon'
        ? this.getIconRotationAlignment()
        : this.evaluateStyleProperty('text-rotation-alignment'),
      this.evaluateStyleProperty(`${part}-pitch-alignment`),
      this.getSymbolPlacement()
    );
  }

  /**
   * How this layer's point text is drawn, as MapLibre draws its resolved alignment. Text along
   * lines and layers drawn flat (`billboard: false`) are drawn as the `billboard` prop draws them.
   */
  getPointTextAlignment(viewport: any = this.context?.viewport): SymbolDrawing {
    if (isLinePlacement(this.getSymbolPlacement()) || !this.props.billboard) {
      return 'billboard';
    }
    return getSymbolDrawing(this.getAlignment('text'), viewport, this.hasSymbolHeight());
  }

  /** Text layer props and extensions for point text, by `getPointTextAlignment`. */
  getPointTextAlignmentProps(): {
    props: {billboard?: boolean};
    extensions: SymbolAlignmentExtension[];
  } {
    const drawing = this.getPointTextAlignment();
    if (drawing === 'billboard') {
      return {props: {}, extensions: []};
    }
    if (drawing === 'map-plane') {
      return {props: {billboard: false}, extensions: []};
    }
    return {
      props: {billboard: true},
      extensions: [SYMBOL_ALIGNMENT_EXTENSIONS[drawing.rotation][drawing.pitch]]
    };
  }

  /**
   * How the text of this layer's labels along lines is drawn in `viewport`, or null for text that does
   * not follow its line.
   */
  getLineTextDrawing(viewport: any = this.context?.viewport): LineTextDrawing | null {
    if (!isLinePlacement(this.getSymbolPlacement())) {
      return null;
    }
    const {labelSizeUnits, billboard} = this.props;
    const {rotation, pitch} = this.getAlignment('text');
    // In a projected view, glyph offsets along a line, measured in Web Mercator space, have
    // another direction and length: labels stay straight there.
    const canPlaceGlyphs =
      Boolean(viewport) &&
      !isProjectedViewport(viewport) &&
      labelSizeUnits === 'pixels' &&
      Boolean(this.getStyleProperty('text-field'));
    const canFaceViewer = canPlaceGlyphs && billboard && !isGeographicFirstPersonViewport(viewport);
    if (this.hasUprightGlyphs()) {
      return canFaceViewer ? 'screen' : null;
    }
    if (rotation !== 'map') {
      return null;
    }
    if (!canPlaceGlyphs || this.shouldUseMercatorLineBillboard(viewport)) {
      return 'straight';
    }
    if (pitch === 'viewport' && canFaceViewer) {
      return 'screen';
    }
    if (isGlobeViewport(viewport)) {
      return billboard ? 'globe' : 'straight';
    }
    return 'map';
  }

  /**
   * Whether the glyphs of labels along lines are upright (`text-rotation-alignment: viewport-glyph`).
   */
  private hasUprightGlyphs(): boolean {
    return (
      isLinePlacement(this.getSymbolPlacement()) &&
      this.evaluateStyleProperty('text-rotation-alignment') === 'viewport-glyph'
    );
  }

  /**
   * Whether the glyphs of this layer's labels along lines are each placed on the line, as MapLibre
   * draws them. Otherwise labels are drawn straight.
   */
  shouldCurveLineText(viewport: any = this.context?.viewport): boolean {
    const drawing = this.getLineTextDrawing(viewport);
    return drawing !== null && drawing !== 'straight';
  }

  /** The zoom glyphs along lines are placed at: the viewport's, in `LINE_GLYPH_ZOOM_STEPS`. */
  getGlyphZoom(viewport: any = this.context?.viewport): number {
    return Math.floor((viewport?.zoom || 0) * LINE_GLYPH_ZOOM_STEPS) / LINE_GLYPH_ZOOM_STEPS;
  }

  /**
   * The zoom the glyphs of `row` are placed along its line at: `getGlyphZoom`, and in a pitched map
   * view a step for the depth of its anchor. As in MapLibre GL JS, text far from the camera takes
   * more of its line, and text near it less, as at a zoom moved by the logarithm of
   * `getLinePerspective`. The shader draws the exact distances (see `SYMBOL_LINE_SCALE`). On a
   * globe, it is the zoom of a map with the scale of the globe at the row.
   */
  getRowGlyphZoom(row: LabelRow, viewport: any = this.context?.viewport): number {
    const shift = this.getRowZoomShift(row, viewport);
    if (isGlobeViewport(viewport)) {
      const zoom = Math.log2(viewport.scale) + shift;
      return Math.round(zoom * LINE_GLYPH_GLOBE_STEPS) / LINE_GLYPH_GLOBE_STEPS;
    }
    const depthStep = Math.round(shift * LINE_GLYPH_DEPTH_STEPS);
    return this.getGlyphZoom(viewport) + depthStep / LINE_GLYPH_DEPTH_STEPS;
  }

  /**
   * The zoom at which the glyphs of `row` are placed along its line, less that of `viewport`, for an
   * anchor at `common`: from its depth and, on a globe, its latitude.
   */
  private getRowZoomShift(row: LabelRow, viewport: any, common?: number[]): number {
    const perspective = getLinePerspective(...this.getRowDepths(row, viewport, common));
    return isGlobeViewport(viewport)
      ? getGlobePlaneZoom(common ?? this.getRowCommon(row, viewport), perspective)
      : Math.log2(perspective);
  }

  /**
   * The reference depth of `viewport` for text along lines, and the depth of the anchor of `row` (see
   * `getLinePerspective`), which is at `common`. Both are 0 where the depth does not change this text.
   */
  private getRowDepths(
    row: LabelRow,
    viewport: any,
    common?: number[]
  ): [referenceDepth: number, depth: number] {
    const referenceDepth = isGeographicFirstPersonViewport(viewport)
      ? 0
      : getSymbolReferenceDepth(viewport);
    if (!(referenceDepth > 0)) {
      return [0, 0];
    }
    const m = viewport.pixelProjectionMatrix as number[];
    const [x, y, z = 0] = common ?? this.getLineCommon(row, viewport);
    return [referenceDepth, m[3] * x + m[7] * y + m[11] * z + m[15]];
  }

  /** The common-space position of the anchor of a row along a line. */
  private getLineCommon(row: LabelRow, viewport: any): number[] {
    return isGlobeViewport(viewport)
      ? this.getRowCommon(row, viewport)
      : this.projectPosition(row.position, {viewport, autoOffset: false});
  }

  /**
   * What the depths of the anchors, against that of the center, depend on in `viewport`. It is the
   * same for every view of a map without pitch at a zoom. On a globe, the whole view decides which way
   * a label reads (see `getChordOnGlobe`).
   */
  getGlyphDepthKey(viewport: any): string {
    const m = viewport?.pixelProjectionMatrix;
    if (!m || isGeographicFirstPersonViewport(viewport)) {
      return '';
    }
    const values = isGlobeViewport(viewport) ? m : [m[3], m[7], m[11], m[15]];
    return [...values, getSymbolReferenceDepth(viewport)].join();
  }

  /**
   * The style inputs of glyphs along lines, besides the row's text and line: the style values,
   * and the revision of the label font's advances (`getCharacterWidthsRevision`).
   */
  getLineGlyphStyleKey(): string {
    return `${this.getLineGlyphStyleTrigger()}|${this.getLineGlyphWidthsRevision()()}`;
  }

  /** The style values glyphs along lines are placed by, and how they are drawn. */
  getLineGlyphStyleTrigger(): string {
    const drawing = this.getLineTextDrawing();
    const triggers = this.getLabelUpdateTriggers();
    const turn = this.getStyleUpdateTrigger(
      'text-keep-upright',
      'text-rotation-alignment',
      'text-rotate',
      'text-line-height'
    );
    // The place of a label decides the distances between its glyphs, and on a globe which way it reads.
    const translate = this.getStyleUpdateTrigger('text-translate', 'text-translate-anchor');
    // A data-driven `text-font` takes the font from the first row, which another tile can change.
    return `${drawing}|${this.hasConstantSize()}|${triggers.getText}|${triggers.getSize}|${triggers.getPixelOffset}|${triggers.getTextAnchor}|${turn}|${translate}|${this.getFontKey()}`;
  }

  /**
   * The revision of the label font's advances, read when called: it changes once the font has
   * loaded with other advances (`forgetCharacterWidths`), maybe as another layer found, without
   * this layer updating.
   */
  getLineGlyphWidthsRevision(): () => number {
    if (this.props.glyphs) {
      // A tile's labels are placed once their glyphs have loaded, which do not change.
      return () => 0;
    }
    const font = this.getFont();
    const fontWeight = getTextLayerFontWeight(font);
    return () => getCharacterWidthsRevision(fontWeight, font.fontFamily);
  }

  /**
   * The text sublayers' `getLineGlyphs` and `getLineGlyphKey` (see `LabelTextLayer`), null when the
   * layer draws its text straight, and the update trigger of the glyphs: the style. The glyphs also
   * change with the view's zoom and bearing steps, and with the label font's advances, which the
   * character layers check when they draw: placement reads the advances' revision anew, so the
   * glyphs drawn follow the glyphs placed without this layer updating.
   */
  getLineGlyphProps(): {
    getLineGlyphs: ((row: LabelRow, viewport: any) => Float32Array | null) | null;
    getLineGlyphKey: ((viewport: any) => string) | null;
    getGlyphBox?: (row: LabelRow) => [number, number, number, number] | null;
    trigger: string;
  } {
    if (this.canDrawVertically()) {
      const lineHeight = this.getStyleUpdateTrigger('text-line-height');
      const widthsRevision = this.getLineGlyphWidthsRevision();
      return {
        getLineGlyphs: row => this.getVerticalGlyphs(row),
        getLineGlyphKey: () => String(widthsRevision()),
        getGlyphBox: row => this.getVerticalBox(row),
        trigger: `${this.getLineGlyphStyleTrigger()}|${lineHeight}|${this.getFontKey()}`
      };
    }
    if (!this.shouldCurveLineText()) {
      return {getLineGlyphs: null, getLineGlyphKey: null, trigger: 'straight'};
    }
    // Every view draws the text as the sublayers are made for.
    const isOnScreen = this.getLineTextDrawing() === 'screen';
    const styleTrigger = this.getLineGlyphStyleTrigger();
    const widthsRevision = this.getLineGlyphWidthsRevision();
    // The same string for all rows, which compares fast.
    let style = {revision: Number.NaN, key: ''};
    const getStyleKey = () => {
      const revision = widthsRevision();
      if (revision !== style.revision) {
        style = {revision, key: `${styleTrigger}|${revision}`};
      }
      return style.key;
    };
    // What all rows share in a view.
    let view: {
      viewport: any;
      bearingStep: number;
      offset: [number, number] | null;
      screenKey: unknown;
    } | null = null;
    return {
      getLineGlyphs: (row, viewport) => {
        if (view?.viewport !== viewport) {
          view = {
            viewport,
            bearingStep: this.getBearingStep(viewport),
            offset: this.getGroundOffset('text', viewport),
            screenKey: isOnScreen ? getScreenGlyphKey(viewport) : null
          };
        }
        const {bearingStep, offset, screenKey} = view!;
        const styleKey = getStyleKey();
        return (
          this.getLineGlyphs(row, viewport, bearingStep, styleKey, offset, screenKey)?.glyphs ?? null
        );
      },
      getLineGlyphKey: viewport => {
        if (isOnScreen) {
          const key = getScreenGlyphKey(viewport);
          return `${key === viewport ? viewport.pixelProjectionMatrix : key}|${widthsRevision()}`;
        }
        return `${this.getGlyphZoom(viewport)}|${this.getBearingStep(viewport)}|${getGroundTilt(viewport)}|${widthsRevision()}|${this.getGlyphDepthKey(viewport)}`;
      },
      trigger: styleTrigger
    };
  }

  /**
   * Where each glyph of `row`'s label is drawn along its line at `viewport`'s zoom, as MapLibre GL
   * JS's `placeGlyphsAlongLine`: each advance centre on the line, turned to the segment it lands on,
   * the whole label turned around to read upright at `bearingStep` (from its first and last glyph,
   * placed unturned), or on the screen of a globe. Null for a row that is not along a line. The
   * placements are cached per row for the zoom step and style, both ways round, so that every text
   * sublayer and the placement share them, and a bearing step only checks which way each reads.
   * Each view keeps its own, so that views at different zooms, as a main map and a minimap, do not
   * place the glyphs again in turn. `groundOffset` is how far `text-translate` moves the label (see
   * `getGroundOffset`). `screenKey` is null, or `getScreenGlyphKey` for places on the screen of
   * `viewport` (see `getLineTextDrawing`).
   */
  getLineGlyphs(
    row: LabelRow,
    viewport: any,
    bearingStep: number,
    styleKey: string,
    groundOffset: [number, number] | null = null,
    screenKey: unknown = this.getLineTextDrawing(viewport) === 'screen'
      ? getScreenGlyphKey(viewport)
      : null
  ): RowLineGlyphs | null {
    const {line} = row;
    if (!line) {
      return null;
    }
    // The depth of the anchor does not change the size at which the style draws the text.
    const sizeZoom = this.getStyleProperty('text-size')?.isZoomDependent
      ? this.getGlyphZoom(viewport)
      : 0;
    if (!this.state.lineGlyphs) {
      this.state.lineGlyphs = new Map();
    }
    const views = this.state.lineGlyphs;
    const viewId = String(viewport?.id ?? '');
    let cache = views.get(viewId);
    if (!cache) {
      cache = new WeakMap();
      views.set(viewId, cache);
      // The view first placed in is forgotten.
      if (views.size > MAX_LINE_GLYPH_VIEWS) {
        views.delete(views.keys().next().value!);
      }
    }
    let entry = cache.get(row);
    if (entry?.styleKey !== styleKey || entry.sizeZoom !== sizeZoom) {
      const feature = (row as any).__source?.object ?? row;
      const label = this.getLabel(feature);
      const text = label ? this.layOutLineText(feature, label, sizeZoom) : null;
      entry = {styleKey, sizeZoom, text, key: null, placements: null};
      cache.set(row, entry);
    }
    const {text} = entry!;
    if (!text) {
      return null;
    }
    const isOnScreen = screenKey !== null;
    const zoom = isOnScreen ? 0 : this.getRowGlyphZoom(row, viewport);
    // The place of a character that is written down also changes with its size in the perspective.
    const isScaledDown =
      text.getVertical !== null &&
      !isGeographicFirstPersonViewport(viewport) &&
      getSymbolReferenceDepth(viewport) > 0;
    const scales =
      !isOnScreen && (text.turn || isScaledDown || groundOffset)
        ? this.getGroundScales(row, viewport, groundOffset)
        : null;
    const key = isOnScreen ? screenKey : scales ? `${zoom}|${scales.key}` : zoom;
    let {placements} = entry!;
    if (placements && entry!.key === key) {
      LINE_GLYPH_STATS.cacheHits++;
    } else {
      LINE_GLYPH_STATS.rows++;
      placements = isOnScreen
        ? this.placeRowGlyphsOnScreen(row, line, text, viewport, groundOffset)
        : this.placeRowGlyphs(line, text, zoom, scales);
      entry!.key = key;
      entry!.placements = placements;
    }
    const getChordOnGlobe = (layout: LineGlyphs) =>
      this.getChordOnGlobe(row, line, viewport, layout, zoom, groundOffset);
    const isGlobe = isGlobeViewport(viewport);
    let vertical: ReturnType<NonNullable<RowGlyphPlacements['getVertical']>> | null = null;
    if (placements.getVertical) {
      const isSteep = isGlobe
        ? isPointingDown(getChordOnGlobe(placements.layout!))
        : shouldWriteVertically(placements.layout!, row.angle ?? 0, bearingStep, getGroundTilt(viewport));
      vertical = isSteep ? placements.getVertical() : null;
    }
    if (vertical) {
      const {layout} = vertical;
      const flipVertical =
        layout &&
        (isGlobe
          ? getChordOnGlobe(layout)[1] < 0
          : shouldFlipVertical(layout, row.angle ?? 0, bearingStep));
      return flipVertical ? vertical.turned : vertical.unturned;
    }
    if (!placements.unturned.path || !placements.turned) {
      return placements.unturned;
    }
    let flip: boolean;
    if (isGlobe) {
      flip = isPointingLeft(...getChordOnGlobe(placements.layout!));
    } else if (placements.count > 1) {
      flip = shouldFlip(placements.layout!, bearingStep);
    } else {
      // MapLibre turns a single glyph by its anchor's segment.
      flip = getUprightAngle(row.angle ?? 0, bearingStep, true) !== (row.angle ?? 0);
    }
    return flip ? placements.turned : placements.unturned;
  }

  /**
   * Whether the text of a label along a line is written down where the line is steep: one line, with
   * characters of one size and without images.
   */
  private canWriteDown(feature: FeatureLike, text: string): boolean {
    const sections = this.getLabelSections(feature);
    return (
      !text.includes('\n') &&
      !sections?.images &&
      !sections?.scales.some(scale => scale !== 1) &&
      canWriteVertically(decodeFontText(this.props.glyphs, text))
    );
  }

  /**
   * From the first glyph of a label to its last on the screen of a globe, x right and y down. The
   * label is placed unturned at `zoom`. For a single glyph, from its anchor to the end of its segment.
   * As in MapLibre GL JS, a label reads from the right to the left if this points to the left.
   */
  private getChordOnGlobe(
    row: LabelRow,
    line: RowLine,
    viewport: any,
    {glyphs}: LineGlyphs,
    zoom: number,
    groundOffset: [number, number] | null
  ): [number, number] {
    let common = this.getRowCommon(row, viewport);
    if (groundOffset) {
      common = getTranslatedAnchor(viewport, common, groundOffset, true);
    }
    const project = (x: number, y: number) =>
      projectAnchor(viewport.pixelProjectionMatrix, getGlobePlanePoint(common, [x, y], zoom));
    const last = glyphs.length - 3;
    let [start, end] = [project(glyphs[0], glyphs[1]), project(glyphs[last], glyphs[last + 1])];
    if (last === 0) {
      const {points, segment, t} = line;
      const [x, y] = [0, 1].map(k => points[2 * segment + 2 + k] - points[2 * segment + k]);
      const scale = (1 - t) * 2 ** (zoom - line.zoom);
      start = project(0, 0);
      end = project(x * scale, y * scale);
    }
    return [end.x - start.x, end.y - start.y];
  }

  /**
   * What the places of the glyphs of the label of `feature` along its line need of its text, with the
   * text at its size at `sizeZoom`.
   */
  private layOutLineText(feature: FeatureLike, label: string, sizeZoom: number): LineText {
    const symbolSize = this.getSymbolSize('text');
    const size = symbolSize.getDataSize(feature) * symbolSize.getScale(feature, sizeZoom);
    const letterSpacing = this.getLetterSpacing(feature, decodeFontText(this.props.glyphs, label));
    const spacing = letterSpacing * size;
    const measure = this.getCharacterMeasurer();
    const sections = this.getLabelSections(feature);
    const characters = Array.from(label);
    // The width and the index of each character of each line of the text.
    const lines: {index: number; width: number}[][] = [[]];
    characters.forEach((character, index) => {
      if (character === '\n') {
        lines.push([]);
      } else {
        const width = getSectionAdvance(sections, index, measure(character)) * size;
        lines[lines.length - 1].push({index, width});
      }
    });
    // Advance centres from the anchor, as MapLibre's shaping places them: `text-anchor` across the
    // widest line of the text, each line in its middle, the letter spacing after every character of
    // a line but the last.
    const lineWidths = lines.map(line =>
      line.reduce((sum, {width}) => sum + width, Math.max(0, line.length - 1) * spacing)
    );
    const width = lineWidths.reduce((widest, lineWidth) => Math.max(widest, lineWidth), 0);
    const [ax, ay] =
      ANCHOR_FRACTIONS[String(this.evaluateStyleProperty('text-anchor', feature))] ||
      ANCHOR_FRACTIONS.center;
    const offsets: number[] = [];
    lines.forEach((line, k) => {
      let x = -ax * width - lineWidths[k] / 2;
      for (const glyph of line) {
        offsets.push(x + glyph.width / 2);
        x += glyph.width + spacing;
      }
    });
    const [lineOffsetX, lineOffsetY] = this.getLabelPixelOffset(feature, size);
    const angle = Number(this.evaluateStyleProperty('text-rotate', feature)) || 0;
    const keepUpright =
      (this.evaluateStyleProperty('text-keep-upright') ??
        getStylePropertyDefault('text-keep-upright')) !== false;
    const hasUprightGlyphs = this.hasUprightGlyphs();
    // A line break has no place along the line.
    const indexes = lines.flat().map(({index}) => index);
    const getCenters = () => {
      const centers = getTurnCenters(label, sections, this.getLineHeight(), ay + 0.5);
      return indexes.map(index => centers[index] * size);
    };
    const text: LineText = {
      indexes,
      characterCount: characters.length,
      offsets,
      lineOffsetX,
      lineOffsetY,
      keepUpright,
      hasUprightGlyphs,
      turn: (angle * Math.PI) / 180,
      centers: angle ? getCenters() : null,
      middle: SHAPING_OFFSET * size,
      getVertical: null
    };
    const layOutVertical = (): LineText => {
      const {length, glyphs} = getVerticalLine(label, measure, letterSpacing, this.getTextCodec());
      const start = -(ax + 0.5) * length;
      return {
        ...text,
        centers: text.centers || getCenters(),
        offsets: glyphs.map(({offset}) => (start + offset) * size),
        down: glyphs.map(({shift, isUpright}) => ({shift: shift * size, isUpright}))
      };
    };
    const isWrittenDown = keepUpright && !hasUprightGlyphs && this.canWriteDown(feature, label);
    return {...text, getVertical: isWrittenDown ? once(layOutVertical) : null};
  }

  /**
   * The glyphs of a row placed along its `line` at `zoom` (see `getLineGlyphs`): unturned, and turned to
   * read the other way when `text-keep-upright` may turn the label (null otherwise). As in MapLibre GL
   * JS, it also lets Chinese, Japanese and Korean text be written down along a steep line.
   */
  private placeRowGlyphs(
    line: RowLine,
    text: LineText,
    zoom: number,
    scales: GroundScales | null
  ): RowGlyphPlacements {
    const count = text.offsets.length;
    const options = {...text, scale: 2 ** (zoom - line.zoom)};
    const layout = placeLineGlyphs(line, {...options, flip: false});
    if (!layout) {
      const unturned = {glyphs: getRowGlyphs(text, null, null), path: null};
      return {count, layout: null, unturned, turned: null, getVertical: null};
    }
    // MapLibre's collision circles follow the unturned placement, whichever way the label reads.
    // A label that must turn but does not fit turned is not drawn, yet still takes the room of its
    // unturned circles: MapLibre places it by those, and hides its glyphs only when drawing.
    const toRow = (placed: LineGlyphs | null, drawn = text): RowLineGlyphs => ({
      glyphs: getRowGlyphs(drawn, placed && placed.glyphs, scales),
      path: layout.path
    });
    const {getVertical} = text;
    const placeVertical = () => {
      const vertical = getVertical!();
      const place = (flip: boolean) =>
        placeLineGlyphs(line, {...options, offsets: vertical.offsets, flip});
      const unflipped = place(false);
      return {
        layout: unflipped,
        unturned: toRow(unflipped, vertical),
        // As in MapLibre, a label that does not fit unflipped is not flipped.
        turned: toRow(unflipped && place(true), vertical)
      };
    };
    return {
      count,
      layout,
      unturned: toRow(layout),
      turned: text.keepUpright ? toRow(placeLineGlyphs(line, {...options, flip: true})) : null,
      getVertical: getVertical && once(placeVertical)
    };
  }

  /**
   * The scales of the glyphs of `row` on a map or a globe, for text that `text-rotate` turns or
   * `text-translate` moves.
   *
   * The shaders take the depth and the latitude of the label where they draw it. They change the
   * distances along the line by `1 / getLinePerspective`, and a glyph by `getPlanePerspective`. On a
   * globe, a glyph has its size at its own latitude. In MapLibre GL JS, the distances along the line are
   * those of the label before `text-translate` moves it.
   */
  private getGroundScales(
    row: LabelRow,
    viewport: any,
    groundOffset: [number, number] | null
  ): GroundScales {
    const isGlobe = isGlobeViewport(viewport);
    const common = this.getLineCommon(row, viewport);
    const drawn = groundOffset
      ? getTranslatedAnchor(viewport, common, groundOffset, isGlobe)
      : common;
    const shift = this.getRowZoomShift(row, viewport, drawn);
    let zoom = 0;
    let sine = 0;
    let radiansPerPixel = 0;
    if (isGlobe) {
      zoom = Math.log2(viewport.scale) + shift;
      sine = getLatitudeSine(drawn[2], Math.hypot(drawn[0], drawn[1], drawn[2]));
      radiansPerPixel = (2 * Math.PI) / (512 * 2 ** zoom);
    }
    const places = groundOffset ? 2 ** (shift - this.getRowZoomShift(row, viewport, common)) : 1;
    const depths = this.getRowDepths(row, viewport, drawn);
    const glyph =
      getLinePerspective(...depths) * (this.hasConstantSize() ? 1 : getPlanePerspective(...depths));
    const steps = [Math.log2(places), Math.log2(glyph), zoom, sine].map(value =>
      Math.round(value * LINE_GLYPH_ZOOM_STEPS)
    );
    return {
      places,
      getGlyph: south => {
        const north = -south * radiansPerPixel;
        return glyph * (Math.cosh(north) + sine * Math.sinh(north));
      },
      key: steps.join()
    };
  }

  /**
   * `row`'s glyphs on its line as `viewport` draws it, from the anchor, for text that faces the viewer.
   * The shader changes their places with the size of the text (see `SYMBOL_LINE_SCALE`). The label
   * already reads the right way round.
   */
  private placeRowGlyphsOnScreen(
    row: LabelRow,
    line: RowLine,
    text: LineText,
    viewport: any,
    groundOffset: [number, number] | null
  ): RowGlyphPlacements {
    const isGlobe = isGlobeViewport(viewport);
    const isBeyondHorizon = isGlobe ? this.getHorizonTest(viewport) : null;
    const matrix = viewport.pixelProjectionMatrix as number[];
    const common = this.getLineCommon(row, viewport);
    const anchor = projectAnchor(
      matrix,
      groundOffset ? getTranslatedAnchor(viewport, common, groundOffset, isGlobe) : common
    );
    const [cx, cy, cz = 0] = anchor.common!;
    // As in MapLibre GL JS, the distances along the line change with the depth of the label before
    // `text-translate` moves it, and the size of the text with the depth of its place.
    const textScale = getLinePerspective(...this.getRowDepths(row, viewport, common));
    const glyphScale = this.hasConstantSize()
      ? 1
      : getScreenPerspective(...this.getRowDepths(row, viewport, anchor.common!));
    const unitsPerPixel = 2 ** -line.zoom;
    const project = (x: number, y: number) => {
      const [px, py, pz] = isGlobe
        ? getGlobePlanePoint([cx, cy, cz], [x, y], line.zoom)
        : [cx + x * unitsPerPixel, cy - y * unitsPerPixel, cz];
      const point = projectAnchor(matrix, [px, py, pz]);
      return {
        x: point.x - anchor.x,
        y: point.y - anchor.y,
        depth: point.depth,
        occluded: Boolean(isBeyondHorizon?.(px, py, pz))
      };
    };
    const placed = placeLineGlyphsOnScreen(line, {...text, textScale}, project);
    // The shaders multiply the places by the size of the glyphs.
    const scales = {places: 1 / glyphScale, getGlyph: () => 1};
    // Collisions only need the path. They look at many labels that are not visible.
    let glyphs: Float32Array | null = null;
    const unturned = {
      path: placed && placed.path,
      get glyphs() {
        if (!glyphs) {
          let [drawnText, drawn] = [text, placed];
          if (placed && text.getVertical && isPointingDown(placed.direction)) {
            drawnText = text.getVertical();
            const options = {...drawnText, textScale, isVertical: true};
            drawn = placeLineGlyphsOnScreen(line, options, project);
          }
          glyphs = getRowGlyphs(drawnText, drawn && drawn.getGlyphs(), scales);
        }
        return glyphs;
      }
    };
    return {count: text.offsets.length, layout: null, unturned, turned: null, getVertical: null};
  }

  /**
   * Whether symbols have their own size at every depth. MapLibre GL JS draws the symbols of a style
   * layer that sets `icon-offset` so.
   */
  private hasConstantSize(): boolean {
    return Boolean(this.getStyleProperty('icon-offset'));
  }

  /**
   * The extension and props that draw the text or the icons at their size and in their paint at the
   * zoom of the view (see `getSymbolSize` and `getSymbolPaint`) and, for symbols sized in pixels, at
   * the depth of their anchor (see `hasConstantSize`).
   */
  getSymbolSizeProps(part: 'text' | 'icon'): {
    extensions: SymbolPerspectiveExtension[];
    props: SymbolPerspectiveExtensionProps<LabelRow>;
  } {
    const {damped, constant, none} = SYMBOL_PERSPECTIVE_EXTENSIONS;
    const symbolSize = this.getSymbolSize(part);
    return {
      extensions: [
        this.props.labelSizeUnits !== 'pixels'
          ? none
          : this.hasConstantSize()
            ? constant
            : damped
      ],
      props: {
        symbolSize,
        getSizeRange: symbolSize.hasFeatureRanges
          ? (this.getSubLayerAccessor((feature: FeatureLike) => symbolSize.getRange(feature)) as any)
          : [1, 1],
        symbolPaint: this.getSymbolPaint(part)
      }
    };
  }

  /**
   * The paint of the text or of the icons that depends on the zoom only, which the shaders take at
   * the zoom of the view. Null when no paint does. The object stays the same at each zoom, so that a
   * new zoom does not update the sublayers.
   */
  getSymbolPaint(part: 'text' | 'icon'): SymbolPaint | null {
    const properties = SYMBOL_PAINT_NAMES.map(name => {
      const property = this.getStyleProperty(`${part}-${name}`);
      const isInData =
        !property || this.getPaintDataValue(`${part}-${name}`, property) === undefined;
      return isInData ? null : property;
    });
    if (!properties.some(Boolean)) {
      return null;
    }
    let symbolPaint = this.state?.symbolPaints?.[part];
    if (!symbolPaint || !isSameList(symbolPaint.properties, properties)) {
      symbolPaint = new SymbolPaint(properties);
      if (this.state) {
        this.state.symbolPaints = {...this.state.symbolPaints, [part]: symbolPaint};
      }
    }
    return symbolPaint;
  }

  /**
   * The extensions that turn billboards to their lines in screen space. Globe labels that face the
   * viewer, such icons and viewport-pitched road text use the direction the view draws the line at
   * every frame. With `isRotated`, for icons with `icon-rotate`, the shader projects the line's
   * direction and keeps the turn of the icon against it (the layer's `getLineRotation`). Text keeps
   * its `text-offset` on its side of the line as it turns around. Where each glyph has its own place on
   * the screen, only the box behind the label turns.
   */
  getLineAngleExtensions(
    turnsWithLine: boolean,
    keepUpright: 'text-keep-upright' | 'icon-keep-upright',
    isRotated = false
  ): GlobeLineAngleExtension[] {
    const isText = keepUpright === 'text-keep-upright';
    const isGlobe = isGlobeViewport(this.context?.viewport);
    const drawing = isText ? this.getLineTextDrawing() : null;
    const isBillboard =
      isGlobe || !isText
        ? this.props.billboard
        : drawing === 'screen' || this.shouldUseMercatorLineBillboard();
    if (!turnsWithLine || !isBillboard || drawing === 'map' || drawing === 'globe') {
      return [];
    }
    const isUpright =
      (this.evaluateStyleProperty(keepUpright) ?? getStylePropertyDefault(keepUpright)) === true;
    const {free, upright, uprightText, box, uprightBox, rotated, rotatedUpright} = isGlobe
      ? GLOBE_LINE_ANGLE_EXTENSIONS
      : MAP_LINE_ANGLE_EXTENSIONS;
    if (isRotated) {
      return [isUpright ? rotatedUpright : rotated];
    }
    if (drawing === 'screen') {
      return [isUpright ? uprightBox : box];
    }
    if (!isUpright) {
      return [free];
    }
    return [isText ? uprightText : upright];
  }

  /**
   * Icon layer props that turn icons, and the angle each row's icon is turned by, counter-clockwise
   * in degrees as deck.gl takes it (null when no icon turns). Icons along lines whose rotation is
   * aligned to the map (`icon-rotation-alignment: map`, or `auto`) are turned to the line's
   * direction, upright when `icon-keep-upright` is set (default false) as for text. Every icon then
   * adds `icon-rotate`, clockwise. `drawing` tells how the icons are aligned (see
   * `getSymbolDrawing`): with `map` pitch alignment they lie on the ground. Icons along lines that
   * face the viewer, and those kept upright on a globe, are billboards turned on screen instead.
   */
  getIconAngleProps(): {
    props: {billboard?: boolean};
    getAngle: ((row: LabelRow) => number) | null;
    /** The part of the angle that `icon-rotate` gives, or null without `icon-rotate`. */
    getRotation: ((row: LabelRow) => number) | null;
    extensions: (GlobeLineAngleExtension | SymbolAlignmentExtension)[];
    drawing: SymbolDrawing;
  } {
    const placement = this.getSymbolPlacement();
    const alignment = this.getAlignment('icon');
    const isMapAligned = alignment.rotation === 'map';
    const turnsWithLine = isLinePlacement(placement) && isMapAligned;
    const iconRotate = this.getStyleProperty('icon-rotate');
    const geographic = isGlobeViewport(this.context?.viewport);
    const keepUpright =
      (this.evaluateStyleProperty('icon-keep-upright') ??
        getStylePropertyDefault('icon-keep-upright')) === true;
    let drawing: SymbolDrawing = isMapAligned && !geographic ? 'map-plane' : 'billboard';
    let extensions: (GlobeLineAngleExtension | SymbolAlignmentExtension)[] = [];
    if (this.props.billboard) {
      drawing = getSymbolDrawing(alignment, this.context?.viewport, this.hasSymbolHeight());
    }
    if (typeof drawing === 'object') {
      if (turnsWithLine && (drawing.pitch === 'viewport' || keepUpright)) {
        drawing = 'billboard';
        extensions = this.getLineAngleExtensions(true, 'icon-keep-upright', Boolean(iconRotate));
      } else {
        extensions = [SYMBOL_ALIGNMENT_EXTENSIONS[drawing.rotation][drawing.pitch]];
      }
    }
    const props = drawing === 'map-plane' ? {billboard: false} : {};
    if (!turnsWithLine && !iconRotate) {
      return {props, getAngle: null, getRotation: null, extensions, drawing};
    }
    const bearingStep = this.getBearingStep();
    if (turnsWithLine) {
      this.state.bearingStep = bearingStep;
    }
    const viewport = this.context?.viewport;
    const getRowAngle = isProjectedViewport(viewport)
      ? (row: LabelRow) => getProjectedPlaneAngle(viewport, row.position, row.angle ?? 0)
      : (row: LabelRow) => row.angle ?? 0;
    const getLineAngle = (row: LabelRow) =>
      turnsWithLine ? getUprightAngle(getRowAngle(row), bearingStep, keepUpright) : 0;
    const getRotate = (row: LabelRow) =>
      iconRotate
        ? Number(
            this.evaluateStyleProperty('icon-rotate', (row as any).__source?.object ?? row) ?? 0
          )
        : 0;
    // `icon-rotate` is clockwise; deck.gl angles are counter-clockwise.
    return {
      props,
      getAngle: (row: LabelRow) => getLineAngle(row) - getRotate(row),
      getRotation: iconRotate ? (row: LabelRow) => -getRotate(row) : null,
      extensions,
      drawing
    };
  }

  /**
   * The angle `text-rotate` turns each row's text by, counter-clockwise in degrees as deck.gl
   * takes it, or null when the layer does not set it. Text that follows a line is not turned so:
   * MapLibre turns each of its glyphs about its own center (see `getRowGlyphs`).
   */
  getTextRotateAngle(): ((row: LabelRow) => number) | null {
    if (!this.getStyleProperty('text-rotate') || this.getLineTextDrawing()) {
      return null;
    }
    // `text-rotate` is clockwise; deck.gl angles are counter-clockwise.
    return (row: LabelRow) =>
      -(
        Number(
          this.evaluateStyleProperty('text-rotate', (row as any).__source?.object ?? row) ?? 0
        ) || 0
      );
  }

  /**
   * Forgets a font load in flight, so that its completion does not update a finalized layer, and
   * releases the shared sprite textures.
   */
  finalizeState(context: LayerContext): void {
    super.finalizeState(context);
    if (this.state) {
      this.state.loadingFont = undefined;
      this.state.iconTextures?.releaseAll();
      this.props.glyphs?.release(this.state);
      if (this.state.placementHandle) {
        this.state.placement?.unregister(this.state.placementHandle);
      }
      releaseSharedLabelPlacement(this.state.sharedPlacementKey);
      this.state.sharedPlacementKey = null;
      this.state.sharedPlacement = null;
    }
  }

  /**
   * Recomputes label anchor rows when the source tile data, or an input the anchors depend on,
   * changes.
   */
  updateState({oldProps, changeFlags}: UpdateParameters<this>): void {
    this.writingModes = null;
    this.textVariants = new WeakMap();
    if (oldProps?.glyphs && oldProps.glyphs !== this.props.glyphs) {
      oldProps.glyphs.release(this.state);
    }
    const {data, tiles} = this.props;
    if (!data && !tiles) {
      return;
    }
    const orderBearing = this.getOrderBearing();
    if (orderBearing !== this.state.orderBearing) {
      this.state.orderBearing = orderBearing;
      this.renderAfterUpdate(this.isOrderedByViewportY());
    }
    const geographic = isGeographicViewport(this.context?.viewport);
    const textTrigger = this.getLabelUpdateTriggers().getText;
    if (textTrigger !== this.state.labelText?.key[0]) {
      // Labels along lines are placed by their text's length, so they must not read text cached
      // for the previous trigger.
      this.setState({labelText: undefined});
    }
    if (tiles) {
      this.updateTileRows(tiles, geographic);
    } else if (data) {
      this.updateDataRows(data, geographic, Boolean(changeFlags.dataChanged));
    }
    const haloStyle = this.getStyleUpdateTrigger(...HALO_PROPERTIES, 'text-size');
    // The halos are in the units of the font atlas.
    const {fontSize, radius} = this.getFontSettings();
    const drawnRows = this.state.labelData && this.getRows();
    const haloKey: [LabelRow[] | undefined, string] = [
      drawnRows,
      `${haloStyle}|${fontSize}|${radius}`
    ];
    if (haloKey[0] !== this.state.haloKey?.[0] || haloKey[1] !== this.state.haloKey?.[1]) {
      this.setState({halos: this.getLabelHalos(drawnRows || []), haloKey});
    }
    if (this.isTurnedWithLines()) {
      // The bearing the labels are turned for, so that `shouldUpdateState` updates the layer only
      // when it crosses a step, whichever of the text and icons turn.
      const bearingStep = this.getBearingStep();
      this.renderAfterUpdate(bearingStep !== this.state.bearingStep);
      this.state.bearingStep = bearingStep;
    }
    // deck.gl re-evaluates every label's text when the rows or the text trigger change; each
    // evaluation starts a new text cache with a fresh wrap budget.
    // The font, which a data-driven `text-font` takes from the first row: the rows of another
    // first tile can change it, and with it the text's wrapping.
    const font = this.getFontKey();
    const key: [string, LabelRow[] | undefined, string] = [textTrigger, this.state.labelData, font];
    const [lastTrigger, lastRows, lastFont] = this.state.labelText?.key || [];
    if (key[0] !== lastTrigger || key[1] !== lastRows || key[2] !== lastFont) {
      // A `tiles` layer wraps each tile's labels with a tile's budget. Its rows change whenever a
      // tile is added or removed; the text of features already wrapped is kept.
      const tileCount = tiles ? Math.max(tiles.length, 1) : 1;
      const labels =
        tiles && key[0] === lastTrigger && key[2] === lastFont && this.state.labelText
          ? this.state.labelText.labels
          : new WeakMap();
      const sections =
        labels === this.state.labelText?.labels ? this.state.labelText.sections : new WeakMap();
      this.setState({
        labelText: {
          key,
          budget: {steps: TILE_WRAP_BUDGET_STEPS * tileCount},
          labels,
          sections
        }
      });
    }
    const {styleLayer} = this.props;
    const {cameraFilter} = this.state;
    // A filter that reads the camera is read again, because an edit in place can change it. The other
    // filters are read once for each style layer: a large filter has a cost here.
    if (!cameraFilter || cameraFilter.evaluator || cameraFilter.styleLayer !== styleLayer) {
      this.state.cameraFilter = {styleLayer, evaluator: getCameraFilter(styleLayer?.filter)};
    }
    this.updatePlacement();
  }

  /**
   * Draws the sublayers again after this update. deck.gl asks `shouldUpdateState` a second time
   * after `updateState`, when a bearing step that caused the update is no longer a change.
   */
  private renderAfterUpdate(isChanged: boolean): void {
    if (isChanged && this.internalState?.subLayers) {
      this.setNeedsUpdate();
    }
  }

  /** The rows of a layer of one tile's `data`. */
  updateDataRows(
    data: NonNullable<MVTLabelLayerProps['data']>,
    geographic: boolean,
    dataChanged: boolean
  ): void {
    const anchorKey = this.getAnchorKey(geographic);
    const glyphKey = this.getGlyphKey();
    // Rows placed while the glyph store refused font stacks are placed again once it may not.
    const {refusedGeneration} = this.state;
    const anchorsChanged =
      dataChanged ||
      anchorKey !== this.state.anchorKey ||
      (refusedGeneration !== undefined && refusedGeneration !== this.props.glyphs?.generation);
    if (anchorsChanged || glyphKey !== this.state.glyphKey) {
      const features = Array.isArray(data) ? data : data.features || [];
      const fontStacks = new Set<string>();
      const refused = new Set<string>();
      const ready = this.hasLabelGlyphs(features, fontStacks, refused);
      this.state.refusedGeneration = refused.size ? this.props.glyphs?.generation : undefined;
      this.retainGlyphs(fontStacks, refused.size > 0);
      if (!ready) {
        // Placed once the glyphs have loaded, when the layer updates again. Rows kept meanwhile
        // would draw the new text without its glyphs.
        this.setState({labelData: [], anchorKey: undefined, glyphKey: undefined});
        return;
      }
      // Rows are placed again when a font stack is refused, to leave its labels out, and when
      // they were placed while one was: the new text may be in font stacks the store retains.
      if (anchorsChanged || refused.size || refusedGeneration !== undefined) {
        const labelData = this.getLabelData(
          this.removeRefusedLabels(features, refused),
          geographic
        );
        this.setState({labelData, anchorKey, glyphKey});
      } else {
        this.setState({glyphKey});
      }
    }
  }

  /**
   * The rows of a `tiles` layer: each tile's anchors, placed as in a layer of the tile alone and
   * kept while its features and anchor inputs do not change, in longitude/latitude, combined by
   * `combineTileRows`. Anchors outside the tile, in its buffer, are left out, as in MapLibre GL JS:
   * the tile that they lie in labels them.
   */
  updateTileRows(tiles: LabelTile[], geographic: boolean): void {
    const previous = this.state.tileRows || new Map<string, TileRows>();
    const newRowArea = this.shouldUpdateRowArea();
    let changed = tiles !== this.state.rowTiles || newRowArea;
    const next = new Map<string, TileRows>();
    // The font stacks of tiles that wait for their glyphs.
    const waiting = new Set<string>();
    // Whether the glyph store refused a font stack of a tile (see `TileRows.refusedGeneration`).
    let refusedAny = false;
    const generation = this.props.glyphs?.generation;
    const placement = this.getSymbolPlacement();
    const atlas =
      this.props.spriteAtlases?.length === 1 &&
      this.getStyleProperty('icon-image') &&
      ((isLinePlacement(placement) && !this.getStyleProperty('text-field')) ||
        (placement === 'point' &&
          !this.getStyleProperty('text-variable-anchor') &&
          !this.getStyleProperty('text-variable-anchor-offset') &&
          this.getIconTextFit() === 'none'))
        ? this.props.spriteAtlases[0]
        : undefined;
    // A text-only line has no sprite atlas. Its anchors depend on the measured
    // font advances. Keep view-dependent glyph turns and collision slots live.
    const viewport = this.context?.viewport;
    const textLine =
      isLinePlacement(placement) &&
      !this.getStyleProperty('icon-image') &&
      Boolean(this.getStyleProperty('text-field')) &&
      !this.getStyleProperty('text-font')?.isFeatureDependent &&
      this.props.styleLayer?.layout?.['text-field']?.[0] !== 'format' &&
      !isGlobeViewport(viewport) &&
      !isGeographicFirstPersonViewport(viewport);
    const revision = textLine ? this.getLineGlyphWidthsRevision()() : 0;
    // A feature array can outlive the glyph stack that supplied its line advances.
    // Compare the version by identity. Serializing it into the anchor key loses that identity.
    const metricVersion = textLine && this.props.glyphs
      ? // The advances of a data-driven font, or of formatted text, come from several font stacks.
        this.getStyleProperty('text-font')?.isFeatureDependent || this.hasFormattedText()
        ? getGlyphMetricVersion(this.props.glyphs)
        : getGlyphMetricVersion(this.props.glyphs, this.getFontStack())
      : undefined;
    const tileRows = tiles.map(tile => {
      const {x, y, z} = tile.index;
      const tileKey = getTileKey(x, y, z);
      this.placingTile = tile;
      try {
        const inputs = this.getAnchorKey(geographic);
        const anchorKey = textLine ? JSON.stringify([inputs, revision]) : inputs;
        const glyphKey = this.getGlyphKey();
        const cached = previous.get(tileKey);
        if (
          cached &&
          cached.features === tile.features &&
          cached.labelBlock?.atlas === atlas &&
          cached.labelBlock?.metricVersion === metricVersion &&
          (!cached.labelBlock || cached.glyphKey === glyphKey) &&
          cached.anchorKey === anchorKey &&
          cached.tile === tile.tile &&
          // Rows placed while the store refused font stacks are placed again once it may not.
          (cached.refusedGeneration === undefined || cached.refusedGeneration === generation)
        ) {
          refusedAny ||= cached.refusedGeneration !== undefined;
          if (cached.glyphKey === glyphKey && !cached.hidden) {
            next.set(tileKey, cached);
            return cached.rows;
          }
          // The same anchors, with text or a font whose glyphs may not have loaded. The rows are
          // kept, but the tile draws none until they have: they would draw the new text without
          // its glyphs. The layer updates again once they have loaded. Rows that were hidden so
          // are drawn again when their own text returns, if the store still has its glyphs.
          changed = true;
          const fontStacks = new Set<string>();
          const refused = new Set<string>();
          if (!this.hasLabelGlyphs(tile.features, fontStacks, refused)) {
            fontStacks.forEach(fontStack => waiting.add(fontStack));
            next.set(tileKey, cached.hidden ? cached : {...cached, hidden: true});
            return [];
          }
          // Unless a font stack is refused, or was when the rows were placed: they are placed again,
          // to leave out the labels of a refused font stack, and to place those of the others.
          if (!refused.size && cached.refusedGeneration === undefined) {
            const entry = {
              ...cached,
              glyphKey,
              fontStacks,
              refusedGeneration: undefined,
              hidden: false
            };
            next.set(tileKey, entry);
            return entry.rows;
          }
        }
        changed = true;
        const fontStacks = new Set<string>();
        const refused = new Set<string>();
        if (!this.hasLabelGlyphs(tile.features, fontStacks, refused)) {
          fontStacks.forEach(fontStack => waiting.add(fontStack));
          // Placed once the glyphs have loaded, when the layer updates again; until then the tile
          // keeps the rows it had, if any. It draws them only while their text is the same: rows
          // kept across a change of text or font would draw the new text without its glyphs. Hidden
          // rows stay hidden: the store can have dropped their glyphs.
          if (cached) {
            const hidden =
              cached.hidden ||
              cached.glyphKey !== glyphKey ||
              cached.labelBlock?.metricVersion !== metricVersion;
            next.set(tileKey, cached.hidden === hidden ? cached : {...cached, hidden});
            return hidden ? [] : cached.rows;
          }
          return [];
        }
        // A refused font can omit features and change the source indices.
        const eligible = (atlas || textLine) && !refused.size;
        const key = eligible ? JSON.stringify([tileKey, anchorKey, glyphKey]) : '';
        const styles = eligible ? labelBlocks.get(tile.features) : undefined;
        const previousBlocks = styles?.get(this.id);
        // A style ID can change on each style replacement. Refresh its position on hits too.
        if (styles && previousBlocks) {
          styles.delete(this.id);
          styles.set(this.id, previousBlocks);
        }
        const blocks = previousBlocks?.[0]?.metricVersion === metricVersion
          ? previousBlocks || []
          : [];
        const hit = blocks.findIndex(block => block.key === key && block.atlas === atlas);
        let labelBlock: LabelBlock | undefined = blocks[hit];
        if (hit > 0) {
          blocks.splice(hit, 1);
          blocks.unshift(labelBlock);
        }
        let rows = labelBlock
          ? labelBlock.anchors.map(({row, index}) =>
              this.getSubLayerRow({...row}, tile.features[index], index)
            )
          : this.getLabelData(this.removeRefusedLabels(tile.features, refused), geographic);
        if (!labelBlock && !geographic) {
          const scale = 2 ** z;
          rows = rows
            .filter(row => isInsideBounds(row.position, TILE_SQUARE))
            .map(row => {
              const world = [(x + row.position[0]) / scale, (y + row.position[1]) / scale];
              return {...row, position: worldToLngLat(world), world};
            });
        } else if (!labelBlock) {
          const bounds = this.getTileBounds(geographic);
          rows = rows.filter(row => !bounds || isAnchorInTile(row.position, bounds, geographic));
        }
        if (eligible && !labelBlock) {
          const anchors = rows.map(({__source, ...row}) => ({row, index: __source!.index}));
          labelBlock = {key, atlas, anchors, metricVersion};
          const cache = styles || new Map<string, LabelBlock[]>();
          const limit = textLine ? MAX_LINE_TEXT_PLACEMENTS : MAX_PLACEMENTS_PER_STYLE;
          cache.set(this.id, [labelBlock, ...blocks.slice(0, limit - 1)]);
          if (cache.size > MAX_LABEL_STYLES_PER_TILE) {
            const oldest = cache.keys().next();
            if (!oldest.done) cache.delete(oldest.value);
          }
          if (!styles) {
            labelBlocks.set(tile.features, cache);
          }
        }
        // Only reuse the previous rows of this resident tile, never another tile's block rows.
        if (
          cached && cached.placement === placement && cached.features === tile.features && cached.tile === tile.tile &&
          cached.glyphKey === glyphKey && cached.labelBlock?.metricVersion === metricVersion &&
          cached.labelBlock?.atlas === atlas && cached.refusedGeneration === undefined &&
          !refused.size && areTileRowsEqual(cached.rows, rows)
        ) {
          rows = cached.rows;
        }
        if (labelBlock && (textLine || placement === 'point')) {
          for (let i = 0; i < rows.length; i++) {
            bindLabelAnchor(rows[i], labelBlock.anchors[i]);
          }
        }
        if (tile.tile) {
          for (const row of rows) {
            (row as any).__tile = tile.tile;
          }
        }
        const entry = {
          labelBlock,
          features: tile.features,
          anchorKey,
          placement,
          glyphKey,
          tile: tile.tile,
          rows,
          fontStacks,
          refusedGeneration: refused.size ? generation : undefined
        };
        refusedAny ||= refused.size > 0;
        next.set(tileKey, entry);
        return rows;
      } finally {
        this.placingTile = null;
      }
    });
    // The anchors of tiles no longer drawn are kept, most recently drawn first, up to as many as
    // are drawn: a tile hidden and shown again, as at the view's edge while it moves, keeps its
    // rows, and the values the sublayers computed for them.
    let hidden = 0;
    for (const [tileKey, entry] of previous) {
      if (hidden >= tiles.length) {
        break;
      }
      if (!next.has(tileKey)) {
        next.set(tileKey, entry);
        hidden++;
      }
    }
    // The layer retains the font stacks of the rows it keeps and of the tiles that wait.
    for (const entry of next.values()) {
      entry.fontStacks.forEach(fontStack => waiting.add(fontStack));
    }
    this.retainGlyphs(waiting, refusedAny);
    if (changed) {
      let combined = combineTileRows(tiles, tileRows);
      const fontRow = combined[0];
      // Rows far outside the view do no attribute or layout work (see `LABEL_ROW_MARGIN`).
      // A tile change keeps the area while it holds the view (see `shouldUpdateRowArea`), so that the
      // rows of the other tiles stay the same.
      const rowArea =
        geographic || !this.hasLabelsNearAnchors()
          ? null
        : newRowArea || this.state.rowArea === undefined
          ? this.getNextRowArea()
          : this.state.rowArea;
      if (rowArea) {
        combined = combined.filter(row => {
          const [x, y] = (row as {world?: number[]}).world ?? lngLatToWorld(row.position);
          return x >= rowArea[0] && x <= rowArea[2] && y >= rowArea[1] && y <= rowArea[3];
        });
      }
      // A tile shown or hidden without rows of this layer leaves the rows as they are: the same
      // array keeps the sublayers' data, which deck.gl would otherwise update for every row.
      const previousRows = this.state.labelData;
      const labelData = isSameList(previousRows, combined) ? previousRows! : combined;
      this.setState({
        labelData,
        tileRows: next,
        rowTiles: tiles,
        rowArea,
        fontRow,
        anchorKey: undefined
      });
    }
  }

  /**
   * Gives back the font stacks the layer retains in its glyph store other than `fontStacks`, those
   * of the rows it keeps and of the tiles that wait for glyphs (see `GlyphStore.retain`).
   */
  retainGlyphs(fontStacks: ReadonlySet<string>, refused: boolean): void {
    const {glyphs} = this.props;
    if (!glyphs) {
      return;
    }
    // When the store refused font stacks, the layer updates again once stacks are given back, by
    // this layer or another, to place the rows of their labels again. Only then: an idle layer
    // does not update.
    const state = this.state;
    glyphs.onRetainedFreed(
      state,
      refused
        ? () => {
            Promise.resolve().then(() => {
              if (this.state === state && this.props.glyphs === glyphs) {
                this.setNeedsUpdate();
              }
            });
          }
        : null
    );
    glyphs.retainOnly(state, fontStacks);
  }

  /**
   * Renders the optional debug geometry and the text labels.
   */

  // --- Placement (see `LabelPlacement`) ---

  /** The placement this layer's labels take part in: its prop's, or its deck's shared one. */
  getLabelPlacement(): LabelPlacement {
    if (this.props.labelPlacement) {
      releaseSharedLabelPlacement(this.state.sharedPlacementKey);
      this.state.sharedPlacementKey = null;
      this.state.sharedPlacement = null;
      return this.props.labelPlacement;
    }
    // Label layers made without a placement, as by `getBasemapLayers` alone, place together.
    if (!this.state.sharedPlacementKey) {
      const key = getSharedLabelPlacementKey(this);
      this.state.sharedPlacementKey = key;
      this.state.sharedPlacement = acquireSharedLabelPlacement(key);
    }
    return this.state.sharedPlacement!;
  }

  /** Registers with the placement, for the current rows. */
  updatePlacement(): void {
    const placement = this.getLabelPlacement();
    let handle = this.state.placementHandle;
    if (!handle) {
      handle = {
        layer: this,
        getPlacementOrder: () => handle!.layer.getPlacementOrder(),
        getPlacementRevision: () => handle!.layer.getPlacementRevision(),
        getPlacementSlotRevision: () => handle!.layer.getPlacementSlotRevision(),
        getPlacementSlotCount: () => handle!.layer.getPlacementSlotCount(),
        isDrawnIn: viewport => handle!.layer.isDrawnIn(viewport),
        getPlacementSymbols: (viewport, base, out, ground) =>
          handle!.layer.getPlacementSymbols(viewport, base, out, ground),
        setNeedsRedraw: () => handle!.layer.setNeedsRedraw(),
        getPlacementRoot: () => handle!.layer.getPlacementRoot()
      };
      this.state.placementHandle = handle;
    }
    handle.layer = this;
    if (this.state.placement && this.state.placement !== placement) {
      this.state.placement.unregister(handle);
    }
    this.state.placement = placement;
    this.state.placementSlotBase = placement.register(handle);
    this.state.placementRevision = (this.state.placementRevision || 0) + 1;
    // Each row's slot follows from the slot base and its place in `labelData` (see
    // `getPlacementSlotAccessor`); the base is the placement's to follow.
    const rows = this.state.labelData || [];
    if (!this.state.placementSlotRows || !isSameList(this.state.placementSlotRows, rows)) {
      this.state.placementSlotRows = rows;
      this.state.placementSlotRevision = (this.state.placementSlotRevision || 0) + 1;
    }
  }

  /** Sublayer props that draw a part (0: text, 1: icons) where placement placed it. */
  getPlacementProps(part: 0 | 1): Record<string, unknown> {
    return {
      labelPlacement: this.state.placement || null,
      placementPart: part,
      getPlacementSlot: this.getPlacementSlotAccessor(),
      // A copy of the world can draw a symbol to the west of longitude -180 (see
      // `worldCopyModule`).
      wrapLongitude: false
    };
  }

  /**
   * The style offset and anchor for the text or icon. The offset is independent of feature data. If it
   * depends on the zoom, `fillTranslateAtZoom` gives it at the zoom of each frame. The anchor is that of
   * the stepped zoom. A missing offset returns `null`.
   */
  getSymbolTranslate(
    part: 'text' | 'icon'
  ): (FillTranslateExtensionProps & {fillTranslateAnchor: FillTranslateAnchor}) | null {
    const property = this.getStyleProperty(`${part}-translate`);
    if (!property) {
      return null;
    }
    const anchorName = `${part}-translate-anchor`;
    const anchor = this.evaluateStyleProperty(anchorName);
    return {
      ...getFillTranslateProps(property),
      fillTranslateAnchor: (anchor ?? getStylePropertyDefault(anchorName)) === 'viewport' ? 'viewport' : 'map'
    };
  }

  /**
   * How far `getSymbolTranslate` moves a part on the ground in `viewport`, in pixels x east and y
   * south, or null.
   */
  private getGroundOffset(part: 'text' | 'icon', viewport: any): [number, number] | null {
    const translate = this.getSymbolTranslate(part);
    if (!translate) {
      return null;
    }
    const pixels = getFillTranslateAtZoom(translate, getStyleZoom(viewport));
    const offset = getFillTranslateOffset(pixels, translate.fillTranslateAnchor, viewport.bearing || 0);
    return offset[0] || offset[1] ? offset : null;
  }

  /** The extension and props of `getSymbolTranslate` for a text or icon sublayer. */
  getSymbolTranslateProps(part: 'text' | 'icon'): {
    extensions: SymbolTranslateExtension[];
    props: FillTranslateExtensionProps;
  } {
    const translate = this.getSymbolTranslate(part);
    return translate
      ? {extensions: [SYMBOL_TRANSLATE_EXTENSION], props: translate}
      : {extensions: [], props: {}};
  }

  /**
   * Each row's slot, by row: `TextLayer` does not hand its character layer the row's index in
   * `data`, so the slot is found from the row itself.
   */
  getPlacementSlotAccessor(): ((row: LabelRow) => number) | number {
    const base = this.state.placementSlotBase ?? -1;
    if (base < 0) {
      return -1;
    }
    // By place in `labelData`, so that rows drawn in another order keep their slots.
    const labelData = this.state.labelData!;
    const cached = this.state.placementSlots;
    if (cached?.rows !== labelData || cached.base !== base) {
      const slots = new Map<LabelRow, number>();
      labelData.forEach((row, index) => slots.set(row, base + labelData.length - 1 - index));
      this.state.placementSlots = {rows: labelData, base, accessor: (row: LabelRow) => slots.get(row) ?? -1};
    }
    return this.state.placementSlots!.accessor;
  }

  getPlacementOrder(): number {
    return this.props.collisionPriorityRange?.[0] ?? 0;
  }

  getPlacementRevision(): number {
    return this.state.placementRevision || 0;
  }

  getPlacementSlotRevision(): number {
    return this.state.placementSlotRevision || 0;
  }

  getPlacementSlotCount(): number {
    return this.getRows().length;
  }

  /** `PlacementLayer.isDrawnIn`: whether deck.gl draws this layer in `viewport`. */
  isDrawnIn(viewport: Viewport): boolean {
    return isLayerDrawnIn(this, viewport);
  }

  /**
   * `PlacementLayer.getPlacementRoot`: the deck layer this layer is drawn under, and the deck's
   * layers in draw order, so that the labels of a layer drawn over another (as a second
   * `BasemapLayer`) are placed first.
   */
  getPlacementRoot(): {root: Layer; layers: readonly Layer[]} | null {
    const layerManager = (this.context as {layerManager?: {getLayers?: () => Layer[]}})
      ?.layerManager;
    if (!layerManager?.getLayers) {
      return null;
    }
    let root: Layer = this;
    while (root.parent) {
      root = root.parent;
    }
    return {root, layers: layerManager.getLayers()};
  }

  /**
   * What placement needs of each row that does not change with the view, kept until the rows, the
   * label text, the sprites, the style's layout values, the font's measured widths or the integer
   * zoom change: the rules, the placement order, and per row (in `labelData` order) its text box
   * (`x1, y1, w, h` in pixels from the anchor, before padding; `w` NaN without text) and its icon
   * box (`x1, y1, x2, y2` padded, before any turn; `x1` NaN without an icon).
   */
  getPlacementGeometry(): PlacementGeometry | null {
    const {config, spriteAtlases, styleLayer, fontFamily} = this.props;
    const labelData = this.state.labelData;
    if (!config.labels || !labelData?.length) {
      return null;
    }
    const zoom = getLayoutZoom(this.props.zoom || 0);
    // Measured again once the label font has loaded (`forgetCharacterWidths`).
    const widthsRevision = this.getLineGlyphWidthsRevision()();
    const fontKey = this.getFontKey();
    // The layout values, so that a style layer edited in place is measured and ruled again, as
    // `getCompiledStyleProperty` compiles an edited value again.
    const layout = styleLayer?.layout ? Object.entries(styleLayer.layout).flat() : [];
    // A change of the view can change whether the text turns about its anchor.
    const getTextRotate = this.getTextRotateAngle();
    const shared = [
      spriteAtlases,
      styleLayer,
      fontFamily,
      fontKey,
      widthsRevision,
      zoom,
      Boolean(getTextRotate),
      ...layout
    ];
    // The rows in draw order, whose icons and texts are read by index, and the placement order.
    const viewportYKey = this.isPlacedByViewportY() ? this.getViewportYKey() : null;
    const key = [labelData, this.getRows(), viewportYKey, this.state.labelText, ...shared];
    const cached = this.state.placementGeometry;
    if (cached && isSameList(cached.key, key)) {
      return cached;
    }
    // Each row's boxes are kept while the text, the sprites, the style, the font and the integer
    // zoom are the same: a `tiles` layer makes its rows again whenever a tile is shown or hidden,
    // and the rows of the other tiles keep their objects.
    const rowKey = [this.state.labelText?.key[0], this.state.labelText?.key[2], ...shared];
    let rowBoxes = this.state.placementRowBoxes;
    if (!rowBoxes || !isSameList(rowBoxes.key, rowKey)) {
      rowBoxes = {key: rowKey, boxes: new WeakMap()};
      this.state.placementRowBoxes = rowBoxes;
    }
    const evaluate = (name: string) =>
      this.evaluateStyleProperty(name) ?? getStylePropertyDefault(name);
    const hasTextData = Boolean(this.getStyleProperty('text-field'));
    // While the sprites load (`null`), each symbol is taken to have its icon, so that its rules do
    // not change when they arrive (see `spriteAtlases`).
    const hasIconData =
      Boolean(this.getStyleProperty('icon-image')) &&
      (spriteAtlases === null || Boolean(spriteAtlases?.length));
    const rules: SymbolPlacementRules = {
      textOverlap: getOverlapMode(evaluate('text-overlap'), evaluate('text-allow-overlap')),
      iconOverlap: getOverlapMode(evaluate('icon-overlap'), evaluate('icon-allow-overlap')),
      textIgnorePlacement: Boolean(evaluate('text-ignore-placement')),
      iconIgnorePlacement: Boolean(evaluate('icon-ignore-placement')),
      textOptional: Boolean(evaluate('text-optional')),
      iconOptional: Boolean(evaluate('icon-optional')),
      hasTextData,
      hasIconData
    };
    const count = labelData.length;
    const drawIndices = this.getDrawIndices();
    const rowsWithText = hasTextData ? this.getRowsWithText() : null;
    const icons = hasIconData ? this.getRowIcons() : null;
    const measure = this.getCharacterMeasurer();
    const lineHeight = this.getLineHeight();
    const textFit = hasIconData && hasTextData ? this.getIconTextFit() : 'none';
    const textBoxes = new Float64Array(count * 4).fill(Number.NaN);
    const textOffsets = new Float64Array(count * 2);
    const iconBoxes = new Float64Array(count * 4).fill(Number.NaN);
    // Before screen rotation, rows with the same sprite can share a box within this build.
    // A fitted icon or a feature-dependent layout can give each row a different box.
    const iconBoxRows =
      icons && textFit === 'none' &&
      !['icon-size', 'icon-padding', 'icon-anchor', 'icon-offset'].some(
        name => this.getStyleProperty(name)?.isFeatureDependent
      )
        ? new Map<ResolvedSpriteIcon['entry'], number>()
        : null;
    const byViewportY = this.isPlacedByViewportY();
    const keys =
      this.getStyleProperty('symbol-sort-key') && !byViewportY ? this.getSortKeys(labelData) : null;
    const textPadding = this.getTextPadding();
    const textSize = this.getSymbolSize('text');
    const iconSize = this.getSymbolSize('icon');
    for (let i = 0; i < count; i++) {
      const row = labelData[i];
      const rowIndex = drawIndices[i];
      const feature = (row as any).__source?.object ?? row;
      const kept = rowBoxes.boxes.get(row);
      if (kept) {
        textBoxes.set(kept.subarray(0, 4), i * 4);
        iconBoxes.set(kept.subarray(4, 8), i * 4);
        textOffsets.set(kept.subarray(8, 10), i * 2);
        continue;
      }
      if (rowsWithText?.[rowIndex]) {
        const [w, h] = this.measureRowLabel(row, measure, lineHeight);
        const [ax, ay] = this.getRowAnchorFractions(row);
        const [dx, dy] = this.getRowPixelOffset(row, textSize.getLayoutSize(feature));
        const box = [-(ax + 0.5) * w + dx, -(ay + 0.5) * h + dy, w, h];
        const angle = getTextRotate ? getTextRotate(row) : 0;
        if (angle) {
          // As in MapLibre, turned text collides with the box around its turned, padded box.
          // `getTextBox` pads the box again.
          const p = textPadding;
          const [x1, y1, x2, y2] = getTurnedBounds(
            [box[0] - p, box[1] - p, box[0] + box[2] + p, box[1] + box[3] + p],
            angle
          );
          box.splice(0, 4, x1 + p, y1 + p, x2 - x1 - 2 * p, y2 - y1 - 2 * p);
        }
        textBoxes.set(box, i * 4);
        textOffsets.set([dx, dy], i * 2);
      }
      const resolved = icons?.[rowIndex];
      const sourceRow = resolved ? iconBoxRows?.get(resolved.entry) : undefined;
      if (sourceRow !== undefined) {
        iconBoxes.copyWithin(i * 4, sourceRow * 4, sourceRow * 4 + 4);
      } else if (resolved) {
        iconBoxRows?.set(resolved.entry, i);
        const scale = iconSize.getLayoutSize(feature);
        const padding = (
          (this.evaluateStyleProperty('icon-padding', feature) as number[] | undefined) ??
          (getStylePropertyDefault('icon-padding') as number[])
        ).map(value => Math.max(0, Number(value)) || 0);
        const fitted =
          textFit !== 'none' && rowsWithText?.[rowIndex]
            ? this.getFittedIcon(row, resolved, textFit, measure, lineHeight)
            : null;
        if (fitted) {
          iconBoxes.set(getFittedIconCollisionBox(resolved.entry, fitted, scale, padding), i * 4);
        } else {
          const w = (resolved.entry.width / resolved.entry.pixelRatio) * scale;
          const h = (resolved.entry.height / resolved.entry.pixelRatio) * scale;
          const [ox, oy] = this.getIconPixelOffset(feature, scale);
          const [top, right, bottom, left] = padding;
          iconBoxes.set(
            [ox - w / 2 - left, oy - h / 2 - top, ox + w / 2 + right, oy + h / 2 + bottom],
            i * 4
          );
        }
      }
      const boxes = new Float64Array(10);
      boxes.set(textBoxes.subarray(i * 4, i * 4 + 4), 0);
      boxes.set(iconBoxes.subarray(i * 4, i * 4 + 4), 4);
      boxes.set(textOffsets.subarray(i * 2, i * 2 + 2), 8);
      rowBoxes.boxes.set(row, boxes);
    }
    const screenHeights = byViewportY ? this.getRowScreenHeights(labelData) : null;
    const features = byViewportY ? getFeatureRanks(labelData) : null;
    // `labelData` order is feature order within each tile. The other anchors of a label with
    // variable anchors are placed with its first.
    const order: number[] = [];
    for (let i = 0; i < count; i++) {
      if (!labelData[i].textAnchorIndex) {
        order.push(i);
      }
    }
    const tiles = labelData.map(row => (row as any).__tile);
    order.sort(
      (a, b) =>
        (keys ? keys[a] - keys[b] : 0) ||
        compareTiles(tiles[a], tiles[b]) ||
        (screenHeights
          ? screenHeights[b] - screenHeights[a] || features![a] - features![b] || b - a
          : a - b)
    );
    const ranks = new Uint32Array(count);
    for (let k = 1; k < order.length; k++) {
      const [last, i] = [order[k - 1], order[k]];
      const isSameRank =
        (!keys || keys[last] === keys[i]) && tiles[last]?.index?.z === tiles[i]?.index?.z;
      ranks[i] = ranks[last] + (isSameRank ? 0 : 1);
    }
    const geometry: PlacementGeometry = {
      key,
      rules,
      order,
      ranks,
      textBoxes,
      textOffsets,
      iconBoxes,
      textPadding
    };
    this.state.placementGeometry = geometry;
    return geometry;
  }

  /**
   * The integer zoom that the camera filter reads for the symbols of a tile (`__tile` of a row). As in
   * MapLibre GL JS, this is the zoom of the tile, which is lower far from a tilted camera, and tiles at
   * the source's `maxzoom` have the zoom of the view. deck.gl rounds the zoom of its tiles where MapLibre
   * GL JS rounds down (at zoom 9.6: tiles of zoom 10, not 9), so it is at most the zoom of the view.
   */
  private getCameraFilterZooms(): (tile: unknown) => number {
    const viewZoom = getFilterZoom(this.props.zoom || 0);
    const getZoom = ({tileZoom, tileMaxZoom, tileSize}: ReturnType<MVTLabelLayer['getTileProps']>) =>
      tileZoom == null || (tileMaxZoom != null && tileZoom >= tileMaxZoom)
        ? viewZoom
        : Math.min(viewZoom, getFilterZoom(tileZoom - Math.log2(512 / (tileSize || 512))));
    const {tiles} = this.props;
    if (!tiles) {
      const zoom = getZoom(this.props);
      return () => zoom;
    }
    const zooms = new Map(tiles.map(item => [item.tile, getZoom(item)]));
    return tile => (tile ? zooms.get(tile) : undefined) ?? viewZoom;
  }

  /** `PlacementLayer.getPlacementSymbols`: this layer's symbols, in MapLibre's order. */
  getPlacementSymbols(
    viewport: any,
    slotBase: number,
    out: PlacementSymbol[],
    ground: PlacementGround | null = null
  ): SymbolPlacementRules | null {
    const geometry = this.getPlacementGeometry();
    if (!geometry) {
      return null;
    }
    const labelData = this.state.labelData!;
    const {rules, order, ranks, textBoxes, textOffsets, iconBoxes, textPadding} = geometry;
    const count = labelData.length;
    // As `getPlacementSlotAccessor`.
    const getSlot = (index: number) => slotBase + count - 1 - index;
    const linePlacement = isLinePlacement(this.getSymbolPlacement());
    const lineProps = (linePlacement ? this.getLineLabelProps() : {}) as {
      billboard?: boolean;
      getAngle?: (row: LabelRow) => number;
    };
    const iconAngleProps = rules.hasIconData ? this.getIconAngleProps() : null;
    const getIconAngle = iconAngleProps?.getAngle;
    const padding = PLACEMENT_VIEWPORT_PADDING;
    const {width, height} = viewport;
    const isGlobe = isGlobeViewport(viewport);
    const firstPerson = isGeographicFirstPersonViewport(viewport);
    // Text along lines and icons aligned to the map are drawn in the map plane on a flat map: their
    // pixel offsets turn with the bearing and are foreshortened by the pitch.
    const textInMapPlane = !isGlobe && Boolean(lineProps.getAngle) && lineProps.billboard === false;
    // How point text and icons are aligned, null for those that no alignment turns or tilts.
    const pointTextAlignment = getDrawnAlignment(this.getPointTextAlignment(viewport), isGlobe);
    const iconAlignment = getDrawnAlignment(iconAngleProps?.drawing ?? 'billboard', isGlobe);
    // Symbols sized in pixels change their size with the depth of their anchor (see
    // `SymbolPerspectiveExtension`). In a first-person view, only those that face the viewer do.
    const referenceDepth =
      this.props.labelSizeUnits === 'pixels' ? getSymbolReferenceDepth(viewport) : 0;
    const isTextFlat =
      pointTextAlignment?.pitch === 'map' || !(lineProps.billboard ?? this.props.billboard);
    const isIconFlat =
      iconAlignment?.pitch === 'map' || !(iconAngleProps?.props.billboard ?? this.props.billboard);
    const textReferenceDepth = firstPerson && isTextFlat ? 0 : referenceDepth;
    const iconReferenceDepth = firstPerson && isIconFlat ? 0 : referenceDepth;
    const getCommon = (anchor: SymbolAnchor) =>
      (anchor.common ||= viewport.projectPosition(viewport.unproject([anchor.x, anchor.y])) as number[]);
    const toScreen = [1, 0, 0, 1];
    let toScreenAnchor: SymbolAnchor | null = null;
    /** Sets `toScreen` for the map plane at the anchor of a part (see `getMapPlaneToScreen`). */
    const setToScreen = (anchor: SymbolAnchor) => {
      if (anchor !== toScreenAnchor) {
        getMapPlaneToScreen(viewport, anchor, toScreen);
        toScreenAnchor = anchor;
      }
    };
    // Glyphs placed along lines, as drawn (see `getLineGlyphProps`).
    const lineTextDrawing = this.getLineTextDrawing(viewport);
    const curves = lineTextDrawing !== null && lineTextDrawing !== 'straight';
    const textScreenKey = lineTextDrawing === 'screen' ? getScreenGlyphKey(viewport) : null;
    // Text on the sphere of a globe can be visible while its anchor is beyond the horizon.
    const isTextOnGlobe = lineTextDrawing === 'globe';
    const bearingStep = curves ? this.getBearingStep(viewport) : 0;
    const styleKey = curves ? this.getLineGlyphStyleKey() : '';
    const styleZoom = getStyleZoom(viewport);
    const spritesLoading = rules.hasIconData && this.props.spriteAtlases === null;
    // Line billboards collide along the direction the shader draws them on screen.
    const textBillboardTurn = curves
      ? undefined
      : this.getLineAngleExtensions(Boolean(lineProps.getAngle), 'text-keep-upright')[0];
    // `text-translate` and `icon-translate` move the text and the icon on the ground, and they
    // collide where they are drawn, as in MapLibre GL JS.
    const textGround = rules.hasTextData ? this.getGroundOffset('text', viewport) : null;
    const iconGround = rules.hasIconData ? this.getGroundOffset('icon', viewport) : null;
    // Icons along lines that the shader turns to the line on the screen.
    const iconTurn = iconAngleProps?.extensions.find(
      extension => extension instanceof GlobeLineAngleExtension
    ) as GlobeLineAngleExtension | undefined;
    // MapLibre GL JS places no symbol near the horizon. Those that may overlap are still drawn.
    const isTooFar = (depth: number) =>
      referenceDepth > 0 &&
      !firstPerson &&
      !(depth > 0 && getScreenPerspective(referenceDepth, depth) >= PERSPECTIVE_CUTOFF);

    // `tiles` rows are in longitude/latitude: their common-space positions, which do not change
    // with the view, are kept, and projected to the screen with the viewport's matrix.
    const commons = this.props.tiles ? this.getPlacementCommons(viewport, geometry) : null;
    const hasHeight = this.hasSymbolHeight();
    const getPosition = this.getPositionAccessor();
    const m = viewport.pixelProjectionMatrix as number[];
    const horizon = isGlobe ? this.getHorizonTest(viewport) : null;
    // On a terrain, deck.gl draws a symbol at the height of the ground at its anchor.
    const isOnTerrain = hasTerrainExtension(this.getSymbolExtensions());
    const rises =
      ground && isOnTerrain && isHeightMapSupported(this.context.device)
        ? this.getPlacementRises(ground, viewport, geometry)
        : null;
    const hasKnownHeight = isOnTerrain ? rises !== null : hasHeight;
    // `this.project` has no viewport argument, and `viewport` draws one copy of a repeated world.
    const isRepeated = Boolean(this.context?.viewport?.subViewports);
    // The GPU clips a symbol outside the depth range of the view. A symbol above or below the
    // ground can also be there in a map: behind the camera, too near to it, or too far away.
    const isClipped = ({clipZ, depth}: SymbolAnchor) =>
      hasKnownHeight ? Math.abs(clipZ) > depth : (hasHeight || firstPerson) && depth <= 0;
    /**
     * The anchor of a symbol, of its text or of its icon, at a position in common space. The place
     * where a part is drawn hides it, as in MapLibre GL JS: a translation can take a part beyond the
     * horizon, and also back. `rise` is the height of the ground of a terrain in common space. The
     * shaders test the horizon and set the size before the terrain raises the symbol.
     */
    const getAnchor = (common: number[], rise = 0): SymbolAnchor => {
      const [cx, cy, cz] = common;
      const anchor = projectAnchor(m, rise ? getRaisedPosition(common, rise, isGlobe) : common);
      if (rise) {
        anchor.sea = projectAnchor(m, common);
      }
      anchor.occluded = isClipped(anchor) || Boolean(horizon?.(cx, cy, cz));
      return anchor;
    };
    // How the current row's point text is taken to the screen (see `getAlignedProjection`).
    let pointTextProjection: SymbolProjection | null = null;
    // The padded text box of row `j` at the grid point `x, y`, at the depth of the text. As in
    // MapLibre GL JS, the padding changes with the text.
    const getTextBox = (j: number, x: number, y: number, scale: number): PlacementShape => {
      const x1 = textBoxes[j * 4];
      const y1 = textBoxes[j * 4 + 1];
      const [bx1, by1, bx2, by2] = getTurnedBounds(
        [
          (x1 - textPadding) * scale,
          (y1 - textPadding) * scale,
          (x1 + textBoxes[j * 4 + 2] + textPadding) * scale,
          (y1 + textBoxes[j * 4 + 3] + textPadding) * scale
        ],
        0,
        pointTextProjection
      );
      return {box: [x + bx1, y + by1, x + bx2, y + by2]};
    };
    const cameraFilter = this.state.cameraFilter?.evaluator;
    const isShownByCamera = cameraFilter
      ? createCameraFilterTest(cameraFilter, viewport, this.getCameraFilterZooms())
      : null;
    for (const i of order) {
      const row = labelData[i];
      let anchor: SymbolAnchor;
      // The common-space position at sea level, where the view needs it.
      let seaCommon: number[] | null = null;
      const rise = rises ? rises[i] : 0;
      if (
        commons ||
        firstPerson ||
        hasHeight ||
        isGlobe ||
        referenceDepth > 0 ||
        isRepeated ||
        rises ||
        isShownByCamera
      ) {
        seaCommon = commons
          ? [commons[i * 3], commons[i * 3 + 1], commons[i * 3 + 2]]
          : this.projectSymbolPosition(getPosition(row), viewport);
        anchor = getAnchor(seaCommon, rise);
      } else {
        const [sx, sy] = this.project(row.position as any) as number[];
        anchor = {common: null, x: sx, y: sy, depth: 0, clipZ: 0, occluded: false};
      }
      if (!Number.isFinite(anchor.x) || !Number.isFinite(anchor.y)) {
        continue;
      }
      const x = anchor.x + padding;
      const y = anchor.y + padding;
      // Rows far outside the grid are not placed: MapLibre hides them until they come close.
      if (
        x < -width ||
        y < -height ||
        x > 3 * width + 2 * padding ||
        y > 3 * height + 2 * padding
      ) {
        continue;
      }
      // As in MapLibre GL JS, a symbol that the camera filter hides does not collide.
      if (
        isShownByCamera &&
        !isShownByCamera((row as any).__source?.object ?? row, anchor.depth, (row as any).__tile)
      ) {
        continue;
      }
      const t = i * 4;
      if (textGround || iconGround) {
        seaCommon ||= this.projectSymbolPosition(getPosition(row), viewport);
        anchor.common ||= seaCommon;
      }
      let text: PlacementShape | null = null;
      let textAnchors: PlacementSymbol['textAnchors'];
      const w = textBoxes[t + 2];
      if (!Number.isNaN(w)) {
        const textAnchor =
          textGround && seaCommon
            ? getAnchor(getTranslatedAnchor(viewport, seaCommon, textGround, isGlobe), rise)
            : anchor;
        const {common, sea = textAnchor} = textAnchor;
        const textX = textAnchor.x + padding;
        const textY = textAnchor.y + padding;
        // In MapLibre GL JS, text along a line collides with the size and the distances that it has
        // before `text-translate` moves it.
        const {depth} = curves ? anchor : textAnchor;
        const textPerspective = curves
          ? getDrawnPerspective(textReferenceDepth, anchor, getLinePerspective)
          : getDrawnPerspective(textReferenceDepth, textAnchor);
        const textScale =
          pointTextAlignment?.pitch === 'map' || textInMapPlane
            ? getPlanePerspective(textReferenceDepth, sea.depth)
            : textPerspective;
        if (textInMapPlane) {
          setToScreen(textAnchor);
        } else if (textBillboardTurn?.opts.mercator) {
          setToScreen(sea);
        }
        // On a globe, a symbol that turns with the map has the direction of its moved place.
        const textPlace: number[] =
          isGlobe && sea.common && textAnchor !== anchor
            ? viewport.unprojectPosition(sea.common)
            : getPosition(row);
        if (pointTextAlignment) {
          pointTextProjection = getAlignedProjection(
            viewport,
            getCommon(textAnchor),
            pointTextAlignment,
            isGlobe,
            getCommon(anchor)
          );
        }
        const isBehindCamera = curves && textAnchor.depth < 0;
        const isTextTooFar = isBehindCamera || isTooFar(depth);
        const x1 = textBoxes[t];
        const y1 = textBoxes[t + 1];
        const h = textBoxes[t + 3];
        // As MapLibre's `CollisionFeature`: the circles of small text along a line are at least 10 of
        // 24 parts of the text size across, before the padding.
        const circleHeight =
          h > 0 && (curves || lineProps.getAngle)
            ? Math.max(h, (10 / 24) * this.getLabelSize((row as any).__source?.object ?? row))
            : h;
        const curved =
          curves && !isTextTooFar
            ? this.getLineGlyphs(row, viewport, bearingStep, styleKey, textGround, textScreenKey)
            : null;
        // As in MapLibre GL JS, the view does not foreshorten the circles of text along a line.
        const [ax, ay, bx, by] = textInMapPlane ? toScreen : [1, 0, 0, 1];
        const circleRadius =
          textReferenceDepth > 0
            ? (circleHeight / 2) * textPerspective + textPadding
            : (circleHeight / 2 + textPadding) * Math.sqrt(Math.abs(ax * by - ay * bx));
        if (isTextTooFar) {
          text = {circles: []};
        } else if (curved && common) {
          // Circles along the line under the text, as MapLibre's: the path from its first glyph to
          // its last, taken to the screen vertex by vertex. As in MapLibre, they follow the line,
          // moved by `text-offset` only, whatever the `text-anchor`. Text that does not fit on the
          // line unturned has none, and is not drawn (see `LineGlyphPlacement`), but a single glyph
          // can be. Text that fits only unturned but must turn has its unturned circles, and is not
          // drawn.
          const {path} = curved;
          if (!path) {
            text = {circles: []};
          } else {
            // The path is in pixels at the zoom of `getRowGlyphZoom`.
            const seaDepth = (anchor.sea ?? anchor).depth;
            const scale = (viewport.scale || 1) * getLinePerspective(textReferenceDepth, seaDepth);
            const screenPath: number[] = [];
            let reachesBehindCamera = false;
            const addPoint = (cx: number, cy: number, cz: number) => {
              const cw = m[3] * cx + m[7] * cy + m[11] * cz + m[15];
              reachesBehindCamera ||= cw <= 0;
              screenPath.push(
                (m[0] * cx + m[4] * cy + m[8] * cz + m[12]) / cw + padding,
                (m[1] * cx + m[5] * cy + m[9] * cz + m[13]) / cw + padding
              );
            };
            if (textScreenKey !== null) {
              // The view draws text that a terrain raises nearer to it.
              const nearer = textReferenceDepth > 0 ? sea.depth / textAnchor.depth : 1;
              for (let k = 0; k < path.length; k += 2) {
                screenPath.push(textX + path[k] * nearer, textY + path[k + 1] * nearer);
              }
            } else if (horizon) {
              // As in MapLibre GL JS, only the text before the horizon collides.
              const start = sea.common ?? common;
              const zoom = getGlobePlaneZoom(seaCommon || start, scale);
              for (const point of getGlobePath(start, path, zoom, horizon)) {
                const [cx, cy, cz] = getRaisedPosition(point, rise, true);
                addPoint(cx, cy, cz);
              }
            } else {
              for (let k = 0; k < path.length; k += 2) {
                addPoint(common[0] + path[k] / scale, common[1] - path[k + 1] / scale, common[2]);
              }
            }
            LINE_GLYPH_STATS.placementPaths++;
            // As in MapLibre GL JS, text that reaches behind the camera has no circles.
            const grid = [0, 0, width + 2 * padding, height + 2 * padding];
            text = {
              circles: reachesBehindCamera ? [] : getPathCircles(screenPath, circleRadius, grid)
            };
          }
        } else if (lineProps.getAngle) {
          // Circles along the turned label, as MapLibre's collision circles along a line, taken
          // to the screen when the text is drawn in the map plane.
          let angle = (lineProps.getAngle(row) * Math.PI) / 180;
          const toBillboardAngle = (radians: number, upright: boolean) =>
            textBillboardTurn?.opts.mercator
              ? getMercatorDrawnAngle(toScreen, radians, upright)
              : getGlobeDrawnAngle(viewport, textPlace, radians, upright);
          if (textBillboardTurn) {
            angle = toBillboardAngle(angle, textBillboardTurn.opts.keepUpright);
          }
          const ux = Math.cos(angle);
          const uy = -Math.sin(angle);
          // As for curved text, the circles have the height of the text in the data, and they follow
          // the text as drawn.
          const feature = (row as any).__source?.object ?? row;
          const drawnScale = textScale * this.getSymbolSize('text').getScale(feature, styleZoom);
          const radius = (circleHeight / 2) * textScale + textPadding;
          const textWidth = w * drawnScale;
          // The text turns with its upright angle, and its offset with the line (see
          // `withLineDirection`), as drawn.
          const dx = textOffsets[i * 2];
          const dy = textOffsets[i * 2 + 1];
          // The offset follows the line's direction, even if the text is turned upright.
          const [ex, ey] = rotatePixelOffset(
            [dx * drawnScale, dy * drawnScale],
            textBillboardTurn
              ? (toBillboardAngle(((row.angle ?? 0) * Math.PI) / 180, false) * 180) / Math.PI
              : (row.angle ?? 0)
          );
          const cx = (x1 + w / 2 - dx) * drawnScale;
          const cy = (y1 + h / 2 - dy) * drawnScale;
          // A label without height has a single circle.
          const n =
            radius > 0
              ? Math.ceil(Math.max(0, textWidth - 2 * radius) / getCircleSpacing(radius)) + 1
              : 1;
          const circles: number[] = [];
          for (let k = 0; k < n; k++) {
            const along = n === 1 ? 0 : -textWidth / 2 + radius + ((textWidth - 2 * radius) * k) / (n - 1);
            const ox = cx + along;
            const mx = ox * ux - cy * uy + ex;
            const my = ox * uy + cy * ux + ey;
            circles.push(textX + mx * ax + my * bx, textY + mx * ay + my * by, circleRadius);
          }
          text = {circles};
        } else {
          text = getTextBox(i, textX, textY, textScale);
          const textAnchorCount = row.textAnchorCount ?? 0;
          if (textAnchorCount > 1) {
            // The label's text at each of its anchors, from the rows that follow (see
            // `getLabelData`), and the slot each is drawn from.
            const shapes: PlacementShape[] = [text];
            const slots = [getSlot(i)];
            for (let k = 1; k < textAnchorCount; k++) {
              const j = i + k;
              if (labelData[j]?.textAnchorIndex !== k || Number.isNaN(textBoxes[j * 4 + 2])) {
                break;
              }
              shapes.push(getTextBox(j, textX, textY, textScale));
              slots.push(getSlot(j));
            }
            // A tile's rows are kept while it is drawn, so the first row names the label across
            // placements.
            textAnchors = {
              shapes,
              slots,
              key: row,
              groupSize:
                this.getTextAnchors((row as any).__source?.object ?? row)?.length ?? 1
            };
          }
        }
        if (textAnchor.occluded && !isTextOnGlobe) {
          for (const shape of textAnchors?.shapes ?? [text]) {
            shape.occluded = true;
          }
        }
      }
      let icon: PlacementShape | null = null;
      if (!Number.isNaN(iconBoxes[t])) {
        const iconAnchor =
          iconGround && seaCommon
            ? getAnchor(getTranslatedAnchor(viewport, seaCommon, iconGround, isGlobe), rise)
            : anchor;
        const {sea = iconAnchor} = iconAnchor;
        const iconScale =
          iconAlignment?.pitch === 'map'
            ? getPlanePerspective(iconReferenceDepth, sea.depth)
            : getDrawnPerspective(iconReferenceDepth, iconAnchor);
        if (iconTurn?.opts.mercator) {
          setToScreen(sea);
        }
        let iconAngle = getIconAngle ? getIconAngle(row) : 0;
        if (iconTurn) {
          const {mercator, keepUpright, rotated} = iconTurn.opts;
          // The shader projects the line's direction, and adds the turn of `icon-rotate`.
          const rotation = (rotated && iconAngleProps?.getRotation?.(row)) || 0;
          const radians = ((iconAngle - rotation) * Math.PI) / 180;
          const iconPlace: number[] =
            !mercator && sea.common && iconAnchor !== anchor
              ? viewport.unprojectPosition(sea.common)
              : getPosition(row);
          const drawn = mercator
            ? getMercatorDrawnAngle(toScreen, radians, keepUpright)
            : getGlobeDrawnAngle(viewport, iconPlace, radians, keepUpright);
          iconAngle = (drawn * 180) / Math.PI + rotation;
        }
        const [bx1, by1, bx2, by2] = getTurnedBounds(
          [
            iconBoxes[t] * iconScale,
            iconBoxes[t + 1] * iconScale,
            iconBoxes[t + 2] * iconScale,
            iconBoxes[t + 3] * iconScale
          ],
          iconAngle,
          iconAlignment &&
            getAlignedProjection(
              viewport,
              getCommon(iconAnchor),
              iconAlignment,
              isGlobe,
              getCommon(anchor)
            )
        );
        const iconX = iconAnchor.x + padding;
        const iconY = iconAnchor.y + padding;
        icon = isTooFar(iconAnchor.depth)
          ? {circles: []}
          : {box: [iconX + bx1, iconY + by1, iconX + bx2, iconY + by2]};
        if (iconAnchor.occluded) {
          icon.occluded = true;
        }
      }
      // While the sprites load, a row whose `icon-image` names an image waits for it.
      const iconPending =
        spritesLoading && Boolean(this.getIconImageName((row as any).__source?.object ?? row));
      if (text || icon || iconPending) {
        out.push({
          slot: getSlot(i),
          text,
          icon,
          rank: ranks[i],
          iconPending,
          ...(textAnchors && {textAnchors})
        });
      }
    }
    return rules;
  }

  /** The common-space position of a symbol of a layer with `data`, as the shader projects it. */
  private projectSymbolPosition(position: number[], viewport: Viewport): number[] {
    const common = this.projectPosition(position, {viewport, autoOffset: false});
    if (this.props.coordinateSystem === 'cartesian') {
      if (viewport.isGeospatial && !isProjectedViewport(viewport)) {
        // The shader takes the height in meters. `projectPosition` takes it in common units.
        common[2] *= viewport.distanceScales.unitsPerMeter[2];
      }
      return common;
    }
    return scaleFirstPersonHeight(viewport, position[1], common);
  }

  /**
   * The height of the ground of a terrain at each `labelData` row, in common space. Kept until the ground
   * or the kind of viewport changes.
   */
  private getPlacementRises(ground: PlacementGround, viewport: Viewport, geometry: PlacementGeometry): Float64Array {
    const labelData = this.state.labelData!;
    const kind = getCommonSpaceKind(viewport);
    let {rises} = geometry;
    if (rises?.kind !== kind) {
      const perMeter = Float64Array.from(labelData, ({position}) => getMeterRise(viewport, position, kind === 'globe'));
      rises = {kind, revision: '', values: new Float64Array(labelData.length), perMeter};
      geometry.rises = rises;
    }
    if (rises.revision !== ground.revision) {
      // On WebGL, deck.gl's height map has no ground below sea level.
      const lowest = this.context.device.type === 'webgpu' ? -Infinity : 0;
      const {values, perMeter} = rises;
      for (let i = 0; i < labelData.length; i++) {
        const {position} = labelData[i];
        values[i] = Math.max(lowest, ground.getElevation(position[0], position[1]) ?? 0) * perMeter[i];
      }
      rises.revision = ground.revision;
    }
    return rises.values;
  }

  /**
   * The common-space position of each `labelData` row (in longitude/latitude), for the kind of
   * viewport: a globe's or a map's, which do not change with the view. Kept per row and height.
   */
  getPlacementCommons(viewport: any, geometry: PlacementGeometry): Float64Array {
    const view = getCommonSpaceKind(viewport);
    // `getRowCommon` has the kind of a layer without heights as its default.
    const kind = this.hasSymbolHeight() ? `${view}|${this.getPositionTrigger()}` : view;
    if (geometry.commons?.kind === kind) {
      return geometry.commons.positions;
    }
    const labelData = this.state.labelData!;
    const positions = new Float64Array(labelData.length * 3);
    labelData.forEach((row, i) => positions.set(this.getRowCommon(row, viewport, kind), i * 3));
    geometry.commons = {kind, positions};
    return positions;
  }

  /**
   * The common-space position of a row in longitude/latitude, for the kind of viewport (see
   * `getPlacementCommons`). Kept while the kind is the same.
   */
  private getRowCommon(row: LabelRow, viewport: any, kind = 'globe'): number[] {
    let cache = this.state.placementCommons;
    if (cache?.kind !== kind) {
      cache = {kind, positions: new WeakMap()};
      this.state.placementCommons = cache;
    }
    let common = cache.positions.get(row);
    if (!common) {
      const [x, y, z = 0] = this.getPositionAccessor()(row);
      common = scaleFirstPersonHeight(viewport, y, viewport.projectPosition([x, y, z]));
      cache.positions.set(row, common);
    }
    return common;
  }

  /**
   * Whether the globe hides a common-space point in `viewport`, as `GlobeHorizonExtension` tests
   * it: a point of the surface beyond the horizon, or a raised point that the globe is in front of.
   * A point below the ground shows with the ground above it.
   */
  getHorizonTest(viewport: any): (x: number, y: number, z: number) => boolean {
    const isHidden = this.getSurfaceHorizonTest(viewport);
    return (x, y, z) => {
      const scale = Math.max(1, GLOBE_RADIUS / Math.hypot(x, y, z));
      return isHidden(x * scale, y * scale, z * scale);
    };
  }

  /** `getHorizonTest` for a point on or above the surface. */
  private getSurfaceHorizonTest(viewport: any): (x: number, y: number, z: number) => boolean {
    const m = viewport.viewProjectionMatrix as number[];
    if (m[3] === 0 && m[7] === 0 && m[11] === 0) {
      // Orthographic: the lines from the viewer are parallel, along the direction in which depth
      // grows.
      const length = Math.hypot(m[2], m[6], m[10]);
      const [dx, dy, dz] = [m[2] / length, m[6] / length, m[10] / length];
      return (x, y, z) => {
        const depth = x * dx + y * dy + z * dz;
        return depth > 0 && x * x + y * y + z * z - depth * depth < GLOBE_RADIUS ** 2;
      };
    }
    const [cx, cy, cz] = viewport.cameraPosition as number[];
    return (x, y, z) => {
      // The point of the line from the camera that is nearest to the center of the globe.
      const [rx, ry, rz] = [x - cx, y - cy, z - cz];
      const t = Math.max(0, -(cx * rx + cy * ry + cz * rz) / (rx * rx + ry * ry + rz * rz));
      const [nx, ny, nz] = [cx + rx * t, cy + ry * t, cz + rz * t];
      return t < 1 && nx * nx + ny * ny + nz * nz < GLOBE_RADIUS ** 2;
    };
  }

  /** The sublayer props, with `shadowEnabled: false` when this layer has it (see `withShadowEnabled`). */
  getSubLayerProps(sublayerProps?: any): any {
    return withShadowEnabled(super.getSubLayerProps(sublayerProps), this);
  }

  renderLayers(): any {
    const {config, labelSizeUnits, billboard, renderGeometry} = this.props;
    const layers: any[] = [];
    this.state.firstPersonText = isGeographicFirstPersonViewport(this.context?.viewport);
    this.state.lineTextDrawing = this.getLineTextDrawing();

    if (renderGeometry) {
      layers.push(
        new GeoJsonLayer({
          ...this.props,
          ...this.getSubLayerProps({id: 'geojson'}),
          data: this.props.data
        })
      );
    }

    if (!config.labels) {
      // No icon layers draw from the shared sprite textures.
      this.retainIconAtlases(new Set());
    }
    if (config.labels) {
      // Icons draw under their labels.
      const icons = this.getRowIcons();
      layers.push(...this.renderIconLayers(icons));
      if (
        this.props.tiles &&
        this.getStyleProperty('icon-image') &&
        !this.getStyleProperty('text-field')
      ) {
        return layers;
      }
      const font = this.getFont();
      // While the sprites load, every row is taken to have its icon (see `spriteAtlases`).
      const spritesLoading = this.props.spriteAtlases === null;
      const groups = this.getSymbolPartGroups('text', () =>
        spritesLoading ? icons.map(() => true) : icons.map(Boolean)
      );
      const {halo = null, table: haloTable = null} = this.state.halos || {};
      for (const {idSuffix, rows} of groups) {
        // Accessors over every row: `fallback` for rows outside the group.
        const forGroupRows = <T>(accessor: (feature: FeatureLike) => T, fallback: T) =>
          createRowsAccessor(rows, this.getSubLayerAccessor(accessor) as any, fallback) as any;
        const updateTriggers = this.getLabelUpdateTriggers();
        // Another font can break the lines of a label at other characters.
        updateTriggers.getText += `|${this.state.labelText?.key[2]}`;
        const getText = createRowsAccessor(rows, (row: LabelRow) => this.getRowText(row), undefined);
        // Which rows have an icon decides the group's rows. `all` is always set, so that a change
        // between split and unsplit groups refreshes the rows masked out before.
        const groupTrigger = rows
          ? [this.getStyleUpdateTrigger('icon-image'), this.props.spriteAtlases]
          : null;
        // `TextLayer` refreshes its glyphs with the `getText` trigger only, not with `all`: the
        // group's rows decide which rows have text, so they are part of it. Without a group it is a
        // string: `TextLayer` compares it by identity for the boxes of the labels.
        const getTextTrigger = groupTrigger
          ? [updateTriggers.getText, ...groupTrigger]
          : updateTriggers.getText;
        const lineLabelProps = this.getLineLabelProps();
        const pointText = this.getPointTextAlignmentProps();
        const getTextRotate = this.getTextRotateAngle();
        // Vertical text is placed character by character, about the middle of its line.
        const getDrawnAnchor = (row: LabelRow) =>
          this.isRowVertical(row) ? 'center' : this.getRowAnchor(row);
        const lineGlyphs = this.getLineGlyphProps();
        updateTriggers.getLineGlyphs = lineGlyphs.trigger;
        const textTranslate = this.getSymbolTranslateProps('text');
        // Only the text of some style layers can have images.
        const imageProps = this.hasTextImages()
          ? {
              getImageAtlas: (atlas: SpriteAtlas) => this.getIconAtlas(atlas),
              loadOptions: this.props.iconLoadOptions || undefined
            }
          : null;
        const TextSubLayer = imageProps ? ImageTextLayer : LabelTextLayer;
        const textSize = this.getSymbolSizeProps('text');
        const textProps = {
          data: this.getRows(),
          extensions: [
            ...this.getSymbolExtensions(),
            LABEL_PLACEMENT_EXTENSION,
            this.state.lineTextDrawing === 'globe'
              ? GLOBE_LINE_GLYPH_EXTENSION
              : GLOBE_HORIZON_EXTENSION,
            TEXT_HALO_BLUR_EXTENSION,
            ...(haloTable ? [LABEL_HALO_EXTENSION] : []),
            ...this.getLineAngleExtensions('getAngle' in lineLabelProps, 'text-keep-upright'),
            ...pointText.extensions,
            ...textSize.extensions,
            ...textTranslate.extensions
          ],
          ...textSize.props,
          ...textTranslate.props,
          ...this.getPlacementProps(0),
          parameters: LABEL_PARAMETERS,
          billboard,
          ...lineLabelProps,
          ...pointText.props,
          ...(getTextRotate ? {getAngle: getTextRotate} : {}),
          characterSet: 'auto',
          // Glyphs are signed distance fields, which `TextLayer` outlines for halos.
          ...this.getFontProps(font),
          sizeUnits: labelSizeUnits,
          lineHeight: this.getLineHeight(),
          // A transparent background box makes the whole label pickable.
          background: true,
          getBackgroundColor: [0, 0, 0, 0],
          getPosition: this.getPositionAccessor(),
          getSize: forGroupRows((feature: FeatureLike) => this.getLabelSize(feature), 0),
          getColor: forGroupRows(
            (feature: FeatureLike) => this.getCharacterColors(feature) as number[],
            [0, 0, 0, 0]
          ),
          getTextSections: this.hasFormattedText()
            ? forGroupRows((feature: FeatureLike) => this.getLabelSections(feature), null)
            : null,
          // `text-rotate` turns the text with its anchor and offset about the point, as an icon
          // turns (see `withIconAngle`).
          getPixelOffset: withIconAngle(
            withLineDirection(
              createRowsAccessor(rows, (row: LabelRow) => this.getRowPixelOffset(row), [0, 0]) as any,
              Boolean(lineLabelProps.getAngle)
            ),
            getTextRotate
          ),
          getLineGlyphs: lineGlyphs.getLineGlyphs,
          getLineGlyphKey: lineGlyphs.getLineGlyphKey,
          getGlyphBox: lineGlyphs.getGlyphBox ?? null,
          // A row of a label with variable anchors is drawn at its own anchor.
          getTextAnchor: createRowsAccessor(
            rows,
            (row: LabelRow) => getTextAnchorProps(getDrawnAnchor(row)).textAnchor,
            'middle'
          ),
          getAlignmentBaseline: createRowsAccessor(
            rows,
            (row: LabelRow) => getTextAnchorProps(getDrawnAnchor(row)).alignmentBaseline,
            'center'
          ),
          // Constant where the style layer leaves the property at its default.
          getLetterSpacing: this.getStyleProperty('text-letter-spacing')
            ? forGroupRows(
                (feature: FeatureLike) =>
                  this.getLetterSpacing(
                    feature,
                    decodeFontText(this.props.glyphs, this.getLabel(feature) || '')
                  ),
                0
              )
            : 0,
          getTextJustify: this.getStyleProperty('text-justify')
            ? forGroupRows((feature: FeatureLike) => this.getTextJustify(feature), 'center')
            : 'center'
        };
        layers.push(
          new TextSubLayer({
            ...this.getSymbolSubLayerProps(`text${idSuffix}`),
            ...textProps,
            ...imageProps,
            ...(!rows && this.getPointTextConstants()),
            // With a table, any width draws the halos.
            outlineWidth: haloTable ? 1 : (halo?.outlineWidth ?? 0),
            outlineColor: (halo?.outlineColor ?? [0, 0, 0, 0]) as any,
            textHaloBlurGamma: halo?.outlineBlur ?? 0,
            textHaloBlurCapped: !this.props.glyphs,
            labelHalos: haloTable,
            getText,
            updateTriggers: {...updateTriggers, getText: getTextTrigger, all: groupTrigger}
          })
        );
      }
    }

    return layers;
  }
}
