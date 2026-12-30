// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {LayerExtension, log} from '@deck.gl/core';
import type {Layer, LayerProps, UpdateParameters} from '@deck.gl/core';
import type {Device} from '@luma.gl/core';
import {createDataTable, writeDataTable} from './data-table';
import type {DataTable} from './data-table';
import {
  createSegmentAttributeUpdate,
  getAccessorValue,
  updateSharedConstants
} from './line-metrics';
import {isPathLayer} from './line-path-style-extension';
import {lineSegmentPositionPlugin} from './line-segment-position';
import {createLineDashWGSL} from './line-style-wgsl';
import {
  DEFAULT_PATTERN_FADE_DURATION,
  type PatternCrossfade,
  type PatternFadeClock,
  defaultPatternFadeClock,
  getViewCrossfade
} from './pattern-crossfade';
import {getCommonUnitScale} from './projected-viewport';
import {createShaderInjectionPlugin} from './shader-injection-plugin';
import {requestFadeFrame} from './terrain-cover';

/** The most dashes that a pattern can store before it draws as one dash and one gap. */
export const MAX_DASH_INTERVALS = 32;
/** The table holds two rows in one 32-bit float, which is exact up to `MAX_DASH_ROWS ** 2`. */
const MAX_DASH_ROWS = 4096;
const TABLE_WIDTH = 1 + MAX_DASH_INTERVALS / 2;

type DashPattern = {
  /** The start and the end of each dash, in half line widths. */
  intervals: readonly (readonly [number, number])[];
  period: number;
  /** The length of the dashes of one period. */
  dashLength: number;
  /** The rows of the patterns at the integer zoom below and above, which this one fades from. */
  neighbors: readonly [number, number];
};

/** The dash and gap lengths of a line without gaps. It has the row 0. */
const SOLID_LENGTHS: readonly number[] = [1, 0];

const patternRows = new Map<string, number>();
const patterns: DashPattern[] = [];
const patternTables = new WeakMap<Device, {table: DataTable; rows: number}>();
let warnedAboutFullAtlas = false;

function createDashPattern(lengths: readonly number[]): Omit<DashPattern, 'neighbors'> {
  const intervals: [number, number][] = [];
  let period = 0;
  let dashLength = 0;
  for (const [index, length] of lengths.entries()) {
    const end = period + 2 * length;
    if (index % 2 === 0) {
      intervals.push([period, end]);
      dashLength += 2 * length;
    }
    period = end;
  }
  return {intervals, period, dashLength};
}

/**
 * Registers a pattern, given by the lengths of its dashes and gaps in line widths, and returns its
 * stable row in the atlas. `neighbors` are the rows of the patterns at the integer zoom below and
 * above, if they differ: the pattern fades from them. When the atlas is full, a new pattern gets the
 * row of the pattern that is the most like it.
 */
export function getDashPatternRow(
  lengths: readonly number[],
  neighbors?: readonly [number, number]
): number {
  const key = [...lengths, ...(neighbors ? ['from', ...neighbors] : [])].join(',');
  const existing = patternRows.get(key);
  if (existing !== undefined) {
    return existing;
  }
  const row = patterns.length;
  if (row < MAX_DASH_ROWS) {
    patterns.push({...createDashPattern(lengths), neighbors: neighbors ?? [row, row]});
    patternRows.set(key, row);
    return row;
  }
  if (!warnedAboutFullAtlas) {
    warnedAboutFullAtlas = true;
    log.warn(
      `[BasemapLayer] The dash atlas holds ${MAX_DASH_ROWS} patterns. A new line-dasharray draws as the pattern that is the most like it.`
    )();
  }
  return neighbors ? getDashPatternRow(lengths) : getClosestRow(createDashPattern(lengths));
}

/** The row of the pattern with the nearest period and length of dashes. */
function getClosestRow({period, dashLength}: Pick<DashPattern, 'period' | 'dashLength'>): number {
  let closest = 0;
  let least = Infinity;
  for (const [row, pattern] of patterns.entries()) {
    const difference =
      Math.abs(pattern.period - period) + Math.abs(pattern.dashLength - dashLength);
    if (difference < least) {
      closest = row;
      least = difference;
    }
  }
  return closest;
}

getDashPatternRow(SOLID_LENGTHS);

