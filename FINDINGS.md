# Findings — first full conformance run (2026-12-04)

Reference: ChargyCore.TS `238934d` (master) in Node.js. 282 vectors, 37 with a
golden report. Submodule commits as recorded in this repository.

| Platform | = reference | known | **differs** | n/a | golden |
|---|---:|---:|---:|---:|---|
| ts-core (reference) | — | — | — | 0 | 37/37 |
| **dotnet** (ChargyCore.NET `07f294c`) | 237 | 45 | **0** | 0 | 37/37 |
| ts-core-chromium | 277 | 3 | 2 | 0 | 36/37 |
| web-chromium | 270 | 3 | 2 | 7 | 36/37 |
| web-firefox | 268 | 3 | 4 | 7 | 35/37 |
| web-webkit | 267 | 3 | 5 | 7 | 36/37 |
| desktop-chromium | 270 | 3 | 2 | 7 | 36/37 |
| desktop-electron-http (real app) | 178 | 88 | 4 | 7 | 30/32 |
| mobile-android-chromium | 270 | 3 | 2 | 7 | 36/37 |
| mobile-ios-webkit | 267 | 3 | 5 | 7 | 36/37 |

*n/a* = the 7 CTR-EV vectors: Web, Desktop and Mobile ship the released
chargy-core 0.19.2 from npm, which has no CTR-EV support yet.

## ChargyCore.NET

Ported from ChargyCore.TS `c87d282` to `238934d` (branches `port/hardening`
and `port/ctr-ev` in the submodule, merged and fast-forwarded into its local
`master`, not pushed). .NET now gives the same result as ChargyCore.TS on
every vector. The 45 "known" entries are two documented differences:

* 3 × EDL40 raw XML: only the error message differs, and that comes from the
  Node reference's DOM parser, not from .NET (every browser says the same as
  .NET).
* 42 × files that are no charge transparency data at all (scripts, private keys,
  raw `.sign` files, a bare `.cose`): ChargyCore.TS resolves
  `DetectAndConvertContentFormat()` to `undefined` (the InvalidSessionFormat
  fallback is commented out in `chargy.ts`), .NET returns `InvalidSessionFormat`.
  → **Fix in ChargyCore.TS** recommended.

## Differences between the platforms (bugs)

1. **SVG QR codes are not decoded in browsers** (all browser platforms, and the
   real DesktopApp). `ALFEN-Testdata-03_SAFEXMLContainer_asQRCode.svg` has only a
   `viewBox` (101×101). `src/qrcode/node.ts` rasterises SVGs at ≥ 1024 px,
   `src/qrcode/browser.ts` draws them at natural size, which jsQR cannot read.
   In **WebKit** (iOS app, Safari) *every* SVG QR code fails, also those Chromium
   reads (`ChargePoint/…_2.svg`, `ChargeTransparencyLiveLink_2.svg`,
   `SimpleURLs/…_QRCode.svg`). → ChargyCore.TS `qrcode/browser.ts`: scale SVGs
   like the Node path does.
2. **Firefox rejects `SAFE/SAFE-Testdata-02_emptyXMLNamespace.xml`**
   (InvalidSessionFormat; every other platform: ValidSignature). Firefox's
   DOMParser treats the empty default namespace differently.
3. **DesktopApp hangs on `KEBA/KEBA_container.xml`** via its HTTP API: no answer,
   connection dropped after 30 s — reproducible. The same chargy-core verifies
   the file in milliseconds in Node and Chromium, so the cause is in the
   application, not in the core.
4. **Self-asserted per-reading results are shown** (ChargyCore.TS, now also
   ChargyCore.NET to stay conformant): station readings in a CTR JSON whose
   session names no signature format are not verified, but the
   `"result": {"status": "ValidSignature"}` stored in the file is kept and
   displayed per reading. The session verdict is not affected. Found in the
   CTR-EV fixtures. → should be dropped upstream, the way TS already drops stored
   EV results; .NET will follow.

## Build state of the application repositories

* **ChargyGUI.TS** master does not build from a clean clone: it uses CTR-EV types
  (`IEVConfirmation`, `EVVerificationStatus`, …) that the chargy-core its
  lockfile pins (0.19.2 from npm) does not export.
* **ChargyWebApp** master does not build for the same reason
  (`src/ts/evSessionPanel.ts`).
* ChargyDesktopApp and ChargyMobileApp build.

A chargy-core release with CTR-EV, followed by chargy-gui and the apps, resolves
both and lets the 7 CTR-EV vectors run on every platform.
