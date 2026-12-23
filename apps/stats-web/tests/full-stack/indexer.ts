import { spawn } from "node:child_process";
import { createWriteStream, mkdirSync } from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { PORTS } from "./ports";
import { FIRST_HEIGHT } from "./recorded-chain";

const INDEXER_DIR = path.resolve(__dirname, "../../../chain-indexer");
const LOG_DIR = path.resolve(__dirname, "../../test-results/indexer-logs");
const WAIT_LIMIT_MS = 120_000;

interface IndexerInput {
  role: "sync" | "backfill" | "jobs" | "api";
  port: number;
  databaseUri: string;
  env?: Record<string, string | number>;
}

export function startIndexer({ role, port, databaseUri, env = {} }: IndexerInput) {
  mkdirSync(LOG_DIR, { recursive: true });
  const log = createWriteStream(path.join(LOG_DIR, `${role}.log`));
  const chainUrl = `http://localhost:${PORTS.chain}`;
  const indexer = spawn("node", ["dist/server.js"], {
    cwd: INDEXER_DIR,
    env: {
      ...process.env,
      NETWORK: "mainnet",
      INDEXER_ROLE: role,
      PORT: String(port),
      POSTGRES_DB_URI: databaseUri,
      RPC_NODE_ENDPOINTS: chainUrl,
      SYNC_START_HEIGHT: String(FIRST_HEIGHT),
      PRICE_COINGECKO_ID: "",
      COINGECKO_API_URL: `${chainUrl}/coingecko`,
      KEYBASE_API_URL: `${chainUrl}/keybase`,
      ...Object.fromEntries(Object.entries(env).map(([name, value]) => [name, String(value)]))
    }
  });
  indexer.stdout.pipe(log);
  indexer.stderr.pipe(log);

  const exited = new Promise<number | null>(resolve => indexer.once("exit", resolve));

  return {
    finish: async () => {
      const code = await exited;
      if (code !== 0) throw new Error(`The indexer's ${role} role exited with code ${code}, see ${LOG_DIR}`);
    },
    stop: async () => {
      indexer.kill("SIGTERM");
      await exited;
    }
  };
}

export async function waitFor(what: string, isDone: () => Promise<boolean>): Promise<void> {
  const deadline = Date.now() + WAIT_LIMIT_MS;
  while (!(await isDone().catch(() => false))) {
    if (Date.now() > deadline) throw new Error(`The indexer did not finish ${what} in time, see ${LOG_DIR}`);
    await delay(250);
  }
}
