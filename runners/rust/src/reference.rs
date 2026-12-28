/*
 * Copyright (c) 2018-2026 GraphDefined GmbH <achim.friedland@graphdefined.com>
 * This file is part of Chargy Conformance Tests
 *
 * Licensed under the Affero GPL license, Version 3.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.gnu.org/licenses/agpl.html
 */

//! The vectors whose expected results OpenSSL calculated. The fields of
//! `actual` are those of runners/common/reference.mjs.

use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::Path;

use chargy_core::audit::{open_package, reproduce_package, PackageTrust, ReplayPolicy};
use chargy_core::bytes::{from_hex, sha256, sha384, sha512};
use chargy_core::cose::{CoseKey, VerifyOptions};
use chargy_core::crypto::{Curve, PublicKey, RawAlgorithm, Signature};
use chargy_core::document_signatures::{collect_public_keys, verify_document, verify_document_with_keys};
use chargy_core::json::{json, parse, JsonExt, Value};
use chargy_core::meter_keys::{verify_historical_session, verify_session_with_meter_key, Association, BoundStatus, KeySource, MeterKeyPolicy};
use chargy_core::{energy, ev::mcbor, Chargy, Outcome, Record, ValidationRules};

use crate::{canonical, input, Result};

/// The rows for all vectors that require this platform.
pub fn run_all(root: &Path, manifest: &Value, platform: &str, filter: Option<&regex::Regex>) -> Result<Vec<Value>> {
    let mut rows = Vec::new();
    for entry in manifest.items("vectors").filter(|vector| vector.str_at("kind") == Some("reference")) {
        let descriptor = root.join(entry.str_at("descriptor").ok_or("a reference vector without a descriptor")?);
        let vector = parse(&std::fs::read_to_string(descriptor)?)?;
        let id = vector.str_at("id").ok_or("a vector without an id")?;
        if !vector.items("required").any(|name| name == platform) || filter.is_some_and(|filter| !filter.is_match(id)) {
            continue;
        }
        let mut row = json!({ "id": id });
        match catch_unwind(AssertUnwindSafe(|| run(root, &vector))) {
            Ok(Ok(Checked { native, actual, result })) => {
                row["native"] = native;
                row["actual"] = actual;
                row["result"] = result;
            }
            Ok(Err(e)) => row["error"] = e.to_string().into(),
            Err(_) => row["error"] = "panic".into(),
        }
        rows.push(row);
    }
    Ok(rows)
}

/// `native` is what the library said, `actual` the part the oracle states, too.
struct Checked {
    native: Value,
    actual: Value,
    result: Value,
}

fn run(root: &Path, vector: &Value) -> Result<Checked> {
    let files = vector.items("files").map(|file| input(root, vector, file)).collect::<Result<Vec<_>>>()?;
    let profile = vector.str_at("profile").ok_or("a vector without a profile")?;
    let document = |index: usize| -> Result<Value> { Ok(parse(std::str::from_utf8(&files[index].data)?)?) };
    let (native, actual) = match profile {
        "suite" => suite(&document(0)?)?,
        "energy" => energy_of(document(0)?)?,
        "ctr" => {
            let checked = if files.len() > 1 {
                verify_document_with_keys(&document(0)?, &collect_public_keys(&document(1)?))
            } else {
                verify_document(&document(0)?)
            }.to_json();
            let actual = json!({ "status": checked["signatures"][0]["status"] });
            (checked, actual)
        }
        "cose" => {
            let keys = document(1)?;
            let key = |name| -> Result<CoseKey> { Ok(CoseKey::parse_bytes(&hex(&keys, name)?)?) };
            let checked = mcbor::verify(&files[0].data, &key("evPublicKeyCborHex")?, Some(&key("stationPublicKeyCborHex")?),
                                        &VerifyOptions::default(), true).to_json();
            let actual = json!({
                "primaryVerified": checked["primaryVerified"], "countersignatureVerified": checked["countersignatureVerified"],
            });
            (checked, actual)
        }
        "audit" => audit(&files[0].data, &vector["policy"])?,
        "ocmf" | "chargeit" | "trust" => {
            let policy = &vector["policy"];
            let mut chargy = Chargy::new(["en"]);
            if policy.obj_at("chargingSession").is_some() {
                chargy = chargy.with_validation_rules(ValidationRules::new(policy.clone()));
            }
            let outcome = chargy.verify(&files);
            let Outcome::Record(record) = &outcome else { return Err("no charge transparency record".into()) };
            let actual = record_facts(&chargy, record, profile, &policy["binding"])?;
            return Ok(Checked { native: record.json.clone(), actual, result: canonical::of(&outcome) });
        }
        _ => return Err(format!("unknown profile {profile}").into()),
    };
    Ok(Checked { native, actual, result: json!({ "kind": profile }) })
}

fn hex(owner: &Value, name: &str) -> Result<Vec<u8>> {
    Ok(from_hex(owner.str_at(name).ok_or_else(|| format!("no {name}"))?)?)
}

