// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// deck.gl-community
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {WebMercatorViewport, createIterable} from '@deck.gl/core';
import {TextLayer, _MultiIconLayer as MultiIconLayer, _TextBackgroundLayer as TextBackgroundLayer} from '@deck.gl/layers';
import type {TextLayerProps} from '@deck.gl/layers';
import type {
  Accessor,
  AccessorContext,
  Attribute,
  DefaultProps,
  FilterContext
} from '@deck.gl/core';
import {Buffer} from '@luma.gl/core';
import {buildBrowserFontAtlas, MAX_CANVAS_WIDTH} from '@luma.gl/engine/text/fonts';
import type {Texture} from '@luma.gl/core';
import {isFontCharacter} from './font-characters';
import {LabelBackgroundLayer, withGlobeHorizonWGSL} from './globe-horizon-extension';
import {hasGlobeLineGlyphs} from './globe-line-glyph-extension';
import {isGlobeViewport} from './is-globe-viewport';
import {getLabelFontRenderer} from './label-font-renderer';
import {destroyHaloTable, hasHaloTable} from './label-halo-extension';
import type {PlacementVisibility} from './label-placement';
import {FRAGMENT_STAGE} from './shader-stages';
import {SharedTextureSet} from './shared-texture';
import {withShadowEnabled} from './shadow-props';
import {hasFlatAlignment} from './symbol-alignment-extension';
import {
  getHaloPaintCode,
  hasSymbolPerspective,
  isSymbolDrawHidden,
  SYMBOL_HALO_SCALE,
  SYMBOL_LINE_SCALE,
  withSymbolPaint
} from './symbol-perspective-extension';
import {DRAWN_IMAGE_CHARACTER} from './text-images';
import {layOutTextSections, type TextSections} from './text-sections';
import {withWorldCopies} from './world-copies';

/** `text-justify`: `auto` aligns the lines of a label by its text anchor, as `TextLayer` does. */
export type LabelTextJustify = 'auto' | 'left' | 'center' | 'right';

/** Where each character of a label is drawn, as `TextLayer`'s `transformParagraph` returns it. */
export type ParagraphLayout = {
  /** Character positions in the row, in font atlas pixels. */
  x: number[];
  y: number[];
  /** Width of each character's row. */
  rowWidth: number[];
  /** Width and height of the label box. */
  size: [number, number];
};

type _LabelTextLayerProps<DataT> = {
  /** Space added after each character but the last of a line, in ems of the text size. */
  getLetterSpacing?: Accessor<DataT, number>;
  /** How the lines of a label are aligned within its box. */
  getTextJustify?: Accessor<DataT, LabelTextJustify>;
  /**
   * The sizes and the vertical alignment of the characters of a label with formatted text (see
   * {@link TextSections}), or null for characters of one size. Refreshed with `getText`. The
   * colors of the characters come from `getColor`, which may return one color per character.
   */
  getTextSections?: Accessor<DataT, TextSections | null>;
  /**
   * Where each glyph of a label along a line is drawn in a viewport (see {@link LineGlyphPlacement}),
   * or null to draw the label straight, turned by `getAngle`. Null for every label draws them all
   * straight. Its update trigger is `updateTriggers.getLineGlyphs`.
   */
  getLineGlyphs?: ((object: DataT, viewport: any) => Float32Array | null) | null;
  /**
   * What `getLineGlyphs` depends on in the viewport: the glyphs are placed again when it changes,
   * as the layer draws.
   */
  getLineGlyphKey?: ((viewport: any) => string) | null;
  /**
   * With `getLineGlyphs`, the background box of a label, which picks it: `x, y, width, height` in ems
   * from the label's position, y down, before `getAngle` and `getPixelOffset`. Null for a label that
   * is drawn straight. Without it, only the glyphs pick their labels.
   */
  getGlyphBox?: ((object: DataT) => [number, number, number, number] | null) | null;
  /**
   * Mip levels of the font atlas texture (see `LABEL_ATLAS_MIP_LEVELS`). 1 samples the atlas
   * without mipmaps, as MapLibre GL JS samples its 24 px glyphs.
   */
  atlasMipLevels?: number;
  /**
   * Whether the glyph edge is smoothed no more than `fontSettings.smoothing`, which keeps small
   * text from the 64 px label font atlas crisp. False smooths it as MapLibre GL JS smooths its
   * 24 px glyphs, which is wider on small text.
   */
  edgeGammaCapped?: boolean;
};

/**
 * `getLineGlyphs` of a label: 4 values per character, `dx, dy, angle, mode`. With a mode above 0, the
 * character's advance centre is drawn `dx, dy` pixels from the label's position (y down), turned by
 * `angle` degrees counter-clockwise, and `getPixelOffset` is not added; with mode -1 the label is not
 * drawn; with mode 0 it is drawn straight. With a `SymbolPerspectiveExtension`, `dx, dy` change with
 * the depth of the label (see `SYMBOL_LINE_SCALE`). With a `GlobeLineGlyphExtension`, a mode above 0
 * also multiplies the size of the character.
 * `POINT_GLYPH_MODE` is mode 1 for a label at a point: there, `dx, dy` change with that depth as the
 * size of the characters.
 */
export type LineGlyphPlacement = Float32Array;

/**
 * The mode of the characters of a label at a point (see `LineGlyphPlacement`). It is larger than each
 * mode that multiplies the size of a character.
 */
export const POINT_GLYPH_MODE = 1000;

/** The vertex shader line that turns a character about the label's anchor, which curved glyphs replace. */
const TURN_CHARACTER = `pixelOffset = rotate_by_angle(pixelOffset, instanceAngles) * instanceScale;
pixelOffset += instancePixelOffset;`;

/** The shader line before which a hidden label's characters collapse. */
const HIDE_CHARACTER_BEFORE = 'vTextureCoords = mix(';

/**
 * Glyphs are always masks, so the attribute that tells masks from images holds the scale of the
 * character instead (see `calculateInstanceIconDefs`), without a vertex attribute of its own. The
 * fragment shader reads it too: MapLibre smooths the edges of a scaled character as those of the
 * label's text size.
 */
const CHARACTER_QUAD = 'positions / 2.0 * iconSize + ';
const CHARACTER_INPUT = 'in vec2 uv;';

/** The output of the text fragment shader, declared after its inputs. */
const FRAGMENT_OUTPUT = 'out vec4 fragColor;';

/**
 * Where the shaders read the color of the halo. A layer with a halo table, or with a
 * `SymbolPerspectiveExtension`, replaces it.
 */
const HALO_COLOR = 'sdf.outlineColor';

export type LabelTextLayerProps<DataT = unknown> = _LabelTextLayerProps<DataT> &
  TextLayerProps<DataT>;

/** The text anchor's position across the label box: 0 at its left edge, 1 at its right edge. */
const ANCHOR_POSITION = {start: 0, middle: 0.5, end: 1} as const;

/** The alignment baseline's position across the height of the label box: 0 at its top. */
const BASELINE_POSITION = {top: 0, center: 0.5, bottom: 1} as const;

/** `text-justify` as a position across the box, as MapLibre's `justify`. */
const JUSTIFY_POSITION = {left: 0, center: 0.5, right: 1} as const;

/**
 * Spaces and justifies the lines of a label laid out by `TextLayer`, as MapLibre shapes text:
 * `spacing` atlas pixels follow each character of a line but the last, the label box widens to the
 * widest line, and each line is placed at `justify` across the box (0 left, 0.5 center, 1 right).
 * `TextLayer` places each line at the text anchor's position, `anchor`, so a line is shifted by
 * `(justify - anchor)` times the space it leaves in the box. `layout` is returned as is when
 * neither changes it.
 */
export function spaceParagraph(
  layout: ParagraphLayout,
  text: string,
  spacing: number,
  justify: number,
  anchor: number
): ParagraphLayout {
  const shift = justify - anchor;
  if (!spacing && !shift) {
    return layout;
  }
  const characters = Array.from(text);
  const x = layout.x.slice();
  const rowWidth = layout.rowWidth.slice();
  let width = 0;
  // `TextLayer` breaks lines at newlines only, as no `maxWidth` is set; a newline has no position.
  let start = 0;
  for (let i = 0; i <= characters.length; i++) {
    if (i < characters.length && characters[i] !== '\n') {
      continue;
    }
    if (i > start) {
      const lineWidth = layout.rowWidth[start] + (i - start - 1) * spacing;
      for (let j = start; j < i; j++) {
        x[j] += (j - start) * spacing;
        rowWidth[j] = lineWidth;
      }
      width = Math.max(width, lineWidth);
    }
    start = i + 1;
  }
  if (shift) {
    for (let i = 0; i < characters.length; i++) {
      if (characters[i] !== '\n') {
        x[i] += shift * (width - rowWidth[i]);
      }
    }
  }
  return {x, y: layout.y, rowWidth, size: [width, layout.size[1]]};
}

