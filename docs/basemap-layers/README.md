{/*
tangram-layers
SPDX-License-Identifier: MIT
Copyright (c) vis.gl contributors
 */}

import SplitViewDemo from '@site/src/examples/basemap-layers/split-view';
import useBaseUrl from '@docusaurus/useBaseUrl';

# Overview

<p class="badges">
  <img src="https://img.shields.io/badge/stability-experimental-orange.svg?style=flat-square" alt="experimental" />
</p>

`BasemapLayer` gives a deck.gl app a basemap. It reads a MapLibre or Mapbox
style and draws the style with deck.gl layers. The app needs no second map
library: deck.gl owns the view, the controller and the canvas. The layer implements a subset of
the [Mapbox Style Specification][mapbox_style_spec]. The
[style specification support](./developer-guide/style-specification-support.md)
page lists each part. To move an app from react-map-gl or MapLibre, read
[Replace react-map-gl and MapLibre with BasemapLayer](./developer-guide/replace-react-map-gl.md).

```ts
import {Deck, MapView} from '@deck.gl/core';
import {BasemapLayer} from '@tangram.gl/basemap-layers';

new Deck({
  views: new MapView(),
  initialViewState: {longitude: -122.4194, latitude: 37.7749, zoom: 12},
  controller: true,
  layers: [
    new BasemapLayer({
      id: 'basemap',
      style: 'https://tiles.openfreemap.org/styles/liberty'
    })
  ]
});
```

_A work in progress_.

[mapbox_style_spec]: https://docs.mapbox.com/mapbox-gl-js/style-spec/

## Compare with MapLibre

Both panes render the same OpenFreeMap vector style. Pan, zoom, rotate, or tilt
either map to move both cameras. The selector changes the style in both panes.
Choose Map, Globe, or First Person from the view selector. First Person supports
free pitch; MapLibre stops rendering at angles it cannot represent and resumes
when you tilt down. Differences in rendering show the module's current style support.

<div style={{position: 'relative', height: 480, width: '100%'}}>
  <SplitViewDemo />
</div>

<a href={useBaseUrl('/examples/basemap-layers/split-view')}>Open the full split view example</a>.

## Examples on loaders.gl

