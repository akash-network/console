import { DepositAuthorization, MsgAccountDeposit, MsgCreateCertificate, MsgMintACT, Scope } from "@akashnetwork/chain-sdk/private-types/akash.v1";
import { MsgCreateDeployment, MsgPauseGroup, MsgStartGroup } from "@akashnetwork/chain-sdk/private-types/akash.v1beta4";
import { MsgCloseLease } from "@akashnetwork/chain-sdk/private-types/akash.v1beta5";
import {
  BasicAllowance,
  type Coin,
  MsgGrant,
  MsgGrantAllowance,
  MsgRevoke,
  MsgRevokeAllowance,
  MsgSend
} from "@akashnetwork/chain-sdk/private-types/cosmos.v1beta1";
import type { EncodeObject } from "@cosmjs/proto-signing";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { LoggerService } from "@src/providers/logging.provider";
import type { AppConfigService } from "@src/services/app-config/app-config.service";
import { TxPolicyService } from "./tx-policy.service";

const SIGNER_ADDRESS = "akash1signer";
const SECOND_FUNDING_ADDRESS = "akash1secondfunding";
const OTHER_ADDRESS = "akash1attacker";
const MANAGED_WALLET_ADDRESS = "akash1managed";
/** Declares a length-delimited field of 127 bytes and then supplies none, so any protobuf decoder runs off the end of the buffer. */
const UNDECODABLE_PAYLOAD = Uint8Array.from([0x0a, 0x7f]);

