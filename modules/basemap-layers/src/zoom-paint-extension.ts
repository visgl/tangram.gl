// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {LayerExtension} from '@deck.gl/core';
import type {Accessor, AttributeManager, Layer, LayerContext, UpdateParameters} from '@deck.gl/core';
import type {Device} from '@luma.gl/core';
import type {ShaderPlugin} from '@luma.gl/shaders';
import {createDataTable, writeDataTable} from './data-table';
import type {DataTable} from './data-table';
import {getStyleZoom} from './projected-viewport';
import {getZoomBucket, getZoomPaintZoom} from './style-accessor';
import {createShaderInjectionPlugin} from './shader-injection-plugin';
import {getDrawView} from './terrain-cover';

/** The most style layers whose paint one layer can take from `ZoomPaintExtension`. */
export const MAX_ZOOM_PAINT_PARTS = 64;

/** The rows of `ZoomPaintValues`. */
export const ZOOM_PAINT_WIDTH_ROW = 0;
export const ZOOM_PAINT_LINE_COLOR_ROW = 1;
export const ZOOM_PAINT_FILL_COLOR_ROW = 2;
/** The row of blend factors for composite width, line color and fill color. */
export const ZOOM_PAINT_INTERPOLATION_ROW = 3;
/** The row of blend factors for a composite offset, gap and blur. */
export const ZOOM_PAINT_LINE_INTERPOLATION_ROW = 4;
/** The number of rows in the paint table. */
const ZOOM_PAINT_ROWS = 5;

/**
 * The paint of each style layer drawn by a layer, at one zoom: an RGBA texel per style layer
 * (column) and value (row), `MAX_ZOOM_PAINT_PARTS` by 5. Column `i` is the style layer that
 * `getStylePart` returns `i` for.
 *
 * - `ZOOM_PAINT_WIDTH_ROW`: in red, a factor of the layer's width attribute. In green, blue and alpha,
 *   pixels to add to the `line-offset`, the `line-gap-width` and the `line-blur` of the attributes.
 * - `ZOOM_PAINT_LINE_COLOR_ROW`, `ZOOM_PAINT_FILL_COLOR_ROW`: a color in 0-1, which replaces the
 *   layer's color attribute unless its alpha is negative: the attribute then holds the style
 *   layer's per-feature colors.
 * - `ZOOM_PAINT_INTERPOLATION_ROW`: blend factors for width, line color and fill color in RGB.
 * - `ZOOM_PAINT_LINE_INTERPOLATION_ROW`: blend factors for the offset, the gap and the blur in RGB.
 */
export type ZoomPaintValues = Float32Array;

/** Creates values with every width factor 1 and every color taken from the attributes. */
export function createZoomPaintValues(): ZoomPaintValues {
  const values = new Float32Array(MAX_ZOOM_PAINT_PARTS * ZOOM_PAINT_ROWS * 4);
  for (let part = 0; part < MAX_ZOOM_PAINT_PARTS; part++) {
    values[getZoomPaintOffset(ZOOM_PAINT_WIDTH_ROW, part)] = 1;
    values[getZoomPaintOffset(ZOOM_PAINT_LINE_COLOR_ROW, part) + 3] = -1;
    values[getZoomPaintOffset(ZOOM_PAINT_FILL_COLOR_ROW, part) + 3] = -1;
  }
  return values;
}

/** The index of a style layer's texel in a row of `ZoomPaintValues`. */
export function getZoomPaintOffset(row: number, part: number): number {
  return (row * MAX_ZOOM_PAINT_PARTS + part) * 4;
}

/** The number of zoom steps that a `ZoomStepCache` holds. */
const MAX_CACHED_ZOOM_STEPS = 4;

/**
 * Holds an entry for each of the last zoom steps. The tiles of more than one step can draw in one
 * frame, as some of them wait for their new sublayers (see `ZoomStepBudget`).
 */
export class ZoomStepCache<T> {
  /** The entries by zoom step, the last used one at the end. */
  private readonly entries = new Map<number, T>();

  /**
   * The entry of a zoom step. `create` makes a new one. If the cache is full, `create` gets the entry
   * of the step that was not used for the longest time, which the new one replaces.
   */
  get(bucket: number, create: (replaced?: T) => T): T {
    let step = bucket;
    let entry = this.entries.get(bucket);
    if (entry === undefined && this.entries.size === MAX_CACHED_ZOOM_STEPS) {
      [step] = this.entries.keys();
    }
    entry ??= create(this.entries.get(step));
    this.entries.delete(step);
    this.entries.set(bucket, entry);
    return entry;
  }

