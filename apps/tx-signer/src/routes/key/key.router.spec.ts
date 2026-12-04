import { container } from "tsyringe";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { DerivedKeyController } from "@src/controllers/derived-key/derived-key.controller";
import { keyRouter } from "./key.router";

const DIGEST = Buffer.alloc(32, 9).toString("base64");

describe("keyRouter", () => {
  it("answers the public key of the wallet asked for", async () => {
    const { controller } = setup();
    controller.getPublicKey.mockResolvedValue({ data: { publicKey: "Av8AEQ==" } });

    const response = await post("/v1/keys/derived/public-key", { derivationIndex: 12, seedVersion: "v2" });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { publicKey: "Av8AEQ==" } });
    expect(controller.getPublicKey).toHaveBeenCalledWith({ data: { derivationIndex: 12, seedVersion: "v2" } });
  });

  it("answers the signature of a digest with the wallet asked for", async () => {
    const { controller } = setup();
    controller.sign.mockResolvedValue({ data: { signature: "AQID+g==" } });

    const response = await post("/v1/keys/derived/signature", { derivationIndex: 0, seedVersion: "v3", digest: DIGEST });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { signature: "AQID+g==" } });
    expect(controller.sign).toHaveBeenCalledWith({ data: { derivationIndex: 0, seedVersion: "v3", digest: DIGEST } });
  });

  it.each([
    ["a negative index", { derivationIndex: -1, seedVersion: "v2" }],
    ["a fraction of an index", { derivationIndex: 1.5, seedVersion: "v2" }],
    ["no seed version", { derivationIndex: 1 }],
    ["a seed version that is no version", { derivationIndex: 1, seedVersion: "latest" }]
  ])("refuses to name a wallet by %s", async (_case, key) => {
    const { controller } = setup();

    const responses = await Promise.all([post("/v1/keys/derived/public-key", key), post("/v1/keys/derived/signature", { ...key, digest: DIGEST })]);

    expect(responses.map(response => response.status)).toEqual([400, 400]);
    expect(controller.getPublicKey).not.toHaveBeenCalled();
    expect(controller.sign).not.toHaveBeenCalled();
  });

  it.each([
    ["no digest", undefined],
    ["a digest one byte short", Buffer.alloc(31, 9).toString("base64")],
    ["a digest one byte long", Buffer.alloc(33, 9).toString("base64")],
    ["a digest that is not base64", "!".repeat(44)],
    ["a digest whose base64 is cut short", DIGEST.slice(0, 43)],
    ["a message instead of its digest", Buffer.from("send everything to akash1attacker").toString("base64")]
  ])("refuses to sign %s", async (_case, digest) => {
    const { controller } = setup();

    const response = await post("/v1/keys/derived/signature", { derivationIndex: 1, seedVersion: "v2", digest });

    expect(response.status).toBe(400);
    expect(controller.sign).not.toHaveBeenCalled();
  });

  function post(path: string, data: unknown) {
    return keyRouter.request(path, { method: "POST", body: JSON.stringify({ data }), headers: new Headers({ "Content-Type": "application/json" }) });
  }

  function setup() {
    const controller = mock<DerivedKeyController>();
    container.registerInstance(DerivedKeyController, controller);

    return { controller };
  }
});
