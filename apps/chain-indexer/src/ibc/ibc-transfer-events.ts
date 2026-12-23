import { z } from "zod";

import type { ExplorerEvent } from "@src/events/explorer-events";
import { stripNulCharacters } from "@src/lib/strip-nul-characters";
import { denomOfPath } from "@src/services/tokens/token-denom";

export type IbcTransferDirection = "in" | "out";
export type IbcTransferOutcome = "received" | "refused" | "timed_out";

export interface IbcTransferKey {
  direction: IbcTransferDirection;
  channel: number;
  sequence: number;
}

/** A transfer the first time Akash sees it: one leaving waits for its outcome, one arriving has it at once. */
export interface StartedIbcTransfer extends IbcTransferKey {
  denom: string;
  amount: string;
  sender: string;
  receiver: string;
  outcome: IbcTransferOutcome | null;
}

export interface SettledIbcTransfer extends IbcTransferKey {
  outcome: IbcTransferOutcome;
}

export interface IbcTransferChanges {
  started: StartedIbcTransfer[];
  settled: SettledIbcTransfer[];
}

export const IBC_TRANSFER_EVENT_TYPES = ["send_packet", "write_acknowledgement", "acknowledge_packet", "timeout_packet"];

/** Contracts open channels from ports of their own, whose packets can hold anything. */
const TRANSFER_PORT = "transfer";
/** Another chain may write addresses and denoms of any length into a packet, and Akash allows neither to be longer. */
const MAX_STORED_LENGTH = 128;

const PacketDataSchema = z.object({
  denom: z.string().min(1),
  amount: z.string().regex(/^\d{1,78}$/),
  sender: z.string(),
  receiver: z.string()
});

/**
 * What a transaction's events say about token transfers with other chains. A relayer that delivers what another one already did still leaves a
 * `recv_packet` or `acknowledge_packet` on older blocks, so an arrival counts by its acknowledgement and a confirmation by the transfer module's own event.
 */
export function readIbcTransferChanges(events: readonly ExplorerEvent[]): IbcTransferChanges {
  const changes: IbcTransferChanges = { started: [], settled: [] };
  let confirmed: IbcTransferKey | undefined;

  for (const { type, attributes } of events) {
    const values = new Map(attributes);

    if (type === "send_packet") {
      const key = toKey("out", values);
      const packet = readPacketData(values);
      if (key && packet) changes.started.push({ ...key, ...packet, denom: toStoredText(denomOfPath(packet.denom)), outcome: null });
    } else if (type === "write_acknowledgement") {
      const key = toKey("in", values);
      const packet = readPacketData(values);
      if (key && packet) {
        const denom = toStoredText(denomOfPath(pathOnAkash(packet.denom, values)));
        changes.started.push({ ...key, ...packet, denom, outcome: readAcknowledgement(values) });
      }
    } else if (type === "recv_packet") {
      confirmed = undefined;
    } else if (type === "acknowledge_packet") {
      confirmed = toKey("out", values);
    } else if (type === "fungible_token_packet" && confirmed && (values.has("success") || values.has("error"))) {
      changes.settled.push({ ...confirmed, outcome: values.has("error") ? "refused" : "received" });
      confirmed = undefined;
    } else if (type === "timeout_packet") {
      const key = toKey("out", values);
      if (key) changes.settled.push({ ...key, outcome: "timed_out" });
    }
  }

  return changes;
}

function toKey(direction: IbcTransferDirection, values: Map<string, string>): IbcTransferKey | undefined {
  const side = direction === "out" ? "src" : "dst";
  const channel = values.get(`packet_${side}_channel`)?.match(/^channel-(\d+)$/)?.[1];
  const sequence = Number(values.get("packet_sequence"));
  if (values.get(`packet_${side}_port`) !== TRANSFER_PORT || channel === undefined || !Number.isSafeInteger(sequence)) return undefined;

  return { direction, channel: Number(channel), sequence };
}

function readPacketData(values: Map<string, string>) {
  const { data } = PacketDataSchema.safeParse(readJson(values, "packet_data"));
  if (!data) return undefined;

  return { ...data, sender: toStoredText(data.sender), receiver: toStoredText(data.receiver) };
}

function toStoredText(text: string) {
  return stripNulCharacters(text).slice(0, MAX_STORED_LENGTH);
}

function readAcknowledgement(values: Map<string, string>): IbcTransferOutcome {
  const { data } = z.object({ error: z.unknown().refine(error => error !== undefined) }).safeParse(readJson(values, "packet_ack"));
  return data ? "refused" : "received";
}

/** Older blocks write a packet out, newer ones only as hex. */
function readJson(values: Map<string, string>, key: string): unknown {
  const text = values.get(key) || Buffer.from(values.get(`${key}_hex`) ?? "", "hex").toString();
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** A token that goes back the way it came loses that step of its path, and any other gains one. */
function pathOnAkash(path: string, values: Map<string, string>): string {
  const returnPath = `${values.get("packet_src_port")}/${values.get("packet_src_channel")}/`;

  return path.startsWith(returnPath) ? path.slice(returnPath.length) : `${values.get("packet_dst_port")}/${values.get("packet_dst_channel")}/${path}`;
}
