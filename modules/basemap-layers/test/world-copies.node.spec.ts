// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/** The placement of labels in the copies of the world that a `MapView` with `repeat` draws. */

import {WebMercatorViewport} from '@deck.gl/core';
import {describe, expect, test, vi} from 'vitest';
import {LabelBackgroundLayer, LabelIconLayer} from '../src/globe-horizon-extension.ts';
import {
  LabelPlacement,
  PLACEMENT_VIEWPORT_PADDING,
  type PlacementLayer,
  type SymbolPlacementRules
} from '../src/label-placement.ts';
import {LabelCharactersLayer} from '../src/label-text-layer.ts';
import {getEastEdge, getWorldCopies, getWorldJump} from '../src/world-copies.ts';

/** A view of 512 x 512 pixels. A degree of longitude has 45.5 pixels at zoom 5. */
function createViewport(longitude: number, options: Record<string, unknown> = {}): any {
  return new WebMercatorViewport({
    id: 'map',
    width: 512,
    height: 512,
    longitude,
    latitude: -17,
    zoom: 5,
    repeat: true,
    ...options
  } as any);
}

const getOffsets = (viewport: any) => getWorldCopies(viewport).map(({offset}) => offset);

describe('the copies of the world in a view', () => {
  test('a view that does not repeat the world has one', () => {
    const viewport = createViewport(179, {repeat: false});
    expect(getWorldCopies(viewport)).toEqual([{offset: 0, viewport}]);
  });

  test('are the viewports that deck.gl draws, from west to east', () => {
    const viewport = createViewport(179);
    expect(getOffsets(viewport)).toEqual([0, 1]);
    expect(getWorldCopies(viewport).map(copy => copy.viewport)).toEqual(viewport.subViewports);
    expect(getOffsets(createViewport(-179))).toEqual([-1, 0]);
    expect(getOffsets(createViewport(0))).toEqual([0]);
    expect(getOffsets(createViewport(0, {zoom: 0, width: 1200}))).toEqual([-1, 0, 1]);
    expect(getOffsets(createViewport(179, {pitch: 60, bearing: 90}))).toEqual([0, 1]);
  });

  test('have another number after the longitude jumps from 180 to -180', () => {
    const west = createViewport(179.9);
    const east = createViewport(-179.9);
    // The copy to the east of longitude 180 is 1 before, and 0 after.
    expect(getWorldJump(west, east)).toBe(-1);
    expect(getWorldJump(east, west)).toBe(1);
    expect(getWorldJump(west, createViewport(170))).toBe(0);
    expect(getWorldJump(null, west)).toBe(0);
    expect(getWorldJump(west, createViewport(-179.9, {repeat: false}))).toBe(0);
  });

  test.each([
    {title: 'from above', options: {}},
    {title: 'turned', options: {bearing: 130}},
    {title: 'pitched', options: {pitch: 60}},
    {title: 'pitched and turned', options: {pitch: 60, bearing: -40}}
  ])('$title, end in the east at a line on the screen', ({options}) => {
    // The edge is in the view of the map, and in that of the copy to the west.
    for (const [longitude, offset] of [
      [179, 0],
      [-179, -1]
    ]) {
      const {viewport} = getWorldCopies(createViewport(longitude, options)).find(
        copy => copy.offset === offset
      )!;
      const [a, b, c] = getEastEdge(viewport);
      expect(Math.hypot(a, b)).toBeCloseTo(1);
      const getDistance = (position: number[]) => {
        const [x, y] = viewport.project(position);
        return a * x + b * y + c;
      };
      for (const latitude of [-14, -17, -20]) {
        expect(getDistance([180, latitude])).toBeCloseTo(0, 3);
        expect(getDistance([179, latitude])).toBeLessThan(-10);
        expect(getDistance([181, latitude])).toBeGreaterThan(10);
      }
    }
  });
});

