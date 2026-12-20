import { container } from "tsyringe";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { createApp } from "@src/app";
import type { Validator, ValidatorDetail } from "@src/http-schemas/validators.schema";
import { ValidatorQueryService } from "@src/services/validator-query/validator-query.service";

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

  it("rejects an address that is not an operator address", async () => {
    const { app, validatorQuery } = setup();

    expect((await app.request("/v1/validators/akash1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq")).status).toBe(400);
    expect((await app.request("/v1/validators/akashvaloper1short")).status).toBe(400);
    expect(validatorQuery.getByOperatorAddress).not.toHaveBeenCalled();
  });

  function setup() {
    const validatorQuery = mock<ValidatorQueryService>();
    container.registerInstance(ValidatorQueryService, validatorQuery);
    return { app: createApp("api"), validatorQuery };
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
      uptime: { window: 10000, fromHeight: 90, toHeight: 99, signed: 9, missed: 1, ratio: 0.9 }
    };
  }
});