  values(): Iterable<T> {
    return this.entries.values();
  }
}

/** A table, and the values that were written to it. */
type WrittenTable = {table: DataTable; written: ZoomPaintValues | null};

/**
 * The paint of the style layers drawn by a layer, and the tables that hand it to the shaders,
 * which `destroy` releases.
 */
export class ZoomPaint {
  private device: Device | null = null;
  private tables = new ZoomStepCache<WrittenTable>();
  /** The last used one of the tables. */
  private last: WrittenTable | null = null;

  /**
   * `evaluate` returns the values at the viewport zoom and attribute bucket, the same array
   * while they are unchanged. `partCount` is the number of style layers using the table.
   */
  constructor(
    private readonly evaluate: (zoom: number, bucket: number) => ZoomPaintValues,
    private readonly partCount: number
  ) {}

  /** The values at a zoom, using the bucket at which the layer's attributes were generated. */
  getValues(zoom: number, bucket = getZoomBucket(zoom)): ZoomPaintValues {
    return this.evaluate(zoom, bucket);
  }

  /** Whether a fill or line in this batch can draw at the current viewport zoom. */
  isVisible(zoom: number, bucket: number | undefined, filled: boolean, stroked: boolean): boolean {
    const values = this.getValues(zoom, bucket);
    for (let part = 0; part < this.partCount; part++) {
      if (
        (filled && values[getZoomPaintOffset(ZOOM_PAINT_FILL_COLOR_ROW, part) + 3] !== 0) ||
        (stroked &&
          values[getZoomPaintOffset(ZOOM_PAINT_WIDTH_ROW, part)] > 0 &&
          values[getZoomPaintOffset(ZOOM_PAINT_LINE_COLOR_ROW, part) + 3] !== 0)
      ) {
        return true;
      }
    }
    return false;
  }

  /**
   * The `line-blur` of the lines at a zoom, in pixels: `LineBlurExtension` takes one value for all
   * style layers of a sublayer.
   */
  getBlur(zoom: number, bucket: number | undefined): number {
    return this.getValues(zoom, bucket)[getZoomPaintOffset(ZOOM_PAINT_WIDTH_ROW, 0) + 3];
  }

  /**
   * The table of the current values, created on first use. The viewport zoom gives the
   * layer-wide values, and the attributes' bucket gives the lower endpoint of each blend. Each step
   * has its own table: WebGPU writes a buffer before it draws the frame, so all draws of a frame read
   * the values that were written last.
   */
  getTable(device: Device, zoom: number, bucket = getZoomBucket(zoom)): DataTable {
    if (this.device !== device) {
      this.destroy();
      this.device = device;
    }
    // Layers that share a table share the values, so it is written once per change. Paint that does
    // not depend on the zoom has the same values, and so the same table, at all steps.
    const values = this.getValues(zoom, bucket);
    if (this.last?.written !== values) {
      this.last = this.tables.get(bucket, replaced => replaced ?? {
        table: createDataTable(device, 'rgba32float', MAX_ZOOM_PAINT_PARTS, ZOOM_PAINT_ROWS),
        written: null
      });
      if (this.last.written !== values) {
        writeDataTable(this.last.table, values);
        this.last.written = values;
      }
    }
    return this.last!.table;
  }

  destroy(): void {
    for (const {table} of this.tables.values()) {
      table.destroy();
    }
    this.tables = new ZoomStepCache();
    this.last = null;
  }
}

export type ZoomPaintExtensionProps = {
  /** The paint to apply; the layer draws its attributes as they are without it. */
  zoomPaint?: ZoomPaint | null;
  /** The zoom option used to build this sublayer, shared with its drawing layers. */
  zoomPaintGeneration?: {zoom: number} | null;
  /** The lower endpoint of the composite paint attributes. */
  zoomPaintBucket?: number;
  /** Which of `zoomPaint`'s style layers each object belongs to. */
  getStylePart?: Accessor<any, number>;
  /**
   * The style layer of a path and its paint at the upper endpoint of the composite paint interval
   * (see `packNextLinePaint`).
   */
  getNextLinePaint?: Accessor<any, number[]>;
  /** Fill color at the upper endpoint of the composite paint interval. */
  getNextFillColor?: Accessor<any, number[]>;
};

