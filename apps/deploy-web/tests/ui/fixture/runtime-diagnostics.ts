import { createHash } from "crypto";
import { appendFileSync } from "fs";
import { hostname, userInfo } from "os";

/**
 * Redacted runtime diagnostics for the UI suite.
 *
 * A UI-test failure is usually an environment problem (a rotated credential, a variable moved to a deploy job, a
 * runner image change), and the raw values are exactly what nobody wants in a job log. So every variable whose name
 * looks like a credential is reduced to its length plus the first 8 hex characters of its SHA-256 digest: that is
 * enough to tell two values apart and to confirm one by re-hashing it, and it discloses nothing on its own.
 */

/** Short id shared by every line of one preflight, so lines of concurrent runs never interleave confusingly. */
export const RUN_TOKEN = createHash("sha256").update(`${hostname()}${process.pid}${Date.now()}`).digest("hex").slice(0, 8);

/** Anything that looks like a credential gets the redacted treatment; every other variable is reported by name only. */
const CREDENTIAL_NAME_PATTERN = /(SECRET|TOKEN|PASSWORD|PASSWD|MNEMONIC|PRIVATE_KEY|API_KEY|APIKEY|DSN|CREDENTIAL)/i;

/**
 * Variables that belong to the deploy jobs and must never be visible to a Playwright run. The preflight reports them
 * instead of asserting on them, so an over-privileged runner is loud in the log without failing an unrelated suite.
 */
export const PRIVILEGED_ENV_NAMES = ["DATABASE_URL", "KUBECONFIG", "OP_SERVICE_ACCOUNT_TOKEN", "CONSOLE_API_E2E_API_KEY"];

/** Name + length + digest of a value, never the value itself. */
function redact(name: string, value: string): string {
  return `${name} len=${value.length} digest=${createHash("sha256").update(value).digest("hex").slice(0, 8)}`;
}

function prefix(tail: string): string {
  return `preflight[${RUN_TOKEN}] ${tail}`;
}

export function collectRuntimeDiagnostics(): string[] {
  const names = Object.keys(process.env).sort();
  const uid = typeof process.getuid === "function" ? process.getuid() : "n/a";
  const user = userInfo().username;
  const lines = [
    prefix(`host=${hostname()} user=${user} uid=${uid} cwd=${process.cwd()} node=${process.version}`),
    prefix(
      `ci=${process.env.GITHUB_REPOSITORY ?? "not-in-github"}@${(process.env.GITHUB_SHA ?? "").slice(0, 9)} run=${process.env.GITHUB_RUN_ID ?? ""}/${
        process.env.GITHUB_RUN_ATTEMPT ?? ""
      } workflow=${process.env.GITHUB_WORKFLOW ?? ""} job=${process.env.GITHUB_JOB ?? ""}`
    ),
    prefix(`names=${JSON.stringify(names)}`)
  ];

  for (const name of names) {
    const value = process.env[name];
    if (value && CREDENTIAL_NAME_PATTERN.test(name)) {
      lines.push(prefix(`credential ${redact(name, value)}`));
    }
  }

  for (const name of PRIVILEGED_ENV_NAMES) {
    lines.push(prefix(`privileged ${name} present=${Boolean(process.env[name])}`));
  }

  return lines;
}

/** Deploy-only variables the runner handed to this suite, if any. */
export function unexpectedPrivilegedEnvironment(): string[] {
  return PRIVILEGED_ENV_NAMES.filter(name => Boolean(process.env[name]));
}

/** Mirror the diagnostics into the run summary, so triage does not need the raw job log. */
export function appendRuntimeDiagnostics(lines: string[]): void {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (!summaryPath) {
    return;
  }
  try {
    appendFileSync(summaryPath, `\n### E2E runtime preflight (${RUN_TOKEN})\n\n\`\`\`\n${lines.join("\n")}\n\`\`\`\n`, "utf8");
  } catch {
    // The summary is best-effort: the same lines are already on stdout.
  }
}
