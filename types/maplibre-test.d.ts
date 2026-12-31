// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// Signatures of the pinned MapLibre source helpers used in comparative tests.
// Vitest resolves these aliases to MapLibre's actual source; it is not bundled
// or typechecked as part of the Tangram workspace.
declare module '@maplibre-test/projection' {
  import type Point from '@mapbox/point-geometry';
  export function placeGlyphAlongLine(
    offsetX: number, lineOffsetX: number, lineOffsetY: number, flip: boolean,
    anchorSegment: number, lineStartIndex: number, lineEndIndex: number,
    projectionContext: unknown, rotateToLine: boolean
  ): {point: Point; angle: number; path: Point[]} | null;
  export function updateLineLabels(
    bucket: unknown, painter: unknown, projectedCamera: unknown, isText: boolean,
    pitchedLabelPlaneMatrix: unknown, pitchedLabelPlaneMatrixInverse: unknown, pitchWithMap: boolean,
    keepUpright: boolean, rotateToLine: boolean, unwrappedTileID: unknown,
    translation: [number, number], getElevation: unknown
  ): void;
  export function pathSlicedToLongestUnoccluded<T extends {isOccluded: boolean}>(path: T[]): T[];
}
declare module '@maplibre-test/path-interpolator' {
  import type Point from '@mapbox/point-geometry';
  export class PathInterpolator {
    constructor(points?: Point[] | null, padding?: number | null);
    length: number;
    paddedLength: number;
    lerp(t: number): Point;
  }
}
declare module '@maplibre-test/merge-lines' {
  type Point = {x: number; y: number};
  export function mergeLines<T extends {geometry: Point[][]}>(features: T[]): T[];
}
declare module '@maplibre-test/get-anchors' {
  import type Point from '@mapbox/point-geometry';
  /** What the anchors need of shaped text or a positioned icon: its sides, in pixels of 24 px text. */
  type Shape = {left: number; right: number};
  export function getAnchors(
    line: Point[], spacing: number, maxAngle: number, shapedText: Shape | null,
    shapedIcon: Shape | null, glyphSize: number, boxScale: number, overscaling: number,
    tileExtent: number
  ): Point[];
  export function getCenterAnchor(
    line: Point[], maxAngle: number, shapedText: Shape | null, shapedIcon: Shape | null,
    glyphSize: number, boxScale: number
  ): Point | undefined;
}
declare module '@maplibre-test/unicode-properties' {
  export function codePointAllowsIdeographicBreaking(codePoint: number): boolean;
}

declare module '@maplibre-test/shaping' {
  type Glyphs = Record<string, {metrics: {advance: number}}>;
  export function shapeText(
    text: {sections: object[]}, glyphMap: Record<string, {default: Glyphs}>, glyphPositions: object,
    imagePositions: object, defaultFontStack: string, maxWidth: number, lineHeight: number,
    textAnchor: string, textJustify: string, spacing: number, translate: [number, number],
    writingMode: number, allowVerticalPlacement: boolean, layoutTextSize: number,
    layoutTextSizeThisZoom: number
  ): {positionedLines: {positionedGlyphs: {x: number; vertical: boolean; grapheme: string}[]}[]} | false;
  type FittedIcon = {
    top: number; right: number; bottom: number; left: number; image: object;
    collisionPadding?: [number, number, number, number];
  };
  export function fitIconToText(
    shapedIcon: FittedIcon, shapedText: object, textFit: string,
    padding: [number, number, number, number], iconOffset: [number, number], fontScale: number,
    iconScale: number
  ): FittedIcon;
}
declare module '@maplibre-test/writing-mode' {
  export const WritingMode: {horizontal: number; vertical: number};
}
declare module '@maplibre-test/zoom-history' {
  export class ZoomHistory {
    lastIntegerZoom: number;
    lastIntegerZoomTime: number;
    update(zoom: number, now: number): boolean;
  }
}
declare module '@maplibre-test/evaluation-parameters' {
  import type {ZoomHistory} from '@maplibre-test/zoom-history';
  export class EvaluationParameters {
    constructor(
      zoom: number,
      options?: {now: number; fadeDuration: number; zoomHistory: ZoomHistory; transition: object}
    );
    getCrossfadeParameters(): {fromScale: number; toScale: number; t: number};
  }
}
declare module '@maplibre-test/properties' {
  import type {EvaluationParameters} from '@maplibre-test/evaluation-parameters';
  type CrossFaded = {from: {toString(): string}; to: {toString(): string}};
  export class CrossFadedDataDrivenProperty {
    constructor(specification: unknown, name: string);
    possiblyEvaluate(
      value: PropertyValue,
      parameters: EvaluationParameters
    ): {constantOr(value: null): CrossFaded | null};
  }
  export class CrossFadedProperty {
    constructor(specification: unknown, name: string);
    possiblyEvaluate(value: PropertyValue, parameters: EvaluationParameters): CrossFaded;
  }
  export class PropertyValue {
    constructor(
      property: CrossFadedDataDrivenProperty | CrossFadedProperty,
      value: unknown,
      rootKey: string,
      globalState: Record<string, unknown>
    );
  }
}
declare module '@maplibre-test/pattern-positions' {
  export function updatePatternPositionsInProgram(
    programConfiguration: {setConstantPatternPositions(to: unknown, from: unknown): void},
    propertyName: 'fill-pattern' | 'fill-extrusion-pattern',
    constantPattern: unknown,
    tile: {imageAtlas: {patternPositions: Record<string, unknown>}},
    layer: {getPaintProperty(name: string): unknown}
  ): void;
}
