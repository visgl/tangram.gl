// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// deck.gl-community
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * Glyphs of a label along a line, each placed on the line and turned to the segment it lands on,
 * as MapLibre GL JS's `placeGlyphsAlongLine`, `placeFirstAndLastGlyph` and `placeGlyphAlongLine`
 * (symbol/projection.ts) place them in the label plane. For `placeLineGlyphs`, the label plane is the
 * map plane at the current zoom: the line, measured in pixels at the placement zoom, is scaled about
 * the anchor. For `placeLineGlyphsOnScreen`, it is the screen.
 *
 * Coordinates are pixels with y pointing down. Angles returned are counter-clockwise on screen, in
 * degrees, as deck.gl's `getAngle` takes them.
 */

import {isPointingLeft} from './globe-line-angle-extension';
import {clipLine} from './line-placement';

/** A line a label is placed along, and where on it the label's anchor lies. */
export type LabelLine = {
  /** The line's vertices, `x, y` pairs in pixels at the placement zoom. */
  points: ArrayLike<number>;
  /** The segment the anchor lies on: from vertex `segment` to `segment + 1`. */
  segment: number;
  /** The anchor's position along that segment, from 0 to 1. */
  t: number;
};

/** What the placement of the glyphs of a label needs of its text. */
export type LineGlyphText = {
  /**
   * Each glyph's advance centre along the label, in pixels at the current zoom, from the anchor
   * (MapLibre's `glyphOffsetArray` times the font scale).
   */
  offsets: ArrayLike<number>;
  /** The label's `text-offset` in pixels: along the line, and across it (MapLibre's `lineOffset`). */
  lineOffsetX?: number;
  lineOffsetY?: number;
};

export type LineGlyphOptions = LineGlyphText & {
  /** Pixels at the current zoom per pixel of `line.points`. */
  scale: number;
  /** Whether the label reads against the line's direction (turned upright). */
  flip: boolean;
};

export type ScreenGlyphOptions = LineGlyphText & {
  /** The size of the text on the screen, against its own size. */
  textScale: number;
  /** Whether the label turns around where it would read from the right to the left. */
  keepUpright: boolean;
  /** Whether the text is written down the line. It turns around where it would run up the screen. */
  isVertical?: boolean;
};

/** Where each glyph of a label is drawn, from the anchor, and the path its collision follows. */
export type LineGlyphs = {
  /** For each glyph: `dx, dy` in pixels from the anchor, and its angle. */
  glyphs: Float32Array;
  /**
   * The path from the first glyph to the last along the line, `x, y` pairs in pixels from the
   * anchor, as MapLibre builds the collision circles of a label along a line.
   */
  path: number[];
};

/** The glyphs of a label on the screen. */
export type ScreenGlyphs = {
  /** As `LineGlyphs.path`. Null for a single glyph that fits on the line only turned around. */
  path: number[] | null;
  /** From the first glyph of the label to its last, or along its segment for a single glyph. */
  direction: [number, number];
  /**
   * Places the glyphs, as `LineGlyphs.glyphs`. Call it one time. It gives null for a label that must
   * turn around and then does not fit on the line.
   */
  getGlyphs: () => Float32Array | null;
};

type PlacedGlyph = {x: number; y: number; angle: number};

/**
 * Places a glyph `offset` pixels along the label, or gives null where the line is too short. Adds the
 * points of the line from the anchor to the glyph to `path`.
 */
type GlyphPlacer = (offset: number, flip: boolean, path?: number[]) => PlacedGlyph | null;

/** The first and the last glyph of a label, with the path from the anchor to each. */
type LineEnds = {first: PlacedGlyph; last: PlacedGlyph; firstPath: number[]; lastPath: number[]};

/** How far the walk along a line to a glyph is, when it needs a vertex. */
type LineWalk = {
  /** 1 along the line, -1 against it. */
  direction: number;
  /** The distance from the anchor to the glyph. */
  length: number;
  /** The distance from the anchor to the previous vertex, and the place of that vertex. */
  distance: number;
  previous: [number, number];
};

/** A line in the plane where the glyphs are placed, in pixels from the anchor with y down. */
type LineProjection = {
  vertex: (index: number, walk: LineWalk) => [number, number];
  count: number;
  /** The line itself, see `LabelLine.points`. */
  points: ArrayLike<number>;
};

