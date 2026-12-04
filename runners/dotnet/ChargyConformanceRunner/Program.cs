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

#region Usings

using System.Diagnostics;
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

            foreach (var vector in manifest["vectors"]!.Cast<JObject>())
            {

                var id = vector["id"]!.Value<String>()!;

                if (filter is not null && !filter.IsMatch(id))
                    continue;

                var stopwatch = Stopwatch.StartNew();
                JObject canonical;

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

                                    return new FileInfo(name, bytes, MIMETypeOf(name));

                                }).ToArray();

                    var validationRules = vector["validationRules"]?.Value<String>() is String rulesPath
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

                    canonical = Canonical.Of(await detector.DetectAndConvertContentFormat(files));

                }
                catch (Exception e)
                {
                    canonical = Canonical.Error(e.Message);
                }

                results.Add(new JObject(
                                new JProperty("id",      id),
                                new JProperty("ms",      stopwatch.ElapsedMilliseconds),
                                new JProperty("result",  canonical)
                            ));

            }

            var chargyAssembly = typeof(ContentFormatDetector).Assembly;

            var output = new JObject(
                             new JProperty("canonicalVersion",  1),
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
