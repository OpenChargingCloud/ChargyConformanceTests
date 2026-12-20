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

// Black-box test of the real Chargy DesktopApp: starts the Electron application
// itself, headless, with its HTTP API (`--nogui --http=127.0.0.1:<port>`, see
// libs/ChargyDesktopApp/CLI-README.md) and sends every single-file vector to
// `QUERY /convert`. That endpoint answers with the very record the renderer
// verified - the same object the window would render - so it can be reduced to
// the canonical result and compared with all other platforms.
//
//     node runners/desktop/run-desktop-http.mjs [--filter <regex>]
//
// Needs the renderer bundle: `npx webpack -c webpack.config.cjs` in
// libs/ChargyDesktopApp (scripts/run-all.mjs does that).
//
// What this path cannot do, by design of the HTTP API: several files at once
// (vectors with a separate public key are skipped) and file names (the
// renderer calls every upload "http request", so only the Content-Type tells
// formats apart). Answers that are no record (a public key, an error) come back
// as HTTP 400 with a message only; they are reported as kind "rejected".

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { canonicalize, CANONICAL_VERSION } from "../common/canonical.mjs";
import { mimeTypeOf, prepareInput } from "../common/execute.mjs";

const root       = fileURLToPath(new URL("../..", import.meta.url));
const appDir     = join(root, "libs", "ChargyDesktopApp");

const { values } = parseArgs({
    options: {
        platform: { type: "string", default: "desktop-electron-http" },
        filter:   { type: "string" },
        out:      { type: "string" }
    }
});

if (!existsSync(join(appDir, "src", "build", "chargyApp-bundle.js"))) {
    console.error("libs/ChargyDesktopApp/src/build/chargyApp-bundle.js is missing - run `npx webpack -c webpack.config.cjs` in libs/ChargyDesktopApp first.");
    process.exit(2);
}

const electron  = createRequire(join(appDir, "package.json"))("electron");
const appPkg    = JSON.parse(readFileSync(join(appDir, "package.json"), "utf8"));
const corePkg   = JSON.parse(readFileSync(join(appDir, "node_modules", "@open-charging-cloud", "chargy-core", "package.json"), "utf8"));
// The type guards of the core this application ships, to classify its answers.
const core      = await import(pathToFileURL(join(appDir, "node_modules", "@open-charging-cloud", "chargy-core", "dist", "node", "index.js")).href);
const manifest  = JSON.parse(readFileSync(join(root, "corpus", "manifest.json"), "utf8"));
manifest.vectors = manifest.vectors.filter(v => v.kind !== "reference");
const filter    = values.filter ? new RegExp(values.filter) : null;

const port = await new Promise(done => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
        const { port } = probe.address();
        probe.close(() => done(port));
    });
});

const child = spawn(electron, [ appDir, "--nogui", `--http=127.0.0.1:${port}`, "--lang=en" ], {
    cwd:    appDir,
    env:    { ...process.env, ELECTRON_ENABLE_LOGGING: "0", LANG: "en_US.UTF-8" },
    stdio:  [ "ignore", "pipe", "pipe" ]
});

let log = "";
child.stdout.on("data", chunk => log += chunk);
child.stderr.on("data", chunk => log += chunk);

const base = `http://127.0.0.1:${port}`;

async function waitForServer() {
    for (let i = 0; i < 120; i++) {
        try {
            const response = await fetch(base + "/");
            if (response.ok)
                return;
        } catch { /* not yet */ }
        await new Promise(done => setTimeout(done, 500));
    }
    throw new Error("Chargy DesktopApp HTTP API did not come up within 60 s:\n" + log);
}

const results = [];

try {

    await waitForServer();

    for (const vector of manifest.vectors) {

        if (filter && !filter.test(vector.id))
            continue;

        if (vector.files.length !== 1 || vector.validationRules)
            continue;

        const file    = vector.files[0];
        const body    = prepareInput(vector, file, new Uint8Array(readFileSync(join(root, file.path))));
        const started = Date.now();
        let result;

        try {

            const response = await fetch(base + "/convert", {
                method:   "QUERY",
                headers:  { "Content-Type": mimeTypeOf(file.name), "Accept": "application/json", "Accept-Language": "en" },
                body
            });

            const json = await response.json().catch(() => null);

            result = response.status === 200
                         ? canonicalize(core, json)
                         : { kind: "rejected", httpStatus: response.status, message: json?.message ?? null };

        }
        catch (error) {
            result = { kind: "error", error: "runner: " + String(error?.message ?? error) };
        }

        results.push({ id: vector.id, ms: Date.now() - started, result });

    }

}
finally {
    child.kill();
}

const output = {
    canonicalVersion: CANONICAL_VERSION,
    platform:         values.platform,
    runtime:          `electron ${createRequire(join(appDir, "package.json"))("electron/package.json").version} (${appPkg.name} ${appPkg.version}, HTTP API)`,
    engine:           { name: corePkg.name, version: corePkg.version, path: "ChargyDesktopApp (application bundle)" },
    capabilities:     typeof core.verifySessionEVData === "function" ? [ "ctr-ev" ] : [],
    results
};

const outFile = resolve(root, values.out ?? join("results", `${values.platform}.json`));
mkdirSync(resolve(outFile, ".."), { recursive: true });
writeFileSync(outFile, JSON.stringify(output, null, 2) + "\n", "utf8");

console.log(`${values.platform}: ${results.length} vectors, ${results.filter(r => r.result.kind === "error").length} errors, ` +
            `${results.filter(r => r.result.kind === "rejected").length} rejected -> ${outFile}`);
process.exit(0);