/**
 * Gives each empty line of a label the height of a line, as MapLibre shapes text. `TextLayer` gives
 * it no room, so that a label with a line break at its start is half a line too high. `layout` is
 * returned as is when `text` has no empty line.
 */
function addEmptyLines(
  layout: ParagraphLayout,
  text: string,
  lineHeight: number
): ParagraphLayout {
  if (!/^\n|\n\n|\n$/.test(text)) {
    return layout;
  }
  const y = layout.y.slice();
  let height = 0;
  let i = 0;
  for (const line of text.split('\n')) {
    const end = i + Array.from(line).length;
    if (end === i) {
      height += lineHeight;
    }
    for (; i < end; i++) {
      y[i] += height;
    }
    // The line break.
    i++;
  }
  return {...layout, y, size: [layout.size[0], layout.size[1] + height]};
}

/** Appended to the font atlas cache keys of label layers (see `initializeState`). */
const LABEL_ATLAS_KEY = 'label-glyph-overhang';

const defaultProps: DefaultProps<LabelTextLayerProps> = {
  getLetterSpacing: {type: 'accessor', value: 0},
  getTextJustify: {type: 'accessor', value: 'auto'},
  getTextSections: {type: 'accessor', value: null} as any,
  getLineGlyphs: {type: 'function', value: null, optional: true} as any,
  getLineGlyphKey: {type: 'function', value: null, optional: true} as any,
  getGlyphBox: {type: 'function', value: null, optional: true} as any,
  atlasMipLevels: {type: 'number', value: 2},
  edgeGammaCapped: {type: 'boolean', value: true},
  // Keeps the part of italic glyphs left of their origin (see `getLabelFontRenderer`).
  _getFontRenderer: {type: 'function', value: getLabelFontRenderer}
};

/** Evaluates a constant or function accessor. */
function evaluate<DataT, T>(
  accessor: Accessor<DataT, T>,
  object: DataT,
  objectInfo: AccessorContext<DataT>
): T {
  return typeof accessor === 'function'
    ? (accessor as (object: DataT, objectInfo: AccessorContext<DataT>) => T)(object, objectInfo)
    : accessor;
}

// A tile block keeps an anchor when a new layer takes ownership of its rows.
// Neither a row nor a GPU texture is retained by the anchor.
const labelAnchors = new WeakMap<object, object>();
const anchorLayouts = new WeakMap<object, WeakMap<object, CachedLayout>>();
const anchorDefinitions = new WeakMap<object, WeakMap<object, CachedIconDefs>>();

/** Associate the current picking row with the persistent label anchor of its tile. */
export function bindLabelAnchor(row: object, anchor: object): void {
  labelAnchors.set(row, anchor);
}

function getAtlasEntries<T>(tables: WeakMap<object, WeakMap<object, T>>, atlas: object) {
  let entries = tables.get(atlas);
  if (!entries) {
    entries = new WeakMap<object, T>();
    tables.set(atlas, entries);
  }
  return entries;
}

/** A label's packed character definitions and the inputs they were made from. */
type CachedIconDefs = {
  text: string;
  sections: TextSections | null;
  offsets: number[];
  iconAtlas: unknown;
  iconMapping: unknown;
  defs: Float32Array;
};

/** The glyphs along lines of a view other than the one the glyph attribute holds. */
type ViewLineGlyphs = {
  /** The `getLineGlyphKey` they were placed for. */
  key: string;
  /** The glyph attribute revision they were placed at. */
  revision: number;
  values: Float32Array;
  buffer: Buffer;
};

/**
 * The most views whose glyphs along lines a layer keeps beside the attribute's, as a main map and a
 * minimap. The view drawn least recently is forgotten first.
 */
const MAX_LINE_GLYPH_VIEWS = 3;

/** Whether two number lists hold the same values. */
function isSameNumbers(a: number[], b: number[]): boolean {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}

/**
 * Half the width, in device pixels, over which MapLibre GL JS antialiases the edges of glyphs and
 * of their halos: its symbol shader's `EDGE_GAMMA` (0.105 / device pixel ratio) of a distance
 * field that falls by 1/8 per glyph pixel, scaled with the text.
 */
export const LABEL_EDGE_DEVICE_PIXELS = 0.84;

/**
 * `distancePerAtlasPixel`: distance field units per atlas pixel of the font atlas,
 * `1 / fontSettings.radius`. `foreshortening`: how much the view shortens screen y, see
 * `getLabelForeshortening`. `capped`: 1 when the glyph edge is smoothed no more than `sdf.gamma`.
 */
const LABEL_EDGE_UNIFORMS_GLSL = /* glsl */ `\
layout(std140) uniform labelEdgeUniforms {
  float distancePerAtlasPixel;
  float foreshortening;
  float capped;
  float blur;
  float blurCapped;
} labelEdge;
`;
/**
 * For glyphs on the sphere of a globe, which the view shortens in any direction: the atlas pixels per
 * device pixel in the direction that it does not shorten. `dx` and `dy` are the changes of the atlas
 * coordinates along the screen, and the result is the smaller singular value of their matrix.
 */
const LABEL_EDGE_RATE_GLSL = /* glsl */ `\
float labelEdge_getRate(vec2 dx, vec2 dy) {
  float sum = dot(dx, dx) + dot(dy, dy);
  float area = dx.x * dy.y - dx.y * dy.x;
  return abs(area) * sqrt(2.0 / (sum + sqrt(max(sum * sum - 4.0 * area * area, 0.0))));
}
`;
const labelEdgeUniforms = {
  name: 'labelEdge',
  // The vertex shader of the glyphs does not read these two blocks of deck.gl.
  bindingLayout: [
    {name: 'layer', group: 0, visibility: FRAGMENT_STAGE},
    {name: 'shadow', group: 2, visibility: FRAGMENT_STAGE}
  ],
  source: /* wgsl */ `
struct LabelEdgeUniforms {
  distancePerAtlasPixel: f32,
  foreshortening: f32,
  capped: f32,
  blur: f32,
  blurCapped: f32,
};
@group(0) @binding(auto) var<uniform> labelEdge: LabelEdgeUniforms;

// The WGSL of LABEL_EDGE_RATE_GLSL.
fn labelEdge_getRate(dx: vec2<f32>, dy: vec2<f32>) -> f32 {
  let sum = dot(dx, dx) + dot(dy, dy);
  let area = dx.x * dy.y - dx.y * dy.x;
  return abs(area) * sqrt(2.0 / (sum + sqrt(max(sum * sum - 4.0 * area * area, 0.0))));
}
`,
  vs: LABEL_EDGE_UNIFORMS_GLSL,
  fs: LABEL_EDGE_UNIFORMS_GLSL + LABEL_EDGE_RATE_GLSL,
  uniformTypes: {distancePerAtlasPixel: 'f32', foreshortening: 'f32', capped: 'f32', blur: 'f32', blurCapped: 'f32'}
} as const;

/** The cosine of 89 degrees: no label is foreshortened more, so the factor stays positive. */
const MIN_FORESHORTENING = Math.cos((89 * Math.PI) / 180);

/**
 * How much the view shortens screen y for the labels of a layer, against screen x: the cosine of a
 * `MapView`'s pitch for labels that lie on the map, which it tilts about screen x, as MapLibre's
 * `u_gamma_scale`. As in MapLibre, it is the same for all labels that lie on a globe. Billboards face
 * the screen, and other views tilt otherwise (a `FirstPersonView` measures its pitch from the
 * horizon): their labels are taken as unforeshortened, 1.
 */
export function getLabelForeshortening(viewport: unknown, billboard: boolean): number {
  if (billboard || !(viewport instanceof WebMercatorViewport || isGlobeViewport(viewport))) {
    return 1;
  }
  const {pitch = 0} = viewport as {pitch?: number};
  return Math.max(Math.cos((pitch * Math.PI) / 180), MIN_FORESHORTENING);
}

