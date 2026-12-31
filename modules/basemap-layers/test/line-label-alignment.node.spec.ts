// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {describe, expect, test, vi} from 'vitest';
import Point from '@mapbox/point-geometry';
import {
  FirstPersonViewport,
  WebMercatorViewport,
  _GlobeViewport as GlobeViewport
} from '@deck.gl/core';
// MapLibre GL JS's own functions, from the source its package ships, to compare against.
import {placeGlyphAlongLine, updateLineLabels} from '@maplibre-test/projection';
import {POINT_GLYPH_MODE} from '../src/label-text-layer';
import {
  placeLineGlyphsOnScreen,
  type LabelLine,
  type ScreenGlyphOptions,
  type ScreenPoint
} from '../src/line-glyphs';
import {MVTLabelLayer} from '../src/mvt-label-layer';
import {getSymbolReferenceDepth} from '../src/symbol-perspective-extension';
import {FALLBACK_CHARACTER_WIDTH} from '../src/text-layout';
import {getTurnCenters} from '../src/text-sections';

// Its camera projects the points with the view of a test: `projectTileCoordinates` of the camera.
vi.mock('@maplibre-test/camera-math-factory', () => ({
  getCameraMath: () => ({
    projectTileCoordinates: (camera: any, x: number, y: number) => camera.projectTileCoordinates(x, y)
  })
}));

const [WIDTH, HEIGHT] = [500, 400];
/** `WritingMode.horizontalOnly` of MapLibre GL JS: a text without glyphs for vertical writing. */
const HORIZONTAL_ONLY = 3;

/** Takes a point of the line to the screen: pixels from the top left, y down. */
type View = (x: number, y: number) => ScreenPoint;

/** The anchor of a label on its line. */
function getAnchor({points, segment, t}: LabelLine): [number, number] {
  const interpolate = (i: number) => points[i] + (points[i + 2] - points[i]) * t;
  return [interpolate(segment * 2), interpolate(segment * 2 + 1)];
}

/** What MapLibre GL JS places the glyphs of a label on `line` with, on the screen of `view`. */
function getMapLibreContext(line: LabelLine, view: View) {
  const {points} = line;
  return {
    pitchWithMap: false,
    projectionCache: {projections: {}, offsets: {}, anyProjectionOccluded: false},
    tileAnchorPoint: new Point(...getAnchor(line)),
    lineVertexArray: {getx: (i: number) => points[i * 2], gety: (i: number) => points[i * 2 + 1]},
    projectedCamera: {
      width: WIDTH,
      height: HEIGHT,
      zoom: 0,
      cameraToCenterDistance: 1,
      projectTileCoordinates: (x: number, y: number) => {
        const point = view(x, y);
        return {
          point: new Point((point.x / WIDTH) * 2 - 1, 1 - (point.y / HEIGHT) * 2),
          signedDistanceFromCamera: point.depth,
          isOccluded: point.occluded
        };
      }
    },
    unwrappedTileID: null,
    width: WIDTH,
    height: HEIGHT,
    translation: [0, 0] as [number, number]
  };
}

type Label = Pick<ScreenGlyphOptions, 'keepUpright'> & {
  offsets: number[];
  lineOffsetX: number;
  lineOffsetY: number;
};

/**
 * The `x, y, angle` on the screen of each glyph of a label, as MapLibre GL JS draws text along a line
 * with `text-pitch-alignment: viewport`, or null for a label that it hides.
 */
function drawMapLibreLabel(line: LabelLine, label: Label, view: View): number[][] | null {
  const vertices: number[][] = [];
  let isHidden = false;
  const context = getMapLibreContext(line, view);
  const {x: anchorX, y: anchorY} = context.tileAnchorPoint;
  const symbol = {
    ...label,
    anchorX,
    anchorY,
    segment: line.segment,
    writingMode: HORIZONTAL_ONLY,
    glyphStartIndex: 0,
    numGlyphs: label.offsets.length,
    lineStartIndex: 0,
    lineLength: line.points.length / 2
  };
  const bucket = {
    // The places are in pixels of a text of this size.
    textSizeData: {kind: 'constant', layoutSize: 24},
    glyphOffsetArray: {getoffsetX: (i: number) => label.offsets[i]},
    lineVertexArray: context.lineVertexArray,
    text: {
      placedSymbolArray: {length: 1, get: () => symbol},
      dynamicLayoutVertexArray: {
        length: 0,
        clear: () => {},
        resize: () => {},
        emplaceBack: (...vertex: number[]) => vertices.push(vertex),
        float32: {
          set: () => {
            isHidden = true;
          }
        }
      },
      dynamicLayoutVertexBuffer: {updateData: () => {}}
    }
  };
  updateLineLabels(
    bucket,
    {width: WIDTH, height: HEIGHT},
    context.projectedCamera,
    true,
    null,
    null,
    false,
    label.keepUpright,
    true,
    null,
    [0, 0],
    undefined
  );
  // The four corners of a glyph have the same values.
  return isHidden ? null : vertices.filter((_, i) => i % 4 === 0);
}

