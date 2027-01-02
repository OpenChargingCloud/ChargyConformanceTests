# Chargy Conformance Tests

Chargy verifies charge transparency records (German *Eichrecht*) on many
platforms — in the browser (ChargyWebApp), in Electron (ChargyDesktopApp), in
the Android and iOS web views of Cordova (ChargyMobileApp), in .NET
(ChargyCore.NET) and in Rust (ChargyCore.RS). A user must get the same answer from each of them: the same
sessions, the same meter readings, and above all the same verdict on every
signature. This repository checks exactly that, on one shared corpus of test
vectors, and fails as soon as two platforms disagree.

## Layout

```
libs/                         git submodules
  ChargyCore.TS/  ChargyGUI.TS/  ChargyWebApp/   the code under test
  ChargyDesktopApp/  ChargyMobileApp/  ChargyCore.NET/  ChargyCore.RS/
  Styx/  Hermod/  COSE.NET/  DCC.NET/            ChargyCore.NET references them as ..\..\Styx, ..\..\Hermod, …
  TOTP.NET/                                      referenced by Hermod
  MetrologicalCBOR.NET/                          shared by Styx, COSE.NET and DCC.NET

corpus/build-manifest.mjs     builds corpus/manifest.json (the test vectors)
corpus/tampered/              exported records edited afterwards, built by corpus/build-tampered.mjs
corpus/keys/                  separate and unusable public keys, built by corpus/build-keys.mjs
corpus/vectors/*.vector.json  independent binary profiles, validated against versioned schemas
runners/common/canonical.mjs  THE canonical result - the one shape every runner produces
runners/common/execute.mjs    how a vector is handed to ChargyCore.TS (Node and browser alike)
runners/node/                 ChargyCore.TS in Node.js
runners/browser/              ChargyCore.TS browser build in Chromium / WebKit / Firefox (Playwright)
runners/desktop/              the real DesktopApp (Electron, headless, HTTP API) as a black box
runners/dotnet/               ChargyCore.NET (C# console runner + Canonical.cs)
runners/rust/                 ChargyCore.RS (Rust console runner + canonical.rs)
compare/compare.mjs           compares all results, writes results/conformance-report.{md,json}
compare/report.mjs            canonical result -> golden *.expected.txt report text
compare/known-deviations.json understood, accepted differences (keep short!)
scripts/run-all.mjs           everything in one go
```

## The corpus

`corpus/manifest.json` combines independent reference vectors with the ChargyCore.TS suite,
the source for the two regression categories (they are referenced in place, never
copied, so no checkout can touch the signed bytes):

* **golden vectors** – every `expect…VerificationReport…()` call of the TS tests,
  with its exact inputs (several files where a payload and a public key belong
  together), its input mode (text fixtures are trimmed like the TS test helper
  does), optional validation rules, and the `*.expected.txt` golden report;
* **fixture vectors** – every other fixture file on its own, as raw bytes.

Two more categories exist only here:

* **tampered vectors** (`corpus/tampered/`) – records exported by an application
  and edited afterwards, for every signed format. The signed meter data in them
  is untouched and still verifies, but the record shows another value, time,
  unit, scale, OBIS code or meter. Each format also has its unedited export.
* **keys vectors** (`corpus/keys/`) – documents that come with several public key
  files, keys that cannot be used and signatures that cannot be checked. It is
  known which key signed which document, so each vector states the status and the
  error codes of every session.

## Platforms

