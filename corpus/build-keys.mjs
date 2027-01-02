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

// Builds corpus/keys/: documents together with separate public key files, and
// OCMF records with keys that cannot be used, and OCMF signatures that cannot be
// checked. Here it is known which key signed which document, so every case states
// the right answer itself. It does not come from the output of a Core.
//
// The documents are signed with new keys, and the private keys are not kept.
// Files that exist are therefore never written again. New cases can use them, a
// new document needs a new meter.
//
//     node corpus/build-keys.mjs [--core libs/ChargyCore.TS]      (Node.js >= 24)

import { generateKeyPairSync, sign } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { gzipSync } from "node:zlib";
import { loadDOMParser } from "../runners/node/dom-parser.mjs";

const root       = fileURLToPath(new URL("..", import.meta.url));
const { values } = parseArgs({ options: { core: { type: "string", default: "libs/ChargyCore.TS" } } });
const coreDir    = resolve(root, values.core);

const fixtures   = "libs/ChargyCore.TS/tests/fixtures/";
const pool       = "corpus/keys/files/";
const fixture    = name => readFileSync(join(coreDir, "tests", "fixtures", name));
mkdirSync(join(root, pool), { recursive: true });

// --- Files --------------------------------------------------------------------

// All files of a group belong together, as they are made with the same keys.
function group(names, build) {
    const missing = names.filter(name => !existsSync(join(root, pool, name)));
    if (missing.length === 0)
        return;
    if (missing.length < names.length)
        throw new Error(`Only some files of a group exist, missing: ${missing.join(", ")}`);
    const files = build();
    for (const name of names)
        writeFileSync(join(root, pool, name), files[name]);
}

function meter(serial, curve, algorithm, hash) {
    const { privateKey, publicKey } = curve === "ed25519" ? generateKeyPairSync("ed25519") : generateKeyPairSync("ec", { namedCurve: curve });
    const payload = stop => JSON.stringify({
        FV: "1.0", GI: "GW", GS: "GW-1", GV: "1.0", PG: "T1", MV: "Test", MM: "Meter", MS: serial, MF: "1.0", IS: true, IT: "NONE", ID: "",
        RD: [{ TM: "2026-01-01T10:00:00,000+0100 S", TX: "B", RV: 1,    RI: "01-00:01.08.00*FF", RU: "kWh", ST: "G" },
             { TM: "2026-01-01T10:30:00,000+0100 S", TX: "E", RV: stop, RI: "01-00:01.08.00*FF", RU: "kWh", ST: "G" }]
    });
    return {
        document: (stop, signedStop = stop) =>
            `OCMF|${payload(stop)}|${JSON.stringify({ SA: algorithm, SD: sign(hash, Buffer.from(payload(signedStop)), privateKey).toString("hex") })}`,
        key: publicKey.export({ type: "spki", format: "der" }).toString("hex")
    };
}

function tarGz(files) {
    const blocks = [];
    for (const [name, text] of Object.entries(files)) {
        const data   = Buffer.from(text);
        const header = Buffer.alloc(512);
        for (const [value, offset] of [[name, 0], ["0000644\0", 100], ["0000000\0", 108], ["0000000\0", 116],
                                       [data.length.toString(8).padStart(11, "0") + "\0", 124], ["00000000000\0", 136],
                                       ["        0", 148], ["ustar\x0000", 257]])
            header.write(value, offset);
        header.write(header.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, "0") + "\0 ", 148);
        blocks.push(header, data, Buffer.alloc((512 - data.length % 512) % 512));
    }
    return gzipSync(Buffer.concat([ ...blocks, Buffer.alloc(1024) ]));
}

group([ "a.ocmf", "a-second.ocmf", "a-changed.ocmf", "b.ocmf", "c.ocmf", "d.ocmf", "a.key", "b.key", "c.key", "d.key",
        "own-keys-1.tar.gz", "own-keys-2.tar.gz", "swapped-keys-1.tar.gz", "swapped-keys-2.tar.gz" ], () => {
    const a = meter("A", "prime256v1", "ECDSA-secp256r1-SHA256", "sha256");
    const b = meter("B", "secp384r1",  "ECDSA-secp384r1-SHA384", "sha384");
    const c = meter("C", "ed25519",    "EdDSA-Ed25519",          null);
    const d = meter("D", "prime256v1", "ECDSA-secp256r1-SHA256", "sha256");
    const [aDocument, dDocument] = [a.document(2), d.document(2)];
    return {
        "a.ocmf": aDocument, "a-second.ocmf": a.document(3), "a-changed.ocmf": a.document(9, 2),
        "b.ocmf": b.document(2), "c.ocmf": c.document(2), "d.ocmf": dDocument,
        "a.key": a.key, "b.key": b.key, "c.key": c.key, "d.key": d.key,
        "own-keys-1.tar.gz":     tarGz({ "a.ocmf": aDocument, "publicKey.txt":   a.key }),
        "own-keys-2.tar.gz":     tarGz({ "d.ocmf": dDocument, "publicKey.txt":   d.key }),
        "swapped-keys-1.tar.gz": tarGz({ "a.ocmf": aDocument, "d_publicKey.txt": d.key }),
        "swapped-keys-2.tar.gz": tarGz({ "d.ocmf": dDocument, "a_publicKey.txt": a.key })
    };
});