/** A point on the screen, in pixels from the anchor of a label with y down. */
export type ScreenPoint = {
  x: number;
  y: number;
  /** The depth of the point, 0 or less behind the camera. */
  depth: number;
  /** Whether the point is beyond the horizon of a globe. */
  occluded: boolean;
};

/** The place of the anchor of a label from itself. */
const ANCHOR: [number, number] = [0, 0];

/** An anchor this close to an end of its segment, as a part of the segment, is this vertex. */
const VERTEX_TOLERANCE = 1e-9;

/** The place of the anchor on a line, in pixels at the placement zoom. */
function getLineAnchor({points, segment, t}: LabelLine): [number, number] {
  // The direction to a vertex that is the anchor would be that of a rounding error.
  if (t < VERTEX_TOLERANCE || t > 1 - VERTEX_TOLERANCE) {
    const vertex = segment + Math.round(t);
    return [points[vertex * 2], points[vertex * 2 + 1]];
  }
  return [
    points[segment * 2] + (points[segment * 2 + 2] - points[segment * 2]) * t,
    points[segment * 2 + 1] + (points[segment * 2 + 3] - points[segment * 2 + 1]) * t
  ];
}

function getProjection(line: LabelLine, scale: number): LineProjection {
  const {points} = line;
  const [ax, ay] = getLineAnchor(line);
  return {
    vertex: index => [(points[index * 2] - ax) * scale, (points[index * 2 + 1] - ay) * scale],
    count: points.length / 2,
    points
  };
}

/**
 * The line of a label on the screen, as MapLibre GL JS's `projectLineVertexToLabelPlane` takes it there.
 * `isOccluded` is true once a glyph needed a vertex beyond the horizon of a globe.
 */
function getScreenProjection(
  line: LabelLine,
  project: (x: number, y: number) => ScreenPoint
): LineProjection & {isOccluded: boolean} {
  const {points} = line;
  const [ax, ay] = getLineAnchor(line);
  const vertices: [number, number][] = [];
  const projection = {
    count: points.length / 2,
    points,
    isOccluded: false,
    vertex: (index: number, {direction, length, distance, previous}: LineWalk): [number, number] => {
      if (vertices[index]) {
        return vertices[index];
      }
      const x = points[index * 2] - ax;
      const y = points[index * 2 + 1] - ay;
      const point = project(x, y);
      if (point.depth > 0) {
        const vertex: [number, number] = x === 0 && y === 0 ? [0, 0] : [point.x, point.y];
        vertices[index] = vertex;
        projection.isOccluded ||= point.occluded;
        return vertex;
      }
      // The vertex is behind the camera. As `projectTruncatedLineSegmentToLabelPlane`, a point of the
      // segment replaces it, just far enough for the glyph. A point before the segment gives its
      // direction on the screen.
      const before = index - direction;
      const px = distance === 0 ? 0 : points[before * 2] - ax;
      const py = distance === 0 ? 0 : points[before * 2 + 1] - ay;
      const unit = 1 / Math.hypot(px - x, py - y);
      const start = project(px + (px - x) * unit, py + (py - y) * unit);
      const [dx, dy] = [previous[0] - start.x, previous[1] - start.y];
      const reach = (length - distance + 1) / Math.hypot(dx, dy);
      return [previous[0] + dx * reach, previous[1] + dy * reach];
    }
  };
  return projection;
}

/** `transformToOffsetNormal`: the segment's normal, of length `offset * direction`. */
function getOffsetNormal(
  dx: number,
  dy: number,
  offset: number,
  direction: number
): [number, number] {
  const length = Math.hypot(dx, dy);
  if (!(length > 0)) {
    // Two equal vertices. The line goes on in the direction of the segment before them.
    return [0, 0];
  }
  const k = (offset * direction) / length;
  // `Point.perp()` is (-y, x).
  return [-dy * k, dx * k];
}

/** `findLineIntersection`: where lines a1-a2 and b1-b2 meet, or null if parallel. */
function intersectLines(
  a1: number[],
  a2: number[],
  b1: number[],
  b2: number[]
): [number, number] | null {
  const aDx = a2[0] - a1[0];
  const aDy = a2[1] - a1[1];
  const bDx = b2[0] - b1[0];
  const bDy = b2[1] - b1[1];
  const denominator = bDy * aDx - bDx * aDy;
  if (denominator === 0) {
    return null;
  }
  const ua = (bDx * (a1[1] - b1[1]) - bDy * (a1[0] - b1[0])) / denominator;
  return [a1[0] + ua * aDx, a1[1] + ua * aDy];
}

