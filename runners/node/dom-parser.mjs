/*
 * Copyright (c) 2018-2026 GraphDefined GmbH <achim.friedland@graphdefined.com>
 * This file is part of Chargy Conformance Tests
 *
 * Licensed under the Affero GPL license, Version 3.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.gnu.org/licenses/agpl.html
 */

import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));

// @oozcitak/dom - the DOMParser the ChargyCore.TS test suite uses - is published
// as extension-less ESM that only a bundler (there: vitest) can load. esbuild
// turns it into one CommonJS file once, which Node then simply requires.
export async function loadDOMParser() {
    // npm keeps the cache when it updates the package, so the file names its version.
    const { version } = JSON.parse(readFileSync(join(root, "node_modules", "@oozcitak", "dom", "package.json"), "utf8"));
    const bundle = join(root, "node_modules", ".cache", `oozcitak-dom-${version}.cjs`);
    if (!existsSync(bundle)) {
        const esbuild = await import("esbuild");
        await esbuild.build({
            stdin:       { contents: 'module.exports = require("@oozcitak/dom");', resolveDir: root },
            bundle:      true,
            platform:    "node",
            format:      "cjs",
            outfile:     bundle,
            logLevel:    "silent"
        });
    }
    return createRequire(import.meta.url)(bundle).DOMParser;
}