// Two keys and 1000 (1001) possible documents are 2000 (2002) attempts.
group([ "999-documents.ocmf", "1000-documents.ocmf" ], () => ({
    "999-documents.ocmf": "OCMF|".repeat(999), "1000-documents.ocmf": "OCMF|".repeat(1000)
}));

// The document of meter A with signatures that cannot be checked.
const signatures = {
    "unknown-algorithm-no-der":  [ { SA: "RSA-PSS-2048",           SD: "aabb" },                              "UnknownSignatureFormat" ],
    "unknown-algorithm-der":     [ { SA: "RSA-PSS-2048",           SD: "3006020101020101" },                  "UnknownSignatureFormat" ],
    "unknown-encoding-no-der":   [ { SA: "ECDSA-secp256r1-SHA256", SD: "aabb",             SE: "rot13" },     "UnknownSignatureFormat" ],
    "unknown-encoding-der":      [ { SA: "ECDSA-secp256r1-SHA256", SD: "3006020101020101", SE: "rot13" },     "UnknownSignatureFormat" ],
    "unknown-encoding-eddsa":    [ { SA: "EdDSA-Ed25519",          SD: "aabb",             SE: "rot13" },     "UnknownSignatureFormat" ],
    "unknown-encoding-composite":[ { SA: "MLDSA44-Ed25519-SHA512", SD: "aabb",             SE: "rot13" },     "InvalidSignature" ],
    "no-der":                    [ { SA: "ECDSA-secp256r1-SHA256", SD: "aabb" },                              "InvalidSignature" ]
};
group(Object.keys(signatures).map(name => `signature-${name}.ocmf`), () => {
    const [ , aPayload ] = readFileSync(join(root, pool, "a.ocmf"), "utf8").split("|");
    return Object.fromEntries(Object.entries(signatures).map(([name, [signature]]) =>
        [ `signature-${name}.ocmf`, `OCMF|${aPayload}|${JSON.stringify(signature)}` ]));
});

// The right signatures of the meters A (ECDSA) and C (Ed25519) in other notations.
// Only what belongs to the encoding is read. White space is allowed around the
// signature, in Base64 also within it. Each entry: SD, SE, whether it can be read.
const notations = hex => {
    const bytes  = Buffer.from(hex, "hex");
    const base64 = bytes.toString("base64");
    return {
        "hex-capital-letters":        [ hex.toUpperCase(),                                   "HEX",     true  ],
        "hex-empty-encoding":         [ hex,                                                 "",        true  ],
        "hex-white-space-around":     [ ` \t${hex}\r\n`,                                     undefined, true  ],
        "base64":                     [ base64,                                              "base64",  true  ],
        "base64-white-space-around":  [ `\n${base64} `,                                      "Base64",  true  ],
        "base64-several-lines":       [ base64.replace(/.{64}/g, "$&\r\n"),                  "base64",  true  ],
        "hex-letters-behind":         [ hex + "ZZ",                                          undefined, false ],
        "hex-digit-behind":           [ hex + "a",                                           undefined, false ],
        "hex-space-within":           [ hex.slice(0, 20) + " " + hex.slice(20),              undefined, false ],
        "hex-prefix":                 [ "0x" + hex,                                          "hex",     false ],
        "hex-no-break-space-behind":  [ hex + "\u00a0",                                      undefined, false ],
        "base64-without-encoding":    [ base64,                                              undefined, false ],
        "base64-character-within":    [ base64.slice(0, 20) + "!" + base64.slice(20),        "base64",  false ],
        "base64-characters-behind":   [ base64 + "!!",                                       "base64",  false ],
        "base64-wrong-padding":       [ base64.endsWith("=") ? base64.replace(/=+$/, "") : base64 + "=", "base64", false ],
        "base64-url-alphabet":        [ base64.slice(0, 20) + "-_" + base64.slice(22),       "base64",  false ],
        "list-of-bytes":              [ [ ...bytes ],                                        undefined, false ],
        "list-of-bytes-base64":       [ [ ...bytes ],                                        "base64",  false ],
        "number":                     [ 5,                                                   undefined, false ],
        "object":                     [ { value: hex },                                      undefined, false ],
        "null":                       [ null,                                                undefined, false ],
        "empty":                      [ "",                                                  undefined, false ],
        "only-white-space":           [ " \n",                                               "base64",  false ]
    };
};
const notationOf = (meter, name) => `notation-${meter}-${name}.ocmf`;
for (const meter of [ "a", "c" ])
    group(Object.keys(notations("")).map(name => notationOf(meter, name)), () => {
        const [ , ownPayload, signature ] = readFileSync(join(root, pool, `${meter}.ocmf`), "utf8").split("|");
        const { SA, SD: hex } = JSON.parse(signature);
        return Object.fromEntries(Object.entries(notations(hex)).map(([name, [SD, SE]]) =>
            [ notationOf(meter, name), `OCMF|${ownPayload}|${JSON.stringify({ SA, SD, SE })}` ]));
    });

