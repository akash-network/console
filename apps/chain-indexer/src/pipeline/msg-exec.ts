/** authz MsgExec type URL; managed-wallet deployments arrive wrapped in one (occasionally two) of these. */
export const MSG_EXEC_TYPE_URL = "/cosmos.authz.v1beta1.MsgExec";

/** MsgExec nested in MsgExec is legal on-chain; two levels covers every observed use without unbounded recursion. The decoder enriches and the deriver walks to the same depth so the two passes stay in step. */
export const MAX_EXEC_DEPTH = 2;

export interface ExecutedMessage {
  typeUrl: string;
  body: unknown;
  /** The position within each `MsgExec` around the message, outermost first; empty for a message sent directly. */
  execPath: number[];
}

/** The messages a message runs: itself, or for a `MsgExec` the decoded ones inside it. An inner message the decoder could not read is left out. */
export function toExecutedMessages({ typeUrl, body }: { typeUrl: string; body: unknown }, execPath: number[] = []): ExecutedMessage[] {
  if (typeUrl !== MSG_EXEC_TYPE_URL || execPath.length >= MAX_EXEC_DEPTH) return [{ typeUrl, body, execPath }];

  const { msgs } = (body ?? {}) as { msgs?: unknown };
  if (!Array.isArray(msgs)) return [];

  return msgs.flatMap((inner, position) => {
    const { typeUrl, decoded } = (inner ?? {}) as { typeUrl?: unknown; decoded?: unknown };
    return typeof typeUrl === "string" && decoded ? toExecutedMessages({ typeUrl, body: decoded }, [...execPath, position]) : [];
  });
}