/**
 * `MultiIconLayer`'s signed distance field statements: the glyph edge, then the outline (halo)
 * edge, both smoothed over `sdf.gamma`, a fixed distance. On screen that is a share of the text
 * size: 0.0375 × size × device pixel ratio device pixels on each side for the label font atlas.
 */
const SDF_EDGES =
  /if \(sdf\.enabled\) \{\s*float distance = alpha;\s*alpha = smoothstep\(sdf\.buffer - sdf\.gamma, sdf\.buffer \+ sdf\.gamma, distance\);\s*if \(sdf\.outlineBuffer > 0\.0\) \{\s*float inFill = alpha;\s*float inBorder = smoothstep\(sdf\.outlineBuffer - sdf\.gamma, sdf\.outlineBuffer \+ sdf\.gamma, distance\);\s*color = mix\(sdf\.outlineColor, vColor, inFill\);\s*alpha = inBorder;\s*\}\s*\}/;

/**
 * The edges as MapLibre GL JS antialiases them: over `LABEL_EDGE_DEVICE_PIXELS` device pixels on
 * each side, whatever the text size and device pixel ratio. The distance a device pixel spans is
 * measured from the screen-space rate of change of the atlas coordinates along x, in uniform
 * control flow. Labels that lie on a pitched map are foreshortened along y alone: as MapLibre's
 * `u_gamma_scale`, their edges widen by 1 / cos(pitch): across y they are about as wide as on an
 * unpitched map, and across x 1 / cos(pitch) times wider. MapLibre's smoothing,
 * `EDGE_GAMMA / (fontScale * u_gamma_scale) * gl_Position.w` with `u_gamma_scale` =
 * cos(pitch) × `cameraToCenterDistance`, is 0.84 / cos(pitch) device pixels across x at any
 * distance: its glyphs are drawn `fontScale` × `cameraToCenterDistance` / w times their atlas
 * size, which cancels both. The atlas coordinates' rate of change along x holds that scale,
 * perspective included, at each pixel, so no term for w is added here.
 * - The glyph edge, as it would be unpitched, is never smoothed more than `TextLayer` smooths it
 *   (`sdf.gamma`), unless `labelEdge.capped` is 0: on small text at device pixel ratio 1,
 *   `TextLayer`'s edge is the narrower, which suits the 64 px label font atlas. The
 *   cap applies before the 1 / cos(pitch) widening, so that it narrows pitched labels only where it
 *   would narrow them unpitched.
 * - The halo edge is smoothed as MapLibre's, also when it has no blur, unless the halo reaches so
 *   far out that the distance field ends within the smoothing: then it is smoothed no more than
 *   that allows, or than `sdf.gamma`. `TextHaloBlurExtension` widens it
 *   from `labelHaloGamma`, after `alpha = inBorder;`, and sets `haloGamma` to the width it fades
 *   over.
 * - The halo is a ring, as MapLibre's: it fades out inside the glyph, from the glyph edge over
 *   `2 * haloGamma` (MapLibre's `inner_edge`). The halo pass draws the halo alone, and the pass that
 *   draws the glyphs over every halo (`sdf.outlineBuffer` at `sdf.buffer`) draws the glyphs alone,
 *   as MapLibre's two passes. A glyph's antialiased edge, and a translucent glyph, show the ring
 *   where it reaches in, and the map beyond it; `TextLayer` mixes the glyph color into the halo
 *   pass instead, which shows much less of the halo there than MapLibre.
 */
const LABEL_SDF_EDGES = /* glsl */ `\
if (sdf.enabled) {
      float distance = alpha;
      vec2 atlasPixel = vTextureCoords * vec2(textureSize(iconsTexture, 0));
      // Along y, as MapLibre's gamma_scale: x, which pitch does not shorten, over the pitch's
      // cosine. At pitch 0, and for billboards, both directions are the same.
      float atlasPixelsPerDevicePixel = length(dFdx(atlasPixel)) * vColorMode / labelEdge.foreshortening;
      float labelEdgeGamma =
        ${LABEL_EDGE_DEVICE_PIXELS.toFixed(2)} * atlasPixelsPerDevicePixel * labelEdge.distancePerAtlasPixel;
      // TextLayer's smoothing caps the glyph edge as it would be on an unpitched map, before the
      // 1 / cos(pitch) widening: compared after it, the cap would undo the widening on the glyphs
      // that perspective draws small, toward the horizon.
      float unpitchedEdgeGamma = labelEdgeGamma * labelEdge.foreshortening;
      float labelFillGamma = (labelEdge.capped > 0.5 ? min(sdf.gamma, unpitchedEdgeGamma) : unpitchedEdgeGamma) /
        labelEdge.foreshortening;
      alpha = smoothstep(sdf.buffer - labelFillGamma, sdf.buffer + labelFillGamma, distance);
      if (sdf.outlineBuffer > 0.0 && sdf.outlineBuffer < sdf.buffer) {
        float labelHaloEdge = labelHalo.x;
        // Capped, as TextHaloBlurExtension caps its blur, so that the halo fades out before the
        // distance field ends, at the edge of the glyph's quad, or no later than with sdf.gamma.
        float labelHaloGamma = min(labelEdgeGamma, max(sdf.gamma, labelHaloEdge - 4.0 / 255.0));
        float inBorder =
          smoothstep(labelHaloEdge - labelHaloGamma, labelHaloEdge + labelHaloGamma, distance);
        color = ${HALO_COLOR};
        float haloGamma = labelHaloGamma;
        alpha = inBorder;
        // The ring's inner edge, inside the glyph, fading over the halo's own width.
        alpha = min(alpha, 1.0 - smoothstep(sdf.buffer, sdf.buffer + 2.0 * haloGamma, distance));
      }
    }`;