const pcdf = "PCDF/pcdf-valid-session-01.pcdf";
group([ "pcdf.key" ], () => ({
    "pcdf.key": "3059301306072a8648ce3d020106082a8648ce3d030107034200" + /\(PK:([0-9A-Fa-f]+)\)/.exec(fixture(pcdf).toString())[1]
}));

const chargePoint = "ChargePoint/Testdata-secp256r1/1/compressed/";
const payload     = chargePoint + "0024b10000027b29_1_121708795_payload.FLAT_SESSION.tar.bz2";
const pem         = chargePoint + "0024b10000027b29_1-publicKey.pem";
group([ "chargepoint-this-evse.key.chargy", "chargepoint-other-evse.key.chargy", "chargepoint-no-point.key.chargy" ], () => {
    const point = Buffer.from(fixture(pem).toString().replace(/-----[^-]+-----|\s/g, ""), "base64").subarray(-65).toString("hex");
    const key   = (value, subject) => JSON.stringify({ "@id": "key", "@context": "https://open.charging.cloud/contexts/publicKey+json",
                                                       ...(subject ? { subject } : {}), algorithm: "secp256r1", value }) + "\n";
    return {
        "chargepoint-this-evse.key.chargy":  key(point, { EVSEId: "0024b10000027b29_1" }),
        "chargepoint-other-evse.key.chargy": key(point, { EVSEId: "0024b10000027b29_2" }),
        "chargepoint-no-point.key.chargy":   key("04" + "00".repeat(10) + point.slice(22))
    };
});

// Exported records. Only the key in them is replaced.
const bet        = "OCMF/BET_TariffTextExtension/001/001-01_";
const algorithms = { "ed25519": "Ed25519", "ed448": "Ed448", "ml-dsa-44": "ML-DSA-44" };
const keyTable   = {
    "usable":       [ key => key,       "hex",    "ValidSignature" ],
    "wrong-length": [ () => "aabb",     "hex",    "InvalidPublicKey",       "Verification_PublicKeyDecodingFailed" ],
    "no-hex":       [ () => "?!",       "hex",    "UnknownPublicKeyFormat", "Verification_PublicKeyDecodingFailed" ],
    "no-base64":    [ () => "?!",       "base64", "UnknownPublicKeyFormat", "Verification_PublicKeyDecodingFailed" ],
    "no-encoding":  [ () => "?!",       null,     "UnknownPublicKeyFormat", "Verification_PublicKeyDecodingFailed" ],
    "empty":        [ () => "",         "hex",    "PublicKeyNotFound" ]
};
const recordOf   = (algorithm, key) => `key-${algorithm}-${key}.chargy`;
const sources    = { "ecdsa": [ "a.ocmf", "a.key" ], ...Object.fromEntries(Object.keys(algorithms).map(algorithm => [ algorithm, null ])) };
const allRecords = Object.keys(sources).flatMap(algorithm => Object.keys(keyTable).map(key => recordOf(algorithm, key)));

