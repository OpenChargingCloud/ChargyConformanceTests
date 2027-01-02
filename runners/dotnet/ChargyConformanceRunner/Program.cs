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

#region Usings

using System.Diagnostics;
using cloud.charging.open.chargy.Crypto;
using cloud.charging.open.chargy.EV;
using org.GraphDefined.Vanaheimr.COSE;
using org.GraphDefined.Vanaheimr.Illias;
using cloud.charging.open.chargy.Formats.OCMF;
using cloud.charging.open.chargy.Formats.EMH;
using System.Globalization;
using System.Reflection;
using System.Text;
using System.Text.RegularExpressions;

using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

using cloud.charging.open.chargy.IO;
using cloud.charging.open.chargy.qrcodes;

#endregion

namespace cloud.charging.open.chargy.conformance
{

    /// <summary>
    /// Runs corpus/manifest.json against ChargyCore.NET and writes the canonical
    /// results, exactly like runners/node/run-core.mjs does for ChargyCore.TS.
    ///
    ///     chargy-conformance-runner --root &lt;repo&gt; --platform dotnet [--filter regex] [--out file]
    /// </summary>
    public static class Program
    {

        public static async Task<Int32> Main(String[] Arguments)
        {

            CultureInfo.DefaultThreadCurrentCulture   = CultureInfo.InvariantCulture;
            CultureInfo.DefaultThreadCurrentUICulture = CultureInfo.InvariantCulture;
            CultureInfo.CurrentCulture                = CultureInfo.InvariantCulture;
            CultureInfo.CurrentUICulture              = CultureInfo.InvariantCulture;

            var options = new Dictionary<String, String>();
            for (var i = 0; i + 1 < Arguments.Length; i += 2)
                options[Arguments[i].TrimStart('-')] = Arguments[i + 1];

            var root      = Path.GetFullPath(options.GetValueOrDefault("root", "."));
            var platform  = options.GetValueOrDefault("platform", "dotnet");
            var filter    = options.TryGetValue("filter", out var pattern) ? new Regex(pattern) : null;
            var outFile   = Path.GetFullPath(Path.Combine(root, options.GetValueOrDefault("out", Path.Combine("results", platform + ".json"))));

            var manifest  = JObject.Parse(await File.ReadAllTextAsync(Path.Combine(root, "corpus", "manifest.json")));
            var results   = new JArray();
            var i18n      = I18NDictionary.Default();

            foreach (var entry in manifest["vectors"]!.Cast<JObject>())
            {

                var reference = options.ContainsKey("reference");
                if (reference != (entry["kind"]?.Value<String>() == "reference"))
                    continue;

                var vector = reference
                                 ? JObject.Parse(File.ReadAllText(Path.Combine(root, (String) entry["descriptor"]!)))
                                 : entry;
                if (reference && !vector["required"]!.Values<String>().Contains(platform))
                    continue;

                var id = vector["id"]!.Value<String>()!;

                if (filter is not null && !filter.IsMatch(id))
                    continue;

                var stopwatch = Stopwatch.StartNew();
                JObject canonical;
                var row = new JObject { ["id"] = id };

                try
                {

                    var text  = vector["mode"]?.Value<String>() == "text";

                    var files = vector["files"]!.Cast<JObject>().Select(file => {

                                    var name  = file["name"]!.Value<String>()!;
                                    var bytes = File.ReadAllBytes(Path.Combine(root, file["path"]!.Value<String>()!));

                                    // Exactly what runners/common/execute.mjs does with a
                                    // "text" vector: UTF-8, trimmed, UTF-8 again.
                                    if (text)
                                        bytes = Encoding.UTF8.GetBytes(TrimLikeJavaScript(new UTF8Encoding(false).GetString(StripBOM(bytes))));

                                    return new FileInfo(name, bytes, (String?) file["mediaType"] ?? MIMETypeOf(name));

                                }).ToArray();

                    if (reference && (String?) vector["profile"] is "ctr" or "cose" or "energy")
                    {
                        Byte[] Input(Int32 index) => File.ReadAllBytes(Path.Combine(root, (String)vector["files"]![index]!["path"]!));
                        JObject Document(Int32 index)
                        {
                            using var reader = new JsonTextReader(new StringReader(Encoding.UTF8.GetString(Input(index)))) {
                                DateParseHandling = DateParseHandling.None
                            };
                            return JObject.Load(reader);
                        }
                        if ((String?) vector["profile"] == "energy")
                        {
                            var session = Document(0);
                            var registers = session["measurements"]!.Cast<JObject>().ToList();
                            foreach (var m in registers)
                                m["scale"] = Int32.Parse((String)m["scale"]!);
                            if (session["evMeasurements"] is JArray)
                            {
                                var ev = EVMeasurementVerification.VerifySessionEVData(session, new JObject())!.ToJSON();
                                var energy = ev["reconciliationResult"]!;
                                row["native"] = ev;
                                row["actual"] = new JObject {
                                    ["charge"] = energy["charge"]?["stationEnergy"],
                                    ["discharge"] = energy["discharge"]?["stationEnergy"]
                                };
                            }
                            else
                            {
                                var joules = new JArray(registers.Select(m => EnergyQuantities.StationDeltaJoules(session, m)?.ToFixed()));
                                row["native"] = joules;
                                row["actual"] = new JObject { ["joules"] = joules };
                            }
                        }
                        else if ((String?) vector["profile"] == "cose")
                        {
                            var keys = Document(1);
                            COSEKey Key(String name) => COSEKey.Parse(Convert.FromHexString((String)keys[name]!));
                            var result = EVMetrologicalCBOR.VerifyEVObjectCOSE(Input(0), Key("evPublicKeyCborHex"), Key("stationPublicKeyCborHex"));
                            row["native"] = result.ToJSON();
                            row["actual"] = new JObject {
                                ["primaryVerified"] = result.PrimaryVerified,
                                ["countersignatureVerified"] = result.CountersignatureVerified
                            };
                        }
                        else
                        {
                            var result = files.Length == 1
                                ? DocumentSignatures.VerifyDocumentSignatures(Document(0))
                                : DocumentSignatures.VerifyDocumentSignaturesWithKeys(Document(0), DocumentSignatures.CollectDocumentPublicKeys(Document(1)));
                            row["native"] = result.ToJSON();
                            row["actual"] = new JObject { ["status"] = result.Signatures.Single().Status.AsText() };
                        }
                        row["result"] = new JObject { ["kind"] = vector["profile"] };
                        results.Add(row);
                        continue;
                    }

                    if (reference && (String?) vector["profile"] == "suite")
                    {
                        var input = JObject.Parse(File.ReadAllText(Path.Combine(root, (String) vector["files"]![0]!["path"]!)));
                        Byte[] Bytes(String field) => Convert.FromHexString((String) input[field]!);
                        var algorithm = (String) input["algorithm"]!;
                        var suite = SignatureSuites.Get(algorithm);
                        if (!suite.IsValidPublicKey(Bytes("key"))) throw new InvalidDataException("Invalid test key");
                        var context = Bytes("context");
                        var verified = suite.Verify(Bytes("message"), Bytes("signature"), Bytes("key"),
                            new SignatureOptions(Context: context.Length > 0 ? context : null,
                                Encoding: algorithm.StartsWith("ECDSA") ? SignatureEncoding.DER : SignatureEncoding.Raw));
                        row["native"] = verified;
                        row["actual"] = new JObject { ["verified"] = verified };
                        row["result"] = new JObject { ["kind"] = "suite" };
                        results.Add(row);
                        continue;
                    }

                    if (reference && (String?) vector["profile"] == "audit")
                    {
                        row["actual"] = await ReferenceTrust.Package(files.Single().Data, (JObject) vector["policy"]!, row);
                        row["result"] = new JObject { ["kind"] = "audit" };
                        results.Add(row);
                        continue;
                    }

                    var validationRules = reference && vector["policy"] is JObject policy && policy["chargingSession"] is not null
                                              ? ValidationRules.Parse(policy)
                                              : vector["validationRules"]?.Value<String>() is String rulesPath
                                              ? ValidationRules.Parse(JObject.Parse(File.ReadAllText(Path.Combine(root, rulesPath))))
                                              : null;

                    var detector = new ContentFormatDetector(
                                       i18n,
                                       ChargeTransparencyFormats.All(i18n),
                                       new PDFAttachmentExtractor(),
                                       new QRCodeDecoder(),
                                       null,
                                       validationRules
                                   );

                    var native = await detector.DetectAndConvertContentFormat(files);
                    canonical = Canonical.Of(native);
                    if (reference && native is ChargeTransparencyRecord record)
                    {
                        row["native"] = record.ToJSON().ToString(Formatting.None);
                        var values = record.ChargingSessions.SelectMany(s => s.Measurements).SelectMany(m => m.Values).ToList();
                        var actual = new JObject {
                            ["readings"] = new JArray(values.Select(x => x.Value.ToString("G29", CultureInfo.InvariantCulture))),
                            ["digests"] = new JArray(values.Select(x => (x is OCMFMeasurementValue o
                                ? o.Document.HashValue : (x.Result as EMHCryptoResult)?.SHA256Value)?.ToLowerInvariant())),
                            ["statuses"] = new JArray(values.Select(x => x.Result?.Status.AsText()))
                        };
                        if ((String?) vector["profile"] == "chargeit")
                            actual["plausible"] = record.ChargingSessions.Single().VerificationResult?.Status.AsText() switch {
                                "ValidSignature" => true,
                                "InplausibleMeasurement" => false,
                                _ => throw new InvalidDataException("Plausibility not evaluated")
                            };
                        if ((String?) vector["profile"] is "trust" or "composite")
                        {
                            actual.Remove("digests");
                            actual["keyTrust"] = vector["policy"]!["provider"] is JObject provider
                                ? await ReferenceTrust.Published(files, provider,
                                      vector["evaluatedAt"]!.ToObject<DateTimeOffset>(), row)
                                : ReferenceTrust.Evaluate(record.ChargingSessions.Single(),
                                      (JObject)vector["policy"]!["binding"]!, row);
                        }
                        row["actual"] = actual;
                    }

                }
                catch (Exception e)
                {
                    canonical = Canonical.Error(e.Message);
                    if (reference) row["error"] = e.ToString();
                }

                row["ms"] = stopwatch.ElapsedMilliseconds;
                row["result"] = canonical;
                results.Add(row);

            }

            var chargyAssembly = typeof(ContentFormatDetector).Assembly;

            var output = new JObject(
                             new JProperty("canonicalVersion",  2),
                             new JProperty("platform",          platform),
                             new JProperty("runtime",           $".NET {Environment.Version}"),
                             new JProperty("engine",            new JObject(
                                                                    new JProperty("name",     "ChargyCore.NET"),
                                                                    new JProperty("version",  chargyAssembly.GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion
                                                                                                  ?? chargyAssembly.GetName().Version?.ToString()),
                                                                    new JProperty("path",     Path.GetDirectoryName(chargyAssembly.Location))
                                                                )),
                             new JProperty("capabilities",      new JArray(Capabilities())),
                             new JProperty("results",           results)
                         );

            Directory.CreateDirectory(Path.GetDirectoryName(outFile)!);
            await File.WriteAllTextAsync(outFile, output.ToString(Formatting.Indented) + "\n", new UTF8Encoding(false));

            Console.WriteLine($"{platform}: {results.Count} vectors, {results.Count(r => r["result"]?["kind"]?.Value<String>() == "error")} errors -> {outFile}");

            return 0;

        }


