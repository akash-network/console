import { container } from "tsyringe";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { createApp } from "@src/app";
import type { ValidatorProposalVotes } from "@src/http-schemas/validator-voting-record.schema";
import type { Validator, ValidatorBlocks, ValidatorDetail } from "@src/http-schemas/validators.schema";
import { ValidatorBlocksService } from "@src/services/validator-blocks/validator-blocks.service";
import { ValidatorQueryService } from "@src/services/validator-query/validator-query.service";
import { ValidatorVotingRecordService } from "@src/services/validator-voting-record/validator-voting-record.service";

const OPERATOR = "akashvaloper1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq";

describe("validatorsRouter", () => {
  it("lists the validators, optionally of one status", async () => {
    const { app, validatorQuery } = setup();
    const validator = buildValidator();
    validatorQuery.list.mockResolvedValue([validator]);

    const all = await app.request("/v1/validators");
    const bonded = await app.request("/v1/validators?status=bonded");

    expect(all.status).toBe(200);
    expect(await all.json()).toEqual({ data: [validator] });
    expect(bonded.status).toBe(200);
    expect(validatorQuery.list.mock.calls).toEqual([[undefined], ["bonded"]]);
  });

  it("rejects an unknown status", async () => {
    const { app, validatorQuery } = setup();

    expect((await app.request("/v1/validators?status=jailed")).status).toBe(400);
    expect(validatorQuery.list).not.toHaveBeenCalled();
  });

  it("returns a validator by operator address and 404 for one that is not indexed", async () => {
    const { app, validatorQuery } = setup();
    const validator: ValidatorDetail = {
      ...buildValidator(),
      details: null,
      securityContact: null,
      minSelfDelegation: "1",
      unbondingHeight: null,
      unbondingTime: null,
      inactiveSince: null,
      selfDelegation: "1000000",
      outstandingRewards: [{ denom: "uakt", amount: "12.500000000000000000" }],
      accumulatedCommission: null,
      delegatorCount: 3,
      recentBlocks: { window: 10000, proposed: 12, signatures: [{ height: 99, signature: "missed", proposed: false }] }
    };
    validatorQuery.getByOperatorAddress.mockImplementation(async requested => (requested === OPERATOR ? validator : null));

    const found = await app.request(`/v1/validators/${OPERATOR}`);
    const missing = await app.request(`/v1/validators/${OPERATOR.replace(/q$/, "p")}`);

    expect(await found.json()).toEqual({ data: validator });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual(expect.objectContaining({ code: "not_found" }));
  });

  it("lists the blocks a validator proposed and answers 404 for one that is not indexed", async () => {
    const { app, validatorBlocks } = setup();
    const blocks: ValidatorBlocks = { blocks: [{ height: 9, datetime: "2026-12-01T00:00:00.000Z", hash: "AB", transactionCount: 1 }], nextCursor: 9 };
    validatorBlocks.list.mockResolvedValueOnce(blocks).mockResolvedValueOnce(null);

    const found = await app.request(`/v1/validators/${OPERATOR}/blocks`);
    const missing = await app.request(`/v1/validators/${OPERATOR}/blocks?limit=5&before=10`);

    expect(await found.json()).toEqual({ data: blocks });
    expect(missing.status).toBe(404);
    expect(validatorBlocks.list.mock.calls).toEqual([
      [OPERATOR, { limit: 20 }],
      [OPERATOR, { limit: 5, before: 10 }]
    ]);
    expect((await app.request(`/v1/validators/${OPERATOR}/blocks?limit=101`)).status).toBe(400);
  });

  it("lists what a validator did with each proposal and answers 404 for one that is not indexed", async () => {
    const { app, votingRecord } = setup();
    const votes: ValidatorProposalVotes = {
      createdTime: null,
      possible: 1,
      cast: 0,
      proposals: [{ id: 7, title: "Upgrade", kind: "software_upgrade", status: "passed", votingEndTime: null, vote: null }]
    };
    votingRecord.listProposals.mockResolvedValueOnce(votes).mockResolvedValueOnce(null);

    const found = await app.request(`/v1/validators/${OPERATOR}/proposal-votes`);
    const missing = await app.request(`/v1/validators/${OPERATOR}/proposal-votes`);

    expect(await found.json()).toEqual({ data: votes });
    expect(missing.status).toBe(404);
    expect(votingRecord.listProposals).toHaveBeenCalledWith(OPERATOR);
  });

  it("rejects an address that is not an operator address", async () => {
    const { app, validatorQuery } = setup();

    expect((await app.request("/v1/validators/akash1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq")).status).toBe(400);
    expect((await app.request("/v1/validators/akashvaloper1short")).status).toBe(400);
    expect(validatorQuery.getByOperatorAddress).not.toHaveBeenCalled();
  });

  function setup() {
    const validatorQuery = mock<ValidatorQueryService>();
    container.registerInstance(ValidatorQueryService, validatorQuery);
    const votingRecord = mock<ValidatorVotingRecordService>();
    container.registerInstance(ValidatorVotingRecordService, votingRecord);
    const validatorBlocks = mock<ValidatorBlocksService>();
    container.registerInstance(ValidatorBlocksService, validatorBlocks);
    return { app: createApp("api"), validatorQuery, votingRecord, validatorBlocks };
  }

  function buildValidator(): Validator {
    return {
      operatorAddress: OPERATOR,
      accountAddress: "akash1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq",
      consensusAddress: null,
      hexAddress: null,
      moniker: "Alpha",
      identity: null,
      website: null,
      avatarUrl: null,
      status: "bonded",
      jailed: false,
      tokens: "1000",
      votingPowerShare: 0.5,
      delegatorShares: "1000.000000000000000000",
      commission: { rate: "0.05", maxRate: "0.2", maxChangeRate: "0.01" },
      uptime: { window: 10000, fromHeight: 90, toHeight: 99, signed: 9, missed: 1, ratio: 0.9 },
      votingRecord: { createdTime: null, possible: 10, cast: 7 }
    };
  }
});