/** The pattern of an atlas row, in half line widths. */
export function getDashPattern(row: number): DashPattern | undefined {
  return patterns[row];
}

/**
 * The lengths of a `line-dasharray`. An empty array or one without gaps is solid, and one with more
 * than `MAX_DASH_INTERVALS` dashes becomes one dash and one gap, of the same total lengths.
 */
function getDashLengths(dasharray: unknown): readonly number[] {
  if (!Array.isArray(dasharray)) {
    return SOLID_LENGTHS;
  }
  const totals: [number, number] = [0, 0];
  const lengths = Array.from(dasharray, (value, index) => {
    const number = Number(value);
    const length = Number.isFinite(number) ? Math.max(0, number) : 0;
    totals[index % 2] += length;
    return length;
  });
  const [dash, gap] = totals;
  // The table holds 32-bit numbers.
  const period = Math.fround(2 * (dash + gap));
  if (gap <= 0 || period === 0 || !Number.isFinite(period)) {
    return SOLID_LENGTHS;
  }
  return lengths.length > 2 * MAX_DASH_INTERVALS ? totals : lengths;
}

/**
 * The dashes of a line: half of its `line-width` at the integer zoom in pixels, which is the unit of
 * its dashes, and the atlas row of its pattern, which is 0 for a solid line.
 */
export type LineDash = [halfWidth: number, row: number];

/**
 * The dashes of a line, from its `line-width` and its `line-dasharray` at the integer zoom. `below`
 * and `above` are its `line-dasharray` at the integer zooms next to it.
 */
export function getLineDash(
  width: unknown,
  dasharray: unknown,
  below: unknown = dasharray,
  above: unknown = dasharray
): LineDash {
  const lengths = getDashLengths(dasharray);
  let row = getDashPatternRow(lengths);
  if (below !== dasharray || above !== dasharray) {
    const neighbors: [number, number] = [
      getDashPatternRow(getDashLengths(below)),
      getDashPatternRow(getDashLengths(above))
    ];
    if (neighbors.some(neighbor => neighbor !== row)) {
      row = getDashPatternRow(lengths, neighbors);
    }
  }
  return row === 0 ? [0, 0] : [Math.max(0, Number(width ?? 1)) / 2, row];
}

function getPatternTable(device: Device): DataTable {
  const previous = patternTables.get(device);
  const rows = patterns.length;
  if (previous?.rows === rows) {
    return previous.table;
  }

  const height = 2 ** Math.ceil(Math.log2(rows));
  const data = new Float32Array(TABLE_WIDTH * height * 4);
  patterns.forEach(({intervals, period, dashLength, neighbors: [below, above]}, row) => {
    const start = row * TABLE_WIDTH * 4;
    data.set([intervals.length, period, dashLength, below * MAX_DASH_ROWS + above], start);
    intervals.forEach((interval, index) => data.set(interval, start + 4 + index * 2));
  });
  const table = createDataTable(device, 'rgba32float', TABLE_WIDTH, height);
  writeDataTable(table, data);
  previous?.table.destroy();
  patternTables.set(device, {table, rows});
  return table;
}

const UNIFORMS = /* glsl */ `
layout(std140) uniform lineDashUniforms {
  float scale;
  float fromScale;
  float share;
  float cornerPixels;
} lineDash;
`;

const VS = /* glsl */ `
${UNIFORMS}
in vec4 instanceLineDashes;
// The start and the length of the segment in half line widths, the row of its pattern, and one device
// pixel of the integer zoom in half line widths.
flat out vec4 lineDash_segment;
// The place of the fragment in the segment (see lineSegment_getAlong).
out vec2 lineDash_point;
flat out vec4 lineDash_joins;
flat out vec2 lineDash_corners;
`;

