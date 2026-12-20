import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { validator } from "../corpus/preflight.mjs";
import { first } from "./reference.mjs";

const validate = validator("result");
function load(path, os) {
    const report = JSON.parse(readFileSync(path, "utf8"));
    validate(report);
    assert.equal(report.scope, "differential");
    assert.equal(report.runtimes.os, os);
    const rows = {};
    for (const { id, platform, ...row } of report.rows) {
        const key = id + "@" + platform;
        assert(!Object.hasOwn(rows, key), "duplicate comparison " + key);
        rows[key] = row;
    }
    return { commits: report.commits, inputs: report.inputs, rows };
}

const windows = load(process.argv[2], "win32");
const linux = load(process.argv[3], "linux");
const difference = first(windows, linux);
if (difference) {
    console.error("First Windows / Linux difference", difference);
    process.exitCode = 1;
} else {
    console.log("Matching inputs, revisions and", Object.keys(linux.rows).length, "comparison rows");
}
if (
    Object.values(linux.rows).some((r) => r.status === "fail") ||
    Object.values(windows.rows).some((r) => r.status === "fail")
) {
    console.error("Required verification failed on at least one OS");
    process.exitCode = 1;
}
