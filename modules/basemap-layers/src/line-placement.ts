// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * Label anchors along lines, for `symbol-placement: line` and `line-center`. The placement follows
 * MapLibre GL JS (`getAnchors`, `getCenterAnchor` and `checkMaxAngle` in its symbol code): labels
 * repeat every `symbol-spacing` pixels where the line is long enough for them, and a placement is
 * skipped where the line bends more than `text-max-angle` within the label.
 *
 * Lines are given in pixels, with y pointing down. An anchor is returned as the segment it lies
 * on and its position along that segment, so the caller can interpolate the anchor in its own
 * coordinates.
 */

/** An anchor on a line: `t` along the segment from `line[segment]` to `line[segment + 1]`. */
export type LineAnchor = {
  segment: number;
  t: number;
  /** The direction of the segment, in degrees counter-clockwise from the +x axis on screen. */
  angle: number;
};

export type LineAnchorOptions = {
  /** `line` repeats labels along the line; `line-center` places one at its middle. */
  placement: 'line' | 'line-center';
  /** `symbol-spacing`: pixels between two labels of a line. */
  spacing: number;
  /** `text-max-angle`: the largest bend, in degrees, within any window of the label. */
  maxAngle: number;
  /** The label's length along the line, in pixels. */
  labelLength: number;
  /** `text-size` in pixels; the bend window is 3/5 of it, as in MapLibre. */
  textSize: number;
  /**
   * Whether the symbol has text. As in MapLibre, a symbol with only an icon has no bend window:
   * the line may bend any amount under it. With `line` placement it must still fit on the line.
   * Default: true.
   */
  hasText?: boolean;
  /**
   * Whether the line continues in a neighbouring tile. MapLibre then starts the first label half
   * a spacing in, so labels line up across tile edges, and does not fall back to the middle.
   */
  isContinued: boolean;
  /**
   * How many times larger than at its own zoom the tile, or the part of it from `splitLine`, is
   * laid out: 1, then 2 at the next zoom, 4, and so on. The first label starts this many times
   * further along the line, so labels keep their places from one zoom to the next. Default 1.
   */
  overscaling?: number;
  /**
   * Work the placement may spend, in steps along the line and vertices checked for bends. It is
   * drawn down as the placement runs; once it is spent, no further anchors are placed. Tile
   * geometry is untrusted, so callers share one budget across a tile.
   */
  budget?: LineAnchorBudget;
};

/** Remaining placement work; see `LineAnchorOptions.budget`. */
export type LineAnchorBudget = {steps: number};

/** Work one feature's line labels may spend, unless the tile's budget has less left. */
export const DEFAULT_LINE_ANCHOR_STEPS = 1e5;

/**
 * MapLibre's first label on a line that starts in this tile is placed `2 * glyphSize` pixels past
 * the label's half length, where the glyph size is the 24 px of its SDF glyphs, scaled to the text
 * size.
 */
const FIXED_EXTRA_OFFSET_EMS = 2;

function getDistance(a: number[], b: number[]): number {
  return Math.hypot(b[0] - a[0], b[1] - a[1]);
}

/** Direction from `a` to `b`, in radians counter-clockwise on screen (y down). */
function getDirection(a: number[], b: number[]): number {
  return Math.atan2(a[1] - b[1], b[0] - a[0]);
}

function getLineLength(line: number[][]): number {
  let length = 0;
  for (let i = 0; i < line.length - 1; i++) {
    length += getDistance(line[i], line[i + 1]);
  }
  return length;
}

/**
 * Whether the line bends no more than `maxAngle` (radians) within any `windowSize` pixels of the
 * `labelLength` centred on the anchor. The label must also fit on the line around the anchor.
 */