const FS = /* glsl */ `
${UNIFORMS}
uniform highp sampler2D lineDash_patterns;
flat in vec4 lineDash_segment;
in vec2 lineDash_point;
flat in vec4 lineDash_joins;
flat in vec2 lineDash_corners;
// The coverage of the dashes, the part of a period that they cover, and the weight of that part:
// it replaces the coverage where a period is smaller than a pixel.
float lineDash_coverage;
float lineDash_duty;
float lineDash_dutyWeight;

/** How far a position is from an interval of a pattern: 0 inside of it. */
float lineDash_getDistance(float position, vec2 interval, float period) {
  float ahead = interval.x - position;
  float behind = position - interval.y;
  // The nearest interval can be across the seam of the period.
  return min(max(max(ahead, behind), 0.0), min(ahead, behind) + period);
}

/**
 * A pattern at a place on the line, in half line widths: the distances to the nearest dash (x) and to
 * the nearest gap (y). z is the part of the period that the dashes cover. A dash with round ends counts
 * with them, and also if its length is 0.
 */
vec3 lineDash_getPattern(
  int row, vec4 header, float start, float along, float capLength, bool isRound
) {
  float period = header.y;
  // Without the whole periods of the start, the place in the segment keeps its precision.
  float position = mod(mod(start, period) + along, period);
  float toDash = period;
  float toGap = period;
  float caps = 0.0;
  float previousEnd = 0.0;
  for (int i = 0; i < ${MAX_DASH_INTERVALS}; i++) {
    if (i >= int(header.x)) {
      break;
    }
    vec4 pair = texelFetch(lineDash_patterns, ivec2(1 + i / 2, row), 0);
    vec2 interval = i % 2 == 0 ? pair.xy : pair.zw;
    if (isRound || interval.y > interval.x) {
      toDash = min(toDash, lineDash_getDistance(position, interval, period));
    }
    if (interval.x > previousEnd) {
      toGap = min(toGap, lineDash_getDistance(position, vec2(previousEnd, interval.x), period));
      caps += min(interval.x - previousEnd, capLength);
    }
    previousEnd = interval.y;
  }
  if (period > previousEnd) {
    toGap = min(toGap, lineDash_getDistance(position, vec2(previousEnd, period), period));
    caps += min(period - previousEnd, capLength);
  }
  return vec3(toDash, toGap, clamp((header.z + caps) / period, 0.0, 1.0));
}

/**
 * How deep a place is in a dash, in periods, and below 0 how far it is from it: the value that the
 * line atlas of MapLibre holds.
 */
float lineDash_getDepth(vec3 pattern, float period, float across, bool isRound) {
  float depth;
  if (pattern.x > 0.0) {
    depth = isRound ? 1.0 - length(vec2(pattern.x, across)) : -pattern.x;
  } else {
    depth = isRound ? length(vec2(pattern.y, 1.0 - abs(across))) : pattern.y;
  }
  return clamp(depth / period, -0.5, 0.5);
}

/**
 * Sets the coverage at a position across the stroke (-1 to 1). Along the segment, the dashes end on the
 * line of the join near a corner. Beyond a cap, the pattern stays that of the end.
 */
void lineDash_update(float across, bool isRound, bool isPicking) {
  float along =
    lineDash_segment.y * lineSegment_getAlong(lineDash_point, lineDash_joins, lineDash_corners);
  // As in MapLibre, the slant of an end does not make it softer.
  float pixelSize = max(
    lineDash_segment.y * length(vec2(dFdx(lineDash_point.y), dFdy(lineDash_point.y))), 1e-4
  );
  // The caps of a dash at this place across the line.
  float capLength = isRound ? 2.0 * sqrt(max(1.0 - across * across, 0.0)) : 0.0;
  int row = int(lineDash_segment.z);
  lineDash_coverage = row < 0 ? 0.0 : 1.0;
  lineDash_duty = 1.0;
  lineDash_dutyWeight = 0.0;
  if (row <= 0) {
    return;
  }
  vec4 header = texelFetch(lineDash_patterns, ivec2(0, row), 0);
  float period = header.y;
  vec3 pattern = lineDash_getPattern(
    row, header, lineDash_segment.x, along, capLength, isRound
  );
  float depth = lineDash_getDepth(pattern, period, across, isRound);
  lineDash_duty = pattern.z;
  // The pattern that this one fades from.
  float fromScale = lineDash.fromScale;
  int fromRow = int(
    fromScale > 1.0 ? floor(header.w / ${MAX_DASH_ROWS}.0) : mod(header.w, ${MAX_DASH_ROWS}.0)
  );
  vec4 fromHeader = texelFetch(lineDash_patterns, ivec2(0, fromRow), 0);
  // A solid pattern has no ends of dashes, so its period does not count.
  float ownPeriod = header.z < period ? period : 1e9;
  float fromPeriod = fromHeader.z < fromHeader.y ? fromHeader.y : 1e9;
  // One pixel in periods.
  float pixels = pixelSize / ownPeriod;
  if (lineDash.share < 1.0) {
    vec3 from = lineDash_getPattern(
      fromRow, fromHeader, lineDash_segment.x / fromScale, along / fromScale, capLength, isRound
    );
    depth = mix(lineDash_getDepth(from, fromHeader.y, across, isRound), depth, lineDash.share);
    lineDash_duty = mix(from.z, pattern.z, lineDash.share);
    pixels = max(pixels, pixelSize / (fromScale * fromPeriod));
  }
  if (isPicking) {
    lineDash_coverage = step(0.0, depth);
    return;
  }
  // As in MapLibre, an end fades over one device pixel of the integer zoom to each side, in periods of
  // the shorter pattern, also at rest. Far from the camera, where this is less than a pixel, the end
  // fades over a pixel.
  float softness = max(lineDash_segment.w / min(ownPeriod, fromPeriod), pixels);
  lineDash_coverage = smoothstep(-softness, softness, depth);
  lineDash_dutyWeight = smoothstep(1.0, 2.0, pixels);
}
`;

