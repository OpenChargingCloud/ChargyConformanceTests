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

// Compares the canonical results of all platforms.
//
//     node compare/compare.mjs [--reference ts-core] [--results results]
//
// Five questions per test vector:
//
//  1. Golden:      does each platform reproduce the *.expected.txt report
//                  that ChargyCore.TS and ChargyCore.NET both maintain?
//  2. Conformance: does each platform produce exactly the canonical result
//                  of the reference platform (ChargyCore.TS master in Node)?
//  3. Skew:        a vector that needs a capability a platform's engine does
//                  not have (e.g. CTR-EV in the released chargy-core 0.19.2)
//                  is reported as "n/a", not as a failure - that is a release
//                  question, not a conformance one.
//
//  4. Tampering:   a "tampered" vector is an exported record that was edited
//                  afterwards. No platform may call it valid, the reference
//                  included; its unedited export must stay valid.
//
//  5. Keys:        a "keys" vector states the status and the error codes of
//                  every session. All platforms have to give them, the
//                  reference included.
//
// Differences listed in compare/known-deviations.json are reported, but do not
// fail the run. Everything else does: the exit code is 1 as soon as one
// unexpected difference exists.
//
// Writes results/conformance-report.md and results/conformance-report.json.

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { formatReport } from "./report.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));

const { values } = parseArgs({
    options: {
        reference: { type: "string", default: "ts-core" },
        results:   { type: "string", default: "results" },
        verbose:   { type: "boolean", default: false }
    }
});

const resultsDir  = resolve(root, values.results);
const manifest    = JSON.parse(readFileSync(join(root, "corpus", "manifest.json"), "utf8"));
manifest.vectors = manifest.vectors.filter(v => v.kind !== "reference");
const deviations  = existsSync(join(root, "compare", "known-deviations.json"))
                        ? JSON.parse(readFileSync(join(root, "compare", "known-deviations.json"), "utf8")).deviations
                        : [];

const platforms   = readdirSync(resultsDir)
                        .filter(name => name.endsWith(".json") && !name.startsWith("conformance-report"))
                        .map(name => JSON.parse(readFileSync(join(resultsDir, name), "utf8")))
                        .filter(output => Array.isArray(output.results))
                        .sort((a, b) => a.platform === values.reference ? -1 : b.platform === values.reference ? 1 : a.platform.localeCompare(b.platform));

const reference   = platforms.find(platform => platform.platform === values.reference);

if (!reference) {
    console.error(`No results for the reference platform '${values.reference}' in ${resultsDir}.`);
    process.exit(2);
}

// Which capability a vector needs - see corpus/build-manifest.mjs tags.
const requiredCapabilities = vector => vector.tags?.includes("ctr-ev") ? ["ctr-ev"] : [];

// --- Deep comparison into a list of differing JSON paths ----------------------

function diff(expected, actual, path = "", out = []) {

    if (out.length >= 50)
        return out;

    if (expected === actual)
        return out;

    if (typeof expected !== "object" || typeof actual !== "object" || expected === null || actual === null) {
        out.push({ path: path || "/", expected, actual });
        return out;
    }

    if (Array.isArray(expected) !== Array.isArray(actual)) {
        out.push({ path: path || "/", expected, actual });
        return out;
    }

    if (Array.isArray(expected)) {
        if (expected.length !== actual.length)
            out.push({ path: `${path}/length`, expected: expected.length, actual: actual.length });
        for (let i = 0; i < Math.min(expected.length, actual.length); i++)
            diff(expected[i], actual[i], `${path}/${i}`, out);
        return out;
    }

    for (const key of new Set([...Object.keys(expected), ...Object.keys(actual)]))
        diff(expected[key], actual[key], `${path}/${key}`, out);

    return out;

}

// A deviation matches by platform, vector id and JSON path; optionally also by
// what the reference said (referenceResult, matched against its JSON) - one
// cause behind many vectors is described once that way.
function knownDeviation(platform, vectorId, path) {
    const referenceJSON = JSON.stringify(referenceById.get(vectorId) ?? null);
    return deviations.find(deviation =>
        new RegExp(deviation.platform).test(platform) &&
        new RegExp(deviation.vector ?? ".*").test(vectorId) &&
        new RegExp(deviation.path   ?? ".*").test(path) &&
        new RegExp(deviation.referenceResult ?? ".*").test(referenceJSON));
}

// --- Golden reports ------------------------------------------------------------

