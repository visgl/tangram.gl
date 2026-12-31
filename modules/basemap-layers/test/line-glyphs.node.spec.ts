// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {describe, expect, test, vi} from 'vitest';
import Point from '@mapbox/point-geometry';
import {mat4} from 'gl-matrix';
import {
  FirstPersonViewport,
  WebMercatorViewport,
  _GlobeViewport as GlobeViewport
} from '@deck.gl/core';
// MapLibre GL JS's own functions, from the source its package ships, to compare against.
import {placeGlyphAlongLine} from '@maplibre-test/projection';
import {PathInterpolator} from '@maplibre-test/path-interpolator';
import {LabelCharactersLayer} from '../src/label-text-layer';
import {GridIndex} from '../src/grid-index';
import {
  PLACEMENT_VIEWPORT_PADDING,
  TEXT_VISIBLE,
  placeSymbol,
  type PlacementSymbol
} from '../src/label-placement';
import {
  getPathCircles,
  shouldFlip,
  shouldFlipVertical,
  shouldWriteVertically,
  placeLineGlyphs,
  type LabelLine
} from '../src/line-glyphs';
import {LINE_GLYPH_STATS, MVTLabelLayer} from '../src/mvt-label-layer';
import {getSymbolReferenceDepth} from '../src/symbol-perspective-extension';
import {getTextLayerFontWeight} from '../src/text-font';
import {FALLBACK_CHARACTER_WIDTH, forgetCharacterWidths} from '../src/text-layout';

/** A bending line, in pixels at the placement zoom, drawn left to right and turning down. */
const BEND = [0, 0, 40, 4, 70, 14, 95, 32, 112, 55, 120, 80];

/** The same line drawn right to left. */
const BEND_REVERSED = Array.from({length: BEND.length / 2}, (_, i) => [
  BEND[BEND.length - 2 - i * 2],
  BEND[BEND.length - 1 - i * 2]
]).flat();

/** Glyph advance centres of a 10-glyph label 60 px long, from its anchor, as MapLibre's shaping. */
const OFFSETS = [-27, -21, -15, -9, -3, 3, 9, 15, 21, 27];

/**
 * MapLibre's placement of each glyph, in its label plane: the map plane, here the line's pixels
 * scaled by `scale` (the pitched label plane matrix of a flat, unturned map), anchored on `line`.
 */
function mapLibreGlyphs(
  line: LabelLine,
  offsets: number[],
  scale: number,
  flip: boolean,
  lineOffsetX = 0,
  lineOffsetY = 0
): (number[] | null)[] {
  const {points, segment, t} = line;
  const anchor = new Point(
    points[segment * 2] + (points[segment * 2 + 2] - points[segment * 2]) * t,
    points[segment * 2 + 1] + (points[segment * 2 + 3] - points[segment * 2 + 1]) * t
  );
  const count = points.length / 2;
  const matrix = mat4.fromScaling(mat4.create(), [scale, scale, 1]);
  const projectionContext: any = {
    getElevation: undefined,
    pitchedLabelPlaneMatrix: matrix,
    lineVertexArray: {getx: (i: number) => points[i * 2], gety: (i: number) => points[i * 2 + 1]},
    pitchWithMap: true,
    projectionCache: {
      projections: {},
      offsets: {},
      cachedAnchorPoint: undefined,
      anyProjectionOccluded: false
    },
    transform: null,
    tileAnchorPoint: anchor,
    unwrappedTileID: null,
    width: 512,
    height: 512,
    translation: [0, 0]
  };
  return offsets.map(offset => {
    const glyph = placeGlyphAlongLine(
      offset,
      lineOffsetX,
      lineOffsetY,
      flip,
      segment,
      0,
      count,
      projectionContext,
      true
    );
    // Relative to the anchor, and in deck.gl's counter-clockwise degrees.
    return glyph
      ? [
          glyph.point.x - anchor.x * scale,
          glyph.point.y - anchor.y * scale,
          (-glyph.angle * 180) / Math.PI
        ]
      : null;
  });
}

function expectSameGlyphs(
  line: LabelLine,
  scale: number,
  flip: boolean,
  lineOffsetX = 0,
  lineOffsetY = 0
): void {
  const ours = placeLineGlyphs(line, {offsets: OFFSETS, scale, flip, lineOffsetX, lineOffsetY});
  const theirs = mapLibreGlyphs(line, OFFSETS, scale, flip, lineOffsetX, lineOffsetY);
  expect(ours).not.toBeNull();
  theirs.forEach((glyph, i) => {
    expect(glyph).not.toBeNull();
    const [x, y, angle] = glyph!;
    expect(ours!.glyphs[i * 3]).toBeCloseTo(x, 3);
    expect(ours!.glyphs[i * 3 + 1]).toBeCloseTo(y, 3);
    // Angles may differ by whole turns.
    const delta = ((((ours!.glyphs[i * 3 + 2] - angle) % 360) + 540) % 360) - 180;
    expect(delta).toBeCloseTo(0, 3);
  });
}

