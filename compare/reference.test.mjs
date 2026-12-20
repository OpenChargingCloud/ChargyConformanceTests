import { test } from "node:test";
import assert from "node:assert/strict";
import { compare, first } from "./reference.mjs";
import { spawnSync } from "node:child_process";
import { preflight, inputs } from "../corpus/preflight.mjs";
import { resolvePointer } from "./evidence.mjs";
const platforms = ["ts-core", "dotnet", "openssl"];
const id = "negative";
const semantic = { statuses: ["InvalidSignature"], digests: ["abc"] };
const steps = { payloadSha256: "abc" };
const cases = [{ vector: { id, profile: "ocmf", required: platforms }, oracle: { semantic, steps } }];
function run(mutate) {
    const out = structuredClone(
        Object.fromEntries(
            platforms.map((name) => [
                name,
                { results: [{ id, actual: name === "openssl" ? { steps, semantic } : structuredClone(semantic) }] },
            ]),
        ),
    );
    mutate(out);
    return compare(cases, platforms, out).filter((x) => x.status === "fail");
}
test("a correct rejection passes", () => assert.equal(run(() => {}).length, 0));
test("both implementations accepted invalid data", () => {
    const failed = run((out) => {
        for (const name of ["ts-core", "dotnet"]) out[name].results[0].actual.statuses[0] = "ValidSignature";
    });
    assert.deepEqual(
        failed.map((x) => x.platform),
        ["ts-core", "dotnet"],
    );
});
test("same outcome but corrupted intermediate", () => {
    assert.equal(
        run((out) => (out.openssl.results[0].actual.steps.payloadSha256 = "bad"))[0].first.pointer,
        "/steps/payloadSha256",
    );
});
test("missing platform and missing case", () => {
    assert(run((out) => delete out.dotnet).length);
    assert(run((out) => (out.dotnet.results = [])).length);
    assert.throws(() => compare([], platforms, {}));
});
test("dead OpenSSL process cannot prove rejection", () => {
    const p = spawnSync(
        process.execPath,
        ["--input-type=module", "-e", "import {inventory} from './runners/openssl/cli.mjs'; inventory()"],
        { env: { ...process.env, OPENSSL_BIN: "no-such-openssl-p14" }, encoding: "utf8" },
    );
    assert.match(p.stderr, /ENOENT/);
    assert(run((out) => (out.openssl = { error: p.stderr })).length);
});
test("absence, null and unsupported remain distinct", () => {
    assert.equal(first({ "a/b~": null }, {}).pointer, "/a~1b~0");
    assert(first({ state: "unsupported" }, { state: "not-evaluated" }));
});
test("duplicate IDs and changed inputs fail before verification", () => {
    assert.throws(() => preflight(new Set(["ocmf-p256-01-valid"])), /Duplicate reference ID/);
    const { vector } = preflight()[0];
    const bad = structuredClone(vector);
    bad.files[0].sha256 = "0".repeat(64);
    assert.throws(() => inputs(bad), /SHA-256/);
});
test("a missing runner cannot pass by omission or equality of process errors", () => {
    assert(compare(cases, ["openssl"], {}).some((r) => r.platform === "dotnet" && r.status === "fail"));
    assert(
        run((out) => {
            delete out.dotnet;
            delete out["ts-core"];
        }).some((r) => r.platform === "ts-core vs dotnet"),
    );
});
test("decision evidence uses exact array positions and escaped JSON Pointer tokens", () => {
    const sessions = [{ id: "duplicate" }, { id: "duplicate", "a/b~": null }];
    assert.equal(resolvePointer(sessions, "/1/a~1b~0"), null);
    for (const bad of ["/0/a~1b~0", "/1/toString", "/01/id", "/length", "/2", "/~2"])
        assert.throws(() => resolvePointer(sessions, bad));
});
