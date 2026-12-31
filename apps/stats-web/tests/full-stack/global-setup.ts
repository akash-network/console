import postgres from "postgres";

import { startGateway } from "./gateway";
import { startIndexer, waitFor } from "./indexer";
import { PORTS } from "./ports";
import { LAST_HEIGHT, PROPOSAL_HEIGHT, startRecordedChain } from "./recorded-chain";

const SERVER_URI = process.env.FULL_STACK_POSTGRES_URI ?? "postgres://postgres:password@localhost:5432/postgres";
const INDEXER_API_URL = `http://localhost:${PORTS.indexerApi}`;

const JOBS_BEHIND_PAGES = ["account-ranks", "gov-proposals", "ibc-channels", "live-tally", "network-info", "tokens"];

interface IndexerStatus {
  data: {
    checkpoints: Array<{ stream: string; lastHeight: number }>;
    jobs: Array<{ name: string; lastStatus: string }>;
  };
}

/** Indexes the recorded blocks into a new database with the real indexer, the way each of its roles does it in production, and serves the result. */
export default async function globalSetup() {
  const stops: Array<() => Promise<unknown>> = [];
  const stopAll = async () => {
    for (const stop of stops.reverse()) await stop();
  };

  try {
    const database = await createDatabase();
    stops.push(database.drop);
    stops.push(await startRecordedChain(PORTS.chain));

    const submission = startIndexer({
      role: "backfill",
      port: PORTS.sync,
      databaseUri: database.uri,
      env: { BACKFILL_FROM_HEIGHT: PROPOSAL_HEIGHT, BACKFILL_TO_HEIGHT: PROPOSAL_HEIGHT }
    });
    await submission.finish();

    stops.push(startIndexer({ role: "sync", port: PORTS.sync, databaseUri: database.uri }).stop);
    stops.push(startIndexer({ role: "api", port: PORTS.indexerApi, databaseUri: database.uri }).stop);
    await waitFor("every block and the staking snapshot", async () => {
      const { checkpoints } = (await readStatus()).data;
      return ["sync", "staking-snapshot"].every(name => checkpoints.some(({ stream, lastHeight }) => stream === name && lastHeight === LAST_HEIGHT));
    });

    stops.push(startIndexer({ role: "jobs", port: PORTS.jobs, databaseUri: database.uri }).stop);
    await waitFor("the jobs the pages depend on", async () => {
      const { jobs } = (await readStatus()).data;
      return JOBS_BEHIND_PAGES.every(job => jobs.some(({ name, lastStatus }) => name === job && lastStatus === "success"));
    });

    stops.push(await startGateway(PORTS.gateway, INDEXER_API_URL));
  } catch (error) {
    await stopAll();
    throw error;
  }

  return stopAll;
}

async function readStatus(): Promise<IndexerStatus> {
  return (await fetch(`${INDEXER_API_URL}/v1/status`)).json() as Promise<IndexerStatus>;
}

async function createDatabase() {
  const name = `explorer_full_stack_${Date.now()}`;
  const server = postgres(SERVER_URI, { max: 1 });
  await server.unsafe(`CREATE DATABASE ${name}`);

  const uri = new URL(SERVER_URI);
  uri.pathname = `/${name}`;
  return {
    uri: uri.toString(),
    drop: async () => {
      await server.unsafe(`DROP DATABASE ${name}`);
      await server.end();
    }
  };
}
