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

// Runs the corpus against the *browser* build of a ChargyCore.TS package inside
// a real browser engine (Playwright).
//
//     node runners/browser/run-browser.mjs --platform web-chromium \
//          --core libs/ChargyWebApp/node_modules/@open-charging-cloud/chargy-core --browser chromium
//
// This is where the applications actually verify: the WebApp in the user's
// browser, the DesktopApp in Electron's Chromium renderer, the MobileApp in the
// Android System WebView (Chromium) or WKWebView (WebKit) of Cordova. The core
// differs there from Node in exactly the places that matter for conformance -
// Web Crypto, TextDecoder, DOMParser, canvas-based QR decoding, pdf.js.
//
// The package's dist/browser/index.js is bundled with esbuild from where it is
// installed, so every dependency resolves to the version that application
// ships, then served from localhost and driven vector by vector.

import { createServer } from "node:http";
import { mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import * as esbuild from "esbuild";
import { chromium, webkit, firefox } from "playwright";

import { CANONICAL_VERSION } from "../common/canonical.mjs";

const root = fileURLToPath(new URL("../..", import.meta.url));

const { values } = parseArgs({
    options: {
        platform:  { type: "string" },
        core:      { type: "string" },
        browser:   { type: "string", default: "chromium" },
        reference: { type: "boolean", default: false },
        filter:    { type: "string" },
        out:       { type: "string" },
        headed:    { type: "boolean", default: false }
    }
});

if (!values.platform || !values.core) {
    console.error("usage: run-browser.mjs --platform <name> --core <package dir> [--browser chromium|webkit|firefox] [--filter <regex>]");
    process.exit(64);
}

const engines  = { chromium, webkit, firefox };
const coreDir  = resolve(root, values.core);
const pkg      = JSON.parse(readFileSync(join(coreDir, "package.json"), "utf8"));
const i18n     = JSON.parse(readFileSync(join(coreDir, "i18n.json"), "utf8"));
const manifest = JSON.parse(readFileSync(join(root, "corpus", "manifest.json"), "utf8"));
const filter   = values.filter ? new RegExp(values.filter) : null;

// --- 1. Bundle ----------------------------------------------------------------

const buildDir = join(root, "node_modules", ".cache", "browser-runner", values.platform);
rmSync(buildDir, { recursive: true, force: true });
mkdirSync(buildDir, { recursive: true });

const posix = path => path.replace(/\\/g, "/");

const entry = `
import * as core from ${JSON.stringify(posix(join(coreDir, "dist", "browser", "index.js")))};
${values.reference ? 'import * as cose from '+JSON.stringify(posix(join(coreDir,"node_modules/@vanaheimr/cose/dist/index.js")))+';' : ''}
import { executeVector } from ${JSON.stringify(posix(join(root, "runners", "common", "execute.mjs")))};

function fromBase64(text) {
    const binary = atob(text);
    const bytes  = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++)
        bytes[i] = binary.charCodeAt(i);
    return bytes;
}

window.__chargyCapabilities = typeof core.verifySessionEVData === "function" ? [ "ctr-ev" ] : [];

window.__chargyRun = (i18n, vector, files, validationRules) =>
    executeVector(${values.reference ? '{...core,cose}' : 'core'}, i18n, vector,
                  files.map(file => ({ name: file.name, data: fromBase64(file.base64) })),
                  validationRules);

window.__chargyReady = true;
`;

// All three applications bundle the core with webpack and give it what a
// browser lacks the same way (webpack.config.cjs in each repository):
// `Buffer` as a global via ProvidePlugin(['buffer', 'Buffer']), and
// buffer / node:buffer resolved to the "buffer" package. Without that, bzip2
// archives and some QR paths fail in a way no user ever sees - so the bundle
// here gets the very same, resolved from the application's own node_modules.
const nodeModulesDir = coreDir.includes(`${"node_modules"}`)
                           ? coreDir.slice(0, coreDir.lastIndexOf("node_modules") + "node_modules".length)
                           : join(coreDir, "node_modules");

const bufferShim = join(buildDir, "buffer-shim.js");
writeFileSync(bufferShim, `export { Buffer } from ${JSON.stringify(posix(join(nodeModulesDir, "buffer", "index.js")))};\n`, "utf8");

await esbuild.build({
    stdin:        { contents: entry, resolveDir: root, loader: "js", sourcefile: "conformance-entry.js" },
    inject:       [ bufferShim ],
    alias:        { "node:buffer": posix(join(nodeModulesDir, "buffer", "index.js")),
                    "buffer":      posix(join(nodeModulesDir, "buffer", "index.js")) },
    bundle:       true,
    splitting:    true,
    format:       "esm",
    platform:     "browser",
    target:       "es2022",
    outdir:       buildDir,
    entryNames:   "runner",
    logLevel:     "error",
    // pdf.js and friends test for Node built-ins they never use in a browser.
    external:     [ "node:*", "fs", "path", "url", "module", "worker_threads", "canvas", "@napi-rs/canvas" ],
    define:       { "process.env.NODE_ENV": '"production"' }
});

writeFileSync(join(buildDir, "index.html"),
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Chargy conformance</title></head>` +
    `<body><script type="module" src="./runner.js"></script></body></html>`, "utf8");

// --- 2. Serve ------------------------------------------------------------------

const mime = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".map": "application/json" };

const server = createServer((request, response) => {
    try {
        const path = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
        const file = resolve(buildDir, "." + (path === "/" ? "/index.html" : path));
        if (!file.startsWith(buildDir)) {
            response.writeHead(403).end();
            return;
        }
        response.writeHead(200, { "Content-Type": mime[extname(file)] ?? "application/octet-stream" });
        response.end(readFileSync(file));
    } catch {
        response.writeHead(404).end();
    }
});

await new Promise(done => server.listen(0, "127.0.0.1", done));
const origin = `http://127.0.0.1:${server.address().port}`;

// --- 3. Drive ------------------------------------------------------------------

const browser = await engines[values.browser].launch({ headless: !values.headed });
const context = await browser.newContext({ locale: "en-US", timezoneId: "UTC" });

// Nothing leaves this machine: a verifier that phones home would make the
// result depend on the network, and the corpus contains live links.
// blob: and data: URLs never leave the page (WebKit routes them too: the core
// rasterises SVG QR codes through a blob: URL).
await context.route("**/*", route => {
    const url = route.request().url();
    return url.startsWith(origin) || url.startsWith("blob:") || url.startsWith("data:") ? route.continue() : route.abort();
});

const page = await context.newPage();
const pageErrors = [];
page.on("pageerror", error => pageErrors.push(String(error)));
if (process.env.CHARGY_RUNNER_CONSOLE)
    page.on("console", message => console.error(`[${values.browser}] ${message.type()}: ${message.text()}`));

await page.goto(origin + "/");
await page.waitForFunction(() => window.__chargyReady === true, null, { timeout: 60_000 });

const userAgent    = await page.evaluate(() => navigator.userAgent);
const capabilities = await page.evaluate(() => window.__chargyCapabilities);
const results      = [];

for (const entry of manifest.vectors) {
    if ((entry.kind === "reference") !== values.reference) continue;
    const vector = values.reference ? JSON.parse(readFileSync(join(root,entry.descriptor),"utf8")) : entry;
    const capability = ["report-firefox","report-webkit"].includes(values.platform) ? "report-chromium" : values.platform;
    if (values.reference && !vector.required.includes(capability)) continue;

    if (filter && !filter.test(vector.id))
        continue;

    const files = vector.files.map(file => ({
                      name:    file.name,
                      base64:  readFileSync(join(root, file.path)).toString("base64")
                  }));

    const validationRules = values.reference ? vector.policy : vector.validationRules
                                ? JSON.parse(readFileSync(join(root, vector.validationRules), "utf8"))
                                : null;

    try {
        results.push(await page.evaluate(
            ([i18n, vector, files, validationRules]) => window.__chargyRun(i18n, vector, files, validationRules ?? undefined),
            [i18n, vector, files, validationRules]
        ));
    }
    catch (error) {
        results.push({ id: vector.id, ms: 0, result: { kind: "error", error: "runner: " + String(error?.message ?? error).split("\n")[0] } });
    }

}

await browser.close();
server.close();

const output = {
    canonicalVersion: CANONICAL_VERSION,
    platform:         values.platform,
    runtime:          `${values.browser} ${browser.version()}`,
    userAgent,
    engine:           { name: pkg.name, version: pkg.version, path: values.core },
    capabilities,
    pageErrors,
    results
};

const outFile = resolve(root, values.out ?? join("results", `${values.platform}.json`));
mkdirSync(resolve(outFile, ".."), { recursive: true });
writeFileSync(outFile, JSON.stringify(output, null, 2) + "\n", "utf8");

console.log(`${values.platform}: ${results.length} vectors, ${results.filter(r => r.result.kind === "error").length} errors, ${pageErrors.length} page errors -> ${outFile}`);
