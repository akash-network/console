import * as v1beta1 from "@akashnetwork/akash-api/v1beta1";
import * as v1beta2 from "@akashnetwork/akash-api/v1beta2";
import * as v1beta3 from "@akashnetwork/akash-api/v1beta3";
import * as prevV1beta4 from "@akashnetwork/akash-api/v1beta4";
import { MsgCloseDeployment as MsgCloseDeploymentV1beta4 } from "@akashnetwork/chain-sdk/private-types/akash.v1beta4";
import { describe, expect, it } from "vitest";

import { decodeMsg, uint8arrayToString } from "./protobuf";

const MAX_UINT64 = "18446744073709551615";
const ABOVE_MAX_SAFE_INTEGER = "9007199254740993";

describe(decodeMsg.name, () => {
  describe("when the message is a legacy akash-api type", () => {
    it("decodes a v1beta1 deployment without losing uint64 precision", () => {
      const encoded = v1beta1.MsgCreateDeployment.encode(
        v1beta1.MsgCreateDeployment.fromPartial({
          id: { owner: "akash1owner", dseq: MAX_UINT64 },
          version: new Uint8Array([1, 2, 3]),
          deposit: { denom: "uakt", amount: "5000000" }
        })
      ).finish();

      const decoded = decodeMsg("/akash.deployment.v1beta1.MsgCreateDeployment", encoded) as v1beta1.MsgCreateDeployment;

      expect(decoded.id?.owner).toBe("akash1owner");
      expect(decoded.id?.dseq.toString()).toBe(MAX_UINT64);
      expect(Array.from(decoded.version)).toEqual([1, 2, 3]);
      expect(decoded.deposit).toMatchObject({ denom: "uakt", amount: "5000000" });
    });

    it("decodes a v1beta2 deployment close", () => {
      const encoded = v1beta2.MsgCloseDeployment.encode(
        v1beta2.MsgCloseDeployment.fromPartial({ id: { owner: "akash1owner", dseq: ABOVE_MAX_SAFE_INTEGER } })
      ).finish();

      const decoded = decodeMsg("/akash.deployment.v1beta2.MsgCloseDeployment", encoded) as v1beta2.MsgCloseDeployment;

      expect(decoded.id?.dseq.toString()).toBe(ABOVE_MAX_SAFE_INTEGER);
    });

    it("decodes a v1beta3 lease with its order sequences", () => {
      const encoded = v1beta3.MsgCreateLease.encode(
        v1beta3.MsgCreateLease.fromPartial({ bidId: { owner: "akash1owner", dseq: ABOVE_MAX_SAFE_INTEGER, gseq: 2, oseq: 3, provider: "akash1provider" } })
      ).finish();

      const decoded = decodeMsg("/akash.market.v1beta3.MsgCreateLease", encoded) as v1beta3.MsgCreateLease;

      expect(decoded.bidId).toMatchObject({ owner: "akash1owner", gseq: 2, oseq: 3, provider: "akash1provider" });
      expect(decoded.bidId?.dseq.toString()).toBe(ABOVE_MAX_SAFE_INTEGER);
    });

    it("decodes a v1beta4 market bid with its decimal price", () => {
      const encoded = prevV1beta4.MsgCreateBid.encode(
        prevV1beta4.MsgCreateBid.fromPartial({
          order: { owner: "akash1owner", dseq: MAX_UINT64, gseq: 1, oseq: 1 },
          provider: "akash1provider",
          price: { denom: "uakt", amount: "1.5" }
        })
      ).finish();

      const decoded = decodeMsg("/akash.market.v1beta4.MsgCreateBid", encoded) as prevV1beta4.MsgCreateBid;

      expect(decoded.provider).toBe("akash1provider");
      expect(decoded.order?.dseq.toString()).toBe(MAX_UINT64);
      expect(decoded.price).toMatchObject({ denom: "uakt", amount: "1.50000000000000000" });
    });
  });

  describe("when the message is a chain-sdk type", () => {
    it("decodes it with the chain-sdk codec", () => {
      const encoded = MsgCloseDeploymentV1beta4.encode(
        MsgCloseDeploymentV1beta4.fromPartial({ id: { owner: "akash1owner", dseq: ABOVE_MAX_SAFE_INTEGER } })
      ).finish();

      const decoded = decodeMsg("/akash.deployment.v1beta4.MsgCloseDeployment", encoded) as MsgCloseDeploymentV1beta4;

      expect(decoded.id?.owner).toBe("akash1owner");
      expect(decoded.id?.dseq.toString()).toBe(ABOVE_MAX_SAFE_INTEGER);
    });
  });

  it("throws when the type is not registered", () => {
    expect(() => decodeMsg("/akash.unknown.v1.MsgUnknown", new Uint8Array())).toThrow("Type not found: /akash.unknown.v1.MsgUnknown");
  });
});

describe(uint8arrayToString.name, () => {
  it("decodes utf-8 bytes", () => {
    expect(uint8arrayToString(new TextEncoder().encode("akash 🚀"))).toBe("akash 🚀");
  });

  it("returns an empty string when there are no bytes", () => {
    expect(uint8arrayToString(undefined)).toBe("");
  });
});
