import assert from "node:assert/strict";
import Ajv from "ajv";
import { read } from "../corpus/preflight.mjs";
import { hash, json } from "../runners/openssl/material.mjs";

const validators = new Map();
function schema(profile, object) {
    if (!validators.has(profile)) {
        const ajv = new Ajv({ strict: false, allErrors: true });
        validators.set(
            profile,
            ajv.compile(json(read("_wt/report-ts/schemas/verification-" + profile + ".schema.json"))),
        );
    }
    const validate = validators.get(profile);
    assert(validate(object), JSON.stringify(validate.errors));
}

// All numeric fields in these report profiles are safe integers. Quantities are strings.
export function canonical(x) {
    if (Array.isArray(x)) return "[" + x.map(canonical).join(",") + "]";
    if (x !== null && typeof x === "object")
        return (
            "{" +
            Object.keys(x)
                .sort()
                .map((k) => JSON.stringify(k) + ":" + canonical(x[k]))
                .join(",") +
            "}"
        );
    if (typeof x === "number") assert(Number.isSafeInteger(x));
    return JSON.stringify(x);
}
export function resolvePointer(value, pointer) {
    if (pointer === "") return value;
    assert(pointer.startsWith("/") && !/~(?![01])/.test(pointer), pointer);
    for (const segment of pointer.slice(1).split("/")) {
        const key = segment.replaceAll("~1", "/").replaceAll("~0", "~");
        if (Array.isArray(value)) assert(/^(0|[1-9]\d*)$/.test(key));
        assert(value !== null && typeof value === "object" && Object.hasOwn(value, key), pointer);
        value = value[key];
    }
    return value;
}
export function project(v, evidence, { semantic: expected, steps }) {
    const report = JSON.parse(evidence.report),
        log = JSON.parse(evidence.decisions);
    const version = report["@context"].split("/").at(-1);
    assert(["v1", "v2", "v3"].includes(version));
    schema("report-" + version, report);
    schema("decision-log-v1", log);
    assert.equal(canonical(report), evidence.report);
    assert.equal(canonical(log), evidence.decisions);
    assert.equal(hash(evidence.report), log.reportSha256);
    assert.equal(hash(canonical(report.policy)), report.policySha256);
    assert.equal(log.policySha256, report.policySha256);
    assert.equal(report.createdAt, v.evaluatedAt);
    assert.deepEqual(
        report.inputs,
        v.files.map(({ name, mediaType, bytes, sha256 }) => ({ name, mediaType, bytes, sha256 })),
    );
    for (const decision of log.decisions) for (const pointer of decision.evidence) resolvePointer(report, pointer);
    const sessions = report.sessions.map((session, index) => ({
        index,
        id: session.id,
        evseId: session.evseId,
        context: session.context,
        status: session.status,
        dimensions: session.dimensions,
        measurements: session.measurements,
        errorCodes: session.errorCodes,
        evFindingCodes: session.evFindingCodes,
    }));
    const readings = sessions.flatMap((s) => s.measurements.flatMap((m) => m.readings));
    assert.deepEqual(
        readings.map((r) => r.status),
        expected.statuses,
    );
    if (v.profile === "chargeit") {
        assert.equal(sessions[0].measurements[0].energyDelta, "2334240 J");
        const { operator, threshold, unit } = report.policy.totalEnergy;
        assert.deepEqual([operator, threshold, unit], v.policy.chargingSession.totalEnergy.rule);
        const limits = log.decisions.filter((d) => d.ruleId === "Energy.ImportLimit");
        assert.equal(limits.length, 1);
        assert.equal(limits[0].ruleVersion, 1);
        assert.equal(limits[0].result, expected.plausible ? "plausible" : "implausible");
        assert.equal(limits[0].reason, expected.plausible ? "ENERGY_RULE_NOT_MATCHED" : "ENERGY_RULE_MATCHED");
        assert.deepEqual(limits[0].operands, { delta: "2334240 J", operator, threshold: "2334240 J" });
    }
    if (v.policy.binding) assert.equal(version, "v2");
    if (v.policy.provider) assert.equal(version, "v3");
    if (!v.policy.binding && !v.policy.provider) assert.equal(version, "v1");
    if (expected.keyTrust) assert.equal(sessions[0].dimensions.keyTrust, expected.keyTrust);
    if (v.profile !== "chargeit") {
        const single = v.profile === "ocmf";
        const input = read(v.files[0].path);
        const container = single ? null : json(input);
        const documents = single ? [input.toString().trim()] : [container.ocmfBegin, container.ocmfEnd];
        const key = single
            ? v.files[1] && Buffer.from(read(v.files[1].path).toString().trim(), "hex")
            : Buffer.from(container.publicKey, "base64");
        for (const [i, reading] of readings.entries()) {
            const algorithm = single ? "ECDSA-secp256r1-SHA256" : steps.documents[i].algorithm;
            const proof =
                expected.statuses[i] !== "ValidSignature"
                    ? null
                    : {
                          documentSha256: hash(documents[i]),
                          payloadSha256: single ? steps.payloadSha256 : steps.documents[i].payloadSha256,
                          signatureAlgorithm: algorithm,
                          ecPointSha256: algorithm === "ECDSA-secp256r1-SHA256" ? hash(key.subarray(-65)) : null,
                      };
            assert.deepEqual(reading.ocmf, proof, "OCMF evidence for reading " + i);
        }
    }
    return {
        projectionVersion: 1,
        version,
        inputs: report.inputs,
        policy: report.policy,
        recordId: report.recordId,
        importStatus: report.importStatus,
        invalidDataSetCount: report.invalidDataSetCount,
        recordWarningCount: report.recordWarningCount,
        recordErrorCount: report.recordErrorCount,
        sessions,
        decisions: log.decisions,
    };
}
