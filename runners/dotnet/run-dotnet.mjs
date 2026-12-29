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

// Builds the .NET runner against a ChargyCore.NET checkout and runs the corpus.
//
//     node runners/dotnet/run-dotnet.mjs [--platform dotnet] [--chargycore-net <dir>] [--filter <regex>]
//
// --chargycore-net defaults to the libs/ChargyCore.NET submodule. Any other checkout
// works, as long as the repositories its projects reference sit next to it:
// Styx, Hermod, TOTP.NET, COSE.NET, DCC.NET and MetrologicalCBOR.NET.

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const root = fileURLToPath(new URL("../..", import.meta.url));

const { values } = parseArgs({
    options: {
        "platform":        { type: "string", default: "dotnet" },
        "chargycore-net":  { type: "string", default: "libs/ChargyCore.NET" },
        "reference": { type:"boolean" },
        "filter":          { type: "string" },
        "out":             { type: "string" }
    }
});

const project   = join(root, "runners", "dotnet", "ChargyConformanceRunner", "ChargyConformanceRunner.csproj");
const coreDir   = resolve(root, values["chargycore-net"]);
// Styx, COSE.NET and DCC.NET must all use the same MetrologicalCBOR assembly;
// COSE.NET would otherwise take the copy in its own submodule.
const cborProject = join(coreDir, "..", "MetrologicalCBOR.NET", "MetrologicalCBOR", "MetrologicalCBOR.csproj");
if (existsSync(cborProject)) process.env.MetrologicalCBORProject ??= cborProject;

const outputDir = join(root, "runners", "dotnet", "ChargyConformanceRunner", "bin", values.platform);

execFileSync("dotnet", [ "build", project, "-c", "Release", "-nologo", "-v", "quiet",
                         "--disable-build-servers", "-m:1",
                         ...(values.reference || process.env.CHARGY_OFFLINE ? ["--no-restore"] : []),
                         `-p:ChargyCoreNETDir=${coreDir}`, "-o", outputDir ],
             { stdio: [ "ignore", "inherit", "inherit" ], env: { ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT:"1" } });

execFileSync("dotnet", [ join(outputDir, "chargy-conformance-runner.dll"),
                         "--root", root, "--platform", values.platform,
                         ...(values.reference ? ["--reference","true"] : []),
                         ...(values.filter ? [ "--filter", values.filter ] : []),
                         ...(values.out    ? [ "--out",    values.out    ] : []) ],
             { stdio: [ "ignore", "inherit", "inherit" ] });
