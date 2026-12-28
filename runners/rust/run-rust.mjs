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

// Builds the Rust runner against ChargyCore.RS and runs the corpus.
//
//     node runners/rust/run-rust.mjs [--platform rust] [--chargycore-rs <dir>] [--filter <regex>] [--reference]
//
// --chargycore-rs defaults to the libs/ChargyCore.RS submodule. Any other
// checkout works, too.

import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const root = fileURLToPath(new URL("../..", import.meta.url));

const { values } = parseArgs({
    options: {
        "platform":       { type: "string", default: "rust" },
        "chargycore-rs":  { type: "string" },
        "filter":         { type: "string" },
        "reference":      { type: "boolean" },
        "out":            { type: "string" }
    }
});

const manifest = join(root, "runners", "rust", "Cargo.toml");

// "cargo run" keeps building and running in one step, so an old build can never
// be tested by mistake.
execFileSync("cargo", [ "run", "--release", "--quiet", "--manifest-path", manifest,
                        ...(process.env.CHARGY_OFFLINE ? [ "--offline" ] : []),
                        ...(values["chargycore-rs"]
                                ? [ "--config", `paths=[${JSON.stringify(resolve(root, values["chargycore-rs"]))}]` ]
                                : []),
                        "--",
                        "--root", root, "--platform", values.platform,
                        ...(values.reference ? [ "--reference", "true" ] : []),
                        ...(values.filter ? [ "--filter", values.filter ] : []),
                        ...(values.out    ? [ "--out",    values.out    ] : []) ],
             { stdio: [ "ignore", "inherit", "inherit" ] });
