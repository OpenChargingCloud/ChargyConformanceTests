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

// The canonical verification result.
//
// Every runner - Node, Chromium, WebKit, Electron, .NET - reduces whatever its
// Chargy returned to this one JSON shape, and only this shape is compared. It is
// deliberately the information a user sees and a court would ask about: which
// sessions, which meter, which readings, and whether each signature held. The
// fields and their order follow the golden *.expected.txt reports of
// ChargyCore.TS (tests/testHelper.ts) and ChargyCore.NET
// (ChargyCoreTests/VerificationReport.cs), so a canonical result can always be
// turned back into such a report (see compare/report.mjs).
//
// This module has no imports, so the very same file runs in Node and is bundled
// unchanged into the browser runner. The .NET runner implements the same shape
// in C# (runners/dotnet/ChargyConformanceRunner/Canonical.cs); the field names
// below are the contract between the two.
//
// {
//   kind:      "ctr" | "live-link" | "url" | "public-key" | "public-key-lookup" | "session-result" | "error",
//   // kind = "ctr"
//   warnings:  [ { level, message } ],          message = English text
//   errors:    [ message ],                     record-level errors
//   sessions:  [ {
//       id, evseId, meterId, status, errors: [code],
//       measurements: [ {
//           name, obis, status,
//           values: [ { timestamp, value, signatures, status, errors: [code] } ]
//       } ],
//       ev: { status, electricVehicleId, vehicleResolved, findings: [code], ... } | null
//   } ],
//   // kind = "live-link"
//   created, liveTransports,
//   // kind = "url"
//   url,
//   // kind = "session-result"
//   status, message,
//   // kind = "error"
//   error
// }

export const CANONICAL_VERSION = 3;

function englishText(text) {

    if (text === undefined || text === null)
        return null;

    if (typeof text === "string")
        return text;

    if (typeof text === "object") {
        if (typeof text.en === "string" && text.en.length > 0)
            return text.en;
        for (const value of Object.values(text))
            if (typeof value === "string")
                return value;
    }

    return String(text);

}

function stringOrNull(value) {
    return value === undefined || value === null
               ? null
               : String(value);
}

// JavaScript prints an absent property as "undefined", and the golden reports
// inherited that; null keeps the distinction without the accident.
function numberText(value) {

    if (value === undefined || value === null)
        return null;

    // decimal.js, number and bigint all know how to print themselves; the TS
    // golden reports use exactly this.
    return value.toString();

}

function canonicalEV(ev) {

    if (ev === undefined || ev === null)
        return null;

    // The full result travels along for diagnostics, but only the parts below
    // are compared: they are what the GUI shows, and they are made of strings
    // and enums, so number formatting cannot make two equal results differ.
    const statusesOf = list => (list ?? []).map(entry => entry?.status ?? null);

    return {
        status:                 stringOrNull(ev.status),
        electricVehicleId:      stringOrNull(ev.electricVehicleId),
        vehicleResolved:        ev.vehicleResolved ?? null,
        stationToMeterOffset:   stringOrNull(ev.stationToMeterOffset),
        clockComparisons:       statusesOf(ev.clockComparisonResults),
        evMeasurements:         statusesOf(ev.evMeasurementResults),
        evConfirmations:        statusesOf(ev.evConfirmationResults),
        scheduledReadings:      statusesOf(ev.scheduledReadingResults),
        controlPilot:           stringOrNull(ev.controlPilotResult?.status),
        reconciliation:         stringOrNull(ev.reconciliationResult?.status),
        // "severity:code" - the details are prose for humans and may be worded
        // differently by each implementation.
        findings:               (ev.findings ?? []).map(finding => `${finding?.severity ?? "?"}:${finding?.code ?? "?"}`)
    };

}

function canonicalPublicKey(publicKey) {

    const algorithm = publicKey?.algorithm;

    return {
        algorithm:  typeof algorithm === "string"
                        ? algorithm
                        : stringOrNull(algorithm?.name ?? algorithm?.oid),
        value:      stringOrNull(publicKey?.value)?.toLowerCase() ?? null
    };

}

export function canonicalize(core, result) {

    if (result === undefined || result === null)
        return { kind: "error", error: "no result" };

    if (typeof core.IsAChargeTransparencyLiveLink === "function" && core.IsAChargeTransparencyLiveLink(result))
        return {
            kind:            "live-link",
            created:         stringOrNull(result.created),
            liveTransports:  (result.liveTransports ?? []).length
        };

    if (typeof core.IsAURL === "function" && core.IsAURL(result))
        return {
            kind: "url",
            url:  stringOrNull(result.url)
        };

    const isCTR = typeof core.IsAChargeTransparencyRecord === "function" && core.IsAChargeTransparencyRecord(result);

    // A public key file on its own verifies nothing; what matters is that every
    // platform reads the same key out of it. Checked after the record test: a
    // record that embeds its keys looks like a key lookup, too.
    if (!isCTR && typeof core.IsAPublicKeyLookup === "function" && core.IsAPublicKeyLookup(result))
        return {
            kind:        "public-key-lookup",
            publicKeys:  (result.publicKeys ?? []).map(canonicalPublicKey)
        };

    if (!isCTR && typeof core.IsAPublicKey === "function" && core.IsAPublicKey(result))
        return {
            kind:        "public-key",
            ...canonicalPublicKey(result)
        };

    if (!isCTR)
        return {
            kind:     "session-result",
            status:   stringOrNull(result.status),
            message:  englishText(result.message)
        };

    const sessions = result.chargingSessions ?? [];

    return {
        kind:      "ctr",
        warnings:  (result.warnings ?? []).map(warning => ({
                       level:    stringOrNull(warning.level),
                       message:  englishText(warning.message)
                   })),
        errors:    (result.errors ?? []).map(error => englishText(error?.message ?? error)),
        sessions:  sessions.map(session => {

            const measurements = session.measurements ?? [];

            return {
                id:            stringOrNull(session["@id"]),
                evseId:        stringOrNull(session.EVSEId),
                meterId:       stringOrNull(session.meterId ?? measurements[0]?.energyMeterId),
                status:        stringOrNull(session.verificationResult?.status),
                errors:        (session.verificationResult?.errors ?? []).map(error => stringOrNull(error?.code)),
                measurements:  measurements.map(measurement => ({
                    name:    stringOrNull(measurement.name),
                    obis:    stringOrNull(measurement.obis),
                    status:  stringOrNull(measurement.verificationResult?.status),
                    values:  (measurement.values ?? []).map(value => ({
                        timestamp:   stringOrNull(value.timestamp),
                        value:       numberText(value.value),
                        signatures:  (value.signatures ?? []).length,
                        status:      stringOrNull(value.result?.status),
                        errors:      (value.result?.errors ?? []).map(error => stringOrNull(error?.code))
                    }))
                })),
                ev:            canonicalEV(session.evVerificationResult)
            };

        })
    };

}

export function canonicalError(error) {
    return {
        kind:  "error",
        error: String(error?.message ?? error)
    };
}
