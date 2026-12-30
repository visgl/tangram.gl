// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {afterEach, describe, expect, test, vi} from 'vitest';
import {
  _CustomProjectionViewport as CustomProjectionViewport,
  _GlobeViewport as GlobeViewport,
  LayerExtension,
  WebMercatorViewport,
  log
} from '@deck.gl/core';
import {PathLayer} from '@deck.gl/layers';
import {testLayer} from '@deck.gl/test-utils/vitest';
import {projectionEngine} from '@math.gl/geospatial/projection';
import {getBasemapLayers} from '../src/index';
import {getGeoJsonTileFeatures, getGeoJsonVtOptions} from '../src/geojson-source';
import {
  LineGradientExtension,
  getLineClip,
  getLineGradientRamp
} from '../src/line-gradient-extension';
import {createSegmentAttributeUpdate} from '../src/line-metrics';
import {getCommonUnitScale} from '../src/projected-viewport';

afterEach(() => {
  vi.restoreAllMocks();
});

const LINE = {
  type: 'Feature',
  properties: {name: 'route'},
  geometry: {
    type: 'LineString',
    coordinates: [
      [-90, 20],
      [-10, 20],
      [90, 20]
    ]
  }
};

const RAINBOW = [
  'interpolate',
  ['linear'],
  ['line-progress'],
  0,
  '#0000ff',
  0.5,
  '#00ff00',
  1,
  '#ff0000'
];

/** The RGBA pixel of a ramp at `index`. */
function pixel(ramp: ReturnType<typeof getLineGradientRamp>, index: number): number[] {
  return Array.from(ramp!.image.data.subarray(index * 4, index * 4 + 4));
}

describe('lineMetrics', () => {
  test('is passed to geojson-vt', () => {
    expect(getGeoJsonVtOptions({type: 'geojson', data: LINE}).lineMetrics).toBe(false);
    const options = getGeoJsonVtOptions({type: 'geojson', data: LINE, lineMetrics: true});
    expect(options.lineMetrics).toBe(true);
  });

  test("records each tiled line's part of its whole line, as MapLibre reads it", async () => {
    const source = {type: 'geojson', data: LINE, lineMetrics: true, buffer: 0};
    // The zoom 1 tiles split the line at longitude 0, half way along it.
    const [west] = await getGeoJsonTileFeatures(source, {x: 0, y: 0, z: 1});
    const [east] = await getGeoJsonTileFeatures(source, {x: 1, y: 0, z: 1});
    expect(getLineClip(west as any)).toEqual([0, expect.closeTo(0.5, 6)]);
    expect(getLineClip(east as any)).toEqual([expect.closeTo(0.5, 6), 1]);
    expect(west.properties).toMatchObject({name: 'route'});
    // Without lineMetrics, a line runs over its whole length.
    const [plain] = await getGeoJsonTileFeatures(
      {...source, lineMetrics: false},
      {x: 0, y: 0, z: 1}
    );
    expect(getLineClip(plain as any)).toEqual([0, 1]);
  });
});

describe('getLineGradientRamp', () => {
  test('evaluates line-progress from 0 at the first pixel to the last, unpremultiplied', () => {
    const ramp = getLineGradientRamp({
      paint: {
        'line-gradient': [
          'interpolate',
          ['linear'],
          ['line-progress'],
          0,
          'rgba(0, 0, 255, 0.5)',
          1,
          '#ff0000'
        ]
      }
    });
    expect(ramp!.image.width).toBe(256);
    expect(ramp!.image.height).toBe(1);
    expect(pixel(ramp, 0)).toEqual([0, 0, 255, 128]);
    expect(pixel(ramp, 255)).toEqual([255, 0, 0, 255]);
    expect(ramp!.textureParameters).toMatchObject({
      minFilter: 'linear',
      magFilter: 'linear',
      mipmapFilter: 'none'
    });
  });

  test('interpolates between stops', () => {
    const ramp = getLineGradientRamp({paint: {'line-gradient': RAINBOW}});
    // Pixel 51 is at progress 0.2: 40% of the way from blue to green.
    const [r, g, b] = pixel(ramp, 51);
    expect(r).toBe(0);
    expect(g).toBeGreaterThan(90);
    expect(g).toBeLessThan(115);
    expect(b).toBeGreaterThan(140);
  });

  test('draws a step gradient wider and with the nearest pixel, as MapLibre', () => {
    const ramp = getLineGradientRamp({
      paint: {'line-gradient': ['step', ['line-progress'], '#0000ff', 0.5, '#ff0000']}
    });
    const {width} = ramp!.image;
    expect(width).toBe(2048);
    expect(ramp!.textureParameters).toMatchObject({minFilter: 'nearest', magFilter: 'nearest'});
    expect(pixel(ramp, Math.floor((width - 1) / 2))).toEqual([0, 0, 255, 255]);
    expect(pixel(ramp, Math.ceil((width - 1) / 2))).toEqual([255, 0, 0, 255]);
  });

  test('is null without a valid gradient, and cached while the value is unchanged', () => {
    vi.spyOn(log, 'warn').mockReturnValue(() => {});
    expect(getLineGradientRamp({paint: {}})).toBeNull();
    expect(getLineGradientRamp({paint: {'line-gradient': ['zoom']}})).toBeNull();
    const styleLayer = {paint: {'line-gradient': RAINBOW} as Record<string, unknown>};
    const ramp = getLineGradientRamp(styleLayer);
    expect(getLineGradientRamp(styleLayer)).toBe(ramp);
    styleLayer.paint['line-gradient'] = [...RAINBOW];
    expect(getLineGradientRamp(styleLayer)).not.toBe(ramp);
  });
});