/// The packages come from another version of another implementation, so only
/// the findings can be the same, not the whole report.
fn audit(package: &[u8], policy: &Value) -> Result<(Value, Value)> {
    let key = |name| -> Result<Option<CoseKey>> { Ok(Some(CoseKey::parse_bytes(&hex(policy, name)?)?)) };
    let trust = PackageTrust { manifest_key: key("manifestKey")?, report_key: key("reportKey")?, ..PackageTrust::default() };
    let approved = ReplayPolicy::Approved(policy.str_at("approved").ok_or("no approved policy")?.into());
    let checked = open_package(package, &trust).and_then(|opened| Ok((opened, reproduce_package(package, &trust, &approved)?)));
    let (opened, replay) = match checked {
        Ok(checked) => checked,
        Err(error) => {
            let text = error.message();
            let failure = [
                ("evidence-manifest", "manifest-signature"), ("verification-report", "report-signature"), ("input", "input-binding"),
                ("policy", "policy"), ("decision log", "decision-log"),
            ].into_iter().find(|(part, _)| text.contains(part)).ok_or_else(|| text.to_string())?.1;
            return Ok((json!({ "error": text }), json!({ "accepted": false, "failure": failure })));
        }
    };
    let record = replay.record();
    let accepted = opened.is_report_signed && record.policy_matches() && record.findings_match();
    let native = json!({ "report": opened.report.as_json(), "differences": replay.differences });
    let reading = &opened.report.as_json()["sessions"][0]["measurements"][0]["readings"][0]["status"];
    let actual = json!({ "accepted": accepted, "reading": reading });
    Ok((native, actual))
}

fn suite(input: &Value) -> Result<(Value, Value)> {
    let (message, key, signature) = (hex(input, "message")?, hex(input, "key")?, hex(input, "signature")?);
    let ecdsa = |curve, hash: Vec<u8>| -> Result<bool> {
        let key = PublicKey::from_bytes(curve, &key)?.validated()?;
        Ok(Signature::from_der(&signature).is_ok_and(|signature| key.verify(&hash, &signature)))
    };
    let verified = match input.str_at("algorithm").ok_or("no algorithm")? {
        "ECDSA-P256" => ecdsa(Curve::Secp256r1, sha256(&message))?,
        "ECDSA-P384" => ecdsa(Curve::Secp384r1, sha384(&message))?,
        "ECDSA-P521" => ecdsa(Curve::Secp521r1, sha512(&message))?,
        name => {
            let algorithm: RawAlgorithm = name.parse()?;
            if !algorithm.is_valid_public_key(&key) || input.str_at("context").is_some_and(|context| !context.is_empty()) {
                return Err("unusable key or context".into());
            }
            algorithm.verify(&message, &signature, &key)
        }
    };
    Ok((verified.into(), json!({ "verified": verified })))
}

fn energy_of(mut session: Value) -> Result<(Value, Value)> {
    for measurement in session.get_mut("measurements").and_then(Value::as_array_mut).ok_or("no measurements")? {
        measurement["scale"] = measurement.str_at("scale").ok_or("no scale")?.parse::<i64>()?.into();
    }
    if session.get("evMeasurements").is_none() {
        let joules: Value = session.items("measurements")
            .map(|measurement| energy::delta_energy(&session, measurement).ok().map(|joules| joules.to_fixed())).collect();
        return Ok((joules.clone(), json!({ "joules": joules })));
    }
    let record = Record::new(json!({ "@id": "registers", "chargingSessions": [session] })).ok_or("no record")?;
    let record = Chargy::new(["en"]).verify_record(&record).map_err(|failure| format!("{failure:?}"))?;
    let native = record.json["chargingSessions"][0]["evVerificationResult"].clone();
    let energy = |direction: &str| native["reconciliationResult"][direction]["stationEnergy"].clone();
    let actual = json!({ "charge": energy("charge"), "discharge": energy("discharge") });
    Ok((native, actual))
}

fn record_facts(chargy: &Chargy, record: &Record, profile: &str, binding: &Value) -> Result<Value> {
    let sessions = record.json.arr_at("chargingSessions").ok_or("no sessions")?;
    let readings: Vec<&Value> = sessions.iter().flat_map(|session| session.items("measurements"))
        .flat_map(|measurement| measurement.items("values")).collect();
    let missing = || json!({ "state": "missing" });
    let each = |fact: &dyn Fn(&Value) -> Option<Value>| -> Value {
        readings.iter().map(|reading| fact(reading).unwrap_or_else(missing)).collect()
    };
    let mut facts = json!({
        "readings": each(&|reading| reading.get("value").map(|value| value.as_str().map_or_else(|| value.to_string(), Into::into).into())),
        "statuses": each(&|reading| reading["result"].get("status").cloned()),
    });
    if profile != "trust" {
        facts["digests"] = each(&|reading| reading["ocmfDocument"].str_at("hashValue")
            .or_else(|| reading["result"].str_at("sha256value")).map(|digest| digest.to_lowercase().into()));
    }
    if profile == "chargeit" {
        facts["plausible"] = match sessions[0]["verificationResult"].str_at("status") {
            Some("ValidSignature") => true.into(),
            Some("InplausibleMeasurement") => false.into(),
            status => json!({ "state": "not-evaluated", "status": status }),
        };
    }
    if profile == "trust" {
        let policy = MeterKeyPolicy::from_json(binding)?;
        let (KeySource::Bindings(bindings), now) = (&policy.source, policy.requirements.evaluated_at) else { return Err("no bindings".into()) };
        let historical = policy.requirements.association == Association::HistoricalAttestation;
        let checks = if historical {
            verify_historical_session(chargy.i18n(), &sessions[0], bindings, now)?.checks
        } else {
            vec![verify_session_with_meter_key(chargy.i18n(), &sessions[0], &bindings[0], now)]
        };
        if checks.is_empty() {
            return Err("no meter key checks".into());
        }
        facts["keyTrust"] = checks.iter().find(|check| check.status != BoundStatus::Verified)
            .map_or(if historical { "verified" } else { "current-only" }, |check| check.status.as_str()).into();
    }
    Ok(facts)
}
