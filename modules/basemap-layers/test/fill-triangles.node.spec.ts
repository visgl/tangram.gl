// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/* eslint-disable import/no-extraneous-dependencies */
// A fill of a vector tile in a map view draws triangles that a worker made with earcut. They must
// be the triangles that deck.gl's `SolidPolygonLayer` makes on the main thread from the same rings.
import {SolidPolygonLayer} from '@deck.gl/layers';
import {testLayer} from '@deck.gl/test-utils/vitest';
import {NullDevice} from '@luma.gl/core/test-utils';
import {describe, expect, test} from 'vitest';
import {getFillRings, MAX_FILL_RINGS} from '../src/fill-rings';
import {getBasemapLayers} from '../src/index.ts';
import {
  flattenFillPolygons,
  getFillPolygonData,
  getTileFillPolygons,
  setFillTriangles,
  triangulateFillPolygons
} from '../src/fill-triangles';

/** A closed square ring with its lower-left corner at (x, y), in thousandths of the tile. */
function square(x: number, y: number, size: number, clockwise = false): number[][] {
  const s = (value: number) => value / 1000;
  const ring = [
    [s(x), s(y)],
    [s(x + size), s(y)],
    [s(x + size), s(y + size)],
    [s(x), s(y + size)],
    [s(x), s(y)]
  ];
  return clockwise ? ring.reverse() : ring;
}

/** An outer ring the size of the tile, with `count` square holes, hole `i` of side `1 + (i % 7)`. */
function polygonWithHoles(count: number): number[][][] {
  const holes: number[][][] = [];
  for (let i = 0; i < count; i++) {
    holes.push(square(10 + (i % 40) * 20, 10 + Math.floor(i / 40) * 20, 1 + (i % 7)));
  }
  return [square(0, 0, 1000), ...holes];
}

/** A concave ring, which earcut cuts in more than one way. */
const concave = [
  [0.1, 0.1],
  [0.9, 0.1],
  [0.9, 0.9],
  [0.5, 0.4],
  [0.1, 0.9]
];

/** The positions and triangles that deck.gl makes for `polygons` on the main thread. */
function getMainThreadTriangles(polygons: number[][][][]): {
  positions: number[];
  indices: number[];
  vertexStarts: number[];
} {
  const device = new NullDevice({_cachePipelines: false});
  Object.defineProperty(device, 'type', {value: 'webgl'});
  let result: ReturnType<typeof getMainThreadTriangles> | undefined;
  try {
    testLayer({
      Layer: SolidPolygonLayer as any,
      device,
      draw: false,
      onError: error => {
        throw error;
      },
      testCases: [
        {
          title: 'triangulates on the main thread',
          props: {
            data: polygons.map(polygon => ({polygon})),
            getPolygon: (row: any) => row.polygon,
            coordinateSystem: 'cartesian',
            positionFormat: 'XY'
          },
          onAfterUpdate: ({layer}: {layer: any}) => {
            const tesselator = layer.state.polygonTesselator;
            const positions = Array.from(tesselator.get('positions') as Float64Array).filter(
              (_, index) => index % 3 !== 2
            );
            result = {
              positions: positions.slice(0, tesselator.instanceCount * 2),
              indices: Array.from(tesselator.get('indices') as Uint32Array),
              vertexStarts: Array.from(tesselator.vertexStarts as number[])
            };
          }
        }
      ]
    });
  } finally {
    device.destroy();
  }
  return result!;
}

/** The triangles of the worker for `polygons`, with indices into all of their positions. */
function getWorkerTriangles(polygons: number[][][][]) {
  const triangles = triangulateFillPolygons(flattenFillPolygons(polygons));
  const indices: number[] = [];
  for (let polygon = 0; polygon < polygons.length; polygon++) {
    for (let i = triangles.indexStarts[polygon]; i < triangles.indexStarts[polygon + 1]; i++) {
      indices.push(triangles.indices[i] + triangles.vertexStarts[polygon]);
    }
  }
  return {
    positions: Array.from(triangles.positions),
    indices,
    vertexStarts: Array.from(triangles.vertexStarts)
  };
}