/** Whether the label is drawn. Compares its glyphs, `x, y, angle` from the anchor, to those of MapLibre. */
function expectSameLabel(
  glyphs: ArrayLike<number> | null,
  expected: number[][] | null,
  anchor: {x: number; y: number}
): boolean {
  expect(glyphs === null).toBe(expected === null);
  expected?.forEach(([x, y, angle], i) => {
    expect(glyphs![i * 3]).toBeCloseTo(x - anchor.x, 2);
    expect(glyphs![i * 3 + 1]).toBeCloseTo(y - anchor.y, 2);
    // Counter-clockwise degrees. Angles may differ by whole turns.
    const turn = (glyphs![i * 3 + 2] + (angle * 180) / Math.PI) / 360;
    expect(turn - Math.round(turn)).toBeCloseTo(0, 5);
  });
  return expected !== null;
}

function createRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

describe('placeLineGlyphsOnScreen, as MapLibre GL JS places glyphs on the screen', () => {
  /** A pitched map. What is below `y = 518` is behind the camera. */
  const view = (x: number, y: number): ScreenPoint => {
    const depth = 1.4 - y / 370;
    return {
      x: 250 + (x - 250) / depth,
      y: 80 + (0.5 * y) / depth,
      depth,
      occluded: x < 60 && y < 120
    };
  };

  test('for lines with bends, behind the camera and beyond the horizon', () => {
    const random = createRandom(7);
    const counts = {drawn: 0, hidden: 0, turned: 0, behindCamera: 0, occluded: 0};
    for (let i = 0; i < 600; i++) {
      const points: number[] = [];
      const count = 2 + Math.floor(random() * 4);
      for (let k = 0; k < count; k++) {
        points.push(random() * WIDTH, random() * 700);
      }
      const line = {points, segment: Math.floor(random() * (count - 1)), t: random()};
      const glyphCount = 1 + Math.floor(random() * 6);
      const label = {
        offsets: Array.from({length: glyphCount}, (_, k) => (k + 0.5 - glyphCount / 2) * 14),
        lineOffsetX: i % 3 ? 0 : (random() - 0.5) * 40,
        lineOffsetY: i % 3 === 1 ? 0 : (random() - 0.5) * 30,
        keepUpright: random() < 0.8
      };
      const context = getMapLibreContext(line, view);
      const {x: tileX, y: tileY} = context.tileAnchorPoint;
      const anchor = view(tileX, tileY);
      // MapLibre does not place the glyphs of labels that are far from the view.
      const isNear = Math.abs(anchor.x - WIDTH / 2) < WIDTH && Math.abs(anchor.y) < HEIGHT;
      if (anchor.depth < 0.1 || !isNear) {
        continue;
      }
      const textScale = 0.5 + 0.5 / anchor.depth;
      const project = (x: number, y: number) => {
        const point = view(tileX + x, tileY + y);
        return {...point, x: point.x - anchor.x, y: point.y - anchor.y};
      };
      const place = (offset: number) =>
        placeGlyphAlongLine(
          offset * textScale,
          label.lineOffsetX * textScale,
          label.lineOffsetY * textScale,
          false,
          line.segment,
          0,
          count,
          context,
          true
        );
      const [first, last] = [place(label.offsets[0]), place(label.offsets.at(-1)!)];
      if (first && last && glyphCount > 1 && first.point.dist(last.point) < 1e-3) {
        // At a sharp bend, two glyphs can have the same place. A rounding error then turns the label.
        continue;
      }
      const placed = placeLineGlyphsOnScreen(line, {...label, textScale}, project);
      const isDrawn = expectSameLabel(
        placed && placed.getGlyphs(),
        drawMapLibreLabel(line, label, view),
        anchor
      );

      // The circles of the label follow the line under the text before it turns.
      if (first && last && !context.projectionCache.anyProjectionOccluded) {
        const path = [...first.path.slice(1).reverse(), ...last.path.slice(1)];
        path.forEach((point, k) => {
          expect(placed!.path![k * 2]).toBeCloseTo(point.x - anchor.x, 6);
          expect(placed!.path![k * 2 + 1]).toBeCloseTo(point.y - anchor.y, 6);
        });
        expect(placed!.path).toHaveLength(path.length * 2);
      } else {
        expect(placed?.path ?? null).toBeNull();
      }

      counts[isDrawn ? 'drawn' : 'hidden']++;
      const unturned = placeLineGlyphsOnScreen(line, {...label, textScale, keepUpright: false}, project);
      counts.turned += Number(isDrawn && unturned?.getGlyphs()![2] !== placed?.getGlyphs()![2]);
      const ends = [line.segment, line.segment + 1].map(k => view(points[k * 2], points[k * 2 + 1]));
      counts.behindCamera += Number(isDrawn && ends.some(({depth}) => depth <= 0));
      counts.occluded += Number(context.projectionCache.anyProjectionOccluded);
    }
    // Each kind of label is there.
    for (const [kind, value] of Object.entries(counts)) {
      expect(value, kind).toBeGreaterThan(10);
    }
  });

  test('for a single glyph that turns away from a vertex beyond the horizon', () => {
    const line = {points: [460, 100, 40, 100], segment: 0, t: 0.5};
    const flatView = (x: number, y: number) => ({x, y, depth: 1, occluded: x > 440});
    const anchor = {x: 250, y: 100};
    const project = (x: number, y: number) => ({...flatView(anchor.x + x, 0), x, y});
    for (const keepUpright of [true, false]) {
      const label = {offsets: [0], lineOffsetX: 0, lineOffsetY: 0, keepUpright};
      const placed = placeLineGlyphsOnScreen(line, {...label, textScale: 1}, project)!;
      const expected = drawMapLibreLabel(line, label, flatView);
      expect(expectSameLabel(placed.getGlyphs(), expected, anchor)).toBe(keepUpright);
      expect(placed.path).toBeNull();
    }
  });

  test('for a line of text that reaches beyond the first and the last glyph', () => {
    // Only the vertices under the first and the last glyph can hide a label at the horizon.
    const line = {points: [20, 100, 240, 100, 260, 100, 480, 100], segment: 1, t: 0.5};
    const flatView = (x: number, y: number) => ({x, y, depth: 1, occluded: x > 440});
    const anchor = {x: 250, y: 100};
    const project = (x: number, y: number) => ({...flatView(anchor.x + x, 0), x, y});
    const label = {offsets: [0, -20, 0, 20, 0], lineOffsetX: 0, lineOffsetY: 0, keepUpright: false};
    const placed = placeLineGlyphsOnScreen(line, {...label, textScale: 1}, project)!;
    const expected = drawMapLibreLabel(line, label, flatView);
    expect(expectSameLabel(placed.getGlyphs(), expected, anchor)).toBe(true);
  });
});

