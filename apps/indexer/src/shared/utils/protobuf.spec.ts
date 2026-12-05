import * as v1beta1 from "@akashnetwork/akash-api/v1beta1";
import * as v1beta2 from "@akashnetwork/akash-api/v1beta2";
import * as v1beta3 from "@akashnetwork/akash-api/v1beta3";
import * as prevV1beta4 from "@akashnetwork/akash-api/v1beta4";
import { MsgCloseDeployment as MsgCloseDeploymentV1beta4 } from "@akashnetwork/chain-sdk/private-types/akash.v1beta4";
import type { GeneratedType } from "@cosmjs/proto-signing";
import { describe, expect, it } from "bun:test";

import { decodeMsg, uint8arrayToString } from "./protobuf";

const MAX_UINT64 = "18446744073709551615";
const ABOVE_MAX_SAFE_INTEGER = "9007199254740993";
const MARKET_V1BETA3_BID_AT_13012054 = Buffer.from(
  "0a370a2c616b6173683171306d306b7a3833717770756335737333397938736632356d71383561343366666a6664337610d2989a0618012001122c616b61736831726a3738683873357133326b7663383836616b667033756d326876716d786b32306e753476781a190a0475616b7412113832393038303030303030303030303030220f0a0475616b74120735303030303030",
  "hex"
);
const DEPLOYMENT_V1BETA2_AT_7551521 = Buffer.from(
  "0a330a2c616b6173683175736d39756d72677a636b63327061383733636d717771706c72396b75757239356d7a337636109ff4cc0312700a05616b617368121f121d0a0c6f7267616e697a6174696f6e120d616b6173682e6e6574776f726b1a460a330a080a060a0431303030120d0a0b0a093533363837303931321a160a0764656661756c74120b0a09353336383730393132220010011a0d0a0475616b74120531303030301a2031cf781a6a0b6c6c2e909a25c7241f15506786c08175c8d749d59793946b070a220f0a0475616b741207353030303030302a2c616b6173683175736d39756d72677a636b63327061383733636d717771706c72396b75757239356d7a337636",
  "hex"
);
const DEPLOYMENT_V1BETA2_AT_12010854 = Buffer.from(
  "0a330a2c616b617368317573396d7164667a633735787165373877766c75776c30346370326a3035657463686379307310e28add051298010a0664636c6f7564123f0a2e122c616b6173683133363579766d63347337617764796a336e3273617637786678373661646336646e6d6c783633120d0a04686f73741205616b6173681a4d0a3b0a080a060a0434303030120e0a0c0a0a383538393933343539321a190a0764656661756c74120e0a0c31303733373431383234303022002202080110011a0c0a0475616b741204313030301a20d653fda7af918797d66461bd3536384dda53f19927d6a37e966407c760f86a5d220f0a0475616b741207353030303030302a2c616b617368317573396d7164667a633735787165373877766c75776c30346370326a30356574636863793073",
  "hex"
);
const MARKET_V1BETA4_BID_AT_13800277 = Buffer.from(
  "0a370a2c616b617368316734337a6d75686e37367537387877346b746a657034353466783678776a6a3433756c6c6a3910d2a6ca0618012001122c616b6173683135746c3676366764306e746530737979786e7635377a6d6d7370676a7534633378666d64686b1a1d0a0475616b741215313237303539343338303030303030303030303030220f0a0475616b741207353030303030302a620a5e080112080a060a04313030301a0e0a0c0a0a3130373337343138323422170a0764656661756c74120c0a0a313037333734313832342a250a030a0131121e0a1676656e646f722f6e76696469612f6d6f64656c2f743412047472756532001001",
  "hex"
);
const DEPLOYMENT_V1BETA3_AT_12801870 = Buffer.from(
  "0a330a2c616b617368316b38657630656e7633766b72716664726c6777637a73647a6b7873726175613432617268653010cbae8d0612b6010a0d6172676f506c6163656d656e74123d0a00120d0a04686f73741205616b61736812170a0c6f7267616e697a6174696f6e120773706865726f6e12110a06726567696f6e120775732d776573741a660a45080112080a060a04313030301a0e0a0c0a0a3231343734383336343822180a0764656661756c74120d0a0b32313437343833363438302a050a030a0130320208013202080110011a1b0a0475616b741213373633303732313432303333383137333530301a203bb4daad24eee5d2b895762eb47de3c9a56a86b4c15b6aef250b20fc6bab5507220f0a0475616b741207353030303030302a2c616b617368316e777435357a6b70757172756d726e613238747773636e326d33617334726b32656c78737865",
  "hex"
);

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

    it("decodes a v1beta4 market bid with its exact decimal price", () => {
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
      expect(decoded.price).toMatchObject({ denom: "uakt", amount: "1.5" });
    });
  });

  describe("when a legacy message carries a DecCoin price", () => {
    it.each([
      { height: 13012054, typeUrl: "/akash.market.v1beta3.MsgCreateBid", bytes: MARKET_V1BETA3_BID_AT_13012054, amount: "0.082908" },
      { height: 13800277, typeUrl: "/akash.market.v1beta4.MsgCreateBid", bytes: MARKET_V1BETA4_BID_AT_13800277, amount: "127.059438" }
    ])("decodes the exact bid price of $typeUrl at height $height", ({ typeUrl, bytes, amount }) => {
      const decoded = decodeMsg(typeUrl, bytes) as v1beta3.MsgCreateBid;

      expect(decoded.price).toEqual({ $type: "cosmos.base.v1beta1.DecCoin", denom: "uakt", amount });
    });

    it.each([
      { height: 7551521, typeUrl: "/akash.deployment.v1beta2.MsgCreateDeployment", bytes: DEPLOYMENT_V1BETA2_AT_7551521, amount: "0.00000000000001" },
      { height: 12010854, typeUrl: "/akash.deployment.v1beta2.MsgCreateDeployment", bytes: DEPLOYMENT_V1BETA2_AT_12010854, amount: "0.000000000000001" },
      { height: 12801870, typeUrl: "/akash.deployment.v1beta3.MsgCreateDeployment", bytes: DEPLOYMENT_V1BETA3_AT_12801870, amount: "7.6307214203381735" }
    ])("decodes the exact resource price of $typeUrl at height $height", ({ typeUrl, bytes, amount }) => {
      const decoded = decodeMsg(typeUrl, bytes) as v1beta2.MsgCreateDeployment;

      expect(decoded.groups[0].resources[0].price).toEqual({ $type: "cosmos.base.v1beta1.DecCoin", denom: "uakt", amount });
    });

    it.each([
      { height: 13012054, typeUrl: "/akash.market.v1beta3.MsgCreateBid", codec: v1beta3.MsgCreateBid, bytes: MARKET_V1BETA3_BID_AT_13012054 },
      { height: 13800277, typeUrl: "/akash.market.v1beta4.MsgCreateBid", codec: prevV1beta4.MsgCreateBid, bytes: MARKET_V1BETA4_BID_AT_13800277 },
      { height: 7551521, typeUrl: "/akash.deployment.v1beta2.MsgCreateDeployment", codec: v1beta2.MsgCreateDeployment, bytes: DEPLOYMENT_V1BETA2_AT_7551521 },
      { height: 12010854, typeUrl: "/akash.deployment.v1beta2.MsgCreateDeployment", codec: v1beta2.MsgCreateDeployment, bytes: DEPLOYMENT_V1BETA2_AT_12010854 },
      { height: 12801870, typeUrl: "/akash.deployment.v1beta3.MsgCreateDeployment", codec: v1beta3.MsgCreateDeployment, bytes: DEPLOYMENT_V1BETA3_AT_12801870 }
    ])("re-encodes the $typeUrl at height $height to the on-chain bytes", ({ typeUrl, codec, bytes }) => {
      const decoded = decodeMsg(typeUrl, bytes);

      expect(Buffer.from((codec as GeneratedType).encode(decoded).finish())).toEqual(bytes);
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