describe('triangulateFillPolygons', () => {
  const cases: [string, number[][][][]][] = [
    ['a square', [[square(0, 0, 1000)]]],
    ['a clockwise square', [[square(0, 0, 1000, true)]]],
    ['a ring that is not closed', [[concave]]],
    ['a concave ring', [[[...concave, concave[0]]]]],
    ['a polygon with holes', [polygonWithHoles(30)]],
    ['a hole of the wrong winding', [[square(0, 0, 1000), square(100, 100, 300, true)]]],
    [
      'the polygons of a multipolygon',
      [[square(0, 0, 400)], [square(500, 500, 400), square(600, 600, 100)], [concave]]
    ],
    [
      'degenerate rings',
      [
        [[[0.1, 0.1], [0.2, 0.2], [0.3, 0.3], [0.1, 0.1]]],
        [[[0.5, 0.5], [0.6, 0.6]]],
        [[[0.5, 0.5]]],
        [square(0, 0, 1000), [[0.2, 0.2], [0.2, 0.2], [0.2, 0.2]]]
      ]
    ]
  ];
  for (const [title, polygons] of cases) {
    test(`makes the main-thread triangles of ${title}`, () => {
      const main = getMainThreadTriangles(polygons);
      expect(main.vertexStarts.at(-1)).toBeGreaterThan(0);
      expect(getWorkerTriangles(polygons)).toEqual(main);
    });
  }

  test('triangulates the outer ring and the largest holes only', () => {
    const rings = polygonWithHoles(600);
    const input = flattenFillPolygons([rings]);
    expect(input.polygonStarts[1]).toBe(MAX_FILL_RINGS);
    expect(getWorkerTriangles([rings])).toEqual(getMainThreadTriangles([getFillRings(rings)]));
  });

  test('leaves out empty rings, and a polygon without an outer ring', () => {
    const outer = square(0, 0, 1000);
    const hole = square(100, 100, 300);
    const expected = getWorkerTriangles([[outer, hole]]);
    const end = expected.vertexStarts[1];
    expect(end).toBe(10);
    expect(getWorkerTriangles([[outer, [], hole], [[]], []])).toEqual({
      ...expected,
      vertexStarts: [0, end, end, end]
    });
  });

  test('returns transferable typed arrays', () => {
    const triangles = triangulateFillPolygons(flattenFillPolygons([polygonWithHoles(3)]));
    expect(triangles.positions).toBeInstanceOf(Float64Array);
    expect(triangles.indices).toBeInstanceOf(Uint32Array);
    expect(triangles.vertexStarts).toBeInstanceOf(Uint32Array);
    expect(triangles.indexStarts).toBeInstanceOf(Uint32Array);
  });
});

describe('getTileFillPolygons', () => {
  const wood = {
    type: 'Feature',
    geometry: {type: 'Polygon', coordinates: [square(0, 0, 100)]},
    properties: {layerName: 'landcover'}
  };
  const lakes = {
    type: 'Feature',
    geometry: {
      type: 'MultiPolygon',
      coordinates: [[square(200, 200, 100)], [square(400, 400, 100)]]
    },
    properties: {layerName: 'water'}
  };
  const road = {
    type: 'Feature',
    geometry: {type: 'LineString', coordinates: [[0, 0], [1, 1]]},
    properties: {layerName: 'transportation'}
  };

  test('takes the polygons of the source layers that fills draw', () => {
    expect(getTileFillPolygons([wood, lakes, road], new Set(['water']))).toEqual([
      lakes.geometry.coordinates[0],
      lakes.geometry.coordinates[1]
    ]);
    const all = getTileFillPolygons([wood, lakes, road], null);
    expect(all).toHaveLength(3);
    expect(all[0]).toBe(wood.geometry.coordinates);
  });
});

