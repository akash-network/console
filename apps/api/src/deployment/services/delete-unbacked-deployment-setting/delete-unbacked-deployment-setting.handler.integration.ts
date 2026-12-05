import { afterEach, describe, expect, it } from "bun:test";
import { addMinutes } from "date-fns";
import { eq } from "drizzle-orm";
import nock from "nock";
import { container } from "tsyringe";

import type { ApiPgDatabase } from "@src/core";
import { JOB_NAME, POSTGRES_DB, resolveTable } from "@src/core";
import { CoreConfigService } from "@src/core/services/core-config/core-config.service";
import { UserRepository } from "@src/user/repositories";
import {
  DeleteUnbackedDeploymentSetting,
  DeleteUnbackedDeploymentSettingHandler,
  unbackedDeploymentSettingKeyFor
} from "./delete-unbacked-deployment-setting.handler";

import { createAkashAddress } from "@test/seeders/akash-address.seeder";
import { seedDeploymentSetting } from "@test/seeders/db/deployment-setting.seeder";
import { expectJobCompleted, useJobWorkers } from "@test/services/job-queue-harness";

const DEPLOYMENT_INFO_PATH = "/akash/deployment/v1beta4/deployments/info";
const LATEST_BLOCK_PATH = "/cosmos/base/tendermint/v1beta1/blocks/latest";
const BLOCK_HEIGHT_HEADER = "x-cosmos-block-height";

/** Comfortably past the margin the presence check requires between the row and the block it will trust. */
const CHAIN_MINUTES_AHEAD = 30;
const CHAIN_HEIGHT = "28343549";

/** The response two independent mainnet REST nodes returned for a deployment that was never created. */
const ABSENT_FROM_CHAIN = {
  status: 404,
  body: { code: 5, message: "codespace deployment code 4: Deployment not found", details: [] }
};

/** What a node behind the pinned height actually answers, captured against mainnet. Note it is not code 5. */
const HEIGHT_ABOVE_THEIR_CHAIN = {
  status: 500,
  body: { code: 2, message: "codespace sdk code 26: invalid height: cannot query with height in the future; please provide a valid height", details: [] }
};

/** The shape of a real answer, trimmed to the fields the presence check can see. */
function presentOnChain(owner: string, dseq: string) {
  return {
    status: 200,
    body: {
      deployment: { id: { owner, dseq }, state: "active", hash: "bLTCo5xFV2obtovLJ/rUZDHLkzAbB8vlXpF2iJGKpaY=", created_at: "16122572", reclamation: null },
      groups: [],
      escrow_account: null
    }
  };
}

const jobWorkers = useJobWorkers(() => [container.resolve(DeleteUnbackedDeploymentSettingHandler)]);

/**
 * Covers the compensation against a real database and a real chain response, because both halves of its decision
 * are about things a mock cannot get wrong on its behalf: what the node actually replies for a deployment that
 * does not exist, and whether the delete reaches the row.
 */