describe('placeLineGlyphs, as MapLibre GL JS places glyphs along a line', () => {
  // The anchor partway along the third segment.
  const line = {points: BEND, segment: 2, t: 0.4};

  test('places each glyph on the bending line, turned to the segment it lands on', () => {
    expectSameGlyphs(line, 1, false);
    // The glyphs follow the bend: the last one is turned further than the first.
    const {glyphs} = placeLineGlyphs(line, {offsets: OFFSETS, scale: 1, flip: false})!;
    expect(glyphs[2]).toBeGreaterThan(-20);
    expect(glyphs[29]).toBeLessThan(-40);
  });

  test('walks the line scaled to the current zoom, with the text at its size', () => {
    expectSameGlyphs(line, 1.6, false);
    expectSameGlyphs(line, 0.8, false);
  });

  test('walks the other way when the label is turned to read upright', () => {
    expectSameGlyphs({points: BEND_REVERSED, segment: 2, t: 0.6}, 1, true);
    expectSameGlyphs(line, 1.3, true);
  });

  test('places glyphs along the line moved by text-offset', () => {
    expectSameGlyphs(line, 1, false, 4, -6);
    expectSameGlyphs(line, 1.2, true, -3, 5);
    // Moved across the bend, near a vertex.
    expectSameGlyphs({points: BEND, segment: 3, t: 0.05}, 1, false, 0, 8);
  });

  test('anchored on a vertex', () => {
    expectSameGlyphs({points: BEND, segment: 2, t: 0}, 1, false);
    expectSameGlyphs({points: BEND, segment: 2, t: 0}, 1, false, 0, -5);
  });

  test('places glyphs moved by text-offset on a line that turns straight back', () => {
    // A dead end: up the street and back, not along an axis, so that a scale gives rounding errors.
    const points = [0, 0, 21, 9, 49, 21, 21, 9, -7, -3];
    for (const scale of [1, 1.1, 1.3, 1.7]) {
      for (const [flip, lineOffsetY] of [[false, 8], [false, -8], [true, 8]] as const) {
        expectSameGlyphs({points, segment: 1, t: 0.6}, scale, flip, 0, lineOffsetY);
      }
      // No glyph is far from the anchor.
      const {glyphs} = placeLineGlyphs(
        {points, segment: 1, t: 0.6},
        {offsets: OFFSETS, scale, flip: false, lineOffsetY: 8}
      )!;
      expect(Math.max(...glyphs.filter((_, i) => i % 3 < 2).map(Math.abs))).toBeLessThan(40);
    }
  });

  test('places glyphs moved by text-offset on a line with two equal vertices', () => {
    const options = {offsets: OFFSETS, scale: 1, flip: false, lineOffsetY: 10};
    const place = (points: number[]) => placeLineGlyphs({points, segment: 0, t: 0.75}, options)!;
    const expected = place([-150, 0, 50, 0, 200, 0]);
    const {glyphs, path} = place([-150, 0, 50, 0, 50, 0, 200, 0]);
    expect(glyphs).toEqual(expected.glyphs);
    expect(path.slice(-2)).toEqual(expected.path.slice(-2));
  });

  test('places nothing when a glyph falls off the line, as MapLibre then hides the label', () => {
    const nearStart = {points: BEND, segment: 0, t: 0.3};
    expect(mapLibreGlyphs(nearStart, OFFSETS, 1, false)[0]).toBeNull();
    expect(placeLineGlyphs(nearStart, {offsets: OFFSETS, scale: 1, flip: false})).toBeNull();
    // Zoomed in, the line is longer under the same text: it fits.
    expect(placeLineGlyphs(nearStart, {offsets: OFFSETS, scale: 2.5, flip: false})).not.toBeNull();
  });

  test('gives the collision path from the first glyph to the last along the line', () => {
    const {path, glyphs} = placeLineGlyphs(line, {offsets: OFFSETS, scale: 1, flip: false})!;
    // From the first glyph, through the line's vertices under the label, to the last glyph.
    expect(path.slice(0, 2)).toEqual([glyphs[0], glyphs[1]].map(v => expect.closeTo(v, 4)));
    expect(path.slice(-2)).toEqual([glyphs[27], glyphs[28]].map(v => expect.closeTo(v, 4)));
    // Vertex 2 (70, 14) and vertex 3 (95, 32), from the anchor at (80, 21.2), in order.
    expect(path).toHaveLength(8);
    expect(path.slice(2, 6)).toEqual([-10, -7.2, 15, 10.8].map(v => expect.closeTo(v, 4)));
  });

  test('flips a label that would read right to left on screen', () => {
    const glyphs = placeLineGlyphs(line, {offsets: OFFSETS, scale: 1, flip: false})!;
    expect(shouldFlip(glyphs, 0)).toBe(false);
    expect(shouldFlip(glyphs, 180)).toBe(true);
    const reversed = placeLineGlyphs(
      {points: BEND_REVERSED, segment: 2, t: 0.6},
      {offsets: OFFSETS, scale: 1, flip: false}
    )!;
    expect(shouldFlip(reversed, 0)).toBe(true);
    // The line runs down and to the right, ~30 degrees below east: turned 90 degrees
    // counter-clockwise, it runs up and to the right on screen, and still reads left to right.
    expect(shouldFlip(glyphs, 90)).toBe(false);
    expect(shouldFlip(glyphs, -90)).toBe(true);
  });

  test('writes a label down where its line is steeper than 45 degrees on screen', () => {
    // One glyph, and several.
    for (const offsets of [[0], OFFSETS]) {
      // The line runs down, 60 degrees below east.
      const steep = placeLineGlyphs(
        {points: [0, 0, 50, 50 * Math.sqrt(3)], segment: 0, t: 0.5},
        {offsets, scale: 1, flip: false}
      )!;
      expect(shouldWriteVertically(steep, -60, 0, 1)).toBe(true);
      expect(shouldFlipVertical(steep, -60, 0)).toBe(false);
      expect(shouldWriteVertically(steep, -60, 180, 1)).toBe(true);
      expect(shouldFlipVertical(steep, -60, 180)).toBe(true);
      // 30 degrees above east, then 30 degrees below west.
      expect(shouldWriteVertically(steep, -60, 90, 1)).toBe(false);
      expect(shouldWriteVertically(steep, -60, -90, 1)).toBe(false);
      // A tilted map shortens the line down the screen: to 48 and to 40.9 degrees below east.
      expect(shouldWriteVertically(steep, -60, 0, Math.cos((50 * Math.PI) / 180))).toBe(true);
      expect(shouldWriteVertically(steep, -60, 0, Math.cos((60 * Math.PI) / 180))).toBe(false);
    }
  });

  test('takes the direction of a single glyph from the line at its anchor', () => {
    // An offset along the text moves the glyph past a bend, from 30 to 60 degrees below east.
    const line = {points: [0, 0, 50 * Math.sqrt(3), 50, 50 * Math.sqrt(3) + 50, 137], segment: 0, t: 0.95};
    const single = placeLineGlyphs(line, {offsets: [0], lineOffsetX: 24, scale: 1, flip: false})!;
    expect(single.glyphs[2]).toBeCloseTo(-60, 0);
    expect(shouldWriteVertically(single, -30, 0, 1)).toBe(false);
  });
});

