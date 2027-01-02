/*
 * Copyright (c) 2018-2027 GraphDefined GmbH <achim.friedland@graphdefined.com>
 * This file is part of Chargy Conformance Tests
 *
 * Licensed under the Affero GPL license, Version 3.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.gnu.org/licenses/agpl.html
 */

//! The canonical result. `runners/common/canonical.mjs` describes the shape,
//! this is its twin for ChargyCore.RS.

use chargy_core::json::{json, text_of, JsonExt, Value};
use chargy_core::model::algorithm_name;
use chargy_core::{Outcome, Record};

pub fn error(message: &str) -> Value {
    json!({ "kind": "error", "error": message })
}

pub fn of(outcome: &Outcome) -> Value {
    match outcome {
        Outcome::Unrecognized => error("no result"),
        Outcome::LiveLink(link) => json!({
            "kind": "live-link",
            "created": text(link, "created"),
            "liveTransports": link.items("liveTransports").len(),
        }),
        Outcome::Url(url) => json!({ "kind": "url", "url": text(url, "url") }),
        Outcome::PublicKeys(lookup) => json!({
            "kind": "public-key-lookup",
            "publicKeys": lookup.items("publicKeys").map(public_key).collect::<Vec<_>>(),
        }),
        Outcome::PublicKey(key) => {
            let key = public_key(key);
            json!({ "kind": "public-key", "algorithm": key["algorithm"], "value": key["value"] })
        }
        Outcome::Failed(result) => {
            let result = result.to_json();
            json!({ "kind": "session-result", "status": text(&result, "status"), "message": english(result.get("message")) })
        }
        Outcome::Record(record) => self::record(record),
    }
}

fn text(value: &Value, key: &str) -> Option<String> {
    text_of(value.get(key))
}

fn english(message: Option<&Value>) -> Option<String> {
    let message = message.filter(|m| !m.is_null())?;
    let Some(texts) = message.as_object() else { return text_of(Some(message)) };
    texts.get("en").and_then(Value::as_str).filter(|t| !t.is_empty())
        .or_else(|| texts.values().find_map(Value::as_str)).map(str::to_string)
}

fn public_key(key: &Value) -> Value {
    let algorithm = key.get("algorithm");
    json!({
        "algorithm": algorithm_name(algorithm).or_else(|| algorithm?.str_at("oid")),
        "value": text(key, "value").map(|v| v.to_lowercase()),
    })
}

fn status(value: &Value, result: &str) -> Option<String> {
    text(value.get(result)?, "status")
}

fn codes(value: &Value, result: &str) -> Vec<Option<String>> {
    value.get(result).into_iter().flat_map(|result| result.items("errors")).map(|error| text(error, "code")).collect()
}

fn record(record: &Record) -> Value {
    json!({
        "kind": "ctr",
        "warnings": record.warnings().iter()
            .map(|w| json!({ "level": text(w, "level"), "message": english(w.get("message")) })).collect::<Vec<_>>(),
        "errors": record.errors().iter().map(|e| english(e.get("message").or(Some(e)))).collect::<Vec<_>>(),
        "sessions": record.sessions().map(|s| session(s.json)).collect::<Vec<_>>(),
    })
}

fn session(session: &Value) -> Value {
    json!({
        "id": text(session, "@id"),
        "evseId": text(session, "EVSEId"),
        "meterId": text(session, "meterId").or_else(|| text(session.items("measurements").next()?, "energyMeterId")),
        "status": status(session, "verificationResult"),
        "errors": codes(session, "verificationResult"),
        "measurements": session.items("measurements").map(|measurement| json!({
            "name": text(measurement, "name"),
            "obis": text(measurement, "obis"),
            "status": status(measurement, "verificationResult"),
            "values": measurement.items("values").map(|value| json!({
                "timestamp": text(value, "timestamp"),
                "value": text(value, "value"),
                "signatures": value.items("signatures").len(),
                "status": status(value, "result"),
                "errors": codes(value, "result"),
            })).collect::<Vec<_>>(),
        })).collect::<Vec<_>>(),
        "ev": session.get("evVerificationResult").filter(|ev| !ev.is_null()).map(ev),
    })
}

fn ev(ev: &Value) -> Value {
    let statuses = |list: &str| ev.items(list).map(|entry| text(entry, "status")).collect::<Vec<_>>();
    json!({
        "status": text(ev, "status"),
        "electricVehicleId": text(ev, "electricVehicleId"),
        "vehicleResolved": ev.get("vehicleResolved"),
        "stationToMeterOffset": text(ev, "stationToMeterOffset"),
        "clockComparisons": statuses("clockComparisonResults"),
        "evMeasurements": statuses("evMeasurementResults"),
        "evConfirmations": statuses("evConfirmationResults"),
        "scheduledReadings": statuses("scheduledReadingResults"),
        "controlPilot": status(ev, "controlPilotResult"),
        "reconciliation": status(ev, "reconciliationResult"),
        "findings": ev.items("findings").map(|finding| {
            let part = |key| text(finding, key).unwrap_or_else(|| "?".into());
            format!("{}:{}", part("severity"), part("code"))
        }).collect::<Vec<_>>(),
    })
}
