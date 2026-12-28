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

// Builds corpus/tampered/: charge transparency records that an application
// exported and somebody edited afterwards. The signed meter data in them is
// untouched and still verifies, but the record shows something else. No platform
// may call such a session valid. Every format also has its unedited export
// ("unchanged"), which must stay valid.
//
// The files are checked in, so the vectors do not depend on what the current
// ChargyCore.TS exports. Run this only to add changes, and review the diff.
//
//     node corpus/build-tampered.mjs [--core libs/ChargyCore.TS]

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { loadDOMParser } from "../runners/node/dom-parser.mjs";

const root       = fileURLToPath(new URL("..", import.meta.url));
const { values } = parseArgs({ options: { core: { type: "string", default: "libs/ChargyCore.TS" } } });

globalThis.DOMParser ??= await loadDOMParser();
globalThis.window    ??= { navigator: { language: "en-US" } };

const coreDir = resolve(root, values.core);
const core    = await import(pathToFileURL(join(coreDir, "dist", "node", "index.js")).href);
const i18n    = JSON.parse(readFileSync(join(coreDir, "i18n.json"), "utf8"));

const add     = (target, field, amount) => {
    target[field] = typeof target[field] === "string" ? String(Number(target[field]) + amount) : target[field] + amount;
};
const later   = value => { value.timestamp = new Date(Date.parse(value.timestamp) + 2 ** 32 * 1000).toISOString(); };

// Rename the meter wherever the record names it, so that its key is still found.
function renameMeter(record, measurement) {
    const id   = measurement.energyMeterId;
    const next = (id.startsWith("1") ? "2" : "1") + id.slice(1);
    const walk = node => {
        for (const [key, value] of Object.entries(node))
            if (key.endsWith("Document"))                       continue;
            else if (value === id)                              node[key] = next;
            else if (typeof value === "object" && value !== null) walk(value);
    };
    walk(record);
}

// A change gets the first measurement, its last reading, the session and the record.
const common = {
    "value":            (m, last)       => add(last, "value", 100),
    "time":             (m, last)       => { last.timestamp = "2035-01-01T00:00:00Z"; },
    "unit":             m               => { m.unit = m.unit === "kWh" ? "Wh" : "kWh"; },
    "scale":            m               => { m.scale = 3; },
    "obis":             m               => { m.obis = "1-0:2.8.0*255"; },
    "meter":            (m, last, s, r) => renameMeter(r, m),
    "session-meter":    (m, last, s)    => { s.meterId = "00".repeat(10); }
};
const phenomena     = { "phenomena":         m         => { m.phenomena = [{ value: "value", unit: "kWh", scale: 3 }]; } };
const alreadyScaled = { "already-scaled":    m         => { m.alreadyScaled = true; } };
const wrappedTime   = { "wrapped-time":      (m, last) => later(last) };
const wrappedIndex  = { "wrapped-seconds-index": (m, last) => add(last, "secondsIndex", 2 ** 32) };