/**
 * `placeGlyphAlongLine`: walks the line from the anchor until the distance travelled equals the
 * glyph's offset, on the line moved `lineOffsetY` across it when that is set. Adds the points of its
 * way to `path`. Returns null when the glyph does not fit on the line.
 */
function placeGlyph(
  projection: LineProjection,
  anchorSegment: number,
  offsetX: number,
  lineOffsetX: number,
  lineOffsetY: number,
  flip: boolean,
  offsets: Map<number, [number, number]>,
  path?: number[]
): PlacedGlyph | null {
  const combinedOffsetX = flip ? offsetX - lineOffsetX : offsetX + lineOffsetX;
  let direction = combinedOffsetX > 0 ? 1 : -1;
  let angle = 0;
  if (flip) {
    direction *= -1;
    angle = Math.PI;
  }
  if (direction < 0) {
    angle += Math.PI;
  }
  let currentIndex = direction > 0 ? anchorSegment : anchorSegment + 1;
  let currentVertex = ANCHOR;
  let previousVertex = ANCHOR;
  let offsetIntersectionPoint: [number, number] | undefined;
  let offsetPreviousVertex: [number, number] | undefined;
  let distanceFromAnchor = 0;
  let currentSegmentDistance = 0;
  const absOffsetX = Math.abs(combinedOffsetX);
  const walk: LineWalk = {direction, length: absOffsetX, distance: 0, previous: ANCHOR};
  let segmentX = 0;
  let segmentY = 0;

  while (distanceFromAnchor + currentSegmentDistance <= absOffsetX) {
    currentIndex += direction;
    if (currentIndex < 0 || currentIndex >= projection.count) {
      return null;
    }
    distanceFromAnchor += currentSegmentDistance;
    previousVertex = currentVertex;
    offsetPreviousVertex = offsetIntersectionPoint;
    walk.distance = distanceFromAnchor;
    walk.previous = previousVertex;
    currentVertex = projection.vertex(currentIndex, walk);
    if (lineOffsetY === 0) {
      path?.push(previousVertex[0], previousVertex[1]);
      segmentX = currentVertex[0] - previousVertex[0];
      segmentY = currentVertex[1] - previousVertex[1];
    } else {
      let normal: [number, number];
      const dx = currentVertex[0] - previousVertex[0];
      const dy = currentVertex[1] - previousVertex[1];
      if (dx === 0 && dy === 0) {
        // The anchor lies on a vertex: the next segment gives the normal.
        const next = projection.vertex(currentIndex + direction, walk);
        normal = getOffsetNormal(
          next[0] - currentVertex[0],
          next[1] - currentVertex[1],
          lineOffsetY,
          direction
        );
      } else {
        normal = getOffsetNormal(dx, dy, lineOffsetY, direction);
      }
      offsetPreviousVertex ||= [previousVertex[0] + normal[0], previousVertex[1] + normal[1]];
      offsetIntersectionPoint = getOffsetIntersection(
        projection,
        currentIndex,
        normal,
        currentVertex,
        offsetPreviousVertex,
        lineOffsetY,
        walk,
        offsets
      );
      path?.push(offsetPreviousVertex[0], offsetPreviousVertex[1]);
      segmentX = offsetIntersectionPoint[0] - offsetPreviousVertex[0];
      segmentY = offsetIntersectionPoint[1] - offsetPreviousVertex[1];
    }
    currentSegmentDistance = Math.sqrt(segmentX * segmentX + segmentY * segmentY);
  }

  const k = (absOffsetX - distanceFromAnchor) / currentSegmentDistance;
  const start = offsetPreviousVertex || previousVertex;
  const x = start[0] + segmentX * k;
  const y = start[1] + segmentY * k;
  path?.push(x, y);
  return {
    x,
    y,
    angle:
      angle +
      Math.atan2(currentVertex[1] - previousVertex[1], currentVertex[0] - previousVertex[0])
  };
}

/** The largest sine of the angle between two segments of a line that turns straight back. */
const DOUBLING_BACK_TOLERANCE = 1e-6;

/**
 * `isLineDoublingBack`: whether the line turns straight back on itself at the vertex `index`. The
 * line on the map decides: in the label plane, a rounding error would give the two segments a far
 * intersection. The points here are not integers, as those of MapLibre are, hence the tolerance.
 */
