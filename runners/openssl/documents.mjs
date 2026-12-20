import assert from "node:assert/strict";
import { hash, hex, concat, json, spki, derRS } from "./material.mjs";
import { jcs } from "./poi.mjs";
import { verify } from "./cli.mjs";

export function ctr([bytes, external]) {
    const { signatures, ...body } = json(bytes);
    assert.equal(signatures.length, 1);
    const signature = signatures[0];
    const payload = Buffer.from(jcs(body));
    const pipeline = body.keyIdGeneration ?? ["SubjectPublicKeyInfo", "DER", "SHA-256", "hex"];
    assert.deepEqual(pipeline.slice(0, 2), ["SubjectPublicKeyInfo", "DER"]);
    assert(["SHA-256", "SHA-384"].includes(pipeline[2]) && pipeline[3] === "hex" && pipeline.length === 4);
    const keys = (external ? json(external) : body).publicKeys;
    const der = keys.map((k) => hex(k.value));
    const ids = der.map((k) => hash(k, pipeline[2].replace("-", "").toLowerCase()));
    const matches = der.filter((_, i) => ids[i] === signature.keyId || keys[i]["@id"] === signature.keyId);
    const sd = Buffer.from(signature.value, "base64");
    const steps = {
        pipeline,
        ids,
        spkiSha256: der.map((k) => hash(k)),
        payloadSha256: hash(payload),
        signatureSha256: hash(sd),
        matchingKeys: matches.length,
    };
    let status = "unknownPublicKey";
    if (matches.length > 1) status = "ambiguousPublicKey";
    if (matches.length === 1)
        status = verify("ECDSA-P256", matches[0], payload, sd) ? "validSignature" : "invalidSignature";
    return { steps, semantic: { status } };
}

export function cose([bytes, keys]) {
    // Exact profile of the tagged Sign1 fixture: protected alg -7, label 11,
    // a single CounterSignatureV2, 518-byte payload, two fixed-width signatures.
    assert.equal(bytes.length, 667);
    assert.equal(bytes.subarray(0, 16).toString("hex"), "d28443a10126a10b8343a10126a05840");
    assert.equal(bytes.subarray(80, 83).toString("hex"), "590206");
    assert.equal(bytes.subarray(601, 603).toString("hex"), "5840");
    const { evPublicKeyCborHex, stationPublicKeyCborHex } = json(keys);
    function key(s) {
        const c = hex(s);
        assert.equal(c.subarray(0, 10).toString("hex"), "a5010203262001215820");
        assert.equal(c.subarray(42, 45).toString("hex"), "225820");
        return spki("ECDSA-P256", concat(Buffer.of(4), c.subarray(10, 42), c.subarray(45)));
    }
    const ev = key(evPublicKeyCborHex),
        station = key(stationPublicKeyCborHex);
    const primary = bytes.subarray(603),
        counter = bytes.subarray(16, 80);
    const payload = bytes.subarray(80, 601),
        protectedBody = bytes.subarray(2, 6);
    const message = concat(hex("846a"), Buffer.from("Signature1"), protectedBody, hex("40"), payload);
    const binding = concat(
        hex("8672"),
        Buffer.from("CounterSignatureV2"),
        protectedBody,
        bytes.subarray(9, 13),
        hex("40"),
        payload,
        hex("81"),
        bytes.subarray(601),
    );
    const steps = {
        payloadSha256: hash(bytes.subarray(83, 601)),
        primarySha256: hash(message),
        counterSha256: hash(binding),
        keys: [hash(ev), hash(station)],
        signatures: [hash(primary), hash(counter)],
    };
    const primaryVerified = verify("ECDSA-P256", ev, message, derRS(primary));
    const countersignatureVerified = verify("ECDSA-P256", station, binding, derRS(counter));
    return { steps, semantic: { primaryVerified, countersignatureVerified } };
}