function checkMaxAngle(
  line: number[][],
  anchor: {point: number[]; segment: number},
  labelLength: number,
  windowSize: number,
  maxAngle: number,
  budget: LineAnchorBudget
): boolean {
  let point = anchor.point;
  let index = anchor.segment + 1;
  let anchorDistance = 0;

  // Move back along the line to the first vertex under the label.
  while (anchorDistance > -labelLength / 2) {
    index--;
    if (index < 0 || --budget.steps < 0) {
      return false;
    }
    anchorDistance -= getDistance(line[index], point);
    point = line[index];
  }
  if (!line[index + 1]) {
    return false;
  }
  anchorDistance += getDistance(line[index], line[index + 1]);
  index++;

  // Move forward along the label, summing the bends within the window.
  // A queue: corners leave from `oldest` rather than by `shift`, which moves every later entry.
  const recentCorners: {distance: number; angleDelta: number}[] = [];
  let oldest = 0;
  let recentAngleDelta = 0;
  while (anchorDistance < labelLength / 2) {
    const previous = line[index - 1];
    const current = line[index];
    const next = line[index + 1];
    if (!next || --budget.steps < 0) {
      return false;
    }
    let angleDelta = getDirection(previous, current) - getDirection(current, next);
    angleDelta = Math.abs(((angleDelta + 3 * Math.PI) % (Math.PI * 2)) - Math.PI);
    recentCorners.push({distance: anchorDistance, angleDelta});
    recentAngleDelta += angleDelta;
    while (anchorDistance - recentCorners[oldest].distance > windowSize) {
      recentAngleDelta -= recentCorners[oldest++].angleDelta;
    }
    if (recentAngleDelta > maxAngle) {
      return false;
    }
    index++;
    anchorDistance += getDistance(current, next);
  }
  return true;
}

