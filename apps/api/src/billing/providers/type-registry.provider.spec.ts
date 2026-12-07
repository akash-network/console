import * as v1beta1 from "@akashnetwork/akash-api/v1beta1";
import type * as v1beta2 from "@akashnetwork/akash-api/v1beta2";
import * as v1beta3 from "@akashnetwork/akash-api/v1beta3";
import { describe, expect, it } from "bun:test";
import { container } from "tsyringe";

import type { Registry } from "./type-registry.provider";
import { TYPE_REGISTRY } from "./type-registry.provider";

const MAX_UINT64 = "18446744073709551615";
const MARKET_V1BETA3_BID_AT_13012054 = Buffer.from(
  "0a370a2c616b6173683171306d306b7a3833717770756335737333397938736632356d71383561343366666a6664337610d2989a0618012001122c616b61736831726a3738683873357133326b7663383836616b667033756d326876716d786b32306e753476781a190a0475616b7412113832393038303030303030303030303030220f0a0475616b74120735303030303030",
  "hex"
);
const DEPLOYMENT_V1BETA2_AT_7551521 = Buffer.from(
  "0a330a2c616b6173683175736d39756d72677a636b63327061383733636d717771706c72396b75757239356d7a337636109ff4cc0312700a05616b617368121f121d0a0c6f7267616e697a6174696f6e120d616b6173682e6e6574776f726b1a460a330a080a060a0431303030120d0a0b0a093533363837303931321a160a0764656661756c74120b0a09353336383730393132220010011a0d0a0475616b74120531303030301a2031cf781a6a0b6c6c2e909a25c7241f15506786c08175c8d749d59793946b070a220f0a0475616b741207353030303030302a2c616b6173683175736d39756d72677a636b63327061383733636d717771706c72396b75757239356d7a337636",
  "hex"
);
const MARKET_V1BETA4_BID_AT_13800277 = Buffer.from(
  "0a370a2c616b617368316734337a6d75686e37367537387877346b746a657034353466783678776a6a3433756c6c6a3910d2a6ca0618012001122c616b6173683135746c3676366764306e746530737979786e7635377a6d6d7370676a7534633378666d64686b1a1d0a0475616b741215313237303539343338303030303030303030303030220f0a0475616b741207353030303030302a620a5e080112080a060a04313030301a0e0a0c0a0a3130373337343138323422170a0764656661756c74120c0a0a313037333734313832342a250a030a0131121e0a1676656e646f722f6e76696469612f6d6f64656c2f743412047472756532001001",
  "hex"
);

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

    it.each([
      { height: 13012054, typeUrl: "/akash.market.v1beta3.MsgCreateBid", value: MARKET_V1BETA3_BID_AT_13012054, amount: "0.082908" },
      { height: 13800277, typeUrl: "/akash.market.v1beta4.MsgCreateBid", value: MARKET_V1BETA4_BID_AT_13800277, amount: "127.059438" }
    ])("decodes the exact bid price of $typeUrl at height $height and re-encodes it to the on-chain bytes", ({ typeUrl, value, amount }) => {
      const { typeRegistry } = setup();

      const decoded = typeRegistry.decode({ typeUrl, value }) as v1beta3.MsgCreateBid;

      expect(decoded.price).toEqual({ $type: "cosmos.base.v1beta1.DecCoin", denom: "uakt", amount });
      expect(typeRegistry.encode({ typeUrl, value: decoded })).toEqual(value);
    });

    it("decodes a tiny deployment resource price without exponent notation", () => {
      const { typeRegistry } = setup();
      const typeUrl = "/akash.deployment.v1beta2.MsgCreateDeployment";

      const decoded = typeRegistry.decode({ typeUrl, value: DEPLOYMENT_V1BETA2_AT_7551521 }) as v1beta2.MsgCreateDeployment;

      expect(decoded.groups[0].resources[0].price).toEqual({ $type: "cosmos.base.v1beta1.DecCoin", denom: "uakt", amount: "0.00000000000001" });
      expect(typeRegistry.encode({ typeUrl, value: decoded })).toEqual(DEPLOYMENT_V1BETA2_AT_7551521);
    });
  });

  function setup() {
    return { typeRegistry: container.createChildContainer().resolve<Registry>(TYPE_REGISTRY) };
  }
});
