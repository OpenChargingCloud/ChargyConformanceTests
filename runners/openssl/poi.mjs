import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { concat, hash, hex, json, splitOCMF, spki } from "./material.mjs";
import { verify } from "./cli.mjs";

// Restricted JCS input set: the checked-in fixtures contain ordinary Unicode
// and finite JSON numbers. Strings with signed numeric lexemes stay strings.
export function jcs(x) {
    if (Array.isArray(x)) return "[" + x.map(jcs).join(",") + "]";
    if (x !== null && typeof x === "object")
        return (
            "{" +
            Object.keys(x)
                .sort()
                .map((k) => JSON.stringify(k) + ":" + jcs(x[k]))
                .join(",") +
            "}"
        );
    return JSON.stringify(x);
}
const base64 = (s) => {
    const bytes = Buffer.from(s, "base64");
    assert.equal(bytes.toString("base64"), s);
    return bytes;
};
const leaf = (value) => hash(concat(Buffer.of(0), Buffer.from(jcs(value))));
const head = (root, size = 1) => ({ "@merkleRoot": root, "@size": size });

// The published demo networks have one operator, pool, tariff and EVSE,
// and exactly two stations. Fail closed on a different proof topology.
export function proofPath(version) {
    const network = version.chargingStationProof.roamingNetwork;
    const [operator] = network.chargingStationOperators;
    const [pool] = operator.chargingPools;
    const stations = pool.chargingStations;
    const [entry] = stations["@leaves"];
    const station = entry["@entity"];
    const [evse] = station.EVSEs;
    for (const a of [
        network.chargingStationOperators,
        operator.chargingPools,
        operator.chargingTariffs,
        stations["@leaves"],
        entry["@auditPath"],
        station.EVSEs,
    ])
        assert.equal(a.length, 1);
    assert.equal(stations["@size"], 2);
    assert.equal(entry["@index"], 0);
    const evseHash = leaf(evse);
    const stationHash = leaf({ ...station, EVSEs: head(evseHash) });
    const sibling = entry["@auditPath"][0];
    const stationRoot = hash(hex("01" + stationHash + sibling));
    const poolHash = leaf({ ...pool, chargingStations: head(stationRoot, 2) });
    const tariffHash = leaf(operator.chargingTariffs[0]);
    const operatorHash = leaf({ ...operator, chargingPools: head(poolHash), chargingTariffs: head(tariffHash) });
    const effectiveTree = leaf({ ...network, chargingStationOperators: head(operatorHash) });
    const commit = version.commitProof;
    assert.deepEqual([commit["@index"], commit["@size"], commit["@auditPath"]], [0, 1, []]);
    return {
        evseHash,
        stationHash,
        sibling,
        stationRoot,
        poolHash,
        tariffHash,
        operatorHash,
        effectiveTree,
        commitRoot: leaf(commit.leaf),
    };
}

function checkpointEvidence(version, path, policy) {
    const cp = version.checkpoints?.[0]?.checkpoint;
    if (!cp) return { published: false, witnesses: [] };
    const { signatures, ...checkpoint } = cp;
    const { "@id": id, ...identity } = checkpoint;
    const published =
        id === hash(jcs(identity)) &&
        id === policy.checkpointId &&
        id === version.commitProof.checkpointId &&
        checkpoint.commits["@merkleRoot"] === path.commitRoot &&
        checkpoint.commits["@size"] === 1 &&
        checkpoint.commitId === version.commitProof.leaf.commitId &&
        checkpoint.commitId === version.chargingStationProof.commitId &&
        jcs(checkpoint.eTags) === jcs(version.commitProof.leaf.eTags) &&
        checkpoint.eTags.some((t) => t[0] === "effectiveTree" && t[3] === path.effectiveTree);
    const witnesses = new Set();
    for (const { value, ...sig } of signatures.filter((s) => s.role === "witness")) {
        const trusted = JSON.parse(policy.provider?.historical.trustedWitnessesJSON ?? "[]").find(
            (w) => w.witness === sig.signer && w.key["@id"] === sig.keyId,
        );
        if (
            !trusted ||
            sig.algorithm !== "Ed25519" ||
            sig.signedAt < trusted.key.notBefore ||
            sig.signedAt > trusted.key.notAfter
        )
            continue;
        const key = base64(trusted.key.key);
        assert.equal(key.subarray(0, 8).toString("hex"), "a301012006215820");
        const message = Buffer.from(
            jcs({
                "@context": "https://open.charging.cloud/contexts/wwcp/roamingNetwork/checkpointSignature/v1",
                ...sig,
                checkpoint,
            }),
        );
        if (verify("Ed25519", spki("Ed25519", key.subarray(8)), message, base64(value))) witnesses.add(sig.signer);
    }
    return { published, witnesses: [...witnesses] };
}

