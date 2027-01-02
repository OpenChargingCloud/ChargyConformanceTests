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

using System.Globalization;
using System.Reflection;

using Newtonsoft.Json.Linq;

using org.GraphDefined.Vanaheimr.Illias;

#endregion

namespace cloud.charging.open.chargy.conformance
{

    /// <summary>
    /// The canonical verification result, in C#.
    ///
    /// This is the counterpart of runners/common/canonical.mjs, and the field names
    /// and their meaning are the contract between the two: whatever ChargyCore.NET
    /// returns is reduced to exactly the JSON shape the TypeScript runners produce,
    /// and only that shape is compared. When one side changes, the other has to.
    /// </summary>
    public static class Canonical
    {

        public static JObject Of(Object? Result)
        {

            switch (Result)
            {

                case null:
                    return Error("no result");

                case ChargeTransparencyLiveLink liveLink:
                    return new JObject(
                               new JProperty("kind",            "live-link"),
                               new JProperty("created",         liveLink.Created),
                               new JProperty("liveTransports",  liveLink.LiveTransports.Count)
                           );

                case SimpleURL url:
                    return new JObject(
                               new JProperty("kind",  "url"),
                               new JProperty("url",   url.URL)
                           );

                case ChargeTransparencyRecord record:
                    return OfRecord(record);

                case PublicKeyLookup lookup:
                    return new JObject(
                               new JProperty("kind",        "public-key-lookup"),
                               new JProperty("publicKeys",  new JArray(lookup.PublicKeys.Select(PublicKey)))
                           );

                case PublicKey publicKey:
                    var canonicalKey = PublicKey(publicKey);
                    canonicalKey.AddFirst(new JProperty("kind", "public-key"));
                    return canonicalKey;

                case SessionCryptoResult sessionResult:
                    return new JObject(
                               new JProperty("kind",     "session-result"),
                               new JProperty("status",   sessionResult.Status.AsText()),
                               new JProperty("message",  English(sessionResult.Message))
                           );

                default:
                    return new JObject(
                               new JProperty("kind",     "session-result"),
                               new JProperty("status",   JValue.CreateNull()),
                               new JProperty("message",  $"unexpected result type {Result.GetType().FullName}")
                           );

            }

        }

        public static JObject Error(String Message)
            => new (
                   new JProperty("kind",   "error"),
                   new JProperty("error",  Message)
               );


        private static JObject OfRecord(ChargeTransparencyRecord Record)

            => new (
                   new JProperty("kind",      "ctr"),
                   new JProperty("warnings",  new JArray(Record.Warnings.Select(warning => new JObject(
                                                  new JProperty("level",    warning.Level.AsText()),
                                                  new JProperty("message",  English(warning.Message))
                                              )))),
                   new JProperty("errors",    new JArray(Record.Errors.Select(error => English(error.Message)))),
                   new JProperty("sessions",  new JArray(Record.ChargingSessions.Select(session => new JObject(

                       new JProperty("id",            session.Id),
                       new JProperty("evseId",        session.EVSEId),
                       new JProperty("meterId",       session.EnergyMeterId
                                                          ?? (session.Measurements.Count > 0
                                                                  ? session.Measurements[0].EnergyMeterId
                                                                  : null)),
                       new JProperty("status",        session.VerificationResult?.Status.AsText()),
                       new JProperty("errors",        new JArray((session.VerificationResult?.Errors ?? []).Select(error => error.Code))),
                       new JProperty("measurements",  new JArray(session.Measurements.Select(measurement => new JObject(
                           new JProperty("name",    measurement.Name),
                           new JProperty("obis",    measurement.OBIS),
                           new JProperty("status",  measurement.VerificationResult?.Status.AsText()),
                           new JProperty("values",  new JArray(measurement.Values.Select(value => new JObject(
                               new JProperty("timestamp",   value.Timestamp),
                               new JProperty("value",       Number(value.Value)),
                               new JProperty("signatures",  value.Signatures.Count),
                               new JProperty("status",      value.Result?.Status.AsText()),
                               new JProperty("errors",      new JArray((value.Result?.Errors ?? []).Select(error => error.Code)))
                           ))))
                       )))),
                       new JProperty("ev",            EV(session))

                   ))))
               );


        #region EV(Session)

        // The CTR-EV verification result is looked up by reflection, so that this
        // runner builds against ChargyCore.NET with and without the CTR-EV port.
        // Its JSON form uses the property names of ChargyCore.TS, and the same
        // parts of it are compared as in canonical.mjs.
        private static JToken EV(ChargingSession Session)
        {

            var property = Session.GetType().GetProperty("EVVerificationResult", BindingFlags.Public | BindingFlags.Instance);
            var ev       = property?.GetValue(Session);

            if (ev is null)
                return JValue.CreateNull();

            var json = ev.GetType().GetMethod("ToJSON", Type.EmptyTypes)?.Invoke(ev, null) as JObject;

            if (json is null)
                return JValue.CreateNull();

            static JArray StatusesOf(JToken? list)
                => new (((list as JArray) ?? []).Select(entry => entry?["status"] is JValue status ? status.ToString() : null));

            static JToken Text(JToken? value)
                => value is null || value.Type == JTokenType.Null
                       ? JValue.CreateNull()
                       : new JValue(value.Type == JTokenType.String ? value.Value<String>() : value.ToString(Newtonsoft.Json.Formatting.None));

            return new JObject(
                       new JProperty("status",               Text(json["status"])),
                       new JProperty("electricVehicleId",    Text(json["electricVehicleId"])),
                       new JProperty("vehicleResolved",      json["vehicleResolved"] ?? JValue.CreateNull()),
                       new JProperty("stationToMeterOffset", Text(json["stationToMeterOffset"])),
                       new JProperty("clockComparisons",     StatusesOf(json["clockComparisonResults"])),
                       new JProperty("evMeasurements",       StatusesOf(json["evMeasurementResults"])),
                       new JProperty("evConfirmations",      StatusesOf(json["evConfirmationResults"])),
                       new JProperty("scheduledReadings",    StatusesOf(json["scheduledReadingResults"])),
                       new JProperty("controlPilot",         Text(json["controlPilotResult"]?["status"])),
                       new JProperty("reconciliation",       Text(json["reconciliationResult"]?["status"])),
                       new JProperty("findings",             new JArray(((json["findings"] as JArray) ?? []).Select(finding =>
                                                                 $"{finding?["severity"]?.ToString() ?? "?"}:{finding?["code"]?.ToString() ?? "?"}")))
                   );

        }

        #endregion

        #region PublicKey(PublicKey)

        private static JObject PublicKey(PublicKey PublicKey)
            => new (
                   new JProperty("algorithm",  PublicKey.Algorithm?.Name ?? PublicKey.Algorithm?.OID),
                   new JProperty("value",      PublicKey.Value?.ToLowerInvariant())
               );

        #endregion

        #region Number(Value)

        // What decimal.js prints for the same value: no trailing zeros of a scale
        // the meter happened to use, and no culture.
        private static String Number(Decimal Value)
        {

            var text = Value.ToString(CultureInfo.InvariantCulture);

            if (text.Contains('.'))
                text = text.TrimEnd('0').TrimEnd('.');

            return text.Length > 0 && text != "-0"
                       ? text
                       : "0";

        }

        #endregion

        #region English(Text)

        private static String? English(I18NString? Text)
        {

            if (Text is null)
                return null;

            var english = Text[Languages.en];

            if (english is not null && english.Length > 0)
                return english;

            foreach (var text in Text)
                return text.Text;

            return "";

        }

        #endregion

    }

}
