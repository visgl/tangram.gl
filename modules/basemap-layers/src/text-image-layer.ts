// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// Draws the images in the text of labels (see `text-images.ts`). A `TextLayer` draws characters from
// one font atlas. The images are in the sprites, so sublayers of their own draw them after the text,
// with the props of the characters: an image has the place, the size, the angle, the collisions and
// the picking of a character.
import {createIterable} from '@deck.gl/core';
import type {DefaultProps} from '@deck.gl/core';
import {patchIconShader} from './globe-horizon-extension';
import {LabelHaloExtension} from './label-halo-extension';
import {LabelCharactersLayer, LabelTextLayer} from './label-text-layer';
import {SDF_ICON_PIXELS} from './sdf-image';
import type {SpriteAtlas} from './sprite';
import type {TextImage} from './text-images';

type ImageTextLayerProps = {
  /**
   * The texture of a sprite, or its URL. Null for a text layer that draws no images, as the one
   * that only marks the boxes of the labels.
   */
  getImageAtlas?: ((atlas: SpriteAtlas) => unknown) | null;
};

/** The images of one label that a sublayer draws. */
type LabelImages = {
  /** The index of each image among the characters of the label. */
  indexes: number[];
  /** The name of each image in the sprite. */
  names: string[];
  /** The size of each image, as `LabelCharactersLayer` takes the sizes of characters. */
  sections: {scales: number[]};
};

/** The images that one sublayer draws: from one sprite, either distance fields or not. */
type ImageGroup = {
  atlas: SpriteAtlas;
  isMask: boolean;
  /** The images of each label that has some, by its row. */
  labels: Map<unknown, LabelImages>;
  /** The first image of each row, as `TextLayer` counts characters. */
  startIndices: number[];
  numInstances: number;
};

/** The frame of an image in its sprite, as `LabelCharactersLayer` reads the frame of a glyph. */
type ImageFrame = {
  x: number;
  y: number;
  width: number;
  height: number;
  anchorX: number;
  anchorY: number;
  advance: number;
};

/** The images of the text of each layer, by the `startIndices` that count this text. */
const imageGroups = new WeakMap<object, {fontSize: number; groups: ImageGroup[]}>();

const imageMappings = new WeakMap<SpriteAtlas, Record<string, ImageFrame>>();

/** The frames of the images of a sprite, by name. */
function getImageMapping(atlas: SpriteAtlas): Record<string, ImageFrame> {
  let mapping = imageMappings.get(atlas);
  if (!mapping) {
    mapping = {};
    for (const [name, {x, y, width, height, pixelRatio}] of Object.entries(atlas.mapping)) {
      mapping[name] = {
        x,
        y,
        width,
        height,
        // An image along a line turns about the middle of its place in the text, which is one CSS
        // pixel to the left of the middle of the image (see `layOutTextSections`).
        advance: width,
        anchorX: width / 2 + pixelRatio,
        anchorY: height / 2
      };
    }
    imageMappings.set(atlas, mapping);
  }
  return mapping;
}

/**
 * An image has the colors of its texture, and the opacity of the text. A distance field has the
 * color of the text. Its edge is as sharp as that of an icon: the size of an image is not a
 * `font-scale`, which softens the edge of a glyph.
 */
const IMAGE_COLOR_GLSL: [RegExp, string][] = [
  [
    /vec4 color = vColor;/,
    'vec4 color = sdf.enabled ? vColor : vec4(texture(iconsTexture, vTextureCoords).rgb, vColor.a);'
  ],
  [/length\(dFdx\(atlasPixel\)\) \* vColorMode/, 'length(dFdx(atlasPixel))']
];
const IMAGE_COLOR_WGSL: [RegExp, string][] = [
  [
    /var color = inp\.vColor;/,
    'var color = select(vec4<f32>(texColor.rgb, inp.vColor.a), inp.vColor, sdf.enabled != 0);'
  ],
  [/length\(dpdx\(atlasPixel\)\) \* inp\.vColorMode/, 'length(dpdx(atlasPixel))']
];

/** Draws images in the places of characters. */
class TextImageLayer extends LabelCharactersLayer {
  static layerName = 'TextImageLayer';

  getShaders(): any {
    const shaders = super.getShaders();
    return this.context.device.type === 'webgpu'
      ? {...shaders, source: patchIconShader(shaders.source, IMAGE_COLOR_WGSL)}
      : {...shaders, fs: patchIconShader(shaders.fs, IMAGE_COLOR_GLSL)};
  }

  /** An image with its own colors takes only the opacity of the text (see `withSymbolPaint`). */
  getColorModeCode(): string {
    return this.context.device.type === 'webgpu' ? 'f32(sdf.enabled)' : 'float(sdf.enabled)';
  }
}

