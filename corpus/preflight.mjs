import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { hash, json } from "../runners/openssl/material.mjs";
import Ajv from "ajv";

export const root = fileURLToPath(new URL("../", import.meta.url));
export function read(path) {
    assert(!path.includes("..") && /^[a-zA-Z0-9_][a-zA-Z0-9._/-]*$/.test(path), path);
    return readFileSync(join(root, path));
}
const ajv = new Ajv({ allErrors: true });
export function validator(name) {
    const validate = ajv.compile(json(read("corpus/schemas/" + name + "-v1.json")));
    return (value) => {
        if (!validate(value)) throw Error(name + " " + ajv.errorsText(validate.errors));
    };
}
const vectorSchema = validator("vector"),
    oracleSchema = validator("oracle");
// Freeze the required trace for every profile. An omitted intermediate cannot
// silently disappear from the check when a descriptor or runner changes.
const trace = {
    ocmf: ["range payloadBytes payloadSha256 spkiSha256 signatureSha256 der trust", "readings digests statuses"],
    chargeit: ["payloads unit code scale deltaWh joules", "readings digests statuses plausible"],
    suite: ["algorithm context payloadSha256 spkiSha256 signatureSha256", "verified"],
    ctr: ["pipeline ids spkiSha256 payloadSha256 signatureSha256 matchingKeys", "status"],
    cose: ["payloadSha256 primarySha256 counterSha256 keys signatures", "primaryVerified countersignatureVerified"],
    trust: ["spkiSha256 documents path published witnesses", "readings statuses keyTrust"],
    composite: ["spkiSha256 documents path published witnesses", "readings statuses keyTrust"],
    audit: ["manifest report inventory inputsBound policyBound logBound reading", "accepted"],
    energy: ["registers", ""],
};
function checkTrace(v, oracle) {
    let [steps, semantic] = trace[v.profile];
    if (v.policy.binding) steps += " coseKeyId";
    if (v.profile === "audit") semantic += oracle.semantic.accepted ? " reading" : " failure";
    if (v.profile === "energy") {
        const dual = oracle.steps.registers.length === 2;
        if (dual) steps += " joules";
        semantic = dual ? "charge discharge" : "joules";
    }
    assert.deepEqual(Object.keys(oracle.steps).sort(), steps.split(" ").sort(), v.id + " steps");
    assert.deepEqual(Object.keys(oracle.semantic).sort(), semantic.split(" ").sort(), v.id + " semantic fields");
}

export function inputs(v) {
    return v.files.map((f) => {
        const b = read(f.path);
        assert.equal(b.length, f.bytes, f.path + " length");
        assert.equal(hash(b), f.sha256, f.path + " SHA-256");
        return b;
    });
}

function mutation(v, parent) {
    const { index, offset, before, after, unaffected } = v.mutation;
    assert(parent && parent.id !== v.id && parent.profile === v.profile, v.id + " parent");
    const bytes = (x) =>
        index === "policy"
            ? Buffer.from(JSON.stringify(x.policy))
            : x.files[index]
              ? read(x.files[index].path)
              : Buffer.alloc(0);
    if (index !== "policy") assert.deepEqual(v.policy, parent.policy);
    const others = (x) => x.files.filter((_, i) => i !== index);
    assert.deepEqual(others(v), others(parent));
    const a = bytes(parent),
        b = bytes(v);
    assert(offset <= a.length && before !== after && unaffected.length);
    assert.equal(a.subarray(offset, offset + before.length / 2).toString("hex"), before);
    assert.deepEqual(
        Buffer.concat([a.subarray(0, offset), Buffer.from(after, "hex"), a.subarray(offset + before.length / 2)]),
        b,
    );
}

export function preflight(seen = new Set()) {
    const dir = join(root, "corpus/vectors");
    const required = json(read("corpus/required.json"));
    const cases = new Map();
    for (const file of readdirSync(dir, { recursive: true }).sort()) {
        if (!file.endsWith(".vector.json")) continue;
        const path = "corpus/vectors/" + file.replaceAll("\\", "/");
        const bytes = read(path),
            v = json(bytes);
        vectorSchema(v);
        assert(!seen.has(v.id) && !cases.has(v.id), "Duplicate reference ID " + v.id);
        assert.equal(new Date(v.evaluatedAt).toISOString(), v.evaluatedAt);
        assert.equal(v.oracle, "corpus/oracles/" + v.id + ".json");
        const oracleBytes = read(v.oracle),
            oracle = json(oracleBytes);
        oracleSchema(oracle);
        checkTrace(v, oracle);
        assert.equal(oracle.id, v.id);
        assert.deepEqual(required[v.id], v.required, v.id + " required capabilities");
        assert(v.required.includes("openssl"), v.id + " requires independent verification");
        for (const runner of v.required)
            assert(
                ["openssl", "ts-core", "dotnet", "rust", "ts-core-chromium", "report-ts", "report-chromium"].includes(runner),
                runner,
            );
        inputs(v);
        cases.set(v.id, { vector: v, oracle, path, descriptorSha256: hash(bytes), oracleSha256: hash(oracleBytes) });
    }
    assert(cases.size, "Empty reference suite");
    assert.deepEqual([...cases.keys()].sort(), Object.keys(required).sort(), "Incomplete required suite");
    for (const { vector: v } of cases.values()) if (v.mutation) mutation(v, cases.get(v.mutation.parent)?.vector);
    return [...cases.values()];
}
