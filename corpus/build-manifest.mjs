/*
 * Copyright (c) 2018-2027 GraphDefined GmbH <achim.friedland@graphdefined.com>
 * This file is part of Chargy Conformance Tests
 *
 * Licensed under the Affero GPL license, Version 3.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.gnu.org/licenses/agpl.html
 */

// Builds corpus/manifest.json: the list of test vectors every platform runs.
//
// Five sources:
//
//  1. "golden" vectors: every expect*VerificationReport*(...) call in the
//     ChargyCore.TS test suite. These carry the exact input files (some vectors
//     consist of several files, e.g. a payload plus a public key), the way the
//     input is handed over (text fixtures are trimmed by the TS test helper),
//     optional validation rules and the *.expected.txt golden report.
//
//  2. "fixture" vectors: every other fixture file on its own, handed over as raw
//     bytes. Most have no golden report; there the platforms are only compared
//     with each other.
//
//  3. Reference vectors have immutable IDs and independent expectations.
//     Preflight checks all IDs before adding any of them to the manifest.
//
//  4. "tampered" vectors: exported records edited afterwards. The signed data in
//     them still verifies, but no platform may call the session valid. See
//     corpus/build-tampered.mjs.
//
//  5. "keys" vectors: documents with separate public key files, and with keys that
//     cannot be used or signatures that cannot be checked. Each states the right answer. See corpus/build-keys.mjs.
//
//     node corpus/build-manifest.mjs

import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { preflight } from "./preflight.mjs";

const root         = fileURLToPath(new URL("..", import.meta.url));
const testsDir     = join(root, "libs", "ChargyCore.TS", "tests");
const fixturesDir  = join(testsDir, "fixtures");

const fixtureRoot  = "libs/ChargyCore.TS/tests/fixtures";

function walk(dir) {
    const files = [];
    for (const name of readdirSync(dir)) {
        const full = join(dir, name);
        if (statSync(full).isDirectory())
            files.push(...walk(full));
        else
            files.push(full);
    }
    return files;
}

const posix = path => path.split(sep).join("/");

// --- 1. Golden vectors from the TS test suite --------------------------------

