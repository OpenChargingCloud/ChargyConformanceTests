import assert from "node:assert/strict";
import { hash, hex, json, splitOCMF, spki, derRS, isDER, emhBlock, energy, decimal } from "./material.mjs";
import { verify } from "./cli.mjs";
import { inputs } from "../../corpus/preflight.mjs";
import { poi } from "./poi.mjs";
import { ctr, cose } from "./documents.mjs";
import { audit } from "./evidence.mjs";

function ocmf([bytes, key]) {
    const { payload, signature, sd, range, fields } = splitOCMF(bytes);
    assert.equal(signature.SA ?? "ECDSA-secp256r1-SHA256", "ECDSA-secp256r1-SHA256");
    assert.equal(fields.RD.length, 1);
    const reading = /"RV"\s*:\s*(\d+(?:\.\d+)?)/.exec(payload.toString())[1];
    const k = key ? hex(key.toString().trim()) : null;
    if (k) assert.deepEqual(spki("ECDSA-P256", k.subarray(-65)), k);
    const steps = {
        range,
        payloadBytes: payload.length,
        payloadSha256: hash(payload),
        spkiSha256: k && hash(k),
        signatureSha256: hash(sd),
        der: isDER(sd),
        trust: "unproven",
    };
    const status = !k
        ? "PublicKeyNotFound"
        : steps.der && verify("ECDSA-P256", k, payload, sd)
          ? "ValidSignature"
          : "InvalidSignature";
    return { steps, semantic: { readings: [reading], digests: [steps.payloadSha256], statuses: [status] } };
}

function chargeIT([bytes], policy) {
    const { signedMeterValues: records } = json(bytes);
    assert.equal(records.length, 2);
    const readings = [],
        statuses = [],
        digests = [];
    const payloads = records.map((r) => {
        const m = r.measuredValue;
        assert.equal(m.unit, "WATT_HOUR");
        assert.equal(m.unitEncoded, 30);
        assert.equal(m.scale, -1);
        assert.equal(r.meterInfo.meterId, records[0].meterInfo.meterId);
        assert.equal(r.measurand.id, records[0].measurand.id);
        const block = emhBlock(r),
            sig = hex(r.signature);
        const k = spki("ECDSA-P192", hex("04" + r.meterInfo.publicKey));
        readings.push(m.value);
        digests.push(hash(block).slice(0, 48));
        statuses.push(verify("ECDSA-P192", k, block, derRS(sig)) ? "ValidSignature" : "InvalidSignature");
        return {
            payloadHex: block.toString("hex"),
            payloadSha256: hash(block),
            spkiSha256: hash(k),
            signatureSha256: hash(sig),
        };
    });
    const m = records[0].measuredValue;
    const { deltaWh, joules, plausible } = energy(...readings, m.scale, policy.chargingSession.totalEnergy.rule);
    return {
        steps: { payloads, unit: m.unit, code: m.unitEncoded, scale: String(m.scale), deltaWh, joules },
        semantic: { readings, digests, statuses, plausible },
    };
}

function suite([bytes]) {
    const { algorithm, context, message, key, signature } = json(bytes);
    const payload = hex(message),
        k = spki(algorithm, hex(key)),
        s = hex(signature);
    const steps = { algorithm, context, payloadSha256: hash(payload), spkiSha256: hash(k), signatureSha256: hash(s) };
    return { steps, semantic: { verified: verify(algorithm, k, payload, s, context ? hex(context) : undefined) } };
}

function registers([bytes]) {
    const records = json(bytes).measurements;
    const joules = [],
        directions = {};
    const registers = records.map((m) => {
        assert.equal(m.unitEncoded, 30);
        const values = m.values.map((r) => r.value);
        const scale = m.alreadyScaled ? "0" : m.scale;
        const issue = m.unit === "Wh" ? null : "ENERGY_UNIT_CONFLICT";
        const places = Math.max(...values.map((t) => t.split(".")[1]?.length ?? 0));
        const unscaled = values.map((t) => {
            const [whole, fraction = ""] = t.split(".");
            return BigInt(whole + fraction.padEnd(places, "0"));
        });
        const delta = unscaled.at(-1) - unscaled[0];
        const exponent = Number(scale) - places;
        joules.push(issue ? null : decimal(delta * 3600n, exponent));
        if (!issue) directions[m.obis === "1-0:1.8.0" ? "charge" : "discharge"] = decimal(delta, exponent - 3) + " kWh";
        return { obis: m.obis, scale, values, issue };
    });
    return records.length === 2
        ? { steps: { registers, joules }, semantic: directions }
        : { steps: { registers }, semantic: { joules } };
}

export function independent(v) {
    const bytes = inputs(v);
    const run = { ocmf, chargeit: chargeIT, suite, composite: poi, trust: poi, ctr, cose, audit, energy: registers }[
        v.profile
    ];
    assert(run, "unimplemented profile " + v.profile);
    return run(bytes, v.policy);
}
