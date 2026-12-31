import { parseChannel } from "@/lib/chainRoutes/chainRoutes";
import type { Coin } from "@/lib/coins/coins";
import { coinSymbol, parseCoins } from "@/lib/coins/coins";
import type { MessageData, WrappedMessage } from "@/lib/messageData/messageData";
import { isCoin, isRecord, parseBase64Json, readPath, readWrappedMessage } from "@/lib/messageData/messageData";
import { messageNameOf, messageTypeLabel } from "@/lib/messageTypes/messageTypes";
import { VOTE_LABELS } from "@/lib/proposalVotes/proposalVotes";
import { formatLongDate } from "@/lib/statsFormat/statsFormat";
import type { ExplorerTransactionDetail } from "@/services/explorer-api/explorer-api.service";

type ExplorerEvent = ExplorerTransactionDetail["events"][number];

/** A piece of a sentence: plain text, or something the page shows in its own way, such as an account by its name. */
export type SummaryPart =
  | string
  | { kind: "account"; address: string }
  | { kind: "validator"; operatorAddress: string }
  | { kind: "deployment"; owner: string; dseq: string }
  | { kind: "proposal"; id: number }
  | { kind: "coins"; coins: Coin[] }
  | { kind: "chain"; channel: number }
  | { kind: "arrivedToken"; amount: string; path: string }
  | { kind: "code"; text: string };

type Fragment = SummaryPart | SummaryPart[] | undefined;
type Describe = (data: MessageData, events: ExplorerEvent[]) => SummaryPart[] | undefined;

const MAX_QUOTED_LENGTH = 120;
const DEPLOYMENT_ID_PATHS = ["id", "bidId", "leaseId", "orderId", "order"];
const PROVIDER_PATHS = ["provider", ...DEPLOYMENT_ID_PATHS.map(path => `${path}.provider`)];

