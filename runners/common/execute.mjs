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

// Runs one test vector against one ChargyCore.TS build. Shared verbatim by the
// Node runner and the browser runner, so both hand Chargy exactly the same
// input in exactly the same way. No imports: the core module, the i18n
// dictionary and the file bytes are passed in.

import { executeReference } from "./reference.mjs";
import { canonicalize, canonicalError } from "./canonical.mjs";

export function mimeTypeOf(fileName) {

    const name = fileName.toLowerCase();

    if (name.endsWith(".chargy"))   return "application/chargy";
    if (name.endsWith(".ocmf"))     return "application/ocmf";
    if (name.endsWith(".json"))     return "application/json";
    if (name.endsWith(".xml"))      return "application/xml";
    if (name.endsWith(".zip"))      return "application/zip";
    if (name.endsWith(".tar.gz"))   return "application/gzip";
    if (name.endsWith(".tar.bz2"))  return "application/x-bzip2";
    if (name.endsWith(".tar"))      return "application/x-tar";
    if (name.endsWith(".pdf"))      return "application/pdf";
    if (name.endsWith(".png"))      return "image/png";
    if (name.endsWith(".jpg") ||
        name.endsWith(".jpeg"))     return "image/jpeg";
    if (name.endsWith(".svg"))      return "image/svg+xml";
    if (name.endsWith(".webp"))     return "image/webp";
    if (name.endsWith(".gif"))      return "image/gif";
    if (name.endsWith(".bmp"))      return "image/bmp";

    return "binary/octet-stream";

}

// The TS test helper reads "text" fixtures as UTF-8 and trims them before they
// reach Chargy (tests/testHelper.ts readFixture). The golden reports were made
// that way, so a text vector is handed over the same way on every platform.
export function prepareInput(vector, file, bytes) {

    if (vector.mode === "text") {
        const text = new TextDecoder("utf-8").decode(bytes).trim();
        return new TextEncoder().encode(text);
    }

    return bytes;

}

export async function executeVector(core, i18n, vector, files, validationRules) {

    const started = Date.now();

    try {

        const chargy = new core.Chargy(
                           i18n,
                           [ "en" ],
                           vector.oracle && !validationRules?.chargingSession ? undefined : validationRules ?? undefined,
                           false
                       );

        const fileInfos = files.map((file,index) => ({
                              name:  file.name,
                              type:  vector.files[index].mediaType ?? mimeTypeOf(file.name),
                              data:  prepareInput(vector, file, file.data)
                          }));

        if (vector.oracle)
            return await executeReference(core, chargy, vector, fileInfos);

        const result = await chargy.DetectAndConvertContentFormat(fileInfos);

        return {
            id:        vector.id,
            ms:        Date.now() - started,
            result:    canonicalize(core, result)
        };

    }
    catch (error) {
        if (vector.oracle) return { id:vector.id, error:String(error), result:canonicalError(error) };
        return {
            id:        vector.id,
            ms:        Date.now() - started,
            result:    canonicalError(error)
        };
    }

}