function isDoublingBack(points: ArrayLike<number>, index: number, direction: number): boolean {
  const previous = index - direction;
  if (previous < 0 || previous * 2 >= points.length) {
    return false;
  }
  const next = index + direction;
  const inX = points[index * 2] - points[previous * 2];
  const inY = points[index * 2 + 1] - points[previous * 2 + 1];
  const outX = points[next * 2] - points[index * 2];
  const outY = points[next * 2 + 1] - points[index * 2 + 1];
  const dot = inX * outX + inY * outY;
  return dot < 0 && Math.abs(inX * outY - inY * outX) <= -dot * DOUBLING_BACK_TOLERANCE;
}

/** `findOffsetIntersectionPoint`, with MapLibre's per-vertex cache of offset vertices. */
function getOffsetIntersection(
  projection: LineProjection,
  index: number,
  normal: [number, number],
  currentVertex: [number, number],
  offsetPreviousVertex: [number, number],
  lineOffsetY: number,
  walk: LineWalk,
  offsets: Map<number, [number, number]>
): [number, number] {
  const {direction} = walk;
  const cached = offsets.get(index);
  if (cached) {
    return cached;
  }
  const offsetCurrentVertex: [number, number] = [
    currentVertex[0] + normal[0],
    currentVertex[1] + normal[1]
  ];
  let result = offsetCurrentVertex;
  const nextIndex = index + direction;
  // At a turn straight back, the two offset segments are parallel. As in MapLibre, the glyphs then go
  // from the end of the one to the start of the other.
  if (
    nextIndex >= 0 &&
    nextIndex < projection.count &&
    !isDoublingBack(projection.points, index, direction)
  ) {
    const next = projection.vertex(nextIndex, walk);
    const nextNormal = getOffsetNormal(
      next[0] - currentVertex[0],
      next[1] - currentVertex[1],
      lineOffsetY,
      direction
    );
    const begin = [currentVertex[0] + nextNormal[0], currentVertex[1] + nextNormal[1]];
    const end = [next[0] + nextNormal[0], next[1] + nextNormal[1]];
    result = intersectLines(offsetPreviousVertex, offsetCurrentVertex, begin, end) || result;
  }
  offsets.set(index, result);
  return result;
}

/** Radians, clockwise on screen with y down, to deck.gl degrees, counter-clockwise. */
function toDeckAngle(radians: number): number {
  return (-radians * 180) / Math.PI;
}

/** Whether the anchor of a label lies on a segment of its line. */
function isOnLine({points, segment, t}: LabelLine): boolean {
  return segment >= 0 && segment * 2 + 3 < points.length && t >= 0 && t <= 1;
}

function getGlyphPlacer(
  projection: LineProjection,
  segment: number,
  {lineOffsetX = 0, lineOffsetY = 0}: LineGlyphText,
  textScale = 1
): GlyphPlacer {
  // MapLibre keeps one cache of offset vertices per label, whichever way a glyph walks: either way
  // the offset vertex is where the same two offset segments meet.
  const offsetVertices = new Map<number, [number, number]>();
  return (offset, flip, path) =>
    placeGlyph(
      projection,
      segment,
      offset * textScale,
      lineOffsetX * textScale,
      lineOffsetY * textScale,
      flip,
      offsetVertices,
      path
    );
}

/** The first and the last glyph of a label, or null when one of them does not fit on the line. */
function placeEnds(
  place: GlyphPlacer,
  offsets: ArrayLike<number>,
  flip: boolean
): LineEnds | null {
  const firstPath: number[] = [];
  const first = place(offsets[0], flip, firstPath);
  if (!first || offsets.length === 1) {
    return first && {first, last: first, firstPath, lastPath: firstPath};
  }
  const lastPath: number[] = [];
  const last = place(offsets[offsets.length - 1], flip, lastPath);
  return last && {first, last, firstPath, lastPath};
}

/** `x, y, angle` of all glyphs of a label, with its first and its last glyph. */
function placeAll(
  place: GlyphPlacer,
  offsets: ArrayLike<number>,
  flip: boolean,
  {first, last}: LineEnds
): Float32Array | null {
  const end = offsets.length - 1;
  const glyphs = new Float32Array(offsets.length * 3);
  for (let i = 0; i <= end; i++) {
    const glyph = i === 0 ? first : i === end ? last : place(offsets[i], flip);
    if (!glyph) {
      return null;
    }
    glyphs[i * 3] = glyph.x;
    glyphs[i * 3 + 1] = glyph.y;
    glyphs[i * 3 + 2] = toDeckAngle(glyph.angle);
  }
  return glyphs;
}