const DESCRIPTIONS = new Map<string, Describe>(
  Object.entries({
    MsgSend: data => say`${account(data, "fromAddress")} sends ${coins(data, "amount")} to ${account(data, "toAddress")}`,
    MsgMultiSend: data => {
      const [input] = listAt(data, "inputs");
      const receivers = listAt(data, "outputs");
      return say`${account(input, "address")} sends ${coins(input, "coins")} to ${receivers.length === 1 ? account(receivers[0], "address") : `${receivers.length} accounts`}`;
    },
    MsgCreateVestingAccount: data =>
      say`${account(data, "fromAddress")} gives ${account(data, "toAddress")} ${coins(data, "amount")} that unlocks until ${date(Number(data.endTime) * 1000)}`,

    MsgDelegate: data => say`${account(data, "delegatorAddress")} stakes ${coins(data, "amount")} with ${validator(data, "validatorAddress")}`,
    MsgUndelegate: data => say`${account(data, "delegatorAddress")} unstakes ${coins(data, "amount")} from ${validator(data, "validatorAddress")}`,
    MsgBeginRedelegate: data =>
      say`${account(data, "delegatorAddress")} moves ${coins(data, "amount")} of stake from ${validator(data, "validatorSrcAddress")} to ${validator(data, "validatorDstAddress")}`,
    MsgCancelUnbondingDelegation: data =>
      say`${account(data, "delegatorAddress")} stops unstaking ${coins(data, "amount")} and stakes it with ${validator(data, "validatorAddress")} again`,
    MsgCreateValidator: data =>
      say`${validator(data, "validatorAddress")} starts as a validator named ${quote(readPath(data, "description.moniker"))} with ${coins(data, "value")} of stake`,
    MsgEditValidator: data => say`${validator(data, "validatorAddress")} changes ${data.commissionRate ? "its commission or details" : "its details"}`,
    MsgUnjail: data => say`${validator(data, "validatorAddr", "validatorAddress")} asks to validate again after being jailed`,

    MsgWithdrawDelegatorReward: (data, events) =>
      say`${account(data, "delegatorAddress")} claims ${eventCoins(events, "withdraw_rewards")}staking rewards from ${validator(data, "validatorAddress")}`,
    MsgWithdrawValidatorCommission: (data, events) =>
      say`${validator(data, "validatorAddress")} claims ${eventCoins(events, "withdraw_commission")}its commission`,
    MsgSetWithdrawAddress: data => say`${account(data, "delegatorAddress")} has its staking rewards paid to ${account(data, "withdrawAddress")}`,
    MsgFundCommunityPool: data => say`${account(data, "depositor")} gives ${coins(data, "amount")} to the community pool`,
    MsgDepositValidatorRewardsPool: data =>
      say`${account(data, "depositor")} adds ${coins(data, "amount")} to the rewards that ${validator(data, "validatorAddress")} shares out`,

    MsgVote: data => say`${account(data, "voter")} votes ${voteOption(data.option)} on ${proposal(data.proposalId)}`,
    MsgDeposit: data => say`${account(data, "depositor")} deposits ${coins(data, "amount")} on ${proposal(data.proposalId)}`,
    MsgSubmitProposal: (data, events) =>
      say`${account(data, "proposer")} submits ${optional(say`${proposal(eventAttribute(events, "submit_proposal", "proposal_id"))}, `)}${quote(data.title ?? readPath(data, "content.decoded.title"))}`,

    MsgGrantAllowance: data =>
      say`${account(data, "granter")} pays the transaction fees of ${account(data, "grantee")}${optional(say`, up to ${coins(data, "allowance.decoded.spendLimit", "allowance.decoded.basic.spendLimit")}`)}`,
    MsgRevokeAllowance: data => say`${account(data, "granter")} stops paying the transaction fees of ${account(data, "grantee")}`,
    MsgGrant: data =>
      say`${account(data, "granter")} lets ${account(data, "grantee")} act for it: ${grantedAction(readPath(data, "grant.authorization"))}${optional(say`, until ${date(Date.parse(String(readPath(data, "grant.expiration"))))}`)}`,
    MsgRevoke: data => say`${account(data, "granter")} no longer lets ${account(data, "grantee")} act for it: ${actionOf(data.msgTypeUrl)}`,
    MsgExec: data => say`${account(data, "grantee")} uses the permission it was given to do the following`,

    MsgCreateDeployment: data =>
      say`${account(data, "id.owner")} creates ${deployment(data)}${optional(say` with a deposit of ${coins(data, "deposit.amount", "deposit")}`)}`,
    MsgUpdateDeployment: data => say`${account(data, "id.owner")} updates ${deployment(data)}`,
    MsgCloseDeployment: data => say`${account(data, "id.owner")} closes ${deployment(data)}`,
    MsgDepositDeployment: data => say`${account(data, "depositor", "id.owner")} adds ${coins(data, "amount")} to ${deployment(data)}`,
    MsgAccountDeposit: data => say`${account(data, "signer")} adds ${coins(data, "deposit.amount")} to ${deployment(data)}`,
    MsgCloseGroup: data => say`${account(data, "id.owner")} closes group ${text(readPath(data, "id.gseq"))} of ${deployment(data)}`,
    MsgPauseGroup: data => say`${account(data, "id.owner")} pauses group ${text(readPath(data, "id.gseq"))} of ${deployment(data)}`,
    MsgStartGroup: data => say`${account(data, "id.owner")} starts group ${text(readPath(data, "id.gseq"))} of ${deployment(data)}`,

    MsgCreateBid: data => say`${account(data, ...PROVIDER_PATHS)} offers to run ${deployment(data)} for ${coins(data, "price")} per block`,
    MsgCloseBid: data => say`${account(data, ...PROVIDER_PATHS)} closes its bid on ${deployment(data)}`,
    MsgCreateLease: data => say`${account(data, "bidId.owner")} accepts the bid of ${account(data, ...PROVIDER_PATHS)} on ${deployment(data)}`,
    MsgCloseLease: data => say`${account(data, "id.owner", "leaseId.owner")} ends its lease with ${account(data, ...PROVIDER_PATHS)} on ${deployment(data)}`,
    MsgWithdrawLease: data => say`${account(data, ...PROVIDER_PATHS)} collects what it earned from ${deployment(data)}`,
    MsgLeaseStartReclaim: data => say`${account(data, ...PROVIDER_PATHS)} starts to take back the resources of ${deployment(data)}`,

    MsgCreateProvider: data => say`${account(data, "owner")} registers as a provider at ${code(data.hostUri)}`,
    MsgUpdateProvider: data => say`${account(data, "owner")} updates its provider at ${code(data.hostUri)}`,
    MsgDeleteProvider: data => say`${account(data, "owner")} removes its provider`,
    MsgSignProviderAttributes: data => say`${account(data, "auditor")} vouches for the attributes of the provider ${account(data, "owner")}`,
    MsgDeleteProviderAttributes: data => say`${account(data, "auditor")} no longer vouches for the attributes of the provider ${account(data, "owner")}`,
    MsgCreateCertificate: data => say`${account(data, "owner")} registers a certificate for reaching its deployments or provider`,
    MsgRevokeCertificate: data => say`${account(data, "id.owner")} revokes one of its certificates`,

    MsgMintACT: data => say`${account(data, "owner")} exchanges ${coins(data, "coinsToBurn")} for ACT`,
    MsgBurnACT: data => say`${account(data, "owner")} exchanges ${coins(data, "coinsToBurn")} for AKT`,
    MsgBurnMint: data => say`${account(data, "owner")} exchanges ${coins(data, "coinsToBurn")} for ${tokenName(data.denomToMint)}`,
    MsgAddPriceEntry: data =>
      say`${account(data, "signer")} reports a price of ${text(data.price)} ${text(readPath(data, "id.baseDenom"))} for ${tokenName(readPath(data, "id.denom"))}`,
    MsgSink: data => say`${account(data, "sender")} moves ${coins(data, "amount")} to Solana, to ${code(data.dest)}`,
    MsgReportOutcome: data =>
      say`${account(data, "reporter")} reports how the move to Solana by ${account(data, "id.owner")} went: ${text(readPath(data, "observation.outcome"))?.replace("OUTCOME_", "").toLowerCase()}`,
    MsgFreeze: data => say`${account(data, "address")} freezes its wallet for good, so its AKT can never move again`,
    MsgExecuteContract: data =>
      say`${account(data, "sender")} calls ${optional(say`${code(contractMethod(data))} of `)}the contract ${account(data, "contract")}`,

    MsgTransfer: data => say`${account(data, "sender")} sends ${coins(data, "token")} to ${code(data.receiver)} on ${chainOver(data.sourceChannel)}`,
    MsgRecvPacket: (data, events) => {
      const { tokens, sender, receiver, chain } = packetTransfer(data, "arriving");
      const wasAccepted = eventAttribute(events, "fungible_token_packet", "success");
      if (!tokens || !hasEvent(events, "recv_packet") || !wasAccepted) return describeRelay(data);

      return wasAccepted === "true"
        ? say`${account(data, "signer")} delivers ${tokens} from ${code(sender)} on ${chain} to ${accountOrText(receiver)}`
        : say`${account(data, "signer")} brings ${tokens} from ${code(sender)} on ${chain} to ${accountOrText(receiver)}, but Akash refused it`;
    },
    MsgAcknowledgement: (data, events) => {
      const { tokens, sender, receiver, chain } = packetTransfer(data, "sent");
      if (!tokens || !hasEvent(events, "acknowledge_packet") || !hasEvent(events, "fungible_token_packet")) return describeRelay(data);

      const wasRefused = readPath(parseBase64Json(data.acknowledgement), "error") !== undefined;
      return say`${account(data, "signer")} confirms that ${chain} ${wasRefused ? "refused" : "received"} ${tokens} from ${accountOrText(sender)} to ${code(receiver)}`;
    },
    MsgTimeout: (data, events) => {
      const { tokens, sender, receiver, chain } = packetTransfer(data, "sent");
      if (!tokens || !hasEvent(events, "timeout_packet") || !hasEvent(events, "timeout")) return describeRelay(data);

      return say`${account(data, "signer")} returns ${tokens} to ${accountOrText(sender)}, as the transfer to ${code(receiver)} on ${chain} took too long`;
    },
    MsgCreateClient: data => say`${account(data, "signer")} starts to keep track of another chain`,
    MsgUpdateClient: data => say`${account(data, "signer")} brings what Akash knows of another chain up to date, through ${text(data.clientId)}`,
    MsgUpgradeClient: data => say`${account(data, "signer")} follows the upgrade of another chain, through ${text(data.clientId)}`,
    MsgConnectionOpenInit: describeHandshake("connection", "connectionId"),
    MsgConnectionOpenTry: describeHandshake("connection", "connectionId"),
    MsgConnectionOpenAck: describeHandshake("connection", "connectionId"),
    MsgConnectionOpenConfirm: describeHandshake("connection", "connectionId"),
    MsgChannelOpenInit: describeHandshake("channel", "channelId"),
    MsgChannelOpenTry: describeHandshake("channel", "channelId"),
    MsgChannelOpenAck: describeHandshake("channel", "channelId"),
    MsgChannelOpenConfirm: describeHandshake("channel", "channelId")
  } satisfies Record<string, Describe>)
);

