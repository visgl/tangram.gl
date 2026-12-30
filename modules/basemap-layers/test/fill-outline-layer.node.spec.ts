// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/* eslint-disable import/no-extraneous-dependencies */
// A fill's antialiasing outline (`fill-antialias`) is drawn as MapLibre GL JS draws it: each edge of
// each ring on its own, as an aliased line, without the triangles of a stroke's joins and caps, and
// in one draw without instancing.
import type {Color} from '@deck.gl/core';
import {testLayer} from '@deck.gl/test-utils/vitest';
import {PathLayer, SolidPolygonLayer} from '@deck.gl/layers';
import {NullDevice} from '@luma.gl/core/test-utils';
import {describe, expect, test} from 'vitest';
import {DrapedPathLayer, DrapedPolygonLayer} from '../src/draped-geometry';
import {FillOutlineLayer} from '../src/fill-outline-layer';
import {FillTranslateExtension} from '../src/fill-style-extensions';
import {getBasemapLayers} from '../src/index.ts';

const SOURCES = {tiles: {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']}};

/** A closed ring of four edges, and a feature with a hole: eight edges in two rings. */
const FEATURES = [
  {
    type: 'Feature',
    geometry: {
      type: 'Polygon',
      coordinates: [
        [
          [0, 0],
          [1, 0],
          [1, 1],
          [0, 1],
          [0, 0]
        ]
      ]
    },
    properties: {layerName: 'park', color: '#00ff00'}
  },
  {
    type: 'Feature',
    geometry: {
      type: 'Polygon',
      coordinates: [
        [
          [2, 0],
          [5, 0],
          [5, 3],
          [2, 3],
          [2, 0]
        ],
        [
          [3, 1],
          [4, 1],
          [4, 2],
          [3, 2],
          [3, 1]
        ]
      ]
    },
    properties: {layerName: 'park', color: '#0000ff'}
  }
];
/** The edges of the rings of `FEATURES`. */
const EDGE_COUNT = 12;

/** Renders a fill style layer for one tile and returns its geometry layer. */
function fillLayerFor(paint: Record<string, unknown>): any {
  const vectorLayer: any = getBasemapLayers({
    idPrefix: 'test',
    mode: 'map',
    zoom: 12,
    styleDefinition: {
      version: 8,
      sources: SOURCES,
      layers: [{id: 'park', type: 'fill', source: 'tiles', 'source-layer': 'park', paint}]
    } as any
  }).find(layer => layer.id === 'test-tiles');
  const layers = [
    vectorLayer.props.renderSubLayers({
      id: 'test-tiles-tile',
      data: FEATURES,
      tile: {index: {x: 0, y: 0, z: 12}}
    })
  ].flat(3);
  expect(layers).toHaveLength(1);
  return layers[0];
}

const SUBLAYER_IDS = ['polygons-fill', 'polygons-stroke', 'linestrings'];

type Drawn = {
  /** The primitive sublayers, by the id GeoJsonLayer gives them. */
  sublayers: Record<string, any>;
};

/** Initializes a fill's geometry layer on a WebGL test device and returns its sublayers. */
function initialize(paint: Record<string, unknown>): Drawn {
  const layer = fillLayerFor(paint);
  const device = new NullDevice({_cachePipelines: false});
  Object.defineProperty(device, 'type', {value: 'webgl'});
  const drawn: Drawn = {sublayers: {}};
  try {
    testLayer({
      Layer: layer.constructor,
      device,
      draw: false,
      onError: error => {
        throw error;
      },
      testCases: [
        {
          title: 'initializes the fill',
          props: {
            ...layer.props,
            // A tile layer hands its sublayers its own extensions, by default none.
            extensions: layer.props.extensions ?? [],
            data: FEATURES,
            coordinateOrigin: [0, 0, 0],
            coordinateSystem: 'default',
            opacity: 1,
            visible: true
          },
          onAfterUpdate: ({subLayers}: {subLayers: any[]}) => {
            for (const sublayer of subLayers) {
              const id = SUBLAYER_IDS.find(kind => sublayer.id.includes(`-${kind}`));
              drawn.sublayers[id ?? sublayer.id] = sublayer;
            }
          }
        }
      ]
    });
  } finally {
    device.destroy();
  }
  return drawn;
}

describe('FillOutlineLayer', () => {
  test('selects vector primitives and preserves a supplied sublayer class', () => {
    const geometry = fillLayerFor({'fill-antialias': false});
    expect(geometry.getSubLayerClass('polygons-fill', SolidPolygonLayer)).toBe(DrapedPolygonLayer);
    expect(geometry.getSubLayerClass('linestrings', PathLayer)).toBe(DrapedPathLayer);
    class CustomLineLayer extends PathLayer {}
    const custom = geometry.clone({_subLayerProps: {linestrings: {type: CustomLineLayer}}});
    expect(custom.getSubLayerClass('linestrings', PathLayer)).toBe(CustomLineLayer);
  });

  test('has another id than a line, and gives a pick the feature type of a polygon', () => {
    const geometry = fillLayerFor({'fill-color': '#ff0000'});
    const outline = initialize({'fill-color': '#ff0000'}).sublayers['polygons-stroke'];
    expect(outline.id).not.toBe(`${geometry.id}-polygons-stroke`);
    const info = {index: 0, picked: true, layer: geometry, sourceLayer: outline};
    expect(
      geometry.getPickingInfo({info, mode: 'hover', sourceLayer: outline}).featureType
    ).toBe('polygons');
  });

  test('draws each edge of each ring as two triangles, in one draw without instances', () => {
    const {sublayers} = initialize({'fill-color': '#ff0000'});
    const outline = sublayers['polygons-stroke'];
    expect(outline).toBeInstanceOf(FillOutlineLayer);
    const [model] = outline.getModels();
    expect(model.topology).toBe('triangle-list');
    expect(model.isInstanced).toBe(false);
    const attributes = outline.getAttributeManager().getAttributes();
    expect(attributes.indices.value).toHaveLength(6 * EDGE_COUNT);
    expect(attributes.outlineStartPositions.value).toHaveLength(4 * 3 * EDGE_COUNT);
    expect(outline.getNumInstances()).toBe(4 * EDGE_COUNT);
    // Every attribute is read per vertex.
    for (const layout of outline.getAttributeManager().getBufferLayouts({isInstanced: false})) {
      expect(layout.stepMode, layout.name).toBe('vertex');
    }
    expect(sublayers['polygons-fill']).toBeInstanceOf(SolidPolygonLayer);
  });

  test('reads the attributes of an extension per vertex, however it adds them', () => {
    const {sublayers} = initialize({'fill-color': '#ff0000'});
    const attributeManager = sublayers['polygons-stroke'].getAttributeManager();
    expect(sublayers['polygons-stroke'].getAttributeManager()).toBe(attributeManager);
    attributeManager.addInstanced({instanced: {size: 1, accessor: 'getInstanced'}});
    attributeManager.add({dynamic: {size: 1, stepMode: 'dynamic', accessor: 'getDynamic'}});
    for (const isInstanced of [false, true]) {
      const layouts = attributeManager.getBufferLayouts({isInstanced});
      expect(layouts.map((layout: any) => layout.name)).toEqual(expect.arrayContaining(['instanced', 'dynamic']));
      expect(new Set(layouts.map((layout: any) => layout.stepMode))).toEqual(new Set(['vertex']));
    }
  });

  test('gives each vertex the ends of its segment, in ring order', () => {
    const {sublayers} = initialize({'fill-color': '#ff0000'});
    const outline = sublayers['polygons-stroke'];
    const attributes = outline.getAttributeManager().getAttributes();
    const starts = attributes.outlineStartPositions.value;
    const ends = attributes.outlineEndPositions.value;
    // The edges of the first ring, from each vertex of the segment (4 per segment).
    const edges = new Set<string>();
    for (let vertex = 0; vertex < 4 * EDGE_COUNT; vertex++) {
      const start = Array.from(starts.subarray(vertex * 3, vertex * 3 + 2));
      const end = Array.from(ends.subarray(vertex * 3, vertex * 3 + 2));
      edges.add(`${start.join(',')}>${end.join(',')}`);
    }
    expect(edges.size).toBe(EDGE_COUNT);
    // The first ring's four edges join each corner to the next.
    expect(starts[0] !== ends[0] || starts[1] !== ends[1]).toBe(true);
    expect(Array.from(ends.subarray(0, 2))).toEqual(Array.from(starts.subarray(12, 14)));
    // The four vertices of a segment carry the same ends.
    expect(Array.from(starts.subarray(0, 3))).toEqual(Array.from(starts.subarray(9, 12)));
    expect(Array.from(attributes.indices.value.subarray(0, 12))).toEqual([0, 1, 2, 2, 1, 3, 4, 5, 6, 6, 5, 7]);
  });

  test('draws 6 indices of 4 vertices in one draw, where a PathLayer stroke draws 12 per instance', () => {
    const {sublayers} = initialize({'fill-color': '#ff0000'});
    const outline = sublayers['polygons-stroke'];
    const device = new NullDevice({_cachePipelines: false});
    Object.defineProperty(device, 'type', {value: 'webgl'});
    let stroke = {instances: 0, verticesPerInstance: 0, isInstanced: false};
    try {
      testLayer({
        Layer: PathLayer,
        device,
        draw: false,
        onError: error => {
          throw error;
        },
        testCases: [
          {
            title: 'strokes the same paths',
            props: {id: 'stroke', data: outline.props.data, getPath: outline.props.getPath},
            onAfterUpdate: ({layer}: {layer: any}) => {
              const [model] = layer.getModels();
              stroke = {
                instances: layer.state.numInstances,
                verticesPerInstance: model.vertexCount,
                isInstanced: model.isInstanced
              };
            }
          }
        ]
      });
    } finally {
      device.destroy();
    }
    // The stroke: an instance per tesselated position, the gaps between rings included.
    expect(stroke.isInstanced).toBe(true);
    expect(stroke.verticesPerInstance).toBe(12);
    expect(stroke.instances).toBeGreaterThan(EDGE_COUNT);
    expect(outline.getAttributeManager().getAttributes().indices.value.length).toBe(6 * EDGE_COUNT);
  });

  test('takes fill-outline-color per feature', () => {
    const {sublayers} = initialize({
      'fill-color': '#ff0000',
      'fill-outline-color': ['get', 'color']
    });
    const outline = sublayers['polygons-stroke'];
    expect(outline).toBeInstanceOf(FillOutlineLayer);
    const colors = outline.getAttributeManager().getAttributes().instanceColors.value;
    const colorOf = (vertex: number) => Array.from(colors.subarray(vertex * 4, vertex * 4 + 4)).join(',');
    // The first feature's ring (4 edges), then the second feature's two rings (8 edges).
    for (let vertex = 0; vertex < 4 * EDGE_COUNT; vertex++) {
      expect(colorOf(vertex)).toBe(vertex < 16 ? '0,255,0,255' : '0,0,255,255');
    }
  });

  test('moves with fill-translate', () => {
    const {sublayers} = initialize({'fill-color': '#ff0000', 'fill-translate': [4, 2]});
    const outline = sublayers['polygons-stroke'];
    expect(outline).toBeInstanceOf(FillOutlineLayer);
    expect(outline.props.extensions.some((ext: unknown) => ext instanceof FillTranslateExtension)).toBe(
      true
    );
    expect(outline.props.fillTranslate).toEqual([4, 2]);
    const [model] = outline.getModels();
    expect(model.vs).toContain('fillTranslate_getPosition(geometry.position)');
  });

  test('is not drawn with fill-antialias false', () => {
    const {sublayers} = initialize({'fill-color': '#ff0000', 'fill-antialias': false});
    expect(sublayers['polygons-fill']).toBeDefined();
    expect(sublayers['polygons-stroke']).toBeUndefined();
  });
});

type OutlineRow = {path: [number, number][]; color: Color};

const ring = (x: number, color: Color): OutlineRow => ({
  path: [[x, 0], [x + 1, 0], [x + 1, 1], [x, 1], [x, 0]],
  color
});
const line = (x: number, color: Color): OutlineRow => ({path: [[x, 0], [x + 0.5, 2], [x + 1, 0.5]], color});

/** The rows for which the color accessor ran in the last update. */
const colorCalls = new Map<OutlineRow, number>();
const countedColor = (row: OutlineRow) => {
  colorCalls.set(row, (colorCalls.get(row) ?? 0) + 1);
  return row.color;
};

/** The used part of each attribute, and the strips, after the last of the updates. */
function outlineAttributes(updates: {data: OutlineRow[]; diff?: {startRow: number; endRow: number}[]}[]) {
  const device = new NullDevice({_cachePipelines: false});
  Object.defineProperty(device, 'type', {value: 'webgl'});
  let result: {attributes: Record<string, number[]>; outline: unknown} | undefined;
  const snapshot = (layer: FillOutlineLayer) => {
    const attributes: Record<string, number[]> = {};
    const {outline} = layer.state;
    for (const [name, attribute] of Object.entries(layer.getAttributeManager()!.getAttributes())) {
      const value = attribute.value as ArrayLike<number> | null;
      if (!value || attribute.isConstant) continue;
      const length = name === 'indices' ? outline!.indices.length : layer.getNumInstances() * attribute.size;
      attributes[name] = Array.from(value).slice(0, length);
    }
    result = {attributes, outline: structuredClone(outline)};
  };
  try {
    testLayer({
      Layer: FillOutlineLayer,
      device,
      draw: false,
      onError: error => {
        throw error;
      },
      testCases: updates.map(({data, diff}, i) => ({
        title: `update ${i}`,
        ...(i === 0
          ? {props: {id: 'outline', data, getPath: (row: OutlineRow) => row.path, getColor: countedColor,
            getWidth: 1, coordinateSystem: 'cartesian' as const}}
          : {updateProps: {data, _dataDiff: diff ? () => diff : null}}),
        onBeforeUpdate: () => colorCalls.clear(),
        onAfterUpdate: ({layer}: {layer: FillOutlineLayer}) => snapshot(layer)
      }))
    });
  } finally {
    device.destroy();
  }
  return result!;
}

describe('FillOutlineLayer partial updates', () => {
  const red: Color = [255, 0, 0, 255], blue: Color = [0, 0, 255, 255], green: Color = [0, 255, 0, 255];
  const old = [ring(0, red), line(2, red), ring(4, red)];
  const cases: {name: string; data: OutlineRow[]; diff: {startRow: number; endRow: number}[]}[] = [
    {name: 'appends the strips of new objects', data: [...old, line(6, blue), ring(8, blue)],
      diff: [{startRow: 3, endRow: 5}]},
    {name: 'replaces an object of the same shape in place', data: [old[0], line(3, blue), old[2]],
      diff: [{startRow: 1, endRow: 2}]},
    {name: 'replaces an object and appends one in the same update',
      data: [ring(1, green), old[1], old[2], line(9, blue)],
      diff: [{startRow: 0, endRow: 1}, {startRow: 3, endRow: 4}]}
  ];
  for (const {name, data, diff} of cases) {
    test(`${name}, as a new layout does, and writes no other object`, () => {
      const updated = outlineAttributes([{data: old}, {data, diff}]);
      const changed = data.filter(row => !old.includes(row));
      for (const row of old) {
        if (data.includes(row)) expect(colorCalls.get(row) ?? 0, 'unchanged object').toBe(0);
      }
      for (const row of changed) expect(colorCalls.get(row)).toBeGreaterThan(0);
      const fresh = outlineAttributes([{data}]);
      expect(updated.outline).toEqual(fresh.outline);
      expect(Object.keys(updated.attributes).sort()).toEqual(Object.keys(fresh.attributes).sort());
      expect(Object.keys(fresh.attributes)).toEqual(expect.arrayContaining(['indices', 'outlineStartPositions', 'instanceColors']));
      for (const key of Object.keys(fresh.attributes)) {
        expect(updated.attributes[key], key).toEqual(fresh.attributes[key]);
      }
    });
  }

  test('lays out every object again after a full data change', () => {
    const data = [line(0, blue), ...old];
    const updated = outlineAttributes([{data: old}, {data}]);
    for (const row of old) expect(colorCalls.get(row)).toBeGreaterThan(0);
    expect(updated).toEqual(outlineAttributes([{data}]));
  });
});

/** The segment ends of a position attribute: its array type, buffer stride and low part. */
function positionStorage(layer: FillOutlineLayer, name = 'outlineStartPositions') {
  const attribute = layer.getAttributeManager()!.getAttributes()[name];
  const layout = layer
    .getAttributeManager()!
    .getBufferLayouts({isInstanced: false})
    .find(bufferLayout => bufferLayout.name === name)!;
  const low = attribute.getValue()[`${name}64Low`];
  return {
    type: attribute.value!.constructor.name,
    byteStride: layout.byteStride,
    // `Buffer`: the low part is read from the buffer; `Float32Array`: a constant.
    low: ArrayBuffer.isView(low) ? 'constant' : 'buffer',
    bufferBytes: attribute.getBuffer()!.byteLength
  };
}

/** Runs the updates and returns the storage of the positions after each of them. */
function positionStorageAfter(updates: {data: OutlineRow[]; diff?: {startRow: number; endRow: number}[]}[]) {
  const device = new NullDevice({_cachePipelines: false});
  Object.defineProperty(device, 'type', {value: 'webgl'});
  const result: {start: ReturnType<typeof positionStorage>; end: ReturnType<typeof positionStorage>; vertices: number}[] = [];
  try {
    testLayer({
      Layer: FillOutlineLayer,
      device,
      draw: false,
      onError: error => {
        throw error;
      },
      testCases: updates.map(({data, diff}, i) => ({
        title: `update ${i}`,
        ...(i === 0
          ? {props: {id: 'outline', data, getPath: (row: OutlineRow) => row.path, getColor: (row: OutlineRow) => row.color,
            getWidth: 1, coordinateSystem: 'cartesian' as const}}
          : {updateProps: {data, _dataDiff: diff ? () => diff : null}}),
        onAfterUpdate: ({layer}: {layer: FillOutlineLayer}) => {
          result.push({
            start: positionStorage(layer),
            end: positionStorage(layer, 'outlineEndPositions'),
            vertices: layer.getNumInstances()
          });
        }
      }))
    });
  } finally {
    device.destroy();
  }
  return result;
}

describe('FillOutlineLayer position storage', () => {
  const red: Color = [255, 0, 0, 255];
  /** A ring whose corners are not 32-bit floats. */
  const fineRing = (x: number): OutlineRow => ({
    path: [[x + 0.1, 0], [x + 1, 0.1], [x + 1, 1], [x, 1], [x + 0.1, 0]],
    color: red
  });
  const FLOAT32 = {type: 'Float32Array', byteStride: 12, low: 'constant'};
  const FLOAT64 = {type: 'Float64Array', byteStride: 24, low: 'buffer'};

  test('keeps 32-bit positions in a 32-bit buffer, with a constant low part', () => {
    const [{start, end, vertices}] = positionStorageAfter([{data: [ring(0, red), line(2, red)]}]);
    expect(start).toMatchObject(FLOAT32);
    expect(end).toMatchObject(FLOAT32);
    // deck.gl adds a margin of two vertices.
    expect(start.bufferBytes).toBe((vertices + 2) * 12);
  });

  test('keeps the low part of positions that are not 32-bit floats', () => {
    const [{start, end}] = positionStorageAfter([{data: [ring(0, red), fineRing(2)]}]);
    expect(start).toMatchObject(FLOAT64);
    expect(end).toMatchObject(FLOAT64);
  });

  test('lays out 64-bit positions again when a partial update adds a position that is not a 32-bit float', () => {
    const old = [ring(0, red), line(2, red)];
    const data = [...old, fineRing(4)];
    const steps = positionStorageAfter([{data: old}, {data, diff: [{startRow: 2, endRow: 3}]}]);
    expect(steps.map(step => step.start.type)).toEqual(['Float32Array', 'Float64Array']);
    expect(steps[1].start).toMatchObject(FLOAT64);
    expect(steps[1].end).toMatchObject(FLOAT64);
    expect(outlineAttributes([{data: old}, {data, diff: [{startRow: 2, endRow: 3}]}])).toEqual(
      outlineAttributes([{data}])
    );
  });

  test('changes the buffer layout when the positions change from 64-bit to 32-bit', () => {
    const steps = positionStorageAfter([{data: [fineRing(0), fineRing(2)]}, {data: [ring(0, red)]}]);
    expect(steps[0].start).toMatchObject(FLOAT64);
    // The old buffer is large enough, so deck.gl keeps it: the layout must change with the type.
    expect(steps[1].start).toMatchObject(FLOAT32);
    expect(steps[1].end).toMatchObject(FLOAT32);
  });
});
