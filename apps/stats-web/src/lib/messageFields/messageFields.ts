import type { Coin } from "@/lib/coins/coins";
import { coinSymbol, parseCoins } from "@/lib/coins/coins";
import type { MessageData } from "@/lib/messageData/messageData";
import { decodeBase64, isCoin, isRecord, parseBase64Json, readWrappedMessage } from "@/lib/messageData/messageData";
import type { SummaryPart } from "@/lib/messageSummary/messageSummary";
import { messageTypeLabel } from "@/lib/messageTypes/messageTypes";
import { formatBytes } from "@/lib/statsFormat/statsFormat";

export type MessageField = { label: string; value: SummaryPart } | { label: string; fields: MessageField[] };

const MAX_TEXT_LENGTH = 300;
const CPU_UNITS_PER_CORE = 1000;
/** Anyone can put any JSON into a contract call or a packet, so how much of it is read has to end somewhere. */
const MAX_PAYLOAD_LENGTH = 20_000;
const MAX_PAYLOAD_DEPTH = 6;

/** Everything a message holds as labelled values, whatever its type; empty values are left out. */
export function toMessageFields(data: unknown): MessageField[] {
  return isRecord(data) ? Object.entries(data).flatMap(([key, value]) => toFields(key, value)) : [];
}

/** An event is a flat list, where a key can repeat; those left empty or that only repeat which message it came from add nothing. */
export function toEventFields({ attributes }: { attributes: string[][] }): MessageField[] {
  return attributes
    .filter(([key]) => key !== "msg_index")
    .flatMap(([key, value]) => {
      const coins = parseCoins(value);
      return coins.length > 0 && coins.every(isToken) ? [{ label: key, value: { kind: "coins" as const, coins } }] : toValueField(key, value);
    });
}

function toFields(key: string, value: unknown): MessageField[] {
  const label = toLabel(key);

  if (Array.isArray(value)) return toListFields(label, value);
  if (!isRecord(value)) return toValueField(label, value);
  if (isCoin(value)) return [{ label, value: { kind: "coins", coins: [value] } }];

  const amount = readAmount(key, value);
  if (amount !== undefined) return [{ label, value: amount }];

  const wrapped = readWrappedMessage(value);
  if (wrapped) return [{ label, fields: [{ label: "Type", value: messageTypeLabel(wrapped.type) }, ...toMessageFields(wrapped.data)] }];

  return toGroup(label, toMessageFields(value));
}

function toListFields(label: string, values: unknown[]): MessageField[] {
  if (values.length > 0 && values.every(isCoin)) return [{ label, value: { kind: "coins", coins: values } }];
  if (values.length > 0 && values.every(isAttribute))
    return toGroup(
      label,
      values.flatMap(({ key, value }) => toValueField(key, value))
    );
  if (values.length === 1) return toFields(label, values[0]);

  return values.flatMap((value, index) => toFields(`${label} ${index + 1}`, value));
}

function toValueField(label: string, value: unknown): MessageField[] {
  if (typeof value !== "string" || value === "") return toPlainField(label, value);

  const payload = readPayload(value);
  return payload ? toGroup(label, toPayloadFields(payload, 1)) : [{ label, value: toTextPart(value) }];
}

function readPayload(value: string): MessageData | undefined {
  const payload = value.length <= MAX_PAYLOAD_LENGTH ? parseBase64Json(value) : undefined;
  return isRecord(payload) ? payload : undefined;
}

/** Under the payload's own names and without reading amounts into it, since the chain does not vouch for what it says. */
function toPayloadFields(payload: object, depth: number): MessageField[] {
  return Object.entries(payload).flatMap(([label, value]) => {
    const nested = typeof value === "string" ? readPayload(value) : value;
    if (typeof nested !== "object" || nested === null) return toPlainField(label, value);

    return depth < MAX_PAYLOAD_DEPTH ? toGroup(label, toPayloadFields(nested, depth + 1)) : [{ label, value: "…" }];
  });
}

function toPlainField(label: string, value: unknown): MessageField[] {
  if (typeof value === "boolean") return [{ label, value: value ? "Yes" : "No" }];
  if (typeof value === "number") return [{ label, value: String(value) }];
  return typeof value === "string" && value !== "" ? [{ label, value: toTextPart(value) }] : [];
}

function toTextPart(value: string): SummaryPart {
  if (/^akash1[a-z\d]+$/.test(value)) return { kind: "account", address: value };
  if (/^akashvaloper1[a-z\d]+$/.test(value)) return { kind: "validator", operatorAddress: value };

  return value.length > MAX_TEXT_LENGTH ? `${value.slice(0, MAX_TEXT_LENGTH)}…` : value;
}

function toGroup(label: string, fields: MessageField[]): MessageField[] {
  return fields.length > 0 ? [{ label, fields }] : [];
}

/** Deployments ask for resources as `{ units: { val } }` or `{ quantity: { val } }`: thousandths of a CPU, whole GPUs and bytes. */
function readAmount(key: string, value: MessageData): string | undefined {
  const units = readResourceValue(value.units);
  if (units !== undefined) return key === "cpu" ? String(units / CPU_UNITS_PER_CORE) : String(units);

  const bytes = readResourceValue(value.name === undefined ? value.quantity ?? value : value);
  return bytes === undefined ? undefined : formatBytes(bytes);
}

/** Until deployments of version `v1beta4` the digits were themselves in base64, whose first character is then always a letter. */
function readResourceValue(value: unknown): number | undefined {
  if (!isRecord(value) || typeof value.val !== "string") return undefined;

  const digits = /^\d+$/.test(value.val) ? value.val : decodeBase64(value.val);
  return digits && /^\d+$/.test(digits) ? Number(digits) : undefined;
}

/** Tells an amount from other text that starts with digits, such as a hash. */
function isToken({ denom }: Coin) {
  return coinSymbol(denom) !== undefined || denom.startsWith("ibc/");
}

function isAttribute(value: unknown): value is { key: string; value: string } {
  return isRecord(value) && Object.keys(value).length === 2 && typeof value.key === "string" && typeof value.value === "string";
}

function toLabel(key: string) {
  const words = key.replace(/([a-z\d])([A-Z])/g, "$1 $2").toLowerCase();

  return words.charAt(0).toUpperCase() + words.slice(1);
}