| Platform | What runs | Why |
|---|---|---|
| `ts-core` (**reference**) | ChargyCore.TS submodule (master), Node build | the reference implementation |
| `ts-core-chromium`, `ts-core-firefox`, `ts-core-webkit` | ChargyCore.TS master, browser build, in three browser engines | Node vs. browser build of the same commit; engine differences show up before a release |
| `web-chromium`, `web-firefox`, `web-webkit` | the chargy-core **ChargyWebApp ships** (its `node_modules`), bundled like its webpack config, in three browser engines | WebApp users bring their own browser |
| `desktop-chromium` | the chargy-core ChargyDesktopApp ships, Chromium (= Electron renderer) | |
| `desktop-electron-http` | **the real DesktopApp**: Electron started with `--nogui --http`, every vector sent to `QUERY /convert` | black-box test of the application |
| `mobile-android-chromium`, `mobile-ios-webkit` | the chargy-core ChargyMobileApp ships, in Chromium (Android System WebView) and WebKit (WKWebView) | |
| `dotnet` | ChargyCore.NET submodule (or any checkout: `--chargycore-net <dir>`) | |
| `rust` | ChargyCore.RS submodule (or any checkout: `--chargycore-rs <dir>`) | |

Per vector, `compare.mjs` checks:

1. **Golden** – the platform's result, rendered as a report, equals the
   `*.expected.txt` both ChargyCore.TS and ChargyCore.NET maintain.
2. **Conformance** – the canonical result equals the reference's, field by field
   (kind, warnings, errors, sessions, EVSE, meter, every measurement value with
   timestamp, value, signature count, status and error codes, the error codes of
   the session, CTR-EV verification results).
3. **Capability** – a vector that needs something an engine does not have counts
   as *n/a*, not as a failure. It is detected from the engine itself, not from its
   version number: an unreleased master can carry the number of the last release.
4. **Tampering** – no platform, the reference included, calls a tampered vector
   valid, and the unedited export stays valid.
5. **Keys** – every platform, the reference included, gives the status and the
   error codes that a keys vector states.

Differences listed in `compare/known-deviations.json` are reported but do not
fail the run; every other difference does (exit code 1).

## Running

