import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { brotliCompressSync, brotliDecompressSync, constants } from "node:zlib";

import { close, listen } from "./http-server";
import { shortenState, withoutSignatures } from "./shorten-answer";

/** The block that brought in proposal 354, and a run of blocks from the days its vote was open. */
export const PROPOSAL_HEIGHT = 29_982_110;
export const FIRST_HEIGHT = 29_982_576;
export const LAST_HEIGHT = 29_982_599;

const RECORDING_FILE = path.join(__dirname, "recordings", `mainnet-${FIRST_HEIGHT}.json.br`);

/** The account whose pages the tests open; it votes in the recorded blocks. */
export const BROWSED_ACCOUNT = "akash1upg7lykc7sxkp045p5f4xmqclxczh5yf3l00a4";

/** Read only by the jobs that compare the index with the whole chain, which fail here and which no page depends on. */
const LEFT_OUT = new Set(["/akash.deployment.v1beta4.Query/Deployments", "/akash.market.v1beta5.Query/Leases", "/cosmos.gov.v1.Query/Votes"]);

/** The same jobs ask this about accounts they pick at random, and the pages ask it about the one they show. */
const RECORDED_FOR_BROWSED_ACCOUNT = new Set([
  "/cosmos.bank.v1beta1.Query/AllBalances",
  "/cosmos.staking.v1beta1.Query/DelegatorDelegations",
  "/cosmos.staking.v1beta1.Query/DelegatorUnbondingDelegations"
]);

type Recording = Record<string, unknown>;

export function readRecording(): Recording {
  return existsSync(RECORDING_FILE) ? JSON.parse(brotliDecompressSync(readFileSync(RECORDING_FILE)).toString()) : {};
}

/** Answers as a mainnet node did at the last recorded height, and with `RECORD_CHAIN_FROM` set, asks that node for what is missing and keeps it. */
export async function startRecordedChain(port: number) {
  const node = process.env.RECORD_CHAIN_FROM;
  const recording = readRecording();

  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    const key = toKey(url);

    if (node && !(key in recording)) recording[key] = await askNode(node, url);
    const answer = isAheadOfTheChain(url)
      ? { error: { data: `height must be less than or equal to the current blockchain height ${LAST_HEIGHT}` } }
      : recording[key];

    response.writeHead(answer === undefined ? 404 : 200, { "content-type": "application/json" });
    response.end(JSON.stringify(answer ?? { error: `Not recorded: ${key}` }));
  });
  await listen(server, port);

  return async function stopRecordedChain() {
    await close(server);
    if (node) writeFileSync(RECORDING_FILE, compress(recording));
  };
}

/** Every state query is answered as of the last height, so the height is not part of what was asked. */
function toKey({ pathname, searchParams }: URL): string {
  if (pathname === "/abci_query") return `${pathname}?path=${searchParams.get("path")}&data=${searchParams.get("data")}`;
  return searchParams.size > 0 ? `${pathname}?${searchParams}` : pathname;
}

function isAheadOfTheChain({ pathname, searchParams }: URL): boolean {
  return pathname.startsWith("/block") && Number(searchParams.get("height")) > LAST_HEIGHT;
}

async function askNode(node: string, url: URL): Promise<unknown> {
  if (url.pathname === "/status") return await statusAtLastHeight(node);
  if (url.pathname === "/block") return withoutSignatures(await askFor(node, url));
  if (url.pathname === "/block_results") return await askFor(node, url);
  if (url.pathname !== "/abci_query") return undefined;

  const queryPath = url.searchParams.get("path")!.replaceAll('"', "");
  const isAboutBrowsedAccount = url.searchParams.get("data")!.includes(Buffer.from(BROWSED_ACCOUNT).toString("hex"));
  if (LEFT_OUT.has(queryPath) || (RECORDED_FOR_BROWSED_ACCOUNT.has(queryPath) && !isAboutBrowsedAccount)) return undefined;
  url.searchParams.set("height", String(LAST_HEIGHT));
  return shortenState(queryPath, await askFor(node, url));
}

async function askFor(node: string, { pathname, search }: URL): Promise<unknown> {
  const answer = await (await fetch(`${node}${pathname}${search}`)).json();
  if (answer.error || answer.result.response?.code) throw new Error(`The node does not answer ${pathname}${search}: ${JSON.stringify(answer).slice(0, 500)}`);
  return answer;
}

async function statusAtLastHeight(node: string) {
  const [status, block] = await Promise.all(["/status", `/block?height=${LAST_HEIGHT}`].map(async request => (await fetch(node + request)).json()));
  return {
    result: {
      node_info: { network: status.result.node_info.network },
      sync_info: { latest_block_height: String(LAST_HEIGHT), latest_block_time: block.result.block.header.time }
    }
  };
}

function compress(recording: Recording): Buffer {
  const sorted = Object.fromEntries(Object.entries(recording).sort(([a], [b]) => a.localeCompare(b)));
  return brotliCompressSync(JSON.stringify(sorted), { params: { [constants.BROTLI_PARAM_LGWIN]: 24 } });
}
