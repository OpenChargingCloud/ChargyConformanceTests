# Chargy Conformance Tests

Chargy verifies charge transparency records (German *Eichrecht*) on many
platforms — in the browser (ChargyWebApp), in Electron (ChargyDesktopApp), in
the Android and iOS web views of Cordova (ChargyMobileApp) and in .NET
(ChargyCore.NET). A user must get the same answer from each of them: the same
sessions, the same meter readings, and above all the same verdict on every
signature. This repository checks exactly that, on one shared corpus of test
vectors, and fails as soon as two platforms disagree.

## Layout

```
libs/                         git submodules
  ChargyCore.TS/  ChargyGUI.TS/  ChargyWebApp/   the code under test
  ChargyDesktopApp/  ChargyMobileApp/  ChargyCore.NET/
  Styx/  Hermod/                                 ChargyCore.NET references them as ..\..\Styx, ..\..\Hermod

corpus/build-manifest.mjs     builds corpus/manifest.json (the test vectors)
corpus/vectors/*.vector.json  vectors that exist only here (optional)
runners/common/canonical.mjs  THE canonical result - the one shape every runner produces
runners/common/execute.mjs    how a vector is handed to ChargyCore.TS (Node and browser alike)
runners/node/                 ChargyCore.TS in Node.js
runners/browser/              ChargyCore.TS browser build in Chromium / WebKit / Firefox (Playwright)
runners/desktop/              the real DesktopApp (Electron, headless, HTTP API) as a black box
runners/dotnet/               ChargyCore.NET (C# console runner + Canonical.cs)
compare/compare.mjs           compares all results, writes results/conformance-report.{md,json}
compare/report.mjs            canonical result -> golden *.expected.txt report text
compare/known-deviations.json understood, accepted differences (keep short!)
scripts/run-all.mjs           everything in one go
```

## The corpus

`corpus/manifest.json` is generated from the ChargyCore.TS test suite, which is
the single source of truth for fixtures (they are referenced in place, never
copied, so no checkout can touch the signed bytes):

* **golden vectors** – every `expect…VerificationReport…()` call of the TS tests,
  with its exact inputs (several files where a payload and a public key belong
  together), its input mode (text fixtures are trimmed like the TS test helper
  does), optional validation rules, and the `*.expected.txt` golden report;
* **fixture vectors** – every other fixture file on its own, as raw bytes.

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

Per vector, `compare.mjs` checks:

1. **Golden** – the platform's result, rendered as a report, equals the
   `*.expected.txt` both ChargyCore.TS and ChargyCore.NET maintain.
2. **Conformance** – the canonical result equals the reference's, field by field
   (kind, warnings, errors, sessions, EVSE, meter, every measurement value with
   timestamp, value, signature count and status, CTR-EV verification results).
3. **Capability** – a vector that needs something an engine does not have (CTR-EV
   in the released chargy-core 0.19.2) counts as *n/a*, not as a failure. It is
   detected from the engine itself, not from its version number: ChargyCore.TS
   master still calls itself 0.19.2.

Differences listed in `compare/known-deviations.json` are reported but do not
fail the run; every other difference does (exit code 1).

## Running

Requirements: Node.js ≥ 22, .NET SDK 11, git.

```powershell
git clone --recurse-submodules <this repository>
```

```powershell
node scripts/run-all.mjs --setup
```

```powershell
node scripts/run-all.mjs
```

`--quick` runs only Node, Chromium and .NET (under a minute); `--only dotnet,web-webkit`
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
{ "canonicalVersion": 1, "platform": "…", "runtime": "…",
  "engine": { "name": "…", "version": "…" }, "capabilities": [ "ctr-ev" ],
  "results": [ { "id": "<vector id>", "ms": 12, "result": { …canonical… } } ] }
```

The canonical shape is documented at the top of `runners/common/canonical.mjs`;
`runners/dotnet/ChargyConformanceRunner/Canonical.cs` is its C# twin.

## License

AGPL-3.0-only, like Chargy itself.