For the full suite, follow the [preparation instructions](#prepare-once-with-network-access). For regressions only, use Node.js ≥ 22, .NET SDK 11, Rust ≥ 1.89 and Git.

```powershell
git clone --recurse-submodules <this repository>
```

```powershell
node scripts/run-all.mjs --setup --only ts-core
```

```powershell
node scripts/run-all.mjs --quick
```

`--quick` runs only Node, Chromium, .NET and Rust (under a minute once everything is built); `--only dotnet,web-webkit`
picks platforms. Single runners can be called directly, e.g. testing a
ChargyCore.NET branch from another checkout:

```powershell
node runners/dotnet/run-dotnet.mjs --platform dotnet-branch --chargycore-net D:\path\to\ChargyCore.NET
```

```powershell
node compare/compare.mjs --verbose
```

The report lands in `results/conformance-report.md`.

## Adding a platform

A runner only has to write `results/<platform>.json`:

```json
{ "canonicalVersion": 3, "platform": "…", "runtime": "…",
  "engine": { "name": "…", "version": "…" }, "capabilities": [ "ctr-ev" ],
  "results": [ { "id": "<vector id>", "ms": 12, "result": { …canonical… } } ] }
```

The canonical shape is documented at the top of `runners/common/canonical.mjs`;
`runners/dotnet/ChargyConformanceRunner/Canonical.cs` and
`runners/rust/src/canonical.rs` are its twins in C# and Rust.

## License

AGPL-3.0-only, like Chargy itself.

## Independent reference verification (P1.4)

See [P14.md](P14.md) for the German and English reviewer records, byte derivations, profile limits and outstanding Core work. The independent suite has its own expectations. The TS golden output and `compare/known-deviations.json` only apply to regressions.

### Prepare once with network access

Use a clean checkout at the reviewed revision with the recorded gitlinks. Do not update to remote branch tips. Use Node 24 or 26, Git, OpenSSL 3.5.9 with the default provider and .NET SDK 11 and, for all platforms, Rust. Set `OPENSSL_BIN` to an absolute executable path if needed. Windows automatically prefers Git's native UCRT64 executable. The CI workflow pins the Linux OpenSSL source.

For the isolated run only the root npm dependencies, the TS fixture checkout, Git, Node and OpenSSL are needed. No Core build or application is loaded.

```sh
git submodule update --init libs/ChargyCore.TS
npm ci --ignore-scripts
node scripts/run-all.mjs --reference
```

For all platforms, also prepare the following from the repository root in Bash or Git Bash. The two additional checkouts supply report APIs and the WWCP verifier without changing either submodule. Keep the prebuilt trees, installed npm packages, NuGet cache and restore assets, Cargo cache, Electron and Playwright binaries available on the target machine. Run the restore in the target checkout. Install browser OS dependencies during provisioning on Linux.

```sh
git submodule update --init --recursive
git clone https://github.com/OpenChargingCloud/ChargyCore.TS.git _wt/report-ts
git -C _wt/report-ts checkout --detach 2940f13859a7b8b88bcfbae3f756d04f6dfd7903
git clone https://github.com/OpenChargingCloud/WWCP_POI.TS.git _wt/poi
git -C _wt/poi checkout --detach 9a34ab33e8a0ef15217d4a175f8189a243b9451b
(cd _wt/poi && npm ci --ignore-scripts && npm run build && npm pack --ignore-scripts)
(cd _wt/report-ts && npm ci --ignore-scripts && npm install --no-save --ignore-scripts ../poi/*.tgz && npm run build)
node scripts/run-all.mjs --setup --only ts-core
export MetrologicalCBORProject="$PWD/libs/MetrologicalCBOR.NET/MetrologicalCBOR/MetrologicalCBOR.csproj"
dotnet restore runners/dotnet/ChargyConformanceRunner
cargo fetch --manifest-path runners/rust/Cargo.toml
```

### Repeat offline

Disconnect external networking and allow loopback for local browser and desktop runners. Set `CHARGY_OFFLINE=1` in the environment (`$env:CHARGY_OFFLINE='1'` in PowerShell). This suppresses the legacy .NET restore. Use the same user and caches as during preparation. The flag does not enforce a network sandbox.

| Command | Scope | Output under results/ |
|---|---|---|
| `node scripts/run-all.mjs --reference` | All independent checks, including negative cases | isolated/report.{json,md} |
| `node scripts/run-all.mjs --differential` | Independent checks, both TS revisions on Node and Chromium, .NET and Rust | reference/report.{json,md} |
| `node scripts/run-all.mjs` | Legacy platforms plus differential checks, also report TS on Firefox and WebKit | full/report.{json,md} and conformance-report.md |
| `node scripts/run-all.mjs --quick` | Existing quick regressions | conformance-report.md |
| `node scripts/run-all.mjs --only dotnet,ts-core` | Existing two-platform comparison | conformance-report.md |

On headless Linux prefix the complete run with `xvfb-run -a`. CI compares both OS artifacts using `node compare/cross-os.mjs <windows-report.json> <linux-report.json>`. It checks input hashes, commits and every comparison row. Runtime versions and paths remain in each individual report.

`corpus/required.json` and the matching vector lists declare mandatory runners before execution. The isolated run requires OpenSSL for every vector. Full runs apply report-chromium requirements to Firefox and WebKit as well. Unsupported combinations are counted separately. Missing required platforms, cases, algorithms, schema failures, incorrect results and runner failures fail the command. An expected rejection passes. The checked out ChargyCore.TS (Node and Chromium) and ChargyCore.NET have to pass every vector. ChargyCore.RS has to pass 54 of them. The other 26 need a WWCP verifier (18 `hybrid-*`, two `trust-*`) or Ed25519ctx, Ed25519ph and Ed448ph (six `suite-*`), which it does not have. The legacy comparison can print PASSED before an overall failure. Check the process exit status.

Each report directory contains native platform outputs and the comparison projection. JSON Pointer paths are relative to the row's expected and actual objects. The empty pointer identifies a whole-result failure. The first difference follows the oracle's recorded field order and array order. The Markdown table abbreviates long values. Use the JSON for complete traces. The report lists unprojected intermediate fields explicitly. A matching semantic field does not prove that the Core exposed the corresponding internal bytes.