/** A function of the zoom that keeps its last value: the layers of a frame draw at the same zoom. */
export function keepLastValue<T>(getValue: (zoom: number) => T): (zoom: number) => T {
  let last: {zoom: number; value: T} | null = null;
  return zoom => {
    if (last?.zoom !== zoom) {
      last = {zoom, value: getValue(zoom)};
    }
    return last.value;
  };
}

/**
 * The zoom at which a layer draws the values of its `ZoomPaint`, with the options of its `draw`, and the
 * bucket of its attributes.
 */
export function getLayerPaintZoom(
  layer: Layer<ZoomPaintExtensionProps>,
  options: Parameters<typeof getDrawView>[1]
): [number, number | undefined] {
  const {zoomPaintGeneration, zoomPaintBucket} = layer.props;
  return [
    // The view of the pass: the cover of a terrain has a flat one.
    getZoomPaintZoom(getStyleZoom(getDrawView(layer, options).viewport), zoomPaintGeneration?.zoom),
    zoomPaintBucket ?? undefined
  ];
}

const float32 = new Float32Array(1);
const float32Bits = new Uint32Array(float32.buffer);

/** The bits of a number as a 32-bit float. */
function getFloat32Bits(value: number): number {
  float32[0] = value;
  return float32Bits[0];
}

/** The bits of a number as a 16-bit float, rounded to the nearest one. */
export function getFloat16Bits(value: number): number {
  const magnitude = Math.min(Math.abs(value), 65504);
  const sign = value < 0 ? 0x8000 : 0;
  // Below 2 ** -14, the steps between the numbers stay the same.
  const exponent = Math.max(-14, Math.floor(Math.log2(magnitude)));
  // A significand that rounds up to 2 carries into the exponent.
  return sign | (((exponent + 14) << 10) + Math.round((magnitude * 1024) / 2 ** exponent));
}

const colorBytes = new Uint8ClampedArray(4);

/**
 * Packs the paint of a path at the upper zoom endpoint into one vertex attribute of four unsigned
 * integers, as a dashed path can already use all other guaranteed vertex inputs: the bits of the
 * width as a 32-bit float; those of the offset and the gap, and of the blur, as 16-bit floats; the
 * index of the style layer; and the 8-bit channels of the color.
 */
export function packNextLinePaint(
  part: number,
  width: number,
  [offset, gap, blur]: number[],
  color: number[]
): [number, number, number, number] {
  colorBytes.set(color);
  const [red, green, blue, alpha] = colorBytes;
  return [
    getFloat32Bits(width),
    (getFloat16Bits(offset) | (getFloat16Bits(gap) << 16)) >>> 0,
    (getFloat16Bits(blur) | (part << 16)) >>> 0,
    (red | (green << 8) | (blue << 16) | (alpha << 24)) >>> 0
  ];
}

/** Declares the sampler shared by the path and polygon shader variants. */
const zoomPaintModule = {
  name: 'zoomPaint',
  vs: /* glsl */ `uniform highp sampler2D zoomPaintTable;`
} as const;

/** Reads the texels belonging to the current object's style layer. */
const DECLARATIONS = /* glsl */ `
vec4 zoomPaint_get(int row) {
  return texelFetch(zoomPaintTable, ivec2(ZOOM_PAINT_PART, row), 0);
}

vec4 zoomPaint_color(vec4 color, int row) {
  vec4 partColor = zoomPaint_get(row);
  return partColor.a < 0.0 ? color : vec4(partColor.rgb, partColor.a * layer.opacity);
}
`;

/** Where a path or a polygon has the index of its style layer. */
type StylePartInput =
  /** In an attribute of its own. */
  | 'attribute'
  /** In the attribute of a path that a batch across tiles draws (see `PathRangeClip`). */
  | 'tile'
  /** Nowhere: the layer draws one style layer. */
  | 'none';

/** Reads the style part from its own vertex input. */
const PART_GLSL: Record<StylePartInput, string> = {
  attribute: /* glsl */ `
in float instanceStyleParts;
#define ZOOM_PAINT_PART int(instanceStyleParts + 0.5)
`,
  tile: /* glsl */ `
in vec4 instancePathTile;
#define ZOOM_PAINT_PART int(instancePathTile.x + 0.5)
`,
  none: '#define ZOOM_PAINT_PART 0\n'
};

