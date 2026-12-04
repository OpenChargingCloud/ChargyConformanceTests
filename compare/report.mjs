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

// Turns a canonical result back into the golden report text of
// ChargyCore.TS tests/testHelper.ts (formatChargeDataVerificationReport) and
// ChargyCore.NET ChargyCoreTests/VerificationReport.cs, line for line, so that
// every platform can also be checked against the *.expected.txt files both
// repositories already maintain.

// JavaScript prints an absent value as "undefined", and the golden reports
// inherited exactly that.
const js = value => value === null || value === undefined ? "undefined" : String(value);

export function formatReport(result) {

    switch (result.kind) {

        case "live-link":
            return [
                "format: charge-transparency-live-link",
                "created: "        + js(result.created),
                "liveTransports: " + js(result.liveTransports)
            ].join("\n");

        case "url":
            return "url: " + js(result.url);

        case "ctr":
            break;

        case "error":
            return "error: " + result.error;

        default:
            return [
                "format: session-result",
                "status: "  + js(result.status),
                "message: " + (result.message ?? "")
            ].join("\n");

    }

    const lines = [
        "format: ctr",
        "sessions: " + result.sessions.length
    ];

    if (result.warnings.length > 0) {
        lines.push("warnings: " + result.warnings.length);
        result.warnings.forEach((warning, index) =>
            lines.push(`warning ${index + 1}: ${js(warning.level)}: ${warning.message ?? ""}`));
    }

    result.sessions.forEach((session, sessionIndex) => {

        const s = sessionIndex + 1;

        lines.push(`session ${s}: ${js(session.id)}`);
        lines.push(`session ${s} evseId: ${session.evseId ?? "unknown"}`);
        lines.push(`session ${s} meterId: ${session.meterId ?? ""}`);
        lines.push(`session ${s} status: ${session.status ?? "unknown"}`);
        lines.push(`session ${s} measurements: ${session.measurements.length}`);

        session.measurements.forEach((measurement, measurementIndex) => {

            const m = `${s}.${measurementIndex + 1}`;

            lines.push(`measurement ${m} name: ${js(measurement.name)}`);
            lines.push(`measurement ${m} obis: ${js(measurement.obis)}`);
            lines.push(`measurement ${m} status: ${measurement.status ?? "unknown"}`);
            lines.push(`measurement ${m} values: ${measurement.values.length}`);

            measurement.values.forEach((value, valueIndex) => {
                const v = `value ${m}.${valueIndex + 1}`;
                lines.push(`${v} timestamp: ${js(value.timestamp)}`);
                lines.push(`${v} value: ${js(value.value)}`);
                lines.push(`${v} signatures: ${value.signatures}`);
                lines.push(`${v} status: ${value.status ?? "unknown"}`);
            });

        });

    });

    return lines.join("\n");

}