const LINE_DASH_PLUGIN = createShaderInjectionPlugin({
  name: 'lineDash',
  vs: VS,
  fs: FS,
  uniformTypes: {scale: 'f32', fromScale: 'f32', share: 'f32', cornerPixels: 'f32'},
  inject: {
    'vs:#main-end': /* glsl */ `
  lineDash_point = lineSegment_point;
  lineDash_joins = lineSegment_joins;
  if (lineDash.cornerPixels == 0.0) {
    // MapLibre then adds its vertices at the sharp corner itself, so the dashes stay straight.
    lineDash_joins *= vec4(not(lineSegment_isSharp.xxyy));
  }
  lineDash_corners =
    lineSegment_getCorners(lineDash.cornerPixels / max(instanceLineDashes.y * lineDash.scale, 1e-6));
  // Without a width there is no unit for the dashes: as in MapLibre, the line does not draw.
  lineDash_segment = instanceLineDashes.z > 0.0
    ? vec4(
        instanceLineDashes.xy * lineDash.scale / instanceLineDashes.z, instanceLineDashes.w,
        1.0 / (project.devicePixelRatio * instanceLineDashes.z)
      )
    : vec4(0.0, 0.0, -instanceLineDashes.w, 0.0);
`,
    'fs:#main-start': {
      // After LineOffsetExtension.
      order: 1,
      injection: /* glsl */ `
#ifdef LINE_OFFSET_ENABLED
  float lineDash_across = lineOffset_across;
#else
  float lineDash_across = vPathPosition.x;
#endif
  lineDash_update(lineDash_across, path.capType > 0.5, bool(picking.isActive));
`
    },
    'fs:#main-end': {
      order: 1,
      injection: /* glsl */ `
  if (lineDash_segment.z != 0.0) {
    // As in MapLibre, the fades of the dash and of the stroke multiply, also at a round end.
    lineDash_coverage = mix(lineDash_coverage, lineDash_duty, lineDash_dutyWeight);
    if (lineDash_coverage <= 0.0) {
      discard;
    }
    fragColor.a *= lineDash_coverage;
  }
`
    }
  }
});
const LINE_DASH_PLUGIN_WGSL = createLineDashWGSL(TABLE_WIDTH, MAX_DASH_ROWS);

/**
 * The other dashes that a layer mixes with its own ones at a zoom: their scale, and the share of its
 * own ones. The own dashes are those of the integer zoom `dashZoom`. They fade in from those of the
 * zoom that the view came from. After the view crosses an integer zoom, a tile can wait some frames
 * for the layer of the new zoom. Until then, the own dashes fade out to the new ones, in the widths of
 * the old zoom, as the line itself. After a larger step, the dashes of the next zoom draw at the scale
 * of the new one.
 */
export function getDashFade(
  zoom: number,
  dashZoom: number,
  {zoomIn, fromScale, t}: PatternCrossfade
): {fromScale: number; share: number} {
  const step = Math.floor(zoom) - dashZoom;
  return step === 0
    ? {fromScale, share: t}
    : {fromScale: 2 ** -step, share: Math.abs(step) === 1 && zoomIn === step > 0 ? 1 - t : 0};
}

