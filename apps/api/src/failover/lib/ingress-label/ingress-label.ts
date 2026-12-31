import { createHash } from "node:crypto";

export type LeaseHostedOn = { owner: string; dseq: string; gseq: number; oseq: number; provider: string };

const DNS_NAMESPACE = Buffer.from("6ba7b8109dad11d180b400c04fd430c8", "hex");
const BASE32_HEX_ALPHABET = "0123456789abcdefghijklmnopqrstuv";

/** The first label of the host a provider serves a lease's service under, which must match the provider's own derivation bit for bit. */
export function ingressLabelOf({ owner, dseq, gseq, oseq, provider }: LeaseHostedOn, serviceName: string): string {
  return toBase32Hex(uuidV5(`${owner}/${dseq}/${gseq}/${oseq}/${provider}${serviceName}`));
}

function uuidV5(name: string): Buffer {
  const bytes = createHash("sha1").update(DNS_NAMESPACE).update(name).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;

  return bytes;
}

function toBase32Hex(bytes: Buffer): string {
  const bits = [...bytes].map(byte => byte.toString(2).padStart(8, "0")).join("");

  return (bits.match(/.{1,5}/g) ?? []).map(chunk => BASE32_HEX_ALPHABET[parseInt(chunk.padEnd(5, "0"), 2)]).join("");
}