describe('getFillPolygonData', () => {
  const polygons = [[square(0, 0, 100)], polygonWithHoles(3), [concave]];
  setFillTriangles(polygons, triangulateFillPolygons(flattenFillPolygons(polygons)));
  const row = (coordinates: number[][][], index: number) => ({
    geometry: {type: 'Polygon', coordinates},
    __source: {index, object: {id: index}}
  });

  test('builds binary rows in the order of the rows, which pick their own feature', () => {
    const rows = [row(polygons[2], 0), row(polygons[0], 1), row(polygons[1], 2)];
    const data = getFillPolygonData(rows)!;
    expect(data).not.toBeNull();
    expect(data).toHaveLength(3);
    for (let i = 0; i < rows.length; i++) {
      expect(data[i]).toBe(rows[i]);
    }
    const expected = getWorkerTriangles([polygons[2], polygons[0], polygons[1]]);
    expect(Array.from(data.attributes.getPolygon.value)).toEqual(expected.positions);
    expect(data.attributes.getPolygon.size).toBe(2);
    expect(Array.from(data.attributes.indices)).toEqual(expected.indices);
    expect(Array.from(data.startIndices)).toEqual(expected.vertexStarts);
  });

  test('draws the same triangles as the main thread', () => {
    const rows = [row(polygons[1], 0), row(polygons[2], 1)];
    const data = getFillPolygonData(rows)!;
    const device = new NullDevice({_cachePipelines: false});
    Object.defineProperty(device, 'type', {value: 'webgl'});
    let indices: number[] = [];
    try {
      testLayer({
        Layer: SolidPolygonLayer as any,
        device,
        draw: false,
        onError: error => {
          throw error;
        },
        testCases: [
          {
            title: 'draws supplied triangles',
            props: {data, _normalize: false, coordinateSystem: 'cartesian', positionFormat: 'XY'},
            onAfterUpdate: ({layer}: {layer: any}) => {
              const tesselator = layer.state.polygonTesselator;
              const attributes = layer.getAttributeManager().attributes;
              indices = Array.from(attributes.indices.value);
              expect(Array.from(attributes.vertexPositions.value).slice(0, 4)).toEqual(
                Array.from(data.attributes.getPolygon.value.slice(0, 4))
              );
              expect(tesselator.vertexCount).toBe(data.attributes.indices.length);
              expect(layer.getNumInstances()).toBe(data.startIndices[2]);
            }
          }
        ]
      });
    } finally {
      device.destroy();
    }
    expect(indices).toEqual(getMainThreadTriangles([polygons[1], polygons[2]]).indices);
  });

  test('returns null when a row has no triangles from the worker', () => {
    expect(getFillPolygonData([row(polygons[0], 0), row([square(0, 0, 5)], 1)])).toBeNull();
  });

  test('returns null for no rows', () => {
    expect(getFillPolygonData([])).toBeNull();
  });
});

const SOURCES = {tiles: {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']}};

/** Initializes a style layer's tile sublayer for `features` in a map view; returns its fill. */
function initializeMapFill(features: unknown[], styleLayer: Record<string, unknown>): any {
  const vectorLayer: any = getBasemapLayers({
    idPrefix: 'test',
    mode: 'map',
    zoom: 12,
    styleDefinition: {
      version: 8,
      sources: SOURCES,
      layers: [{...styleLayer, source: 'tiles', 'source-layer': 'wood'}]
    } as any
  }).find(layer => layer.id === 'test-tiles');
  const [layer] = [
    vectorLayer.props.renderSubLayers({
      id: 'test-tiles-tile',
      data: features,
      tile: {index: {x: 0, y: 0, z: 12}}
    })
  ].flat(3);
  const device = new NullDevice({_cachePipelines: false});
  Object.defineProperty(device, 'type', {value: 'webgl'});
  let fill: any;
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
            extensions: layer.props.extensions ?? [],
            // The tile's features of the style layer, filtered and sorted.
            data: layer.props.data,
            coordinateOrigin: [0, 0, 0],
            coordinateSystem: 'cartesian',
            opacity: 1,
            visible: true
          },
          onAfterUpdate: ({subLayers}: {subLayers: any[]}) => {
            fill = subLayers.find(sublayer => sublayer.id.endsWith('polygons-fill'));
            if (fill) {
              fill = {
                props: fill.props,
                indices: Array.from(fill.getAttributeManager().attributes.indices.value),
                vertexCount: fill.state.polygonTesselator.vertexCount
              };
            }
          }
        }
      ]
    });
  } finally {
    device.destroy();
  }
  return fill;
}

