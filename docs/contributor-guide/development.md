{/*
tangram-layers
SPDX-License-Identifier: MIT
Copyright (c) vis.gl contributors
 */}

# Development workflow

## Setup and commands

Use the Node version in `.nvmrc` and Yarn version in `package.json`. Install
once at the repository root:

```sh
corepack enable
yarn install --immutable
yarn playwright:install  # Chromium for browser/GPU tests
```

The shared Ocular toolchain provides orchestration, Vitest and Biome:

```sh
yarn build          # clean, build modules, then classic playground
yarn build:modules  # renderer, layer and artifact-contract checks
yarn typecheck      # strict TypeScript, no emitted files
yarn lint           # licenses, Biome and TypeScript/suppression scope
yarn lint:fix       # license fixes and safe Biome fixes
yarn test-node
yarn test-headless  # build modules/workers and run Chromium unit tests
yarn test-rendering # build modules and run WebGL 2 regressions
TANGRAM_TEST_DEVICE=webgpu yarn test-rendering:run
yarn website:build
git diff --check
```

After a build, `test-rendering:run` avoids rebuilding for GPU iteration.
`test-fast` runs lint and Node tests; `test` runs lint, Node and headless tests.
Always run `lint:fix` after edits and inspect its changes before committing.
Do not run different Vitest/Vite configurations concurrently in one checkout:
dependency re-optimization can reload test pages. Do not rebuild while
packaged-worker rendering tests run.

## Build and artifact contracts

Ocular/esbuild produce renderer ES modules and an embedded scene-worker Blob.
A small renderer adapter handles GLSL text, worker embedding, core isolation and
multi-output watching. The layer's main, projected and WebXR entries use
`ocular-bundle`; the renderer stays an external package boundary.

All `dist/` output is generated and ignored, including declarations, schemas
and worker sidecars. The private packages' `prepack` hooks rebuild it. There are
no classic-script `tangram.debug.js` or `tangram.min.js` outputs; standalone
browser examples import `tangram.debug.mjs`. Worker IIFEs are intentional
self-contained worker scripts, not application UMD bundles.

Build the renderer before the layer. Optional worker graphs must not require
prebuilt layer output or import deck.gl. Clean-checkout CI builds the website,
packs the renderer and checks all required artifacts without committed bundles.

## Website and examples

```sh
yarn website:start --host 127.0.0.1 --port 3000
# Or preview a production build:
yarn website:build
yarn workspace tangram-layers-website serve --host 127.0.0.1 --port 3000
```

Open `http://127.0.0.1:3000/tangram.gl/`. Asset assembly builds the packages and
classic playground and standalone applications, copies assets, and leaves Docusaurus in control of example
routes. Standalone `index.html` files are deliberately not copied over those
routes. Example canvases resize beside the sidebar; info cards can collapse
without discarding editor/control state, and fullscreen stays inside the example.

For standalone examples, run `yarn build`, then `yarn start`: the renderer watch
command serves the repository at `http://127.0.0.1:8000/` (override with `PORT`).
It watches renderer bundles only; rebuild layer or playground output after
changing those sources. The classic workspace also has
`yarn workspace @vis.gl/tangram-classic start`, which builds its prerequisites.

Deck, WebXR, projected and terrain examples import installed npm packages;
they need no import maps or esm.sh modules. Docusaurus lazy-loads their source
and shares dependency chunks. The legacy classic Leaflet scripts are unchanged.
`yarn build:examples` rebuilds the standalone Deck, WebXR and projected apps in
`examples/dist`; the terrain workspace builds its app and CPU decoder together.
These generated applications are not a separately maintained vendor bundle.
After editing an example, rebuild its application before using the static server.
Tile services and optional Thor webcam models/WASM still require network access.
Thor is not published on npm, so its example-only dependency is pinned to the
same Git revision previously loaded through esm.sh and bundled during the build.

