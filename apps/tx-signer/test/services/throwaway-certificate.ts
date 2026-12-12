import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export type ThrowawayCertificate = { directory: string; certFile: string; keyFile: string };

/** Self-signed, so the certificate file is also the authority file that vouches for it. */
export function createThrowawayCertificate(usage: "serverAuth" | "clientAuth"): ThrowawayCertificate {
  const directory = mkdtempSync(join(tmpdir(), "throwaway-certificate-"));
  const certFile = join(directory, "certificate");
  const keyFile = join(directory, "private-key");

  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:prime256v1",
      "-nodes",
      "-days",
      "1",
      "-subj",
      "/CN=throwaway",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
      "-addext",
      `extendedKeyUsage=${usage}`,
      "-keyout",
      keyFile,
      "-out",
      certFile
    ],
    { stdio: "ignore" }
  );

  return { directory, certFile, keyFile };
}
