import { MsgCreateCertificate } from "@akashnetwork/chain-sdk/private-types/akash.v1";
import { container } from "tsyringe";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import { SignedTransactionController } from "../../controllers/signed-transaction/signed-transaction.controller";
import { TxController } from "../../controllers/tx/tx.controller";
import { txRouter } from "./tx.router";

describe("txRouter", () => {
  it("handles derived tx route", async () => {
    const { controller } = setup();

    const response = await postDerivedTx(`/${MsgCreateCertificate.$type}`);

    expect(response.status).toBe(200);
    expect(controller.signWithDerivedWallet).toHaveBeenCalledTimes(1);
  });

  it("rejects a derived tx message type the derived wallet is not allowed to sign", async () => {
    const { controller } = setup();

    const response = await postDerivedTx("/cosmos.bank.v1beta1.MsgSend");

    expect(response.status).toBe(400);
    expect(controller.signWithDerivedWallet).not.toHaveBeenCalled();
  });

  it("passes on the seed version a derived tx names", async () => {
    const { controller } = setup();

    const response = await postDerivedTx(`/${MsgCreateCertificate.$type}`, { seedVersion: "v3" });

    expect(response.status).toBe(200);
    expect(controller.signWithDerivedWallet).toHaveBeenCalledWith({ data: expect.objectContaining({ derivationIndex: 1, seedVersion: "v3" }) });
  });

  it("rejects a derived tx that names something that is not a seed version", async () => {
    const { controller } = setup();

    const response = await postDerivedTx(`/${MsgCreateCertificate.$type}`, { seedVersion: "current" });

    expect(response.status).toBe(400);
    expect(controller.signWithDerivedWallet).not.toHaveBeenCalled();
  });

  it("rejects a funding tx that names something that is not a seed version for its grantee", async () => {
    const { controller } = setup();

    const response = await txRouter.request("/v1/tx/funding", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        data: {
          messages: [{ typeUrl: "/cosmos.feegrant.v1beta1.MsgGrantAllowance", value: Buffer.from([1, 2, 3]).toString("base64") }],
          granteeDerivationIndex: 1,
          granteeSeedVersion: "2"
        }
      })
    });

    expect(response.status).toBe(400);
    expect(controller.signWithFundingWallet).not.toHaveBeenCalled();
  });

  function postDerivedTx(typeUrl: string, extra: Record<string, unknown> = {}) {
    return txRouter.request("/v1/tx/derived", {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        data: {
          derivationIndex: 1,
          ...extra,
          messages: [{ typeUrl, value: Buffer.from([1, 2, 3]).toString("base64") }]
        }
      })
    });
  }

  it("asks which transactions the signer has no record of, with the hashes in the form the chain indexes them under", async () => {
    const { signedTransactionController } = setup();
    signedTransactionController.findUnrecorded.mockResolvedValue({ data: { hashes: ["CD".repeat(32)] } });

    const response = await postUnrecorded(["ab".repeat(32), "CD".repeat(32)]);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { hashes: ["CD".repeat(32)] } });
    expect(signedTransactionController.findUnrecorded).toHaveBeenCalledWith({ data: { hashes: ["AB".repeat(32), "CD".repeat(32)] } });
  });

  it.each([
    ["no hash", []],
    ["a hash one character short", ["A".repeat(63)]],
    ["a hash one character long", ["A".repeat(65)]],
    ["a hash with a character that is not hex", ["G".repeat(64)]],
    ["one hash more than a request may carry", Array.from({ length: 501 }, () => "AB".repeat(32))]
  ])("refuses to ask about %s", async (_case, hashes) => {
    const { signedTransactionController } = setup();

    const response = await postUnrecorded(hashes);

    expect(response.status).toBe(400);
    expect(signedTransactionController.findUnrecorded).not.toHaveBeenCalled();
  });

  it("asks about as many hashes as a request may carry", async () => {
    const { signedTransactionController } = setup();
    signedTransactionController.findUnrecorded.mockResolvedValue({ data: { hashes: [] } });

    const response = await postUnrecorded(Array.from({ length: 500 }, () => "AB".repeat(32)));

    expect(response.status).toBe(200);
  });

  function postUnrecorded(hashes: string[]) {
    return txRouter.request("/v1/tx/unrecorded", {
      method: "POST",
      body: JSON.stringify({ data: { hashes } }),
      headers: new Headers({ "Content-Type": "application/json" })
    });
  }

  function setup() {
    const controller = mock<TxController>({
      signWithDerivedWallet: vi.fn().mockResolvedValue({
        data: { code: 0, hash: "tx-hash", rawLog: "" }
      })
    });
    container.registerInstance(TxController, controller);
    const signedTransactionController = mock<SignedTransactionController>();
    container.registerInstance(SignedTransactionController, signedTransactionController);

    return { controller, signedTransactionController };
  }
});