describe('segment distances', () => {
  /** A `PathLayer` stand-in holding two paths: three vertices, then two, each with padding. */
  function fakePathLayer() {
    // Path 0: (0, 0) - (3, 4) - (3, 10), 5 + 6 long. Path 1: (0, 0) - (0, 2).
    const positions = [0, 0, 0, 3, 4, 0, 3, 10, 0, 0, 0, 0, 0, 0, 0, 0, 2, 0, 0, 0, 0];
    return {
      props: {data: [{clip: [0.5, 1]}, {clip: [0, 0.25]}]},
      context: {viewport: new WebMercatorViewport({})},
      state: {
        pathTesselator: {
          vertexStarts: [0, 4],
          instanceCount: 7,
          get: (name: string) => (name === 'positions' ? positions : null),
          getPathSegmentIndices: (row: number) => (row === 0 ? [0, 1] : [4])
        }
      },
      projectPosition: (position: number[]) => position
    };
  }

  test('measure each segment from its path start, with its path object; padding gets 0', () => {
    const attribute: any = {size: 3, value: new Float32Array(7 * 3).fill(-1)};
    const indices: number[] = [];
    const update = createSegmentAttributeUpdate(({start, end, length}, {object, objectInfo}) => {
      indices.push(objectInfo.index);
      return [start, end, length * object.clip[1]];
    });
    update.call(fakePathLayer() as any, attribute, {startRow: 0, endRow: 2});
    expect(Array.from(attribute.value)).toEqual(
      [0, 5, 11, 5, 11, 11, 0, 0, 0, 0, 0, 0, 0, 2, 0.5, 0, 0, 0, 0, 0, 0].map(Math.fround)
    );
    expect(indices).toEqual([0, 0, 1]);
  });

  test('update only the rows asked for', () => {
    const attribute: any = {size: 1, value: new Float32Array(7).fill(-1)};
    const update = createSegmentAttributeUpdate(({end}) => [end]);
    update.call(fakePathLayer() as any, attribute, {startRow: 1, endRow: 2});
    expect(Array.from(attribute.value)).toEqual([-1, -1, -1, -1, 2, 0, 0]);
  });

  /** The length of a path as a `PathLayer` in a view measures it. */
  function measurePath(
    viewport: any,
    path: number[][],
    {isMercator, ...props}: {isMercator?: boolean; coordinateSystem?: string} = {}
  ): number {
    class LengthExtension extends LayerExtension {
      initializeState(this: any) {
        const update = createSegmentAttributeUpdate(({length}) => [length], {isMercator});
        this.getAttributeManager().addInstanced({lengths: {size: 1, accessor: 'getPath', update}});
      }
    }
    let lengths: number[] = [];
    testLayer({
      Layer: PathLayer,
      viewport,
      onError: (error: Error) => expect(error).toBeUndefined(),
      testCases: [
        {
          title: 'path',
          props: {data: [path], getPath: (d: any) => d, extensions: [new LengthExtension()], ...props},
          onAfterUpdate: ({layer}: any) => {
            lengths = Array.from(layer.getAttributeManager().getAttributes().lengths.value);
          }
        }
      ]
    } as any);
    return Math.max(...lengths);
  }

  const VIEW = {longitude: 10, latitude: 48, zoom: 6, width: 512, height: 512};

  test('are lengths on the Web Mercator map in each kind of view', async () => {
    const path = [
      [9, 47],
      [10.5, 48.5],
      [11, 49]
    ];
    const length = measurePath(new WebMercatorViewport(VIEW), path);
    expect(length).toBeGreaterThan(5);
    expect(Math.abs(measurePath(new GlobeViewport(VIEW), path) / length - 1)).toBeLessThan(0.001);

    // A projected view has other common units: the size of a pattern is converted to them.
    const crs = await projectionEngine.getCRS('EPSG:32632');
    const projected = new CustomProjectionViewport({...VIEW, crs, center: [10, 48, 0]} as any);
    const projectedLength = measurePath(projected, path) / getCommonUnitScale(projected);
    expect(Math.abs(projectedLength / length - 1)).toBeLessThan(0.01);

    // A worker can give the positions in the projection of the view.
    const positions = path.map(([longitude, latitude]) => crs.converter.WGS84.from([longitude, latitude, 0]));
    const workerLength = measurePath(projected, positions as number[][], {coordinateSystem: 'EPSG:32632'});
    expect(workerLength / getCommonUnitScale(projected)).toBeCloseTo(projectedLength, 4);

    // The progress of a gradient is a share of the length on the map.
    const mercator = {isMercator: true};
    expect(measurePath(projected, path, mercator) / length).toBeCloseTo(1, 4);
    expect(
      measurePath(projected, positions as number[][], {...mercator, coordinateSystem: 'EPSG:32632'}) / length
    ).toBeCloseTo(1, 4);
  });

  test('on a globe, go on to longitude 180, which is -180 too', () => {
    const viewport = new GlobeViewport({...VIEW, longitude: 178, latitude: 10});
    for (const side of [1, -1]) {
      const path = [
        [178 * side, 10],
        [180 * side, 10]
      ];
      expect(measurePath(viewport, path)).toBeCloseTo((2 / 360) * 512, 3);
    }
  });
});