/** Unpacks the style part and the upper endpoint of a composite path (see `packNextLinePaint`). */
const NEXT_PATH_GLSL = /* glsl */ `
in uvec4 instanceNextLinePaint;
#define ZOOM_PAINT_PART int(instanceNextLinePaint.z >> 16)
float zoomPaint_currentWidth;

float zoomPaint_getNextWidth() {
  return uintBitsToFloat(instanceNextLinePaint.x);
}

vec3 zoomPaint_getNextOffset() {
  return vec3(
    unpackHalf2x16(instanceNextLinePaint.y), unpackHalf2x16(instanceNextLinePaint.z & 0xffffu).x
  );
}

vec4 zoomPaint_getNextColor() {
  uint color = instanceNextLinePaint.w;
  return vec4(uvec4(color, color >> 8, color >> 16, color >> 24) & 0xffu) / 255.0;
}
`;

/** Blends the attributes of a composite path with the values of the upper endpoint. */
const NEXT_WIDTH_GLSL = /* glsl */ `
  float currentWidth = zoomPaint_currentWidth;
  float widthFactor = zoomPaint_get(${ZOOM_PAINT_INTERPOLATION_ROW}).r;
  if (widthFactor > 0.0) {
    float width = mix(currentWidth, zoomPaint_getNextWidth(), widthFactor);
    if (currentWidth > 0.0) {
      size *= width / currentWidth;
    } else {
      vec2 halfWidth = vec2(project_size_to_pixel(width * path.widthScale, path.widthUnits) / 2.0);
      size.xy = path.billboard ? halfWidth : project_pixel_size(halfWidth);
    }
  }
#ifdef LINE_OFFSET_ENABLED
  lineOffset_pixels = mix(
    lineOffset_pixels, zoomPaint_getNextOffset(),
    zoomPaint_get(${ZOOM_PAINT_LINE_INTERPOLATION_ROW}).rgb
  );
#endif
#ifdef LINE_BLUR_PER_FEATURE
  lineBlur_pixels = mix(
    lineBlur_pixels, zoomPaint_getNextOffset().z,
    zoomPaint_get(${ZOOM_PAINT_LINE_INTERPOLATION_ROW}).b
  );
#endif
`;

/** Applies the values of the style layer to the width, the offset, the gap and the blur of a path. */
const LINE_PAINT_GLSL = /* glsl */ `
  vec4 linePaint = zoomPaint_get(${ZOOM_PAINT_WIDTH_ROW});
  size *= linePaint.r;
#ifdef LINE_OFFSET_ENABLED
  lineOffset_pixels += linePaint.gba;
#endif
`;

/** Applies per-part widths and colors to a path or flat polygon. */
function createPaintPlugin(
  path: boolean,
  {composite = false, part = 'attribute'}: {composite?: boolean; part?: StylePartInput} = {}
): ShaderPlugin {
  const colorRow = path ? ZOOM_PAINT_LINE_COLOR_ROW : ZOOM_PAINT_FILL_COLOR_ROW;
  const nextColor = path ? 'zoomPaint_getNextColor()' : 'nextFillColors';
  const colorFactor = path ? 'g' : 'b';
  return createShaderInjectionPlugin({
    ...zoomPaintModule,
    inject: {
      'vs:#decl':
        (path && composite ? NEXT_PATH_GLSL : PART_GLSL[part]) +
        (composite && !path ? 'in vec4 nextFillColors;\n' : '') +
        DECLARATIONS,
      // The size hook is declared before the path shader's own vertex inputs.
      ...(path && composite
        ? {'vs:#main-start': 'zoomPaint_currentWidth = instanceStrokeWidths;'}
        : {}),
      ...(path
        ? {
            'vs:DECKGL_FILTER_SIZE': {
              // Before LineOffsetExtension, which takes the width of the stroke from these values.
              order: -2,
              // The hook is one function for all extensions: a block keeps the names apart.
              injection: `{${composite ? NEXT_WIDTH_GLSL : ''}${LINE_PAINT_GLSL}}`
            }
          }
        : {}),
      'vs:DECKGL_FILTER_COLOR': (composite
        ? /* glsl */ `
  vec4 nextColor = ${nextColor};
  nextColor.a *= layer.opacity;
  color = mix(color, nextColor, zoomPaint_get(${ZOOM_PAINT_INTERPOLATION_ROW}).${colorFactor});
`
        : '') + /* glsl */ `
  color = zoomPaint_color(color, ${colorRow});
`,
      // A transparent part can share a batch with visible parts. Clip it in both color and
      // picking passes, so that it writes neither depth nor a picking color.
      'vs:#main-end': /* glsl */ `
  if (zoomPaint_get(${colorRow}).a == 0.0) {
    gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
  }
`
    }
  });
}