function goldenCheck(vector, result) {

    if (!vector.expected)
        return null;

    const expected = readFileSync(join(root, vector.expected), "utf8").trim().replace(/\r\n/g, "\n");
    const actual   = formatReport(result).trim();

    if (expected === actual)
        return { ok: true };

    const expectedLines = expected.split("\n");
    const actualLines   = actual.split("\n");
    const lines         = [];

    for (let i = 0; i < Math.max(expectedLines.length, actualLines.length) && lines.length < 10; i++)
        if (expectedLines[i] !== actualLines[i])
            lines.push({ line: i + 1, expected: expectedLines[i] ?? null, actual: actualLines[i] ?? null });

    return { ok: false, lines };

}

// --- Tampered records ------------------------------------------------------------

// null when the verdict is right, else the wrong one.
function tamperingCheck(vector, result) {

    if (vector.kind !== "tampered")
        return null;

    const sessions = result.sessions ?? [];
    const valid    = sessions.length > 0 && sessions.every(session => session.status === "ValidSignature");
    const claimed  = sessions.some (session => session.status === "ValidSignature");

    return (vector.valid ? valid : !claimed)
               ? null
               : { path: "/tampering", expected: vector.valid ? "valid" : "not valid", actual: sessions.map(session => session.status).join(", ") || result.kind };

}

// --- Separate and unusable public keys ----------------------------------------------

// The order of the sessions does not matter, nor where a format puts its codes.
function keysCheck(vector, result) {

    if (vector.kind !== "keys")
        return null;

    const answer   = session => [ session.status, ...new Set([ ...session.errors ?? [],
                                  ...session.measurements.flatMap(measurement => measurement.values.flatMap(value => value.errors)) ].sort()) ].join(" ");
    const expected = [ ...vector.sessions ].sort().join(", ");
    const actual   = (result.sessions ?? []).map(answer).sort().join(", ");

    return expected === actual
               ? null
               : { path: "/keys", expected: expected || "no session", actual: actual || result.kind };

}

const checks = { tampered: [ "tampering", tamperingCheck ], keys: [ "keys", keysCheck ] };

// --- Run -----------------------------------------------------------------------

const referenceById = new Map(reference.results.map(entry => [entry.id, entry.result]));
const summary       = [];
const details       = [];

for (const platform of platforms) {

    const byId  = new Map(platform.results.map(entry => [entry.id, entry.result]));
    const stats = { platform: platform.platform, engine: platform.engine, runtime: platform.runtime,
                    capabilities: platform.capabilities ?? [],
                    match: 0, known: 0, differs: 0, missing: 0, skipped: 0, notApplicable: 0,
                    goldenPass: 0, goldenFail: 0, goldenKnown: 0,
                    tamperingPass: 0, tamperingFail: 0, tamperingKnown: 0,
                    keysPass: 0, keysFail: 0, keysKnown: 0 };

    for (const vector of manifest.vectors) {

        const result = byId.get(vector.id);

        if (result === undefined) {
            stats.skipped++;
            continue;
        }

        const missing = requiredCapabilities(vector).filter(capability => !stats.capabilities.includes(capability));
        if (missing.length > 0) {
            stats.notApplicable++;
            continue;
        }

        // 1. Golden
        const golden = goldenCheck(vector, result);
        if (golden !== null) {
            if (golden.ok)
                stats.goldenPass++;
            else if (knownDeviation(platform.platform, vector.id, "golden")) {
                stats.goldenKnown++;
                details.push({ platform: platform.platform, vector: vector.id, type: "golden", known: true, lines: golden.lines });
            }
            else {
                stats.goldenFail++;
                details.push({ platform: platform.platform, vector: vector.id, type: "golden", known: false, lines: golden.lines });
            }
        }

        // 4. Tampering and 5. keys
        if (checks[vector.kind]) {
            const [type, check] = checks[vector.kind];
            const wrong         = check(vector, result);
            if (wrong === null)
                stats[`${type}Pass`]++;
            else {
                const known = knownDeviation(platform.platform, vector.id, wrong.path);
                stats[type + (known ? "Known" : "Fail")]++;
                details.push({ platform: platform.platform, vector: vector.id, type, known: known !== undefined,
                               ...(known ? { reason: known.reason } : {}), differences: [ wrong ] });
            }
        }

        // 2. Conformance with the reference
        if (platform === reference)
            continue;

        const expected = referenceById.get(vector.id);

        if (expected === undefined) {
            stats.missing++;
            continue;
        }

        const differences = diff(expected, result);

        if (differences.length === 0) {
            stats.match++;
            continue;
        }

        const unexplained = differences.filter(d => !knownDeviation(platform.platform, vector.id, d.path));

        if (unexplained.length === 0) {
            stats.known++;
            details.push({ platform: platform.platform, vector: vector.id, type: "conformance", known: true,
                           reason: knownDeviation(platform.platform, vector.id, differences[0].path).reason, differences });
        }
        else {
            stats.differs++;
            details.push({ platform: platform.platform, vector: vector.id, type: "conformance", known: false, differences: unexplained });
        }

    }

    summary.push(stats);

}

