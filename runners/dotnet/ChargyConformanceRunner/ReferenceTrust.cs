using Newtonsoft.Json.Linq;
using cloud.charging.open.chargy.Formats.OCMF;

namespace cloud.charging.open.chargy.conformance;

// The legacy API consumes externally approved bindings. It cannot verify
// a WWCP publication itself. Keep this adapter limited to report v2 cases.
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
