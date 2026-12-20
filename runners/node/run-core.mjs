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

// Runs the corpus against a ChargyCore.TS package in Node.js.
//
//     node runners/node/run-core.mjs --platform ts-core --core libs/ChargyCore.TS
//     node runners/node/run-core.mjs --platform desktop-node \
//          --core libs/ChargyDesktopApp/node_modules/@open-charging-cloud/chargy-core
//
// --core is a package directory (the one holding package.json). Its Node build
// (dist/node/index.js) is imported directly, so its dependencies resolve from
// wherever that package is installed - exactly the versions that application
// ships with.

import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { createRequire } from "node:module";

import { executeVector } from "../common/execute.mjs";
import { CANONICAL_VERSION } from "../common/canonical.mjs";

const root = fileURLToPath(new URL("../..", import.meta.url));

// @oozcitak/dom - the DOMParser the ChargyCore.TS test suite uses - is published
// as extension-less ESM that only a bundler (there: vitest) can load. esbuild
// turns it into one CommonJS file once, which Node then simply requires.
async function loadDOMParser() {
    const bundle = join(root, "node_modules", ".cache", "oozcitak-dom.cjs");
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

const DOMParser = await loadDOMParser();

const { values } = parseArgs({
    options: {
        platform: { type: "string" },
        core:     { type: "string" },
        reference: { type: "boolean", default: false },
        filter:   { type: "string" },
        out:      { type: "string" }
    }
});

if (!values.platform || !values.core) {
    console.error("usage: run-core.mjs --platform <name> --core <package dir> [--filter <regex>] [--out <file>]");
    process.exit(64);
}

// The Node build of ChargyCore.TS expects what a browser would provide: a
// DOMParser for XML containers and a navigator for the UI language. This is the
// same environment its own test suite sets up (tests/testHelper.ts).
globalThis.DOMParser ??= DOMParser;
globalThis.window    ??= { navigator: { language: "en-US" } };
globalThis.DOMMatrix ??= class DOMMatrix { toString() { return "matrix(1, 0, 0, 1, 0, 0)"; } };

const coreDir  = resolve(root, values.core);
const pkg      = JSON.parse(readFileSync(join(coreDir, "package.json"), "utf8"));
const core     = await import(pathToFileURL(join(coreDir, "dist", "node", "index.js")).href);
const adapter = values.reference
    ? { ...core, cose:await import(pathToFileURL(join(coreDir,"node_modules/@vanaheimr/cose/dist/index.js")).href) }
    : core;
const i18n     = JSON.parse(readFileSync(join(coreDir, "i18n.json"), "utf8"));
const manifest = JSON.parse(readFileSync(join(root, "corpus", "manifest.json"), "utf8"));
const filter   = values.filter ? new RegExp(values.filter) : null;

const results  = [];

// What this build of the core can do at all. The version number cannot say it:
// ChargyCore.TS master still calls itself 0.19.2 while already carrying the
// CTR-EV extensions the released 0.19.2 lacks.
function capabilitiesOf(core) {
    const capabilities = [];
    if (typeof core.verifySessionEVData === "function")
        capabilities.push("ctr-ev");
    return capabilities;
}

for (const entry of manifest.vectors) {
    if ((entry.kind === "reference") !== values.reference) continue;
    const vector = values.reference ? JSON.parse(readFileSync(join(root,entry.descriptor),"utf8")) : entry;
    if (values.reference && !vector.required.includes(values.platform)) continue;

    if (filter && !filter.test(vector.id))
        continue;

    const files = vector.files.map(file => ({
                      name: file.name,
                      data: new Uint8Array(readFileSync(join(root, file.path)))
                  }));

    const validationRules = values.reference ? vector.policy : vector.validationRules
                                ? JSON.parse(readFileSync(join(root, vector.validationRules), "utf8"))
                                : undefined;

    results.push(await executeVector(adapter, i18n, vector, files, validationRules));

}

const output = {
    canonicalVersion: CANONICAL_VERSION,
    platform:         values.platform,
    runtime:          `node ${process.version}`,
    engine:           { name: pkg.name, version: pkg.version, path: values.core },
    capabilities:     capabilitiesOf(core),
    results
};

const outFile = resolve(root, values.out ?? join("results", `${values.platform}.json`));
mkdirSync(resolve(outFile, ".."), { recursive: true });
writeFileSync(outFile, JSON.stringify(output, null, 2) + "\n", "utf8");

console.log(`${values.platform}: ${results.length} vectors, ${results.filter(r => r.result.kind === "error").length} errors -> ${outFile}`);

// Chargy keeps timers and pdf.js workers alive; the results are written.
process.exit(0);
