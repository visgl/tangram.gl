{/*
tangram-layers
SPDX-License-Identifier: MIT
Copyright (c) vis.gl contributors
 */}

# npm publishing preparation

The intended public packages are `@tangram.gl/tangram-renderer`,
`@tangram.gl/tangram-layers`, and `@tangram.gl/basemap-layers`. Their initial
version was `0.0.0`. Merging a release preparation does not publish anything.

Before each release, review each package's `yarn pack` output and run the
package-consumer checks.
The `@tangram.gl/tangram-renderer` and `@tangram.gl/tangram-layers` package
entries can be imported in Node and SSR without browser globals. Rendering
still requires a supported browser and GPU; test the packed artifacts in
consumer environments before release.
The three package manifests must be public. Example and development workspaces
must remain private.

Configure each package's trusted publisher to use GitHub owner `visgl`,
repository `tangram.gl`, workflow filename `publish.yml`, and environment `npm`,
with the publish permission enabled. Configure appropriate reviewers or other
protection for the GitHub `npm` environment.

For subsequent versions, follow the vis.gl
[publish checklist](https://github.com/visgl/tsc/blob/master/developer-process/publish-checklist.md):

1. Merge one commit to `master` that updates `CHANGELOG.md`, all three
   manifests and the lockfile together. Name the pull request with the version,
   for example `v10.0.0-alpha.4`.
2. Verify CI and the packed artifacts on that commit.
3. Push the tag `v<version>` on that commit, for example
   `git tag v10.0.0-alpha.4 <commit> && git push origin v10.0.0-alpha.4`.
4. The tag starts **Publish npm packages**. The workflow checks that the tag is on
   `master` and that the tag matches the manifest versions. It publishes the three
   packages and posts a GitHub release with the `CHANGELOG.md` section of the
   version. A prerelease version gets a GitHub prerelease.

To publish again, for example after a repair of the workflow, dispatch
**Publish npm packages** by hand on `master`, with the exact version and the
confirmation `publish`. A manual run posts no GitHub release.

The workflow uses npm's OIDC trusted publishing, not a long-lived npm token.
Set `publishConfig.tag: "beta"` in all three manifests for prereleases to leave
`latest` unchanged. For stable releases, remove the tag or set it to `latest`.
The preflight and packed-artifact checks enforce this before publishing.
Publishing is not atomic: if a later package fails, inspect which versions were
published before retrying the remaining packages. npm does not allow
republishing a version. Use `yarn workspace <package-name> pack --out
<absolute-tarball-path>` to inspect a package with resolved workspace ranges.

See [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/) for
the current npm-side setup and authentication requirements.