The canonical public host is [vis.gl/tangram.gl](https://vis.gl/tangram.gl/).
This repository validates the website but does not deploy GitHub Pages.
Publication is managed separately; a merge here is not a Pages deployment.

### Playground and worker pitfalls

- Use the controlled community editor `value`; changing `defaultValue` or only
  a nested panel definition does not replace the visible document.
- Serialize scene loads, preserve the selected style's resource base, and cancel
  obsolete queued edits/source requests. Cancellation does not roll back an
  already-running scene load.
- Keep the Monaco editor and same-origin worker versions matched. The classic
  build bundles editor/JSON workers; browser test commands build them too.
  Never construct a Worker directly from a cross-origin CDN URL.
- Serve standalone pages and sidecars over HTTP(S), not `file://`. See
  [projected workers](../developer-guide/projected-basemaps.md#usage) for asset
  URLs and [attribution](../developer-guide/tile-providers.md) for credit UI.

## Types and behavior-preserving changes

TypeScript uses strict checking with bundler resolution. Suppressed lifecycle
files are tracked in `scripts/typescript-suppression-allowlist.json`; remove
entries as files become checked, never add suppressions to bypass errors.
Internal contracts are not automatically public API exports.

The main-thread `Tile` and ordinary deck-layer lifecycles are now checked.
Their internal contracts distinguish decoded features (including null geometry),
transferred worker batches, uploaded mesh owners, and pending/live renderer records.
Texture ownership and worker metadata are now checked separately, with typed
portable factories, DOM/raw uploads, sprite metadata and generic host context scopes.
The proxy pyramid also distinguishes traversal metadata from retained live tiles.
Shader programs and tile management now have checked resource, uniform,
worker-reply, upload, queue, proxy, and collision contracts. The scene, scene
worker, and base/point styles are also checked, including staged build buffers,
attached-text collision queues, and loading/teardown ownership. The suppression
allowlist is empty. Removing a directive means checking the complete module,
not replacing it with unchecked property bags or widening assertions; dynamic
authored values still require validation at their owning parser boundary.

Keep authored values `unknown` until normalized. Distinguish source data,
style/build identities, worker payloads and GPU descriptors. Use `declare`
for inherited/prototype class fields so annotations do not create shadowing
runtime properties. Local assertions must describe real normalization boundaries,
not bypass them. Preserve parsing order, lazy caches, units, packed byte offsets,
transfer ownership and cancellation semantics. Logic changes need separate
regression evidence. See `AGENTS.md` for repository-wide architecture and provenance rules.

## Tests and coverage

Use native Vitest APIs for new or substantially revised tests. Node tests use
`*.node.spec.*`; Chromium tests use `*.browser.spec.*`. Existing Chai/Sinon
helpers serve the inherited compatibility suite; do not add another runner.
Use small deterministic fixtures, not live CDNs or tile services.

CI collects Node and Chromium coverage blobs, merges them, and enforces separate
module gates before uploading to Coveralls and the `module-coverage` artifact.
No package can hide a regression in another. The committed gates are:

| Module | Statements | Branches | Functions | Lines |
| --- | ---: | ---: | ---: | ---: |
| Renderer | 78% | 69% | 82% | 78% |
| Layers | 92% | 90% | 95% | 94% |
| Basemap layers | 96% | 91% | 98% | 97% |
| Map utilities | 90% | 80% | 95% | 90% |

`@tangram.gl/map-utils` is an internal workspace, not a published runtime dependency.
Its canvas text entry leaves text in logical order for Tangram's browser rasterizer;
its explicit entry provides Arabic shaping and visual-order lines for Basemap Layers'
glyph renderer. Keep those entries independent so the renderer's canvas path does
not load the explicit bidi engine. Measurement, line wrapping, glyph storage, atlas
packing, and placement decisions remain with the frontends.

The `/screen-ray` entry shares viewport hit testing. Basemap Layers and
Tangram terrain/XR use math.gl's `unprojectScreenRay` for finite near-to-far
unprojection; callers still select the eye and supply the clip-to-content transform.

Basemap's GeoJSON tiler and fill triangulation, the renderer's scene worker, and
the example terrain decoder use `@math.gl/tasks`. The scene worker runs concurrent operations while
the Tangram broker still delivers mesh callbacks. Each terrain decoder slot
retains one task instance and replaces it after cancellation or invalid output.

The source of truth is `scripts/coverage-modules.mjs`. Coverage includes all
authored source, including experimental entries and unexecuted files; generated,
vendored, declaration and test files are outside the denominator.
`yarn test-coverage` is a **browser-only**, incomplete report. Do not use it
as the final merged percentage.

CI divides the browser tests between jobs (`--shard`) that need about the same
time. `test/test-shards.js` has a weight for each of the longest test files: its
estimated seconds. Add a file there if it needs more than a minute in the log of
a CI job.

Set `TANGRAM_COVERAGE_ENFORCE=1` only when merging Node and Chromium reports,
as in `.github/workflows/test.yml`. `yarn coverage:scope` audits a generated
merged report against the authored source inventory. Never lower a threshold
or exclude untested source to pass a check.

### Merge queue

The `Test` workflow runs on merge-group commits as well as pull requests and
pushes to `master`. Repository administrators manage the `master` merge queue
and its required checks in GitHub **Settings → Rules → Rulesets**.

## Rendering and interaction regressions

`test/rendering/*.render.spec.ts` uses packaged entries, real Chromium software
GPU devices and generated workers. Public network requests and unexpected
browser/GPU errors fail the lane; an unavailable selected backend fails rather
than silently falling back.

Fixtures cover Map/Globe/FirstPerson views, projected geometry, mono/stereo eyes,
animation, resize, source overzoom, mouse/trackpad/touch input and WebGL selection.
WebGPU feature selection remains explicitly unsupported. Pixel properties and
image differences avoid platform-specific golden images; they do not guarantee
every historical style's visual parity.

`test/rendering/paint/` runs the shared paint tests of `basemap-layers`
(`modules/basemap-layers/test/*-tests.ts`) on both backends. Give each module of
shared tests its own file there: CI divides the lane between three jobs by files.
The tests of one file draw with one `Deck`, because the software GPU needs
seconds to compile the shaders of a new one. An error of the GPU device also
fails a test. For example, WebGPU does not draw a layer with a pipeline that is
not valid, and the frame can look correct without this layer.

CI exposes separate **Rendering (webgl)** and **Rendering (webgpu)** checks.
Artifacts `rendering-webgl` / `rendering-webgpu` include PNGs, diagnostics and
JUnit results. Local `screenshots/rendering/` output must not be committed.
Generated-bundle rendering does not inflate authored-source coverage.

Run both backends for GPU, projection, visibility or interaction changes.
Software GPU tests, synthetic trackpad input and mocked XR frames do not replace
hardware browser, physical trackpad or headset validation. Report those checks
separately before a release.