/** The `length` values from `values` for each of `indexes`. */
function pickValues(values: ArrayLike<number>, indexes: number[], length: number): number[] {
  return indexes.flatMap(index =>
    Array.from({length}, (_, component) => values[index * length + component])
  );
}

/**
 * A `LabelTextLayer` whose text can have images (`TextSections.images`). It has a sublayer for the
 * images of each sprite, after the characters.
 */
export class ImageTextLayer extends LabelTextLayer<any, ImageTextLayerProps> {
  static layerName = 'ImageTextLayer';
  static defaultProps: DefaultProps<any> = {
    getImageAtlas: {type: 'function', value: null, optional: true}
  };

  renderLayers(): any {
    const layers = super.renderLayers();
    const {getImageAtlas} = this.props;
    const characters = layers.find((layer: any) => layer?.id === `${this.id}-characters`);
    if (!getImageAtlas || !characters) {
      return layers;
    }
    return [
      ...layers,
      ...this.getImageGroups().map((group, index) =>
        this.renderImages(characters.props, group, `${this.id}-images-${index}`)
      )
    ];
  }

  /** The images of all rows by sublayer, kept until the text changes. */
  private getImageGroups(): ImageGroup[] {
    const {startIndices, getText} = this.state as any;
    const {fontSize} = this.state.fontAtlasManager.props;
    const kept = imageGroups.get(startIndices);
    if (kept?.fontSize === fontSize) {
      return kept.groups;
    }
    const {data, getTextSections} = this.props as any;
    const groups: ImageGroup[] = [];
    const {iterable, objectInfo} = createIterable(data);
    for (const object of iterable) {
      objectInfo.index++;
      const images: (TextImage | null)[] | undefined =
        getText(object, objectInfo) && getTextSections?.(object, objectInfo)?.images;
      images?.forEach((image, index) => {
        if (!image?.icon) {
          return;
        }
        const {atlas, name, entry} = image.icon;
        let group = groups.find(
          candidate => candidate.atlas === atlas && candidate.isMask === entry.mask
        );
        if (!group) {
          group = {
            atlas,
            isMask: entry.mask,
            labels: new Map(),
            startIndices: new Array(objectInfo.index + 1).fill(0),
            numInstances: 0
          };
          groups.push(group);
        }
        let label = group.labels.get(object);
        if (!label) {
          label = {indexes: [], names: [], sections: {scales: []}};
          group.labels.set(object, label);
        }
        label.indexes.push(index);
        label.names.push(name);
        // From pixels of the sprite to pixels of the font atlas.
        label.sections.scales.push((fontSize * image.pixel) / entry.pixelRatio);
        group.numInstances++;
      });
      for (const group of groups) {
        group.startIndices.push(group.numInstances);
      }
    }
    imageGroups.set(startIndices, {fontSize, groups});
    return groups;
  }

  /** The sublayer that draws the images of a group in the places of their characters. */
  private renderImages(characters: any, group: ImageGroup, id: string): TextImageLayer {
    const {atlas, isMask, labels, startIndices, numInstances} = group;
    const {getColor, getIconOffsets, getLineGlyphs} = characters;
    const getIndexes = (object: unknown) => labels.get(object)?.indexes ?? [];
    return new TextImageLayer({
      ...characters,
      id,
      data: this.props.data,
      startIndices,
      numInstances,
      iconAtlas: this.props.getImageAtlas!(atlas) as any,
      loadOptions: this.props.loadOptions,
      iconMapping: getImageMapping(atlas),
      sdf: isMask,
      sdfRadius: SDF_ICON_PIXELS,
      // An image has no halo. The table of the halos would hide it in a label without a halo.
      extensions: characters.extensions.filter(
        (extension: unknown) => !(extension instanceof LabelHaloExtension)
      ),
      outlineWidth: 0,
      getIcon: (object: unknown) => labels.get(object)?.names,
      getTextSections: (object: unknown) => labels.get(object)?.sections ?? null,
      getIconOffsets: (object: unknown, info: any) =>
        pickValues(getIconOffsets(object, info), getIndexes(object), 2),
      getColor:
        typeof getColor === 'function'
          ? (object: unknown, info: any) => {
              const colors = getColor(object, info);
              return Array.isArray(colors[0])
                ? getIndexes(object).map(index => colors[index])
                : colors;
            }
          : getColor,
      getLineGlyphs:
        getLineGlyphs &&
        ((object: unknown, viewport: any) => {
          const glyphs = getLineGlyphs(object, viewport);
          return glyphs && Float32Array.from(pickValues(glyphs, getIndexes(object), 4));
        })
    });
  }
}
