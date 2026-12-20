import { container } from "tsyringe";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { createApp } from "@src/app";
import type { EnvConfig } from "@src/config/env.config";
import type { ValidatorUptimeDetail, ValidatorUptimeList } from "@src/http-schemas/validator-uptime.schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { ValidatorUptimeService } from "@src/services/validator-uptime/validator-uptime.service";

const OPERATOR_ADDRESS = "akashvaloper1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq";
const HEX_ADDRESS = "B1852D17FA66B5382A8F770725CC5B228B357750";

describe("validatorUptimeRouter", () => {
  it("lists every validator's uptime over the window", async () => {
    const { app, service } = setup();
    const list: ValidatorUptimeList = {
      window: 10_000,
      fromHeight: 91,
      toHeight: 100,
      validators: [{ operatorAddress: OPERATOR_ADDRESS, hexAddress: HEX_ADDRESS, moniker: "val", signed: 9, missed: 1, ratio: 0.9 }]
    };
    service.list.mockResolvedValue(list);

    const response = await app.request("/v1/validator-uptime");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: list });
  });

  it("returns one validator's uptime and recent blocks", async () => {
    const { app, service } = setup();
    const detail: ValidatorUptimeDetail = {
      operatorAddress: OPERATOR_ADDRESS,
      hexAddress: HEX_ADDRESS,
      moniker: "val",
      uptime: { window: 10_000, fromHeight: 91, toHeight: 100, signed: 9, missed: 1, ratio: 0.9 },
      recentBlocks: [{ height: 100, signature: "commit", proposed: true }]
    };
    service.get.mockResolvedValue(detail);

    const response = await app.request(`/v1/validators/${OPERATOR_ADDRESS}/uptime`);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: detail });
    expect(service.get).toHaveBeenCalledWith(OPERATOR_ADDRESS);
  });

  it("accepts a hex consensus address", async () => {
    const { app, service } = setup();
    service.get.mockResolvedValue(null);

    await app.request(`/v1/validators/${HEX_ADDRESS}/uptime`);

    expect(service.get).toHaveBeenCalledWith(HEX_ADDRESS);
  });

  it("answers 404 for an address no validator or signature has", async () => {
    const { app, service } = setup();
    service.get.mockResolvedValue(null);

    const response = await app.request(`/v1/validators/${OPERATOR_ADDRESS}/uptime`);

    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ message: "Validator not found" });
  });

  it.each([
    ["an invalid checksum", "akashvalcons1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq"],
    ["non-zero padding", "akashvalcons1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqpwkxp7u"]
  ])("answers 404 for a consensus address with %s", async (_, address) => {
    const { app } = setup();
    container.registerInstance(
      ValidatorUptimeService,
      new ValidatorUptimeService(mock<ChainDatabase>(), mock<EnvConfig>({ VALIDATOR_SIGNATURE_WINDOW_BLOCKS: 10_000 }))
    );

    const response = await app.request(`/v1/validators/${address}/uptime`);

    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ message: "Validator not found" });
  });

  it("rejects an address that is neither an operator nor a consensus address", async () => {
    const { app, service } = setup();

    const response = await app.request("/v1/validators/akash1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq/uptime");

    expect(response.status).toBe(400);
    expect(service.get).not.toHaveBeenCalled();
  });

  function setup() {
    const service = mock<ValidatorUptimeService>();
    container.registerInstance(ValidatorUptimeService, service);
    return { app: createApp("api"), service };
  }
});