describe('getPathCircles, as MapLibre GL JS lays collision circles along a path', () => {
  test('insets the ends by a quarter radius and spaces circles at most 2.5 radii apart', () => {
    const path = [0, 0, 30, 10, 60, 40, 70, 80];
    for (const radius of [3, 7, 40, 200]) {
      const circles = getPathCircles(path, radius);
      const points = Array.from(
        {length: path.length / 2},
        (_, i) => new Point(path[i * 2], path[i * 2 + 1])
      );
      const interpolator = new PathInterpolator(points, radius * 0.25);
      const count =
        interpolator.length <= 0.5 * radius
          ? 1
          : Math.ceil(interpolator.paddedLength / (radius * 2.5)) + 1;
      expect(circles).toHaveLength(count * 3);
      for (let i = 0; i < count; i++) {
        const point = interpolator.lerp(i / Math.max(count - 1, 1));
        expect(circles[i * 3]).toBeCloseTo(point.x, 9);
        expect(circles[i * 3 + 1]).toBeCloseTo(point.y, 9);
        expect(circles[i * 3 + 2]).toBe(radius);
      }
    }
  });

  test('spaces circles at least a pixel apart', () => {
    // MapLibre GL JS has no limit here: it would lay out 120 billion circles.
    expect(getPathCircles([0, 0, 300, 0], 1e-9)).toHaveLength(301 * 3);
  });

  test('gives circles only to the parts of a path inside a box', () => {
    const box = [0, 0, 100, 100];
    const inside = [10, 10, 50, 20, 90, 90];
    expect(getPathCircles(inside, 5, box)).toEqual(getPathCircles(inside, 5));
    // This path leaves the box on the right, and comes back.
    const path = [50, 20, 150, 20, 150, 60, 50, 60];
    expect(getPathCircles(path, 5, box)).toEqual([
      ...getPathCircles([50, 20, 100, 20], 5),
      ...getPathCircles([100, 60, 50, 60], 5)
    ]);
    expect(getPathCircles([110, 20, 150, 20], 5, box)).toEqual([]);
    expect(getPathCircles([-1e12, 50, 1e12, 50], 5, box)).toEqual(
      getPathCircles([0, 50, 100, 50], 5)
    );
  });
});

test('getPathCircles gives a label without height one circle, at the middle of its path', () => {
  expect(getPathCircles([0, 0, 20, 0], 0)).toEqual([10, 0, 0]);
});

