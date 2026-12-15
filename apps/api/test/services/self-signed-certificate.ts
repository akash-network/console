import { generateKeyPairSync, type KeyObject, randomBytes, sign } from "node:crypto";

const ECDSA_WITH_SHA256 = "2a8648ce3d040302";
const COMMON_NAME = "550403";

/** Node can sign but not issue certificates, so this assembles the DER of a self-signed P-256 certificate itself. */
export function createSelfSignedCertificate(input: { commonName?: string; privateKey?: KeyObject; publicKey?: KeyObject } = {}) {
  const pair =
    input.privateKey && input.publicKey ? { privateKey: input.privateKey, publicKey: input.publicKey } : generateKeyPairSync("ec", { namedCurve: "P-256" });
  const name = sequence(set(sequence(der(0x06, Buffer.from(COMMON_NAME, "hex")), der(0x0c, Buffer.from(input.commonName ?? "registry-token")))));
  const algorithm = sequence(der(0x06, Buffer.from(ECDSA_WITH_SHA256, "hex")));
  const now = Date.now();
  const tbs = sequence(
    der(0xa0, der(0x02, Buffer.from([2]))),
    der(0x02, Buffer.concat([Buffer.from([1]), randomBytes(8)])),
    algorithm,
    name,
    sequence(utcTime(new Date(now - 60_000)), utcTime(new Date(now + 24 * 60 * 60 * 1000))),
    name,
    pair.publicKey.export({ type: "spki", format: "der" })
  );
  const signature = sign("sha256", tbs, pair.privateKey);
  const certificate = sequence(tbs, algorithm, der(0x03, Buffer.concat([Buffer.from([0]), signature])));

  return {
    privateKeyPem: pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    publicKey: pair.publicKey,
    certificatePem: `-----BEGIN CERTIFICATE-----\n${certificate.toString("base64").replace(/(.{64})/g, "$1\n")}\n-----END CERTIFICATE-----\n`,
    certificateDer: certificate
  };
}

function der(tag: number, ...contents: Buffer[]): Buffer {
  const body = Buffer.concat(contents);

  return Buffer.concat([Buffer.from([tag]), lengthOf(body.length), body]);
}

function lengthOf(length: number): Buffer {
  if (length < 0x80) return Buffer.from([length]);

  const bytes = Buffer.from(length.toString(16).padStart(length > 0xff ? 4 : 2, "0"), "hex");

  return Buffer.concat([Buffer.from([0x80 | bytes.length]), bytes]);
}

function sequence(...contents: Buffer[]): Buffer {
  return der(0x30, ...contents);
}

function set(...contents: Buffer[]): Buffer {
  return der(0x31, ...contents);
}

function utcTime(date: Date): Buffer {
  return der(0x17, Buffer.from(`${date.toISOString().slice(2, 19).replace(/[-:T]/g, "")}Z`));
}
