import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const gitSSL = "C:/Program Files/Git/ucrt64/bin/openssl.exe";
export const executable = process.env.OPENSSL_BIN || (existsSync(gitSSL) ? gitSSL : "openssl");

function invoke(args, check = false) {
    const p = spawnSync(executable, args, { encoding: "utf8", timeout: 15000, windowsHide: true });
    if (p.error) throw p.error;
    if (!check && p.status === 0) return p.stdout.trim();
    if (check && p.status === 0 && p.stdout.trim() === "Signature Verified Successfully") return true;
    if (
        check &&
        p.status === 1 &&
        p.stdout.trim() === "Signature Verification Failure" &&
        !/unsupported|initialization error|error setting|unable to|error reading/i.test(p.stderr)
    )
        return false;
    const error = new Error("OpenSSL " + args[0] + " exit " + p.status + " " + p.stdout + p.stderr);
    if (check && /unsupported|unknown digest|unknown algorithm|not supported/i.test(p.stderr))
        error.code = "UNAVAILABLE_ALGORITHM";
    throw error;
}

export function inventory() {
    return {
        executable,
        version: invoke(["version"]),
        providers: invoke(["list", "-providers"]),
        signatures: invoke(["list", "-signature-algorithms"]),
        digests: invoke(["list", "-digest-algorithms"]),
        curves: invoke(["ecparam", "-list_curves"]),
    };
}

export function options(alg, context) {
    const digest = { "ECDSA-P192": "sha256", "ECDSA-P256": "sha256", "ECDSA-P384": "sha384", "ECDSA-P521": "sha512" }[
        alg
    ];
    return [
        "-rawin",
        ...(digest ? ["-digest", digest] : []),
        ...(/ph$|ctx$/.test(alg) ? ["-pkeyopt", "instance:" + alg] : []),
        ...(context ? ["-pkeyopt", "hexcontext-string:" + context.toString("hex")] : []),
    ];
}

// Always pass message bytes. Ed*ph prehashing belongs to the selected instance.
export function verify(alg, key, message, signature, context) {
    const dir = mkdtempSync(join(tmpdir(), "chargy-"));
    try {
        const file = (name, bytes) => {
            const path = join(dir, name);
            writeFileSync(path, bytes);
            return path;
        };
        return invoke(
            [
                "pkeyutl",
                "-verify",
                "-pubin",
                "-keyform",
                "DER",
                "-inkey",
                file("key", key),
                "-in",
                file("message", message),
                "-sigfile",
                file("sig", signature),
                ...options(alg, context),
            ],
            true,
        );
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}
