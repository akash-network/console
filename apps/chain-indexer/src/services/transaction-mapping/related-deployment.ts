import { asUint64String } from "@src/akash/uint64";

export interface RelatedDeployment {
  owner: string;
  dseq: string;
}

const AKASH_TYPE_PREFIX = "/akash.";
const MSG_EXEC_TYPE = "/cosmos.authz.v1beta1.MsgExec";
const DEPLOYMENT_ID_FIELDS = ["id", "bid_id", "bidId", "lease_id", "leaseId", "order", "deployment_id", "deploymentId"] as const;
const ESCROW_ACCOUNT_ID_PATTERN = /^(akash1[0-9a-z]+)\/(\d+)$/;
/** The escrow account scope of a deployment, as proto JSON names it and as a stored body numbers it. */
const DEPLOYMENT_ESCROW_SCOPES: unknown[] = [undefined, "deployment", 1];

/**
 * The deployment an Akash message is about, read from the deployment, group, order, bid or lease id in its body or proto JSON, or
 * from the escrow account id of a deposit; an authz exec is about the first deployment its decoded inner messages name.
 */
export function findRelatedDeployment(type: string, data: unknown): RelatedDeployment | null {
  if (!isRecord(data)) {
    return null;
  }
  if (type === MSG_EXEC_TYPE) {
    return findAmongExecutedMessages(data.msgs);
  }
  if (!type.startsWith(AKASH_TYPE_PREFIX)) {
    return null;
  }
  for (const field of DEPLOYMENT_ID_FIELDS) {
    const id = data[field];
    if (!isRecord(id)) {
      continue;
    }
    const dseq = asUint64String(id.dseq);
    if (typeof id.owner === "string" && dseq !== null) {
      return { owner: id.owner, dseq };
    }
    const escrowAccount = typeof id.xid === "string" && DEPLOYMENT_ESCROW_SCOPES.includes(id.scope) ? id.xid.match(ESCROW_ACCOUNT_ID_PATTERN) : null;
    if (escrowAccount) {
      return { owner: escrowAccount[1], dseq: escrowAccount[2] };
    }
  }
  return null;
}

function findAmongExecutedMessages(messages: unknown): RelatedDeployment | null {
  if (!Array.isArray(messages)) {
    return null;
  }
  for (const message of messages) {
    const related = isRecord(message) && typeof message.typeUrl === "string" ? findRelatedDeployment(message.typeUrl, message.decoded) : null;
    if (related) {
      return related;
    }
  }
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
