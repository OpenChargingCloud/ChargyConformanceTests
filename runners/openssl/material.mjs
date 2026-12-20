import { createHash, createPublicKey } from "node:crypto";
import assert from "node:assert/strict";

export const hash = (bytes, algorithm = "sha256") => createHash(algorithm).update(bytes).digest("hex");
export const hex = (s) => {
    assert.match(s, /^(?:[0-9a-f]{2})+$/i);
    return Buffer.from(s, "hex");
};
export const concat = (...parts) => Buffer.concat(parts);
export const json = (b) => JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(b));

const prefixes = {
    "ECDSA-P192": "3049301306072a8648ce3d020106082a8648ce3d030101033200",
    "ECDSA-P256": "3059301306072a8648ce3d020106082a8648ce3d030107034200",
    "ECDSA-P384": "3076301006072a8648ce3d020106052b81040022036200",
    "ECDSA-P521": "30819b301006072a8648ce3d020106052b8104002303818600",
    Ed25519: "302a300506032b6570032100",
    Ed448: "3043300506032b6571033a00",
    "ML-DSA-44": "30820532300b06096086480165030403110382052100",
    "ML-DSA-65": "308207b2300b0609608648016503040312038207a100",
    "ML-DSA-87": "30820a32300b060960864801650304031303820a2100",
};
export function spki(algorithm, raw) {
    const der = concat(hex(prefixes[algorithm.replace(/ph$|ctx$/, "")]), raw);
    if (!algorithm.startsWith("ML-")) {
        const key = createPublicKey({ key: der, format: "der", type: "spki" });
        assert.deepEqual(key.export({ format: "der", type: "spki" }), der);
    }
    return der;
}

// Positive, minimally encoded ASN.1 INTEGERs. Only 24/32/48-byte scalars here.
export function derRS(sig) {
    assert([48, 64, 96].includes(sig.length));
    function integer(bytes) {
        while (bytes.length > 1 && bytes[0] === 0) bytes = bytes.subarray(1);
        if (bytes[0] & 128) bytes = concat(Buffer.of(0), bytes);
        return concat(Buffer.of(2, bytes.length), bytes);
    }
    const body = concat(integer(sig.subarray(0, sig.length / 2)), integer(sig.subarray(sig.length / 2)));
    return concat(Buffer.of(48, body.length), body);
}

export function isDER(sig) {
    let i = 0;
    if (sig[i++] !== 48 || sig[i++] !== sig.length - 2) return false;
    for (let k = 0; k < 2; k++) {
        if (sig[i++] !== 2) return false;
        const n = sig[i++];
        if (
            !n ||
            n > 33 ||
            sig[i] >= 128 ||
            (sig[i] === 0 && (n === 1 || sig[i + 1] < 128)) ||
            (n === 33 && sig[i] !== 0)
        )
            return false;
        i += n;
    }
    return i === sig.length;
}

export function splitOCMF(bytes) {
    assert.equal(bytes.subarray(0, 5).toString(), "OCMF|");
    // Restricted to one OCMF/1.0 envelope. A pipe inside a JSON string is data.
    let quoted = false;
    for (let i = 5; i < bytes.length; i++) {
        if (quoted && bytes[i] === 92) {
            i++;
            continue;
        }
        if (bytes[i] === 34) quoted = !quoted;
        if (!quoted && bytes[i] === 124) {
            const payload = bytes.subarray(5, i);
            const fields = json(payload);
            assert.equal(fields.FV, "1.0");
            const signature = json(bytes.subarray(i + 1));
            const sd = signature.SE === "base64" ? Buffer.from(signature.SD, "base64") : hex(signature.SD);
            return { payload, fields, signature, sd, range: [5, i] };
        }
    }
    throw Error("missing signature section");
}

export function emhBlock(r) {
    const b = Buffer.alloc(320);
    const put = (offset, s, n) => {
        const data = hex(s);
        assert.equal(data.length, n);
        data.copy(b, offset);
    };
    const time = (t) => t.timestamp + 60 * (t.localOffset + t.seasonOffset);
    const m = r.measuredValue;
    put(0, r.meterInfo.meterId, 10);
    b.writeUInt32LE(time(m.timestampLocal), 10);
    put(14, r.additionalInfo.status, 1);
    b.writeUInt32LE(r.additionalInfo.indexes.timer, 15);
    b.writeUInt32LE(hex(r.measurementId).readUInt32BE(), 19);
    put(23, r.measurand.id, 6);
    b.writeUInt8(m.unitEncoded, 29);
    b.writeInt8(m.scale, 30);
    b.writeBigUInt64LE(BigInt(m.value), 31);
    put(39, r.additionalInfo.indexes.logBook, 2);
    assert(Buffer.byteLength(r.contract.id) <= 128);
    b.write(r.contract.id, 41);
    b.writeUInt32LE(time(r.contract.timestampLocal), 169);
    return b;
}

export function decimal(n, scale) {
    const digits = (n < 0n ? -n : n).toString().padStart(1 - scale, "0");
    const text =
        scale < 0
            ? (digits.slice(0, scale) + "." + digits.slice(scale)).replace(/\.?0+$/, "")
            : digits + "0".repeat(scale);
    return n === 0n ? "0" : (n < 0n ? "-" : "") + text;
}
export function energy(start, end, scale, [operator, limit, unit]) {
    assert.equal(unit, "Wh");
    assert.match(limit, /^\d+(?:\.\d+)?$/);
    const shift = limit.split(".")[1]?.length ?? 0;
    const delta = BigInt(end) - BigInt(start);
    const places = Math.max(shift, -scale);
    const a = delta * 10n ** BigInt(places + scale);
    const b = BigInt(limit.replace(".", "")) * 10n ** BigInt(places - shift);
    const excluded = { ">": a > b, ">=": a >= b, "<": a < b, "<=": a <= b, "=": a === b, "==": a === b }[operator];
    assert.equal(typeof excluded, "boolean");
    return { deltaWh: decimal(delta, scale), joules: decimal(delta * 3600n, scale), plausible: !excluded };
}