describe('the shaders of symbols', () => {
  test.each([
    {title: 'icons', LayerType: LabelIconLayer},
    {title: 'text', LayerType: LabelCharactersLayer},
    {title: 'the background of text', LayerType: LabelBackgroundLayer}
  ])('$title: move each use of the anchor, but not its place in the data', ({LayerType}) => {
    for (const type of ['webgl', 'webgpu']) {
      const layer: any = new (LayerType as any)({id: 'symbols', data: []});
      layer.state = {};
      layer.context = {
        device: {type},
        viewport: {},
        defaultShaderModules: [],
        defaultShaderPlugins: []
      };
      const shaders = layer.getShaders();
      expect(shaders.modules.map(({name}: {name: string}) => name)).toContain('worldCopy');
      const shader: string = type === 'webgpu' ? shaders.source : shaders.vs;
      const uses = shader.match(/.*\binstancePositions\b(?!:)/g)!.map(line => line.trim());
      const [declarations, others] = [true, false].map(isDeclaration =>
        uses.filter(line => line.startsWith('in vec3') === isDeclaration)
      );
      expect(declarations).toHaveLength(type === 'webgpu' ? 0 : 1);
      // The extensions of a terrain and of a mask read the place in the data.
      expect(others[0]).toMatch(/^geometry\.worldPosition = (\w+\.)?instancePositions$/);
      expect(others.length).toBeGreaterThan(2);
      for (const line of others.slice(1)) {
        expect(line).toMatch(/worldCopy_getPosition\((\w+\.)?instancePositions$/);
      }
    }
  });
});

const RULES: SymbolPlacementRules = {
  textOverlap: 'never',
  iconOverlap: 'never',
  textIgnorePlacement: false,
  iconIgnorePlacement: false,
  textOptional: false,
  iconOptional: false,
  hasTextData: true,
  hasIconData: true
};

/**
 * A symbol: the widths of its text and of its icon in pixels, with its position in the middle. The
 * text can be some pixels below it.
 */
type TestSymbol = {
  longitude: number;
  text?: number;
  textOffset?: number;
  icon?: number;
  rank?: number;
};

type TestLayer = PlacementLayer & {calls: number; revision: number; symbols: TestSymbol[]};

function createLayer(symbols: TestSymbol[], rules: Partial<SymbolPlacementRules> = {}): TestLayer {
  return {
    calls: 0,
    revision: 0,
    symbols,
    getPlacementOrder: () => 0,
    getPlacementRevision() {
      return this.revision;
    },
    getPlacementSlotRevision: () => 0,
    getPlacementSlotCount: () => symbols.length,
    isDrawnIn: () => true,
    getPlacementSymbols(viewport, base, out) {
      this.calls++;
      this.symbols.forEach(({longitude, text = 0, textOffset = 0, icon = 0, rank = 0}, index) => {
        const [x, y] = (viewport as any)
          .project([longitude, -17])
          .map((value: number) => value + PLACEMENT_VIEWPORT_PADDING);
        const getShape = (width: number, offset = 0) =>
          width
            ? {box: [x - width / 2, y + offset - 10, x + width / 2, y + offset + 10]}
            : null;
        out.push({slot: base + index, rank, text: getShape(text, textOffset), icon: getShape(icon)});
      });
      return {...RULES, ...rules};
    },
    setNeedsRedraw() {}
  };
}

type FakeTable = {data?: Uint8Array; destroy: () => void};

/** Enough of a device for `LabelPlacement.prepare`. Its tables keep the values written to them. */
function createDevice() {
  const device = {
    tables: [] as FakeTable[],
    createTexture: ({width, height}: {width: number; height: number}) => {
      const table = {
        device,
        width,
        height,
        writeData(data: Uint8Array) {
          (table as FakeTable).data = data.slice();
        },
        destroy: vi.fn()
      };
      device.tables.push(table);
      return table;
    }
  };
  return device;
}

/** Draws a frame of `viewport` at `now` ms. Returns the table of each copy of the world. */
function drawFrame(
  placement: LabelPlacement,
  device: ReturnType<typeof createDevice>,
  viewport: any,
  now: number
): FakeTable[] {
  return getWorldCopies(viewport).map(
    copy =>
      placement.prepare(device as any, viewport, false, now, now, copy.viewport) as unknown as FakeTable
  );
}

/**
 * The slots that a copy draws, `text` and `icon`. A slot with a `<` is of the copy to the west: its
 * symbol lies over longitude 180.
 */
function getDrawn({data}: FakeTable, count: number): {text: string[]; icon: string[]} {
  const getSlots = (part: number) =>
    Array.from({length: count}, (_, slot) => slot).flatMap(slot => {
      const [own, west] = [data![slot * 4 + part], data![slot * 4 + part + 2]];
      return [...(own ? [`${slot}`] : []), ...(west ? [`<${slot}`] : [])];
    });
  return {text: getSlots(0), icon: getSlots(1)};
}

/** What each copy draws after one placement of `symbols`. */
function place(
  symbols: TestSymbol[],
  viewport = createViewport(179),
  rules: Partial<SymbolPlacementRules> = {}
) {
  const placement = new LabelPlacement();
  placement.register(createLayer(symbols, rules));
  return drawFrame(placement, createDevice(), viewport, 0).map(table =>
    getDrawn(table, symbols.length)
  );
}

describe('the placement of labels in the copies of the world', () => {
  test('shows each label in the copies where it is in the view', () => {
    const symbols = [{longitude: 176, text: 40}, {longitude: -177, text: 40}];
    expect(place(symbols).map(({text}) => text)).toEqual([['0'], ['1']]);
    expect(place(symbols, createViewport(-179)).map(({text}) => text)).toEqual([['0'], ['1']]);
    // A view that is wider than the world shows a label more than one time.
    const wide = createViewport(0, {zoom: 0, width: 1200});
    expect(place([{longitude: 0, text: 40}], wide).map(({text}) => text)).toEqual([
      ['0'],
      ['0'],
      ['0']
    ]);
  });

  test('labels on the two sides of longitude 180 collide, and the west one is placed first', () => {
    const [west, east] = [{longitude: 178.6, text: 100}, {longitude: -179.7, text: 100}];
    expect(place([west, east]).map(({text}) => text)).toEqual([['0'], []]);
    expect(place([east, west]).map(({text}) => text)).toEqual([['1'], []]);
    // Symbols of a lower rank go first, in all copies.
    const ranked = [{...east, rank: 0}, {...west, rank: 1}];
    expect(place(ranked).map(({text}) => text)).toEqual([[], ['0']]);
    // Labels that do not meet are both shown.
    expect(place([west, {...east, text: 40}]).map(({text}) => text)).toEqual([['0'], ['1']]);
  });

  test('the next copy draws a label over longitude 180, with its icon', () => {
    // The text ends 7 pixels to the east of longitude 180, the icon 14 pixels to the west of it.
    const over = {longitude: 179.5, text: 60, icon: 16};
    expect(place([over])).toEqual([
      {text: [], icon: []},
      {text: ['<0'], icon: ['<0']}
    ]);
    // A halo is wider than the box of its label.
    expect(place([{longitude: 179.5, text: 40}]).map(({text}) => text)).toEqual([[], ['<0']]);
    expect(place([{longitude: 179.5, text: 20}]).map(({text}) => text)).toEqual([['0'], []]);
    // A label over longitude 180 from the east is drawn after the copy to the west.
    expect(place([{longitude: -179.5, text: 60}]).map(({text}) => text)).toEqual([[], ['0']]);
    // The view shows no other copy.
    expect(place([over], createViewport(174))).toEqual([{text: ['0'], icon: ['0']}]);
    // The world is 512 pixels wide. The label is in the view near its left border, and outside of
    // it on the right, where no copy follows.
    const wide = createViewport(-40, {zoom: 0, width: 440});
    expect(getOffsets(wide)).toEqual([-1, 0]);
    expect(place([{longitude: 179.8, text: 60}], wide).map(({text}) => text)).toEqual([[], ['<0']]);
  });

  test('a copy draws its own label if the view shows it completely', () => {
    // The world is 512 pixels wide. The right border of the view is at longitude 180.
    const wide = createViewport(-31, {zoom: 0, width: 600});
    expect(getOffsets(wide)).toEqual([-1, 0]);
    // The label is near longitude 180 at the left, and completely in the view at the right.
    expect(place([{longitude: 175, text: 10}], wide).map(({text}) => text)).toEqual([['0'], ['0']]);
    // It reaches over longitude 180 at the left, and the right border cuts it.
    expect(place([{longitude: 175, text: 20}], wide).map(({text}) => text)).toEqual([[], ['<0']]);
    // A part that is outside of the view does not count.
    const above = {longitude: 175, icon: 10, text: 20, textOffset: -300};
    expect(place([above], wide).map(({icon}) => icon)).toEqual([['0'], ['0']]);
    // A view to the west. The far label is 21 degrees from longitude 180, but only some pixels.
    const pitched = createViewport(90, {zoom: 1, pitch: 60, bearing: -90});
    expect(getOffsets(pitched)).toEqual([-1, 0, 1]);
    expect(place([{longitude: 159, icon: 12}], pitched).map(({icon}) => icon)).toEqual([
      ['0'],
      ['0'],
      []
    ]);
  });

  test('a label that always overlaps is shown in every copy, but drawn where it is in the view', () => {
    // A map that moves shows such a label at once when it comes into the view.
    const [over, east] = [{longitude: 179.8, text: 40}, {longitude: -178, text: 40}];
    const always = {textOverlap: 'always', hasIconData: false} as const;
    expect(place([over, east], undefined, always).map(({text}) => text)).toEqual([
      ['1'],
      ['<0', '1']
    ]);
    const placement = new LabelPlacement();
    placement.register(createLayer([over, east], always));
    const viewport = createViewport(179);
    drawFrame(placement, createDevice(), viewport, 0);
    const {values} = placement.getVisibility(viewport)!;
    // The glyphs along a line follow the copy that has the label in the view.
    expect([values[2], values[6]]).toEqual([0, 1]);
  });

  test('a view with one copy asks each layer for its symbols one time', () => {
    const placement = new LabelPlacement();
    const layer = createLayer([{longitude: 0, text: 40}]);
    placement.register(layer);
    const device = createDevice();
    drawFrame(placement, device, createViewport(0), 0);
    expect(layer.calls).toBe(1);
    expect(device.tables).toHaveLength(1);
    drawFrame(placement, device, createViewport(179), 1000);
    expect(layer.calls).toBe(3);
    expect(device.tables).toHaveLength(2);
    // The table of a copy that left the view is released.
    drawFrame(placement, device, createViewport(0), 2000);
    expect(layer.calls).toBe(4);
    expect(device.tables[1].destroy).toHaveBeenCalledTimes(1);
    placement.destroy();
    expect(device.tables[0].destroy).toHaveBeenCalledTimes(1);
  });

  test('labels stay when the longitude jumps from 180 to -180', () => {
    const placement = new LabelPlacement();
    const layer = createLayer([{longitude: 178, text: 40}, {longitude: -178, text: 40}]);
    placement.register(layer);
    const device = createDevice();
    const before = drawFrame(placement, device, createViewport(179.9), 0);
    expect(before.map(table => getDrawn(table, 2).text)).toEqual([['0'], ['1']]);
    // The next frame of a map that moves waits for its placement.
    const after = drawFrame(placement, device, createViewport(-179.9), 16);
    expect(layer.calls).toBe(2);
    expect(after.map((table, i) => table === before[i])).toEqual([true, true]);
    const placed = drawFrame(placement, device, createViewport(-179.9), 1000);
    expect(layer.calls).toBe(4);
    expect(placed.map(table => getDrawn(table, 2).text)).toEqual([['0'], ['1']]);
    expect(device.tables).toHaveLength(2);
  });

  test('labels are placed at once when a copy comes into the view or leaves it', () => {
    const placement = new LabelPlacement();
    // The first label lies over longitude 180.
    const layer = createLayer([{longitude: 179.8, text: 60}, {longitude: -176, text: 40}]);
    placement.register(layer);
    const device = createDevice();
    const draw = (longitude: number, now: number, options?: Record<string, unknown>) =>
      drawFrame(placement, device, createViewport(longitude, options), now).map(
        table => getDrawn(table, 2).text
      );
    expect(draw(174.3, 0)).toEqual([['0']]);
    expect(draw(174.5, 16)).toEqual([[], ['<0']]);
    expect(layer.calls).toBe(3);
    // A map that moves waits for its next placement while it shows the same copies.
    expect(draw(179, 32)).toEqual([[], ['<0']]);
    expect(layer.calls).toBe(3);
    expect(draw(179, 332)).toEqual([[], ['<0', '1']]);
    expect(draw(174.3, 348)).toEqual([['0']]);
    // A view can start to repeat the world, or stop.
    expect(draw(179, 1000, {repeat: false})).toEqual([['0']]);
    expect(draw(179, 1016)).toEqual([[], ['<0', '1']]);
    expect(draw(179, 1032, {repeat: false})).toEqual([['0']]);
  });

  test('picks no label in a copy that is not drawn yet', () => {
    const placement = new LabelPlacement();
    placement.register(createLayer([{longitude: 178, text: 40}, {longitude: -178, text: 40}]));
    const device = createDevice();
    const [first] = drawFrame(placement, device, createViewport(174), 0);
    const viewport = createViewport(179);
    const pick = (now: number) =>
      getWorldCopies(viewport).map(
        copy =>
          placement.prepare(device as any, viewport, true, now, now, copy.viewport) as unknown as FakeTable
      );
    const picked = pick(16);
    expect(picked[0]).toBe(first);
    expect(picked.map(table => getDrawn(table, 2).text)).toEqual([['0'], []]);
    drawFrame(placement, device, viewport, 32);
    expect(pick(48).map(table => getDrawn(table, 2).text)).toEqual([['0'], ['1']]);
    placement.destroy();
    expect(device.tables.every(({destroy}) => vi.mocked(destroy).mock.calls.length === 1)).toBe(true);
  });

  test('text with variable anchors keeps its anchor in each copy, also when the longitude jumps', () => {
    const placement = new LabelPlacement();
    const key = {};
    const layer = createLayer([{longitude: -179, text: 40}, {longitude: -179, text: 40}]);
    let isBlocked = true;
    layer.getPlacementSymbols = (viewport, base, out) => {
      const [x, y] = (viewport as any)
        .project([-179, -17])
        .map((value: number) => value + PLACEMENT_VIEWPORT_PADDING);
      const [right, left] = [
        {box: [x + 5, y - 10, x + 35, y + 10]},
        {box: [x - 35, y - 10, x - 5, y + 10]}
      ];
      if (isBlocked) {
        out.push({slot: base, text: right, icon: null});
      }
      out.push({
        slot: base + 1,
        text: right,
        icon: null,
        textAnchors: {shapes: [right, left], slots: [base + 1, base + 2], key}
      });
      return RULES;
    };
    layer.getPlacementSlotCount = () => 3;
    placement.register(layer);
    const device = createDevice();
    const draw = (longitude: number, now: number) =>
      drawFrame(placement, device, createViewport(longitude), now).map(
        table => getDrawn(table, 3).text
      );
    expect(draw(179.9, 0)).toEqual([[], ['0', '2']]);
    isBlocked = false;
    layer.revision++;
    expect(draw(179.9, 1000)).toEqual([[], ['2']]);
    expect(draw(-179.9, 2000)).toEqual([[], ['2']]);
  });

  test('tells which copy shows the text of a symbol, and which its icon', () => {
    const placement = new LabelPlacement();
    const layer = createLayer([{longitude: 0, text: 40, icon: 10}]);
    const wide = createViewport(-150, {zoom: 0, width: 600});
    const [west] = getWorldCopies(wide).map(copy => copy.viewport);
    expect(getOffsets(wide)).toEqual([-1, 0]);
    const {getPlacementSymbols} = layer;
    // The glyphs do not fit on the line in the view of the west copy, but the text may overlap.
    layer.getPlacementSymbols = (viewport, base, out) => {
      getPlacementSymbols.call(layer, viewport, base, out);
      if (viewport === west) {
        out[0].text = {circles: []};
      }
      return {...RULES, textOverlap: 'always', iconOverlap: 'always'};
    };
    placement.register(layer);
    drawFrame(placement, createDevice(), wide, 0);
    const {values} = placement.getVisibility(wide)!;
    expect([values[2], values[3]]).toEqual([1, 0]);
  });

  test('tells which copy shows a label, for the glyphs along its line', () => {
    const placement = new LabelPlacement();
    placement.register(
      createLayer([
        {longitude: 176, text: 40},
        {longitude: 179.8, text: 40},
        {longitude: -177, text: 40},
        {longitude: 0, text: 40}
      ])
    );
    const viewport = createViewport(179);
    expect(placement.getVisibility(viewport)).toBeNull();
    drawFrame(placement, createDevice(), viewport, 0);
    expect(placement.getVisibility(createViewport(179, {repeat: false}))!.viewports).toBeUndefined();
    const {values, viewports} = placement.getVisibility(viewport)!;
    const getViewport = (slot: number) =>
      values[slot * 4] ? viewports![values[slot * 4 + 2]] : null;
    const [west, east] = getWorldCopies(viewport).map(copy => copy.viewport);
    expect([0, 1, 2, 3].map(getViewport)).toEqual([west, west, east, null]);
    // The viewport of the same copy after the longitude jumps.
    const moved = createViewport(-179.9);
    const {viewports: movedViewports} = placement.getVisibility(moved)!;
    expect(movedViewports).toEqual(getWorldCopies(moved).map(copy => copy.viewport));
    expect(placement.getVisibility(createViewport(0, {id: 'other'}))).toBeNull();
  });
});