/** The vertex input with the style part, and the style part. */
const PART_WGSL: Record<StylePartInput, [ShaderPlugin['vertexInputs'], string]> = {
  attribute: [{instanceStyleParts: 'f32'}, 'i32(instanceStyleParts + 0.5)'],
  tile: [{instancePathTile: 'vec4<f32>'}, 'i32(instancePathTile.x + 0.5)'],
  none: [{}, '0']
};

/** WebGPU paint for flat polygons, their outlines and paths with continuous paint. */
function createPaintPluginWGSL(
  path: boolean,
  {composite = false, part = 'attribute'}: {composite?: boolean; part?: StylePartInput} = {}
): ShaderPlugin {
  const [partInputs, partIndex] = path && composite
    ? [{instanceNextLinePaint: 'vec4<u32>'} as const, 'i32(instanceNextLinePaint.z >> 16u)']
    : PART_WGSL[part];
  const load = (row: number) => `zoomPaintTable[${row * MAX_ZOOM_PAINT_PARTS} + ${partIndex}]`;
  const nextColor = path ? 'unpack4x8unorm(instanceNextLinePaint.w)' : 'nextFillColors';
  const colorRow = path ? ZOOM_PAINT_LINE_COLOR_ROW : ZOOM_PAINT_FILL_COLOR_ROW;
  return {
    name: 'zoomPaint',
    module: {
      name: 'zoomPaint',
      source: /* wgsl */ `
@group(0) @binding(auto) var<storage, read> zoomPaintTable: array<vec4<f32>>;
`
    },
    vertexInputs: {
      ...partInputs,
      ...(composite && !path ? {nextFillColors: 'vec4<f32>'} : {})
    },
    // A path can need all 16 inter-stage locations of WebGPU. It clips a transparent part in the
    // vertex shader, as the GLSL variant does, and so takes no location.
    ...(path ? {} : {interStageVariables: {zoomPaintAlpha: {type: 'f32', interpolation: 'flat'}}}),
    injections: [
      ...(path ? [{
        stage: 'vertex' as const,
        target: 'DECKGL_FILTER_SIZE',
        // Before LineOffsetExtension, which takes the width of the stroke from these values.
        order: -2,
        // The path hook receives the half width in pixels. Blend directly so zero can grow.
        wgsl: '{' + (composite ? /* wgsl */ `
  let nextWidth = project_unit_size_to_pixel(
    bitcast<f32>(instanceNextLinePaint.x) * path.widthScale, path.widthUnits
  );
  let halfWidth = mix((*size).x, nextWidth / 2.0, ${load(ZOOM_PAINT_INTERPOLATION_ROW)}.r);
  *size = vec3<f32>(halfWidth, halfWidth, 0.0);
#ifdef LINE_OFFSET_ENABLED
  lineOffset_pixels = mix(
    lineOffset_pixels,
    vec3<f32>(
      unpack2x16float(instanceNextLinePaint.y), unpack2x16float(instanceNextLinePaint.z & 0xffffu).x
    ),
    ${load(ZOOM_PAINT_LINE_INTERPOLATION_ROW)}.rgb
  );
#endif
#ifdef LINE_BLUR_PER_FEATURE
  lineBlur_pixels = mix(
    lineBlur_pixels, unpack2x16float(instanceNextLinePaint.z & 0xffffu).x,
    ${load(ZOOM_PAINT_LINE_INTERPOLATION_ROW)}.b
  );
#endif
` : '') + /* wgsl */ `
  let linePaint = ${load(ZOOM_PAINT_WIDTH_ROW)};
  *size *= linePaint.r;
#ifdef LINE_OFFSET_ENABLED
  lineOffset_pixels += linePaint.gba;
#endif
}`
      }] : []),
      {
        stage: 'vertex',
        target: path ? 'DECKGL_FILTER_PATH_COLOR_VERTEX' : 'DECKGL_FILTER_COLOR',
        wgsl: /* wgsl */ `
  ${composite ? /* wgsl */ `
  let nextColor = ${nextColor};
  let blend = ${load(ZOOM_PAINT_INTERPOLATION_ROW)}.${path ? 'g' : 'b'};
  *color = mix(*color, vec4<f32>(nextColor.rgb, nextColor.a * layer.opacity), blend);
` : ''}
  let paint = ${load(colorRow)};
  ${path ? '' : 'zoomPaintAlpha = paint.a;'}
  if (paint.a >= 0.0) {
    *color = vec4<f32>(paint.rgb, paint.a * layer.opacity);
  }
`
      },
      // A transparent part can share a batch with visible parts. Clip it in both color and
      // picking passes, so that it writes neither depth nor a picking color.
      path ? {
        stage: 'vertex' as const,
        target: 'DECKGL_FILTER_GL_POSITION',
        // After the hooks of other extensions, which can move the position.
        order: 1,
        wgsl: `if (${load(colorRow)}.a == 0.0) { *position = vec4<f32>(0.0, 0.0, 2.0, 1.0); }`
      } : {
        stage: 'fragment' as const,
        target: 'DECKGL_FILTER_COLOR',
        wgsl: 'if (zoomPaintAlpha == 0.0) { discard; }'
      }
    ]
  };
}

