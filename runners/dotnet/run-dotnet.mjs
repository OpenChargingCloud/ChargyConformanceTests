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
// works, as long as Styx and Hermod sit next to it (its projects reference
// ..\..\Styx and ..\..\Hermod).

import { execFileSync } from "node:child_process";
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
