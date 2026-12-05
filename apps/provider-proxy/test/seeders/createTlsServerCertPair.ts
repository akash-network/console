import { webcrypto, X509Certificate } from "node:crypto";

import type { CertPair } from "./createX509CertPair";

const OID = {
  ecdsaWithSHA256: "1.2.840.10045.4.3.2",
  commonName: "2.5.4.3",
  keyUsage: "2.5.29.15",
  extKeyUsage: "2.5.29.37",
  basicConstraints: "2.5.29.19",
  serverAuth: "1.3.6.1.5.5.7.3.1"
};

/**
 * A self-signed ECDSA certificate a TLS server can present to any client.
 * The certificates of createX509CertPair carry Akash's keyEncipherment + dataEncipherment key usage, which BoringSSL (bun) refuses for an
 * ECDSA server key even with verification off, so specs that open a real TLS connection use this one with digitalSignature + serverAuth.
 */
export async function createTlsServerCertPair({ commonName }: { commonName: string }): Promise<CertPair> {
  const keys = await webcrypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const spki = [...new Uint8Array(await webcrypto.subtle.exportKey("spki", keys.publicKey))];
  const pkcs8 = new Uint8Array(await webcrypto.subtle.exportKey("pkcs8", keys.privateKey));
  const signatureAlgorithm = seq(oid(OID.ecdsaWithSHA256));
  const name = seq(set(seq(oid(OID.commonName), tlv(TAG.UTF8_STRING, [...Buffer.from(commonName)]))));
  const now = Date.now();

  const tbs = seq(
    tlv(0xa0, integer([2])),
    integer([...webcrypto.getRandomValues(new Uint8Array(8))]),
    signatureAlgorithm,
    name,
    seq(utcTime(new Date(now - 60 * 60 * 1000)), utcTime(new Date(now + 24 * 60 * 60 * 1000))),
    name,
    spki,
    tlv(
      0xa3,
      seq(
        extension(OID.keyUsage, true, tlv(TAG.BIT_STRING, [7, 0x80])),
        extension(OID.extKeyUsage, false, seq(oid(OID.serverAuth))),
        extension(OID.basicConstraints, true, seq())
      )
    )
  );
  const rawSignature = new Uint8Array(await webcrypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, keys.privateKey, Uint8Array.from(tbs)));
  const signature = seq(integer([...rawSignature.slice(0, 32)]), integer([...rawSignature.slice(32)]));
  const certificate = seq(tbs, signatureAlgorithm, tlv(TAG.BIT_STRING, [0, ...signature]));

  return {
    cert: new X509Certificate(Buffer.from(certificate)),
    key: toPem(pkcs8, "PRIVATE KEY")
  };
}

const TAG = { BOOLEAN: 0x01, INTEGER: 0x02, BIT_STRING: 0x03, OCTET_STRING: 0x04, OID: 0x06, UTF8_STRING: 0x0c, UTC_TIME: 0x17, SEQUENCE: 0x30, SET: 0x31 };

function tlv(tag: number, content: number[]): number[] {
  return [tag, ...length(content.length), ...content];
}

function length(value: number): number[] {
  if (value < 0x80) return [value];
  const bytes: number[] = [];
  for (let rest = value; rest > 0; rest = Math.floor(rest / 256)) bytes.unshift(rest & 0xff);
  return [0x80 | bytes.length, ...bytes];
}

function seq(...items: number[][]): number[] {
  return tlv(TAG.SEQUENCE, items.flat());
}

function set(...items: number[][]): number[] {
  return tlv(TAG.SET, items.flat());
}

function integer(magnitude: number[]): number[] {
  let bytes = magnitude;
  while (bytes.length > 1 && bytes[0] === 0) bytes = bytes.slice(1);
  return tlv(TAG.INTEGER, bytes[0] & 0x80 ? [0, ...bytes] : bytes);
}

function oid(dotted: string): number[] {
  const [first, second, ...rest] = dotted.split(".").map(Number);
  const body = [40 * first + second];
  for (const arc of rest) {
    const group = [arc & 0x7f];
    for (let high = Math.floor(arc / 128); high > 0; high = Math.floor(high / 128)) group.unshift((high & 0x7f) | 0x80);
    body.push(...group);
  }
  return tlv(TAG.OID, body);
}

function extension(id: string, critical: boolean, value: number[]): number[] {
  return seq(oid(id), ...(critical ? [tlv(TAG.BOOLEAN, [0xff])] : []), tlv(TAG.OCTET_STRING, value));
}

function utcTime(date: Date): number[] {
  const text = date.toISOString().replace(/[-:T]/g, "").slice(2, 14) + "Z";
  return tlv(TAG.UTC_TIME, [...Buffer.from(text)]);
}

function toPem(der: Uint8Array, label: string): string {
  const lines =
    Buffer.from(der)
      .toString("base64")
      .match(/.{1,64}/g) ?? [];
  return `-----BEGIN ${label}-----\n${lines.join("\n")}\n-----END ${label}-----\n`;
}