function interpolate(a: number[], b: number[], t: number): number[] {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

/** The window within which bends are summed: 3/5 of the text size, or 0 for an icon alone. */
function getAngleWindowSize(options: LineAnchorOptions): number {
  return options.hasText === false ? 0 : (options.textSize * 3) / 5;
}

/** Anchors every `spacing` pixels from `offset`, where the label fits and the line is straight. */
function resample(
  line: number[][],
  offset: number,
  spacing: number,
  options: LineAnchorOptions,
  placeAtMiddle: boolean,
  budget: LineAnchorBudget
): LineAnchor[] {
  const {labelLength, isContinued} = options;
  const windowSize = getAngleWindowSize(options);
  const maxAngle = (options.maxAngle * Math.PI) / 180;
  const lineLength = getLineLength(line);
  const anchors: LineAnchor[] = [];
  let travelled = 0;
  let markedDistance = offset - spacing;

  for (let i = 0; i < line.length - 1; i++) {
    const a = line[i];
    const b = line[i + 1];
    const segmentLength = getDistance(a, b);
    if (--budget.steps < 0) {
      return anchors;
    }
    while (segmentLength > 0 && markedDistance + spacing < travelled + segmentLength) {
      if (--budget.steps < 0) {
        return anchors;
      }
      markedDistance += spacing;
      const t = (markedDistance - travelled) / segmentLength;
      const fits =
        markedDistance - labelLength / 2 >= 0 && markedDistance + labelLength / 2 <= lineLength;
      if (
        fits &&
        (!windowSize ||
          checkMaxAngle(
            line,
            {point: interpolate(a, b, t), segment: i},
            labelLength,
            windowSize,
            maxAngle,
            budget
          ))
      ) {
        anchors.push({segment: i, t, angle: (getDirection(a, b) * 180) / Math.PI});
      }
    }
    travelled += segmentLength;
  }

  // No label fits at the regular positions: try one at the middle of a line that starts and ends
  // in this tile.
  if (!placeAtMiddle && anchors.length === 0 && !isContinued) {
    return resample(line, travelled / 2, spacing, options, true, budget);
  }
  return anchors;
}

/**
 * Label anchors along a line in pixels. `line` repeats labels every `spacing` pixels, starting
 * where MapLibre starts them; `line-center` places one at the middle of the line by length. Either
 * skips a placement where the label does not fit on the line or where the line bends more than
 * `maxAngle` within the label.
 */
export function getLineAnchors(line: number[][], options: LineAnchorOptions): LineAnchor[] {
  const {labelLength, textSize} = options;
  if (
    !Array.isArray(line) ||
    line.length < 2 ||
    !line.every(isFinitePoint) ||
    ![options.spacing, options.maxAngle, labelLength, textSize].every(Number.isFinite)
  ) {
    return [];
  }
  const budget = options.budget || {steps: DEFAULT_LINE_ANCHOR_STEPS};

  if (options.placement === 'line-center') {
    const center = getLineLength(line) / 2;
    const windowSize = getAngleWindowSize(options);
    let travelled = 0;
    for (let i = 0; i < line.length - 1; i++) {
      const segmentLength = getDistance(line[i], line[i + 1]);
      if (--budget.steps < 0) {
        return [];
      }
      if (travelled + segmentLength > center) {
        const t = (center - travelled) / segmentLength;
        const anchor = {point: interpolate(line[i], line[i + 1], t), segment: i};
        const maxAngle = (options.maxAngle * Math.PI) / 180;
        // Without a bend window the middle is taken as it is: MapLibre's `getCenterAnchor` skips
        // `checkMaxAngle`, and with it the fit, then.
        const placed =
          !windowSize || checkMaxAngle(line, anchor, labelLength, windowSize, maxAngle, budget);
        return placed
          ? [{segment: i, t, angle: (getDirection(line[i], line[i + 1]) * 180) / Math.PI}]
          : [];
      }
      travelled += segmentLength;
    }
    return [];
  }

  // As in MapLibre, at least a quarter of the spacing stays free between two labels.
  let spacing = Math.max(1, options.spacing);
  if (spacing - labelLength < spacing / 4) {
    spacing = labelLength + spacing / 4;
  }
  const {overscaling = 1} = options;
  const offset = options.isContinued
    ? ((spacing / 2) * overscaling) % spacing
    : ((labelLength / 2 + FIXED_EXTRA_OFFSET_EMS * textSize) * overscaling) % spacing;
  return resample(line, offset, spacing, options, false, budget);
}

/** A part of a line inside one part of a tile, see `splitLine`. */
export type LineTilePart = {line: number[][]; box: number[]};

/**
 * Returns whether a point of `tile` belongs to its part `box`. The left and top edges belong to the
 * part. The right and bottom ones do so only at the edge of the tile, where the caller decides
 * which tile has the point.
 */
export function isInsideTilePart([x, y]: number[], box: number[], tile: number[]): boolean {
  return (
    x >= box[0] &&
    y >= box[1] &&
    (x < box[2] || (x === box[2] && x === tile[2])) &&
    (y < box[3] || (y === box[3] && y === tile[3]))
  );
}

/**
 * Estimates the steps that `splitLine` takes. At each level it reads the vertices of the line, and
 * two more for each part that the line crosses. The parts that it reads at all levels are about as many as
 * those of the last one, which it does not read.
 */
export function getSplitSteps(line: number[][], box: number[], levels: number): number {
  return levels * (line.length + 2) + 2 * getCrossedParts(line, box, levels);
}

/** About how many of the `4 ** levels` parts of `box` a line crosses. */
function getCrossedParts(line: number[][], box: number[], levels: number): number {
  const [minX, minY, maxX, maxY] = box;
  let crossed = 0;
  for (let i = 1; i < line.length; i++) {
    crossed += Math.abs(line[i][0] - line[i - 1][0]) / (maxX - minX);
    crossed += Math.abs(line[i][1] - line[i - 1][1]) / (maxY - minY);
  }
  return crossed * 2 ** levels;
}

/**
 * Estimates, on the high side, the steps that `splitLine` takes and that `getLineAnchors` then takes
 * for all the parts, with an anchor every `spacing` pixels.
 */
export function getSplitPlacementSteps(
  line: number[][],
  box: number[],
  levels: number,
  spacing: number
): number {
  const parts = getCrossedParts(line, box, levels);
  const partSize = Math.max(box[2] - box[0], box[3] - box[1]) / 2 ** levels;
  const anchors = parts * (1 + (spacing > 0 ? partSize / spacing : 0));
  return getSplitSteps(line, box, levels) + 4 * line.length + 2 * (parts + anchors);
}

/**
 * Splits `box`, a tile as `[minX, minY, maxX, maxY]`, into four equal parts, `levels` times, and
 * returns the parts of `line` in each, clipped to it. MapLibre GL JS lays labels out in such parts
 * where it draws a tile past the last zoom of its source. Only the parts that the line reaches are
 * visited, and each visit draws on `budget`.
 */
export function splitLine(
  line: number[][],
  box: number[],
  levels: number,
  budget: LineAnchorBudget,
  tile = box
): LineTilePart[] {
  if (levels <= 0) {
    return [{line, box}];
  }
  budget.steps -= line.length;
  if (budget.steps < 0) {
    return [];
  }
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of line) {
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x);
    bottom = Math.max(bottom, y);
  }
  const [minX, minY, maxX, maxY] = box;
  const x = (minX + maxX) / 2;
  const y = (minY + maxY) / 2;
  return [
    [minX, minY, x, y],
    [x, minY, maxX, y],
    [minX, y, x, maxY],
    [x, y, maxX, maxY]
  ].flatMap(part => {
    if (right < part[0] || left > part[2] || bottom < part[1] || top > part[3]) {
      return [];
    }
    // An anchor on the edge of two parts belongs to the right or lower one, so a line along it does
    // too. See `isInsideTilePart`.
    if ((left === part[2] && left < tile[2]) || (top === part[3] && top < tile[3])) {
      return [];
    }
    const isInside = left > part[0] && right < part[2] && top > part[1] && bottom < part[3];
    const lines = isInside ? [line] : clipLine(line, part);
    return lines.flatMap(clipped => splitLine(clipped, part, levels - 1, budget, tile));
  });
}