        // CTR-EV support is detected the same way as in the TypeScript runners:
        // by what the engine has, not by what its version number claims.
        private static IEnumerable<String> Capabilities()
        {
            if (typeof(ChargingSession).GetProperty("EVVerificationResult") is not null)
                yield return "ctr-ev";
        }

        private static Byte[] StripBOM(Byte[] Bytes)
            => Bytes.Length >= 3 && Bytes[0] == 0xEF && Bytes[1] == 0xBB && Bytes[2] == 0xBF
                   ? Bytes[3..]
                   : Bytes;

        // String.prototype.trim() removes WhiteSpace and LineTerminator, which is
        // what Char.IsWhiteSpace covers plus U+FEFF.
        private static String TrimLikeJavaScript(String Text)
            => Text.Trim().Trim('﻿').Trim();

        // Must stay identical to mimeTypeOf() in runners/common/execute.mjs.
        private static String MIMETypeOf(String FileName)
        {

            var name = FileName.ToLowerInvariant();

            if (name.EndsWith(".chargy"))   return "application/chargy";
            if (name.EndsWith(".ocmf"))     return "application/ocmf";
            if (name.EndsWith(".json"))     return "application/json";
            if (name.EndsWith(".xml"))      return "application/xml";
            if (name.EndsWith(".zip"))      return "application/zip";
            if (name.EndsWith(".tar.gz"))   return "application/gzip";
            if (name.EndsWith(".tar.bz2"))  return "application/x-bzip2";
            if (name.EndsWith(".tar"))      return "application/x-tar";
            if (name.EndsWith(".pdf"))      return "application/pdf";
            if (name.EndsWith(".png"))      return "image/png";
            if (name.EndsWith(".jpg") ||
                name.EndsWith(".jpeg"))     return "image/jpeg";
            if (name.EndsWith(".svg"))      return "image/svg+xml";
            if (name.EndsWith(".webp"))     return "image/webp";
            if (name.EndsWith(".gif"))      return "image/gif";
            if (name.EndsWith(".bmp"))      return "image/bmp";

            return "binary/octet-stream";

        }

    }

}
