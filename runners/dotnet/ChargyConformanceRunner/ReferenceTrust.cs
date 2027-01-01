using Newtonsoft.Json.Linq;
using cloud.charging.open.chargy.Audit;
using cloud.charging.open.chargy.Formats.OCMF;

namespace cloud.charging.open.chargy.conformance;

// What the library says about the key of a meter and about a whole evidence package.
// The fields are those of runners/common/reference.mjs.
internal static class ReferenceTrust
{
    private static MeterKeyBinding Binding(JObject source)
    {
        var evidence = source["evidence"]!;
        var key = source["key"]!.ToObject<AuthorizedMeterKey>()!;
        var association = (String)evidence["association"]! == "historical-attestation"
                              ? MeterKeyAssociation.HistoricalAttestation
                              : MeterKeyAssociation.CurrentSnapshot;
        var times = evidence["measurementTimes"]?.Values<Int64>()
                         .Select(DateTimeOffset.FromUnixTimeMilliseconds).ToArray();
        return new MeterKeyBinding(
            (String)source["evseId"]!, (String)source["chargingStationId"]!,
            (String)source["meterId"]!, (String)source["meterSerialNumber"]!, key,
            new MeterKeyBindingEvidence(
                DateTimeOffset.FromUnixTimeMilliseconds((Int64)evidence["verifiedAt"]!),
                DateTimeOffset.FromUnixTimeMilliseconds((Int64)evidence["validUntil"]!), association,
                (String)evidence["roamingNetworkId"]!, (String)evidence["roamingNetworkOperatorId"]!,
                (String)evidence["commitId"]!, (UInt64)evidence["revision"]!,
                (String)evidence["treeRoot"]!, (String)evidence["keyStatementDigest"]!, times));
    }

    /// <summary>A key the charging record proves itself, by a WWCP publication under the external policy.</summary>
    internal static async Task<String?> Published(FileInfo[] files, JObject provider, DateTimeOffset evaluatedAt, JObject row)
    {
        var report = await VerificationReport.Create(files, ValidationRules.Default, evaluatedAt,
                                                     trust: MeterTrustPolicy.HistoricalWWCP(provider, evaluatedAt));
        var dimensions = report.ToJSON()["sessions"]![0]!["dimensions"]!;
        row["trustChecks"] = dimensions["proofChecks"];
        return (String?)dimensions["keyTrust"];
    }

    /// <summary>
    /// Opens and replays an evidence package. The packages come from the report build of
    /// ChargyCore.TS. Its name and version are part of the report, so another implementation
    /// can only repeat the policy and the findings.
    /// </summary>
    internal static async Task<JObject> Package(ReadOnlyMemory<Byte> archive, JObject policy, JObject row)
    {
        var bytes = archive.ToArray();
        Byte[] Key(String name) => Convert.FromHexString((String)policy[name]!);
        var trust = new EvidencePackageTrust(Key("manifestKey"), Key("reportKey"));
        try
        {
            var opened = VerificationEvidencePackage.Open(bytes, trust);
            var replay = await VerificationEvidencePackage.Reproduce(bytes, trust,
                new EvidenceReplayOptions { ApprovedPolicySha256 = (String)policy["approved"]! });
            row["native"] = new JObject {
                ["manifestSignature"] = opened.ManifestSignature, ["reportSignature"] = opened.ReportSignature,
                ["reproduced"] = replay.Reproduced, ["policyMatches"] = replay.PolicyMatches,
                ["findingsMatch"] = replay.FindingsMatch, ["differences"] = new JArray(replay.Differences)
            };
            return new JObject {
                ["accepted"] = opened.ManifestSignature == "verified" && opened.ReportSignature == "verified" &&
                               replay.PolicyMatches && replay.FindingsMatch,
                ["reading"] = opened.Report.ToJSON()["sessions"]![0]!["measurements"]![0]!["readings"]![0]!["status"]
            };
        }
        catch (InvalidDataException e) when (FailureOf(e.Message) is not null)
        {
            row["native"] = new JObject { ["error"] = e.Message };
            return new JObject { ["accepted"] = false, ["failure"] = FailureOf(e.Message) };
        }
    }

    private static String? FailureOf(String error)
        => error.Contains("VEP signature") && error.Contains("evidence-manifest")   ? "manifest-signature"
         : error.Contains("VEP signature") && error.Contains("verification-report") ? "report-signature"
         : error.StartsWith("VEP input differs")         ? "input-binding"
         : error.StartsWith("VEP policy does not match") ? "policy"
         : error.StartsWith("VEP decision log differs")  ? "decision-log"
         : null;

    internal static String Evaluate(ChargingSession session, JObject policy, JObject row)
    {
        var bindings = policy["bindings"]!.Cast<JObject>().Select(Binding).ToArray();
        var historical = (String)policy["association"]! == "historical-attestation";
        DateTimeOffset Now() => DateTimeOffset.FromUnixTimeMilliseconds((Int64)policy["evaluatedAt"]!);
        var checks = historical
            ? MeterKeyVerification.VerifyHistoricalOCMFSession(session, bindings, Now).Checks
            : new[] { MeterKeyVerification.VerifyOCMFSessionWithMeterKey(session, bindings.Single(), Now) };
        if (checks.Count == 0) throw new InvalidDataException("No meter key checks");
        row["trustChecks"] = new JArray(checks.Select(c => new JObject {
            ["status"] = c.Status.ToString(), ["detail"] = c.Detail, ["signaturesValid"] = c.SignaturesValid,
            ["measurementCount"] = c.MeasurementCount, ["signatureCount"] = c.SignatureCount,
            ["historicalAssociation"] = c.HistoricalAssociation.ToString(), ["readingPhase"] = c.ReadingPhase.ToString()
        }));
        var failed = checks.FirstOrDefault(c => c.Status != MeterKeyVerificationStatus.Verified);
        if (failed is null) return historical ? "verified" : "current-only";
        return failed.Status == MeterKeyVerificationStatus.EvidenceExpired ? "evidence-expired" : failed.Status.ToString();
    }
}