describe(TxPolicyService.name, () => {
  describe("assertActingOnBehalfOf", () => {
    it("accepts a deployment the signing wallet owns", () => {
      const { service } = setup();
      const message = encodeObject(`/${MsgCreateDeployment.$type}`, MsgCreateDeployment.fromPartial({ id: { owner: SIGNER_ADDRESS, dseq: 1 } }));

      expect(() => service.assertActingOnBehalfOf([message], SIGNER_ADDRESS)).not.toThrow();
    });

    it("rejects a deployment owned by another account", () => {
      const { service } = setup();
      const message = encodeObject(`/${MsgCreateDeployment.$type}`, MsgCreateDeployment.fromPartial({ id: { owner: OTHER_ADDRESS, dseq: 1 } }));

      expect(() => service.assertActingOnBehalfOf([message], SIGNER_ADDRESS)).toThrow(/may not be signed by this wallet/);
    });

    describe.each([
      { action: "pausing a group", type: MsgPauseGroup },
      { action: "resuming a group", type: MsgStartGroup },
      { action: "closing a lease", type: MsgCloseLease }
    ])("when asked to sign $action", ({ type }) => {
      it("accepts it for a deployment the signing wallet owns", () => {
        const { service } = setup();
        const message = encodeObject(`/${type.$type}`, type.fromPartial({ id: { owner: SIGNER_ADDRESS, dseq: 1, gseq: 1 } }));

        expect(() => service.assertActingOnBehalfOf([message], SIGNER_ADDRESS)).not.toThrow();
      });

      it("rejects it for a deployment owned by another account", () => {
        const { service } = setup();
        const message = encodeObject(`/${type.$type}`, type.fromPartial({ id: { owner: OTHER_ADDRESS, dseq: 1, gseq: 1 } }));

        expect(() => service.assertActingOnBehalfOf([message], SIGNER_ADDRESS)).toThrow(/may not be signed by this wallet/);
      });

      it("rejects it when it names no deployment", () => {
        const { service } = setup();
        const message = encodeObject(`/${type.$type}`, type.fromPartial({}));

        expect(() => service.assertActingOnBehalfOf([message], SIGNER_ADDRESS)).toThrow(/may not be signed by this wallet/);
      });
    });

    it("rejects a certificate issued for another account", () => {
      const { service } = setup();
      const message = encodeObject(`/${MsgCreateCertificate.$type}`, MsgCreateCertificate.fromPartial({ owner: OTHER_ADDRESS }));

      expect(() => service.assertActingOnBehalfOf([message], SIGNER_ADDRESS)).toThrow(/may not be signed by this wallet/);
    });

    it("rejects a deposit into an escrow account owned by another deployment owner", () => {
      const { service } = setup();
      const message = encodeObject(
        `/${MsgAccountDeposit.$type}`,
        MsgAccountDeposit.fromPartial({ signer: SIGNER_ADDRESS, id: { scope: Scope.deployment, xid: `${OTHER_ADDRESS}/123` } })
      );

      expect(() => service.assertActingOnBehalfOf([message], SIGNER_ADDRESS)).toThrow(/may not be signed by this wallet/);
    });

    it("accepts a deposit into the signing wallet's own escrow account", () => {
      const { service } = setup();
      const message = encodeObject(
        `/${MsgAccountDeposit.$type}`,
        MsgAccountDeposit.fromPartial({ signer: SIGNER_ADDRESS, id: { scope: Scope.deployment, xid: `${SIGNER_ADDRESS}/123` } })
      );

      expect(() => service.assertActingOnBehalfOf([message], SIGNER_ADDRESS)).not.toThrow();
    });

    it("rejects a grant issued by another granter", () => {
      const { service } = setup();
      const message = encodeObject(`/${MsgGrantAllowance.$type}`, MsgGrantAllowance.fromPartial({ granter: OTHER_ADDRESS, grantee: SIGNER_ADDRESS }));

      expect(() => service.assertActingOnBehalfOf([message], SIGNER_ADDRESS)).toThrow(/may not be signed by this wallet/);
    });

    it("accepts an authz revoke issued by the signing wallet", () => {
      const { service } = setup();
      const message = encodeObject(`/${MsgRevoke.$type}`, MsgRevoke.fromPartial({ granter: SIGNER_ADDRESS, grantee: OTHER_ADDRESS }));

      expect(() => service.assertActingOnBehalfOf([message], SIGNER_ADDRESS)).not.toThrow();
    });

    it("rejects an authz revoke issued by another granter", () => {
      const { service } = setup();
      const message = encodeObject(`/${MsgRevoke.$type}`, MsgRevoke.fromPartial({ granter: OTHER_ADDRESS, grantee: SIGNER_ADDRESS }));

      expect(() => service.assertActingOnBehalfOf([message], SIGNER_ADDRESS)).toThrow(/may not be signed by this wallet/);
    });

    it("rejects a message type it has no binding rule for", () => {
      const { service } = setup();

      expect(() => service.assertActingOnBehalfOf([encodeObject("/cosmos.bank.v1beta1.MsgMultiSend", {})], SIGNER_ADDRESS)).toThrow(
        /may not be signed by this wallet/
      );
    });

    it("accepts a send out of the signing wallet", () => {
      const { service } = setup();

      expect(() => service.assertActingOnBehalfOf([send({ fromAddress: SIGNER_ADDRESS, toAddress: SECOND_FUNDING_ADDRESS })], SIGNER_ADDRESS)).not.toThrow();
    });

    it("rejects a send out of another account", () => {
      const { service } = setup();

      expect(() => service.assertActingOnBehalfOf([send({ fromAddress: OTHER_ADDRESS, toAddress: SECOND_FUNDING_ADDRESS })], SIGNER_ADDRESS)).toThrow(
        new RegExp(`acts on behalf of ${OTHER_ADDRESS}, not ${SIGNER_ADDRESS}`)
      );
    });
  });

  describe("assertSentToAnotherFundingWallet", () => {
    it("accepts a send from one funding wallet to another", () => {
      const { service, logger } = setup();

      expect(() =>
        service.assertSentToAnotherFundingWallet(
          [send({ fromAddress: SIGNER_ADDRESS, toAddress: SECOND_FUNDING_ADDRESS })],
          [SIGNER_ADDRESS, SECOND_FUNDING_ADDRESS]
        )
      ).not.toThrow();
      expect(logger.error).not.toHaveBeenCalled();
    });

    it("rejects a send to an address that is not a funding wallet", () => {
      const { service, logger } = setup();

      expect(() =>
        service.assertSentToAnotherFundingWallet([send({ fromAddress: SIGNER_ADDRESS, toAddress: OTHER_ADDRESS })], [SIGNER_ADDRESS, SECOND_FUNDING_ADDRESS])
      ).toThrow(
        new RegExp(`Message /cosmos.bank.v1beta1.MsgSend may not be signed by this wallet: sends to ${OTHER_ADDRESS}, which is not another funding wallet`)
      );
      expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ event: "TX_SEND_RECIPIENT_REJECTED", typeUrl: "/cosmos.bank.v1beta1.MsgSend" }));
    });

    it("rejects a send a funding wallet makes to itself", () => {
      const { service } = setup();

      expect(() =>
        service.assertSentToAnotherFundingWallet([send({ fromAddress: SIGNER_ADDRESS, toAddress: SIGNER_ADDRESS })], [SIGNER_ADDRESS, SECOND_FUNDING_ADDRESS])
      ).toThrow(new RegExp(`sends to ${SIGNER_ADDRESS}, which is not another funding wallet`));
    });

    it("rejects a send that names no recipient", () => {
      const { service } = setup();

      expect(() => service.assertSentToAnotherFundingWallet([send({ fromAddress: SIGNER_ADDRESS })], [SIGNER_ADDRESS, ""])).toThrow(
        /sends to an unset address, which is not another funding wallet/
      );
    });

    it("rejects a send to a stranger that follows an allowed one", () => {
      const { service } = setup();
      const allowed = send({ fromAddress: SIGNER_ADDRESS, toAddress: SECOND_FUNDING_ADDRESS });
      const refused = send({ fromAddress: SIGNER_ADDRESS, toAddress: OTHER_ADDRESS });

      expect(() => service.assertSentToAnotherFundingWallet([allowed, refused], [SIGNER_ADDRESS, SECOND_FUNDING_ADDRESS])).toThrow(
        /not another funding wallet/
      );
    });

    it("ignores the messages that send nothing", () => {
      const { service } = setup();
      const revoke = encodeObject(`/${MsgRevoke.$type}`, MsgRevoke.fromPartial({ granter: SIGNER_ADDRESS, grantee: OTHER_ADDRESS }));

      expect(() => service.assertSentToAnotherFundingWallet([revoke], [SIGNER_ADDRESS])).not.toThrow();
    });
  });

  describe("assertWithinGrantLimits", () => {
    it("accepts a fee allowance that declares a spend limit, whatever its amount", () => {
      const { service } = setup();

      expect(() => service.assertWithinGrantLimits([feeAllowance([{ denom: "uakt", amount: "999999999999" }])])).not.toThrow();
    });

    it("rejects a fee allowance that declares no spend limit, which the chain reads as unlimited", () => {
      const { service } = setup();

      expect(() => service.assertWithinGrantLimits([feeAllowance([])])).toThrow(/no spend limit/);
    });

    it("rejects a grant denominated in a denom that is not grantable", () => {
      const { service } = setup();

      expect(() => service.assertWithinGrantLimits([feeAllowance([{ denom: "ibc/ABC", amount: "1" }])])).toThrow(/is not grantable/);
    });

    it("rejects an allowance type other than a basic allowance", () => {
      const { service } = setup();
      const message = encodeObject(
        `/${MsgGrantAllowance.$type}`,
        MsgGrantAllowance.fromPartial({
          granter: SIGNER_ADDRESS,
          allowance: { typeUrl: "/cosmos.feegrant.v1beta1.PeriodicAllowance", value: Uint8Array.from([]) }
        })
      );

      expect(() => service.assertWithinGrantLimits([message])).toThrow(/unsupported allowance type/);
    });

    it("rejects a fee allowance whose payload cannot be decoded", () => {
      const { service } = setup();
      const message = encodeObject(
        `/${MsgGrantAllowance.$type}`,
        MsgGrantAllowance.fromPartial({
          granter: SIGNER_ADDRESS,
          allowance: { typeUrl: `/${BasicAllowance.$type}`, value: UNDECODABLE_PAYLOAD }
        })
      );

      expect(() => service.assertWithinGrantLimits([message])).toThrow(/cannot be decoded/);
    });

    it("accepts a deposit authorization that declares a spend limit", () => {
      const { service } = setup();

      expect(() => service.assertWithinGrantLimits([depositAuthorization([{ denom: "uact", amount: "20000000" }])])).not.toThrow();
    });

    it("rejects a deposit authorization that declares no spend limit", () => {
      const { service } = setup();

      expect(() => service.assertWithinGrantLimits([depositAuthorization([])])).toThrow(/no spend limit/);
    });

    it("rejects an authorization type other than a deposit authorization", () => {
      const { service } = setup();
      const message = encodeObject(
        `/${MsgGrant.$type}`,
        MsgGrant.fromPartial({
          granter: SIGNER_ADDRESS,
          grant: { authorization: { typeUrl: "/cosmos.bank.v1beta1.SendAuthorization", value: Uint8Array.from([]) } }
        })
      );

      expect(() => service.assertWithinGrantLimits([message])).toThrow(/unsupported authorization type/);
    });

    it("rejects a deposit authorization whose payload cannot be decoded", () => {
      const { service } = setup();
      const message = encodeObject(
        `/${MsgGrant.$type}`,
        MsgGrant.fromPartial({
          granter: SIGNER_ADDRESS,
          grant: { authorization: { typeUrl: `/${DepositAuthorization.$type}`, value: UNDECODABLE_PAYLOAD } }
        })
      );

      expect(() => service.assertWithinGrantLimits([message])).toThrow(/cannot be decoded/);
    });

    it("ignores a revoke, which gives nothing away", () => {
      const { service } = setup();
      const message = encodeObject(`/${MsgRevokeAllowance.$type}`, MsgRevokeAllowance.fromPartial({ granter: SIGNER_ADDRESS }));

      expect(() => service.assertWithinGrantLimits([message])).not.toThrow();
    });
  });

  describe("assertWithinGrantLimits for mints", () => {
    it("accepts any burn, since a mint only swaps the signing wallet's own AKT for its own ACT", () => {
      const { service } = setup();
      const message = encodeObject(`/${MsgMintACT.$type}`, MsgMintACT.fromPartial({ coinsToBurn: { denom: "uakt", amount: "999999999999" } }));

      expect(() => service.assertWithinGrantLimits([message])).not.toThrow();
    });
  });

  describe("assertGrantedToManagedWallet", () => {
    it("accepts a fee allowance granted to the named managed wallet", () => {
      const { service } = setup();

      expect(() => service.assertGrantedToManagedWallet([feeAllowance([], MANAGED_WALLET_ADDRESS)], MANAGED_WALLET_ADDRESS)).not.toThrow();
    });

    it("accepts a deposit authorization granted to the named managed wallet", () => {
      const { service } = setup();

      expect(() => service.assertGrantedToManagedWallet([depositAuthorization([], MANAGED_WALLET_ADDRESS)], MANAGED_WALLET_ADDRESS)).not.toThrow();
    });

    it("rejects a fee allowance granted to an address other than the named managed wallet", () => {
      const { service, logger } = setup();

      expect(() => service.assertGrantedToManagedWallet([feeAllowance([], OTHER_ADDRESS)], MANAGED_WALLET_ADDRESS)).toThrow(
        `grants to ${OTHER_ADDRESS}, not to managed wallet ${MANAGED_WALLET_ADDRESS}`
      );
      expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ event: "TX_GRANTEE_REJECTED", typeUrl: `/${MsgGrantAllowance.$type}` }));
    });

    it("rejects a deposit authorization granted to an address other than the named managed wallet", () => {
      const { service } = setup();

      expect(() => service.assertGrantedToManagedWallet([depositAuthorization([], OTHER_ADDRESS)], MANAGED_WALLET_ADDRESS)).toThrow(/not to managed wallet/);
    });

    it("rejects a grant when no managed wallet is named", () => {
      const { service, logger } = setup();

      expect(() => service.assertGrantedToManagedWallet([feeAllowance([], MANAGED_WALLET_ADDRESS)], undefined)).toThrow(/names no managed wallet to grant to/);
      expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ event: "TX_GRANTEE_REJECTED" }));
    });

    it("ignores a revoke, which gives nothing away, even when no managed wallet is named", () => {
      const { service } = setup();
      const message = encodeObject(`/${MsgRevoke.$type}`, MsgRevoke.fromPartial({ granter: SIGNER_ADDRESS, grantee: OTHER_ADDRESS }));

      expect(() => service.assertGrantedToManagedWallet([message], undefined)).not.toThrow();
    });
  });

  describe("assertFeeGranter", () => {
    it("rejects a fee granter that is not a funding wallet", () => {
      const { service, logger } = setup();

      expect(() => service.assertFeeGranter(OTHER_ADDRESS, [SIGNER_ADDRESS, SECOND_FUNDING_ADDRESS])).toThrow(
        new RegExp(
          `Message /cosmos.authz.v1beta1.MsgGrant may not be signed by this wallet: fees may only be granted by a funding wallet, not ${OTHER_ADDRESS}`
        )
      );
      expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ event: "TX_FEE_GRANTER_REJECTED" }));
    });

    it("accepts any of the funding wallets as fee granter", () => {
      const { service } = setup();

      expect(() => service.assertFeeGranter(SIGNER_ADDRESS, [SIGNER_ADDRESS, SECOND_FUNDING_ADDRESS])).not.toThrow();
      expect(() => service.assertFeeGranter(SECOND_FUNDING_ADDRESS, [SIGNER_ADDRESS, SECOND_FUNDING_ADDRESS])).not.toThrow();
    });

    it("accepts an absent fee granter", () => {
      const { service } = setup();

      expect(() => service.assertFeeGranter(undefined, [SIGNER_ADDRESS])).not.toThrow();
    });
  });

  describe("resolveFundingSigner", () => {
    it("returns the funding wallet the first message acts for", () => {
      const { service } = setup();
      const message = encodeObject(`/${MsgRevoke.$type}`, MsgRevoke.fromPartial({ granter: SECOND_FUNDING_ADDRESS, grantee: OTHER_ADDRESS }));

      expect(service.resolveFundingSigner([message], [SIGNER_ADDRESS, SECOND_FUNDING_ADDRESS])).toBe(SECOND_FUNDING_ADDRESS);
    });

    it("rejects messages acting for an address that is not a funding wallet", () => {
      const { service, logger } = setup();
      const message = encodeObject(`/${MsgRevoke.$type}`, MsgRevoke.fromPartial({ granter: OTHER_ADDRESS, grantee: OTHER_ADDRESS }));

      expect(() => service.resolveFundingSigner([message], [SIGNER_ADDRESS, SECOND_FUNDING_ADDRESS])).toThrow(
        new RegExp(`acts on behalf of ${OTHER_ADDRESS}, which is not a funding wallet`)
      );
      expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ event: "TX_ACTOR_BINDING_REJECTED", typeUrl: `/${MsgRevoke.$type}` }));
    });

    it("rejects a message that names no granter", () => {
      const { service } = setup();
      const message = encodeObject(`/${MsgRevoke.$type}`, { grantee: OTHER_ADDRESS });

      expect(() => service.resolveFundingSigner([message], [SIGNER_ADDRESS])).toThrow(/acts on behalf of an unset address, which is not a funding wallet/);
    });

    it("rejects a message type that has no actor binding rule", () => {
      const { service, logger } = setup();

      expect(() => service.resolveFundingSigner([encodeObject("/cosmos.bank.v1beta1.MsgMultiSend", {})], [SIGNER_ADDRESS])).toThrow(
        /Message \/cosmos.bank.v1beta1.MsgMultiSend may not be signed by this wallet: message type has no actor binding rule/
      );
      expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ event: "TX_ACTOR_BINDING_REJECTED", typeUrl: "/cosmos.bank.v1beta1.MsgMultiSend" }));
    });

    it("returns the funding wallet a send takes its coins from", () => {
      const { service } = setup();

      expect(
        service.resolveFundingSigner([send({ fromAddress: SECOND_FUNDING_ADDRESS, toAddress: SIGNER_ADDRESS })], [SIGNER_ADDRESS, SECOND_FUNDING_ADDRESS])
      ).toBe(SECOND_FUNDING_ADDRESS);
    });

    it("rejects a request without messages", () => {
      const { service } = setup();

      expect(() => service.resolveFundingSigner([], [SIGNER_ADDRESS])).toThrow(/Message none may not be signed by this wallet/);
    });
  });

  function encodeObject(typeUrl: string, value: object): EncodeObject {
    return { typeUrl, value };
  }

  function send(input: { fromAddress: string; toAddress?: string }): EncodeObject {
    return encodeObject(`/${MsgSend.$type}`, MsgSend.fromPartial({ ...input, amount: [{ denom: "uact", amount: "1000000" }] }));
  }

  function feeAllowance(spendLimit: Coin[], grantee = OTHER_ADDRESS): EncodeObject {
    return encodeObject(
      `/${MsgGrantAllowance.$type}`,
      MsgGrantAllowance.fromPartial({
        granter: SIGNER_ADDRESS,
        grantee,
        allowance: {
          typeUrl: `/${BasicAllowance.$type}`,
          value: Uint8Array.from(BasicAllowance.encode(BasicAllowance.fromPartial({ spendLimit })).finish())
        }
      })
    );
  }

  function depositAuthorization(spendLimits: Coin[], grantee = OTHER_ADDRESS): EncodeObject {
    return encodeObject(
      `/${MsgGrant.$type}`,
      MsgGrant.fromPartial({
        granter: SIGNER_ADDRESS,
        grantee,
        grant: {
          authorization: {
            typeUrl: `/${DepositAuthorization.$type}`,
            value: Uint8Array.from(DepositAuthorization.encode(DepositAuthorization.fromPartial({ spendLimits })).finish())
          }
        }
      })
    );
  }

  function setup(input: { allowedDenoms?: string[] } = {}) {
    const config = mock<AppConfigService>({
      get: (() => input.allowedDenoms ?? ["uakt", "uact"]) as AppConfigService["get"]
    });
    const logger = mock<LoggerService>();
    const service = new TxPolicyService(logger, config);

    return { service, config, logger };
  }
});