describe('line-gradient sublayers', () => {
  function sublayers(source: Record<string, unknown>, paint: Record<string, unknown>) {
    const layers = getBasemapLayers({
      idPrefix: 'test',
      mode: 'map',
      zoom: 4,
      styleDefinition: {
        version: 8,
        sources: {routes: {type: 'geojson', data: LINE, ...source}},
        layers: [
          {
            id: 'route',
            type: 'line',
            source: 'routes',
            paint: {'line-color': '#ff00ff', 'line-gradient': RAINBOW, ...paint}
          }
        ]
      } as any
    });
    const vectorLayer: any = layers.find(layer => layer.id === 'test-routes');
    return vectorLayer.props
      .renderSubLayers({
        pickable: false,
        visible: true,
        opacity: 1,
        modelMatrix: null,
        coordinateSystem: 'default',
        coordinateOrigin: [0, 0, 0],
        extensions: [],
        highlightedObjectIndex: -1,
        highlightColor: [0, 0, 128, 128],
        wrapLongitude: false,
        id: 'test-routes-tile',
        data: [{...LINE, properties: {geojsonvt_clip_start: 0.25, geojsonvt_clip_end: 0.75}}],
        tile: {index: {x: 0, y: 0, z: 4}}
      })
      .flat()
      .filter(Boolean);
  }

  test('draw the ramp in white, at line-opacity, with each line clip', () => {
    const [layer] = sublayers({lineMetrics: true}, {'line-opacity': 0.5});
    expect(layer.props.extensions.some((e: any) => e instanceof LineGradientExtension)).toBe(true);
    expect(layer.props.getLineColor).toEqual([255, 255, 255, 128]);
    expect(layer.props.lineGradientImage.width).toBe(256);
    expect(layer.props.textureParameters).toMatchObject({mipmapFilter: 'none'});
    expect(layer.props.getLineClip(layer.props.data[0])).toEqual([0.25, 0.75]);
  });

  test('name what they need for the vertices near sharp corners', () => {
    // The zoom 4 tile is drawn at zoom 4, and the line reaches 5 pixels from its path, or the
    // width of one line, half the gap and the offset.
    const [layer] = sublayers({lineMetrics: true}, {'line-width': 10});
    expect(layer.props).toMatchObject({linePixelSize: 1 / 512, getLineReach: 5});
    const [gap] = sublayers(
      {lineMetrics: true}, {'line-width': 3, 'line-gap-width': 8, 'line-offset': -2}
    );
    expect(gap.props.getLineReach).toBe(9);
    // A line in one color has no value that its joins could change.
    const [plain] = sublayers({}, {'line-width': 10, 'line-gradient': undefined});
    expect(plain.props.linePixelSize).toBeUndefined();
  });

  test('uses the line gradient shader on WebGPU', () => {
    const extension = new LineGradientExtension();
    const path = {context: {device: {type: 'webgpu'}}, state: {pathTesselator: {}}} as any;
    const shaders = extension.getShaders.call(path, extension);
    expect(shaders?.plugins?.map((plugin: any) => plugin.name)).toEqual(['lineSegment', 'lineGradient']);
  });

  test('need a GeoJSON source with lineMetrics: otherwise line-color, with a warning', () => {
    const warn = vi.spyOn(log, 'warn').mockReturnValue(() => {});
    const [layer] = sublayers({}, {});
    expect(layer.props.extensions.some((e: any) => e instanceof LineGradientExtension)).toBe(false);
    expect(layer.props.getLineColor).toEqual([255, 0, 255, 255]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('lineMetrics'));
  });
});
