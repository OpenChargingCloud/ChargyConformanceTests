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

//! Runs corpus/manifest.json against ChargyCore.RS and writes the canonical
//! results, exactly like runners/node/run-core.mjs does for ChargyCore.TS.
//!
//!     chargy-conformance-runner --root <repo> [--platform rust] [--filter regex] [--out file] [--reference true]

mod canonical;
mod reference;

use std::collections::HashMap;
use std::error::Error;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::Path;
use std::time::Instant;

use chargy_core::json::{json, JsonExt, Value};
use chargy_core::{Chargy, InputFile, ValidationRules};

type Result<T> = std::result::Result<T, Box<dyn Error>>;

/// Must stay identical to mimeTypeOf() in runners/common/execute.mjs.
fn media_type(name: &str) -> &'static str {
    let name = name.to_lowercase();
    [
        (".chargy", "application/chargy"), (".ocmf", "application/ocmf"), (".json", "application/json"),
        (".xml", "application/xml"), (".zip", "application/zip"), (".tar.gz", "application/gzip"),
        (".tar.bz2", "application/x-bzip2"), (".tar", "application/x-tar"), (".pdf", "application/pdf"),
        (".png", "image/png"), (".jpg", "image/jpeg"), (".jpeg", "image/jpeg"), (".svg", "image/svg+xml"),
        (".webp", "image/webp"), (".gif", "image/gif"), (".bmp", "image/bmp"),
    ].into_iter().find(|(extension, _)| name.ends_with(extension)).map_or("binary/octet-stream", |(_, known)| known)
}

fn input(root: &Path, vector: &Value, file: &Value) -> Result<InputFile> {
    let name = file.str_at("name").ok_or("a file without a name")?;
    let mut data = std::fs::read(root.join(file.str_at("path").ok_or("a file without a path")?))?;
    if vector.str_at("mode") == Some("text") {
        // The byte order mark and white space around a text are not part of it.
        let text = String::from_utf8_lossy(&data);
        data = text.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}').as_bytes().to_vec();
    }
    Ok(InputFile::new(name, data).with_media_type(file.str_at("mediaType").unwrap_or_else(|| media_type(name))))
}

fn run(root: &Path, vector: &Value) -> Result<Value> {
    let files = vector.items("files").map(|file| input(root, vector, file)).collect::<Result<Vec<_>>>()?;
    let mut chargy = Chargy::new(["en"]);
    if let Some(path) = vector.str_at("validationRules") {
        let rules = chargy_core::json::parse(&std::fs::read_to_string(root.join(path))?)?;
        chargy = chargy.with_validation_rules(ValidationRules::new(rules));
    }
    Ok(canonical::of(&chargy.verify(&files)))
}

fn main() -> Result<()> {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    let options: HashMap<&str, &str> = arguments.chunks_exact(2).map(|pair| (pair[0].trim_start_matches('-'), pair[1].as_str())).collect();
    let root = Path::new(options.get("root").copied().unwrap_or("."));
    let platform = options.get("platform").copied().unwrap_or("rust");
    let filter = options.get("filter").map(|pattern| regex::Regex::new(pattern)).transpose()?;
    let out = root.join(options.get("out").map_or_else(|| format!("results/{platform}.json"), |out| out.to_string()));

    let manifest = chargy_core::json::parse(&std::fs::read_to_string(root.join("corpus/manifest.json"))?)?;
    let mut results = Vec::new();
    if options.contains_key("reference") {
        results = reference::run_all(root, &manifest, platform, filter.as_ref())?;
    }
    for vector in manifest.items("vectors").filter(|vector| {
        !options.contains_key("reference") && vector.str_at("kind") != Some("reference")
    }) {
        let id = vector.str_at("id").ok_or("a vector without an id")?;
        if filter.as_ref().is_some_and(|filter| !filter.is_match(id)) {
            continue;
        }
        let started = Instant::now();
        // A panic is a finding about this vector, not the end of the run.
        let result = match catch_unwind(AssertUnwindSafe(|| run(root, vector))) {
            Ok(Ok(result)) => result,
            Ok(Err(e)) => canonical::error(&e.to_string()),
            Err(panic) => canonical::error(&format!("panic: {}", panic.downcast_ref::<String>().map(String::as_str)
                .or_else(|| panic.downcast_ref::<&str>().copied()).unwrap_or("unknown"))),
        };
        results.push(json!({ "id": id, "ms": started.elapsed().as_millis() as u64, "result": result }));
    }

    let errors = results.iter().filter(|row| row["result"]["kind"] == "error" || row.get("error").is_some()).count();
    let count = results.len();
    let output = json!({
        "canonicalVersion": 1,
        "platform": platform,
        "runtime": format!("Rust, {} {}", std::env::consts::OS, std::env::consts::ARCH),
        "engine": { "name": "ChargyCore.RS", "version": chargy_core::VERSION },
        "capabilities": ["ctr-ev"],
        "results": results,
    });
    std::fs::create_dir_all(out.parent().ok_or("no output directory")?)?;
    std::fs::write(&out, format!("{output:#}\n"))?;
    println!("{platform}: {count} vectors, {errors} errors -> {}", out.display());
    Ok(())
}
