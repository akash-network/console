import { MsgCreateDeployment as legacyMsgCreateDeployment } from "@akashnetwork/akash-api/v1beta4";
import { MsgCreateDeployment as sdkMsgCreateDeployment } from "@akashnetwork/chain-sdk/private-types/akash.v1beta4";
import { Registry } from "@cosmjs/proto-signing";
import { describe, expect, it } from "vitest";

import { isIgnoredTypeUrl, registeredProtoTypes } from "@src/proto/type-catalog";

describe("type catalog", () => {
  it("registers the chain SDK types including the previously missing modules", () => {
    const typeUrls = new Set(registeredProtoTypes.map(([typeUrl]) => typeUrl));

    expect(typeUrls.has("/akash.deployment.v1beta4.MsgCreateDeployment")).toBe(true);
    expect(typeUrls.has("/akash.oracle.v2.MsgAddPriceEntry")).toBe(true);
    expect(typeUrls.has("/akash.epochs.v1beta1.EpochInfo")).toBe(true);
    expect(typeUrls.has("/cosmos.bank.v1beta1.MsgSend")).toBe(true);
    expect(typeUrls.has("/ibc.applications.transfer.v1.MsgTransfer")).toBe(true);
  });

  it("registers the hold and sink modules' messages", () => {
    const typeUrls = new Set(registeredProtoTypes.map(([typeUrl]) => typeUrl));

    expect(typeUrls.has("/akash.hold.v1.MsgFreeze")).toBe(true);
    expect(typeUrls.has("/akash.sink.v1.MsgSink")).toBe(true);
    expect(typeUrls.has("/akash.sink.v1.MsgReportOutcome")).toBe(true);
    expect(typeUrls.has("/akash.sink.v1.MsgFinalizeRefund")).toBe(true);
  });

  it("decodes a wallet freeze as mainnet encoded it", () => {
    const registry = new Registry(registeredProtoTypes);

    const message = registry.decode({
      typeUrl: "/akash.hold.v1.MsgFreeze",
      value: Buffer.from("0a2c616b6173683171776c6375663263326468746779387a357937787871657639366b6d306e356d796e70657171", "hex")
    });

    expect(message).toEqual({ address: "akash1qwlcuf2c2dhtgy8z5y7xxqev96km0n5mynpeqq" });
  });

  it("decodes a transfer to Solana as mainnet encoded it", () => {
    const registry = new Registry(registeredProtoTypes);

    const message = registry.decode({
      typeUrl: "/akash.sink.v1.MsgSink",
      value: Buffer.from(
        "0801122c434137686145626d714b594259375874514c517a684459484831664e726637476f70335873687137516138761a100a0475616b7412083130303030303030222c616b617368317a36716c39767a6873756d7076756d6a347a73386a7576376c3575327a797235796178327973",
        "hex"
      )
    });

    expect(message).toMatchObject({
      dest: "CA7haEbmqKYBY7XtQLQzhDYHH1fNrf7Gop3Xshq7Qa8v",
      amount: { denom: "uakt", amount: "10000000" },
      sender: "akash1z6ql9vzhsumpvumj4zs8juv7l5u2zyr5yax2ys"
    });
  });

  it("registers historical Akash versions from the legacy package", () => {
    const typeUrls = new Set(registeredProtoTypes.map(([typeUrl]) => typeUrl));

    expect(typeUrls.has("/akash.deployment.v1beta1.MsgCreateDeployment")).toBe(true);
    expect(typeUrls.has("/akash.deployment.v1beta2.MsgCreateDeployment")).toBe(true);
    expect(typeUrls.has("/akash.market.v1beta3.MsgCreateBid")).toBe(true);
    expect(typeUrls.has("/akash.market.v1beta4.MsgCreateLease")).toBe(true);
  });

  it("keeps one registration per typeUrl with the chain SDK winning over the legacy package", () => {
    const typeUrls = registeredProtoTypes.map(([typeUrl]) => typeUrl);
    const overlapping = registeredProtoTypes.find(([typeUrl]) => typeUrl === "/akash.deployment.v1beta4.MsgCreateDeployment");

    expect(new Set(typeUrls).size).toBe(typeUrls.length);
    expect(overlapping?.[1]).toBe(sdkMsgCreateDeployment);
    expect(overlapping?.[1]).not.toBe(legacyMsgCreateDeployment);
  });

  it("ignores cosmwasm type urls by prefix", () => {
    expect(isIgnoredTypeUrl("/cosmwasm.wasm.v1.MsgExecuteContract")).toBe(true);
    expect(isIgnoredTypeUrl("/akash.deployment.v1beta4.MsgCreateDeployment")).toBe(false);
  });
});