/** The lines of a feature to merge, and its label text, if it has one. */
export type MergeableLines = {text: string | null | undefined; lines: number[][][]};

/**
 * Joins lines with the same label text whose ends meet exactly, as MapLibre GL JS's `mergeLines`
 * does before it places labels along lines. Vector tiles split a street or river into many short
 * features (one per block, bridge or name change), and a label longer than each piece fits on
 * none of them; MapLibre places it on the joined line.
 *
 * Every line of a feature joins on its own, also to other lines of the same feature. Returns one
 * entry per feature: the lines left to label, or `null` when all its lines joined those of other
 * features. A joined line belongs to the feature of the line that started its chain, as in MapLibre.
 * Lines without text or vertices are never merged. The work is linear in the number of vertices.
 */
export function mergeLines(features: MergeableLines[]): (number[][][] | null)[] {
  type Chunk = {line: number[][]; next: Chunk | null};
  // `owner` is the place of the chain's first line in the results: its feature and line.
  type Chain = {first: Chunk; last: Chunk; owner: [number, number]};
  const chains: (Chain | null)[] = [];
  const results: (number[][] | null)[][] = features.map(({lines}) => lines.slice());
  // Chains by `text` and the position of their first and last vertex.
  const byStart = new Map<string, number>();
  const byEnd = new Map<string, number>();
  const key = (text: string, [x, y]: number[]) => `${x},${y},${text}`;

  const addLine = (text: string, line: number[][], feature: number, index: number) => {
    // A single vertex joins too, as in MapLibre.
    if (!Array.isArray(line) || line.length === 0) {
      return;
    }
    const startKey = key(text, line[0]);
    const endKey = key(text, line[line.length - 1]);
    const chunk: Chunk = {line, next: null};
    const before = byEnd.get(startKey);
    const after = byStart.get(endKey);

    if (before === undefined && after === undefined) {
      const chainIndex = chains.push({first: chunk, last: chunk, owner: [feature, index]}) - 1;
      byStart.set(startKey, chainIndex);
      byEnd.set(endKey, chainIndex);
      return;
    }
    results[feature][index] = null;
    if (before !== undefined && after !== undefined && before !== after) {
      // Joins the chain ending where this line starts to the one starting where it ends.
      const head = chains[before]!;
      const tail = chains[after]!;
      head.last.next = chunk;
      chunk.next = tail.first;
      head.last = tail.last;
      // Also takes out other chains that start or end at the ends of this line, as MapLibre does.
      for (const joinedKey of [startKey, endKey]) {
        byStart.delete(joinedKey);
        byEnd.delete(joinedKey);
      }
      byEnd.set(key(text, getLastPoint(tail.last.line)), before);
      chains[after] = null;
      // As in MapLibre, the joined line keeps the feature of the chain it was appended to.
      results[tail.owner[0]][tail.owner[1]] = null;
    } else if (before !== undefined) {
      const head = chains[before]!;
      head.last.next = chunk;
      head.last = chunk;
      byEnd.delete(startKey);
      byEnd.set(endKey, before);
    } else {
      const tail = chains[after!]!;
      chunk.next = tail.first;
      tail.first = chunk;
      byStart.delete(endKey);
      byStart.set(startKey, after!);
    }
  };

  features.forEach(({text, lines}, feature) => {
    if (text) {
      lines.forEach((line, index) => addLine(text, line, feature, index));
    }
  });

  for (const chain of chains) {
    if (chain && chain.first.next) {
      // Each chunk after the first repeats the vertex it shares with the previous one.
      const joined = chain.first.line.slice();
      for (let chunk: Chunk | null = chain.first.next; chunk; chunk = chunk.next) {
        for (let i = 1; i < chunk.line.length; i++) {
          joined.push(chunk.line[i]);
        }
      }
      results[chain.owner[0]][chain.owner[1]] = joined;
    }
  }
  return results.map(lines => {
    const left = lines.filter(line => line !== null);
    return left.length || !lines.length ? left : null;
  });
}