describe('MVTLabelLayer glyphs along lines', () => {
  // A bending street in tile coordinates of a 512 px tile, drawn west to east, then east to west.
  const EAST = [
    [0.1, 0.4],
    [0.3, 0.42],
    [0.45, 0.47],
    [0.6, 0.58],
    [0.7, 0.72],
    [0.75, 0.9]
  ];
  const WEST = [...EAST].reverse();

  function lineLayer(layout: Record<string, unknown> = {}) {
    return new MVTLabelLayer({
      id: 'line-labels',
      config: {labels: true},
      zoom: 14,
      tileZoom: 14,
      tileSize: 512,
      styleLayer: {
        layout: {'text-field': '{name}', 'symbol-placement': 'line', 'text-size': 10, ...layout}
      }
    } as any);
  }

  function rowsOf(layer: MVTLabelLayer, line: number[][], name = 'Quai de Conti'): any[] {
    const feature = {geometry: {type: 'LineString', coordinates: line}, properties: {name}};
    const rows = layer.getLabelData([feature as any], false) as any[];
    layer.state = {...layer.state, labelData: rows};
    layer.context = {viewport: {zoom: 14, bearing: 0}} as any;
    return rows;
  }

  /** MapLibre's glyphs for `row`, its label `text` drawn 10 px high at `zoom`, unturned or not. */
  function expected(row: any, text: string, zoom: number, flip: boolean) {
    const width = FALLBACK_CHARACTER_WIDTH * 10;
    const count = Array.from(text).length;
    const offsets = Array.from({length: count}, (_, i) => (i + 0.5 - count / 2) * width);
    const {points, segment, t} = row.line;
    return mapLibreGlyphs({points, segment, t}, offsets, 2 ** (zoom - 14), flip);
  }

  test('places every glyph of a row as MapLibre does, at the zoom of the view', () => {
    const layer = lineLayer();
    const rows = rowsOf(layer, EAST);
    expect(rows.length).toBeGreaterThan(0);
    for (const zoom of [14, 14.5]) {
      for (const row of rows) {
        const {glyphs} = layer.getLineGlyphs(row, {zoom}, 0, 'style')!;
        expected(row, 'Quai de Conti', zoom, false).forEach((glyph, i) => {
          expect(glyph).not.toBeNull();
          expect(glyphs[i * 4]).toBeCloseTo(glyph![0], 3);
          expect(glyphs[i * 4 + 1]).toBeCloseTo(glyph![1], 3);
          expect(glyphs[i * 4 + 2]).toBeCloseTo(glyph![2], 3);
          expect(glyphs[i * 4 + 3]).toBe(1);
        });
      }
    }
  });

  test('writes a label down along a bent, steep line as MapLibre does', () => {
    const down = [
      [0.4, 0.1],
      [0.42, 0.3],
      [0.47, 0.45],
      [0.5, 0.6],
      [0.48, 0.9]
    ];
    const count = 9;
    const size = 10;
    for (const line of [down, [...down].reverse()]) {
      const layer = lineLayer({'symbol-placement': 'line-center'});
      const [row] = rowsOf(layer, line, '東京都12号線大手町'.slice(0, count));
      const {glyphs} = layer.getLineGlyphs(row, {zoom: 14}, 0, 'style')!;
      const {points, segment, t} = row.line;
      // Each character takes an em. It is turned about the middle of its own advance, on the line,
      // and drawn 10 / 24 em from its start.
      const offsets = Array.from({length: count}, (_, i) => (i - (count - 1) / 2) * size);
      const shift = (10 / 24 - FALLBACK_CHARACTER_WIDTH / 2) * size;
      mapLibreGlyphs({points, segment, t}, offsets, 1, line !== down).forEach((glyph, i) => {
        const [x, y, angle] = glyph!;
        const radians = (angle * Math.PI) / 180;
        expect(glyphs[i * 4]).toBeCloseTo(x + shift * Math.cos(radians), 3);
        expect(glyphs[i * 4 + 1]).toBeCloseTo(y - shift * Math.sin(radians), 3);
        expect(glyphs[i * 4 + 2]).toBeCloseTo(angle + 90, 3);
      });
      // The first character is at the top, whichever way the line runs.
      expect(glyphs[1]).toBeLessThan(glyphs[(count - 1) * 4 + 1]);
    }
  });

  test('writes a label down that is longer than its horizontal text along a folded line', () => {
    // The line goes down, up through its middle, and down again: the horizontal text ends on the
    // way up, and the vertical text, which has twice its length, ends below its start.
    const line = [
      [-20, -60],
      [0, 25],
      [4, -25],
      [24, 60]
    ].map(([x, y]) => [0.5 + x / 512, 0.5 + y / 512]);
    const layer = lineLayer({'symbol-placement': 'line-center', 'text-max-angle': 180});
    const [row] = rowsOf(layer, line, `東${'1'.repeat(17)}`);
    const {glyphs} = layer.getLineGlyphs(row, {zoom: 14}, 0, 'style')!;
    expect(glyphs[1]).toBeLessThan(glyphs[17 * 4 + 1] - 50);
  });

  test('knows how much a view shortens a line down the screen', () => {
    const slope = 1.6;
    const line = [-0.1, 0.1].map(x => [0.5 + x, 0.5 + x * slope]);
    const layer = lineLayer({'symbol-placement': 'line-center'});
    const [row] = rowsOf(layer, line, '東京');
    const isVertical = (viewport: object) => {
      const {glyphs} = layer.getLineGlyphs(row, viewport, 0, 'style')!;
      return Math.abs(glyphs[2] - 90 + (Math.atan(slope) * 180) / Math.PI) < 1;
    };
    // The pitch of a map is 0 for a view straight down.
    expect(isVertical({zoom: 14, pitch: 30})).toBe(true);
    expect(isVertical({zoom: 14, pitch: 60})).toBe(false);
    // That of a first-person view is 90 there, and 0 at the horizon.
    const isVerticalInFirstPerson = (pitch: number) =>
      isVertical(
        Object.assign(Object.create(FirstPersonViewport.prototype), {
          isGeospatial: true,
          zoom: 14,
          pitch
        })
      );
    expect(isVerticalInFirstPerson(60)).toBe(true);
    expect(isVerticalInFirstPerson(30)).toBe(false);
  });

  test('places the glyphs again at a step of the pitch, also without perspective', () => {
    const layer = lineLayer();
    rowsOf(layer, EAST);
    const {getLineGlyphKey} = layer.getLineGlyphProps();
    const getKey = (pitch: number) =>
      getLineGlyphKey!(
        new WebMercatorViewport({
          width: 100,
          height: 100,
          longitude: 0,
          latitude: 0,
          zoom: 14,
          orthographic: true,
          pitch
        })
      );
    expect(getKey(60)).not.toBe(getKey(0));
    // Not at each change of the pitch.
    expect(getKey(61)).toBe(getKey(60));
  });

  test('places a label that can be written down by the length of its vertical text', () => {
    // Five ems down a line, and less across it, where the digits are narrow. The line is 46 px long.
    const line = [
      [0.5, 0.5],
      [0.5 + 46 / 512, 0.5]
    ];
    const count = (layout = {}) =>
      rowsOf(lineLayer({'symbol-placement': 'line-center', ...layout}), line, '国道12号').length;
    expect(count()).toBe(0);
    // This text is never written down.
    expect(count({'text-keep-upright': false})).toBe(1);
    expect(count({'text-rotation-alignment': 'viewport'})).toBe(1);
  });

  test('turns a westward label around to read upright, as MapLibre, unless keep-upright is off', () => {
    const layer = lineLayer();
    const [row] = rowsOf(layer, WEST);
    const {glyphs} = layer.getLineGlyphs(row, {zoom: 14}, 0, 'style')!;
    expected(row, 'Quai de Conti', 14, true).forEach((glyph, i) => {
      expect(glyphs[i * 4]).toBeCloseTo(glyph![0], 3);
      expect(glyphs[i * 4 + 1]).toBeCloseTo(glyph![1], 3);
    });
    // Read left to right: the first glyph is left of the last.
    expect(glyphs[0]).toBeLessThan(glyphs[glyphs.length - 4]);
    // At bearing 180 the eastward label reads right to left, and turns.
    const east = lineLayer();
    const [eastRow] = rowsOf(east, EAST);
    const turned = east.getLineGlyphs(eastRow, {zoom: 14}, 180, 'style')!.glyphs;
    expect(turned[0]).toBeGreaterThan(turned[turned.length - 4]);
    const fixed = lineLayer({'text-keep-upright': false});
    const [fixedRow] = rowsOf(fixed, WEST);
    const unturned = fixed.getLineGlyphs(fixedRow, {zoom: 14}, 0, 'style')!.glyphs;
    expect(unturned[0]).toBeGreaterThan(unturned[unturned.length - 4]);
    // `text-keep-upright` is part of the style the glyphs are cached for.
    expect(fixed.getLineGlyphStyleKey()).not.toBe(layer.getLineGlyphStyleKey());
  });

  test('hides a label whose glyphs do not all fit on the line at the zoom of the view', () => {
    const layer = lineLayer();
    const [row] = rowsOf(layer, EAST);
    // Zoomed out, the line is shorter under the same text.
    const {glyphs, path} = layer.getLineGlyphs(row, {zoom: 12}, 0, 'style')!;
    expect(path).toBeNull();
    expect(Array.from({length: glyphs.length / 4}, (_, i) => glyphs[i * 4 + 3])).toEqual(
      Array(glyphs.length / 4).fill(-1)
    );
  });

  test('hides a label that must turn but does not fit turned, and keeps its unturned circles', () => {
    // Anchored left, the text runs from its anchor along the line; turned, it runs back from it.
    const layer = lineLayer({'text-anchor': 'left'});
    const [row] = rowsOf(layer, WEST);
    // Anchored near the start of a westward line: it fits along the line, not back from it.
    const nearStart = {...row, line: {...row.line, segment: 0, t: 0.1}};
    const width = FALLBACK_CHARACTER_WIDTH * 10;
    const offsets = Array.from({length: 'Quai de Conti'.length}, (_, i) => (i + 0.5) * width);
    expect(mapLibreGlyphs(nearStart.line, offsets, 1, false)).not.toContain(null);
    expect(mapLibreGlyphs(nearStart.line, offsets, 1, true)).toContain(null);
    // At bearing 180 it reads left to right unturned, and is drawn.
    const unturned = layer.getLineGlyphs(nearStart, {zoom: 14}, 180, 'style')!;
    expect(unturned.path).not.toBeNull();
    expect(unturned.glyphs[3]).toBe(1);
    // At bearing 0 it must turn, and cannot: MapLibre hides its glyphs when drawing, but places it
    // by its circles along the unturned glyphs, so it still takes their room.
    const {glyphs, path} = layer.getLineGlyphs(nearStart, {zoom: 14}, 0, 'style')!;
    expect(Array.from({length: glyphs.length / 4}, (_, i) => glyphs[i * 4 + 3])).toEqual(
      Array(glyphs.length / 4).fill(-1)
    );
    expect(path).toEqual(unturned.path);

    // Placed, it collides by those circles: those of the same label drawn unturned, without
    // `text-keep-upright`, in the same view.
    const place = (labels: MVTLabelLayer) => {
      const viewport = new WebMercatorViewport({
        width: 400,
        height: 200,
        longitude: 0,
        latitude: 0,
        zoom: 14
      });
      labels.state = {...labels.state, labelData: [{...nearStart}]};
      labels.context = {viewport, device: {type: 'webgl'}} as any;
      (labels as any).internalState = {subLayers: []};
      (labels as any).projectPosition = () => viewport.projectPosition([0, 0]);
      const out: PlacementSymbol[] = [];
      const rules = labels.getPlacementSymbols(viewport, 0, out)!;
      const padded = 2 * PLACEMENT_VIEWPORT_PADDING;
      const grid = new GridIndex(400 + padded, 200 + padded, 25);
      return {circles: out[0].text!.circles!, visible: placeSymbol(grid, out[0], rules), grid};
    };
    const hidden = place(layer);
    const drawn = place(lineLayer({'text-anchor': 'left', 'text-keep-upright': false}));
    expect(hidden.circles.length).toBeGreaterThan(0);
    expect(hidden.circles).toEqual(drawn.circles);
    expect(hidden.visible & TEXT_VISIBLE).toBe(TEXT_VISIBLE);
    const [x, y, r] = hidden.circles;
    expect(hidden.grid.hitTestCircle(x, y, r)).toBe(true);
  });

  test('places each line of a text along the line, in the middle of the label', () => {
    const layer = lineLayer({'text-field': '\nQuai\nde Conti'});
    for (const line of [EAST, WEST]) {
      const [row] = rowsOf(layer, line);
      const {glyphs} = layer.getLineGlyphs(row, {zoom: 14}, 0, 'style')!;
      const [first, second] = ['Quai', 'de Conti'].map(text =>
        expected(row, text, 14, line === WEST)
      );
      const placed = [null, ...first, null, ...second];
      expect(glyphs).toHaveLength(placed.length * 4);
      placed.forEach((glyph, i) => {
        // A line break draws nothing.
        expect(glyphs[i * 4 + 3]).toBe(glyph ? 1 : -1);
        glyph?.slice(0, 2).forEach((value, k) => {
          expect(glyphs[i * 4 + k]).toBeCloseTo(value, 3);
        });
      });
    }
  });

  test('draws rows that are not along a line straight', () => {
    expect(
      lineLayer().getLineGlyphs({position: [0, 0]} as any, {zoom: 14}, 0, 'style')
    ).toBeNull();
  });

  test.each([
    ['center', 0.5],
    ['right', 1]
  ])('places each line of a text along the line, in the middle of the text (%s)', (anchor, end) => {
    const layer = lineLayer({'text-field': 'Quai\nde Conti', 'text-anchor': anchor});
    const [row] = rowsOf(layer, EAST);
    const {glyphs} = layer.getLineGlyphs(row, {zoom: 14}, 0, 'style')!;
    expect(glyphs.length).toBe('Quai\nde Conti'.length * 4);
    const width = FALLBACK_CHARACTER_WIDTH * 10;
    // The text is as wide as its widest line, of 8 characters.
    const left = -8 * width * end;
    const offsets = [
      ...Array.from({length: 4}, (_, i) => left + (i + 2.5) * width),
      ...Array.from({length: 8}, (_, i) => left + (i + 0.5) * width)
    ];
    const drawn = [0, 1, 2, 3, 5, 6, 7, 8, 9, 10, 11, 12];
    mapLibreGlyphs(row.line, offsets, 1, false).forEach((glyph, k) => {
      for (const part of [0, 1, 2]) {
        expect(glyphs[drawn[k] * 4 + part]).toBeCloseTo(glyph![part], 3);
      }
    });
  });

  /** The glyphs of `row` in `viewport`, as a layer places them. */
  function getGlyphs(row: any, viewport: any, layout: Record<string, unknown> = {}): Float32Array {
    const layer = lineLayer(layout);
    layer.state = {} as any;
    return layer.getLineGlyphs(row, viewport, 0, 'style')!.glyphs;
  }

  /** A row on a globe. Its line is `points`, in the pixels of a map at zoom 3. */
  function globeRow(position: number[], points: number[], angle = 0): any {
    const segment = Math.floor(points.length / 4) - 1;
    const line = {points, segment, t: 0.5, zoom: 3};
    return {position, line, angle, properties: {name: 'Quai de Conti'}};
  }

  test.each([
    [0, 0],
    [40, 50],
    [-60, 15]
  ])('on a globe, places glyphs as on a map with the scale at the label (%i, %i)', (...position) => {
    const viewport: any = new GlobeViewport({
      width: 400,
      height: 400,
      longitude: 0,
      latitude: 20,
      zoom: 2.5
    });
    const row = globeRow(position, BEND);
    const glyphs = getGlyphs(row, viewport);
    // MapLibre GL JS places them on the map of the tile, which has the size of a globe at the equator
    // of the map. The text takes more of the line the farther it is.
    const m = viewport.viewProjectionMatrix;
    const [x, y, z] = viewport.projectPosition([...position, 0]);
    const depth = (m[3] * x + m[7] * y + m[11] * z + m[15]) / getSymbolReferenceDepth(viewport);
    const perspective = 0.5 + 0.5 / depth;
    const cosLatitude = Math.cos((position[1] * Math.PI) / 180);
    const zoom = Math.log2(Math.PI * viewport.scale * cosLatitude * perspective);
    // In steps of 1/32 zoom levels.
    expected(row, 'Quai de Conti', 14 + Math.round(zoom * 32) / 32 - 3, false).forEach((glyph, i) => {
      expect(glyph).not.toBeNull();
      expect(glyphs[i * 4]).toBeCloseTo(glyph![0], 3);
      expect(glyphs[i * 4 + 1]).toBeCloseTo(glyph![1], 3);
      expect(glyphs[i * 4 + 2]).toBeCloseTo(glyph![2], 3);
    });
  });

  test('on a globe, turns a label that reads from the right to the left on the screen', () => {
    const isTurned = (row: any, bearing: number, name: string) => {
      const viewport = new GlobeViewport({
        width: 400,
        height: 400,
        longitude: 10,
        latitude: 75,
        zoom: 2,
        bearing
      });
      row.properties.name = name;
      const unturned = getGlyphs(row, viewport, {'text-keep-upright': false});
      expect(unturned[3]).toBe(1);
      return Math.abs(getGlyphs(row, viewport)[2] - unturned[2]) > 1;
    };
    const east = [0, 0, 1000, 0];
    const north = [0, 0, 0, -1000];
    for (const name of ['Quai de Conti', 'Q']) {
      // In front of the pole, and behind it, where the east is to the left.
      expect(isTurned(globeRow([10, 60], east), 0, name)).toBe(false);
      expect(isTurned(globeRow([-170, 80], east), 0, name)).toBe(true);
      expect(isTurned(globeRow([10, 60], east), 180, name)).toBe(true);
      expect(isTurned(globeRow([-170, 80], east), 180, name)).toBe(false);
      // To the north, on both sides of the center.
      expect(isTurned(globeRow([-20, 60], north, 90), 0, name)).toBe(false);
      expect(isTurned(globeRow([40, 60], north, 90), 0, name)).toBe(true);
      // Straight up, whatever the rounding errors are.
      for (const latitude of [45, 50, 55, 60, 65, 70, 75]) {
        expect(isTurned(globeRow([10, latitude], north, 90), 0, name)).toBe(false);
      }
    }
  });

  test('on a globe, the end of the segment decides which way a single glyph reads', () => {
    const getTurn = (longitude: number) => {
      const viewport = new GlobeViewport({width: 400, height: 400, longitude, latitude: 75, zoom: 0});
      const position = [80, 70];
      // The line goes 30 degrees to the east of the glyph, on a map at zoom 3.
      const reach = (30 / 360) * 512 * 2 ** 3;
      const row = globeRow(position, [0, 0, 2 * reach, 0]);
      row.properties.name = 'F';
      const glyphs = getGlyphs(row, viewport);
      const [anchorX] = viewport.project(position);
      const [endX] = viewport.project([110, 70]);
      return {isTurned: Math.cos((glyphs[2] * Math.PI) / 180) < 0, isLeft: endX < anchorX};
    };
    // Near the anchor, the line goes to the right. Its end is to the left.
    expect(getTurn(0)).toEqual({isTurned: true, isLeft: true});
    expect(getTurn(60)).toEqual({isTurned: false, isLeft: false});
  });

  test('on a globe, `text-translate` decides which way a label reads', () => {
    const viewport: any = new GlobeViewport({
      width: 400,
      height: 400,
      longitude: 10,
      latitude: 75,
      zoom: 2
    });
    // Far to the east, on the other side of the pole, where the east is to the left.
    const halfOfMap = 256 * 2 ** viewport.zoom;
    const layer: any = lineLayer();
    layer.state = {};
    layer.context = {viewport, device: {type: 'webgl'}};
    const row = globeRow([10, 60], [0, 0, 1000, 0]);
    const getProps = (translate: number[]) => {
      layer.props.styleLayer.paint = {'text-translate': translate};
      return layer.getLineGlyphProps();
    };
    const isTurned = (translate: number[]) =>
      Math.cos((getProps(translate).getLineGlyphs(row, viewport)[2] * Math.PI) / 180) < 0;
    expect(isTurned([0, 0])).toBe(false);
    expect(isTurned([halfOfMap, 0])).toBe(true);
    // The characters get the new glyphs.
    expect(getProps([halfOfMap, 0]).trigger).not.toBe(getProps([0, 0]).trigger);
  });

  test('places glyphs once per zoom step and style, whatever the bearing', () => {
    const layer = lineLayer();
    const [row] = rowsOf(layer, EAST);
    const first = layer.getLineGlyphs(row, {zoom: 14.2}, 0, 'style');
    expect(layer.getLineGlyphs(row, {zoom: 14.201}, 0, 'style')).toBe(first);
    expect(layer.getLineGlyphs(row, {zoom: 14.2}, 30, 'style')).toBe(first);
    expect(layer.getLineGlyphs(row, {zoom: 14.21}, 0, 'style')).not.toBe(first);
    expect(layer.getLineGlyphs(row, {zoom: 14.21}, 0, 'other')).not.toBe(
      layer.getLineGlyphs(row, {zoom: 14.21}, 0, 'style')
    );
  });

  test('keeps the glyphs of each view: views at different zooms do not place them in turn', () => {
    const layer = lineLayer();
    const [row] = rowsOf(layer, EAST);
    const main = {id: 'main', zoom: 14};
    const mini = {id: 'mini', zoom: 10};
    const first = layer.getLineGlyphs(row, main, 0, 'style');
    const other = layer.getLineGlyphs(row, mini, 0, 'style');
    expect(other).not.toBe(first);
    const rows = LINE_GLYPH_STATS.rows;
    for (let frame = 0; frame < 3; frame++) {
      expect(layer.getLineGlyphs(row, main, 0, 'style')).toBe(first);
      expect(layer.getLineGlyphs(row, mini, 0, 'style')).toBe(other);
    }
    expect(LINE_GLYPH_STATS.rows).toBe(rows);
  });

  test('places glyphs again when the first row gives another font', () => {
    const layer = lineLayer({'text-font': ['case', ['get', 'isBold'], ['literal', ['B']], ['literal', ['A']]]});
    const getKey = (isBold: boolean) => {
      layer.state = {labelData: [{__source: {object: {properties: {isBold}}}}]} as any;
      return layer.getLineGlyphStyleKey();
    };
    expect(getKey(true)).not.toBe(getKey(false));
    expect(getKey(true)).toBe(getKey(true));
  });

  test('places glyphs again once the label font has loaded with other advances', () => {
    // A canvas whose font measures each character `width` pixels at 64px: half an em at first.
    let width = 32;
    vi.stubGlobal(
      'OffscreenCanvas',
      class {
        getContext() {
          return {font: '', measureText: () => ({width})};
        }
      }
    );
    try {
      const layer = lineLayer({'text-font': ['Font Loading In This Test']});
      const [row] = rowsOf(layer, EAST);
      const font = layer.getFont();
      const weight = getTextLayerFontWeight(font);
      const key = layer.getLineGlyphStyleKey();
      const first = layer.getLineGlyphs(row, {zoom: 14}, 0, key)!.glyphs[0];
      // Another font loads, or this one loads with the advances already measured: the same glyphs.
      forgetCharacterWidths(weight, 'Another Font');
      forgetCharacterWidths(weight, font.fontFamily);
      expect(layer.getLineGlyphStyleKey()).toBe(key);
      // The font loads with wider advances: the glyphs are placed again, further apart.
      width = 36;
      forgetCharacterWidths(weight, font.fontFamily);
      const next = layer.getLineGlyphStyleKey();
      expect(next).not.toBe(key);
      const placed = layer.getLineGlyphs(row, {zoom: 14}, 0, next)!.glyphs[0];
      expect(Math.abs(placed)).toBeGreaterThan(Math.abs(first) + 1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test('draws the glyphs placement placed after the font loads, without the layer updating', () => {
    let width = 32;
    vi.stubGlobal(
      'OffscreenCanvas',
      class {
        getContext() {
          return {font: '', measureText: () => ({width})};
        }
      }
    );
    try {
      const layer = lineLayer({'text-font': ['Font Loaded For Another Layer']});
      const [row] = rowsOf(layer, EAST);
      (layer.context as any).device = {type: 'webgl'};
      // The text sublayers' props, handed down once.
      const {getLineGlyphs, getLineGlyphKey} = layer.getLineGlyphProps();
      const viewport = {zoom: 14, bearing: 0};
      const drawn = getLineGlyphs!(row, viewport);
      expect(layer.getLineGlyphs(row, viewport, 0, layer.getLineGlyphStyleKey())!.glyphs).toBe(
        drawn
      );
      const key = getLineGlyphKey!(viewport);
      // Another layer finds the font loaded with other advances, and forgets them; this layer
      // does not update, so its sublayers keep the same props.
      width = 36;
      const font = layer.getFont();
      forgetCharacterWidths(getTextLayerFontWeight(font), font.fontFamily);
      // Placement places the glyphs again; the sublayers see a new key, and draw those glyphs.
      const placed = layer.getLineGlyphs(row, viewport, 0, layer.getLineGlyphStyleKey())!.glyphs;
      expect(placed).not.toBe(drawn);
      expect(getLineGlyphKey!(viewport)).not.toBe(key);
      expect(getLineGlyphs!(row, viewport)).toBe(placed);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test('curves line-aligned text on a flat map and on a globe on both backends', () => {
    const layer = lineLayer();
    rowsOf(layer, EAST);
    expect(layer.shouldCurveLineText({zoom: 14})).toBe(true);
    expect(layer.shouldCurveLineText({zoom: 14, projectionMode: 2})).toBe(true);
    // deck.gl v10 sets `resolution` to 0 on a globe too.
    const camera = {width: 256, height: 256, longitude: 0, latitude: 0, zoom: 2};
    const globe = new GlobeViewport(camera);
    const globeAtResolution0 = new GlobeViewport({...camera, resolution: 0});
    expect(layer.shouldCurveLineText(globe)).toBe(true);
    expect(layer.shouldCurveLineText(globeAtResolution0)).toBe(true);
    (layer.context as any).device = {type: 'webgpu'};
    expect(layer.shouldCurveLineText({zoom: 14})).toBe(true);
    expect(layer.shouldCurveLineText(globe)).toBe(true);
    const viewport = lineLayer({'text-rotation-alignment': 'viewport'});
    rowsOf(viewport, EAST);
    expect(viewport.shouldCurveLineText({zoom: 14})).toBe(false);
    const point = lineLayer({'symbol-placement': 'point'});
    expect(point.shouldCurveLineText({zoom: 14})).toBe(false);
  });

  test('on a map without a pitch, text that faces the viewer has the places of other text', () => {
    const viewport = new WebMercatorViewport({width: 400, height: 200, zoom: 14});
    const glyphs = (layout: Record<string, unknown>) => {
      const layer = lineLayer(layout);
      const [row] = rowsOf(layer, EAST);
      layer.context = {...layer.context, viewport};
      layer.projectPosition = position => viewport.projectPosition(position as number[]);
      return layer.getLineGlyphProps().getLineGlyphs?.(row, viewport);
    };
    const expected = Array.from(glyphs({})!, value => expect.closeTo(value, 3));
    expect(expected.length).toBeGreaterThan(0);
    expect(Array.from(glyphs({'text-pitch-alignment': 'viewport'})!)).toEqual(expected);
  });
});

describe('LabelCharactersLayer glyphs along lines', () => {
  function charactersLayer(props: Record<string, unknown>): any {
    const layer: any = new LabelCharactersLayer({id: 'characters', ...props} as any);
    layer.context = {viewport: {zoom: 14}, device: {type: 'webgl'}, defaultShaderModules: []};
    layer.state = {};
    return layer;
  }

  /** An attribute over rows of `counts` characters each, `size` values per character. */
  function attribute(counts: number[], size: number): any {
    const startIndices = [0];
    for (const count of counts) {
      startIndices.push(startIndices.at(-1)! + count);
    }
    const numInstances = startIndices.at(-1)!;
    return {
      size,
      numInstances,
      value: new Float32Array(numInstances * size).fill(9),
      getVertexOffset: (row: number) =>
        (row < startIndices.length ? startIndices[row] : numInstances) * size
    };
  }

  test("writes each row's glyphs at its characters, leaving rows without text alone", () => {
    const rows = [{text: 'ab'}, {text: ''}, {text: 'cde'}, {text: 'f'}];
    const glyphs = (row: any) =>
      row.text === 'ab'
        ? new Float32Array([1, 2, 3, 1, 4, 5, 6, 1])
        : row.text === 'f'
          ? null
          : new Float32Array(Array.from({length: 12}, (_, i) => 10 + i));
    const layer = charactersLayer({
      data: rows,
      getIcon: (row: any) => row.text,
      getLineGlyphs: (row: any, viewport: any) => (viewport.zoom === 14 ? glyphs(row) : null)
    });
    const target = attribute([2, 0, 3, 1], 4);
    layer.calculateInstanceLineGlyphs(target, {startRow: 0, endRow: Infinity});
    expect(Array.from(target.value)).toEqual([
      ...[1, 2, 3, 1, 4, 5, 6, 1],
      ...Array.from({length: 12}, (_, i) => 10 + i),
      // A row drawn straight: mode 0.
      ...[0, 0, 0, 0]
    ]);
  });

  test('gives each character its advance centre, about which it turns on the line', () => {
    const layer = charactersLayer({
      data: [{text: 'ab'}],
      getIcon: (row: any) => row.text,
      getIconOffsets: () => [10, 0, 30, 0],
      getLineGlyphs: () => new Float32Array(8),
      iconMapping: {a: {anchorX: 8, advance: 12}, b: {anchorX: 4, advance: 20}}
    });
    const target = attribute([2], 3);
    layer.calculateInstanceGlyphCenters(target, {startRow: 0, endRow: Infinity});
    expect(Array.from(target.value)).toEqual([10 - 8 + 6, 1, 1, 30 - 4 + 10, 1, 1]);
  });

  test('gives each character the range of the sizes of its label, after its centre', () => {
    const getCenters = (props: Record<string, unknown>) => {
      const layer = charactersLayer({
        data: [{text: 'ab', range: [0.5, 1]}, {text: 'a', range: [0.25, 0.75]}],
        getIcon: (row: any) => row.text,
        getIconOffsets: () => [10, 0, 30, 0],
        iconMapping: {},
        ...props
      });
      const target = attribute([2, 1], 3);
      layer.calculateInstanceGlyphCenters(target, {startRow: 0, endRow: Infinity});
      return {isConstant: Boolean(target.constant), values: Array.from(target.value)};
    };
    expect(getCenters({getSizeRange: (row: any) => row.range})).toEqual({
      isConstant: false,
      values: [10, 0.5, 1, 30, 0.5, 1, 10, 0.25, 0.75]
    });
    expect(getCenters({getSizeRange: [1, 1]})).toEqual({isConstant: true, values: [0, 1, 1]});
  });

  test('is a constant without glyphs along lines', () => {
    const layer = charactersLayer({data: [{text: 'ab'}], getIcon: (row: any) => row.text});
    const target = attribute([2], 4);
    layer.calculateInstanceLineGlyphs(target, {startRow: 0, endRow: Infinity});
    expect(target.constant).toBe(true);
  });

  test('turns curved glyphs about their centres in the vertex shader', () => {
    const {vs} = charactersLayer({}).getShaders();
    expect(vs).toContain('in vec4 instanceLineGlyphs;');
    expect(vs).toContain('pixelOffset.x -= instanceGlyphCenters.x;');
    expect(vs).toContain('rotate_by_angle(pixelOffset, instanceLineGlyphs.z)');
    expect(vs).toContain('if (instanceLineGlyphs.w > 0.0)');
    expect(vs).toContain('if (instanceLineGlyphs.w < -0.5)');
    const webgpu = new (LabelCharactersLayer as any)({id: 'characters'});
    webgpu.context = {viewport: {zoom: 14}, device: {type: 'webgpu'}, defaultShaderModules: []};
    const {source} = webgpu.getShaders();
    expect(source).toContain('instanceLineGlyphs: vec4<f32>');
    expect(source).toContain('pixelOffset.x -= inp.instanceGlyphCenters.x;');
    expect(source).toContain('rotate_by_angle(pixelOffset, inp.instanceLineGlyphs.z)');
    expect(source).toContain('inp.instanceLineGlyphs.w < -0.5');
  });
});