/** What a message does in one sentence; undefined for a message without a description or with a part missing, which is then shown by its data. */
export function describeMessage({ type, data }: WrappedMessage, events: ExplorerEvent[] = []): SummaryPart[] | undefined {
  return isRecord(data) ? DESCRIPTIONS.get(messageNameOf(type))?.(data, events) : undefined;
}

/** The messages an authorized execution runs. */
export function listExecutedMessages({ type, data }: WrappedMessage): WrappedMessage[] {
  if (messageNameOf(type) !== "MsgExec" || !isRecord(data)) return [];

  return listAt(data, "msgs").flatMap(value => readWrappedMessage(value) ?? []);
}

/** The position of the message that made the transaction fail, which the chain names in its error. */
export function findFailedMessage(error: string | null): number | undefined {
  const [, index] = error?.match(/message index: (\d+)/) ?? [];
  return index === undefined ? undefined : Number(index);
}

/** The reason alone, without the chain's fixed words in front of it. */
export function describeFailure(error: string | null): string | undefined {
  return error?.replace(/^failed to execute message; message index: \d+: /, "") || undefined;
}

/** A sentence, or undefined when any part of it is. */
function say(texts: TemplateStringsArray, ...fragments: Fragment[]): SummaryPart[] | undefined {
  if (fragments.includes(undefined)) return undefined;

  return texts.flatMap((words, index) => [words, ...[fragments[index] ?? []].flat()]).filter(part => part !== "");
}