if (allRecords.some(name => !existsSync(join(root, pool, name)))) {

    globalThis.DOMParser ??= await loadDOMParser();
    globalThis.window    ??= { navigator: { language: "en-US" } };
    const core = await import(pathToFileURL(join(coreDir, "dist", "node", "index.js")).href);
    const i18n = JSON.parse(readFileSync(join(coreDir, "i18n.json"), "utf8"));

    for (const [algorithm, own] of Object.entries(sources)) {
        const [document, key] = own ? own.map(name => readFileSync(join(root, pool, name), "utf8"))
                                    : [ ".ocmf", ".publicKey.hex" ].map(end => fixture(bet + algorithms[algorithm] + end).toString().trim());
        const record = await new core.OCMF(new core.Chargy(i18n, [ "en" ], undefined, false)).TryToParseOCMFDocument(document, key, "hex");
        if (record?.chargingSessions?.[0]?.measurements?.[0]?.values[0]?.result?.status !== "ValidSignature")
            throw new Error(`The ${algorithm} document is not valid`);
        group(Object.keys(keyTable).map(name => recordOf(algorithm, name)), () => Object.fromEntries(Object.entries(keyTable).map(([name, [change, encoding]]) => {
            const edited = JSON.parse(JSON.stringify(record));
            for (const { ocmfDocument } of edited.chargingSessions[0].measurements.flatMap(measurement => measurement.values)) {
                ocmfDocument.publicKey = change(key);
                if (encoding === null) delete ocmfDocument.publicKeyEncoding;
                else                   ocmfDocument.publicKeyEncoding = encoding;
            }
            return [ recordOf(algorithm, name), JSON.stringify(edited) + "\n" ];
        })));
    }

}

// --- Cases ----------------------------------------------------------------------

// One answer per session: the status, then the error codes.
const valid    = "ValidSignature";
const missing  = "PublicKeyNotFound";
const noKeyFit = "Verification_NoSuppliedKeyFits";
const refused  = "InvalidSignature Verification_SignatureMismatch";
const unusable = "InvalidPublicKey Verification_PublicKeyDecodingFailed";
// The second error says that several keys were tried. With a single one it would say
// nothing new. A ChargePoint payload always has it, as it has no other error.
const severalKeys = answer => answer.replace(" ", ` ${noKeyFit} `);

const cases = {};
const add   = (id, files, ...sessions) => { cases[id] = { files, sessions }; };
const own   = name => [ name, name ];

// Every key has a name that points to another document.
const documents  = [ own("a.ocmf"), own("b.ocmf"), own("c.ocmf") ];
const wrongNames = [[ "publicKey.txt", "c.key" ], [ "b_publicKey.txt", "a.key" ], [ "other-public-key.txt", "b.key" ], [ "a_publicKey.txt", "d.key" ]];
add("ocmf/documents-first",            [ ...documents, ...wrongNames ],                                   valid, valid, valid);
add("ocmf/keys-first",                 [ ...wrongNames, ...documents ],                                   valid, valid, valid);
add("ocmf/keys-reversed",              [ ...wrongNames.toReversed(), ...documents.toReversed() ],         valid, valid, valid);
for (const [id, name] of [[ "unnamed", "publicKey.txt" ], [ "named-after-one", "a_publicKey.txt" ], [ "named-after-none", "meter_publicKey.txt" ]])
    add(`ocmf/one-key-two-documents-${id}`, [ own("a.ocmf"), own("a-second.ocmf"), [ name, "a.key" ]],    valid, valid);
add("ocmf/two-keys-with-one-name",     [ own("a.ocmf"), [ "1/a_publicKey.txt", "d.key" ], [ "2/a_publicKey.txt", "a.key" ]], valid);
add("ocmf/no-key",                     [ own("a.ocmf"), own("b.ocmf") ],                                  missing, missing);
add("ocmf/changed-with-its-key",       [[ "a.ocmf", "a-changed.ocmf" ], [ "a_publicKey.txt", "a.key" ]],  refused);
add("ocmf/changed-beside-unchanged",   [ own("a-changed.ocmf"), own("b.ocmf"), [ "1_publicKey.txt", "a.key" ], [ "2_publicKey.txt", "b.key" ]], severalKeys(refused), valid);
add("ocmf/changed-other-algorithm-last",  [ own("a-changed.ocmf"), [ "1_publicKey.txt", "a.key" ], [ "2_publicKey.txt", "b.key" ]], severalKeys(refused));
add("ocmf/changed-other-algorithm-first", [ own("a-changed.ocmf"), [ "1_publicKey.txt", "b.key" ], [ "2_publicKey.txt", "a.key" ]], severalKeys(refused));
add("ocmf/foreign-key",                [ own("a.ocmf"), [ "a_publicKey.txt", "d.key" ]],                  refused);
add("ocmf/foreign-key-other-algorithm",[ own("a.ocmf"), [ "a_publicKey.txt", "b.key" ]],                  unusable);
add("ocmf/foreign-keys-other-algorithms", [ own("a.ocmf"), [ "b_publicKey.txt", "b.key" ], [ "c_publicKey.txt", "c.key" ]], severalKeys(unusable));
add("ocmf/archives-own-keys",          [ own("own-keys-1.tar.gz"), own("own-keys-2.tar.gz") ],            valid, valid);
add("ocmf/archives-swapped-keys",      [ own("swapped-keys-1.tar.gz"), own("swapped-keys-2.tar.gz") ],    refused, refused);