const profiles = {
    "MLDSA44-Ed25519-SHA512": [39, "ML-DSA-44", 1312, 2420, "Ed25519", 32],
    "MLDSA65-Ed25519-SHA512": [48, "ML-DSA-65", 1952, 3309, "Ed25519", 32],
    "MLDSA65-ECDSA-P384-SHA512": [46, "ML-DSA-65", 1952, 3309, "ECDSA-P384", 97],
    "MLDSA87-ECDSA-P384-SHA512": [49, "ML-DSA-87", 2592, 4627, "ECDSA-P384", 97],
    "MLDSA87-Ed448-SHAKE256": [51, "ML-DSA-87", 2592, 4627, "Ed448", 57],
};
function composite(name, der, payload, signature) {
    const [oid, pq, keyWidth, sigWidth, traditional, tail] = profiles[name];
    const width = keyWidth + tail;
    assert.equal(der.length, width + 21);
    assert.equal(
        der.subarray(0, 21).toString("hex"),
        "3082" +
            (width + 17).toString(16).padStart(4, "0") +
            "300a06082b060105050706" +
            oid.toString(16) +
            "0382" +
            (width + 1).toString(16).padStart(4, "0") +
            "00",
    );
    const context = Buffer.from("COMPSIG-" + name);
    const digest = createHash(name.endsWith("SHAKE256") ? "shake256" : "sha512", { outputLength: 64 })
        .update(payload)
        .digest();
    const message = concat(Buffer.from("CompositeAlgorithmSignatures2025"), context, Buffer.of(0), digest);
    const pqKey = spki(pq, der.subarray(21, 21 + keyWidth));
    const classicalKey = spki(traditional, der.subarray(21 + keyWidth));
    const part1 = signature.subarray(0, sigWidth),
        part2 = signature.subarray(sigWidth);
    const pqValid = verify(pq, pqKey, message, part1, context);
    const classicalValid = verify(traditional, classicalKey, message, part2);
    return {
        context: context.toString(),
        prehash: digest.toString("hex"),
        representativeSha256: hash(message),
        pqSpki: hash(pqKey),
        classicalSpki: hash(classicalKey),
        pqSignature: hash(part1),
        classicalSignature: hash(part2),
        pqValid,
        classicalValid,
    };
}

export function poi([bytes], policy) {
    const doc = json(bytes),
        key = base64(doc.publicKey);
    const version = doc.poiEvidence.historicalEvidence.versions[0];
    const path = proofPath(version);
    const proof = checkpointEvidence(version, path, policy);
    const evse =
        version.chargingStationProof.roamingNetwork.chargingStationOperators[0].chargingPools[0].chargingStations[
            "@leaves"
        ][0]["@entity"].EVSEs[0];
    const readings = [],
        statuses = [];
    const documents = [doc.ocmfBegin, doc.ocmfEnd].map((text) => {
        const { payload, sd, signature, range, fields } = splitOCMF(Buffer.from(text));
        assert.equal(fields.CI, evse["@id"]);
        assert.equal(fields.MS, evse.energyMeter.serialNumber);
        const algorithm = signature.SA;
        const details =
            algorithm === "ECDSA-secp256r1-SHA256"
                ? { valid: verify("ECDSA-P256", key, payload, sd) }
                : composite(algorithm, key, payload, sd);
        const valid = details.valid ?? (details.pqValid && details.classicalValid);
        readings.push(String(fields.RD[0].RV));
        statuses.push(valid ? "ValidSignature" : "InvalidSignature");
        return { range, algorithm, payloadSha256: hash(payload), signatureSha256: hash(sd), ...details };
    });
    const steps = { spkiSha256: hash(key), documents, path, ...proof };
    const trusted =
        path.effectiveTree === policy.effectiveTree &&
        proof.published &&
        evse.energyMeter.publicKeys[0].key === doc.publicKey &&
        proof.witnesses.length >= (policy.provider?.historical.requiredWitnesses ?? 0);
    let keyTrust = !trusted
        ? "invalid-evidence"
        : statuses.includes("InvalidSignature")
          ? "invalid-signature"
          : "verified";
    if (policy.provider) {
        // Fixed out-of-band demo anchor and approved identity set, never read from the proof.
        if (
            hash(policy.provider.trustAnchor) !== "dfe5f1b08e234a192e6da5af602ccfde3a33527928359b04ca58707280d7b103" ||
            hash(jcs(policy.provider.trustedIdentityKeyIds)) !==
                "9ec9d3a70cf8c9c5dc37ea181d9750a84df1155f92dc645d25c21b78d99259e2"
        )
            keyTrust = "invalid-evidence";
    } else {
        const { association, evaluatedAt, bindings } = policy.binding;
        const historical = association === "historical-attestation";
        for (const text of [doc.ocmfBegin, doc.ocmfEnd]) {
            const fields = splitOCMF(Buffer.from(text)).fields;
            const time = Date.parse(fields.RD[0].TM.replace(",", ".").split(" ")[0]);
            const matches = bindings.filter((b) => !historical || b.evidence.measurementTimes.includes(time));
            assert.equal(matches.length, 1);
            const { key: k, evidence: e, evseId, meterSerialNumber } = matches[0];
            assert.equal(e.association, association);
            assert.equal(evseId, fields.CI);
            assert.equal(meterSerialNumber, fields.MS);
            const cose = concat(hex("a401022001215820"), key.subarray(-64, -32), hex("225820"), key.subarray(-32));
            assert.deepEqual(base64(k.value), cose);
            assert.equal(k.id, hash(key));
            assert.equal(k.canonicalId, hash(cose));
            steps.coseKeyId = hash(cose);
            assert.equal(e.treeRoot, "effectiveTree:sha256:hex:" + path.effectiveTree);
            if (e.verifiedAt > evaluatedAt || evaluatedAt > e.validUntil) keyTrust = "evidence-expired";
        }
        if (!historical && keyTrust === "verified") keyTrust = "current-only";
    }
    return { steps, semantic: { readings, statuses, keyTrust } };
}