function optional(parts: SummaryPart[] | undefined): SummaryPart[] {
  return parts ?? [];
}

function firstText(data: unknown, paths: string[]) {
  return paths.map(path => text(readPath(data, path))).find(value => value !== undefined);
}

function text(value: unknown): string | undefined {
  if (typeof value === "number") return String(value);
  return typeof value === "string" && value !== "" ? value : undefined;
}

function code(value: unknown): SummaryPart | undefined {
  const content = text(value);
  return content && { kind: "code", text: shorten(content) };
}

function quote(value: unknown): string | undefined {
  const content = text(value);
  return content && `“${shorten(content)}”`;
}

export function shorten(content: string) {
  return content.length > MAX_QUOTED_LENGTH ? `${content.slice(0, MAX_QUOTED_LENGTH)}…` : content;
}

function account(data: unknown, ...paths: string[]): SummaryPart | undefined {
  return toAccount(firstText(data, paths));
}

function toAccount(address: string | undefined): SummaryPart | undefined {
  return address?.startsWith("akash1") ? { kind: "account", address } : undefined;
}

function validator(data: unknown, ...paths: string[]): SummaryPart | undefined {
  const operatorAddress = firstText(data, paths);
  return operatorAddress?.startsWith("akashvaloper1") ? { kind: "validator", operatorAddress } : undefined;
}

function coins(data: unknown, ...paths: string[]): SummaryPart | undefined {
  const lists = paths.map(path => [readPath(data, path)].flat());
  const found = lists.find(list => list.length > 0 && list.every(isCoin));
  return found && { kind: "coins", coins: found as Coin[] };
}

function deployment(data: MessageData): SummaryPart | undefined {
  const [escrowOwner, escrowDseq] = text(readPath(data, "id.xid"))?.split("/") ?? [];
  const owner = firstText(
    data,
    DEPLOYMENT_ID_PATHS.map(path => `${path}.owner`)
  );
  const dseq = firstText(
    data,
    DEPLOYMENT_ID_PATHS.map(path => `${path}.dseq`)
  );

  if (owner && dseq) return { kind: "deployment", owner, dseq };
  return escrowOwner && escrowDseq ? { kind: "deployment", owner: escrowOwner, dseq: escrowDseq } : undefined;
}

function proposal(value: unknown): SummaryPart | undefined {
  const id = Number(text(value));
  return Number.isSafeInteger(id) && id > 0 ? { kind: "proposal", id } : undefined;
}