describe('a fill sublayer in a map view', () => {
  const FILL = {id: 'wood', type: 'fill', paint: {'fill-color': '#0f0'}};
  /** Features of the source layer `wood`, with a rank, and their triangles from the worker. */
  function getFeatures(triangulate = true) {
    const features = [
      {geometry: {type: 'Polygon', coordinates: polygonWithHoles(20)}, rank: 3},
      {
        geometry: {
          type: 'MultiPolygon',
          coordinates: [[square(0, 0, 300)], [[...concave, concave[0]]]]
        },
        rank: 1
      },
      {geometry: {type: 'Polygon', coordinates: [square(500, 500, 400, true)]}, rank: 2}
    ].map(({geometry, rank}, id) => ({
      type: 'Feature',
      id,
      geometry,
      properties: {layerName: 'wood', rank}
    }));
    if (triangulate) {
      const polygons = getTileFillPolygons(features, new Set(['wood']));
      setFillTriangles(polygons, triangulateFillPolygons(flattenFillPolygons(polygons)));
    }
    return features;
  }

  test('draws the triangles of the worker, as the main thread draws them', () => {
    const fill = initializeMapFill(getFeatures(), FILL);
    const mainThread = initializeMapFill(getFeatures(false), FILL);
    expect(fill.props._normalize).toBe(false);
    expect(fill.props.data.attributes.indices).toBeInstanceOf(Uint32Array);
    expect(mainThread.props._normalize).toBe(true);
    expect(mainThread.props.data.attributes).toBeUndefined();
    expect(fill.indices).toEqual(mainThread.indices);
    expect(fill.vertexCount).toBe(mainThread.vertexCount);
  });

  test('uses the triangles of the worker on WebGL and WebGPU', () => {
    const vectorLayer: any = getBasemapLayers({
      idPrefix: 'test',
      mode: 'map',
      zoom: 12,
      styleDefinition: {
        version: 8,
        sources: SOURCES,
        layers: [{...FILL, source: 'tiles', 'source-layer': 'wood'}]
      } as any
    }).find(layer => layer.id === 'test-tiles');
    const [tileLayer] = [
      vectorLayer.props.renderSubLayers({
        id: 'test-tiles-tile',
        data: getFeatures(),
        tile: {index: {x: 0, y: 0, z: 12}}
      })
    ].flat(3);
    for (const type of ['webgl', 'webgpu']) {
      const layer: any = new tileLayer.constructor({...tileLayer.props, coordinateSystem: 'cartesian'});
      layer.context = {device: {type}};
      // `null`: the fill draws the worker's tile-local triangles.
      expect(layer.getWorkerTrianglesProjection()).toBeNull();
    }
  });

  test('keeps the rows, so that accessors and picking get the same features', () => {
    const features = getFeatures();
    const fill = initializeMapFill(features, FILL);
    expect(fill.props.data.map((row: any) => row.__source.object)).toEqual([
      features[0],
      features[1],
      features[1],
      features[2]
    ]);
    expect(fill.props.data.map((row: any) => row.__source.index)).toEqual([0, 1, 1, 2]);
  });

  test('follows the fill-sort-key order of the features', () => {
    const sorted = {...FILL, layout: {'fill-sort-key': ['get', 'rank']}};
    const fill = initializeMapFill(getFeatures(), sorted);
    const mainThread = initializeMapFill(getFeatures(false), sorted);
    expect(fill.props.data.map((row: any) => row.__source.object.properties.rank)).toEqual([
      1, 1, 2, 3
    ]);
    expect(fill.indices).toEqual(mainThread.indices);
  });

  test('triangulates on the main thread without the triangles of the worker', () => {
    const fill = initializeMapFill(getFeatures(false), FILL);
    expect(fill.props.data.attributes).toBeUndefined();
    expect(fill.indices.length).toBeGreaterThan(0);
  });

  test('leaves an extruded fill on the main thread', () => {
    const extrusion = initializeMapFill(getFeatures(), {
      id: 'wood',
      type: 'fill-extrusion',
      paint: {'fill-extrusion-color': '#0f0', 'fill-extrusion-height': 10}
    });
    expect(extrusion.props.data.attributes).toBeUndefined();
  });
});