/** The variants of one shading language. */
function createPaintPlugins(create: typeof createPaintPlugin) {
  return {
    /** `PathLayer`: widths and line colors, by where a path has its style part. */
    path: {
      attribute: create(true),
      tile: create(true, {part: 'tile'}),
      none: create(true, {part: 'none'})
    },
    /** The path variant that also blends the paint of the upper endpoint. */
    compositePath: create(true, {composite: true}),
    /** `SolidPolygonLayer`: fill colors. Not for extruded polygons, whose colors are lit. */
    polygon: create(false),
    /** The polygon variant that also blends upper endpoint fill colors. */
    compositePolygon: create(false, {composite: true})
  };
}

const GLSL_PLUGINS = createPaintPlugins(createPaintPlugin);
const WGSL_PLUGINS = createPaintPlugins(createPaintPluginWGSL);

function getLayerType(layer: Layer): 'path' | 'polygon' | null {
  const state = layer.state as Record<string, unknown> | undefined;
  if (state && 'pathTesselator' in state) {
    return 'path';
  }
  if (state && 'polygonTesselator' in state) {
    return 'polygon';
  }
  return null;
}

/** The table last handed to each model's shaders. */
const boundTables = new WeakMap<object, DataTable>();

type ZoomPaintExtensionOptions = {
  /** Blends paint that depends on both the features and the zoom between two zoom steps. */
  composite: boolean;
  /** Draws the paths of one style layer: without `composite`, they take no vertex attribute. */
  singleStyle: boolean;
};

/** The attributes of a `ZoomPaintExtension`, by the variant that needs them. */
const ATTRIBUTES: Parameters<AttributeManager['add']>[0] = {
  instanceNextLinePaint: {
    size: 4,
    type: 'uint32',
    stepMode: 'instance',
    accessor: 'getNextLinePaint'
  },
  instancePathTile: {size: 4, stepMode: 'instance', accessor: 'getPathTile'},
  instanceStyleParts: {
    size: 1,
    stepMode: 'dynamic',
    accessor: 'getStylePart',
    defaultValue: 0
  },
  nextFillColors: {size: 4, type: 'unorm8', stepMode: 'dynamic', accessor: 'getNextFillColor'}
};

/**
 * Takes the zoom-dependent paint of the style layers a `PathLayer` or flat `SolidPolygonLayer`
 * draws from a table instead of attributes: per style layer, its line width and, when they are
 * the same for all of its features, its colors and the offset, the gap and the blur of a line. It
 * also uses the table's blend factors to interpolate per-feature paint between attributes evaluated
 * at the enclosing zoom steps.
 * The values are read when the layer draws, so zooming within a step changes a small table,
 * shared by every layer with the same `zoomPaint`. The layers' props, and so their attributes,
 * stay the same. Each object's style layer is an attribute, which
 * changes only with the data. A line with an offset, dashes and a gradient has no vertex attribute
 * left for it: with `singleStyle`, the paths have none.
 *
 * The width factor applies after `widthMinPixels` and `widthMaxPixels`, which must not clamp.
 * `LineOffsetExtension` draws the offset, the gap and the blur, and `LineBlurExtension` the blur of a
 * line without them.
 * The owner of a `ZoomPaint` destroys its table.
 */
