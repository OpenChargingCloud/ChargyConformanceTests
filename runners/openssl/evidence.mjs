import assert from "node:assert/strict";
import { crc32 } from "node:zlib";
import { hash, hex, concat, json, spki, derRS, splitOCMF } from "./material.mjs";
import { jcs } from "./poi.mjs";
import { verify } from "./cli.mjs";

// VEP v1 STORE-only profile, no filesystem extraction. Local and central
// directory records must describe exactly the same inventory.
export function unpack(bytes) {
    const entries = new Map(),
        headers = [];
    let i = 0;
    while (bytes.readUInt32LE(i) === 0x04034b50) {
        const length = bytes.readUInt32LE(i + 18),
            n = bytes.readUInt16LE(i + 26);
        const path = bytes.subarray(i + 30, i + 30 + n).toString();
        const data = bytes.subarray(i + 30 + n, i + 30 + n + length);
        assert.equal(bytes.subarray(i + 4, i + 14).toString("hex"), "0a000000000000002100");
        assert.equal(bytes.readUInt16LE(i + 28), 0);
        assert.equal(bytes.readUInt32LE(i + 22), length);
        assert.equal(data.length, length);
        assert.equal(crc32(data), bytes.readUInt32LE(i + 14));
        assert(entries.size < 1000 && (!entries.size || path > headers.at(-1).path));
        entries.set(path, data);
        headers.push({ offset: i, path });
        i += 30 + n + length;
    }
    const start = i;
    for (const { offset, path } of headers) {
        assert.equal(bytes.subarray(i, i + 6).toString("hex"), "504b01020a00");
        assert.deepEqual(bytes.subarray(i + 6, i + 32), bytes.subarray(offset + 4, offset + 30));
        assert.deepEqual(bytes.subarray(i + 32, i + 42), Buffer.alloc(10));
        assert.equal(bytes.readUInt32LE(i + 42), offset);
        assert.equal(bytes.subarray(i + 46, i + 46 + path.length).toString(), path);
        i += 46 + path.length;
    }
    assert.equal(bytes.length, i + 22);
    assert.equal(bytes.subarray(i, i + 8).toString("hex"), "504b050600000000");
    assert.equal(bytes.readUInt16LE(i + 8), entries.size);
    assert.equal(bytes.readUInt16LE(i + 10), entries.size);
    assert.equal(bytes.readUInt32LE(i + 12), i - start);
    assert.equal(bytes.readUInt32LE(i + 16), start);
    assert.equal(bytes.readUInt16LE(i + 20), 0);
    return entries;
}

function header(type, n) {
    assert(Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff);
    if (n < 24) return Buffer.of(type + n);
    if (n <= 255) return Buffer.of(type + 24, n);
    if (n <= 65535) return Buffer.of(type + 25, n >> 8, n);
    return Buffer.of(type + 26, n >>> 24, n >>> 16, n >>> 8, n);
}

// Scope: deterministic map order and nonnegative integral joules in the
// P-256 example reports. Reject other quantities instead of rounding.
export function cbor(x, field) {
    if (Buffer.isBuffer(x)) return concat(header(64, x.length), x);
    if (x === null) return Buffer.of(246);
    if (typeof x === "boolean") return Buffer.of(x ? 245 : 244);
    if (typeof x === "number") return x >= 0 ? header(0, x) : header(32, -1 - x);
    if (typeof x === "string") {
        if (field === "energy" || field === "energyDelta") {
            assert.match(x, /^\d+ J$/);
            return concat(hex("d9acdc82"), header(0, Number(x.slice(0, -2))), Buffer.of(20));
        }
        return concat(header(96, Buffer.byteLength(x)), Buffer.from(x));
    }
    if (Array.isArray(x)) return concat(header(128, x.length), ...x.map((v) => cbor(v)));
    const pairs = Object.entries(x)
        .map(([k, v]) => [cbor(k), cbor(v, k)])
        .sort((a, b) => Buffer.compare(a[0], b[0]));
    return concat(header(160, pairs.length), ...pairs.flat());
}

