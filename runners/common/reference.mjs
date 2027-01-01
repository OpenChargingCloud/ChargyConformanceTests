import { canonicalize } from "./canonical.mjs";

const fromHex = (value) => Uint8Array.from(value.match(/../g) ?? [], (b) => parseInt(b, 16));
const decode = (file) => JSON.parse(new TextDecoder().decode(file.data));

// Serialize immediately, before Playwright can drop class fields or prototypes.
// Keep bigint values exact. No native report ever passes through canonicalize().
export async function executeReference(core, chargy, v, files) {
    const id = v.id;
    if (v.profile === "energy") {
        const session = decode(files[0]);
        for (const m of session.measurements) m.scale = Number(m.scale);
        if (session.evMeasurements) {
            const native = core.verifySessionEVData(session, {});
            const { charge, discharge } = native.reconciliationResult;
            return {
                id,
                native,
                actual: { charge: charge?.stationEnergy, discharge: discharge?.stationEnergy },
                result: { kind: "energy" },
            };
        }
        const values = session.measurements.map((m) => core.stationDeltaEnergy(session, m));
        return {
            id,
            native: JSON.stringify(values),
            actual: { joules: values.map((v) => v.joules?.toFixed() ?? null) },
            result: { kind: "energy" },
        };
    }
    if (v.profile === "audit") {
        const key = (s) => core.cose.CoseKey.parse(fromHex(s));
        const trust = {
            trustedManifestSigner: key(v.policy.manifestKey),
            trustedReportSigner: key(v.policy.reportKey),
        };
        try {
            const opened = core.decodeVerificationEvidencePackage(files[0].data, trust);
            const replay = await core.reproduceEvidencePackage(files[0].data, {
                trust,
                approvedPolicySha256: v.policy.approved,
            });
            const reading = opened.report.sessions[0].measurements[0].readings[0].status;
            // The packages come from the report build. Its name and version are part of the
            // report, so another version can only repeat the policy and the findings. A core
            // that does not tell them apart has to repeat the whole report.
            const sameFindings =
                typeof replay.findingsMatch === "boolean" ? replay.policyMatches && replay.findingsMatch : replay.reproduced;
            const accepted =
                opened.manifestSignature === "verified" && opened.reportSignature === "verified" && sameFindings;
            return { id, native: { opened, replay }, actual: { accepted, reading }, result: { kind: "audit" } };
        } catch (e) {
            const error = String(e.message);
            const failure = /^(Missing|Invalid) VEP signature .*evidence-manifest/.test(error)
                ? "manifest-signature"
                : /^(Missing|Invalid) VEP signature .*verification-report/.test(error)
                  ? "report-signature"
                  : error.startsWith("VEP input differs")
                    ? "input-binding"
                    : error.startsWith("VEP policy does not match")
                      ? "policy"
                      : error.startsWith("VEP decision log differs")
                        ? "decision-log"
                        : null;
            if (!failure) throw e;
            return { id, native: { error }, actual: { accepted: false, failure }, result: { kind: "audit" } };
        }
    }
    if (v.profile === "ctr") {
        const doc = decode(files[0]);
        const native = files[1]
            ? core.verifyDocumentSignaturesWithKeys(doc, core.collectDocumentPublicKeys(decode(files[1])))
            : core.verifyDocumentSignatures(doc);
        return { id, native, actual: { status: native.signatures[0].status }, result: { kind: "ctr-signature" } };
    }
    if (v.profile === "cose") {
        const keys = decode(files[1]);
        const key = (s) => core.cose.CoseKey.parse(fromHex(s));
        const result = core.verifyEVObjectCose(
            files[0].data,
            key(keys.evPublicKeyCborHex),
            key(keys.stationPublicKeyCborHex),
        );
        const { primaryVerified, countersignatureVerified } = result;
        return {
            id,
            native: JSON.stringify(result, (_, x) => (typeof x === "bigint" ? x.toString() : x)),
            actual: { primaryVerified, countersignatureVerified },
            result: { kind: "cose" },
        };
    }
    if (v.profile === "suite") {
        const { algorithm, message, key, signature, context } = decode(files[0]);
        const suite = core.getSignatureSuite(algorithm);
        if (!suite?.isValidPublicKey(fromHex(key))) throw Error("unusable suite/key " + algorithm);
        const verified = suite.verify(fromHex(message), fromHex(signature), fromHex(key), {
            encoding: algorithm.startsWith("ECDSA") ? "der" : "raw",
            ...(context ? { context: fromHex(context) } : {}),
        });
        return { id, native: verified, actual: { verified }, result: { kind: "suite" } };
    }
    let evidence;
    if (typeof core.createVerificationReport === "function") {
        const options = { createdAt: new Date(v.evaluatedAt) };
        if (v.policy.chargingSession) options.validationRules = v.policy;
        if (v.policy.provider)
            options.meterKeyTrust = {
                association: "historical-attestation",
                evaluatedAt: Date.parse(v.evaluatedAt),
                verifiers: [core.createWWCPPOIEvidenceVerifier(v.policy.provider)],
            };
        if (v.policy.binding) options.meterKeyTrust = v.policy.binding;
        const report = await core.createVerificationReport(files, options);
        evidence = {
            report: core.serializeVerificationReport(report),
            decisions: core.serializeVerificationDecisionLog(core.createVerificationDecisionLog(report)),
        };
        if (["composite", "trust"].includes(v.profile)) {
            const native = await chargy.DetectAndConvertContentFormat(files);
            const values = native.chargingSessions.flatMap((s) => s.measurements.flatMap((m) => m.values));
            const actual = {
                readings: values.map((x) => x.value.toString()),
                statuses: values.map((x) => x.result?.status),
                keyTrust: report.sessions[0].dimensions.keyTrust,
            };
            return {
                id,
                evidence,
                native: JSON.stringify(native, (_, x) => (typeof x === "bigint" ? x.toString() : x)),
                actual,
                result: canonicalize(core, native),
            };
        }
    }
    const result = await chargy.DetectAndConvertContentFormat(files);
    const native = JSON.stringify(result, (_, x) => (typeof x === "bigint" ? x.toString() : x));
    const canonical = canonicalize(core, result);
    if (canonical.kind !== "ctr") throw Error("Expected record: " + JSON.stringify(canonical));
    const values = result.chargingSessions.flatMap((s) => s.measurements.flatMap((m) => m.values));
    const actual = {
        readings: values.map((x) => x.value.toString()),
        digests: values.map(
            (x) => (x.ocmfDocument?.hashValue ?? x.result?.sha256value)?.toLowerCase() ?? { state: "missing" },
        ),
        statuses: values.map((x) => x.result?.status ?? { state: "missing" }),
    };
    if (v.profile === "trust") {
        const policy = v.policy.binding,
            session = result.chargingSessions[0];
        const options = { now: () => policy.evaluatedAt };
        const historical = policy.association === "historical-attestation";
        const checks = historical
            ? (await core.verifyHistoricalOCMFSession(chargy, session, policy.bindings, options)).checks
            : [await core.verifyOCMFSessionWithMeterKey(chargy, session, policy.bindings[0], options)];
        if (!checks.length) throw Error("No meter key checks");
        delete actual.digests;
        actual.keyTrust =
            checks.find((c) => c.status !== "verified")?.status ?? (historical ? "verified" : "current-only");
        return { id, native, trustChecks: JSON.stringify(checks), actual, result: canonical };
    }
    if (v.profile === "chargeit") {
        const status = result.chargingSessions[0].verificationResult?.status;
        actual.plausible =
            status === "ValidSignature"
                ? true
                : status === "InplausibleMeasurement"
                  ? false
                  : { state: "not-evaluated", status };
    }
    return { id, native, actual, evidence, result: canonical };
}
