// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { expect, test } from "vitest";

const packageUrl = new URL("../package.json", import.meta.url);

/** The packages that the CommonJS bundles load with `require`. */
function getCommonJSExternals(): string[] {
    const { scripts } = JSON.parse(readFileSync(packageUrl, "utf8"));
    const commands = scripts["build:bundle"]
        .split("&&")
        .filter((command: string) => command.includes("--format=cjs"));
    return [
        ...new Set<string>(
            commands.flatMap((command: string) =>
                (command.match(/--externals=(\S+)/)?.[1] || "").split(","),
            ),
        ),
    ];
}

test("CommonJS bundles can require each external package", () => {
    const { resolve } = createRequire(packageUrl);
    const externals = getCommonJSExternals();
    expect(externals).not.toEqual([]);
    const failures = externals.filter((external) => {
        try {
            return !resolve(external);
        } catch {
            return true;
        }
    });
    expect(failures).toEqual([]);
});