describe(DeleteUnbackedDeploymentSettingHandler.name, () => {
  afterEach(() => {
    nock.cleanAll();
  });

  it("deletes a setting no deployment backs, run the way a worker runs it", async () => {
    const { settingId, answerChainWith, enqueueCompensation, startWorkers, findSetting, compensationKey } = await setup();
    answerChainWith(ABSENT_FROM_CHAIN);

    await enqueueCompensation();
    await startWorkers();

    await expectJobCompleted(DeleteUnbackedDeploymentSetting[JOB_NAME], { singletonKey: compensationKey });
    expect(await findSetting(settingId)).toBeUndefined();
  });

  it("keeps a setting the chain does have a deployment for", async () => {
    const { owner, dseq, settingId, payload, handler, answerChainWith, findSetting } = await setup();
    answerChainWith(presentOnChain(owner, dseq));

    await handler.handle(payload);

    expect(await findSetting(settingId)).toBeDefined();
  });

  it("keeps a setting and throws when the node answers with an error, so the queue retries", async () => {
    const { settingId, payload, handler, answerChainWith, findSetting } = await setup();
    answerChainWith({ status: 503, body: { code: 14, message: "upstream connect error", details: [] } });

    await expect(handler.handle(payload)).rejects.toThrow();

    expect(await findSetting(settingId)).toBeDefined();
  });

  it("keeps a setting and throws when the node cannot be reached at all", async () => {
    const { settingId, payload, handler, failChainWith, findSetting } = await setup();
    failChainWith(Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }));

    await expect(handler.handle(payload)).rejects.toThrow();

    expect(await findSetting(settingId)).toBeDefined();
  });

  it("keeps a setting and throws when the node answers with something unparseable", async () => {
    const { settingId, payload, handler, answerChainWith, findSetting } = await setup();
    answerChainWith({ status: 502, body: "<html>Bad Gateway</html>" });

    await expect(handler.handle(payload)).rejects.toThrow();

    expect(await findSetting(settingId)).toBeDefined();
  });

  it("pins the lookup to the height it proved is past the row", async () => {
    const { payload, handler, answerChainWith, pinnedHeights } = await setup();
    answerChainWith(ABSENT_FROM_CHAIN);

    await handler.handle(payload);

    expect(pinnedHeights()).toEqual([CHAIN_HEIGHT]);
  });

  it("keeps a setting and throws when the answering node has not reached the pinned height", async () => {
    const { settingId, payload, handler, answerChainWith, findSetting } = await setup();
    answerChainWith(HEIGHT_ABOVE_THEIR_CHAIN);

    await expect(handler.handle(payload)).rejects.toThrow();

    expect(await findSetting(settingId)).toBeDefined();
  });

  it("keeps a setting and throws when the chain has not progressed past the row", async () => {
    const { settingId, payload, handler, answerChainWith, findSetting } = await setup({ chainMinutesAhead: -1 });
    answerChainWith(ABSENT_FROM_CHAIN);

    await expect(handler.handle(payload)).rejects.toThrow(/not past/);

    expect(await findSetting(settingId)).toBeDefined();
  });

  it("keeps a setting and throws when the latest block cannot be read", async () => {
    const { settingId, payload, handler, answerChainWith, failLatestBlock, findSetting } = await setup();
    answerChainWith(ABSENT_FROM_CHAIN);
    failLatestBlock();

    await expect(handler.handle(payload)).rejects.toThrow();

    expect(await findSetting(settingId)).toBeDefined();
  });

  it("deletes the setting once across two deliveries of the same compensation", async () => {
    const { settingId, payload, handler, answerChainWith, findSetting } = await setup();
    answerChainWith(ABSENT_FROM_CHAIN, 2);

    await handler.handle(payload);
    await handler.handle(payload);

    expect(await findSetting(settingId)).toBeUndefined();
  });

  async function setup(input: { chainMinutesAhead?: number } = {}) {
    const db = container.resolve<ApiPgDatabase>(POSTGRES_DB);
    const deploymentSettingsTable = resolveTable("DeploymentSettings");
    const restApiNodeUrl = container.resolve(CoreConfigService).get("REST_API_NODE_URL");
    const { enqueue, startWorkers } = await jobWorkers();

    const owner = createAkashAddress();
    const user = await container.resolve(UserRepository).create({});
    const setting = await seedDeploymentSetting({ userId: user.id, sdl: 'version: "2.0"', manifestVersion: "BAUG" });
    const dseq = setting.dseq;
    const compensationKey = unbackedDeploymentSettingKeyFor({ userId: user.id, dseq });

    answerLatestBlockWith(addMinutes(new Date(setting.createdAt ?? new Date()), input.chainMinutesAhead ?? CHAIN_MINUTES_AHEAD));

    /**
     * Matches the exact deployment the compensation is about, so a lookup that asked for anything else finds no
     * interceptor and fails the test rather than quietly receiving the answer meant for another deployment.
     */
    const pinned: string[] = [];

    function answerLatestBlockWith(time: Date) {
      nock(restApiNodeUrl)
        .persist()
        .get(LATEST_BLOCK_PATH)
        .query(true)
        .reply(200, { block_id: {}, block: { header: { height: CHAIN_HEIGHT, time: time.toISOString(), chain_id: "akashnet-2" } } });
    }

    function failLatestBlock() {
      nock.cleanAll();
      nock(restApiNodeUrl)
        .persist()
        .get(LATEST_BLOCK_PATH)
        .query(true)
        .replyWithError(Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }));
      nock(restApiNodeUrl).get(DEPLOYMENT_INFO_PATH).query(true).reply(ABSENT_FROM_CHAIN.status, ABSENT_FROM_CHAIN.body);
    }

    function pinnedHeights() {
      return pinned;
    }

    function answerChainWith({ status, body }: { status: number; body: unknown }, times = 1) {
      nock(restApiNodeUrl)
        .get(DEPLOYMENT_INFO_PATH)
        .query({ "id.owner": owner, "id.dseq": dseq })
        .times(times)
        .reply(function reply(this: nock.ReplyFnContext) {
          const header = this.req.headers[BLOCK_HEIGHT_HEADER] as string | string[] | undefined;
          pinned.push(Array.isArray(header) ? header[0] : (header ?? "(none)"));

          return [status, body as nock.Body];
        });
    }

    function failChainWith(error: Error) {
      nock(restApiNodeUrl).get(DEPLOYMENT_INFO_PATH).query({ "id.owner": owner, "id.dseq": dseq }).replyWithError(error);
    }

    async function findSetting(id: string) {
      const [row] = await db.select().from(deploymentSettingsTable).where(eq(deploymentSettingsTable.id, id));

      return row;
    }

    return {
      handler: container.resolve(DeleteUnbackedDeploymentSettingHandler),
      payload: { deploymentSettingId: setting.id, owner, dseq, version: 1 as const },
      owner,
      dseq,
      settingId: setting.id,
      answerChainWith,
      failChainWith,
      failLatestBlock,
      pinnedHeights,
      findSetting,
      compensationKey,
      enqueueCompensation: () =>
        enqueue(new DeleteUnbackedDeploymentSetting({ deploymentSettingId: setting.id, owner, dseq }), { singletonKey: compensationKey }),
      startWorkers
    };
  }
});