function voteOption(value: unknown): string | undefined {
  const option = text(value)?.replace("VOTE_OPTION_", "").toLowerCase();
  return Object.entries(VOTE_LABELS).find(([name]) => name === option)?.[1];
}

function date(time: number): string | undefined {
  return Number.isNaN(new Date(time).getTime()) ? undefined : formatLongDate(time);
}

function tokenName(value: unknown): string | undefined {
  const denom = text(value);
  return denom && (coinSymbol(denom) ?? denom);
}

/** A general permission names the message it is for, the others are for the one message in their own name. */
function grantedAction(value: unknown): string | undefined {
  const authorization = readWrappedMessage(value);
  if (!authorization) return undefined;

  const permittedMessage = readPath(authorization.data, "msg");
  return actionOf(permittedMessage ?? authorization.type.replace(/Authorization$/, ""));
}

function actionOf(value: unknown): string | undefined {
  const typeUrl = text(value);
  return typeUrl && messageTypeLabel(typeUrl).toLowerCase();
}

function contractMethod(data: MessageData): string | undefined {
  const call = parseBase64Json(data.msg);
  return isRecord(call) ? Object.keys(call)[0] : undefined;
}

/** A contract can send packets that read like a transfer from its own port, so only those of the transfer module's port count. */
function packetTransfer(data: MessageData, direction: "arriving" | "sent") {
  const akashPort = readPath(data, direction === "sent" ? "packet.sourcePort" : "packet.destinationPort");
  const transfer = akashPort === "transfer" ? parseBase64Json(readPath(data, "packet.data")) : undefined;
  const denom = text(readPath(transfer, "denom"));
  const path = direction === "sent" ? denom : denom && pathOnAkash(denom, data);

  return {
    tokens: transferredTokens(path, readPath(transfer, "amount")),
    sender: readPath(transfer, "sender"),
    receiver: readPath(transfer, "receiver"),
    chain: chainOver(readPath(data, direction === "sent" ? "packet.sourceChannel" : "packet.destinationChannel"))
  };
}

function chainOver(channelName: unknown): SummaryPart {
  const channel = parseChannel(text(channelName) ?? "");
  return channel === undefined ? "another chain" : { kind: "chain", channel };
}

/** A token that goes back the way it came loses that step of its path, and any other gains one, so nothing else can end up as plain `uakt`. */
function pathOnAkash(denom: string, data: MessageData): string {
  const returnPath = `${readPath(data, "packet.sourcePort")}/${readPath(data, "packet.sourceChannel")}/`;

  return denom.startsWith(returnPath)
    ? denom.slice(returnPath.length)
    : `${readPath(data, "packet.destinationPort")}/${readPath(data, "packet.destinationChannel")}/${denom}`;
}

function transferredTokens(path: string | undefined, amount: unknown): SummaryPart | undefined {
  const coin = { denom: path, amount };
  if (!isCoin(coin)) return undefined;

  return coin.denom.includes("/") ? { kind: "arrivedToken", amount: coin.amount, path: coin.denom } : { kind: "coins", coins: [coin] };
}

/** For a packet the chain did not act on, often because another relayer was first: nothing then vouches for what the packet says. */
function describeRelay(data: MessageData) {
  return say`${account(data, "signer")} passes on news from another chain`;
}

function accountOrText(value: unknown): SummaryPart | undefined {
  return toAccount(text(value)) ?? code(value);
}

function describeHandshake(subject: "channel" | "connection", idField: string): Describe {
  return data => say`${account(data, "signer")} takes a step to open ${optional(say`${text(data[idField])}, `)}a ${subject} with another chain`;
}

function hasEvent(events: ExplorerEvent[], type: string) {
  return events.some(event => event.type === type);
}

function eventAttribute(events: ExplorerEvent[], type: string, key: string): string | undefined {
  return events
    .filter(event => event.type === type)
    .flatMap(event => event.attributes)
    .find(([name]) => name === key)?.[1];
}

function eventCoins(events: ExplorerEvent[], type: string): SummaryPart[] {
  const found = parseCoins(eventAttribute(events, type, "amount") ?? "");
  return found.length > 0 ? [{ kind: "coins", coins: found }, " of "] : [];
}

function listAt(data: unknown, path: string): unknown[] {
  const value = readPath(data, path);
  return Array.isArray(value) ? value : [];
}