// Above 2000 attempts only the key with the name of the document is used.
const many = (count, name) => [ own("a.ocmf"), own(`${count}-documents.ocmf`), [ "x_publicKey.txt", "d.key" ], [ name, "a.key" ]];
add("ocmf/2000-attempts",              many(999,  "other_publicKey.txt"),                                 valid);
add("ocmf/2002-attempts-other-name",   many(1000, "other_publicKey.txt"),                                 missing);
add("ocmf/2002-attempts-same-name",    many(1000, "a_publicKey.txt"),                                     valid);

for (const algorithm of Object.keys(sources))
    for (const [key, [, , ...answer]] of Object.entries(keyTable))
        add(`ocmf-key/${algorithm}-${key}`, [ own(recordOf(algorithm, key)) ], answer.join(" "));

for (const [name, [, status]] of Object.entries(signatures)) {
    const answer = `${status} Verification_${status === "InvalidSignature" ? "SignatureMalformed" : status}`;
    const file   = own(`signature-${name}.ocmf`);
    add(`ocmf-signature/${name}`,                 [ file ],                                                answer);
    add(`ocmf-signature/${name}-with-its-key`,    [ file, [ "publicKey.txt", "a.key" ]],                  answer);
}

for (const meter of [ "a", "c" ])
    for (const [name, [, , readable]] of Object.entries(notations("")))
        add(`ocmf-notation/${meter}-${name}`,     [ own(notationOf(meter, name)), [ "publicKey.txt", `${meter}.key` ]],
            readable ? valid : "InvalidSignature Verification_SignatureMalformed");

// A PCDF document contains its key. A file with its name is compared with it.
const pcdfFile = [ "a.pcdf", fixtures + pcdf ];
add("pcdf/foreign-key",                [ pcdfFile, [ "b_publicKey.txt", "a.key" ]],                       valid);
add("pcdf/own-key",                    [ pcdfFile, [ "a_publicKey.txt", "pcdf.key" ]],                    valid);
add("pcdf/foreign-key-with-its-name",  [ pcdfFile, [ "a_publicKey.txt", "a.key" ]]);

const payloadFile = [ "payload.tar.bz2", fixtures + payload ];
const rightKey    = [ "key.pem", fixtures + pem ];
const foreignKeys = [[ "0024b10000027b29_1-publicKey.txt", "a.key" ], [ "b_publicKey.txt", "b.key" ], [ "c_publicKey.txt", "c.key" ]];
const noPoint     = [ "broken.chargy", "chargepoint-no-point.key.chargy" ];
add("chargepoint/key",                 [ payloadFile, rightKey ],                                         valid);
add("chargepoint/foreign-keys-first",  [ ...foreignKeys, rightKey, payloadFile ],                         valid);
add("chargepoint/foreign-keys-last",   [ payloadFile, rightKey, ...foreignKeys ],                         valid);
add("chargepoint/foreign-key-only",    [ payloadFile, foreignKeys[0] ],                                   `InvalidSignature ${noKeyFit}`);
add("chargepoint/broken-key-first",    [ noPoint, rightKey, payloadFile ],                                valid);
add("chargepoint/broken-key-only",     [ payloadFile, noPoint ],                                          "InvalidSignature");
add("chargepoint/this-evse",           [ payloadFile, [ "key.chargy", "chargepoint-this-evse.key.chargy" ]],  valid);
add("chargepoint/other-evse",          [ payloadFile, [ "key.chargy", "chargepoint-other-evse.key.chargy" ]], missing);
add("chargepoint/other-algorithm",     [ payloadFile, foreignKeys[2] ],                                   missing);

const index = Object.entries(cases).map(([id, { files, sessions }]) => ({
    id:    `keys:${id}`,
    files: files.map(([name, file]) => ({ name, path: file.includes("/") ? file : pool + file })),
    sessions
}));

writeFileSync(join(root, "corpus", "keys", "index.json"), JSON.stringify(index, null, 2) + "\n", "utf8");
console.log(`corpus/keys: ${index.length} cases`);
process.exit(0);