/**
 * The collision path of a label: the path of its first glyph reversed, then that of its last glyph,
 * without the anchor each starts from (MapLibre's `placeCollisionCircles`).
 */
function getCollisionPath({firstPath, lastPath}: LineEnds): number[] {
  const path: number[] = [];
  for (let i = firstPath.length - 2; i >= 2; i -= 2) {
    path.push(firstPath[i], firstPath[i + 1]);
  }
  for (let i = 2; i < lastPath.length; i += 2) {
    path.push(lastPath[i], lastPath[i + 1]);
  }
  return path;
}

/**
 * Places each glyph of a label along `line`, as MapLibre GL JS draws text along a line. Returns
 * null when the first or the last glyph does not fit on the line: MapLibre then hides the label.
 * `flip` is decided by the caller (see {@link shouldFlip}); MapLibre's own flip test is on screen.
 */
export function placeLineGlyphs(line: LabelLine, options: LineGlyphOptions): LineGlyphs | null {
  const {offsets, flip, scale} = options;
  if (!offsets.length || !(scale > 0) || !isOnLine(line)) {
    return null;
  }
  const place = getGlyphPlacer(getProjection(line, scale), line.segment, options);
  const ends = placeEnds(place, offsets, flip);
  const glyphs = ends && placeAll(place, offsets, flip, ends);
  return ends && glyphs && {glyphs, path: getCollisionPath(ends)};
}

/**
 * Places the glyphs of a label along `line` as the view draws the line, as MapLibre GL JS places text
 * with `text-pitch-alignment: viewport`. `project` gives the place on the screen of a point of the map,
 * in pixels at the placement zoom from the anchor of the label. All places are from this anchor.
 *
 * Returns null for a label that MapLibre does not draw: its first or its last glyph does not fit on
 * the line, or a vertex under the label is beyond the horizon of a globe.
 */
export function placeLineGlyphsOnScreen(
  line: LabelLine,
  options: ScreenGlyphOptions,
  project: (x: number, y: number) => ScreenPoint
): ScreenGlyphs | null {
  const {offsets, textScale, keepUpright, isVertical} = options;
  if (!offsets.length || !isOnLine(line)) {
    return null;
  }
  const {segment} = line;
  const start = () => {
    const projection = getScreenProjection(line, project);
    return {projection, place: getGlyphPlacer(projection, segment, options, textScale)};
  };
  const unturned = start();
  const ends = placeEnds(unturned.place, offsets, false);
  const path = ends && !unturned.projection.isOccluded ? getCollisionPath(ends) : null;
  let drawn = unturned;
  let direction: [number, number];
  if (offsets.length === 1) {
    // MapLibre turns a single glyph around before it places it: a vertex on the other side does not
    // hide it. The end of its segment decides, also beyond the horizon.
    const walk: LineWalk = {direction: 1, length: 0, distance: 0, previous: ANCHOR};
    direction = getScreenProjection(line, project).vertex(segment + 1, walk);
    drawn = start();
  } else if (ends && path) {
    direction = [ends.last.x - ends.first.x, ends.last.y - ends.first.y];
  } else {
    return null;
  }
  const flip = keepUpright && (isVertical ? direction[1] < 0 : isPointingLeft(...direction));
  return {
    path,
    direction,
    getGlyphs: () => {
      const {projection, place} = drawn;
      const drawnEnds = drawn === unturned && !flip ? ends : placeEnds(place, offsets, flip);
      // As in MapLibre GL JS, only a vertex under the first or the last glyph hides the label.
      return drawnEnds && !projection.isOccluded ? placeAll(place, offsets, flip, drawnEnds) : null;
    }
  };
}

/** A direction of the map, x right and y down, on the screen of a flat map turned by `bearing`. */
function turnToScreen(x: number, y: number, bearing: number): [number, number] {
  // A direction of the map plane is drawn turned counter-clockwise by the bearing on screen, as in
  // `getUprightAngle`.
  const radians = (bearing * Math.PI) / 180;
  const [cos, sin] = [Math.cos(radians), Math.sin(radians)];
  return [x * cos + y * sin, y * cos - x * sin];
}

/**
 * From the first glyph of a label to its last, on the screen (see `turnToScreen`). As in MapLibre, a
 * single glyph has the direction of the line at its anchor, `angle` degrees counter-clockwise.
 */