describe('MVTLabelLayer text along lines', () => {
  const TEXT = 'Quai de Conti';
  const SIZE = 10;
  /** The zoom of the map whose pixels the lines are in. */
  const LINE_ZOOM = 3;
  const MAP_SIZE = 512 * 2 ** LINE_ZOOM;
  const FACING = {'text-pitch-alignment': 'viewport'};
  const UPRIGHT_GLYPHS = {'text-rotation-alignment': 'viewport-glyph'};

  const camera = {width: WIDTH, height: HEIGHT, longitude: 10, latitude: 40, zoom: 3.2};
  const flatMap = new WebMercatorViewport(camera);
  const pitchedMap = new WebMercatorViewport({...camera, pitch: 60, bearing: 35});
  const globe = new GlobeViewport({...camera, zoom: 2.5, bearing: 35});

  function createLayer(
    viewport: any,
    layout: Record<string, unknown> = {},
    paint: Record<string, unknown> = {}
  ): any {
    const layer: any = new MVTLabelLayer({
      id: 'labels',
      config: {labels: true},
      zoom: LINE_ZOOM,
      styleLayer: {
        layout: {'text-field': TEXT, 'symbol-placement': 'line', 'text-size': SIZE, ...layout},
        paint
      }
    } as any);
    layer.state = {};
    layer.context = {viewport, device: {type: 'webgl'}};
    layer.projectPosition = (position: number[]) => viewport.projectPosition(position);
    return layer;
  }

  type Row = {position: number[]; line: LabelLine & {zoom: number}; angle: number; properties: object};

  function createRow(position: number[], points: number[], segment = 0, t = 0.5): Row {
    return {position, line: {points, segment, t, zoom: LINE_ZOOM}, angle: 0, properties: {}};
  }

  /** `x, y, angle, mode` of each glyph of a row, as the text layer of `viewport` gets them. */
  function getGlyphs(
    row: Row,
    viewport: any,
    layout: Record<string, unknown> = {},
    paint: Record<string, unknown> = {}
  ): number[][] {
    const {getLineGlyphs} = createLayer(viewport, layout, paint).getLineGlyphProps();
    const values: Float32Array = getLineGlyphs(row, viewport);
    return Array.from({length: values.length / 4}, (_, i) => [...values.slice(i * 4, i * 4 + 4)]);
  }

  test.each([
    // On a map, on a pitched map, on a globe, in a first-person view and in a projected view.
    [{}, ['map', 'map', 'globe', 'map', 'straight']],
    [FACING, ['screen', 'screen', 'screen', 'straight', 'straight']],
    [UPRIGHT_GLYPHS, ['screen', 'screen', 'screen', null, null]],
    [{'text-rotation-alignment': 'viewport'}, [null, null, null, null, null]],
    [{...FACING, 'symbol-placement': 'point'}, [null, null, null, null, null]]
  ])('%o: draws the text of each view', (layout, drawings) => {
    const viewports = [
      flatMap,
      pitchedMap,
      globe,
      new FirstPersonViewport({...camera, position: [0, 0, 100]} as any),
      {projectionMode: 3}
    ];
    const layer = createLayer(flatMap, layout);
    expect(viewports.map(viewport => layer.getLineTextDrawing(viewport))).toEqual(drawings);
    expect(viewports.map(viewport => layer.shouldCurveLineText(viewport))).toEqual(
      drawings.map(drawing => drawing !== null && drawing !== 'straight')
    );
  });

  /** A point of the line of a row, as `viewport` draws it. */
  function getView({position, line}: Row, viewport: any): View {
    const [longitude, latitude] = position;
    const north = Math.asinh(Math.tan((latitude * Math.PI) / 180)) / (2 * Math.PI);
    const [anchorX, anchorY] = getAnchor(line);
    const left = (longitude / 360) * MAP_SIZE - anchorX;
    const top = -north * MAP_SIZE - anchorY;
    const m = viewport.pixelProjectionMatrix;
    return (x, y) => {
      const lat = Math.atan(Math.sinh((-2 * Math.PI * (top + y)) / MAP_SIZE));
      const [cx, cy, cz] = viewport.projectPosition([
        ((left + x) / MAP_SIZE) * 360,
        (lat * 180) / Math.PI,
        0
      ]);
      const [sx, sy, w] = [0, 1, 3].map(k => m[k] * cx + m[k + 4] * cy + m[k + 8] * cz + m[k + 12]);
      const [ex, ey, ez] = viewport.cameraPosition;
      return {
        x: sx / w,
        y: sy / w,
        depth: w / getSymbolReferenceDepth(viewport),
        occluded: viewport === globe && cx * ex + cy * ey + cz * ez < cx * cx + cy * cy + cz * cz
      };
    };
  }

  const BEND = [-150, 60, -40, 30, 0, 0, 30, -50, 140, -70];
  const TURNED_BEND = BEND.map((_, i) => BEND[BEND.length - (i % 2 ? i : i + 2)]);
  const WIDTH_OF_CHARACTER = FALLBACK_CHARACTER_WIDTH * SIZE;
  const OFFSETS = Array.from(TEXT, (_, i) => (i + 0.5 - TEXT.length / 2) * WIDTH_OF_CHARACTER);

  test.each([
    ['a pitched map', pitchedMap],
    ['a globe', globe]
  ])('places text that faces the viewer as MapLibre GL JS on %s', (_, viewport) => {
    const isTurned: boolean[] = [];
    for (const [longitude, latitude] of [[10, 40], [-20, 55], [35, 20], [20, 60]]) {
      for (const points of [BEND, TURNED_BEND]) {
        for (const offset of [0, -1.5]) {
          const row = createRow([longitude, latitude], points, 1, 0.8);
          const label = {offsets: OFFSETS, lineOffsetX: 0, lineOffsetY: offset * SIZE, keepUpright: true};
          const view = getView(row, viewport);
          const anchor = view(...getAnchor(row.line));
          const layout = {...FACING, 'text-offset': [0, offset]};
          const glyphs = getGlyphs(row, viewport, layout);
          // The shader changes the places with the size of the text.
          const textScale = 0.5 + 0.5 / anchor.depth;
          const isDrawn = expectSameLabel(
            glyphs.flatMap(([x, y, angle]) => [x * textScale, y * textScale, angle]),
            drawMapLibreLabel(row.line, label, view),
            anchor
          );
          expect(isDrawn).toBe(true);
          expect(glyphs.every(glyph => glyph[3] === 1)).toBe(true);
          const [first] = getGlyphs(row, viewport, {...layout, 'text-keep-upright': false});
          isTurned.push(Math.abs(first[2] - glyphs[0][2]) > 1);
        }
      }
    }
    expect(isTurned).toContain(true);
    expect(isTurned).toContain(false);
  });

  test.each([
    ['a map', flatMap],
    ['a pitched map', pitchedMap],
    ['a globe', globe]
  ])('keeps each glyph upright with `viewport-glyph` on %s', (_, viewport) => {
    const row = createRow([10, 40], TURNED_BEND, 1, 0.8);
    const glyphs = getGlyphs(row, viewport, UPRIGHT_GLYPHS);
    expect(glyphs).toHaveLength(TEXT.length);
    // The text still reads from the left to the right.
    expect(glyphs.at(-1)![0]).toBeGreaterThan(glyphs[0][0]);
    expect(glyphs.map(([, , angle, mode]) => [angle, mode])).toEqual(glyphs.map(() => [0, 1]));
    const facing = getGlyphs(row, viewport, FACING);
    expect(glyphs.map(glyph => glyph.slice(0, 2))).toEqual(facing.map(glyph => glyph.slice(0, 2)));
  });

  /** A line to the east, with the anchor in its middle. */
  const EASTWARD = [-200, 0, 200, 0];
  /** How far the center of a glyph is above the middle of its line of text. */
  const REACH = (17 / 24) * SIZE;

  function expectGlyphs(glyphs: number[][], expected: number[][]): void {
    // Angles may differ by whole turns.
    const values = glyphs.map(([x, y, angle, mode], i) => {
      const turns = Math.round((angle - expected[i][2]) / 360);
      return [x, y, angle - 360 * turns, mode];
    });
    expect(values).toEqual(expected.map(glyph => glyph.map(value => expect.closeTo(value, 3))));
  }

  test('`text-rotate` turns each glyph about its own center, clockwise', () => {
    const row = createRow([10, 40], EASTWARD);
    const straight = OFFSETS.map(x => [x, 0, 0, 1]);
    expectGlyphs(getGlyphs(row, flatMap), straight);
    expectGlyphs(
      getGlyphs(row, flatMap, {'text-rotate': 90}),
      straight.map(([x]) => [x - REACH, -REACH, -90, 1])
    );
    expectGlyphs(
      getGlyphs(row, flatMap, {'text-rotate': 180}),
      straight.map(([x]) => [x, -2 * REACH, -180, 1])
    );
    // Then the glyph turns to the line, here down the map.
    expectGlyphs(
      getGlyphs(createRow([10, 40], [0, -200, 0, 200]), flatMap, {'text-rotate': 180}),
      straight.map(([x]) => [2 * REACH, x, -270, 1])
    );
    // Each line of text has its own centers.
    const lines = getGlyphs(row, flatMap, {'text-field': 'a\nb', 'text-rotate': 180});
    expectGlyphs(
      [lines[0], lines[2]],
      [-0.6, 0.6].map(middle => [0, 2 * (middle * SIZE - REACH), -180, 1])
    );
  });

  test('`text-rotate` turns text that is written down its line', () => {
    const layout = {'text-field': '東京'};
    const row = createRow([10, 40], [0, -200, 0, 200]);
    // The place of a character on the line is half an em from the next one.
    const places = [-SIZE / 2, SIZE / 2];
    const straight = getGlyphs(row, flatMap, layout);
    const [shift] = straight.map(([, y], i) => y - places[i]);
    expect(Math.abs(shift)).toBeGreaterThan(0.1);
    // An upright character does not turn with the line.
    expectGlyphs(straight, places.map(y => [0, y + shift, 0, 1]));
    // The shift down the line turns too.
    for (const text of [layout, {...layout, ...FACING}]) {
      expectGlyphs(
        getGlyphs(row, flatMap, {...text, 'text-rotate': 180}),
        places.map(y => [2 * REACH, y - shift, -180, 1])
      );
    }
  });

  test('text that is written down its line has its `text-anchor` across the line', () => {
    const layout = {'text-field': '東京', 'text-anchor': 'top'};
    const row = createRow([10, 40], [0, -200, 0, 200]);
    const places = [-SIZE / 2, SIZE / 2];
    const middle = getGlyphs(row, flatMap, {'text-field': '東京'});
    const [shift] = middle.map(([, y], i) => y - places[i]);
    // The middle of the text is 0.6 em below the line, which is to the left of a line that runs down.
    // The shaders turn this height with the character, so the place of the character is without it.
    const height = 0.6 * SIZE;
    for (const text of [layout, {...layout, ...FACING}]) {
      expectGlyphs(
        getGlyphs(row, flatMap, text),
        places.map(y => [-height, y + shift - height, 0, 1])
      );
      expectGlyphs(
        getGlyphs(row, flatMap, {...text, 'text-rotate': 180}),
        places.map(y => [2 * REACH - height, y - shift + height, -180, 1])
      );
    }
  });

  test('text that is written down its line keeps its distance from the line in the perspective', () => {
    const viewport = new WebMercatorViewport({...camera, pitch: 60});
    for (const latitude of [25, 55]) {
      const row = createRow([10, latitude], [0, -200, 0, 200]);
      const {depth} = getView(row, viewport)(0, 0);
      const [middle, top] = ['center', 'top'].map(anchor =>
        getGlyphs(row, viewport, {'text-field': '東京', 'text-anchor': anchor})
      );
      // The text layer changes the size of a character on the ground, and its place, by two factors.
      const ground = (0.5 + 0.5 * depth) * (0.5 + 0.5 / depth);
      expect(ground).toBeGreaterThan(1.001);
      const height = 0.6 * SIZE * ground;
      expectGlyphs(top, middle.map(([x, y, angle]) => [x - height, y - height, angle, 1]));
    }
  });

  test('`text-rotate` turns the characters of each size about their own centers', () => {
    // As MapLibre GL JS places them: at the bottom of the line, with a height of 1.2 em for each em.
    const sections = {scales: [1, 2], colors: [null, null], fonts: [null, null], alignments: [1, 1]};
    const close = (values: number[]) => values.map(value => expect.closeTo(value, 6));
    expect(getTurnCenters('ab', sections, 1.2, 0.5)).toEqual(close([-0.2, -1.2]));
    // The lines have the default height here.
    expect(getTurnCenters('ab', sections, 0, 0.5)).toEqual(close([1 - 17 / 24, -17 / 24]));
    // An image is as high as an em of the text, or lower.
    const image = {name: 'shield', width: 0.5, height: 0.5, pixel: 1 / 24} as any;
    const withImage = {...sections, scales: [1, 1], images: [null, image]};
    expect(getTurnCenters('ab', withImage, 1.2, 0.5)).toEqual(close([-17 / 24, 0.5 - 17 / 24]));
    expect(getTurnCenters('a\nb', null, 1.2, 0)).toEqual(
      close([0.6 - 17 / 24, 0.6 - 17 / 24, 1.8 - 17 / 24])
    );
  });

  test('`viewport-glyph` starts at an integer zoom, as the other values of the layout', () => {
    const alignment = ['step', ['zoom'], 'viewport-glyph', LINE_ZOOM + 0.5, 'map'];
    const layer = createLayer(flatMap, {'text-rotation-alignment': alignment});
    // The default props are on the prototype.
    layer.props = Object.create(layer.props, {zoom: {value: LINE_ZOOM + 0.5}});
    expect(layer.getLineTextDrawing()).toBe('screen');
  });

  test('`text-rotate` turns a glyph that the perspective makes smaller or larger', () => {
    for (const [longitude, latitude] of [[-5, 60], [20, 25]]) {
      const row = createRow([longitude, latitude], EASTWARD);
      const {depth} = getView(row, pitchedMap)(0, 0);
      expect(Math.abs(depth - 1)).toBeGreaterThan(0.1);
      // The text layer changes the size and the places of glyphs that face the viewer by one factor.
      // On the ground, it changes the size by `0.5 + 0.5 * depth`, and the places by
      // `1 / (0.5 + 0.5 / depth)`.
      const ground = (0.5 + 0.5 * depth) * (0.5 + 0.5 / depth);
      for (const [layout, scale] of [[FACING, 1], [{}, ground]] as const) {
        const straight = getGlyphs(row, pitchedMap, layout);
        const turned = getGlyphs(row, pitchedMap, {...layout, 'text-rotate': 180});
        turned.forEach(([x, y], i) => {
          expect(Math.hypot(x - straight[i][0], y - straight[i][1])).toBeCloseTo(2 * REACH * scale, 2);
        });
      }
    }
  });

  test('`text-rotate` turns a glyph for the depth of each view', () => {
    // A row far from the camera has the zoom that it has on a map without a pitch, 7/16 zoom levels
    // farther away.
    const flat = new WebMercatorViewport({...camera, zoom: 3});
    const pitched = new WebMercatorViewport({...camera, zoom: 3 + 7 / 16, pitch: 60});
    const layer = createLayer(pitched, {'text-rotate': 180});
    const row = Array.from({length: 60}, (_, i) => createRow([10, 41 + i / 2], EASTWARD)).find(
      candidate => layer.getRowGlyphZoom(candidate, pitched) === layer.getRowGlyphZoom(candidate, flat)
    )!;
    const {getLineGlyphs} = layer.getLineGlyphProps();
    const onFlatMap = getLineGlyphs(row, flat);
    const {getLineGlyphs: getNewGlyphs} = createLayer(pitched, {'text-rotate': 180}).getLineGlyphProps();
    expect(getNewGlyphs(row, pitched)).not.toEqual(onFlatMap);
    expect(getLineGlyphs(row, pitched)).toEqual(getNewGlyphs(row, pitched));
  });

  /**
   * How the shaders draw the glyphs of a label at `[10, latitude]` that `text-translate` moves `up`
   * pixels to the north: `radiansPerPixel` is for the places of the glyphs on a Web Mercator map, and
   * `getSize` gives the size of a glyph that is `y` pixels below the anchor.
   */
  function getShaderScales(viewport: any, latitude: number, up: number) {
    const m = viewport.pixelProjectionMatrix;
    const reference = getSymbolReferenceDepth(viewport);
    const getPerspective = ([x, y, z]: number[]) =>
      0.5 + (0.5 * reference) / (m[3] * x + m[7] * y + m[11] * z + m[15]);
    if (!viewport.resolution && viewport.projectionMode !== 2) {
      const [x, y, z] = viewport.projectPosition([10, latitude, 0]);
      const perspective = getPerspective([x, y + up / viewport.scale, z]);
      return {radiansPerPixel: Math.PI / (256 * viewport.scale * perspective), getSize: () => 1};
    }
    // `*-translate` moves the anchor on a Web Mercator map, so it stays on the sphere.
    const place = Math.asinh(Math.tan((latitude * Math.PI) / 180));
    const drawn = Math.atan(Math.sinh(place + (2 * Math.PI * up) / (512 * 2 ** viewport.zoom)));
    const common = viewport.projectPosition([10, (drawn * 180) / Math.PI, 0]);
    const radius = Math.hypot(...common) * viewport.scale;
    const radiansPerPixel = 1 / (radius * Math.cos(drawn) * getPerspective(common));
    const north = Math.asinh(Math.tan(drawn));
    return {
      radiansPerPixel,
      getSize: (y: number) => Math.cosh(north - y * radiansPerPixel) * Math.cos(drawn)
    };
  }

  test.each([
    ['a small', 10, 2.5, 0],
    // The size of the glyph is less than a half of that at its new place.
    ['a large', 64, 0, 0],
    ['a moved', 40, 1, 120]
  ])('on a globe, `text-rotate` does not change the size of %s glyph', (_, size, zoom, up) => {
    const viewport = new GlobeViewport({...camera, latitude: 60, zoom});
    const row = createRow([10, 60], EASTWARD);
    const layout = {'text-field': 'a', 'text-size': size};
    const paint = {'text-translate': [0, -up]};
    const {getSize} = getShaderScales(viewport, 60, up);
    const [straight] = getGlyphs(row, viewport, layout, paint);
    const [turned] = getGlyphs(row, viewport, {...layout, 'text-rotate': 180}, paint);
    expect(straight[3]).toBe(1);
    // The shader gives a glyph its size at the new place, which is farther to the north.
    expect(turned[1]).toBeLessThan(straight[1] - size);
    expect(turned[3]).toBeCloseTo(getSize(straight[1]) / getSize(turned[1]), 5);
    expect(turned[3]).toBeLessThan(size === 64 ? 0.4 : 0.99);
  });

  test('on a globe, `text-rotate` keeps the size of a large glyph that turns to the equator', () => {
    const viewport = new GlobeViewport({...camera, latitude: -60, zoom: 0});
    const layout = {'text-field': 'a', 'text-size': 64, 'text-rotate': 180};
    const {getSize} = getShaderScales(viewport, -60, 0);
    const [[, y, , mode]] = getGlyphs(createRow([10, -60], EASTWARD), viewport, layout);
    expect(mode).toBeCloseTo(getSize(0) / getSize(y), 5);
    // Larger than 1.5, and not taken for the mode of a label at a point.
    expect(mode).toBeGreaterThan(1.5);
    expect(mode).toBeLessThan(POINT_GLYPH_MODE);
  });

  test.each([
    ['a pitched map', pitchedMap],
    ['a globe', globe]
  ])('text on %s keeps its distances when `text-translate` moves it', (_, viewport) => {
    const row = createRow([10, 40], EASTWARD);
    const getAngle = (up: number) => {
      const glyphs = getGlyphs(row, viewport, {}, {'text-translate': [0, -up]});
      return (glyphs.at(-1)![0] - glyphs[0][0]) * getShaderScales(viewport, 40, up).radiansPerPixel;
    };
    expect(getAngle(90) / getAngle(0)).toBeCloseTo(1, 4);
    // Without the change on the CPU, the distances are different.
    const [before, after] = [0, 90].map(up => getShaderScales(viewport, 40, up).radiansPerPixel);
    expect(Math.abs(after / before - 1)).toBeGreaterThan(0.01);
  });

  test('the distances along the line have no limit near the camera', () => {
    const nearCamera = new WebMercatorViewport({...camera, zoom: 3, pitch: 84, fovy: 90});
    const layer = createLayer(nearCamera);
    const rows = Array.from({length: 60}, (_, i) => createRow([10, 40 - i / 4], EASTWARD));
    const shifts = rows.map(row => {
      const {depth} = getView(row, nearCamera)(0, 0);
      return depth > 0 ? [layer.getRowGlyphZoom(row, nearCamera) - 3, Math.log2(0.5 + 0.5 / depth)] : [0, 0];
    });
    // More than four times the distances at the middle of the view.
    expect(Math.max(...shifts.map(([shift]) => shift))).toBeGreaterThan(2.1);
    for (const [shift, expected] of shifts) {
      expect(Math.abs(shift - expected)).toBeLessThan(1 / 32 + 1e-9);
    }
  });

  test('keeps no old places for a layer above the ground or for a turned letter', () => {
    const above = createRow([10, 40, 500_000], EASTWARD);
    const turned = createRow([10, 60], EASTWARD);
    const letter = {'text-field': 'a', 'text-size': 64, 'text-rotate': 180};
    const globeAt = (zoom: number) => new GlobeViewport({...camera, latitude: 60, zoom});
    for (const [row, layout, from, to] of [
      // The size of the canvas changes the depth of what is above the ground.
      [above, {...FACING, 'icon-offset': [0, 0]}, flatMap, new WebMercatorViewport({...camera, height: 800})],
      // At both zooms, the glyphs have the same step of the zoom.
      [turned, letter, globeAt(0.016), globeAt(0.046)]
    ] as const) {
      const {getLineGlyphs, getLineGlyphKey} = createLayer(from, layout).getLineGlyphProps();
      const glyphs = Array.from(getLineGlyphs(row, from));
      expect(getLineGlyphKey(to)).not.toBe(getLineGlyphKey(from));
      const next = Array.from(getLineGlyphs(row, to));
      expect(next).not.toEqual(glyphs);
      expect(next).toEqual(Array.from(createLayer(to, layout).getLineGlyphProps().getLineGlyphs(row, to)));
    }
  });

  test('text that faces the viewer gets new places when the view draws its line in another way', () => {
    const row = createRow([-5, 60], BEND, 1, 0.8);
    const pitched = {...camera, pitch: 60, bearing: 35};
    // Without a pitch, a map only moves its labels.
    for (const [start, change, isNew] of [
      [camera, {}, false],
      [camera, {longitude: 10.1, latitude: 39}, false],
      [camera, {zoom: 3.21}, true],
      [camera, {bearing: 1}, true],
      [camera, {pitch: 1}, true],
      [pitched, {}, false],
      [pitched, {longitude: 10.1}, true]
    ] as const) {
      const from = new WebMercatorViewport(start);
      const to = new WebMercatorViewport({...start, ...change});
      const {getLineGlyphs, getLineGlyphKey} = createLayer(from, FACING).getLineGlyphProps();
      expect(getLineGlyphKey(to) !== getLineGlyphKey(from)).toBe(isNew);
      const glyphs = getLineGlyphs(row, from);
      expect(getLineGlyphs(row, from)).toBe(glyphs);
      const next = getLineGlyphs(row, to);
      if (isNew) {
        expect(next).not.toEqual(glyphs);
      } else {
        next.forEach((value: number, i: number) => expect(value).toBeCloseTo(glyphs[i], 4));
      }
    }
  });

  test.each([
    // MapLibre GL JS draws such a style layer with one size at all depths.
    ['icon-offset', FACING, {...FACING, 'icon-offset': [0, 0]}, {}],
    ['text-translate', {}, {}, {'text-translate': [0, 50]}]
  ])('a new `%s` gives the glyphs new places', (_, layout, newLayout, paint) => {
    const row = createRow([-5, 60], EASTWARD);
    const glyphs = getGlyphs(row, pitchedMap, layout);
    expect(getGlyphs(row, pitchedMap, newLayout, paint)).not.toEqual(glyphs);
    const {trigger} = createLayer(pitchedMap, layout).getLineGlyphProps();
    expect(createLayer(pitchedMap, newLayout, paint).getLineGlyphProps().trigger).not.toBe(trigger);
  });

  test('the box of a label turns only with text that turns about its anchor', () => {
    const layer = createLayer(flatMap, {...UPRIGHT_GLYPHS, 'text-rotate': 90});
    layer.state = {labelData: [createRow([10, 40], EASTWARD)]};
    const getBoxSize = () => {
      const [left, top, right, bottom] = layer.getPlacementGeometry().textBoxes;
      return [right - left, bottom - top];
    };
    const [width, height] = getBoxSize();
    expect(width).toBeGreaterThan(2 * height);
    // In a projected view, the glyphs do not follow the line.
    layer.context = {...layer.context, viewport: {projectionMode: 3}};
    expect(getBoxSize()).toEqual([expect.closeTo(height, 6), expect.closeTo(width, 6)]);
  });

  test('a layer in the second of two views updates for this view', () => {
    const hasUpdate = (layout: Record<string, unknown>, from: any, to: any) => {
      const layer = createLayer(from, layout);
      layer.state = {labelData: [createRow([10, 40], EASTWARD)], bearingStep: layer.getBearingStep()};
      layer.internalState = {subLayers: []};
      expect(layer.renderLayers().at(-1).props.billboard).toBe(layout === FACING || from === globe);
      // deck.gl gives the first view, and keeps the view of the layer.
      layer.internalState.viewport = to;
      return layer.shouldUpdateState({
        changeFlags: {propsOrDataChanged: false, viewportChanged: true},
        context: {viewport: from}
      });
    };
    expect(hasUpdate({}, flatMap, globe)).toBe(true);
    expect(hasUpdate({}, globe, flatMap)).toBe(true);
    // A bearing of 35 degrees turns text along lines around.
    expect(hasUpdate({}, flatMap, pitchedMap)).toBe(true);
    // Text that faces the viewer has its new places without an update.
    expect(hasUpdate(FACING, flatMap, new WebMercatorViewport({...camera, pitch: 60}))).toBe(false);
  });
});
