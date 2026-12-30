// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/* eslint-disable import/no-extraneous-dependencies */
import {LayerExtension, WebMercatorViewport} from '@deck.gl/core';
import {_TerrainExtension as TerrainExtension} from '@deck.gl/extensions';
import {worldToLngLat} from '@math.gl/geospatial/web-mercator';
import {ScatterplotLayer} from '@deck.gl/layers';
import {testLayer} from '@deck.gl/test-utils/vitest';
import {NullDevice} from '@luma.gl/core/test-utils';
import type {ShaderPlugin} from '@luma.gl/shaders';
import {describe, expect, test, vi} from 'vitest';
import {CircleTranslateExtension} from '../src/circle-layer.ts';
import {getBasemapLayers} from '../src/index.ts';
import {getTileFeaturesInLngLat} from '../src/projected-tile-data.ts';

const SOURCES = {tiles: {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']}};

function point(properties = {}, coordinates = [1, 2]): any {
  return {
    type: 'Feature',
    geometry: {type: 'Point', coordinates},
    properties: {layerName: 'poi', ...properties}
  };
}

function circle(paint = {}, layout = {}): any {
  return {id: 'circles', type: 'circle', source: 'tiles', 'source-layer': 'poi', paint, layout};
}

function render(
  layers = [circle()],
  features = [point()],
  zoom = 12,
  {
    mode = 'map',
    bbox,
    geoJson = false,
    extensions,
    webgpu = false,
    styleProps
  }: {
    mode?: 'map' | 'globe';
    geoJson?: boolean;
    bbox?: {west: number; north: number; east: number; south: number};
    extensions?: unknown[];
    webgpu?: boolean;
    styleProps?: Record<string, unknown>;
  } = {}
): any[] {
  const vectorLayer: any = getBasemapLayers({
    idPrefix: 'test',
    mode,
    zoom,
    styleLayerProps: styleProps ? new Map([[layers[0], styleProps]]) : undefined,
    styleDefinition: {
      version: 8,
      sources: geoJson ? {tiles: {type: 'geojson', data: {type: 'FeatureCollection', features: []}}} : SOURCES,
      layers
    } as any
  }).find(layer => layer.id === 'test-tiles');
  return (
    vectorLayer?.props
      .renderSubLayers({
        id: 'test-tiles-tile',
        data: features,
        extensions,
        // As the vector tile layer tells its tiles on WebGPU.
        ...(webgpu ? {webgpuDevice: true} : {}),
        tile: {index: {x: 0, y: 0, z: 12}, bbox}
      })
      .filter(Boolean) ?? []
  );
}

function props(paint = {}, layout = {}): any {
  return render([circle(paint, layout)])[0].props;
}

describe('circle layers', () => {
  test('creates a ScatterplotLayer with pixel units', () => {
    const [layer] = render();
    expect(layer).toBeInstanceOf(ScatterplotLayer);
    expect(layer.constructor.layerName).toBe('ZoomPaintScatterplotLayer');
    expect(layer.props.radiusUnits).toBe('pixels');
    expect(layer.props.lineWidthUnits).toBe('pixels');
  });

  test('uses style specification defaults', () => {
    const p = props();
    expect(p.getRadius).toBe(5);
    expect(p.getFillColor).toEqual([0, 0, 0, 255]);
    expect(p.getLineColor).toEqual([0, 0, 0, 255]);
    expect(p.getLineWidth).toBe(0);
    expect(p.stroked).toBe(false);
    expect(p.hasBlur).toBe(false);
  });

  test('evaluates constant paint and places the stroke outside the radius', () => {
    const p = props({
      'circle-radius': 8,
      'circle-color': '#ff0000',
      'circle-opacity': 0.5,
      'circle-stroke-width': 4,
      'circle-stroke-color': '#00ff00',
      'circle-stroke-opacity': 0.25
    });
    expect(p.getRadius).toBe(10);
    expect(p.getLineWidth).toBe(4);
    expect(p.getFillColor).toEqual([255, 0, 0, 128]);
    expect(p.getLineColor).toEqual([0, 255, 0, 64]);
    expect(p.stroked).toBe(true);
  });

  test('evaluates data-driven paint per feature', () => {
    const p = props({
      'circle-radius': ['get', 'size'],
      'circle-color': ['match', ['get', 'kind'], 'a', '#ff0000', '#0000ff'],
      'circle-stroke-width': ['get', 'width']
    });
    expect(p.getRadius(point({size: 7, width: 2}))).toBe(8);
    expect(p.getRadius(point({size: 3, width: 0}))).toBe(3);
    expect(p.getLineWidth(point({width: 2}))).toBe(2);
    expect(p.getFillColor(point({kind: 'a'}))).toEqual([255, 0, 0, 255]);
    expect(p.getFillColor(point({kind: 'b'}))).toEqual([0, 0, 255, 255]);
  });

  test('evaluates zoom-dependent radius', () => {
    expect(
      props({'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 2, 14, 10]}).getRadius
    ).toBe(6);
  });

  test('evaluates layer-wide sizes and colors at the viewport zoom on both devices', () => {
    const interpolate = (a: unknown, b: unknown) => ['interpolate', ['linear'], ['zoom'], 15, a, 16, b];
    const layers = [circle({
      'circle-radius': interpolate(2, 12),
      'circle-stroke-width': interpolate(0, 20),
      'circle-color': interpolate('#000000', '#ffffff'),
      'circle-opacity': interpolate(0, 1),
      'circle-stroke-color': interpolate('#ff0000', '#00ff00'),
      'circle-stroke-opacity': interpolate(0, 1)
    })];
    const [layer] = render(layers, [point()], 15);
    const {size, fillColor, lineColor, blend} = layer.props.circleZoomPaint(15.1);
    expect(size[0]).toBeCloseTo(3);
    expect(size[1]).toBeCloseTo(2);
    expect(fillColor[0]).toBeCloseTo(0.1);
    expect(fillColor[3]).toBeCloseTo(0.1);
    expect(lineColor[0]).toBeCloseTo(0.9);
    expect(lineColor[1]).toBeCloseTo(0.1);
    expect(lineColor[3]).toBeCloseTo(0.1);
    expect(blend).toEqual([0, 0, 0, 0]);
    expect(layer.props.stroked).toBe(true);
    expect(layer.props.getNextCircleSize).toEqual([0, 0, 0]);

    const [webgpu] = render(layers, [point()], 15.1, {webgpu: true});
    expect(webgpu.props.circleZoomPaint(15.1)).toEqual({size, fillColor, lineColor, blend});
    expect(webgpu.props.stroked).toBe(true);
  });

  test('uses the supplied circle paint zoom when the viewport is in another style step', () => {
    const [layer] = render([circle({
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 5, 2, 6, 10]
    })], [point()], 5.5);
    expect(layer.props.circleZoomPaint(0).size[0]).toBe(6);
    expect(layer.props.circleZoomPaint(5.625).size[0]).toBe(7);
  });

  test('installs continuous circle shaders and attributes on a WebGPU device', () => {
    const [layer] = render([circle({
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 15, ['get', 'size'], 16, 8]
    })], [point({size: 4})], 15);
    layer.context = {viewport: new WebMercatorViewport(), device: {type: 'webgpu'}, defaultShaderModules: []};
    layer.state = {};
    const attributeManager = {getAttributes: () => ({}), addInstanced: vi.fn()};
    const getAttributeManager = vi.spyOn(layer, 'getAttributeManager').mockReturnValue(attributeManager);
    const updateState = vi.spyOn(ScatterplotLayer.prototype, 'updateState').mockImplementation(() => {});
    try {
      expect(layer.props.circleZoomPaint).toBeTypeOf('function');
      const {plugins, source} = layer.getShaders();
      expect(source).toContain('var attributes = input;');
      layer.updateState({props: layer.props, oldProps: layer.props, changeFlags: {}});
      expect.soft(plugins?.map(({name}: {name: string}) => name) ?? []).toContain('circleZoomPaint');
      expect.soft(attributeManager.addInstanced).toHaveBeenCalledOnce();
    } finally {
      getAttributeManager.mockRestore();
      updateState.mockRestore();
    }
  });

  test('keeps the next composite samples and their triggers within the attribute zoom step', () => {
    const datum = point({r0: 4, r1: 24, a0: 0.2, a1: 1});
    const interpolate = (a: unknown, b: unknown) => ['interpolate', ['linear'], ['zoom'], 15, a, 16, b];
    const layers = [circle({
      'circle-radius': interpolate(['get', 'r0'], ['get', 'r1']),
      'circle-stroke-width': interpolate(0, 20),
      'circle-opacity': interpolate(['get', 'a0'], ['get', 'a1']),
      'circle-blur': 0.5,
      'circle-translate': [3, 4]
    })];
    const [first] = render(layers, [datum], 15);
    const [inside] = render(layers, [datum], 15.2);
    const [next] = render(layers, [datum], 15.25);
    expect(first.props.getRadius(datum)).toBe(4);
    // The third value is the blur, which has no attribute of its own here.
    expect(first.props.getNextCircleSize(datum)).toEqual([9, 5, 0.5]);
    expect(first.props.getFillColor(datum)).toEqual([0, 0, 0, 51]);
    expect(first.props.getNextCircleFillColor(datum)).toEqual([0, 0, 0, 102]);
    expect(first.props.circleZoomPaint(15.1).size[1]).toBeCloseTo(2);
    const [radius, width, fill, stroke] = first.props.circleZoomPaint(15.1).blend;
    expect(radius).toBeCloseTo(0.4);
    expect(fill).toBeCloseTo(0.4);
    expect(width).toBe(0);
    expect(stroke).toBe(0);
    expect(inside.props.updateTriggers).toEqual(first.props.updateTriggers);
    expect(next.props.updateTriggers.getNextCircleSize).not.toBe(first.props.updateTriggers.getNextCircleSize);
    expect(next.props.updateTriggers.getNextCircleFillColor).not.toBe(first.props.updateTriggers.getNextCircleFillColor);
    expect(next.props.getRadius(datum)).toBe(9);
    expect(next.props.getNextCircleSize(datum)).toEqual([14, 10, 0.5]);
    expect(first.props.hasBlur).toBe(true);
    expect(first.props.extensions.some((extension: unknown) => extension instanceof CircleTranslateExtension)).toBe(true);
  });

  test('keeps stepped style paint when the sublayer overrides a paint accessor', () => {
    const layers = [circle({
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 15, 4, 16, 8],
      'circle-stroke-width': 2
    })];
    const [layer] = render(layers, [point()], 15.1, {styleProps: {getLineColor: [255, 0, 0, 255]}});
    expect(layer.props.circleZoomPaint).toBeNull();
    expect(layer.props.getRadius).toBe(5);
    expect(layer.props.getLineColor).toEqual([255, 0, 0, 255]);
  });

  test('keeps fill and stroke opacity independent', () => {
    const fill = props({'circle-opacity': 0.25, 'circle-stroke-width': 2});
    expect(fill.getFillColor[3]).toBe(64);
    expect(fill.getLineColor[3]).toBe(255);
    const stroke = props({'circle-stroke-opacity': 0.25, 'circle-stroke-width': 2});
    expect(stroke.getFillColor[3]).toBe(255);
    expect(stroke.getLineColor[3]).toBe(64);
  });

  test('a data-driven blur can be larger than the circle, but not negative', () => {
    const p = props({'circle-blur': ['get', 'blur']});
    expect(p.hasBlur).toBe(true);
    expect(p.getBlur(point({blur: -1}))).toBe(0);
    expect(p.getBlur(point({blur: 0.4}))).toBe(0.4);
    expect(p.getBlur(point({blur: 2}))).toBe(2);
  });

  test('expands MultiPoints, preserving parent geometry and properties', () => {
    const single = point();
    const multi = {
      ...point({size: 9}),
      geometry: {
        type: 'MultiPoint',
        coordinates: [
          [3, 4],
          [5, 6]
        ]
      }
    };
    const p = render([circle()], [single, multi])[0].props;
    expect(p.data).toHaveLength(3);
    expect(p.data[0]).toBe(single);
    expect(p.data.slice(1).map(p.getPosition)).toEqual([
      [3, 4],
      [5, 6]
    ]);
    expect(p.getPosition(single)).toEqual([1, 2]);
    for (const datum of p.data.slice(1)) {
      expect(datum.properties).toBe(multi.properties);
      expect(datum.geometry).toBe(multi.geometry);
    }
    // deck.gl picks and highlights the first row of a feature for each of its circles.
    expect([...p.data.attributes.rowIndexes.value]).toEqual([0, 1, 1]);
  });

  test('sorts the circles of a feature together, with their picking index', () => {
    const getLine = (key: number, y: number) => ({
      ...point({key}),
      geometry: {type: 'LineString', coordinates: [[0.25, y], [0.75, y]]}
    });
    const layer = circle({}, {'circle-sort-key': ['get', 'key']});
    const {data, getPosition} = render([layer], [getLine(2, 0.5), getLine(1, 0.25)])[0].props;
    expect(data.map(getPosition)).toEqual([[0.25, 0.25], [0.75, 0.25], [0.25, 0.5], [0.75, 0.5]]);
    expect([...data.attributes.rowIndexes.value]).toEqual([0, 0, 2, 2]);
  });

  test('two features with one geometry object have their own picking index', () => {
    const geometry = {type: 'LineString', coordinates: [[0.25, 0.5], [0.75, 0.5]]};
    const {data} = render([circle()], [1, 2].map(id => ({...point(), id, geometry})))[0].props;
    expect(data.map((row: any) => row.id)).toEqual([1, 1, 2, 2]);
    expect([...data.attributes.rowIndexes.value]).toEqual([0, 0, 2, 2]);
  });

  describe('at the vertices of lines and polygons', () => {
    // Tile-local coordinates. The vertices with a coordinate below 0, or of 1 or more, are of other tiles.
    const RING = [[0, 0], [0.75, 0], [0.75, 0.5], [0, 0]];
    const HOLE = [[0.5, 0.125], [0.625, 0.25], [0.625, 0.125], [0.5, 0.125]];
    const LINE = [[-0.125, 0.5], [0.25, 0.5], [0.875, 0.625], [1, 0.625], [1.125, 0.75]];
    const LINE_IN_TILE = [[0.25, 0.5], [0.875, 0.625]];
    const CASES = [
      {type: 'LineString', coordinates: LINE, expected: LINE_IN_TILE},
      {type: 'MultiLineString', coordinates: [LINE, RING], expected: [...LINE_IN_TILE, ...RING]},
      // MapLibre GL JS draws two circles where a ring closes.
      {type: 'Polygon', coordinates: [RING, HOLE], expected: [...RING, ...HOLE]},
      {type: 'MultiPolygon', coordinates: [[RING], [HOLE]], expected: [...RING, ...HOLE]}
    ];
    const createFeature = ({type, coordinates}: {type: string; coordinates: unknown}) => ({
      ...point({size: 9}),
      geometry: {type, coordinates}
    });

    test.each(CASES)('draws the vertices of a $type in its tile', geometry => {
      const feature = createFeature(geometry);
      const single = point();
      const [layer] = render([circle({'circle-radius': ['get', 'size']})], [feature, single]);
      const {data, getPosition, getRadius} = layer.props;
      expect(data.map(getPosition)).toEqual([...geometry.expected, single.geometry.coordinates]);
      // The style reads the properties and the type of the line or polygon.
      expect(getRadius(data[0])).toBe(9);
      expect(data[0].geometry).toBe(feature.geometry);
    });

    const index = {x: 2, y: 1, z: 2};
    test.each(
      CASES.flatMap(geometry => [
        // Both views add vertices along the long steps.
        {...geometry, mode: 'globe' as const, view: 'globe' as const},
        {...geometry, mode: 'map' as const, view: 'projected' as const}
      ])
    )('draws the same vertices of a $type in longitude and latitude ($view)', ({mode, view, ...geometry}) => {
      const toLngLat = ([x, y]: number[]) =>
        worldToLngLat([(512 / 4) * (index.x + x), 512 - (512 / 4) * (index.y + y)]);
      const [west, north] = toLngLat([0, 0]);
      const [east, south] = toLngLat([1, 1]);
      const features = getTileFeaturesInLngLat([createFeature(geometry)], index, view);
      const [layer] = render([circle()], features, 2, {mode, bbox: {west, north, east, south}});
      const positions: number[][] = layer.props.data.map(layer.props.getPosition);
      const expected = geometry.expected.map(toLngLat);
      expect(positions).toHaveLength(expected.length);
      positions.forEach((position, i) => {
        expect(position[0]).toBeCloseTo(expected[i][0], 9);
        expect(position[1]).toBeCloseTo(expected[i][1], 9);
      });
    });

    test.each(['tile', 'globe', 'projected'] as const)(
      'gives the circles of a line the result of `within` for the whole line (%s)',
      view => {
        const tile = {x: 0, y: 0, z: 12};
        const getLongitude = (x: number) => (360 / 2 ** tile.z) * x - 180;
        const [west, east] = [0.05, 0.5].map(getLongitude);
        const ring = [[west, 84], [east, 84], [east, 86], [west, 86], [west, 84]];
        // The area has the whole first line, and only one end of the second line.
        const lines = [[0.1, 0.3], [0.3, 0.8]].map(ends =>
          createFeature({type: 'LineString', coordinates: ends.map(x => [x, 0.5])})
        );
        const features = view === 'tile' ? lines : getTileFeaturesInLngLat(lines, tile, view);
        const isInArea = ['within', {type: 'Polygon', coordinates: [ring]}];
        const [layer] = render([circle({'circle-color': ['case', isInArea, '#ff0000', '#00ff00']})], features, 12, {
          mode: view === 'globe' ? 'globe' : 'map',
          bbox: {west: -180, north: 86, east: getLongitude(1), south: 84}
        });
        const colors = layer.props.data.map(layer.props.getFillColor);
        const [red, green] = [[255, 0, 0, 255], [0, 255, 0, 255]];
        expect(colors).toEqual([red, red, green, green]);
      }
    );

    test('draws nothing for a line outside its tile, or without a geometry', () => {
      const outside = createFeature({type: 'LineString', coordinates: [[1, 0.5], [1.1, 0.5]]});
      expect(render([circle()], [outside, {...outside, geometry: null}])).toEqual([]);
    });
  });

  test('a globe tile owns the west and north edges of its point and multipoint data', () => {
    const bbox = {west: 0, north: 10, east: 10, south: 0};
    const corner = point({}, [0, 10]);
    const multi = {
      ...point(),
      geometry: {type: 'MultiPoint', coordinates: [[5, 5], [10, 4], [4, 0], [-1, 2], [2, 11]]}
    };
    const features = [corner, multi, point({}, [11, 3])];
    const layer = circle();
    const draw = (mode: 'globe' | 'map', bounds = bbox) =>
      render([layer], features, 12, {mode, bbox: bounds})[0]?.props;
    const tile = draw('globe');
    expect(tile.data.map(tile.getPosition)).toEqual([[0, 10], [5, 5]]);
    expect(tile.data[0]).toBe(corner);
    expect(tile.data[1].geometry).toBe(multi.geometry);
    expect(draw('globe').data).toBe(tile.data);
    expect(draw('map').data).toHaveLength(7);
    const east = draw('globe', {...bbox, west: 10, east: 20});
    expect(east.data.map(east.getPosition)).toEqual([[10, 4], [11, 3]]);
    expect(draw('globe', {...bbox, west: 20, east: 30})).toBeUndefined();
  });

  test('a vector tile keeps centers on all four outer world edges', () => {
    // The tile header and the MVT decoder use different inverse Mercator formulas.
    const limit = Math.atan(Math.sinh(Math.PI)) * (180 / Math.PI);
    const bbox = {west: -180, east: 180, north: limit, south: -limit};
    const features = [[0, 256], [512, 256], [256, 512], [256, 0], [256, 0.001]].map(
      xy => point({}, worldToLngLat(xy))
    );
    const [tile] = render([circle()], features, 0, {mode: 'globe', bbox});
    expect(tile.props.data).toEqual(features);
    const [corner] = render([circle()], [point({}, [180, -limit]), point({}, [180.01, -limit]), point({}, [170, -limit - 0.01])], 1, {
      mode: 'globe', bbox: {west: 0, east: 180, north: 0, south: -limit}
    });
    expect(corner.props.data.map(corner.props.getPosition)).toEqual([[180, -limit]]);
  });

  test('the GeoJSON tiler supplies both antimeridian copies, so only the west copy draws', () => {
    const bbox = {west: -180, east: 180, north: 0, south: -10};
    const layer = circle();
    delete layer['source-layer'];
    const points = [point({}, [-180, 0]), point({}, [180, 0])];
    const [tile] = render([layer], points, 0, {mode: 'globe', bbox, geoJson: true});
    expect(tile.props.data.map(tile.props.getPosition)).toEqual([[-180, 0]]);
  });

  test.each(['Point', 'MultiPoint', 'LineString'])('reuses %s data across zoom steps', type => {
    const features = [
      type === 'Point'
        ? point()
        : {
            ...point(),
            geometry: {
              type,
              coordinates: [
                [0.25, 0.5],
                [0.75, 0.5]
              ]
            }
          }
    ];
    const layers = [circle()];
    const first = render(layers, features, 12)[0].props.data;
    expect(render(layers, features, 12.5)[0].props.data).toBe(first);
    if (type === 'Point') expect(first[0]).toBe(features[0]);
    const unfiltered = {...circle(), 'source-layer': undefined};
    if (type === 'Point') expect(render([unfiltered], features)[0].props.data).toBe(features);
  });

  test('sorts ascending with stable ties and caches the sorted array', () => {
    const features = [point({key: 2}), point({key: 1}), point({key: 2})];
    const layers = [circle({}, {'circle-sort-key': ['get', 'key']})];
    const data = render(layers, features)[0].props.data;
    expect(data).toEqual([features[1], features[0], features[2]]);
    expect(render(layers, features, 12.5)[0].props.data).toBe(data);
    layers[0].layout['circle-sort-key'] = ['-', 0, ['get', 'key']];
    expect(render(layers, features)[0].props.data).toEqual([features[0], features[2], features[1]]);
    expect(features[0].properties.key).toBe(2);
  });

  test('invalidates sorted data when a zoom-dependent sort key changes', () => {
    const features = [point({a: 1, b: 2}), point({a: 2, b: 1})];
    const layers = [
      circle(
        {},
        {
          'circle-sort-key': ['step', ['zoom'], ['get', 'a'], 13, ['get', 'b']]
        }
      )
    ];
    const first = render(layers, features, 12)[0].props.data;
    expect(first).toEqual(features);
    expect(render(layers, features, 13)[0].props.data).toEqual([features[1], features[0]]);
  });

  test('keeps tile order without a sort key', () => {
    const features = [point({key: 2}), point({key: 1})];
    expect(render([circle()], features)[0].props.data).toEqual(features);
  });

  test('applies filters', () => {
    const features = [point({keep: true}), point({keep: false})];
    expect(
      render([{...circle(), filter: ['==', ['get', 'keep'], true]}], features)[0].props.data
    ).toEqual([features[0]]);
  });

  test('applies minzoom and exclusive maxzoom', () => {
    const layers = [{...circle(), minzoom: 11, maxzoom: 13}];
    expect(render(layers, [point()], 10)).toEqual([]);
    expect(render(layers, [point()], 11)).toHaveLength(1);
    expect(render(layers, [point()], 13)).toEqual([]);
  });

  test('applies layout visibility', () => {
    expect(render([circle({}, {visibility: 'none'})])).toEqual([]);
  });

  test('translates circles on the ground, with their anchor, in both alignments', () => {
    for (const alignment of ['viewport', 'map']) {
      for (const anchor of [undefined, 'map', 'viewport']) {
        const p = props({
          'circle-translate': [3, 4],
          'circle-pitch-alignment': alignment,
          ...(anchor ? {'circle-translate-anchor': anchor} : {})
        });
        expect(p.extensions.some((e: unknown) => e instanceof CircleTranslateExtension)).toBe(
          true
        );
        expect(p.fillTranslate).toEqual([3, 4]);
        expect(p.fillTranslateAnchor).toBe(anchor ?? 'map');
        expect(p.getPixelOffset).toEqual([0, 0]);
      }
    }
  });

  test('without circle-translate, adds no translation', () => {
    const p = props({'circle-radius': 3});
    expect((p.extensions || []).some((e: unknown) => e instanceof CircleTranslateExtension)).toBe(
      false
    );
    expect(p.getPixelOffset).toEqual([0, 0]);
  });

  test('on WebGPU, translates on the ground with a viewport anchor in both alignments', () => {
    for (const alignment of ['viewport', 'map']) {
      const [layer] = render(
        [
          circle({
            'circle-translate': [3, 4],
            'circle-translate-anchor': 'viewport',
            'circle-pitch-alignment': alignment
          })
        ]
      );
      layer.context = {
        viewport: new WebMercatorViewport(),
        device: {type: 'webgpu'},
        defaultShaderModules: []
      };
      expect(
        (layer.props.extensions || []).some((e: unknown) => e instanceof CircleTranslateExtension)
      ).toBe(true);
      expect(layer.props.fillTranslate).toEqual([3, 4]);
      expect(layer.props.fillTranslateAnchor).toBe('viewport');
      expect(layer.props.getPixelOffset).toEqual([0, 0]);
      expect(layer.getShaders().plugins.map((plugin: {name: string}) => plugin.name)).toContain(
        'circleTranslate'
      );
    }
  });

  test('uses map pitch alignment or billboards by default', () => {
    expect(props({'circle-pitch-alignment': 'map'}).billboard).toBe(false);
    expect(props().billboard).toBe(true);
  });

  test('preserves draw order between fill and line layers', () => {
    const layers = [
      {...circle(), id: 'fill', type: 'fill'},
      circle(),
      {...circle(), id: 'line', type: 'line'}
    ];
    expect(render(layers).map(layer => layer.id)).toEqual([
      'test-tiles-tile-"fill"',
      'test-tiles-tile-"circles"-circle',
      'test-tiles-tile-"line"'
    ]);
  });

  test('disables a constant zero stroke and keeps a zoom-dependent stroke', () => {
    expect(props({'circle-stroke-width': 0}).stroked).toBe(false);
    const layers = [circle({'circle-stroke-width': ['step', ['zoom'], 0, 13, 2]})];
    const [layer] = render(layers, [point()], 12, {webgpu: true});
    expect(layer.props.stroked).toBe(true);
    expect(layer.props.circleZoomPaint(12).size[1]).toBe(0);
    expect(render(layers, [point()], 13, {webgpu: true})[0].props.stroked).toBe(true);
  });

  test('passes zoom-dependent feature accessor update triggers', () => {
    const expression = ['interpolate', ['linear'], ['zoom'], 10, ['get', 'a'], 14, ['get', 'b']];
    const p = props({
      'circle-radius': expression,
      'circle-stroke-width': expression,
      'circle-opacity': expression,
      'circle-stroke-opacity': expression
    });
    for (const name of ['getRadius', 'getLineWidth', 'getFillColor', 'getLineColor']) {
      // The zoom step, then the style values of the properties.
      expect(p.updateTriggers[name]).toMatch(/^12\|/);
    }
    const blur = props({'circle-blur': expression}).updateTriggers;
    expect(blur.getBlur).toMatch(/^12\|/);
    expect(blur.getNextCircleSize).toBeUndefined();
    // With a radius for the layer that changes with the zoom, the next size has the blur.
    const zoomRadius = {'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 2, 14, 10]};
    const both = props({...zoomRadius, 'circle-blur': expression}).updateTriggers;
    expect(both.getBlur).toBeUndefined();
    expect(both.getNextCircleSize).toContain(blur.getBlur);
    const [first, second] = [0.5, 0.7].map(
      value => props({'circle-radius': expression, 'circle-blur': value}).updateTriggers
    );
    expect(second.getNextCircleSize).not.toBe(first.getNextCircleSize);
  });

  test.each(['webgl', 'webgpu'])('adds its plugins to the shaders of the tile extensions on %s', type => {
    class InjectingExtension extends LayerExtension {
      static componentName = 'InjectingExtension';
      getShaders() {
        return {modules: [], inject: {'fs:#decl': '// extension'}, plugins: [{name: 'extension'}]};
      }
    }
    const extension = new InjectingExtension();
    const getShaders = (paint: Record<string, unknown>, mode: 'map' | 'globe' = 'map') => {
      const [layer] = render([circle(paint)], [point()], 12, {extensions: [extension], mode});
      expect(layer.props.extensions[0]).toBe(extension);
      layer.context = {viewport: new WebMercatorViewport(), device: {type}, defaultShaderModules: []};
      const {inject, plugins} = layer.getShaders();
      expect(inject['fs:#decl']).toContain('// extension');
      const names = plugins.map((plugin: ShaderPlugin) => plugin.name);
      return names.slice(names.indexOf('extension'));
    };
    expect(getShaders({})).toEqual(['extension', 'circleEdge']);
    expect(getShaders({'circle-blur': 0.5})).toEqual(['extension', 'circleEdge', 'circleBlur']);
    expect(getShaders({}, 'globe')).toEqual(['extension', 'circleEdge']);
    const onMap = {'circle-pitch-alignment': 'map'};
    expect(getShaders(onMap)).toEqual(['extension', 'circleEdge']);
    expect(getShaders(onMap, 'globe')).toEqual(['extension', 'circleEdge', 'circleGlobe']);
  });

  test.each([
    ['a constant radius', 'instanceCircleBlur', {}],
    [
      'a radius that changes with the zoom',
      'instanceNextCircleSize',
      {'circle-radius': ['interpolate', ['linear'], ['zoom'], 5, 1, 20, 9]}
    ]
  ])('a living layer with %s gets and loses the blur with a change of the style', (_, attribute, paint) => {
    /** The layer that a style with this paint draws, always with the same id. */
    const getProps = (blur: Record<string, unknown>) => ({
      ...props({...paint, ...blur}),
      id: 'living',
      data: [point()]
    });
    const states: {attribute: boolean; shader: boolean}[] = [];
    const onAfterUpdate = ({layer}: any) => {
      const {vs} = layer.getModels()[0];
      states.push({
        attribute: attribute in layer.getAttributeManager().getAttributes(),
        shader: vs.includes(`circleEdge_blur = max(circleEdge_blur, ${attribute}`)
      });
    };
    testLayer({
      Layer: render()[0].constructor,
      onError: error => {
        throw error;
      },
      testCases: [
        {title: 'without a blur', props: getProps({}), onAfterUpdate},
        {title: 'with a blur', updateProps: getProps({'circle-blur': 0.5}), onAfterUpdate},
        {title: 'without a blur again', updateProps: getProps({}), onAfterUpdate}
      ]
    });
    // The attribute of the next size is there with and without a blur.
    const hasAttribute = attribute === 'instanceNextCircleSize';
    const [without, withBlur] = [false, true].map(value => ({
      attribute: hasAttribute || value,
      shader: value
    }));
    expect(states).toEqual([without, withBlur, without]);
  });

  // Each paint adds one attribute, which a layer with columns does not have. With a radius that changes
  // with the zoom, the attribute of the next size has the blur.
  test.each([
    ['instanceCircleBlur', {'circle-blur': 0.5}],
    [
      'instanceNextCircleSize',
      {
        'circle-blur': 0.5,
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 5, 1, 20, ['get', 'size']]
      }
    ]
  ])('a living layer with %s changes between its style and the columns of an app', (attribute, paint) => {
    // deck.gl recognizes an Arrow vector by these members, and draws it without attributes.
    const radii = {length: 1, type: {typeId: 3}, data: [], get: () => 4};
    const getProps = (styleProps?: Record<string, unknown>) => ({
      ...render([circle(paint)], [point({size: 9})], 12, {styleProps})[0].props,
      id: 'living',
      data: [point({size: 9})]
    });
    const states: (string[] | null)[] = [];
    const onAfterUpdate = ({layer}: any) => {
      const {vs} = layer.getModels()[0];
      const names = ['instanceCircleBlur', 'instanceNextCircleSize'];
      const attributes = layer.getAttributeManager()?.getAttributes();
      states.push(attributes ? names.filter(name => name in attributes) : null);
      expect(names.filter(name => vs.includes(` ${name};`))).toEqual(states.at(-1) ?? []);
    };
    testLayer({
      Layer: render()[0].constructor,
      device: new NullDevice({}),
      onError: error => {
        throw error;
      },
      testCases: [
        {title: 'style', props: getProps(), onAfterUpdate},
        {title: 'columns', updateProps: getProps({getRadius: radii}), onAfterUpdate},
        {title: 'style again', updateProps: getProps(), onAfterUpdate}
      ]
    });
    expect(states).toEqual([[attribute], null, [attribute]]);
  });

  test('the translate extension adds the fill and globe GLSL plugins on WebGL', () => {
    const extension = new CircleTranslateExtension();
    const layer: any = {context: {device: {type: 'webgl'}}};
    const {plugins} = extension.getShaders.call(layer);
    expect(plugins.map(plugin => plugin.name)).toEqual(['fillTranslate', 'circleTranslateGlobe']);
  });

  test('the translate extension adds the circle WGSL plugin on WebGPU', () => {
    const extension = new CircleTranslateExtension();
    const layer: any = {context: {device: {type: 'webgpu'}}};
    const {plugins} = extension.getShaders.call(layer);
    expect(plugins.map(plugin => plugin.name)).toEqual(['circleTranslate']);
    const [plugin] = plugins;
    expect(plugin.module?.dependencies?.map(module => module.name)).toEqual(['fillTranslate']);
    expect(plugin.injections).toMatchObject([
      {stage: 'vertex', target: 'DECKGL_FILTER_SIZE', wgsl: expect.any(String)},
      {stage: 'vertex', target: 'DECKGL_FILTER_GL_POSITION', order: -1, wgsl: expect.any(String)}
    ]);
  });

  test.each([
    ['webgl', 'circleTranslateGlobe', 'glsl'],
    ['webgpu', 'circleTranslate', 'wgsl']
  ] as const)('circle translation clips an occluded moved billboard on %s', (type, name, language) => {
    const extension = new CircleTranslateExtension();
    const layer: any = {context: {device: {type}}};
    const {plugins} = extension.getShaders.call(layer);
    const plugin = plugins.find(candidate => candidate.name === name);
    expect(plugin?.injections).toContainEqual(
      expect.objectContaining({
        target: 'DECKGL_FILTER_GL_POSITION',
        [language]: expect.stringMatching(
          /if \(project_globe_is_occluded\(moved\.xyz\)\)\s*\{\s*\*?position = vec4(?:<f32>)?\(0\.0, 0\.0, 2\.0, 1\.0\);/
        )
      })
    );
  });

  test('circles are depth-tested, but not after an extrusion, and on a globe only on a terrain', () => {
    const extrusion = {id: 'buildings', type: 'fill-extrusion', source: 'tiles', 'source-layer': 'poi'};
    const getDepthCompare = (layers: any[], options: Parameters<typeof render>[3]) => {
      const {billboard, followsGlobe, parameters} = render(layers, [point()], 12, options).at(-1).props;
      expect(parameters.depthWriteEnabled).toBe(false);
      // In a depth test, the ground would hide the middle of a circle that follows the sphere.
      const isOnGlobe = options?.mode === 'globe' && !billboard;
      expect(followsGlobe).toBe(isOnGlobe && parameters.depthCompare === 'always');
      return parameters.depthCompare;
    };
    const onMap = circle({'circle-pitch-alignment': 'map'});
    for (const layer of [circle(), onMap]) {
      expect(getDepthCompare([layer], {mode: 'map'})).toBe('less-equal');
      expect(getDepthCompare([layer], {mode: 'globe'})).toBe('always');
      // After an extrusion, they draw over the buildings.
      expect(getDepthCompare([extrusion, layer], {mode: 'map'})).toBe('always');
      expect(getDepthCompare([extrusion, layer], {mode: 'globe'})).toBe('always');
      const extensions = [new TerrainExtension()];
      expect(getDepthCompare([layer], {mode: 'globe', extensions})).toBe('less-equal');
      // The application changes the props of the first style layer.
      const hidden = {mode: 'map', styleProps: {visible: false}} as const;
      expect(getDepthCompare([extrusion, layer], hidden)).toBe('less-equal');
      expect(getDepthCompare([layer], {mode: 'globe', styleProps: {extensions}})).toBe('less-equal');
      const parameters = {depthCompare: 'less-equal', depthWriteEnabled: false};
      expect(getDepthCompare([layer], {mode: 'globe', styleProps: {parameters}})).toBe('less-equal');
    }
  });

  test('on a globe, a translated circle on the sphere is depth-tested', () => {
    const getDepthCompare = (paint: Record<string, unknown>, styleProps?: Record<string, unknown>) =>
      render([circle(paint)], [point()], 12, {mode: 'globe', styleProps})[0].props.parameters.depthCompare;
    const translate = {'circle-translate': [0, -50]};
    // The shader hides a circle past the horizon that faces the viewer. For one on the sphere, back-face
    // culling does it, but a translation can turn the circle to the viewer.
    expect(getDepthCompare(translate)).toBe('always');
    expect(getDepthCompare(translate, {billboard: false})).toBe('less-equal');
    const onMap = {'circle-pitch-alignment': 'map'};
    expect(getDepthCompare({...onMap, ...translate})).toBe('less-equal');
    expect(getDepthCompare({...onMap, 'circle-translate': [0, 0]})).toBe('always');
  });

  test('on a globe, circles lie on the sphere with a map pitch alignment', () => {
    const render$ = (paint: Record<string, unknown>) =>
      render([circle(paint)], [point()], 12, {mode: 'globe'})[0].props;
    expect(render$({'circle-pitch-alignment': 'map'}).billboard).toBe(false);
    expect(render$({'circle-pitch-alignment': 'viewport'}).billboard).toBe(true);
    expect(render$({}).billboard).toBe(true);
    // Back-face culling hides the circles on the sphere that lie past the horizon.
    expect(render$({'circle-pitch-alignment': 'map'}).parameters.cullMode).toBe('back');
  });

  test('the squares of a living layer are divided for a map pitch alignment on a globe', () => {
    const getProps = (mode: 'map' | 'globe', alignment: string) => ({
      ...render([circle({'circle-pitch-alignment': alignment})], [point()], 12, {mode})[0].props,
      id: 'living',
      data: [point()]
    });
    const states: {vertices: number; shader: boolean}[] = [];
    const onAfterUpdate = ({layer}: any) => {
      const [{vertexCount, vs}] = layer.getModels();
      states.push({vertices: vertexCount, shader: vs.includes('circleGlobe_slope')});
    };
    testLayer({
      Layer: render()[0].constructor,
      onError: error => {
        throw error;
      },
      testCases: [
        {title: 'facing the viewer', props: getProps('globe', 'viewport'), onAfterUpdate},
        {title: 'on the globe', updateProps: getProps('globe', 'map'), onAfterUpdate},
        {title: 'on a map', updateProps: getProps('map', 'map'), onAfterUpdate},
        {title: 'on the globe again', updateProps: getProps('globe', 'map'), onAfterUpdate}
      ]
    });
    const [flat, divided] = [{vertices: 4, shader: false}, {vertices: 28, shader: true}];
    expect(states).toEqual([flat, divided, flat, divided]);
  });

  test.each([
    ['webgl', 'glsl', /size \*= circlePitchScale_center\.w \/ project\.focalDistance;/],
    ['webgpu', 'wgsl', /\*size = \*size \* \(center\.w \/ project\.focalDistance\);/]
  ] as const)('a viewport circle-pitch-scale scales the size by the depth of the center on %s', (
    type,
    language,
    source
  ) => {
    const pitchScale = (paint: Record<string, unknown>) =>
      (props(paint).extensions || []).filter(
        (extension: LayerExtension) =>
          (extension.constructor as any).extensionName === 'CirclePitchScaleViewportExtension'
      );
    expect(pitchScale({})).toEqual([]);
    expect(pitchScale({'circle-pitch-scale': 'map'})).toEqual([]);
    const [extension] = pitchScale({'circle-pitch-scale': 'viewport'});
    // Every sublayer shares one instance, so its extensions do not change between tiles.
    expect(pitchScale({'circle-pitch-scale': 'viewport', 'circle-radius': 3})[0]).toBe(extension);
    const layer: any = {context: {device: {type}}};
    const {plugins} = extension.getShaders.call(layer, extension);
    expect(plugins.map((plugin: any) => plugin.name)).toEqual(['circlePitchScaleViewport']);
    expect(plugins[0].injections).toContainEqual(
      expect.objectContaining({stage: 'vertex', target: 'DECKGL_FILTER_SIZE', [language]: expect.stringMatching(source)})
    );
  });
});