function getLabelDirection({glyphs}: LineGlyphs, angle: number, bearing: number): [number, number] {
  const last = glyphs.length - 3;
  const radians = (angle * Math.PI) / 180;
  return last > 0
    ? turnToScreen(glyphs[last] - glyphs[0], glyphs[last + 1] - glyphs[1], bearing)
    : turnToScreen(Math.cos(radians), -Math.sin(radians), bearing);
}

/**
 * MapLibre's `requiresOrientationChange` for horizontal text: whether a label of several glyphs,
 * placed unflipped, reads right to left on screen, its first glyph right of its last, on a flat map
 * turned by `bearing`.
 */
export function shouldFlip(unflipped: LineGlyphs, bearing: number): boolean {
  return getLabelDirection(unflipped, 0, bearing)[0] < 0;
}

/**
 * MapLibre's `requiresOrientationChange` for text that can also be written vertically: whether the
 * horizontal label, placed unflipped, is steeper than 45 degrees on the screen. The label is in the
 * center of the view, which shortens the map down the screen to `tilt` of its length.
 */
export function shouldWriteVertically(
  unflipped: LineGlyphs,
  angle: number,
  bearing: number,
  tilt: number
): boolean {
  const [x, y] = getLabelDirection(unflipped, angle, bearing);
  return Math.abs(y) * tilt > Math.abs(x);
}

/** As `shouldFlip`, for vertical text: whether it is written up the screen. */
export function shouldFlipVertical(unflipped: LineGlyphs, angle: number, bearing: number): boolean {
  return getLabelDirection(unflipped, angle, bearing)[1] < 0;
}

/**
 * How far apart the collision circles of a label along a line can be, as in MapLibre GL JS, but at
 * least a pixel: text without a height has only the `text-padding` for a radius.
 */
export function getCircleSpacing(radius: number): number {
  return Math.max(radius * 2.5, 1);
}

/**
 * Collision circles along a path on screen, as MapLibre GL JS's `placeCollisionCircles` lays them
 * out with its `PathInterpolator`: the path's ends inset by a quarter radius, circles at most
 * `getCircleSpacing` apart, and one circle on a path shorter than half a radius (or at the middle
 * of the path for a radius of 0). With `box`, only the parts of the path inside
 * `[minX, minY, maxX, maxY]` have circles. Returns `x, y, radius` triples.
 */
export function getPathCircles(
  path: ArrayLike<number>,
  radius: number,
  box?: number[]
): number[] {
  const count = path.length / 2;
  if (box) {
    let isInside = true;
    for (let i = 0; i < count; i++) {
      const [x, y] = [path[i * 2], path[i * 2 + 1]];
      isInside &&= x >= box[0] && y >= box[1] && x <= box[2] && y <= box[3];
    }
    if (!isInside) {
      const points = Array.from({length: count}, (_, i) => [path[i * 2], path[i * 2 + 1]]);
      return clipLine(points, box).flatMap(part => getPathCircles(part.flat(), radius));
    }
  }
  if (!count) {
    return [];
  }
  const distances = [0];
  for (let i = 1; i < count; i++) {
    distances[i] =
      distances[i - 1] +
      Math.hypot(path[i * 2] - path[i * 2 - 2], path[i * 2 + 1] - path[i * 2 - 1]);
  }
  const length = distances[count - 1];
  const padding = Math.min(radius * 0.25, length * 0.5);
  const paddedLength = length - padding * 2;
  // A label without height has one circle, at the middle of its path.
  const circleCount =
    !(radius > 0) || length <= 0.5 * radius
      ? 1
      : Math.ceil(paddedLength / getCircleSpacing(radius)) + 1;
  const circles: number[] = [];
  for (let k = 0; k < circleCount; k++) {
    const t = circleCount === 1 && !(radius > 0) ? 0.5 : k / Math.max(circleCount - 1, 1);
    if (count === 1) {
      circles.push(path[0], path[1], radius);
      continue;
    }
    const target = t * paddedLength + padding;
    let index = 1;
    while (distances[index] < target && index < count - 1) {
      index++;
    }
    const segment = distances[index] - distances[index - 1];
    const u = segment > 0 ? (target - distances[index - 1]) / segment : 0;
    circles.push(
      path[index * 2 - 2] * (1 - u) + path[index * 2] * u,
      path[index * 2 - 1] * (1 - u) + path[index * 2 + 1] * u,
      radius
    );
  }
  return circles;
}
