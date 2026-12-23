import type { Coin } from "@/lib/coins/coins";

export type MessageData = Record<string, unknown>;

export interface WrappedMessage {
  type: string;
  data: unknown;
}

const NUMERIC = /^\d+(\.\d+)?$/;

/** The versions of a message spell its fields differently and the oldest split 64-bit numbers in two, so all are brought to one form. */
export function normalizeMessageData(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalizeMessageData);
  if (!isRecord(value)) return value;
  if (isSplitInteger(value)) return joinInteger(value);

  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => key !== "$type")
      .map(([key, entry]) => [toCamelCase(key), normalizeMessageData(entry)])
  );
}

export function isRecord(value: unknown): value is MessageData {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Reads `lease.id.owner` out of nested data; undefined as soon as a step is missing. */
export function readPath(data: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((value, key) => (isRecord(value) ? value[key] : undefined), data);
}

export function isCoin(value: unknown): value is Coin {
  return (
    isRecord(value) && Object.keys(value).length === 2 && typeof value.denom === "string" && typeof value.amount === "string" && NUMERIC.test(value.amount)
  );
}

/** Wrapped messages arrive with their own type and, when the indexer could read them, what they say. */
export function readWrappedMessage(value: unknown): WrappedMessage | undefined {
  return isRecord(value) && typeof value.typeUrl === "string" ? { type: value.typeUrl, data: value.decoded ?? null } : undefined;
}

/** For contract calls and transfers between chains, which carry their content as JSON in base64. */
export function parseBase64Json(value: unknown): unknown {
  if (typeof value !== "string") return undefined;

  try {
    return JSON.parse(decodeBase64(value) ?? "");
  } catch {
    return undefined;
  }
}

export function decodeBase64(value: string): string | undefined {
  try {
    return new TextDecoder().decode(Uint8Array.from(atob(value), character => character.charCodeAt(0)));
  } catch {
    return undefined;
  }
}

function toCamelCase(key: string) {
  return key.replace(/_([a-z\d])/g, (_, character: string) => character.toUpperCase());
}

function isSplitInteger(value: MessageData): value is { low: number; high: number; unsigned: boolean } {
  return Object.keys(value).length === 3 && Number.isInteger(value.low) && Number.isInteger(value.high) && typeof value.unsigned === "boolean";
}

function joinInteger({ low, high, unsigned }: { low: number; high: number; unsigned: boolean }) {
  const bits = (BigInt.asUintN(32, BigInt(high)) << BigInt(32)) | BigInt.asUintN(32, BigInt(low));
  return (unsigned ? bits : BigInt.asIntN(64, bits)).toString();
}
