import * as v1beta1 from "@akashnetwork/akash-api/v1beta1";
import * as v1beta3 from "@akashnetwork/akash-api/v1beta3";
import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import type { Registry } from "./type-registry.provider";
import { TYPE_REGISTRY } from "./type-registry.provider";

const MAX_UINT64 = "18446744073709551615";

describe("TYPE_REGISTRY", () => {
  describe("when the message is a legacy akash-api type", () => {
    it("decodes a v1beta1 deployment without losing uint64 precision", () => {
      const { typeRegistry } = setup();
      const value = v1beta1.MsgCreateDeployment.encode(
        v1beta1.MsgCreateDeployment.fromPartial({
          id: { owner: "akash1owner", dseq: MAX_UINT64 },
          version: new Uint8Array([1, 2, 3]),
          deposit: { denom: "uakt", amount: "5000000" }
        })
      ).finish();

      const decoded = typeRegistry.decode({ typeUrl: "/akash.deployment.v1beta1.MsgCreateDeployment", value }) as v1beta1.MsgCreateDeployment;

      expect(decoded.id?.owner).toBe("akash1owner");
      expect(decoded.id?.dseq.toString()).toBe(MAX_UINT64);
      expect(Array.from(decoded.version)).toEqual([1, 2, 3]);
      expect(decoded.deposit).toMatchObject({ denom: "uakt", amount: "5000000" });
    });

    it("re-encodes a decoded v1beta3 lease to the same bytes", () => {
      const { typeRegistry } = setup();
      const typeUrl = "/akash.market.v1beta3.MsgCreateLease";
      const value = v1beta3.MsgCreateLease.encode(
        v1beta3.MsgCreateLease.fromPartial({ bidId: { owner: "akash1owner", dseq: MAX_UINT64, gseq: 2, oseq: 3, provider: "akash1provider" } })
      ).finish();

      const decoded = typeRegistry.decode({ typeUrl, value }) as v1beta3.MsgCreateLease;

      expect(decoded.bidId).toMatchObject({ owner: "akash1owner", gseq: 2, oseq: 3, provider: "akash1provider" });
      expect(decoded.bidId?.dseq.toString()).toBe(MAX_UINT64);
      expect(typeRegistry.encode({ typeUrl, value: decoded })).toEqual(value);
    });
  });

  function setup() {
    return { typeRegistry: container.createChildContainer().resolve<Registry>(TYPE_REGISTRY) };
  }
});