function getLastPoint(line: number[][]): number[] {
  return line[line.length - 1];
}

/**
 * The angle at which a label along a line is drawn: the line's direction, turned by 180 degrees
 * when `keepUpright` is set and the text would otherwise read upside down on a map rotated by
 * `bearing` degrees.
 */
export function getUprightAngle(angle: number, bearing: number, keepUpright: boolean): number {
  if (!keepUpright) {
    return angle;
  }
  const onScreen = ((((angle + bearing + 180) % 360) + 360) % 360) - 180;
  return Math.abs(onScreen) > 90 ? angle + 180 : angle;
}

function isFinitePoint(point: number[]): boolean {
  return Array.isArray(point) && Number.isFinite(point[0]) && Number.isFinite(point[1]);
}

/**
 * `point` with the coordinate of box `edge` (0 to 3: min x, max x, min y, max y) set exactly, as
 * rounding can leave a point clipped to that edge just inside or outside it.
 */
function snapToEdge(point: number[], edge: number, [minX, minY, maxX, maxY]: number[]): number[] {
  if (edge === 0 || edge === 1) {
    point[0] = edge === 0 ? minX : maxX;
  } else if (edge === 2 || edge === 3) {
    point[1] = edge === 2 ? minY : maxY;
  }
  return point;
}

/**
 * The parts of `line` inside `[minX, minY, maxX, maxY]`, clipped segment by segment
 * (Liang-Barsky). A line that leaves the box and comes back gives one part per stay inside.
 */
export function clipLine(line: number[][], box: number[]): number[][][] {
  const [minX, minY, maxX, maxY] = box;
  const parts: number[][][] = [];
  let part: number[][] | null = null;
  for (let i = 0; i < line.length - 1; i++) {
    const [ax, ay] = line[i];
    const [bx, by] = line[i + 1];
    const dx = bx - ax;
    const dy = by - ay;
    let t0 = 0;
    let t1 = 1;
    const edges: [number, number][] = [
      [-dx, ax - minX],
      [dx, maxX - ax],
      [-dy, ay - minY],
      [dy, maxY - ay]
    ];
    let inside = true;
    // The edges a clipped segment starts and ends on, -1 where it is not clipped.
    let startEdge = -1;
    let endEdge = -1;
    edges.forEach(([p, q], edge) => {
      if (p === 0) {
        inside = inside && q >= 0;
      } else if (p < 0 && q / p > t0) {
        t0 = q / p;
        startEdge = edge;
      } else if (p > 0 && q / p < t1) {
        t1 = q / p;
        endEdge = edge;
      }
    });
    if (!inside || t0 > t1) {
      part = null;
      continue;
    }
    const start = snapToEdge([ax + dx * t0, ay + dy * t0], startEdge, box);
    const end = snapToEdge([ax + dx * t1, ay + dy * t1], endEdge, box);
    if (!part || t0 > 0) {
      part = [start];
      parts.push(part);
    }
    part.push(end);
    if (t1 < 1) {
      part = null;
    }
  }
  return parts.filter(clipped => clipped.length > 1);
}