export function envelope(publicHex, payload, type) {
    const cose = hex(publicHex);
    assert.equal(cose.length, 110);
    assert.equal(cose.subarray(0, 11).toString("hex"), "a501020338222002215830");
    assert.equal(cose.subarray(59, 62).toString("hex"), "225830");
    const key = spki("ECDSA-P384", concat(Buffer.of(4), cose.subarray(11, 59), cose.subarray(62)));
    const kid = hex(hash(concat(hex("a40102"), cose.subarray(6))));
    const contentType =
        type === "manifest"
            ? "application/vnd.openchargingcloud.evqi-evidence-manifest+cbor"
            : "application/vnd.openchargingcloud.chargy-verification-report+cbor";
    const protectedBytes = concat(hex("a301382203"), cbor(contentType), Buffer.of(4), cbor(kid));
    const message = cbor(["Signature1", protectedBytes, Buffer.alloc(0), payload]);
    const prefix = concat(hex("d284"), cbor(protectedBytes), hex("a0"), cbor(payload), hex("5860"));
    return { key, message, prefix };
}

function checkEnvelope(entries, type, key, payload) {
    const bytes = entries.get(type === "manifest" ? "manifest.cose" : "reports/verification.cose");
    if (!bytes) return { status: "missing" };
    const { prefix, message, key: der } = envelope(key, payload, type);
    if (!bytes.subarray(0, -96).equals(prefix)) return { status: "unbound" };
    const signature = bytes.subarray(-96);
    return {
        spkiSha256: hash(der),
        messageSha256: hash(message),
        signatureSha256: hash(signature),
        status: verify("ECDSA-P384", der, message, derRS(signature)) ? "verified" : "invalid",
    };
}

export function audit([bytes], policy) {
    const entries = unpack(bytes);
    const get = (path) => {
        assert(entries.has(path), path);
        return entries.get(path);
    };
    const manifest = json(get("manifest.json")),
        report = json(get("reports/verification.json"));
    const log = json(get("reports/decisions.json"));
    for (const [name, value] of [
        ["manifest", manifest],
        ["reports/verification", report],
    ]) {
        assert.equal(jcs(value), get(name + ".json").toString());
        assert.deepEqual(cbor(value), get(name + ".mcbor"));
    }
    const inventory = manifest.artifacts.map((a) => ({
        path: a.path,
        matches: entries.has(a.path) && get(a.path).length === a.length && hash(get(a.path), "sha384") === a.sha384,
    }));
    const original = get("inputs/0001.bin"),
        key = get("inputs/0002.bin");
    const { sd, payload } = splitOCMF(original);
    const reading = verify("ECDSA-P256", hex(key.toString().trim()), payload, sd)
        ? "ValidSignature"
        : "InvalidSignature";
    const steps = {
        manifest: checkEnvelope(entries, "manifest", policy.manifestKey, get("manifest.mcbor")),
        report: checkEnvelope(entries, "report", policy.reportKey, get("reports/verification.mcbor")),
        inventory,
        inputsBound: [original, key].every(
            (b, i) => hash(b) === report.inputs[i].sha256 && b.length === report.inputs[i].bytes,
        ),
        policyBound:
            hash(get("policies/verification.json")) === manifest.policySha256 &&
            manifest.policySha256 === policy.approved &&
            report.policySha256 === hash(jcs(report.policy)),
        logBound:
            log.reportSha256 === hash(jcs(report)) &&
            log.policySha256 === report.policySha256 &&
            get("reports/decisions.json").toString() === jcs(log),
        reading,
    };
    const accepted =
        steps.manifest.status === "verified" &&
        steps.report.status === "verified" &&
        inventory.every((x) => x.matches) &&
        entries.size === inventory.length + 3 &&
        steps.inputsBound &&
        steps.policyBound &&
        steps.logBound &&
        report.sessions[0].measurements[0].readings[0].status === reading;
    const failure =
        steps.manifest.status !== "verified"
            ? "manifest-signature"
            : steps.report.status !== "verified"
              ? "report-signature"
              : !steps.inputsBound
                ? "input-binding"
                : !steps.policyBound
                  ? "policy"
                  : !steps.logBound
                    ? "decision-log"
                    : "inventory-or-reading";
    return { steps, semantic: accepted ? { accepted, reading } : { accepted, failure } };
}
