import { spawnSync, execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { preflight, root, validator } from "../corpus/preflight.mjs";
import { inventory } from "../runners/openssl/cli.mjs";
import { independent } from "../runners/openssl/run.mjs";
import { project } from "../compare/evidence.mjs";
import { compare, first } from "../compare/reference.mjs";

const scope = process.argv.includes("--isolated") ? "isolated" : "differential";
const extraEngines = process.argv.includes("--all-engines") ? ["firefox", "webkit"] : [];
const cases = preflight(),
    dir = join(root, "results", scope === "isolated" ? "isolated" : extraEngines.length ? "full" : "reference");
for (const { vector } of cases)
    if (vector.required.includes("report-chromium")) vector.required.push(...extraEngines.map((b) => "report-" + b));
mkdirSync(dir, { recursive: true });
const save = (name, data) => writeFileSync(join(dir, name), JSON.stringify(data, null, 2) + "\n");
const git = (cwd, ...args) => execFileSync("git", ["-C", join(root, cwd), ...args], { encoding: "utf8" }).trim();
const commits = { repository: git(".", "rev-parse", "HEAD") };
for (const name of ["ChargyCore.TS", "ChargyCore.NET", "ChargyCore.RS", "Styx", "Hermod", "TOTP.NET", "COSE.NET", "DCC.NET", "MetrologicalCBOR.NET"]) {
    const pin = git(".", "rev-parse", "HEAD:libs/" + name);
    commits[name] =
        scope === "isolated" && name !== "ChargyCore.TS" ? { pin } : { pin, head: git("libs/" + name, "rev-parse", "HEAD") };
    if (commits[name].head && commits[name].head !== pin) throw Error(name + " differs from gitlink");
}
const outputs = {},
    runtimes = { node: process.version, os: process.platform, arch: process.arch };
try {
    runtimes.openssl = inventory();
    outputs.openssl = {
        results: cases
            .filter((c) => c.vector.required.includes("openssl"))
            .map(({ vector: v }) => {
                try {
                    return { id: v.id, actual: independent(v) };
                } catch (e) {
                    return { id: v.id, error: e.message, code: e.code };
                }
            }),
    };
} catch (e) {
    outputs.openssl = { error: e.message };
}
save("openssl.json", outputs.openssl);

const platforms = ["openssl"];
if (scope === "differential") {
    const ts = "_wt/report-ts";
    const pins = {
        [ts]: "2940f13859a7b8b88bcfbae3f756d04f6dfd7903",
        "_wt/poi": "9a34ab33e8a0ef15217d4a175f8189a243b9451b",
    };
    for (const [repo, sha] of Object.entries(pins)) {
        try {
            commits[repo] = git(repo, "rev-parse", "HEAD");
        } catch {
            commits[repo] = null;
        }
        if (commits[repo] !== sha)
            outputs["report-ts"] = outputs["report-chromium"] = { error: "Missing pinned " + repo };
    }
    for (const [name, runner, core, browser] of [
        ["ts-core", "node/run-core", "libs/ChargyCore.TS"],
        ["ts-core-chromium", "browser/run-browser", "libs/ChargyCore.TS"],
        ["dotnet", "dotnet/run-dotnet"],
        ["rust", "rust/run-rust"],
        ["report-ts", "node/run-core", ts],
        ["report-chromium", "browser/run-browser", ts],
        ...extraEngines.map((b) => ["report-" + b, "browser/run-browser", ts, b]),
    ]) {
        platforms.push(name);
        const file = join(dir, name + ".json");
        rmSync(file, { force: true });
        if (browser && outputs["report-ts"]?.error) outputs[name] = { error: "report-ts unavailable" };
        if (outputs[name]) continue;
        const p = spawnSync(
            process.execPath,
            [
                "runners/" + runner + ".mjs",
                "--platform",
                name,
                "--reference",
                "--out",
                file,
                ...(core ? ["--core", core] : []),
                ...(browser ? ["--browser", browser] : []),
            ],
            { cwd: root, stdio: "inherit", timeout: 300000 },
        );
        try {
            if (p.status !== 0) throw p.error ?? Error("exit " + p.status);
            const output = JSON.parse(readFileSync(file, "utf8"));
            if (output.platform !== name || output.pageErrors?.length || !output.results?.length)
                throw Error("wrong platform, browser error or empty result");
            outputs[name] = output;
            runtimes[name] = { runtime: output.runtime, engine: output.engine };
        } catch (e) {
            outputs[name] = { error: e.message };
        }
    }
}
const rows = compare(cases, platforms, outputs, scope);
if (scope === "differential") {
    for (const { vector: v, oracle } of cases) {
        if (!["chargeit", "ocmf", "composite", "trust"].includes(v.profile)) continue;
        const projects = ["report-ts", "report-chromium", ...extraEngines.map((b) => "report-" + b)].map((platform) => {
            if (outputs[platform]?.error) return null;
            const row = outputs[platform]?.results?.find((x) => x.id === v.id);
            try {
                return project(v, row?.evidence, oracle);
            } catch (e) {
                const expected = "valid bound report and log",
                    actual = e.message;
                rows.push({
                    id: v.id,
                    profile: v.profile,
                    platform: platform + " evidence",
                    expected,
                    actual,
                    first: { pointer: "/evidence", expected, actual },
                    status: "fail",
                });
                return null;
            }
        });
        for (const [index, actual] of projects.entries()) {
            const expected = projects[0];
            if (!index || !actual || !expected) continue;
            const diff = first(expected, actual);
            rows.push({
                id: v.id,
                profile: v.profile,
                platform: "Node vs " + ["Chromium", ...extraEngines][index - 1] + " evidence",
                expected,
                actual,
                first: diff,
                status: diff ? "fail" : "pass",
            });
        }
    }
}
for (const row of rows)
    if (row.first)
        row.first.step = row.first.pointer.split("/")[row.first.pointer.startsWith("/steps/") ? 2 : 1] || "runner";
const failures = rows.filter((r) => r.status === "fail").length;
const optionalGaps = rows.filter((r) => r.status === "unsupported").length;
const inputs = cases.map(
    ({ vector: { id, profile, algorithm, files, required, evaluatedAt }, descriptorSha256, oracleSha256 }) => ({
        id,
        profile,
        algorithm,
        files,
        required,
        evaluatedAt,
        descriptorSha256,
        oracleSha256,
    }),
);
const report = { version: 1, scope, commits, runtimes, inputs, rows, failures, optionalGaps };
validator("result")(report);
save("report.json", report);
const cell = (x) => {
    const text=JSON.stringify(x).replaceAll("|", "&#124;").replaceAll("\n", " ");
    return text.length>350?text.slice(0,346)+"… (report.json)":text;
};
const totals = new Map();
for (const {platform,status} of rows) {
    if (!totals.has(platform)) totals.set(platform,{pass:0,fail:0,unsupported:0});
    totals.get(platform)[status]++;
}
const md = [
    "# Independent reference verification",
    scope + " | failures " + failures + " | optional gaps " + optionalGaps,
    "",
    "| Platform | Passed | Failed | Unsupported |",
    "|---|---:|---:|---:|",
    ...Array.from(totals,([name,t])=>[name,t.pass,t.fail,t.unsupported].join(" | ")),
    "",
    "Failures appear first. See report.json for full traces and fields outside each adapter projection.",
    "",
    "| Vector | Profile | Platform | Test | First step | Pointer | Expected | Actual |",
    "|---|---|---|---|---|---|---|---|",
    ...rows.slice().sort((a,b)=>Number(b.status==="fail")-Number(a.status==="fail")).map((r) =>
        [
            r.id,
            r.profile,
            r.platform,
            r.status,
            r.first?.step ?? "—",
            r.first?.pointer ?? "—",
            cell(r.first ? r.first.expected : (r.expected.semantic ?? r.expected)),
            cell(r.first ? r.first.actual : (r.actual.semantic ?? r.actual)),
        ].join(" | "),
    ),
    "",
    "## Provenance",
    "",
    "~~~json",
    JSON.stringify({ commits, runtimes, inputs }, null, 2),
    "~~~",
    "",
];
writeFileSync(join(dir, "report.md"), md.join("\n"));
console.log(scope, cases.length, "vectors", failures, "failures", optionalGaps, "optional gaps");
if (failures) process.exitCode = 1;
