import { isDeepStrictEqual } from "node:util";
import assert from "node:assert/strict";

const missing = { state: "missing" };
const value = (obj, key) => (Object.hasOwn(obj, key) ? obj[key] : missing);
export function first(expected, actual, pointer = "") {
    if (isDeepStrictEqual(expected, actual)) return null;
    if (
        expected &&
        actual &&
        typeof expected === "object" &&
        typeof actual === "object" &&
        Array.isArray(expected) === Array.isArray(actual) &&
        expected !== missing &&
        actual !== missing
    ) {
        for (const k of new Set([...Object.keys(expected), ...Object.keys(actual)])) {
            const path = pointer + "/" + k.replaceAll("~", "~0").replaceAll("/", "~1");
            if (!Object.hasOwn(expected, k) || !Object.hasOwn(actual, k))
                return { pointer: path, expected: value(expected, k), actual: value(actual, k) };
            const diff = first(expected[k], actual[k], path);
            if (diff) return diff;
        }
    }
    return { pointer, expected, actual };
}

export function compare(cases, platforms, outputs, scope = "differential") {
    assert(cases.length && platforms.length, "empty test set");
    const rows = [];
    for (const { vector: v, oracle } of cases) {
        const observed = {};
        const check = (platform, expected, actual, optional = false) => {
            const difference = optional
                ? null
                : [actual, expected].some((v) => ["runner-error", "algorithm-unavailable"].includes(v?.state))
                  ? { pointer: "", expected, actual }
                  : first(expected, actual);
            const trace =
                platform === "openssl" || !platforms.includes(platform)
                    ? {}
                    : { unprojectedSteps: Object.keys(oracle.steps) };
            rows.push({
                id: v.id,
                profile: v.profile,
                platform,
                expected,
                actual,
                first: difference,
                ...trace,
                status: optional ? "unsupported" : difference ? "fail" : "pass",
            });
        };
        const requiredPlatforms = scope === "isolated" ? ["openssl"] : v.required;
        for (const name of new Set([...platforms, ...requiredPlatforms])) {
            const required = v.required.includes(name);
            const expected = name === "openssl" ? { steps: oracle.steps, semantic: oracle.semantic } : oracle.semantic;
            if (!required) {
                check(name, expected, { state: "unsupported" }, true);
                continue;
            }
            const out = outputs[name];
            const matches = out?.results?.filter((row) => row.id === v.id) ?? [];
            const row = matches.length === 1 ? matches[0] : null;
            const actual =
                out?.error || !row || row.error || !row.actual
                    ? {
                          state: row?.code === "UNAVAILABLE_ALGORITHM" ? "algorithm-unavailable" : "runner-error",
                          detail: out?.error ?? row?.error ?? "missing or duplicate result",
                      }
                    : row.actual;
            check(name, expected, actual);
            observed[name] = actual;
        }
        for (const [left, right] of [
            ["ts-core", "dotnet"],
            ["ts-core", "rust"],
            ["ts-core", "ts-core-chromium"],
            ["report-ts", "report-chromium"],
            ["report-ts", "dotnet"],
            ["report-ts", "rust"],
        ]) {
            if (observed[left] && observed[right]) {
                check(left + " vs " + right, observed[left], observed[right]);
            }
        }
    }
    assert(
        rows.some((r) => r.status !== "unsupported"),
        "No required cases executed",
    );
    return rows;
}