export class ZoomPaintExtension extends LayerExtension<ZoomPaintExtensionOptions> {
  static extensionName = 'ZoomPaintExtension';
  static defaultProps = {
    zoomPaint: {type: 'object', value: null},
    zoomPaintGeneration: {type: 'object', value: null},
    zoomPaintBucket: null,
    getStylePart: {type: 'accessor', value: 0},
    getNextLinePaint: {type: 'accessor', value: [0, 0, 0, 0]},
    getNextFillColor: {type: 'accessor', value: [0, 0, 0, 0]}
  };

  /** Selects the shader variant and the attributes it needs for the upper zoom endpoint. */
  constructor({composite = false, singleStyle = false}: Partial<ZoomPaintExtensionOptions> = {}) {
    super({composite, singleStyle});
  }

  isEnabled(layer: Layer): boolean {
    return getLayerType(layer) !== null;
  }

  /** Where the paths of a layer without composite paint have their style part. */
  private getPathPart(layer: Layer): StylePartInput {
    return 'getPathTile' in layer.props ? 'tile' : this.opts.singleStyle ? 'none' : 'attribute';
  }

  getShaders(this: Layer<ZoomPaintExtensionProps>, extension: this): any {
    const type = getLayerType(this);
    if (!type) {
      return null;
    }
    const plugins = this.context?.device?.type === 'webgpu' ? WGSL_PLUGINS : GLSL_PLUGINS;
    if (extension.opts.composite) {
      return {plugins: [type === 'path' ? plugins.compositePath : plugins.compositePolygon]};
    }
    return {
      plugins: [type === 'path' ? plugins.path[extension.getPathPart(this)] : plugins.polygon]
    };
  }

  /** The names of the attributes that a layer needs. */
  private getAttributeNames(layer: Layer): string[] {
    const {composite} = this.opts;
    if (getLayerType(layer) === 'polygon') {
      return composite ? ['instanceStyleParts', 'nextFillColors'] : ['instanceStyleParts'];
    }
    if (composite) {
      return ['instanceNextLinePaint'];
    }
    const part = this.getPathPart(layer);
    return part === 'none' ? [] : [part === 'tile' ? 'instancePathTile' : 'instanceStyleParts'];
  }

  /** Matches the layer's paint attributes to the selected shader variant. */
  private synchronizeAttributes(layer: Layer): void {
    const manager = layer.getAttributeManager();
    if (!getLayerType(layer) || !manager) {
      return;
    }
    const names = this.getAttributeNames(layer);
    const attributes = manager.getAttributes();
    const removed = Object.keys(ATTRIBUTES).filter(name => attributes[name] && !names.includes(name));
    const added = names.filter(name => !attributes[name]);
    if (removed.length || added.length) {
      manager.remove(removed);
      manager.add(Object.fromEntries(added.map(name => [name, {...ATTRIBUTES[name]}])));
      manager.invalidateAll();
      // A style edit can switch shader variants on a layer whose model has already been created.
      for (const model of layer.getModels()) {
        model.setBufferLayout(manager.getBufferLayouts(model));
      }
    }
  }

  initializeState(this: Layer<ZoomPaintExtensionProps>, context: LayerContext, extension: this) {
    extension.synchronizeAttributes(this);
  }

  /** Updates the paint attributes when the layer switches shader variants. */
  updateState(
    this: Layer<ZoomPaintExtensionProps>,
    params: UpdateParameters<Layer<ZoomPaintExtensionProps>>,
    extension: this
  ) {
    if (params.changeFlags.extensionsChanged) {
      extension.synchronizeAttributes(this);
    }
  }

  draw(this: Layer<ZoomPaintExtensionProps>, params: any, extension: this) {
    const {zoomPaint} = this.props;
    if (!zoomPaint || !extension.isEnabled(this)) {
      return;
    }
    const table = zoomPaint.getTable(this.context.device, ...getLayerPaintZoom(this, params));
    const models = this.getModels();
    if (models.some(model => boundTables.get(model) !== table)) {
      this.setShaderModuleProps({zoomPaint: {zoomPaintTable: table}} as any);
      for (const model of models) {
        boundTables.set(model, table);
      }
    }
  }
}