These loaders.gl website examples draw their basemap with `BasemapLayer` and an
[OpenFreeMap](https://openfreemap.org/) style. They show it under data from loaders.gl sources.
The links go to the loaders.gl site for the `master` branch. The released loaders.gl site shows
these examples on a MapLibre GL JS basemap until the next loaders.gl release.

- [FSQ Places GeoParquet Query](https://loaders.gl/next/examples/geospatial/fsq-places): 104
  million places from GeoParquet files.
- [Overture GeoParquet Query](https://loaders.gl/next/examples/geospatial/overture-parquet):
  Overture Maps features from GeoParquet files.
- [GeoTIFF Raster Source](https://loaders.gl/next/examples/geospatial/geotiff): Cloud Optimized
  GeoTIFF rasters.
- [GeoZarr Raster Source](https://loaders.gl/next/examples/geospatial/geo-zarr): GeoZarr
  rasters.
- [WMS](https://loaders.gl/next/examples/tiles/wms) and
  [WMTS](https://loaders.gl/next/examples/tiles/wmts): OGC map services.

## Overview

The package is split into two surfaces:

- `@tangram.gl/basemap-layers`
  Runtime helpers and the `BasemapLayer` `CompositeLayer`
- `@tangram.gl/basemap-layers/map-style`
  Map-style parsing, validation, loading, and style-expression helpers

Exported runtime helpers:

- `BasemapLayer`
  <img src="https://img.shields.io/badge/stability-experimental-orange.svg?style=flat-square" alt="experimental" />
- `getBasemapLayers`
  <img src="https://img.shields.io/badge/stability-experimental-orange.svg?style=flat-square" alt="experimental" />
- `getGlobeBaseLayers`
  <img src="https://img.shields.io/badge/stability-experimental-orange.svg?style=flat-square" alt="experimental" />
- `getGlobeTopLayers`
  <img src="https://img.shields.io/badge/stability-experimental-orange.svg?style=flat-square" alt="experimental" />
- `resolveBasemapStyle`
  <img src="https://img.shields.io/badge/stability-experimental-orange.svg?style=flat-square" alt="experimental" />

Exported pure style helpers:

- `filterFeatures`
  <img src="https://img.shields.io/badge/stability-experimental-orange.svg?style=flat-square" alt="experimental" />
- `findFeaturesStyledByLayer`
  <img src="https://img.shields.io/badge/stability-experimental-orange.svg?style=flat-square" alt="experimental" />
- `parseProperties`
  <img src="https://img.shields.io/badge/stability-experimental-orange.svg?style=flat-square" alt="experimental" />
- `resolveBasemapStyle`
  <img src="https://img.shields.io/badge/stability-experimental-orange.svg?style=flat-square" alt="experimental" />
- `MapStyleLoader`
  <img src="https://img.shields.io/badge/stability-experimental-orange.svg?style=flat-square" alt="experimental" />
- `BasemapSourceSchema`, `BasemapStyleLayerSchema`, `BasemapStyleSchema`, `ResolvedBasemapStyleSchema`
  <img src="https://img.shields.io/badge/stability-experimental-orange.svg?style=flat-square" alt="experimental" />

The runtime surface is designed for backdrop basemaps and globe rendering, not for full replacement of a production basemap engine.

## Mapbox Style Spec Primer

The Mapbox Style Specification is a JSON document with two main parts, a `sources` object, and a `layers` array.

The `sources` object describes how to load each source. For example, a
"satellite streets" style might have two sources: one a raster source with
satellite imagery and the other a vector tile source with items to display on
top of the imagery. Such an object might look like:

```json
"sources": {
  "vector-source": {
    "type": "vector",
    "url": "https://example.com/tiles/vector-tiles.json"
  },
  "satellite-source": {
    "type": "raster",
    "url": "https://example.com/tiles/satellite-tiles.json"
  }
}
```

Here the keys `vector-source` and `satellite-source` describe each source that
can later be referenced from the `layers` object. Each `url` points to a
[TileJSON file][tilejson], which contains metadata describing how to load each
individual tile of the dataset.

[tilejson]: https://github.com/mapbox/tilejson-spec/blob/master/2.2.0/README.md

`layers` contains an array of objects, where each object defines an individual layer to render.

```json
"layers": [
  {
    "id": "satellite-layer",
    "type": "raster",
    "source": "satellite-source",
    "minzoom": 0,
    "maxzoom": 18,
    "paint": {"raster-opacity": 1}
  },
  {
    "id": "landuse_residential",
    "type": "fill",
    "source": "vector-source",
    "source-layer": "landuse",
    "maxzoom": 8,
    "filter": ["==", "class", "residential"],
    "paint": {
      "fill-color": {
        "base": 1,
        "stops": [
          [9, "hsla(0, 3%, 85%, 0.84)"],
          [12, "hsla(35, 57%, 88%, 0.49)"]
        ]
      }
    }
  },
  {
    "id": "waterway_river",
    "type": "line",
    "source": "vector-source",
    "source-layer": "waterway",
    "filter": ["all", ["==", "class", "river"], ["!=", "brunnel", "tunnel"]],
    "layout": {"line-cap": "round"},
    "paint": {
      "line-color": "#a0c8f0",
      "line-width": {"base": 1.2, "stops": [[11, 0.5], [20, 6]]}
    }
  }
]
```

The above describes a sequence of three layers. Later layers are rendered on top
of earlier layers, so this would show two vector layers on top of a satellite
layer.

Overview of each key:

- `id`: must be unique to each layer
- `type`: one of: `background`, `fill`, `line`, `symbol`, `raster`, `circle`, `fill-extrusion`, `heatmap`, `hillshade`, `color-relief`, `sky` (v2 only).
- `source`: must be one of the keys defined in the initial `sources` object. So here each must be either `satellite-source` or `vector-source`.
- `source-layer`: For vector sources, each styling layer is rendered on only a single vector tile layer within the source. So when `source-layer` is `landuse`, the vector tiles provided by the `vector-source` source are expected to contain a layer named `landuse`, and this styling layer will apply only to that layer. This is required for vector sources.
- `minzoom`, `maxzoom`: zoom range in which the layer draws. Without them the layer draws at every zoom, as in MapLibre. The source's `minzoom`/`maxzoom` only limit which tiles are requested: past the source `maxzoom`, the last tiles are overzoomed.
- `filter`: A filter expression that is tested against every object within the vector tile layer. With `false`, the layer draws no objects, and with `true` all of them.
- `layout`: A layout expression. These are less commonly used, and usually don't have a great equivalent in deck.gl.
- `paint`: Properties used for styling. Each layer type has a list of available paint properties. All properties except `visibility` are prefixed by the layer's type, hence `fill-color` and `line-width`. The value of each paint property can be either a constant value or color, or a styling expression that changes appearance based on zoom.

## Implementation Notes

Each supported style layer type is drawn with a deck.gl layer: `background` with a
`SolidPolygonLayer`, `fill`, `line` and `fill-extrusion` with a `GeoJsonLayer` per vector tile,
`circle` with a `ScatterplotLayer`, `symbol` with `TextLayer` and `IconLayer`, and `raster` with a
`_Tile2DLayer` of `BitmapLayer`s. This package has its own layers for `heatmap`, `hillshade`,
`color-relief`, and `raster` over an `image` or `video` source.
See [Style Specification Support](./developer-guide/style-specification-support.md)
for what is supported in each part of the specification.

The module evaluates styles with [`@maplibre/maplibre-gl-style-spec`][maplibre-style-spec-js], the standalone style-spec package from MapLibre GL JS. It:

- parses all permissible color descriptions into an rgba array
- Evaluates filter expressions for each GeoJSON `Feature` input
- Evaluates paint expressions given the zoom level

Tile sublayers are made again at each 0.25 zoom step (`STYLE_ZOOM_STEP`), and every visible
tile uses the same step, so tiles agree at their seams. Between steps, the widths, colors and
opacities of `fill`, `line` and `circle` layers, the offsets, gaps and blurs of lines, and the
translations of fills and lines follow the zoom continuously, as in MapLibre: paint that depends
only on the zoom is evaluated at the exact zoom of each frame and sent to the GPU in a small table
or in uniforms, and paint that also depends on the feature is evaluated at the two steps around
the zoom into vertex attributes and interpolated on the GPU. Zooming within a step writes no
attributes and makes no sublayers. The size of text and icons follows the zoom continuously too:
the shaders scale the symbols. Their color, opacity and halo do the same when they depend only on
the zoom: the shaders take these values from uniforms. The paint of rasters, the translations of
circles, extrusions and symbols, and the opacity and color of patterns that depend only on the
zoom come from uniforms too. The same is true for the color and the opacity of backgrounds and
extrusions, and for the intensity, the opacity and the radius of heatmaps. Other paint, for example
the height of extrusions, uses the zoom rounded down to the step. Filters and all other layout use
the integer zoom, as the style spec specifies, and layer visibility uses the exact zoom.

### Label fonts

When the style sets `glyphs`, labels are drawn with its glyphs, as in MapLibre GL JS: the signed
distance fields of each `text-font` stack, loaded per 256-character range as the labels of a tile
need them, through the same `fetch` as the style and its tiles. A tile's labels are placed once
the glyphs of their text have loaded, and their characters advance and line up as MapLibre lays
them out. A character missing from its range is not drawn. A relative `glyphs` URL resolves against
the style URL.

As in MapLibre, the browser's fonts draw the characters of a range that does not load. Most servers
have no ranges for emoji, for example. The browser's fonts also draw all CJK ideographs, hangul,
hiragana and katakana, and the letters of the scripts of South and Southeast Asia that have
clusters, such as Devanagari, Thai and Khmer. The ranges of these characters are not requested. The
same fonts draw each grapheme cluster of more than one code point: a letter with its marks, a
syllable of Khmer, Devanagari or Burmese, or an emoji sequence, which a font draws as one shape. The
font is the first one that `text-font` names and the browser has, then `sans-serif`, in the weight
and the style that the first name gives. These glyphs have one em of 24 atlas pixels, where MapLibre
draws them at twice that.

A cluster has at most 64 UTF-16 code units: a longer one is cut. The labels of a style with `glyphs`
can have 131,070 different clusters and characters of a second font, and so can all the labels of a
page in the browser's fonts. After that, a new cluster shows at most its first code point.

The font files of a style's `font-faces` come before its `glyphs`, as in MapLibre. A file loads when
a label first needs one of its characters (`unicode-range`), through the same `fetch` and
`transformRequest` as the glyphs, and the browser draws the characters with it. A file that fails to
load is reported to `onError` and skipped: the next file of the font, or `glyphs`, draws the
characters. The files get family names of their own in `document.fonts`, and leave it with the style
or the layer. In a style with `font-faces` and no `glyphs`, the browser's fonts draw all other
characters.

Without `glyphs` and `font-faces`, or with the
[`fontFamily`](./api-reference/basemap-layer.md#fontfamily) prop set, labels are drawn with the
browser's fonts. Each font name of `text-font`, or of the
style spec's default (`Open Sans Regular`, `Arial Unicode MS Regular`) when the layer does not set
it, is split into a family and its trailing weight and style words (`Thin`, `Light`, `Regular`,
`Medium`, `Semibold`, `Bold`, `ExtraBold`, `Black`, `Italic`, `Oblique`, and their variants), so
`["Open Sans Semibold Italic", "Arial Unicode MS Bold"]` becomes the CSS family list
`"Open Sans", "Arial Unicode MS", sans-serif` at weight 600, italic. The list ends with `serif` or
`monospace` when the first name says `Serif` or `Mono`, and `sans-serif` otherwise, so labels
still draw when none of the fonts is installed. No web fonts are loaded: the fonts must be
installed or loaded by the page. The `fontFamily` prop overrides the mapping, with a fixed family
list or a function from the font names to a family list, weight and style. `getLabelFont(fontStack)`
exposes the default mapping. The baseline of each line of text is at the same place as in MapLibre,
whatever the ascent and the descent of the font are.

With `glyphs` or `font-faces`, each label has its own `text-font`, and each section of a `format`
expression can have another one. The mapping to CSS fonts has one font for each style layer and zoom
step: the weight and style come from the first font of the stack, and a data-driven `text-font` uses
the value of the first label of the layer.

### Icons and sprites

When a style sets `sprite`, `BasemapLayer` loads the sprite's JSON index and image after the
style resolves, through the same `fetch` as the style and its tiles. The image is decoded once
and shared by every tile's icon layer. It requests the `@2x` sprite first
when the device pixel ratio is above 1, as MapLibre does, and falls back to `@1x`. A relative `sprite` URL resolves against the
style URL, and the array form (`[{id, url}]`) is supported: images from a sprite other than
`default` are named `id:name`.

Symbol layers with `icon-image` draw a deck.gl `IconLayer` per sprite under their labels.
`icon-image` accepts expressions and legacy `{token}` names; `icon-size`, `icon-opacity`,
`icon-anchor` and `icon-offset` are applied, and SDF images take `icon-color`. An image that no
sprite contains is skipped with one warning per name, for at most 100 names, and a sprite that
fails to load is skipped with a warning. An `image` in a `format` expression of `text-field` comes
from the same sprites and draws in the text of the label.

`text-offset` (in ems of `text-size`) and `text-anchor` position labels relative to their point.

`symbol-height-offset` puts the text and the icon of a point at a height in meters above the ground,
or below it. They also collide there. With `symbol-height-anchor: absolute`, the height is from sea
level and not from the surface of the style's `terrain`. By default, a `MapView` shows only a little
below the ground: set its `minimumElevation` for symbols that are lower.

Approximations:

- Labels and icons are placed as in MapLibre: style layers from the top down, each symbol
  against those placed before it, by its text box (text along lines: circles along the label) and
  its icon box, each padded by `text-padding` / `icon-padding`. `*-allow-overlap` and `*-overlap`
  (`never`, `always`, `cooperative`), `*-ignore-placement` and `*-optional` follow MapLibre's
  rules. Placement runs when the view or the labels change: at most every
  `labelPlacementInterval` ms (300) while the view moves, and again when the view stays the same
  for 100 ms. It runs at once when the tiles of the labels change or other copies of the world
  show. Labels switch without MapLibre's fade. The `BasemapLayer`s of a deck place their labels
  together, as one style whose later layers are drawn on top, unless `separateLabelPlacement` is set.
- On a pitched map and on a globe, labels and icons far from the camera are drawn smaller, and
  those near it larger, by half of the perspective of the map, as in MapLibre. Their boxes and
  circles change with them, but the padding of text along lines does not. A symbol drawn smaller
  than 0.6 of its size is not placed: it draws only if it can overlap.
- In a `MapView` and a `GlobeView`, text that turns with its line is drawn glyph by glyph, as in
  MapLibre. In a projected view, it is drawn straight, turned to the line at its anchor. Text with
  `text-rotation-alignment: viewport` does not turn.
- `icon-text-fit` stretches icons over their labels, with the sprite's `stretchX`, `stretchY` and
  `content`. With `text-variable-anchor`, a fitted icon stays at the first anchor.

### Extrusions, dashes and fill outlines

`fill-extrusion` layers draw as extruded polygons (`GeoJsonLayer` with `extruded: true`).
`fill-extrusion-color`, `fill-extrusion-height` and `fill-extrusion-base` are evaluated per
feature; heights are in meters. The walls rise from the base, which is clamped to the height, so
a feature with a base draws as a block raised off the ground. `fill-extrusion-opacity` applies to
the whole layer or to each feature, and the alpha of `fill-extrusion-color` is ignored, as in
MapLibre. With an opacity below 1, only the closest surface draws: the walls and buildings behind a
building do not show through it. A feature with an opacity of 0 hides nothing.
`fill-extrusion-pattern` draws a sprite image on the roofs and the walls. The style's `light`,
`fill-extrusion-vertical-gradient` and `fill-extrusion-ambient-occlusion-wall-intensity` shade the
extrusions, or deck.gl lights with `extrusionLighting: 'deck'`. Extrusions with a pattern always keep
the style's `light`.

Extrusions are depth-tested against each other. The other layers draw in style order, as in MapLibre:
the buildings hide the layers before the `fill-extrusion` layer, and the layers after it draw over the
buildings. On a style's `terrain`, the buildings also hide the fills, lines and rasters after them,
but not the circles.

`fill-extrusion-rounded-corner-distance` replaces the corners of the buildings by arcs, and the
light goes smoothly around them, as in MapLibre. The arcs are only drawn: a picked building has the
corners of its source.

`fill-rounded-corner-distance` replaces the corners of a fill, of its holes and of its outline by
arcs, as in MapLibre.

`line-dasharray` dashes lines as MapLibre does. Lengths are in line widths at the integer zoom, so
the dashes scale with the map between integer zooms, and the pattern runs continuously along each
line in a tile. Zoom-dependent patterns are evaluated at integer zooms, as the style specification says. While
the zoom of the view changes, the dashes of two integer zooms mix.

`fill-outline-color` draws an outline of 1 device pixel around each polygon, multiplied by
`fill-opacity`. As in MapLibre, no outline is drawn when `fill-antialias` is `false`.

`fill-opacity` and `line-opacity` fade each feature, so features that overlap add up.
`fill-layer-opacity` and `line-layer-opacity` fade the layer as one image, as in MapLibre: the layer
draws into a texture as large as the view, which then draws on the map with the opacity. Each such
layer adds this pass to the frame, except where its opacity is 0 or 1.

`fill-layer-blend`, `line-layer-blend` and `raster-layer-blend` blend the layer with the map below it.
The modes `multiply`, `screen`, `plus-lighter`, `exclusion` and `hard-light` draw as in MapLibre, and the
other modes draw as `normal`. A layer with one of the five modes also draws into a texture first.

Approximations:

- Dash patterns have up to 32 dashes and share an atlas of 4,096 distinct patterns per loaded
  module. Longer patterns draw one dash and one gap per period with the same total dash and gap
  lengths. New patterns beyond the atlas limit draw as the pattern that is the most like them.

[maplibre-style-spec-js]: https://github.com/maplibre/maplibre-style-spec
