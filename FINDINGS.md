# Findings — full conformance run (2026-12-09)

Reference: ChargyCore.TS `06af193` (v0.22.2 with a refreshed lockfile) in
Node.js. Every platform was run with the released packages the applications now
ship: chargy-core 0.22.2 and chargy-gui 0.7.1 from npm (ChargyWebApp `6a358bb`,
ChargyMobileApp `640ce91`, ChargyDesktopApp `5503886`, Electron 45.7.0). 283 vectors, 38 with a golden report. Submodule
commits as recorded in this repository.

| Platform | = reference | known | **differs** | n/a | golden |
|---|---:|---:|---:|---:|---|
| ts-core (reference) | — | — | — | 0 | 38/38 |
| **dotnet** (ChargyCore.NET `8a31149`) | 238 | 45 | **0** | 0 | 38/38 |
| ts-core-chromium | 280 | 3 | 0 | 0 | 38/38 |
| ts-core-firefox | 280 | 3 | 0 | 0 | 38/38 |
| ts-core-webkit | 280 | 3 | 0 | 0 | 38/38 |
| web-chromium | 280 | 3 | 0 | 0 | 38/38 |
| web-firefox | 280 | 3 | 0 | 0 | 38/38 |
| web-webkit | 280 | 3 | 0 | 0 | 38/38 |
| desktop-chromium | 280 | 3 | 0 | 0 | 38/38 |
| desktop-electron-http (real app) | 189 | 89 | 0 | 0 | 33/33 |
| mobile-android-chromium | 280 | 3 | 0 | 0 | 38/38 |
| mobile-ios-webkit | 280 | 3 | 0 | 0 | 38/38 |

No platform differs from the reference. The first run (ChargyCore.TS `238934d`,
apps on chargy-core 0.19.2) had 2–4 differences on every app platform and could
not run the 7 CTR-EV vectors there; items 1–3 below were the cause. Item 4 is
fixed and released in chargy-core 0.21.1, which the applications ship through
chargy-gui 0.4.2 and later. The same holds unchanged for chargy-core 0.22.2 and
chargy-gui 0.7.1. The real
DesktopApp has more "known" entries and fewer golden comparisons by design of
its HTTP API: it answers only charge transparency records and live links, and
anything else (a public key file, a URL, an error) with HTTP 400.

## ChargyCore.NET

Ported from ChargyCore.TS `c87d282` to `238934d` (`07f294c`), then followed to
`813079b`, v0.21.0 (`b872560`). Its three fixes were already how .NET behaves, so
that step adds a test and the upstream documentation only. Item 4 below was
fixed on both sides together (`303e166`, matching ChargyCore.TS v0.21.1). Since
followed to `103e9af`, v0.22.2 (`8a31149`). .NET gives the same
result as ChargyCore.TS on every vector. The 45 "known" entries are two documented differences:

* 3 × EDL40 raw XML: only the error message differs, and that comes from the
  Node reference's DOM parser, not from .NET (every browser says the same as
  .NET).
* 42 × files that are no charge transparency data at all (scripts, private keys,
  raw `.sign` files, a bare `.cose`): ChargyCore.TS resolves
  `DetectAndConvertContentFormat()` to `undefined` (the InvalidSessionFormat
  fallback is commented out in `chargy.ts`), .NET returns `InvalidSessionFormat`.
  Only the form of the refusal differs; nothing is verified either way, and public
  key files given alone are recognised alike. No change needed.

## Differences between the platforms (bugs)

1. **SVG QR codes with only a `viewBox` were not decoded in browsers** (all
   browser platforms, and the real DesktopApp).
   `ALFEN-Testdata-03_SAFEXMLContainer_asQRCode.svg` has only a `viewBox`
   (101×101). `src/qrcode/node.ts` rasterises SVGs at ≥ 1024 px,
   `src/qrcode/browser.ts` drew them at the browser's default size, which jsQR
   cannot read. **Fixed in ChargyCore.TS `c2d78b6`** (browser adapter rasterises
   SVGs like the Node adapter; Chromium, Firefox and WebKit all give the
   reference result on the 5 SVG vectors). Released in chargy-core 0.21.0.
   *Correction:* a first run reported every SVG QR code failing in WebKit. That
   was the browser runner's network block aborting the `blob:` URL the core
   loads the image from; the runner now lets `blob:`/`data:` URLs through.
