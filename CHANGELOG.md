<!--
Tangram
SPDX-License-Identifier: MIT
Copyright (c) 2013-2016 Brett Camper and Mapzen
-->

# Changelog

All notable changes to the Tangram layers packages are documented here.

## 10.0.0-alpha.4

- Align with deck.gl 10.0.0-alpha.4, luma.gl 10.0.4, math.gl 5.0.6 and
  loaders.gl 5.0.7. WebXR imports come from `@luma.gl/engine/webxr`.
- Draw more of the MapLibre style specification in `BasemapLayer`: the root
  `terrain`, `sky` and globe atmosphere, `state` and `global-state`
  expressions, `fill-extrusion-pattern`, `fill-sort-key`, `text-translate`
  and `icon-translate`, `text-rotation-alignment: map` at points,
  `circle-pitch-scale: viewport` and `circle-pitch-alignment` on a globe, and
  SDF icons with icon halos.
- Transition paint values that a style diff changes, over the style's
  `transition`. Cross-fade `fill-pattern` and `background-pattern` between
  zooms.
- Let basemap extrusions use deck.gl lights and shadows
  (`extrusionLighting: 'deck'`). The docs use `castShadows`, the deck.gl
  10.0.0-alpha.4 name of `_shadow`.
- Draw fill outlines as aliased lines in one draw, and join offset and gap
  lines on their own corners, as MapLibre GL JS does.
- Fix image sources with `transformRequest` and protocols, pattern atlases
  read from a CPU canvas, raster tiles across a zoom-range edge, and fill
  polygons with more than 500 rings (triangulate at most 500, as MapLibre GL
  JS does).
- Place glyphs along lines again only for labels that show, and keep tile
  sublayers across zoom 12.
- Accept loaders.gl patch releases in the peer and dependency ranges.

## 10.0.0-alpha.3

- Align with deck.gl 10.0.0-alpha.3, deck.gl-community 10.0.0-alpha.4,
  luma.gl 10.0.0, math.gl 5.0.5, and loaders.gl 5.0.3.
- Use the consolidated community geo-layers entry and current loaders.gl
  parser and tileset entry points.
- Preserve dashed-line rendering and verify projected raster, hillshade,
  and color-relief rendering against math.gl's wider UTM domain.

## 1.0.0-alpha.0

- Established the vis.gl-style workspace layout with renderer, layer, example,
  website, and development utility workspaces.
- Added the `@vis.gl/dev-tools`-based test, lint, coverage, and release command
  surface while retaining the renderer's dedicated Rollup build.
- Added package-entry smoke tests and a shared private test-utils workspace.