type LineDashExtensionProps = LayerProps & {
  /** `LineDash` of a path. */
  getLineDash?: LineDash | ((object: any, info: {index: number}) => LineDash);
  /** The integer zoom of the dashes. */
  lineDashZoom?: number;
  /** How far from a sharp corner the ends of the dashes are slanted, in pixels at that zoom. */
  lineDashCornerPixels?: number;
  /** How long the dashes fade after the view crosses an integer zoom, in milliseconds. */
  lineDashFadeDuration?: number;
  /** The clock of the fade. */
  lineDashFadeClock?: PatternFadeClock;
};

/**
 * Draws every dash and gap of a `line-dasharray` on the `PathLayer`s of a layer, as MapLibre GL JS
 * does.
 *
 * `getLineDash` gives half of a line's width at the integer zoom, and the atlas row of its pattern
 * (see `getLineDash`). The lengths of the pattern are in line widths at that zoom, so between
 * integer zooms the dashes scale with the map, as in MapLibre. They are measured from the start of
 * each line, by distance in the Web Mercator world. While the zoom changes, the dashes of the
 * integer zoom fade in from those of the integer zoom that the view came from, like a `*-pattern`
 * (see `getPatternCrossfade`). As MapLibre does, the shader mixes the distances to the edges of the
 * dashes, not the colors.
 *
 * The ends of the dashes are as soft as in MapLibre, and near a corner they are slanted toward the line
 * of the join (see `lineSegmentPositionPlugin`). With round caps they are semicircles, so a zero-length
 * dash draws a dot. The patterns come from a data table that the device's layers share.
 * The extension takes one vertex attribute, and deck.gl's own dashes (`PathStyleExtension`) stay off.
 */
export class LineDashExtension extends LayerExtension {
  static extensionName = 'LineDashExtension';
  static defaultProps = {
    getLineDash: {type: 'accessor', value: [0, 0]},
    lineDashZoom: 0,
    lineDashCornerPixels: 0,
    lineDashFadeDuration: DEFAULT_PATTERN_FADE_DURATION,
    lineDashFadeClock: {type: 'function', value: defaultPatternFadeClock}
  };

  /** Whether this layer can run the pattern shader. */
  isEnabled(layer: Layer): boolean {
    return isPathLayer(layer);
  }

  initializeState(this: Layer, context: unknown, extension: this) {
    if (extension.isEnabled(this)) {
      this.getAttributeManager()?.addInstanced({
        // The start and the length of a segment (see `createSegmentAttributeUpdate`), and the
        // `LineDash`.
        instanceLineDashes: {
          size: 4,
          accessor: ['getPath', 'getLineDash'],
          update: createSegmentAttributeUpdate(({start, end, phase}, row) => [
            phase + start,
            end - start,
            ...getAccessorValue(row.props.getLineDash, row)
          ]),
          noAlloc: false
        }
      });
    }
  }

  updateState(this: Layer<any>, params: UpdateParameters<Layer<any>>, extension: this) {
    if (extension.isEnabled(this)) {
      updateSharedConstants(this, params, ['getLineDash']);
    }
  }

  /** Binds the atlas of the device, with the rows registered since the last draw, and the fade. */
  draw(this: Layer<LineDashExtensionProps>, params: any, extension: this) {
    if (!extension.isEnabled(this)) {
      return;
    }
    const now = (this.props.lineDashFadeClock || defaultPatternFadeClock)();
    const {zoom, ...fade} = getViewCrossfade(this, params, now, this.props.lineDashFadeDuration);
    const dashZoom = this.props.lineDashZoom ?? 0;
    this.setShaderModuleProps({
      lineDash: {
        lineDash_patterns: getPatternTable(this.context.device),
        // From common units to pixels at the integer zoom.
        scale: 2 ** dashZoom / getCommonUnitScale(this.context.viewport),
        cornerPixels: this.props.lineDashCornerPixels,
        ...getDashFade(zoom, dashZoom, fade)
      }
    });
    if (fade.timeFactor < 1) {
      requestFadeFrame(this, params);
    }
  }

  getShaders(this: Layer, extension: this) {
    if (!extension.isEnabled(this)) {
      return {};
    }
    const plugin = this.context.device.type === 'webgpu' ? LINE_DASH_PLUGIN_WGSL : LINE_DASH_PLUGIN;
    return {plugins: [lineSegmentPositionPlugin, plugin]};
  }
}