// The WGSL shader has one source for both stages. Replace only the SDF branch.
const SDF_EDGES_WGSL = /if \(sdf.enabled != 0\) \{[\s\S]*?\}(?= else if \(inp.vColorMode)/;
/** The WGSL that discards transparent fragments, before the code for picking. */
const ALPHA_CUTOFF_WGSL = 'if (a < icon.alphaCutoff) {';
const LABEL_SDF_EDGES_WGSL = /* wgsl */ `
if (sdf.enabled != 0) {
    let distance = alpha;
    let atlasPixel = inp.vTextureCoords * vec2<f32>(textureDimensions(iconsTexture));
    let unpitched = ${LABEL_EDGE_DEVICE_PIXELS.toFixed(2)} * length(dpdx(atlasPixel)) * inp.vColorMode * labelEdge.distancePerAtlasPixel;
    let fillGamma = select(unpitched, min(sdf.gamma, unpitched), labelEdge.capped > 0.5) / labelEdge.foreshortening;
    alpha = smoothstep(sdf.buffer - fillGamma, sdf.buffer + fillGamma, distance);
    if (sdf.outlineBuffer > 0.0 && sdf.outlineBuffer < sdf.buffer) {
      let haloEdge = inp.labelHalo.x;
      let limit = haloEdge - 4.0 / 255.0;
      let edge = min(unpitched / labelEdge.foreshortening, max(sdf.gamma, limit));
      var gamma = edge + inp.labelHalo.y / labelEdge.foreshortening;
      if (labelEdge.blurCapped > 0.5) {
        gamma = max(edge, min(gamma, limit));
      }
      color = ${HALO_COLOR};
      let outer = smoothstep(haloEdge - gamma, haloEdge + gamma, distance);
      alpha = min(outer, 1.0 - smoothstep(sdf.buffer, sdf.buffer + 2.0 * gamma, distance));
    }
  }`;

/**
 * The character layer of a `LabelTextLayer`. `TextLayer` packs, for every character of every
 * label, its place in the font atlas and its offset in the label, whenever the layer's data
 * changes. The packed values of each label are kept, and reused while its text, character offsets
 * and font atlas are the same, so the labels a layer held before are not packed again.
 *
 * Both backends smooth glyph and halo edges as MapLibre GL JS does.
 */
/** @internal Exported for tests. */
export class LabelCharactersLayer extends MultiIconLayer<any> {
  static layerName = 'LabelCharactersLayer';
  static defaultProps: DefaultProps<any> = {
    sdfRadius: {type: 'number', value: 12},
    sdfEdgeCapped: {type: 'boolean', value: true}
  };

  declare state: MultiIconLayer<any>['state'] & {
    /** Each label's packed character definitions, by label object. */
    iconDefs?: WeakMap<object, CachedIconDefs>;
    /**
     * The view whose glyphs along lines the glyph attribute holds, and the `getLineGlyphKey` they
     * were placed for (null when some rows were placed for another). `placements` is the label
     * placement whose shown rows alone were placed (see `LabelPlacement.getVisibility`), or null when
     * every row was.
     */
    lineGlyphView?: {id: string; key: string | null; placements: number | null};
    /**
     * With `lineGlyphView.placements`: 1 for each row whose glyphs were not placed at the key, as
     * the placement hid it. A later placement at the same key places only those it shows.
     */
    lineGlyphSkipped?: Uint8Array | null;
    /** Glyphs along lines of the other views drawn, by view id, least recently drawn first. */
    lineGlyphViews?: Map<string, ViewLineGlyphs>;
    /** Counts the glyph attribute's updates, after which the other views' glyphs are placed again. */
    lineGlyphRevision?: number;
  };

  getShaders(): any {
    const iconShaders = withWorldCopies(super.getShaders());
    const hasPerspective = hasSymbolPerspective(this);
    const hasTable = hasHaloTable(this);
    const haloPaint = getHaloPaintCode(this);
    // Whether the vertex shader gives the color of the halo.
    const hasHaloColor = hasTable || hasPerspective;
    const isOnGlobe = hasGlobeLineGlyphs(this);
    const lineScale = hasPerspective ? ` * ${SYMBOL_LINE_SCALE}` : '';
    const getEdges = (edges: string, haloColor: string, dx: string, dy: string) => {
      const coloredEdges = hasHaloColor ? edges.replace(HALO_COLOR, haloColor) : edges;
      return isOnGlobe
        ? coloredEdges.replace(`length(${dx})`, `labelEdge_getRate(${dx}, ${dy})`)
        : coloredEdges;
    };
    if (this.context.device.type === 'webgpu') {
      const {source} = iconShaders;
      const clip = '@location(11) instanceClipRect: vec4<f32>,';
      const turn = `pixelOffset = rotate_by_angle(pixelOffset, inp.instanceAngles) * instanceScale;
  pixelOffset = pixelOffset + inp.instancePixelOffset;`;
      const position = 'outp.position = pos;';
      const varying = '@location(4) pickingColor: vec3<f32>,';
      if (![clip, turn, position, CHARACTER_QUAD, varying].every(part => source.includes(part))) {
        throw new Error('LabelCharactersLayer: the WGSL text vertex shader has changed');
      }
      if (!SDF_EDGES_WGSL.test(iconShaders.source)) {
        throw new Error(`${this.id}: MultiIconLayer WGSL distance field edges not found`);
      }
      if (!iconShaders.source.includes(ALPHA_CUTOFF_WGSL)) {
        throw new Error(`${this.id}: MultiIconLayer WGSL alpha cutoff not found`);
      }
      const labelShaders = withGlobeHorizonWGSL(iconShaders, this);
      return {
        ...labelShaders,
        modules: [...labelShaders.modules, labelEdgeUniforms],
        // Location 12 is reserved for collision priorities.
        source: withSymbolPaint(this, labelShaders.source, this.getColorModeCode()).replace(clip, `${clip}
  @location(13) instanceLineGlyphs: vec4<f32>,
  @location(14) instanceGlyphCenters: vec3<f32>,`)
          .replace(turn, `if (inp.instanceLineGlyphs.w > 0.0) {
    pixelOffset.x -= inp.instanceGlyphCenters.x;
    pixelOffset = rotate_by_angle(pixelOffset, inp.instanceLineGlyphs.z) * instanceScale +
      inp.instanceLineGlyphs.xy * select(1.0${lineScale}, 1.0, inp.instanceLineGlyphs.w >= ${POINT_GLYPH_MODE.toFixed(1)});
  } else {
    ${turn}
  }`)
          .replace(CHARACTER_QUAD, 'positions / 2.0 * iconSize * inp.instanceColorModes + ')
          .replace(position, `outp.position = select(pos, vec4<f32>(0.0, 0.0, 2.0, 1.0), inp.instanceLineGlyphs.w < -0.5);
  let haloSize = ${
    hasTable
      ? 'labelHaloTable_getValue(2u * inp.rowIndexes + 1u).xy'
      : 'vec2<f32>(sdf.buffer - sdf.outlineBuffer, labelEdge.blur)'
  }${haloPaint.size};
  let haloScale = ${hasPerspective ? SYMBOL_HALO_SCALE : 'vec2<f32>(1.0)'};
  outp.labelHalo =
    vec2<f32>(max(sdf.gamma, sdf.buffer - haloSize.x * haloScale.x), haloSize.y * haloScale.y);${
      hasHaloColor
        ? `
  outp.labelHaloColor = ${haloPaint.getColor(
    hasTable ? 'labelHaloTable_getValue(2u * inp.rowIndexes)' : HALO_COLOR
  )};
  if (outp.labelHaloColor.a <= 0.0 && sdf.outlineBuffer > 0.0 && sdf.outlineBuffer < sdf.buffer) {
    outp.position = vec4<f32>(0.0, 0.0, 2.0, 1.0);
  }`
        : ''
    }`)
          .replace(varying, `${varying}
  @location(5) @interpolate(flat) labelHalo: vec2<f32>,${
    hasHaloColor ? '\n  @location(6) @interpolate(flat) labelHaloColor: vec4<f32>,' : ''
  }`)
          .replace(
            SDF_EDGES_WGSL,
            getEdges(
              LABEL_SDF_EDGES_WGSL,
              'inp.labelHaloColor',
              'dpdx(atlasPixel)',
              'dpdy(atlasPixel)'
            )
          )
          // As in deck.gl's GLSL, a picking pass draws the whole glyph, with each opacity.
          .replace(ALPHA_CUTOFF_WGSL, 'if (a < icon.alphaCutoff && picking.isActive < 0.5) {')
      };
    }
    if (!SDF_EDGES.test(iconShaders.fs) || !iconShaders.fs.includes(CHARACTER_INPUT)) {
      throw new Error(`${this.id}: MultiIconLayer's signed distance field edges not found`);
    }
    const shaders = {
      ...iconShaders,
      modules: [...iconShaders.modules, labelEdgeUniforms],
      fs: iconShaders.fs
        .replace(CHARACTER_INPUT, `${CHARACTER_INPUT}\nin float vColorMode;`)
        .replace(
          SDF_EDGES,
          getEdges(LABEL_SDF_EDGES, 'labelHaloColor', 'dFdx(atlasPixel)', 'dFdy(atlasPixel)')
        )
        .replace(
          FRAGMENT_OUTPUT,
          `flat in vec2 labelHalo;\n${
            hasHaloColor ? 'flat in vec4 labelHaloColor;\n' : ''
          }${FRAGMENT_OUTPUT}`
        )
    };
    const {vs, fs} = shaders;
    if (
      ![TURN_CHARACTER, HIDE_CHARACTER_BEFORE, CHARACTER_QUAD].every(part => vs.includes(part)) ||
      !fs.includes('labelHalo;')
    ) {
      throw new Error('LabelCharactersLayer: the text shaders have changed');
    }
    return {
      ...shaders,
      vs: withSymbolPaint(this, vs, this.getColorModeCode())
        .replace(
          'in vec4 instanceClipRect;',
          `in vec4 instanceClipRect;
in vec4 instanceLineGlyphs;
in vec3 instanceGlyphCenters;
// The halo's outer edge and the width of its blur, in units of the distance field.
flat out vec2 labelHalo;${hasHaloColor ? '\nflat out vec4 labelHaloColor;' : ''}`
        )
        .replace(CHARACTER_QUAD, 'positions / 2.0 * iconSize * instanceColorModes + ')
        .replace(
          TURN_CHARACTER,
          `if (instanceLineGlyphs.w > 0.0) {
  // A glyph along a line: turned about its advance centre, placed on the line.
  pixelOffset.x -= instanceGlyphCenters.x;
  pixelOffset = rotate_by_angle(pixelOffset, instanceLineGlyphs.z) * instanceScale +
    instanceLineGlyphs.xy * (instanceLineGlyphs.w >= ${POINT_GLYPH_MODE.toFixed(1)} ? 1.0 : 1.0${lineScale});
} else {
${TURN_CHARACTER}
}`
        )
        .replace(
          HIDE_CHARACTER_BEFORE,
          `if (instanceLineGlyphs.w < -0.5) {
  gl_Position = vec4(0.0);
}
vec2 haloSize = ${
            hasTable
              ? 'labelHaloTable_getValue(2 * int(rowIndexes + 0.5) + 1).xy'
              : 'vec2(sdf.buffer - sdf.outlineBuffer, labelEdge.blur)'
          }${haloPaint.size};
vec2 haloScale = ${hasPerspective ? SYMBOL_HALO_SCALE : 'vec2(1.0)'};
labelHalo = vec2(max(sdf.gamma, sdf.buffer - haloSize.x * haloScale.x), haloSize.y * haloScale.y);${
            hasHaloColor
              ? `
labelHaloColor = ${haloPaint.getColor(
                  hasTable ? 'labelHaloTable_getValue(2 * int(rowIndexes + 0.5))' : HALO_COLOR
                )};
if (labelHaloColor.a <= 0.0 && sdf.outlineBuffer > 0.0 && sdf.outlineBuffer < sdf.buffer) {
  // The label has no halo: the pass of the halos does not draw it.
  gl_Position = vec4(0.0);
}`
              : ''
          }
${HIDE_CHARACTER_BEFORE}`
        )
    };
  }

  /** The code of the color mode of a character (see `withSymbolPaint`): all glyphs are masks. */
  getColorModeCode(): string {
    return '1.0';
  }

  initializeState(): void {
    super.initializeState();
    this.getAttributeManager()!.addInstanced({
      instanceLineGlyphs: {
        size: 4,
        accessor: 'getLineGlyphs',
        update: this.calculateInstanceLineGlyphs
      },
      instanceGlyphCenters: {
        size: 3,
        accessor: ['getIcon', 'getIconOffsets', 'getLineGlyphs', 'getSizeRange'],
        update: this.calculateInstanceGlyphCenters
      }
    });
  }

  updateState(params: any): void {
    super.updateState(params);
    const {props, oldProps} = params;
    const attributes = this.getAttributeManager();
    if (attributes) {
      if (props.iconMapping !== oldProps.iconMapping) {
        attributes.invalidate('instanceGlyphCenters');
      }
      // Only glyphs along lines need the centres.
      if (Boolean(props.getLineGlyphs) !== Boolean(oldProps.getLineGlyphs)) {
        attributes.invalidate('instanceGlyphCenters');
      }
    }
  }

  /**
   * Places the glyphs along lines again before drawing when the view has moved to another zoom or
   * bearing step (`getLineGlyphKey`). The rows and every other attribute stay as they are. A layer
   * drawn in several views, as a main map and a minimap, keeps the glyphs of each: the attribute
   * holds one view's, the others are kept in buffers of their own, bound in their place as each
   * view is drawn.
   */
  draw(params: any): void {
    if (isSymbolDrawHidden(this, params)) {
      return;
    }
    const radius = Number((this.props as any).sdfRadius) || 12;
    const facesViewer = this.props.billboard && !hasFlatAlignment(this);
    const foreshortening = getLabelForeshortening(this.context.viewport, facesViewer);
    const capped = (this.props as any).sdfEdgeCapped === false ? 0 : 1;
    this.setShaderModuleProps({
      labelEdge: {
        distancePerAtlasPixel: 1 / radius,
        foreshortening,
        capped,
        blur: (this.props as any).textHaloBlurGamma ?? 0,
        blurCapped: (this.props as any).textHaloBlurCapped === false ? 0 : 1
      }
    });
    const {getLineGlyphs, getLineGlyphKey} = this.props as any;
    const attribute = this.getAttributeManager()?.attributes.instanceLineGlyphs;
    if (getLineGlyphs && getLineGlyphKey && attribute && !attribute.isConstant && attribute.value) {
      const {viewport} = this.context;
      const id = getViewId(viewport);
      const visibility = this.getLineGlyphVisibility();
      const key = getViewLineGlyphKey(viewport, getLineGlyphKey, visibility);
      const held = this.state.lineGlyphView;
      let buffer: Buffer | null = null;
      if (!held || held.id === id) {
        // Only the rows the label placement shows are placed again: the others are not drawn, and
        // are placed when a placement shows them. MapLibre GL JS also places only the shown labels
        // along their lines at each frame.
        if (!held || held.key !== key) {
          // Another step: the shown rows are placed, the hidden ones are marked to place later.
          const skipped = visibility ? new Uint8Array(this.getNumLineGlyphRows()) : null;
          this.state.lineGlyphView = {id, key, placements: visibility?.placements ?? null};
          this.state.lineGlyphSkipped = skipped;
          uploadLineGlyphs(
            attribute,
            this.fillLineGlyphs(attribute, 0, Infinity, undefined, visibility, skipped)
          );
        } else if (held.placements !== null && held.placements !== visibility?.placements) {
          // Another placement at the same step: only the rows it shows that were hidden at the
          // last step's placement are placed. Without any, the attribute stays as it is.
          held.placements = visibility?.placements ?? null;
          const skipped = this.state.lineGlyphSkipped;
          uploadLineGlyphs(
            attribute,
            visibility && skipped
              ? this.fillLineGlyphs(attribute, 0, Infinity, undefined, visibility, skipped, true)
              : this.fillLineGlyphs(attribute, 0, Infinity)
          );
          if (!visibility) {
            this.state.lineGlyphSkipped = null;
          }
        }
        buffer = attribute.getBuffer();
      } else {
        buffer = this.getViewLineGlyphs(attribute, id, key, visibility).buffer;
      }
      // With one view, the attribute stays bound; with more, each view binds its own glyphs.
      if (this.state.lineGlyphViews?.size && buffer) {
        for (const model of this.getModels()) {
          model.setAttributes({instanceLineGlyphs: buffer});
        }
      }
    }
    // deck.gl sets the glyph count on the outline model only. The WebGPU fill pass
    // must draw the same glyphs, including when the text changes.
    this.state.fillModel?.setInstanceCount(this.state.model!.instanceCount);
    super.draw(params);
  }

  /**
   * The text visibility of this layer's label placement in the current viewport, when its
   * characters are hidden by it; null otherwise, and in picking passes.
   */
  getLineGlyphVisibility(): PlacementVisibility | null {
    const {labelPlacement, placementPart} = this.props as any;
    if (!labelPlacement || placementPart || !this.context.viewport) {
      return null;
    }
    return labelPlacement.getVisibility(this.context.viewport);
  }

  /**
   * The glyphs along lines of view `id`, which the glyph attribute does not hold: kept while its
   * key and the attribute's rows are the same, placed again and uploaded otherwise.
   */
  getViewLineGlyphs(
    attribute: Attribute,
    id: string,
    key: string,
    visibility: PlacementVisibility | null
  ): ViewLineGlyphs {
    if (!this.state.lineGlyphViews) {
      this.state.lineGlyphViews = new Map();
    }
    const views = this.state.lineGlyphViews;
    const revision = this.state.lineGlyphRevision ?? 0;
    const length = (attribute.value as Float32Array).length;
    let entry = views.get(id);
    if (entry) {
      // The most recently drawn view last.
      views.delete(id);
    }
    if (!entry || entry.key !== key || entry.revision !== revision) {
      let isNew = false;
      if (!entry || entry.values.length !== length) {
        isNew = true;
        entry?.buffer.destroy();
        const values = new Float32Array(length);
        const buffer = this.context.device.createBuffer({
          id: `${this.id}-line-glyphs-${id}`,
          usage: Buffer.VERTEX | Buffer.COPY_DST,
          byteLength: values.byteLength
        });
        entry = {key, revision, values, buffer};
      }
      entry.key = key;
      entry.revision = revision;
      const changed = this.fillLineGlyphs(attribute, 0, Infinity, entry.values, visibility);
      const [start, end] = isNew ? [0, length] : changed ?? [0, 0];
      if (end > start) {
        entry.buffer.write(
          entry.values.subarray(start, end),
          start * Float32Array.BYTES_PER_ELEMENT
        );
        LINE_GLYPH_ATTRIBUTE_STATS.refreshes++;
        LINE_GLYPH_ATTRIBUTE_STATS.bytes += (end - start) * Float32Array.BYTES_PER_ELEMENT;
      }
    }
    views.set(id, entry);
    for (const [oldId, old] of views) {
      if (views.size <= MAX_LINE_GLYPH_VIEWS) {
        break;
      }
      old.buffer.destroy();
      views.delete(oldId);
    }
    return entry;
  }

  finalizeState(context: any): void {
    super.finalizeState(context);
    this.forgetViewLineGlyphs();
    destroyHaloTable(this);
  }

  /** Releases the glyphs along lines kept for views other than the attribute's. */
  forgetViewLineGlyphs(): void {
    for (const entry of this.state.lineGlyphViews?.values() ?? []) {
      entry.buffer.destroy();
    }
    this.state.lineGlyphViews?.clear();
  }

  /** Each character's `getLineGlyphs` values; a constant when no label is placed along a line. */
  protected calculateInstanceLineGlyphs(
    attribute: Attribute,
    {startRow, endRow}: {startRow: number; endRow: number}
  ): void {
    const {getLineGlyphs, getLineGlyphKey} = this.props as any;
    if (!getLineGlyphs) {
      this.forgetViewLineGlyphs();
      setConstant(attribute);
      return;
    }
    // The rows changed: every view's glyphs are placed again as it is drawn.
    this.state.lineGlyphRevision = (this.state.lineGlyphRevision ?? 0) + 1;
    const {viewport} = this.context;
    const id = getViewId(viewport);
    const key = getLineGlyphKey?.(viewport) ?? null;
    const held = this.state.lineGlyphView;
    // Rows left as they were hold the glyphs of the view and key the attribute held.
    const allRows = startRow <= 0 && !Number.isFinite(endRow);
    const kept = held?.id === id && held.key === key && held.placements === null;
    this.state.lineGlyphView = {id, key: allRows || kept ? key : null, placements: null};
    this.state.lineGlyphSkipped = null;
    this.fillLineGlyphs(attribute, startRow, endRow);
  }

  /**
   * Writes the `getLineGlyphs` values of rows `startRow` to `endRow` at the current viewport, into
   * `output`, laid out as the attribute: by default, its value. With `visibility`, that of a label
   * placement, a row is written at the viewport of the copy of the world that shows its text. With
   * `skipped` too, rows whose text it hides are left as they are, and marked in `skipped`; with
   * `onlySkipped`, only the marked rows it shows are written. Returns the range of the values
   * that changed, or null: on a pitched map, most rows keep their glyphs from one view to the next.
   */
  fillLineGlyphs(
    attribute: Attribute,
    startRow: number,
    endRow: number,
    output = attribute.value as Float32Array,
    visibility?: PlacementVisibility | null,
    skipped?: Uint8Array | null,
    onlySkipped = false
  ): [number, number] | null {
    const {data, getIcon, getLineGlyphs, getPlacementSlot} = this.props as any;
    const getSlot = visibility && typeof getPlacementSlot === 'function' ? getPlacementSlot : null;
    const {viewport} = this.context;
    const {iterable, objectInfo} = createIterable(data, startRow, endRow);
    let changed: [number, number] | null = null;
    for (const object of iterable) {
      objectInfo.index++;
      const row = objectInfo.index;
      if (onlySkipped && !skipped?.[row]) {
        continue;
      }
      // A row's characters, as `TextLayer` counts them; a row left out of this layer has none.
      const start = attribute.getVertexOffset(row);
      const end = attribute.getVertexOffset(row + 1);
      if (end <= start || !getIcon(object, objectInfo)) {
        continue;
      }
      let rowViewport = viewport;
      if (getSlot) {
        const slot = getSlot(object, objectInfo);
        const {values, viewports} = visibility!;
        if (slot >= 0 && !values[slot * 4]) {
          if (skipped) {
            if (row < skipped.length) {
              skipped[row] = 1;
            }
            continue;
          }
        } else if (slot >= 0 && viewports) {
          rowViewport = viewports[values[slot * 4 + 2]];
        }
      }
      if (skipped && row < skipped.length) {
        skipped[row] = 0;
      }
      const glyphs = getLineGlyphs(object, rowViewport) as Float32Array | null;
      const values = glyphs?.length === end - start ? glyphs : null;
      let isSame = true;
      for (let i = start; i < end; i++) {
        const value = values ? values[i - start] : 0;
        isSame &&= output[i] === value;
        output[i] = value;
      }
      if (!isSame) {
        changed = [changed ? changed[0] : start, end];
        LINE_GLYPH_ATTRIBUTE_STATS.fills++;
      }
    }
    return changed;
  }

  /** The number of rows (labels) in `data`. */
  getNumLineGlyphRows(): number {
    const {data} = this.props as any;
    if (Array.isArray(data)) {
      return data.length;
    }
    let count = 0;
    for (const _ of createIterable(data).iterable) {
      count++;
    }
    return count;
  }

  /**
   * Each character's advance centre in the label, in font atlas pixels, about which a glyph along a
   * line turns: its offset in the label, less its frame's anchor, plus half its advance. Then the
   * two values of the label's `getSizeRange` (see `SymbolPerspectiveExtension`), which have no
   * attribute of their own: a device can have no more than the 16 that the text then takes.
   */
  protected calculateInstanceGlyphCenters(
    attribute: Attribute,
    {startRow, endRow}: {startRow: number; endRow: number}
  ): void {
    const {data, getIcon, getIconOffsets, getLineGlyphs, getTextSections, iconMapping} = this
      .props as any;
    const getSizeRange = (this.props as any).getSizeRange ?? [1, 1];
    if (!getLineGlyphs && typeof getSizeRange !== 'function') {
      setConstant(attribute, [0, ...getSizeRange]);
      return;
    }
    const output = attribute.value as Float32Array;
    const {iterable, objectInfo} = createIterable(data, startRow, endRow);
    for (const object of iterable) {
      objectInfo.index++;
      const text = getIcon(object, objectInfo) as string;
      if (!text) {
        continue;
      }
      const offsets = getIconOffsets(object, objectInfo) as number[];
      const scales = getSections(getTextSections, object, objectInfo)?.scales;
      const [lower, upper] = evaluate<unknown, [number, number]>(getSizeRange, object, objectInfo);
      let i = attribute.getVertexOffset(objectInfo.index);
      let j = 0;
      for (const character of Array.from(text)) {
        const frame = iconMapping?.[character];
        output[i++] = frame
          ? offsets[j * 2] +
            ((frame.advance ?? 0) / 2 - (frame.anchorX ?? 0)) * (scales?.[j] ?? 1)
          : offsets[j * 2];
        output[i++] = lower;
        output[i++] = upper;
        j++;
      }
    }
  }

  protected calculateInstanceIconDefs(
    attribute: Attribute,
    {startRow, endRow}: {startRow: number; endRow: number}
  ): void {
    const {data, getIcon, getIconOffsets, getTextSections, iconAtlas, iconMapping} = this
      .props as any;
    const size = attribute.size;
    const output = attribute.value as Float32Array;
    let i = attribute.getVertexOffset(startRow);
    this.state.iconDefs ||= new WeakMap();
    const cache = this.state.iconDefs;
    const {iterable, objectInfo} = createIterable(data, startRow, endRow);
    for (const object of iterable) {
      objectInfo.index++;
      const text = getIcon(object, objectInfo) as string;
      const offsets = getIconOffsets(object, objectInfo) as number[];
      if (!text) {
        continue;
      }
      const sections = getSections(getTextSections, object, objectInfo);
      const isObject = object && typeof object === 'object';
      // The mapping contains every glyph metric. The texture can change when a layer
      // is removed and restored with the same mapping.
      const anchor =
        isObject && iconMapping && typeof iconMapping === 'object'
          ? labelAnchors.get(object as object)
          : undefined;
      const entries = anchor ? getAtlasEntries(anchorDefinitions, iconMapping) : cache;
      const key = anchor || (object as object);
      const texture = anchor ? undefined : iconAtlas;
      let entry = isObject ? entries.get(key) : undefined;
      if (
        !entry ||
        entry.text !== text ||
        entry.sections !== sections ||
        entry.iconAtlas !== texture ||
        entry.iconMapping !== iconMapping ||
        !isSameNumbers(entry.offsets, offsets)
      ) {
        const characters = Array.from(text);
        const defs = new Float32Array(characters.length * size);
        characters.forEach((character, j) => {
          const def = this.getInstanceIconDef(character);
          const scale = sections?.scales[j] ?? 1;
          def[0] = offsets[j * 2];
          def[1] = def[1] * scale + offsets[j * 2 + 1];
          // See `CHARACTER_QUAD`.
          def[6] = scale;
          defs.set(def, j * size);
        });
        entry = {text, sections, offsets: offsets.slice(), iconAtlas: texture, iconMapping, defs};
        if (isObject) {
          entries.set(key, entry);
        }
      }
      output.set(entry.defs, i);
      i += entry.defs.length;
    }
  }
}

/**
 * What the glyphs along lines depend on in a view: `getLineGlyphKey`. If the view draws copies of
 * the world at other depths, also the label placement, which says which copy shows each label.
 */
function getViewLineGlyphKey(
  viewport: any,
  getLineGlyphKey: (viewport: any) => string,
  visibility: PlacementVisibility | null
): string {
  const key = getLineGlyphKey(viewport);
  const isSameKey = (copy: any) => copy === viewport || getLineGlyphKey(copy) === key;
  return !visibility?.viewports || visibility.viewports.every(isSameKey)
    ? key
    : `${key}|${visibility.placements}`;
}

/**
 * Glyph attribute work for benchmarks: rows changed by `getLineGlyphs`, and the uploads of the
 * attribute, with their bytes, when the view crosses a zoom, depth or bearing step.
 */
export const LINE_GLYPH_ATTRIBUTE_STATS = {fills: 0, bytes: 0, refreshes: 0};

/** Uploads the `changed` range of the values of a glyph attribute (see `fillLineGlyphs`). */
function uploadLineGlyphs(attribute: Attribute, changed: [number, number] | null): void {
  if (changed) {
    const [startOffset, endOffset] = changed;
    (attribute as any).updateSubBuffer({startOffset, endOffset});
    LINE_GLYPH_ATTRIBUTE_STATS.refreshes++;
    LINE_GLYPH_ATTRIBUTE_STATS.bytes += (endOffset - startOffset) * Float32Array.BYTES_PER_ELEMENT;
  }
}

/** The id of the view `viewport` draws, by which a layer keeps each view's glyphs along lines. */
function getViewId(viewport: any): string {
  return String(viewport?.id ?? '');
}

/** The sections of a label, from an accessor that may be missing. */
function getSections(
  accessor: Accessor<unknown, TextSections | null> | undefined,
  object: unknown,
  objectInfo: AccessorContext<unknown>
): TextSections | null {
  return accessor ? evaluate(accessor, object, objectInfo) : null;
}

/** Makes an attribute with a custom updater a constant: by default, zero. */
function setConstant(attribute: Attribute, value: number[] = Array(attribute.size).fill(0)): void {
  (attribute as any).constant = true;
  attribute.value = new Float32Array(value);
}

/**
 * Atlas pixels to reserve around each glyph, as deck.gl's `FontAtlasManager` reserves them for a
 * custom font renderer: a signed distance field reaches `radius * (1 - cutoff)` pixels beyond the
 * glyph edge, capped so that the widest TinySDF bitmap (`fontSize + 5 * padding`) fits the atlas.
 */
function getGlyphPadding({
  sdf,
  buffer,
  radius,
  cutoff,
  fontSize
}: Required<NonNullable<TextLayerProps['fontSettings']>>): number {
  if (!sdf) {
    return buffer;
  }
  const fieldPadding = Math.ceil(radius * (1 - cutoff));
  const maxPadding = Math.floor((MAX_CANVAS_WIDTH - fontSize) / 5);
  return Math.max(buffer, Math.min(fieldPadding, maxPadding));
}

/**
 * Mip levels of the font atlas texture: the atlas and one of half its size. A label atlas is drawn
 * at 64 px per em and labels at 10 to 16 px, 4 to 6 times smaller at device pixel ratio 1, where a
 * full mip chain samples levels of 16 or 8 px per em: averaging the distance field over that many
 * atlas pixels thins and blurs strokes unevenly. MapLibre GL JS samples its 24 px glyphs without
 * mipmaps. The half-size level keeps the minification at most 2 to 3 times, as MapLibre's.
 */
const LABEL_ATLAS_MIP_LEVELS = 2;

/**
 * A `TextLayer` with MapLibre's `text-letter-spacing` and `text-justify`. Both change where the
 * characters are drawn and the label box, which the background, and so the collision box, covers.
 * The box is recomputed when the `getText` (letter spacing) or `getTextAnchor` (justification)
 * update triggers change.
 *
 * It draws its glyphs from a font atlas texture shared with every other label layer of the same
 * atlas. `TextLayer` hands its glyph layer the atlas canvas, from which deck.gl creates and uploads
 * a texture per layer: one per label sublayer of every tile.
 */
export class LabelTextLayer<DataT = any, ExtraPropsT extends {} = {}> extends TextLayer<
  DataT,
  ExtraPropsT & Required<_LabelTextLayerProps<DataT>>
> {
  static layerName = 'LabelTextLayer';
  static defaultProps = defaultProps;

  declare state: TextLayer<DataT>['state'] & {
    atlasTextures?: SharedTextureSet;
    /** The shared texture of the current font atlas, which the glyph layer draws from. */
    atlasTexture?: Texture;
    /** Each label's layout, by label object (see `transformParagraph`). */
    layouts?: WeakMap<object, CachedLayout>;
  };

  constructor(
    ...props: ConstructorParameters<
      typeof TextLayer<DataT, Required<_LabelTextLayerProps<DataT>> & ExtraPropsT>
    >
  ) {
    super(...props);
    // `TextLayer` makes the background box with this accessor, in pixels of the font atlas.
    const {getBoundingRect} = this as any;
    (this as any).getBoundingRect = (object: DataT, objectInfo: AccessorContext<DataT>) =>
      (this.props as any)
        .getGlyphBox?.(object)
        ?.map((value: number) => value * this.state.fontAtlasManager.props.fontSize) ??
      getBoundingRect(object, objectInfo);
  }

  initializeState(): void {
    super.initializeState();
    // deck.gl caches font atlases by their font and settings, not by the renderer that draws their
    // glyphs: a TextLayer with the same font and settings would share glyphs drawn without their
    // overhang (see `getLabelFontRenderer`). The atlases of label layers have keys of their own.
    const manager = this.state.fontAtlasManager as any;
    const getKey = manager._getKey.bind(manager);
    manager._getKey = () => `${getKey()} ${LABEL_ATLAS_KEY}`;
    // deck.gl reuses the shared atlas until a new character arrives. On growth, pack the
    // complete set in order. A luma.gl cache key would keep the old slots in tile arrival order.
    manager._generateFontAtlas = (added: Set<string>, previous?: {mapping: object}) => {
      // The store may have dropped the glyphs of a font stack that no layer draws now: its
      // characters leave the atlas, and are added again with their glyphs when a layer needs them.
      const renderer = manager._getFontRenderer?.(manager.props);
      const used = new Set<string>(manager.props.characterSet);
      const kept = Object.keys(previous?.mapping ?? {}).filter(
        character =>
          used.has(character) ||
          // An image has no glyph that the store can drop. If its character left the atlas, each
          // layer with images would make the atlas again.
          character === DRAWN_IMAGE_CHARACTER ||
          (renderer?.hasCharacter?.(character) ?? true)
      );
      const characterSet = [...new Set([...kept, ...added])].sort();
      // Reserve the glyph padding that deck.gl reserves for a custom font renderer, so that label
      // atlases keep the outline range of the distance field and match `TextLayer` atlases.
      const settings = {...manager.props, characterSet, buffer: getGlyphPadding(manager.props)};
      const {pages, ...atlas} = buildBrowserFontAtlas({
        settings,
        renderSettings: {
          mode: settings.sdf ? 'sdf' : 'bitmap',
          threshold: settings.cutoff,
          smoothing: settings.smoothing
        },
        createRenderer: () => manager._getFontRenderer(settings)
      });
      // The renderer of the glyph ranges, and that of CSS fonts for a cluster, tell where the bitmap
      // of a cell lies as `layoutOffsetX`. `TextLayer` reads only `anchorX`: it draws the middle of the
      // cell there, right of the pen.
      for (const [character, frame] of Object.entries(atlas.mapping)) {
        if (renderer?.hasCharacter || isFontCharacter(character)) {
          frame.anchorX = frame.width / 2 + (frame.layoutOffsetX ?? 0);
        }
      }
      const source = pages[0] as HTMLCanvasElement | OffscreenCanvas;
      const data = document.createElement('canvas');
      data.width = source.width;
      data.height = source.height;
      data.getContext('2d')!.drawImage(source, 0, 0);
      return {...atlas, data};
    };
  }

  renderLayers(): any {
    const {atlas} = this.state.fontAtlasManager;
    const {device} = this.context;
    if (atlas && device) {
      let {atlasTextures} = this.state;
      const maxMipLevels = this.props.atlasMipLevels ?? LABEL_ATLAS_MIP_LEVELS;
      if (atlasTextures?.options.maxMipLevels !== maxMipLevels) {
        atlasTextures?.releaseAll();
        atlasTextures = new SharedTextureSet(device, {maxMipLevels});
        this.state.atlasTextures = atlasTextures;
      }
      // A new atlas, with more characters, is a new texture; the previous one is released.
      this.state.atlasTexture = atlasTextures.get(atlas);
      atlasTextures.retainOnly([atlas]);
    }
    return super.renderLayers();
  }

  /** Its characters are drawn by a `LabelCharactersLayer`. */
  getSubLayerClass(subLayerId: string, DefaultLayerClass: any): any {
    if (subLayerId === 'background' && DefaultLayerClass === TextBackgroundLayer) {
      return super.getSubLayerClass(subLayerId, LabelBackgroundLayer);
    }
    if (subLayerId === 'characters' && DefaultLayerClass === MultiIconLayer) {
      return super.getSubLayerClass(subLayerId, LabelCharactersLayer);
    }
    return super.getSubLayerClass(subLayerId, DefaultLayerClass);
  }

  /**
   * The glyph layer's props, with the shared texture in place of the atlas canvas, and the row's
   * placement slot (see `LabelPlacementExtension`).
   */
  getSubLayerProps(sublayerProps: any = {}): any {
    const props = withShadowEnabled(super.getSubLayerProps(sublayerProps), this);
    if (sublayerProps.id === 'characters') {
      if (this.state.atlasTexture) {
        props.iconAtlas = this.state.atlasTexture;
      }
      // The distance field's reach, from which the glyph layer measures its antialiasing.
      props.sdfRadius = this.props.fontSettings?.radius || 12;
      props.sdfEdgeCapped = this.props.edgeGammaCapped !== false;
    }
    // The placement slot is a row's, and the sublayers draw this layer's rows: it is handed down
    // as is. deck.gl would otherwise call it with the feature a row was made from.
    const {getPlacementSlot, getLineGlyphs, getLineGlyphKey, getGlyphBox, updateTriggers} = this
      .props as any;
    if (typeof getPlacementSlot === 'function') {
      props.getPlacementSlot = getPlacementSlot;
    }
    // Glyphs along lines are the characters' only: handed down with their trigger.
    if (sublayerProps.id === 'characters') {
      props.getTextSections = this.props.getTextSections;
      props.getLineGlyphs = getLineGlyphs || null;
      props.getLineGlyphKey = getLineGlyphKey || null;
      props.updateTriggers = {
        ...props.updateTriggers,
        getLineGlyphs: updateTriggers?.getLineGlyphs
      };
    }
    // The background box stays straight, about the anchor, where glyphs along a line may not be:
    // it would pick empty space beside a bend. The glyphs pick their labels.
    if (
      sublayerProps.id === 'background' &&
      typeof getLineGlyphs === 'function' &&
      typeof getGlyphBox !== 'function'
    ) {
      props.pickable = false;
    }
    return props;
  }

  /**
   * A transparent background without a border draws nothing on screen: it only marks the labels in
   * the collision map and the picking buffer. It is left out of the screen pass, which saves a draw
   * per label layer and frame.
   */
  filterSubLayer({layer, renderPass, isPicking}: FilterContext): boolean {
    return !(
      renderPass === 'screen' &&
      !isPicking &&
      layer.id === `${this.id}-background` &&
      this.hasInvisibleBackground()
    );
  }

  /**
   * Whether the background box is a constant transparent color without a border, no transition
   * fades it out, and no highlight colors it.
   */
  hasInvisibleBackground(): boolean {
    const {getBackgroundColor, getBorderWidth, transitions, autoHighlight, highlightedObjectIndex} =
      this.props;
    return (
      !autoHighlight &&
      !(typeof highlightedObjectIndex === 'number' && highlightedObjectIndex >= 0) &&
      Array.isArray(getBackgroundColor) &&
      getBackgroundColor[3] === 0 &&
      getBorderWidth === 0 &&
      !transitions?.getBackgroundColor &&
      !transitions?.getBorderWidth
    );
  }

  finalizeState(context: any): void {
    super.finalizeState(context);
    this.state.atlasTextures?.releaseAll();
  }
}

/**
 * `TextLayer` lays out the characters of each label in `transformParagraph`, from which both the
 * character offsets and the background box are computed. Its types declare it private, so it is
 * extended here on the prototype.
 */
const transformParagraph: (
  this: LabelTextLayer,
  object: unknown,
  objectInfo: AccessorContext<unknown>
) => ParagraphLayout = (TextLayer.prototype as any).transformParagraph;

/** A label's layout and every input it was computed from (see `transformParagraph`). */
type CachedLayout = {
  text: string;
  sections: TextSections | null;
  baseline: unknown;
  letterSpacing: number;
  justify: unknown;
  anchor: unknown;
  atlas: unknown;
  lineHeight: number;
  wordBreak: unknown;
  maxWidth: number;
  layout: ParagraphLayout;
};

Object.defineProperty(LabelTextLayer.prototype, 'transformParagraph', {
  configurable: true,
  writable: true,
  /**
   * Lays out a label, or returns the layout last computed for the same object from the same text,
   * spacing, justification, anchor, font atlas and line settings. `TextLayer` lays out each label
   * twice per update, for its background box and its characters, and a layer whose data changes
   * lays out every label again: the labels it held before keep their layouts.
   */
  value(this: LabelTextLayer, object: unknown, objectInfo: AccessorContext<unknown>) {
    const {
      getLetterSpacing,
      getTextJustify,
      getTextSections,
      getTextAnchor,
      getAlignmentBaseline,
      lineHeight,
      wordBreak,
      maxWidth
    } = this.props;
    const text = this.state.getText!(object, objectInfo) || '';
    const letterSpacing = Number(evaluate(getLetterSpacing, object, objectInfo)) || 0;
    const justify = evaluate(getTextJustify, object, objectInfo);
    const anchor = evaluate(getTextAnchor, object, objectInfo);
    const sections = getSections(getTextSections as any, object, objectInfo);
    // Only the characters of sections are placed by it here (see `layOutTextSections`).
    const baseline = sections && evaluate(getAlignmentBaseline, object, objectInfo);
    const {atlas} = this.state.fontAtlasManager;
    const key = object && typeof object === 'object' ? object : undefined;
    const identity = key && atlas && labelAnchors.get(key);
    const cache = identity && atlas ? getAtlasEntries(anchorLayouts, atlas) : this.state.layouts;
    const cached = key ? cache?.get(identity || key) : undefined;
    if (
      cached &&
      cached.text === text &&
      cached.sections === sections &&
      cached.baseline === baseline &&
      cached.letterSpacing === letterSpacing &&
      cached.justify === justify &&
      cached.anchor === anchor &&
      cached.atlas === atlas &&
      cached.lineHeight === lineHeight &&
      cached.wordBreak === wordBreak &&
      cached.maxWidth === maxWidth
    ) {
      return cached.layout;
    }
    const {fontSize} = this.state.fontAtlasManager.props;
    let layout = sections
      ? layOutTextSections(text, sections, {
          mapping: this.state.fontAtlasManager.mapping as any,
          baselineOffset: atlas!.baselineOffset,
          fontSize,
          lineHeight: lineHeight * fontSize,
          anchor: BASELINE_POSITION[baseline as keyof typeof BASELINE_POSITION] ?? 0.5
        })
      : addEmptyLines(
          transformParagraph.call(this, object, objectInfo),
          text,
          lineHeight * fontSize
        );
    if (letterSpacing || (justify !== 'auto' && layout.x.length)) {
      const anchorPosition = ANCHOR_POSITION[anchor as keyof typeof ANCHOR_POSITION] ?? 0.5;
      layout = spaceParagraph(
        layout,
        text,
        letterSpacing * fontSize,
        JUSTIFY_POSITION[justify as keyof typeof JUSTIFY_POSITION] ?? anchorPosition,
        anchorPosition
      );
    }
    if (key) {
      const entries = cache || (this.state.layouts = new WeakMap());
      entries.set(identity || key, {
        text,
        sections,
        baseline,
        letterSpacing,
        justify,
        anchor,
        atlas,
        lineHeight,
        wordBreak,
        maxWidth,
        layout
      });
    }
    return layout;
  }
});