const formats = {
    alfen:       [ "ALFEN/ALFEN-Testdata-03_SAFEXMLContainer.xml", { ...common, ...phenomena, ...alreadyScaled, ...wrappedTime, ...wrappedIndex,
        "wrapped-scale":        m => add(m, "scale", 256),
        "wrapped-pagination":   (m, last) => add(last, "paginationId", 2 ** 32) } ],
    bsm:         [ "chargeIT/bsm/bsm-ws36a-good.json", { ...common, ...alreadyScaled, ...wrappedTime,
        "wrapped-value":        (m, last) => { add(last, "RCR", 2 ** 32); add(last, "value", 2 ** 32); },
        "meter-except-signed": (m, last, s, r) => { const signed = m.values.map(value => value.MA1); renameMeter(r, m); m.values.forEach((value, i) => { value.MA1 = signed[i]; }); },
        "phenomenon-unit":      m => { m.phenomena[0].unit = "kWh"; },
        "phenomenon-scale":     m => add(m.phenomena[0], "scale", 1),
        "phenomenon-register":  m => { m.phenomena[0].value = "TotWhImp"; } } ],
    chargepoint: [ "ChargePoint/Testdata-2020-02/0024b1000002e300_2.chargy", { ...common, ...phenomena, ...alreadyScaled, ...wrappedTime,
        "additional-reading":   m => { m.values.push({ ...m.values.at(-1) }); },
        "order":                m => { m.values.reverse(); } } ],
    edl:         [ "format-audit/edl.xml", { ...common, ...phenomena, ...alreadyScaled, ...wrappedTime, ...wrappedIndex } ],
    edl40:       [ "ISA_EDL40/isa-edl-40p-ok.xml", { ...common, ...phenomena,
        "not-already-scaled":   m => { delete m.alreadyScaled; },
        "without-original":     m => { for (const value of m.values) delete value.edl40Document.raw; } } ],
    emh:         [ "chargeIT/chargeIT-Testdata-02.chargy", { ...common, ...phenomena, ...alreadyScaled, ...wrappedTime, ...wrappedIndex,
        "reading-unit":         (m, last) => { last.emhUnit.unit = "kWh"; } } ],
    mennekes:    [ "Mennekes/test1.xml", { ...common, ...phenomena, ...alreadyScaled, ...wrappedTime, ...wrappedIndex,
        "wrapped-scale":        m => add(m, "scale", 256),
        "wrapped-pagination":   (m, last) => add(last, "paginationId", 2 ** 32) } ],
    ocmf:        [ "SAFE/SAFE-Testdata-02_emptyXMLNamespace.xml", { ...common, ...phenomena,
        "value-without-document": (m, last) => { add(last, "value", 500); delete last.ocmfDocument; },
        "value-without-original": (m, last) => { add(last, "value", 500); delete last.ocmfDocument.raw; },
        "public-key-value":     m => { for (const { ocmfDocument: { publicKey } } of m.values) publicKey.value = publicKey.value.replace(/.{4}$/, end => end === "AAAA" ? "BBBB" : "AAAA"); } } ],
    pcdf:        [ "PCDF/pcdf-valid-session-01.pcdf", { ...common, ...phenomena,
        "without-original":     m => { for (const value of m.values) delete value.pcdfDocument.raw; } } ]
};

const index = [];

for (const [format, [fixture, changes]] of Object.entries(formats)) {

    const data     = new Uint8Array(readFileSync(join(coreDir, "tests", "fixtures", fixture)));
    const original = await new core.Chargy(i18n, [ "en" ], undefined, false).
                         DetectAndConvertContentFormat([{ name: fixture.split("/").at(-1), data }]);

    if (original?.chargingSessions?.[0]?.verificationResult?.status !== "ValidSignature")
        throw new Error(`${fixture} is not valid`);

    const text = JSON.stringify(original);
    mkdirSync(join(root, "corpus", "tampered", format), { recursive: true });

    for (const [change, apply] of [[ "unchanged", () => {} ], ...Object.entries(changes)]) {

        const record      = JSON.parse(text);
        const session     = record.chargingSessions[0];
        const measurement = session.measurements[0];
        apply(measurement, measurement.values.at(-1), session, record);

        const edited = JSON.stringify(record);
        if ((edited === text) !== (change === "unchanged"))
            throw new Error(`${format}/${change} changes nothing`);

        const path = `corpus/tampered/${format}/${change}.chargy`;
        writeFileSync(join(root, path), edited + "\n", "utf8");
        index.push({ id: `tampered:${format}/${change}`, path, from: fixture, valid: change === "unchanged" });

    }

}

writeFileSync(join(root, "corpus", "tampered", "index.json"), JSON.stringify(index, null, 2) + "\n", "utf8");
console.log(`corpus/tampered: ${index.length} records, ${index.filter(entry => entry.valid).length} of them unchanged`);
process.exit(0);
