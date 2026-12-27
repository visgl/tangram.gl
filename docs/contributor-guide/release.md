{/*
tangram-layers
SPDX-License-Identifier: MIT
Copyright (c) vis.gl contributors
 */}

# Release workflow

The three public packages are published from a version tag on `master`. No local
command publishes them.

See [npm publishing preparation](./npm-publishing.md) for the intended package
names, first-publish bootstrap, and trusted-publishing configuration.

## Before a release

1. Decide which packages may be published; do not remove `private` incidentally.
2. Update `CHANGELOG.md`, release notes and affected API documentation. Put
   deleted/deprecated behavior in the upgrade guide.
3. Run build, typecheck, lint, Node/Chromium tests, both GPU backends and the website
   build. Check generated exports, declarations, schemas and worker assets.
4. Inspect packed contents: `prepack` rebuilds `dist/` from source. Keep generated
   files out of Git.
5. Open a pull request that changes the version by hand in the three package
   manifests and in the install commands of the documentation. `master` accepts
   changes only through the merge queue, so a script cannot push the version to it.
6. After the merge, push the version tag as described in
   [npm publishing](./npm-publishing.md). The tag starts the publish workflow.
7. Verify the publish workflow and the packages in the npm registry.

## Branches and website

`9.4-release` preserves the earlier dependency stack; development targets `master`.
Backport compatible fixes deliberately, without upgrading the release branch as
an incidental step.

The canonical website is [vis.gl/tangram.gl](https://vis.gl/tangram.gl/).
This repository validates its build but does not deploy GitHub Pages. Publication
is managed by the canonical host; merging here does not trigger a Pages deployment.
