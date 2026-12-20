# Arbeitsauftrag für ChargyCore.NET

> **Stand 2026-12-20:** Die Abschnitte 1 bis 5 sind in ChargyCore.NET
> umgesetzt; `a52316e` folgt TS bis `644cd34`, das `c96b5c0` enthält. Die fünf
> Ausgangsfehler sind behoben, der Differentiallauf meldet 0 Fehler. Offen ist
> der Conformance-Folgepatch: .NET-Adapter für Berichte, VEP, hybride Profile
> und WWCP, Aktivierung der 27 offenen Fälle in Deskriptoren und Pflichtliste,
> eine eigene Projektion für v4 und der Linux-Nachweis.

## Ziel und verbindlicher Stand

Portiere die fachlichen Änderungen von ChargyCore.TS bis einschließlich
[`c96b5c0183331631c6c037cb02c0ca7089a31309`](https://github.com/OpenChargingCloud/ChargyCore.TS/commit/c96b5c0183331631c6c037cb02c0ca7089a31309)
in die öffentliche .NET-Bibliothek. Externe Prüfer müssen aus den Originalbytes
die Signaturprüfung, Schlüsselzuordnung und metrologische Entscheidung getrennt
nachvollziehen und offline reproduzieren können.

Ausgangspunkt ist [ChargyCore.NET `8a31149ddde3bd678b91bbe73a151720a16666fa`](https://github.com/OpenChargingCloud/ChargyCore.NET/commit/8a31149ddde3bd678b91bbe73a151720a16666fa).
Dieser Commit nennt TS `103e9af` als Portierungsstand. Prüfe vorab HEAD, lokale
Änderungen und öffentliche APIs. Gleiche bei einem neueren Stand die bereits
umgesetzten Punkte mit Tests ab. Die Paketversion 0.22.2 reicht zur Zuordnung
der TS-Funktionen nicht aus.

Arbeite in einem eigenen Checkout von ChargyCore.NET. Behalte die bestehenden
öffentlichen APIs und Golden-Tests bei. Ergänze öffentliche typisierte Ergebnisse,
NUnit-Tests, Beispieldaten und die Audit-Dokumentation auf Deutsch und Englisch.
Der produktive .NET-Code muss ohne Node, TS-Prozess oder Conformance-Runner laufen.
Adapter, unabhängige Sollwerte und Plattformvergleiche bleiben in
ChargyConformanceTests. Dokumentiere Änderungen an Abhängigkeiten und benötigte
Commits von Styx, Hermod und gegebenenfalls WWCP.

## Ausgangsbefund vom 12. Dezember 2026

Der Windows-Lauf von P1.4 auf Basis von ChargyConformanceTests `b911e45` mit
lokal ergänztem Referenzkorpus ergibt 48 bestandene und fünf abweichende
.NET-Fälle. Für 27 weitere Vektoren fehlt die .NET-Abdeckung. OpenSSL 3.5.9
und TS `2940f13` bestehen alle 80 Vektoren. Die bisherigen 80 Fälle enthalten
keine Abnahme von Report v4.

| Vektor | .NET-Ist | Unabhängiges Soll |
|---|---|---|
| `ctr-external-conflict` | `validSignature` | `ambiguousPublicKey` |
| `ctr-external-conflict-reversed` | `invalidSignature` | `ambiguousPublicKey` |
| `ctr-collision`, `ctr-reverse` | jeweils `invalidSignature` | jeweils `ambiguousPublicKey` |
| `energy-conflict` | `0.0000000001` J | `null` und zusätzlicher Diagnosebefund zum Einheitenkonflikt |

Der vorhandene Vektor prüft bei `energy-conflict` den Rückgabewert `null`.
Die Diagnose ist als eigener neuer Test nachzuweisen.

## 1. Schlüsselwahl und Importisolation zuerst korrigieren

* Ersetze in `ChargyCore/Crypto/DocumentSignatures.cs` bei der Schlüsselauswahl
  das bisherige `FirstOrDefault` (Zeile 514 im Ausgangsstand). Ermittle alle
  Kandidaten anhand der expliziten ID und der dokumentbezogenen Key-ID-Pipeline.
  Übernimm die Vergleichsregeln von `matchesDocumentKey` in TS, einschließlich
  der Groß-/Kleinschreibung bei Hex, Base64 und benannten Aliasen.
* Unterscheide keinen Treffer, eine eindeutige Schlüsselidentität und Konflikt.
  Dedupliziere identische Paare aus Algorithmus und SHA-256-Fingerprint der rohen
  Schlüsselbytes. Bei konkurrierenden Identitäten vor der Signaturprüfung
  `ambiguousPublicKey` melden. Keine Auswahl nach Reihenfolge oder erfolgreicher
  Probeverifikation. Andere, eindeutig aufgelöste Signaturen separat prüfen.
* Teste zusätzlich zwei Kopien desselben Schlüssels, kollidierende Aliase,
  unterschiedliche Kodierungen, fehlende und ungültige Pipelines, Einzelimport,
  Mehrfachimport in beiden Reihenfolgen und PTB-Container. Halte pro Original
  Pipeline, Ausstellerbindung, Zählerindex, Belegstellen und Originalbytes getrennt.
* Prüfe beide CTR-EV-Originale vor dem Zusammenführen. Erhalte ausgeschlossene
  Sitzungen, widersprüchliche EVSE-IDs und ungültige Gegenzeichnungen als Befunde.
  Die abgeleitete Ansicht darf keine Originalsignatur als eigene ausweisen.
  Unterdrücke Energieresiduen bei ungültigem Zeitvergleich.

TS-Bezug sind `ad85afa`, `5d985e6`, `ImportIsolation.tests.ts`,
`CTRJSONReverification.tests.ts` und `PTBContainer.tests.ts`.

## 2. Energie und unabhängige Prüfdimensionen

* Führe die Einheitenauflösung in `ChargyCore/EV/EnergyQuantities.cs` für
  Plausibilität, EV-Abgleich und Bericht zusammen. Prüfe Einheit gegen Code,
  OBIS-Richtung, Legacy-Aliase, Skalierung und `alreadyScaled`. Erhalte die
  signierte Mantisse unverändert. Normalisiere mit exakter Dezimalarithmetik.
* Sichere die vorhandenen korrekten Ergebnisse ab. Für chargeIT-Testdata-02
  ergeben (116765 − 110281) × 10⁻¹ Wh exakt 648,4 Wh bzw. 2334240 J.
  Die Ausschlussregel `>=` greift, `>` greift nicht. Beide Signaturen bleiben
  gültig. Prüfe alle sechs Operatoren, große Mantissen sowie Bezug und Abgabe.
* Gib Format, Vollständigkeit, Zeitfolge, Signaturumfang, Status jedes Messwerts,
  Schlüsselverwendung und -vertrauen, Plausibilität und EV-Abgleich getrennt aus.
  Eine gültige Signatur belegt weder Plausibilität noch Zählerautorisierung.
  Erhalte fehlend, null, nicht unterstützt und nicht ausgewertet unterscheidbar.

TS-Bezug sind `05e97e3`, `d290183`, `3aaf3b8`, `5d985e6`,
`EnergyNormalization.tests.ts` und `SessionVerification.tests.ts`.

## 3. OCMF, hybride Signaturen und Zählervertrauen

* Ergänze OCMF mit P-521-SPKI-Bindung und den fünf Composite-Profilen aus
  `OCMFKeyProfiles.ts`. Unterscheide die vorhandenen Einzelverfahren von der
  OCMF-Profilprüfung. Prüfe OID, Längen, Kontext, Vorhash und gebundene Nachricht.
  Weise beide Komponentenergebnisse aus. Nur zwei gültige Komponenten bestehen.
  Fehlende Algorithmen und Prozessfehler sind eigene Zustände.
* Erweitere die vorhandenen direkten historischen und aktuellen Bindungen um
  die Prüfung eingebetteter WWCP-Nachweise. Prüfe EVSE, Zähler, Schlüssel-ID,
  Messzeitpunkt, Auswertungszeitpunkt, Merkle-Pfad, Commit, veröffentlichten
  Checkpoint und Quorum verschiedener autorisierter Zeugen. Vertrauensanker
  und Zeitquelle werden von außen vorgegeben. Gib berechnete Blatt-, Pfad-
  und Wurzelhashes sowie Ablehnungsgründe aus.
* Aktiviere im zugehörigen Conformance-Folgepatch alle 18 `hybrid-*`-Fälle
  sowie `trust-published` und `trust-wrong-anchor` für .NET. Erhalte die
  bestehenden Tests für direkte Bindungen und abgelaufene Nachweise.

TS-Bezug sind `9f81f86`, `5d985e6`, `2940f13`, `MeterKeyTrust.tests.ts`,
`OCMFComposite.tests.ts` und `WWCPComposite.tests.ts`.

## 4. Verification Reports v1–v3, Entscheidungsprotokoll und VEP

* Implementiere Erzeugung, striktes Einlesen, kanonische JSON-Serialisierung,
  Metrological CBOR, COSE-Signaturprüfung und Reproduktion. Mit gewöhnlicher
  Prüfung entsteht v1, mit direkter Schlüsselbindung v2 und mit externem
  Nachweisprüfer v3. Verwende die jeweiligen `schemas/verification-report-v*.schema.json`
  des Zielcommits. Teste auch null-Schlüssel und ausgelassene optionale Felder.
* Binde das Entscheidungsprotokoll an Bericht und Policy. Prüfe sämtliche
  JSON-Pointer im jeweiligen Bericht, Regel-ID, Version, Ergebnis, Begründung
  und Operanden. Sitzungen mit gleicher ID bleiben anhand von Position und
  Eingabebezug unterscheidbar. Prüfe kanonische Bytes und Digests pro Produzent.
  Vergleiche anschließend die fachlichen Felder auch bei verschiedenem Digest.
* Prüfe VEP-Inventar, Pfadregeln, Dateilängen und Hashes, die getrennten
  COSE-Signaturen von Manifest und Bericht sowie die extern freigegebene Policy.
  Reproduziere den Bericht aus Originaleingaben. Teste beide Austauschrichtungen
  TS → .NET und .NET → TS mit öffentlichen Testschlüsseln.
* Aktiviere die sieben `vep-*`-Fälle. Ein korrekt signiertes Paket mit
  ungültiger Messwertsignatur muss genau diese Ablehnung reproduzieren.
  Ein ausgetauschtes Entscheidungsprotokoll muss auch nach Neuberechnung
  des Inventars und erneuter Signatur des Manifests auffallen.

TS-Bezug sind `ccfed28`, `3b5be82`, `2940f13`, `5f8b56a` sowie die Tests
`VerificationReport`, `VerificationDecisionLog` und `VerificationEvidencePackage`.

## 5. Report v4 und Messunsicherheit

Portiere `MeasurementUncertainty.ts` und die Integration aus `c96b5c0`.
Erhalte v1–v3 ohne Bilanzregel. Mit Bilanzregel muss v4 beide Modi der
Schlüsselherkunft unterstützen. Binde die Policy und das Unsicherheitsbudget
je Richtung an Bericht, Regel `Metrology.EnergyBalance` und VEP-Replay.
Eine deklarierte Kalibrierung bleibt ohne geprüften Nachweis `notEvaluated`.
Eine vollständige DCC-Verifikation gehört in einen eigenen Auftrag.

* Berechne die Varianz mit vorzeichenbehafteten Sensitivitäten, Korrelationen,
  Überdeckungsfaktoren, Verlusten und Zeitbeiträgen exakt. Addiere unabhängige
  Quantisierung mit q²/12 nur einmal. Prüfe die Korrelationsmatrix auf positive
  Semidefinitheit. Fehlende Pflichtbeiträge dürfen nicht unbemerkt null werden.
* Vergleiche vor Rundung mit m = Toleranz − |Residuum| und D = m² − k² × Varianz.
  Bei m ≥ 0 und D ≥ 0 gilt `conforming`, bei m < 0 und D > 0
  `nonConforming`, sonst `indeterminate`. Unvollständige oder unzulässige
  Eingaben ergeben `notEvaluated` mit der profilspezifischen Begründung.
* Unabhängiger Grenztest für zwei subtrahierte Werte mit je 10 Wh
  Standardunsicherheit und Korrelation 0,5. Die Varianz ist
  100 + 100 − 2 × 0,5 × 10 × 10 = 100 Wh². Bei k = 2 und 100 Wh Residuum
  ergeben 120 Wh Toleranz `conforming`, 80 Wh `indeterminate` und
  79,9999999999999999999999999999999999999 Wh `nonConforming`.
  Ergänze die knapp unter 120 Wh liegende Grenze, nicht endliche Dezimalbrüche,
  vollständig korrelierte Offset- und Verstärkungsfehler sowie manipulierte Budgets.

## Reproduktion und Abnahme

Führe in ChargyCore.NET nach vorbereitetem Restore mindestens
`dotnet test ChargyCoreTests/ChargyCoreTests.csproj -c Release --no-restore` aus.
Für die ersten fünf Fehler kann der vorhandene Runner im vorbereiteten
ChargyConformanceTests-Checkout direkt gegen einen separaten .NET-Checkout
gebaut werden. Styx und Hermod müssen zu dessen Projektverweisen passen.

```sh
node corpus/build-manifest.mjs
dotnet restore runners/dotnet/ChargyConformanceRunner -p:ChargyCoreNETDir="$PWD/../ChargyCore.NET"
node runners/dotnet/run-dotnet.mjs --platform dotnet --reference --chargycore-net ../ChargyCore.NET --filter '^(ctr-(collision|reverse|external-conflict(-reversed)?)|energy-conflict)$' --out results/dotnet-candidate.json
```

Diese Einzelprüfung liefert Ist-Werte. Vergleiche die fünf Zeilen mit
`corpus/oracles/<id>.json`. Für die endgültige Abnahme pinnt ein separater
Conformance-Änderungssatz den geprüften .NET-Commit, ergänzt die Adapter,
aktiviert alle 27 offenen Fälle in Deskriptoren und Pflichtliste und erweitert
die TS-Prüfung mit eigenem Pin für v4. Der bisherige Differentiallauf verwendet
die Gitlinks und liest die Kandidatendatei nicht automatisch ein.

Liefere je Teiländerung Commit, Tests, API-Dokumentation, verbleibende Lücken
und den Verweis auf die betroffenen Vektoren. Abnahme verlangt 80/80 bisherige
.NET-Fälle plus eigenständig begründete neue Tests für Importisolation,
Schlüsselduplikate, P-521, Berichtsaustausch und v4. Belege dieselben Pflichtfälle
unter Windows und Linux mit Node, Chromium, .NET und dem unabhängigen Prüfpfad.
Fehlende Pflichtfälle, Runnerfehler und falsche Akzeptanz verhindern die Freigabe.
Keine automatische Übernahme von Core-Ausgaben in Sollwerte oder Ausnahmelisten.
