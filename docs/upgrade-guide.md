{/*
tangram-layers
SPDX-License-Identifier: MIT
Copyright (c) vis.gl contributors
 */}

# Upgrade guide

## Dependency compatibility

The development line uses deck.gl `10.0.0-alpha.3`, deck.gl-community
`10.0.0-alpha.4`, luma.gl `10.0.0`, math.gl `5.0.5` and loaders.gl `5.0.3`.
The packages and examples share the same math, device and loader runtimes;
the production YAML and MVT parser selection is unchanged.

Replace the retired `@deck.gl-community/geo-layers` dependency with
`@deck.gl-community/layers`, and import its shared tile APIs from
`@deck.gl-community/layers/geo-layers`. The consolidated package no longer needs
Tangram's old dependency resolutions or TerrainLoader import patch.
`@tangram.gl/basemap-layers` no longer depends on `@deck.gl-community/layers`. It
draws its tiles with deck.gl `_Tile2DLayer` and the loaders.gl `Tileset2D`.

Standalone examples now require the application build (`yarn build`), rather than
loading package sources with import maps. Website examples import the same installed
workspace runtimes through Docusaurus. Remove old import maps when adapting an example.

The `9.4-release` branch preserves the previous dependency stack. Published
deck.gl 9.4 depends on luma.gl 9.4; installing an independent luma.gl 10 device
alongside that older release is not a supported migration.

## From the legacy Tangram package

The old root package published the renderer as `tangram`. In this integration
line, the renderer and adapter are separate packages. Both are alpha releases on npm,
under the `beta` tag. To work from a clone, build it before importing them:

```sh
yarn install --immutable
yarn build
```

Use `@tangram.gl/tangram-renderer` when building a standalone Tangram scene. Use
`TangramLayer` from `@tangram.gl/tangram-layers` when the host application is a
deck.gl application. The adapter expects deck.gl to provide the luma.gl
`Device`, viewport, and render pass; it does not create a second WebGL context.

## Repository layout changes

| Legacy path | Current path |
| --- | --- |
| `src/` | `modules/tangram-renderer/src/` |
| `dist/` | `modules/tangram-renderer/dist/` |
| `test/` | `modules/tangram-renderer/test/` |
| `demos/` | `examples/` |
| deck bridge | `modules/tangram-layers/src/` |

Run `yarn install` once at the repository root. Workspace package builds are
then available through `yarn build`; use `yarn lint:fix` for the shared Biome
formatting and `yarn test` for lint, Node and Chromium checks.

`dist/` is generated and no longer tracked. Fresh checkouts must build before
using package entries, schemas or workers. Browser outputs are ES modules;
classic-script `tangram.debug.js` and `tangram.min.js` no longer exist. Replace
script-tag/global assumptions with ESM imports. The root ESM compatibility entry
still assigns `globalThis.Tangram`; the host-only core entry does not.

Leaflet integration has moved to `examples/classic/leaflet-layer.js`; it is not
a renderer export. The documentation host is now `https://vis.gl/tangram.gl/`,
and this repository no longer deploys GitHub Pages.