2. **Firefox rejected `SAFE/SAFE-Testdata-02_emptyXMLNamespace.xml`**
   (InvalidSessionFormat; every other platform: ValidSignature). For
   `<values xmlns="">` Firefox's `lookupNamespaceURI(null)` returns `""`, the DOM
   specification (and Chromium, WebKit, Node) `null`; `chargy.ts` had a separate
   `case ""` that also handed valid SAFE results to the XML container parser.
   **Fixed in ChargyCore.TS `8f732fc`**, released in chargy-core 0.21.0.
3. **DesktopApp timed out on `KEBA/KEBA_container.xml`** via its HTTP API: no
   answer, connection dropped after the app's 30 s request timeout (on the
   GitHub runner it answered just in time, after 21 s). Verification itself
   takes milliseconds; the time went into serialising the result for HTTP.
   chargy-core linked each reading to its verifier (`method`), the verifier to
   the `Chargy` instance, and that to the current record. The DesktopApp's
   cycle-tolerant `safe-stable-stringify` therefore wrote the whole record
   again for each of the 285 readings: 238 MB. **Fixed twice:**
   * ChargyCore.TS `3e2ad80` no longer enumerates these links (`setInternalReference`):
     771 KB, and plain `JSON.stringify` now works on every result of the corpus.
   * ChargyDesktopApp `7b1f020` serialises HTTP results as data only (`src/ts/httpResult.ts`),
     so it is fast with released chargy-core versions as well (measured with
     0.19.2: 0.3 s).

   The core change is released in chargy-core 0.21.0 and listed there as
   breaking: an object spread of a verified record no longer copies these
   links.
4. **Stored per-reading results were trusted — up to a valid OCMF session without
   any signature** (ChargyCore.TS ≤ 0.21.0, ChargyCore.NET to stay conformant).
   Found in the CTR-EV fixtures: station readings whose session names no signature
   format are not verified, yet showed the `"result": {"status": "ValidSignature"}`
   stored in the file. Following it up showed it is not cosmetic. The OCMF session
   verifier recomputes nothing and takes each reading's result as the one the OCMF
   parser gave it, so a hand-written CTR JSON with an OCMF session and two readings
   claiming `ValidSignature`, without signature, key or OCMF document, verified as a
   **`ValidSignature`** session (certainty 0.5). **Fixed in both:**
   ChargyCore.TS `e8b2343` drops every reading's `result` when it
   accepts a CTR read as JSON (`withoutStoredReadingResults`); the parsers' own
   results are kept. ChargyCore.NET `303e166` no longer reads it
   (`MeasurementValue.TryParse`). Such a
   session is now `Unvalidated` on both sides; three new tests on each side pin it.
   Released in chargy-core 0.21.1 (listed under *Security*) and chargy-gui 0.4.2;
   all three applications ship it (ChargyWebApp `07dfcbc`, ChargyMobileApp
   `5f49add`, ChargyDesktopApp `7bbcef7`).

## Build state of the application repositories

The first run found ChargyGUI.TS and ChargyWebApp master unbuildable: both used
CTR-EV types that the chargy-core in their lockfile (0.19.2) did not export.
With chargy-core 0.21.0 and chargy-gui 0.4.1 all three apps pass typecheck,
lint, tests and bundle (Web 636, Mobile 600, Desktop 796 tests); the same
holds with chargy-core 0.21.1 and chargy-gui 0.4.2, and with chargy-core 0.22.2,
chargy-gui 0.7.1 and the dependency update of 2026-12-09 (Web 637, Mobile 601,
Desktop 797 tests; ChargyCore.NET 975 tests).

chargy-gui 0.4.0 went to npm with a stale `dist/core/package.json` (it reported
chargy-core 0.20.0 while depending on 0.21.0), so the apps would have shown the
wrong core version. 0.4.1 corrects it, and its build now stops when the
installed chargy-core is not the one in the lockfile (ChargyGUI.TS `41fa623`).