// --- Output --------------------------------------------------------------------

const failed = summary.some(stats => stats.differs > 0 || stats.goldenFail > 0 || stats.tamperingFail > 0 || stats.keysFail > 0);

const md = [];
md.push("# Chargy conformance report");
md.push("");
md.push(`Reference: **${reference.platform}** (${reference.engine?.name ?? ""} ${reference.engine?.version ?? ""}, ${reference.runtime ?? ""})  `);
md.push(`Vectors: ${manifest.vectors.length} (${manifest.vectors.filter(v => v.expected).length} with golden report)  `);
md.push(`Verdict: **${failed ? "FAILED" : "PASSED"}**`);
md.push("");
md.push("| Platform | Engine | Runtime | = reference | known deviation | **differs** | n/a (capability) | golden ✓ | golden known | **golden ✗** | tampering ✓ | tampering known | **tampering ✗** | keys ✓ | keys known | **keys ✗** |");
md.push("|---|---|---|" + "---:|".repeat(13));
for (const s of summary)
    md.push(`| ${s.platform} | ${s.engine?.name ?? ""} ${s.engine?.version ?? ""} | ${s.runtime ?? ""} | ` +
            `${s.platform === reference.platform ? "(reference)" : s.match} | ${s.known} | ${s.differs} | ${s.notApplicable} | ` +
            `${s.goldenPass} | ${s.goldenKnown} | ${s.goldenFail} | ${s.tamperingPass} | ${s.tamperingKnown} | ${s.tamperingFail} | ` +
            `${s.keysPass} | ${s.keysKnown} | ${s.keysFail} |`);
md.push("");

const unexpected = details.filter(d => !d.known);
const known      = details.filter(d =>  d.known);

const describe = d => {
    if (d.type === "golden")
        return d.lines.map(l => `    line ${l.line}: expected ${JSON.stringify(l.expected)}\n             actual   ${JSON.stringify(l.actual)}`).join("\n");
    return d.differences.slice(0, 12).map(x => `    ${x.path}: reference ${JSON.stringify(x.expected)} / platform ${JSON.stringify(x.actual)}`).join("\n");
};

if (unexpected.length > 0) {
    md.push("## Unexpected differences");
    md.push("");
    for (const d of unexpected) {
        md.push(`### ${d.platform} · ${d.type} · \`${d.vector}\``);
        md.push("```");
        md.push(describe(d));
        md.push("```");
    }
    md.push("");
}

if (known.length > 0) {
    md.push("## Known deviations");
    md.push("");
    for (const d of known)
        md.push(`- ${d.platform} · ${d.type} · \`${d.vector}\`${d.reason ? " — " + d.reason : ""}`);
    md.push("");
}

writeFileSync(join(resultsDir, "conformance-report.md"), md.join("\n") + "\n", "utf8");
writeFileSync(join(resultsDir, "conformance-report.json"),
              JSON.stringify({ reference: reference.platform, failed, summary, details }, null, 2) + "\n", "utf8");

// Console
for (const s of summary)
    console.log(`${s.platform.padEnd(22)} ${(s.engine?.version ?? "").padEnd(10)} ` +
                (s.platform === reference.platform ? "reference".padEnd(32)
                    : `match ${String(s.match).padStart(3)}  known ${String(s.known).padStart(3)}  DIFFERS ${String(s.differs).padStart(3)}  `) +
                `n/a ${String(s.notApplicable).padStart(3)}  golden ${s.goldenPass}/${s.goldenPass + s.goldenFail + s.goldenKnown}` +
                (s.goldenFail ? `  GOLDEN-FAIL ${s.goldenFail}` : ""));

if (values.verbose)
    for (const d of unexpected)
        console.log(`\n${d.platform} ${d.type} ${d.vector}\n${describe(d)}`);

console.log(`\n${failed ? "FAILED" : "PASSED"} - see ${join(values.results, "conformance-report.md")}`);
process.exit(failed ? 1 : 0);