const callPattern = /\b(expect(?:Archive|Binary|MultiArchive)?VerificationReport(?:WithPublicKey|WithValidationRules|Inline)?)\(([\s\S]*?)\);/g;
const stringPattern = /"([^"\\]*(?:\\.[^"\\]*)*)"|'([^'\\]*(?:\\.[^'\\]*)*)'/g;

const vectors = [];
const seenIds = new Set();

function addVector(vector) {
    let id = vector.id;
    for (let n = 2; seenIds.has(id); n++)
        id = `${vector.id}#${n}`;
    seenIds.add(id);
    vectors.push({ ...vector, id });
}

const goldenInputs = new Set();

for (const testFile of readdirSync(testsDir).filter(name => name.endsWith(".ts")).sort()) {

    if (testFile === "testHelper.ts")
        continue;

    const source = readFileSync(join(testsDir, testFile), "utf8");

    for (const match of source.matchAll(callPattern)) {

        const fn      = match[1];
        const strings = [...match[2].matchAll(stringPattern)].map(m => m[1] ?? m[2]);

        let inputs, expected, publicKey, validationRules, mode;

        switch (fn) {

            case "expectVerificationReport":
                [inputs, expected] = [[strings[0]], strings[1]];
                mode = "text";
                break;

            case "expectVerificationReportInline":
                [inputs] = [[strings[0]]];
                mode = "text";
                break;

            case "expectArchiveVerificationReport":
            case "expectBinaryVerificationReport":
                [inputs, expected] = [[strings[0]], strings[1]];
                mode = "binary";
                break;

            case "expectMultiArchiveVerificationReport":
                expected = strings[strings.length - 1];
                inputs   = strings.slice(0, -1);
                mode     = "binary";
                break;

            case "expectVerificationReportWithPublicKey":
                [inputs, publicKey, expected] = [[strings[0]], strings[1], strings[2]];
                inputs = [...inputs, publicKey];
                mode   = "binary";
                break;

            case "expectVerificationReportWithValidationRules":
                [inputs, expected, validationRules] = [[strings[0]], strings[1], strings[2]];
                mode = "text";
                break;

            default:
                continue;

        }

        if (!inputs?.length || inputs.some(input => input === undefined))
            continue;

        inputs.forEach(input => goldenInputs.add(input));

        addVector({
            id:       "golden:" + inputs.join("+") + (validationRules ? "@" + validationRules : ""),
            source:   `libs/ChargyCore.TS/tests/${testFile}`,
            kind:     "golden",
            // "text": the TS test helper reads the fixture as UTF-8 and trims it
            // before verifying it; "binary": the bytes go in exactly as stored.
            mode,
            files:    inputs.map(input => ({ name: input, path: `${fixtureRoot}/${input}` })),
            ...(validationRules ? { validationRules: `${fixtureRoot}/${validationRules}` } : {}),
            ...(expected        ? { expected:        `${fixtureRoot}/${expected}`        } : {}),
            tags:     tagsOf(inputs[0])
        });

    }

}

// --- 2. Every other fixture on its own -----------------------------------------

const skip = [
    /\.expected\.txt$/,
    /^validationRules\//,
    /^dataStructures\.ts$/,
    /\.keys\.json$/,
    /(^|\/)README(\.md)?$/i
];

for (const file of walk(fixturesDir).map(file => posix(relative(fixturesDir, file))).sort()) {

    if (skip.some(pattern => pattern.test(file)))
        continue;

    addVector({
        id:     "fixture:" + file,
        source: fixtureRoot,
        kind:   "fixture",
        mode:   "binary",
        files:  [{ name: file, path: `${fixtureRoot}/${file}` }],
        tags:   tagsOf(file)
    });

}

// --- 3. Vectors that exist only here ------------------------------------------

for (const { vector, path, descriptorSha256, oracleSha256 } of preflight(seenIds)) {
    addVector({ kind:"reference", id:vector.id, mode:"binary", profile:vector.profile,
                descriptor:path, descriptorSha256, oracleSha256, files:vector.files, tags:[vector.profile] });
}

// --- 4. Exported records edited afterwards --------------------------------------

for (const { id, path, valid } of JSON.parse(readFileSync(join(root, "corpus", "tampered", "index.json"), "utf8")))
    addVector({
        id,
        source: "corpus/build-tampered.mjs",
        kind:   "tampered",
        mode:   "binary",
        files:  [{ name: path.split("/").at(-1), path }],
        valid,
        tags:   [ "tampered" ]
    });

// --- 5. Separate and unusable public keys ------------------------------------------

for (const { id, files, sessions } of JSON.parse(readFileSync(join(root, "corpus", "keys", "index.json"), "utf8")))
    addVector({
        id,
        source: "corpus/build-keys.mjs",
        kind:   "keys",
        mode:   "binary",
        files,
        sessions,
        tags:   [ "keys" ]
    });

function tagsOf(fixture) {
    const tags = [ fixture.split("/")[0] ];
    if (fixture.startsWith("CTR-EV/"))
        tags.push("ctr-ev");
    return tags;
}

const manifest = {
    "$comment": "Generated by corpus/build-manifest.mjs - do not edit by hand.",
    generatedFrom: {
        fixtures: fixtureRoot
    },
    vectors
};

writeFileSync(join(root, "corpus", "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", "utf8");

console.log(`corpus/manifest.json: ${vectors.length} vectors ` +
            `(${vectors.filter(v => v.kind === "golden").length} golden, ` +
            `${vectors.filter(v => v.kind === "fixture").length} fixture, ` +
            `${vectors.filter(v => v.kind === "reference").length} reference, ` +
            `${vectors.filter(v => v.kind === "tampered").length} tampered, ` +
            `${vectors.filter(v => v.kind === "keys").length} keys)`);
