<!--
Tangram
SPDX-License-Identifier: MIT
Copyright (c) 2013-2016 Brett Camper and Mapzen
-->

# Changelog

All notable changes to the Tangram layers packages are documented here.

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
