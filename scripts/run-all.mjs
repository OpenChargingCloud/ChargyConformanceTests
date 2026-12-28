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

// Runs everything: corpus, every platform, comparison.
//
//     node scripts/run-all.mjs              all platforms
//     node scripts/run-all.mjs --quick      Node + Chromium + .NET + Rust only (no WebKit/Firefox, no Electron)
//     node scripts/run-all.mjs --only dotnet,ts-core
//     node scripts/run-all.mjs --setup      first install/build what the runners need
//
// Exit code: that of compare/compare.mjs (0 = all platforms conform).

import { spawnSync } from "node:child_process";
import { rmSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const root = fileURLToPath(new URL("..", import.meta.url));

const { values } = parseArgs({
    options: {
        reference: { type:"boolean" },
        differential: { type:"boolean" },
        quick:  { type: "boolean", default: false },
        setup:  { type: "boolean", default: false },
        only:   { type: "string" },
        keep:   { type: "boolean", default: false }
    }
});

const npm  = process.platform === "win32" ? "npm.cmd" : "npm";
const npx  = process.platform === "win32" ? "npx.cmd" : "npx";
const core = app => `libs/${app}/node_modules/@open-charging-cloud/chargy-core`;

function run(command, args, cwd = root) {
    console.log(`\n> ${command} ${args.join(" ")}${cwd !== root ? `   (in ${cwd})` : ""}`);
    // npm and npx are .cmd scripts on Windows and need a shell; node itself must not
    // get one, as its path usually contains a space ("C:Program Files").
    const result = spawnSync(command, args, { cwd, stdio: "inherit", shell: command.endsWith(".cmd") });
    if (result.status !== 0)
        throw new Error(`${command} ${args.join(" ")} failed with exit code ${result.status}`);
}

if([values.reference,values.differential,values.quick,values.only].filter(Boolean).length>1)
    throw Error("Choose one run mode");
if(values.reference || values.differential) {
    run(process.execPath,["corpus/build-manifest.mjs"]);
    run(process.execPath,["--test","compare/reference.test.mjs"]);
    const suite=spawnSync(process.execPath,["scripts/reference.mjs",...(values.reference?["--isolated"]:[])],{cwd:root,stdio:"inherit"});
    process.exit(suite.status??2);
}

// --- Setup -----------------------------------------------------------------------

if (values.setup) {

    run(npm, [ "ci", "--no-audit", "--no-fund" ]);
    run(npx, [ "playwright", "install", "chromium", "webkit", "firefox" ]);

    // ChargyCore.TS: its dist/ is what the reference runs.
    run(npm, [ "ci", "--no-audit", "--no-fund" ], join(root, "libs", "ChargyCore.TS"));
    run(npm, [ "run", "build" ],                  join(root, "libs", "ChargyCore.TS"));

    // The applications: their node_modules hold the chargy-core they ship.
    for (const app of [ "ChargyWebApp", "ChargyDesktopApp", "ChargyMobileApp" ])
        run(npm, [ "ci", "--no-audit", "--no-fund" ], join(root, "libs", app));

    // The DesktopApp is also tested as a black box, which needs its renderer.
    run(npx, [ "webpack", "-c", "webpack.config.cjs" ], join(root, "libs", "ChargyDesktopApp"));

}

// --- Platforms -------------------------------------------------------------------

const platforms = [
    // reference: ChargyCore.TS master, Node.js
    { name: "ts-core",                  quick: true,  cmd: [ "runners/node/run-core.mjs",       "--platform", "ts-core",                 "--core", "libs/ChargyCore.TS" ] },
    // ChargyCore.TS master, browser build, in all three engines
    { name: "ts-core-chromium",         quick: true,  cmd: [ "runners/browser/run-browser.mjs", "--platform", "ts-core-chromium",        "--core", "libs/ChargyCore.TS",       "--browser", "chromium" ] },
    { name: "ts-core-firefox",          quick: false, cmd: [ "runners/browser/run-browser.mjs", "--platform", "ts-core-firefox",         "--core", "libs/ChargyCore.TS",       "--browser", "firefox"  ] },
    { name: "ts-core-webkit",           quick: false, cmd: [ "runners/browser/run-browser.mjs", "--platform", "ts-core-webkit",          "--core", "libs/ChargyCore.TS",       "--browser", "webkit"   ] },
    // what the applications ship, in the engines they run in
    { name: "web-chromium",             quick: true,  cmd: [ "runners/browser/run-browser.mjs", "--platform", "web-chromium",            "--core", core("ChargyWebApp"),       "--browser", "chromium" ] },
    { name: "web-firefox",              quick: false, cmd: [ "runners/browser/run-browser.mjs", "--platform", "web-firefox",             "--core", core("ChargyWebApp"),       "--browser", "firefox"  ] },
    { name: "web-webkit",               quick: false, cmd: [ "runners/browser/run-browser.mjs", "--platform", "web-webkit",              "--core", core("ChargyWebApp"),       "--browser", "webkit"   ] },
    { name: "desktop-chromium",         quick: true,  cmd: [ "runners/browser/run-browser.mjs", "--platform", "desktop-chromium",        "--core", core("ChargyDesktopApp"),   "--browser", "chromium" ] },
    { name: "mobile-android-chromium",  quick: true,  cmd: [ "runners/browser/run-browser.mjs", "--platform", "mobile-android-chromium", "--core", core("ChargyMobileApp"),    "--browser", "chromium" ] },
    { name: "mobile-ios-webkit",        quick: false, cmd: [ "runners/browser/run-browser.mjs", "--platform", "mobile-ios-webkit",       "--core", core("ChargyMobileApp"),    "--browser", "webkit"   ] },
    // the real DesktopApp, as a black box
    { name: "desktop-electron-http",    quick: false, cmd: [ "runners/desktop/run-desktop-http.mjs" ] },
    // ChargyCore.NET
    { name: "dotnet",                   quick: true,  cmd: [ "runners/dotnet/run-dotnet.mjs" ] },

    // ChargyCore.RS
    { name: "rust",                     quick: true,  cmd: [ "runners/rust/run-rust.mjs" ] }
];

const only = values.only?.split(",").map(name => name.trim());
if (only?.some(name => !platforms.some(p => p.name === name)))
    throw new Error("Unknown platform in --only " + values.only);

if (!values.keep) {
    for (const { name } of platforms)
        rmSync(join(root, "results", name+".json"), { force: true });
    mkdirSync(join(root, "results"), { recursive: true });
}

run(process.execPath, [ "corpus/build-manifest.mjs" ]);

const failures = [];

for (const platform of platforms) {

    if (only ? !only.includes(platform.name) && platform.name !== "ts-core" : values.quick && !platform.quick)
        continue;

    try {
        run(process.execPath, platform.cmd);
    }
    catch (error) {
        failures.push(platform.name);
        console.error(`!! ${platform.name}: ${error.message}`);
    }

}

const compare = spawnSync(process.execPath, [ "compare/compare.mjs" ], { cwd: root, stdio: "inherit" });

let referenceStatus=0;
if (!only && !values.quick) {
    try {
        run(process.execPath,["--test","compare/reference.test.mjs"]);
        referenceStatus=spawnSync(process.execPath,["scripts/reference.mjs","--all-engines"],{cwd:root,stdio:"inherit"}).status??2;
    } catch { failures.push("reference"); }
}
if (failures.length > 0)
    console.error(`\nRunners that did not finish: ${failures.join(", ")}`);

process.exit(failures.length > 0 ? 2 : Math.max(referenceStatus,compare.status??1));
