import type { AuthzHttpService, DeploymentHttpService, DeploymentInfo, FeeAllowance } from "@akashnetwork/http-sdk";
import type { EncodeObject } from "@cosmjs/proto-signing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { UserWalletOutput, UserWalletRepository } from "@src/billing/repositories";
import type { FundingWalletRepository } from "@src/billing/repositories/funding-wallet/funding-wallet.repository";
import type { UserWalletSeedMoveOutput, UserWalletSeedMoveRepository } from "@src/billing/repositories/user-wallet-seed-move/user-wallet-seed-move.repository";
import type { BalancesService } from "@src/billing/services/balances/balances.service";
import type { BillingConfigService } from "@src/billing/services/billing-config/billing-config.service";
import type { DeploymentAllowanceService } from "@src/billing/services/deployment-allowance/deployment-allowance.service";
import { TxNotIncludedError, TxOutcomeUnknownError } from "@src/billing/services/external-signer-http-sdk/tx-outcome.error";
import type { FundingWalletRegistryService } from "@src/billing/services/funding-wallet-registry/funding-wallet-registry.service";
import type { ManagedSignerService } from "@src/billing/services/managed-signer/managed-signer.service";
import type { ManagedUserWalletService } from "@src/billing/services/managed-user-wallet/managed-user-wallet.service";
import type { RpcMessageService } from "@src/billing/services/rpc-message-service/rpc-message.service";
import type { TxManagerService } from "@src/billing/services/tx-manager/tx-manager.service";
import type { CreateLogger } from "@src/core";
import type { CoreConfigService } from "@src/core/services/core-config/core-config.service";
import { UserWalletSeedMoveService } from "./user-wallet-seed-move.service";

import { mockConfigService } from "@test/mocks/config-service.mock";
import { createAkashAddress } from "@test/seeders/akash-address.seeder";

const NETWORK = "sandbox";
const SIGNER_TIMEOUT_MS = 180_000;
const NOW = new Date("2026-12-06T12:00:00.000Z");
const LANDS_AFTER_MS = SIGNER_TIMEOUT_MS + 60_000;
const REVOKE_DEPOSIT: EncodeObject = { typeUrl: "/revoke-deposit", value: {} };
const REVOKE_FEES: EncodeObject = { typeUrl: "/revoke-fees", value: {} };
const FEE_EXPIRATION = "2026-12-20T00:00:00.000Z";
const CLAIMED_UNTIL = new Date("2026-12-06T12:12:00.000Z");
const EARLIER_SEND = new Date("2026-12-06T11:50:00.000Z");

describe(UserWalletSeedMoveService.name, () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  describe("when the wallet stays where it is", () => {
    it("does nothing for a user wallet that does not exist", async () => {
      const { service, calls, userWalletSeedMoveRepository } = setup({ wallet: null });

      await expect(service.moveToCurrentSeed(7)).resolves.toBe("stayed");

      expect(calls).toEqual([]);
      expect(userWalletSeedMoveRepository.findUnsettledOf).not.toHaveBeenCalled();
    });

    it.each([
      ["has no address yet", { address: null }, "has_no_address"],
      ["is already on the current seed", { seedVersion: "v3" }, "is_on_current_seed"]
    ])("leaves a user wallet that %s without holding it", async (_case, wallet, reason) => {
      const { service, calls, logger } = setup({ wallet });

      await expect(service.moveToCurrentSeed(7)).resolves.toBe("stayed");

      expect(calls).toEqual([]);
      expect(logger.info).toHaveBeenCalledWith({ event: "USER_WALLET_SEED_MOVE_STAYED", userWalletId: 7, reason });
    });

    it("ends the hold a wallet was queued with once it turns out to be on the current seed already", async () => {
      const { service, calls } = setup({ wallet: { seedVersion: "v3", seedMoveHeldSince: new Date(NOW.getTime() - 60_000) } });

      await expect(service.moveToCurrentSeed(7)).resolves.toBe("stayed");

      expect(calls).toEqual(["release"]);
    });

    it("ends the hold and reads no deployments while a funding wallet is draining", async () => {
      const { service, calls, logger, deploymentHttpService } = setup({ isFundingWalletDraining: true });

      await expect(service.moveToCurrentSeed(7)).resolves.toBe("stayed");

      expect(calls).toEqual(["hold", "release"]);
      expect(deploymentHttpService.findAll).not.toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledWith({ event: "USER_WALLET_SEED_MOVE_STAYED", userWalletId: 7, reason: "funding_wallet_is_draining" });
    });

    it("ends the hold of a wallet that has a deployment running, which stays with the address that created it", async () => {
      const { service, calls, wallet, logger, fundingWalletRepository, deploymentHttpService } = setup({ activeDeployments: 1 });

      await expect(service.moveToCurrentSeed(7)).resolves.toBe("stayed");

      expect(calls).toEqual(["hold", "release"]);
      expect(fundingWalletRepository.findDraining).toHaveBeenCalledWith(NETWORK);
      expect(deploymentHttpService.findAll).toHaveBeenCalledWith({ owner: wallet.address, state: "active" });
      expect(logger.info).toHaveBeenCalledWith({ event: "USER_WALLET_SEED_MOVE_STAYED", userWalletId: 7, reason: "has_active_deployments" });
    });

    it("ends the hold when the wallet's deployments cannot be read", async () => {
      const { service, calls, deploymentHttpService } = setup();
      deploymentHttpService.findAll.mockRejectedValue(new Error("chain unavailable"));

      await expect(service.moveToCurrentSeed(7)).rejects.toThrow("chain unavailable");

      expect(calls).toEqual(["hold", "release"]);
    });

    it("ends the hold when the balance being moved cannot be read", async () => {
      const { service, calls, balancesService } = setup();
      balancesService.retrieveDeploymentLimitAtLatestHeight.mockRejectedValue(new Error("chain unavailable"));

      await expect(service.moveToCurrentSeed(7)).rejects.toThrow("chain unavailable");

      expect(calls).toEqual(["hold", "release"]);
    });

    it("leaves the hold of a move another run recorded while this one was failing", async () => {
      const { service, calls, wallet, deploymentHttpService, userWalletSeedMoveRepository } = setup();
      deploymentHttpService.findAll.mockRejectedValue(new Error("chain unavailable"));
      userWalletSeedMoveRepository.findUnsettledOf
        .mockResolvedValueOnce(undefined)
        .mockResolvedValueOnce(mock<UserWalletSeedMoveOutput>({ status: "revoking" }));

      await expect(service.moveToCurrentSeed(7)).rejects.toThrow("chain unavailable");

      expect(calls).toEqual(["hold"]);
      expect(userWalletSeedMoveRepository.findUnsettledOf).toHaveBeenLastCalledWith(wallet.id, NETWORK);
    });
  });

  describe("while something signed before the hold can still land", () => {
    it("holds the wallet, refuses to move it and says when it may", async () => {
      const { service, calls, balancesService, deploymentHttpService } = setup({ heldForMs: LANDS_AFTER_MS - 1 });

      await expect(service.moveToCurrentSeed(7)).rejects.toMatchObject({
        status: 503,
        message: "Something signed before this user wallet was held can still land",
        userWalletId: 7,
        retryAt: new Date(NOW.getTime() + 1).toISOString()
      });

      expect(calls).toEqual(["hold"]);
      expect(deploymentHttpService.findAll).not.toHaveBeenCalled();
      expect(balancesService.retrieveDeploymentLimitAtLatestHeight).not.toHaveBeenCalled();
    });

    it("moves the wallet from the moment that time has passed", async () => {
      const { service } = setup({ heldForMs: LANDS_AFTER_MS });

      await expect(service.moveToCurrentSeed(7)).resolves.toBe("moved");
    });

    it("waits the signer's timeout and a minute more", () => {
      const { service } = setup({ signerTimeoutMs: 30_000 });

      expect(service.signedBeforeHoldLandsBy(NOW)).toEqual(new Date(NOW.getTime() + 90_000));
    });

    it("refuses a wallet that is gone by the time it is held", async () => {
      const { service, calls, userWalletRepository } = setup();
      userWalletRepository.holdForSeedMove.mockResolvedValue(undefined);

      await expect(service.moveToCurrentSeed(7)).rejects.toMatchObject({ status: 404, userWalletId: 7 });

      expect(calls).toEqual([]);
    });
  });

  describe("when the wallet moves", () => {
    it("takes the grants off the old address, changes the address, and gives the grants back on the new one, in that order", async () => {
      const { service, calls } = setup({ chain: { depositLimit: 5_000_000, feeLimit: 700_000 } });

      await expect(service.moveToCurrentSeed(7)).resolves.toBe("moved");

      expect(calls).toEqual([
        "hold",
        "createUnlessStarted",
        "update:revokeSentAt+revokeTxHash",
        "executeFundingTx",
        "update:revoked",
        "switch",
        "authorizeSpending",
        "update:crediting",
        "adjust",
        "watch",
        "update:completed"
      ]);
    });

    it("saves what it read on the old address before revoking anything", async () => {
      const { service, wallet, granter, toAddress, userWalletSeedMoveRepository, balancesService, authzHttpService, txManagerService } = setup({
        chain: { depositLimit: 5_000_000, readHeight: 4321, feeLimit: 700_000, feeExpiration: FEE_EXPIRATION, otherFeeDenomLimit: 9 }
      });

      await service.moveToCurrentSeed(7);

      expect(balancesService.retrieveDeploymentLimitAtLatestHeight).toHaveBeenCalledWith(
        { id: 7, address: wallet.address, seedVersion: "v2" },
        { granter: granter }
      );
      expect(authzHttpService.getFeeAllowanceForGranterAndGrantee).toHaveBeenCalledWith(granter, wallet.address);
      expect(txManagerService.getDerivedWalletAddress).toHaveBeenCalledWith(7, { walletVersion: "v3" });
      expect(userWalletSeedMoveRepository.createUnlessStarted).toHaveBeenCalledWith({
        userWalletId: 7,
        network: NETWORK,
        granterAddress: granter,
        fromAddress: wallet.address,
        fromSeedVersion: "v2",
        toAddress,
        toSeedVersion: "v3",
        status: "revoking",
        readLimit: 5_000_000,
        readHeight: 4321,
        feeLimit: 700_000,
        feeExpiresAt: new Date(FEE_EXPIRATION)
      });
    });

    it("saves a fee allowance that never expires as one", async () => {
      const { service, userWalletSeedMoveRepository } = setup({ chain: { feeLimit: 700_000 } });

      await service.moveToCurrentSeed(7);

      expect(userWalletSeedMoveRepository.createUnlessStarted).toHaveBeenCalledWith(expect.objectContaining({ feeLimit: 700_000, feeExpiresAt: null }));
    });

    it("revokes both grants of the old address in one transaction signed by the funding wallet alone", async () => {
      const { service, wallet, granter, rpcMessageService, managedSignerService } = setup({ chain: { depositLimit: 5_000_000, feeLimit: 700_000 } });

      await service.moveToCurrentSeed(7);

      expect(rpcMessageService.getRevokeDepositDeploymentGrantMsg).toHaveBeenCalledWith({ granter, grantee: wallet.address });
      expect(rpcMessageService.getRevokeAllowanceMsg).toHaveBeenCalledWith({ granter, grantee: wallet.address });
      expect(managedSignerService.executeFundingTx).toHaveBeenCalledWith([REVOKE_DEPOSIT, REVOKE_FEES]);
    });

    it.each([
      ["the deployment grant", { depositLimit: 5_000_000 }, [REVOKE_DEPOSIT]],
      ["the fee allowance", { feeLimit: 700_000 }, [REVOKE_FEES]]
    ])("revokes only %s when that is all the old address has", async (_case, chain, messages) => {
      const { service, managedSignerService } = setup({ chain });

      await service.moveToCurrentSeed(7);

      expect(managedSignerService.executeFundingTx).toHaveBeenCalledWith(messages);
    });

    it("gives the wallet its address from the current seed and signs for it under that seed from then on", async () => {
      const { service, wallet, toAddress, userWalletRepository, currentWallet } = setup({ chain: { depositLimit: 5_000_000 } });

      await service.moveToCurrentSeed(7);

      expect(userWalletRepository.switchSeed).toHaveBeenCalledWith(7, { fromAddress: wallet.address, address: toAddress, seedVersion: "v3" });
      expect(currentWallet()).toMatchObject({ address: toAddress, seedVersion: "v3", seedMoveHeldSince: null });
    });

    it("grants the fee allowance and the balance it read on the new address", async () => {
      const { service, toAddress, managedSignerService, managedUserWalletService, deploymentAllowanceService } = setup({
        chain: { depositLimit: 5_000_000, feeLimit: 700_000, feeExpiration: FEE_EXPIRATION }
      });

      await service.moveToCurrentSeed(7);

      expect(managedUserWalletService.authorizeSpending).toHaveBeenCalledWith(managedSignerService, {
        address: toAddress,
        derivationIndex: 7,
        limits: { fees: 700_000 },
        expiration: new Date(FEE_EXPIRATION)
      });
      expect(deploymentAllowanceService.adjust).toHaveBeenCalledWith({ id: 7, address: toAddress }, 5_000_000, { redo: true });
    });

    it("grants a fee allowance that never expired without an expiry", async () => {
      const { service, managedSignerService, managedUserWalletService } = setup({ chain: { feeLimit: 700_000 } });

      await service.moveToCurrentSeed(7);

      expect(managedUserWalletService.authorizeSpending).toHaveBeenCalledWith(managedSignerService, expect.objectContaining({ expiration: undefined }));
    });

    it.each([
      ["expired since it was read", new Date(NOW.getTime() - 1)],
      ["expires this instant", NOW]
    ])("leaves out a fee allowance that %s", async (_case, feeExpiresAt) => {
      const { service, managedUserWalletService } = setup({ move: { status: "revoked", feeLimit: 700_000, feeExpiresAt } });

      await expect(service.moveToCurrentSeed(7)).resolves.toBe("moved");

      expect(managedUserWalletService.authorizeSpending).not.toHaveBeenCalled();
    });

    it("has the old address's grant replayed up to its revoke and restored on the new address", async () => {
      const { service, wallet, granter, toAddress, deploymentAllowanceService } = setup({ chain: { depositLimit: 5_000_000, readHeight: 4321 } });

      await service.moveToCurrentSeed(7);

      expect(deploymentAllowanceService.watch).toHaveBeenCalledWith(
        { id: 7, address: toAddress },
        { txHash: "REVOKE_HASH", readHeight: 4321, readLimit: 5_000_000, sentAt: NOW.toISOString(), granter, grantee: wallet.address }
      );
    });

    it("holds the move for itself for four signer timeouts and lets go of it afterwards", async () => {
      const { service, currentMove, userWalletSeedMoveRepository } = setup({ chain: { depositLimit: 5_000_000 } });

      await service.moveToCurrentSeed(7);

      expect(userWalletSeedMoveRepository.claim).toHaveBeenCalledWith(currentMove()!.id, 720);
      expect(userWalletSeedMoveRepository.release).toHaveBeenCalledWith(currentMove()!.id, CLAIMED_UNTIL);
    });

    it("rounds a claim up to whole seconds", async () => {
      const { service, currentMove, userWalletSeedMoveRepository } = setup({ signerTimeoutMs: 1_100, heldForMs: 120_000 });

      await service.moveToCurrentSeed(7);

      expect(userWalletSeedMoveRepository.claim).toHaveBeenCalledWith(currentMove()!.id, 5);
    });

    it("says which seeds the wallet moved between once it is done", async () => {
      const { service, currentMove, logger } = setup({ chain: { depositLimit: 5_000_000 } });

      await service.moveToCurrentSeed(7);

      expect(logger.info).toHaveBeenCalledWith({
        event: "USER_WALLET_SEED_MOVE_COMPLETED",
        userWalletId: 7,
        moveId: currentMove()!.id,
        fromSeedVersion: "v2",
        toSeedVersion: "v3",
        readLimit: 5_000_000
      });
    });

    it("moves a wallet that has no grants at all without sending anything", async () => {
      const { service, calls } = setup();

      await expect(service.moveToCurrentSeed(7)).resolves.toBe("moved");

      expect(calls).toEqual(["hold", "createUnlessStarted", "update:revoked", "switch", "update:completed"]);
    });

    it("revokes a used-up grant and has it replayed, though it had no balance left to credit", async () => {
      const { service, calls } = setup({ chain: { hasUsedUpDepositGrant: true } });

      await expect(service.moveToCurrentSeed(7)).resolves.toBe("moved");

      expect(calls).toEqual([
        "hold",
        "createUnlessStarted",
        "update:revokeSentAt+revokeTxHash",
        "executeFundingTx",
        "update:revoked",
        "switch",
        "watch",
        "update:completed"
      ]);
    });
  });

  describe("when the move was started before", () => {
    it("goes on from the saved move without holding the wallet or reading its balance again", async () => {
      const { service, calls, balancesService, deploymentHttpService } = setup({
        chain: { depositLimit: 5_000_000 },
        move: { status: "revoking", readLimit: 5_000_000 }
      });

      await expect(service.moveToCurrentSeed(7)).resolves.toBe("moved");

      expect(calls[0]).toBe("update:revokeSentAt+revokeTxHash");
      expect(balancesService.retrieveDeploymentLimitAtLatestHeight).not.toHaveBeenCalled();
      expect(deploymentHttpService.findAll).not.toHaveBeenCalled();
    });

    it("goes on for a wallet that is already on the new address", async () => {
      const { service, calls } = setup({
        isWalletOnNewAddress: true,
        move: { status: "revoked", readLimit: 5_000_000, revokeSentAt: EARLIER_SEND, revokeTxHash: "EARLIER_HASH" }
      });

      await expect(service.moveToCurrentSeed(7)).resolves.toBe("moved");

      expect(calls).toEqual(["update:crediting", "adjust", "watch", "update:completed"]);
    });

    it("credits nothing and leaves the move for review when the wallet is on neither address", async () => {
      const { service, calls, currentMove } = setup({ wallet: { address: createAkashAddress() }, move: { status: "revoked", readLimit: 5_000_000 } });

      await expect(service.moveToCurrentSeed(7)).resolves.toBe("needs_review");

      expect(calls).toEqual(["update:failed"]);
      expect(currentMove()).toMatchObject({ status: "failed", failure: expect.stringContaining("no longer on the address being left") });
    });

    it("goes on after a revoke that landed though its run failed", async () => {
      const { service, calls } = setup({ move: { status: "revoking", readLimit: 5_000_000, revokeSentAt: EARLIER_SEND, revokeTxHash: "EARLIER_HASH" } });

      await expect(service.moveToCurrentSeed(7)).resolves.toBe("moved");

      expect(calls).toEqual(["update:revoked", "switch", "update:crediting", "adjust", "watch", "update:completed"]);
    });

    it("credits the balance but leaves the move for review when the revoke that landed left no hash to replay up to", async () => {
      const { service, calls, currentMove, deploymentAllowanceService } = setup({
        move: { status: "revoking", readLimit: 5_000_000, revokeSentAt: EARLIER_SEND }
      });

      await expect(service.moveToCurrentSeed(7)).resolves.toBe("needs_review");

      expect(calls).toEqual(["update:revoked", "switch", "update:crediting", "adjust", "update:failed"]);
      expect(deploymentAllowanceService.watch).not.toHaveBeenCalled();
      expect(currentMove()).toMatchObject({ status: "failed", failure: expect.stringContaining("was not replayed") });
    });

    it.each([
      ["a hash", { revokeTxHash: "EARLIER_HASH" }],
      ["the time it was sent", { revokeSentAt: EARLIER_SEND }]
    ])("leaves a move with no balance for review when %s is all that is left of its revoke", async (_case, revoke) => {
      const { service, calls } = setup({ move: { status: "revoked", ...revoke } });

      await expect(service.moveToCurrentSeed(7)).resolves.toBe("needs_review");

      expect(calls).toEqual(["switch", "update:failed"]);
    });

    it("leaves the wallet on its address and ends the hold when the grants it read were gone before it sent a revoke", async () => {
      const { service, calls, currentMove, logger } = setup({ move: { status: "revoking", readLimit: 5_000_000 } });

      await expect(service.moveToCurrentSeed(7)).resolves.toBe("needs_review");

      expect(calls).toEqual(["update:failed", "release"]);
      expect(currentMove()).toMatchObject({ status: "failed", failure: expect.stringContaining("gone before a revoke was sent") });
      expect(logger.error).toHaveBeenCalledWith({
        event: "USER_WALLET_SEED_MOVE_NEEDS_REVIEW",
        userWalletId: 7,
        moveId: currentMove()!.id,
        readLimit: 5_000_000,
        failure: expect.stringContaining("gone before a revoke was sent")
      });
    });

    it("does the same for a fee allowance that was read and is gone", async () => {
      const { service, calls } = setup({ move: { status: "revoking", feeLimit: 700_000 } });

      await expect(service.moveToCurrentSeed(7)).resolves.toBe("needs_review");

      expect(calls).toEqual(["update:failed", "release"]);
    });

    it("grants nothing more for a move that stopped while its credit may have been sent", async () => {
      const { service, calls, currentMove } = setup({ move: { status: "crediting", readLimit: 5_000_000 } });

      await expect(service.moveToCurrentSeed(7)).resolves.toBe("needs_review");

      expect(calls).toEqual(["update:failed"]);
      expect(currentMove()).toMatchObject({ status: "failed", failure: expect.stringContaining("interrupted") });
    });

    it("touches nothing for a move a person has yet to review", async () => {
      const { service, calls, userWalletSeedMoveRepository } = setup({ move: { status: "failed" } });

      await expect(service.moveToCurrentSeed(7)).resolves.toBe("needs_review");

      expect(calls).toEqual([]);
      expect(userWalletSeedMoveRepository.claim).not.toHaveBeenCalled();
    });

    it("refuses while another run holds the move", async () => {
      const { service, calls, userWalletSeedMoveRepository } = setup({ move: { status: "revoking" }, isClaimedByAnotherRun: true });

      await expect(service.moveToCurrentSeed(7)).rejects.toMatchObject({ status: 409, message: "Another run is moving this user wallet", userWalletId: 7 });

      expect(calls).toEqual([]);
      expect(userWalletSeedMoveRepository.release).not.toHaveBeenCalled();
    });

    it("stops when another run has changed the move since this one read it, and lets go of its claim", async () => {
      const { service, currentMove, userWalletSeedMoveRepository, managedSignerService } = setup({
        chain: { depositLimit: 5_000_000 },
        move: { status: "revoking", readLimit: 5_000_000 },
        changedByAnotherRunAt: "revoking"
      });

      await expect(service.moveToCurrentSeed(7)).rejects.toMatchObject({
        status: 409,
        message: "Another run changed this move",
        moveId: currentMove()!.id,
        expectedStatus: "revoking"
      });

      expect(managedSignerService.executeFundingTx).not.toHaveBeenCalled();
      expect(userWalletSeedMoveRepository.release).toHaveBeenCalledWith(currentMove()!.id, CLAIMED_UNTIL);
    });
  });

  describe("when the revoke fails", () => {
    it("forgets a revoke the chain refused, so the next run sends it again", async () => {
      const { service, calls, currentMove, managedSignerService } = setup({ chain: { depositLimit: 5_000_000 } });
      managedSignerService.executeFundingTx.mockResolvedValue({ code: 5, hash: "REFUSED_HASH", rawLog: "refused" });

      await expect(service.moveToCurrentSeed(7)).rejects.toMatchObject({
        status: 502,
        message: "The chain refused to revoke the grants of the address being left",
        txHash: "REFUSED_HASH"
      });

      expect(calls).toEqual(["hold", "createUnlessStarted", "update:revokeSentAt+revokeTxHash", "update:revokeSentAt+revokeTxHash"]);
      expect(currentMove()).toMatchObject({ status: "revoking", revokeSentAt: null, revokeTxHash: null });
    });

    it("keeps the hash of a revoke the signer could not decide, and the wallet held", async () => {
      const { service, calls, currentMove, managedSignerService } = setup({ chain: { depositLimit: 5_000_000 } });
      managedSignerService.executeFundingTx.mockRejectedValue(new TxOutcomeUnknownError("UNDECIDED_HASH"));

      await expect(service.moveToCurrentSeed(7)).rejects.toBeInstanceOf(TxOutcomeUnknownError);

      expect(calls).not.toContain("release");
      expect(calls).not.toContain("switch");
      expect(currentMove()).toMatchObject({ status: "revoking", revokeSentAt: NOW, revokeTxHash: "UNDECIDED_HASH" });
    });

    it.each([
      ["keeps the time of a revoke the signer could not decide and gave no hash for", new TxOutcomeUnknownError(), NOW],
      ["forgets a revoke the signer proved did not land", new TxNotIncludedError("EXPIRED_HASH"), null]
    ])("%s", async (_case, error, revokeSentAt) => {
      const { service, currentMove, managedSignerService } = setup({ chain: { depositLimit: 5_000_000 } });
      managedSignerService.executeFundingTx.mockRejectedValue(error);

      await expect(service.moveToCurrentSeed(7)).rejects.toBe(error);

      expect(currentMove()).toMatchObject({ status: "revoking", revokeSentAt, revokeTxHash: null });
    });

    it.each([
      ["gave a hash", new TxOutcomeUnknownError("SECOND_UNDECIDED_HASH")],
      ["gave no hash", new TxOutcomeUnknownError()]
    ])("keeps no hash once a second revoke is undecided as well and %s, since either may be the one that landed", async (_case, error) => {
      const { service, currentMove, managedSignerService } = setup({
        chain: { depositLimit: 5_000_000 },
        move: { status: "revoking", readLimit: 5_000_000, revokeSentAt: EARLIER_SEND, revokeTxHash: "FIRST_UNDECIDED_HASH" }
      });
      managedSignerService.executeFundingTx.mockRejectedValue(error);

      await expect(service.moveToCurrentSeed(7)).rejects.toBe(error);

      expect(currentMove()).toMatchObject({ status: "revoking", revokeSentAt: NOW, revokeTxHash: null });
    });

    it("puts back the record of an earlier undecided revoke when a later one provably did nothing", async () => {
      const { service, currentMove, managedSignerService } = setup({
        chain: { depositLimit: 5_000_000 },
        move: { status: "revoking", readLimit: 5_000_000, revokeSentAt: EARLIER_SEND, revokeTxHash: "FIRST_UNDECIDED_HASH" }
      });
      managedSignerService.executeFundingTx.mockRejectedValue(new TxNotIncludedError("EXPIRED_HASH"));

      await expect(service.moveToCurrentSeed(7)).rejects.toBeInstanceOf(TxNotIncludedError);

      expect(currentMove()).toMatchObject({ status: "revoking", revokeSentAt: EARLIER_SEND, revokeTxHash: "FIRST_UNDECIDED_HASH" });
    });
  });

  describe("when the credit fails", () => {
    it("goes back to before the credit when the signer shows nothing was granted, so the next run sends it", async () => {
      const { service, calls, currentMove, deploymentAllowanceService } = setup({ chain: { depositLimit: 5_000_000 } });
      const error = new TxNotIncludedError("EXPIRED_HASH");
      deploymentAllowanceService.adjust.mockRejectedValue(error);

      await expect(service.moveToCurrentSeed(7)).rejects.toBe(error);

      expect(calls.slice(-2)).toEqual(["update:crediting", "update:revoked"]);
      expect(currentMove()).toMatchObject({ status: "revoked" });
    });

    it("completes a move whose credit the signer could not decide but gave a hash for, since that credit is watched", async () => {
      const { service, calls, deploymentAllowanceService } = setup({ chain: { depositLimit: 5_000_000 } });
      deploymentAllowanceService.adjust.mockRejectedValue(new TxOutcomeUnknownError("CREDIT_HASH"));

      await expect(service.moveToCurrentSeed(7)).resolves.toBe("moved");

      expect(calls.slice(-3)).toEqual(["update:crediting", "watch", "update:completed"]);
    });

    it("leaves a move for review when the signer could not decide its credit and gave no hash for it", async () => {
      const { service, calls, currentMove, deploymentAllowanceService } = setup({ chain: { depositLimit: 5_000_000 } });
      deploymentAllowanceService.adjust.mockRejectedValue(new TxOutcomeUnknownError());

      await expect(service.moveToCurrentSeed(7)).resolves.toBe("needs_review");

      expect(calls.slice(-2)).toEqual(["update:crediting", "update:failed"]);
      expect(currentMove()).toMatchObject({ status: "failed", failure: expect.stringContaining("could not tell whether the credit") });
    });
  });

  function setup(
    input: {
      wallet?: null | { address?: string | null; seedVersion?: string; seedMoveHeldSince?: Date };
      isWalletOnNewAddress?: boolean;
      heldForMs?: number;
      isFundingWalletDraining?: boolean;
      activeDeployments?: number;
      chain?: {
        depositLimit?: number;
        hasUsedUpDepositGrant?: boolean;
        readHeight?: number;
        feeLimit?: number;
        feeExpiration?: string;
        otherFeeDenomLimit?: number;
      };
      signerTimeoutMs?: number;
      move?: Partial<UserWalletSeedMoveOutput>;
      isClaimedByAnotherRun?: boolean;
      changedByAnotherRunAt?: UserWalletSeedMoveOutput["status"];
    } = {}
  ) {
    vi.useFakeTimers({ now: NOW });

    const calls: string[] = [];
    const chain = { depositLimit: 0, readHeight: 1000, feeLimit: 0, ...input.chain };
    const granter = createAkashAddress();
    const fromAddress = createAkashAddress();
    const toAddress = createAkashAddress();
    const startingAddress = input.isWalletOnNewAddress ? toAddress : fromAddress;
    let walletRow = {
      id: 7,
      address: input.wallet?.address === undefined ? startingAddress : input.wallet.address,
      seedVersion: input.wallet?.seedVersion ?? (input.isWalletOnNewAddress ? "v3" : "v2"),
      seedMoveHeldSince: input.wallet?.seedMoveHeldSince ?? null
    };
    const blankMove: UserWalletSeedMoveOutput = {
      id: crypto.randomUUID(),
      userWalletId: walletRow.id,
      network: NETWORK,
      granterAddress: granter,
      fromAddress,
      fromSeedVersion: "v2",
      toAddress,
      toSeedVersion: "v3",
      status: "revoking",
      readLimit: 0,
      readHeight: 0,
      feeLimit: 0,
      feeExpiresAt: null,
      revokeSentAt: null,
      revokeTxHash: null,
      failure: null,
      claimedUntil: null,
      createdAt: NOW,
      updatedAt: NOW
    };
    let move: UserWalletSeedMoveOutput | undefined = input.move && { ...blankMove, ...input.move };

    const userWalletRepository = mock<UserWalletRepository>();
    const userWalletSeedMoveRepository = mock<UserWalletSeedMoveRepository>();
    const fundingWalletRepository = mock<FundingWalletRepository>();
    const fundingWalletRegistry = mock<FundingWalletRegistryService>();
    const balancesService = mock<BalancesService>();
    const authzHttpService = mock<AuthzHttpService>();
    const deploymentHttpService = mock<DeploymentHttpService>();
    const rpcMessageService = mock<RpcMessageService>();
    const txManagerService = mock<TxManagerService>();
    const managedSignerService = mock<ManagedSignerService>();
    const managedUserWalletService = mock<ManagedUserWalletService>();
    const deploymentAllowanceService = mock<DeploymentAllowanceService>();
    const logger = mock<ReturnType<CreateLogger>>();
    const createLogger = vi.fn<CreateLogger>(() => logger);

    userWalletRepository.findById.mockImplementation(async () => (input.wallet === null ? undefined : mock<UserWalletOutput>({ ...walletRow })));
    userWalletRepository.holdForSeedMove.mockImplementation(async () => {
      calls.push("hold");
      walletRow = { ...walletRow, seedMoveHeldSince: new Date(NOW.getTime() - (input.heldForMs ?? LANDS_AFTER_MS + 60_000)) };
      return walletRow.seedMoveHeldSince!;
    });
    userWalletRepository.releaseSeedMoveHold.mockImplementation(async () => {
      calls.push("release");
      walletRow = { ...walletRow, seedMoveHeldSince: null };
    });
    userWalletRepository.switchSeed.mockImplementation(async (_id, change) => {
      if (walletRow.address !== change.fromAddress) return false;

      calls.push("switch");
      walletRow = { ...walletRow, address: change.address, seedVersion: change.seedVersion, seedMoveHeldSince: null };
      return true;
    });
    userWalletSeedMoveRepository.findUnsettledOf.mockImplementation(async () => (move?.status === "completed" ? undefined : move));
    userWalletSeedMoveRepository.createUnlessStarted.mockImplementation(async created => {
      calls.push("createUnlessStarted");
      move = { ...blankMove, ...created, feeExpiresAt: created.feeExpiresAt ?? null };
      return move;
    });
    userWalletSeedMoveRepository.claim.mockImplementation(async () => (input.isClaimedByAnotherRun ? undefined : { ...move!, claimedUntil: CLAIMED_UNTIL }));
    userWalletSeedMoveRepository.updateFrom.mockImplementation(async (_id, status, patch) => {
      const isChangedByAnotherRun = !!input.changedByAnotherRunAt && status === input.changedByAnotherRunAt;

      if (move!.status !== status || isChangedByAnotherRun) return undefined;

      calls.push(`update:${patch.status ?? Object.keys(patch).join("+")}`);
      move = { ...move!, ...patch };
      return move;
    });
    fundingWalletRepository.findDraining.mockResolvedValue(
      input.isFundingWalletDraining
        ? { id: crypto.randomUUID(), network: NETWORK, address: createAkashAddress(), status: "draining", drainingSince: NOW }
        : undefined
    );
    fundingWalletRegistry.getGranterAddressByWalletId.mockResolvedValue(granter);
    deploymentHttpService.findAll.mockResolvedValue(
      mock<Awaited<ReturnType<DeploymentHttpService["findAll"]>>>({
        deployments: Array.from({ length: input.activeDeployments ?? 0 }, () => mock<DeploymentInfo>())
      })
    );
    balancesService.retrieveDeploymentLimitAtLatestHeight.mockResolvedValue({ limit: chain.depositLimit, height: chain.readHeight, granter });
    authzHttpService.hasDepositDeploymentGrant.mockResolvedValue(chain.depositLimit > 0 || !!chain.hasUsedUpDepositGrant);
    authzHttpService.hasFeeAllowance.mockResolvedValue(chain.feeLimit > 0);
    const feeAllowance: FeeAllowance = {
      granter,
      grantee: fromAddress,
      allowance: {
        "@type": "/cosmos.feegrant.v1beta1.BasicAllowance",
        spend_limit: [
          ...(chain.otherFeeDenomLimit ? [{ denom: "uact" as const, amount: String(chain.otherFeeDenomLimit) }] : []),
          { denom: "uakt" as const, amount: String(chain.feeLimit) }
        ],
        expiration: chain.feeExpiration ?? ""
      }
    };
    authzHttpService.getFeeAllowanceForGranterAndGrantee.mockResolvedValue(chain.feeLimit > 0 ? feeAllowance : undefined);
    txManagerService.getDerivedWalletAddress.mockResolvedValue(toAddress);
    rpcMessageService.getRevokeDepositDeploymentGrantMsg.mockReturnValue(REVOKE_DEPOSIT);
    rpcMessageService.getRevokeAllowanceMsg.mockReturnValue(REVOKE_FEES);
    managedSignerService.executeFundingTx.mockImplementation(async () => {
      calls.push("executeFundingTx");
      return { code: 0, hash: "REVOKE_HASH", rawLog: "" };
    });
    managedUserWalletService.authorizeSpending.mockImplementation(async () => {
      calls.push("authorizeSpending");
    });
    deploymentAllowanceService.adjust.mockImplementation(async () => {
      calls.push("adjust");
      return { previousLimit: 0, nextLimit: move!.readLimit, txHash: "CREDIT_HASH" };
    });
    deploymentAllowanceService.watch.mockImplementation(async () => {
      calls.push("watch");
    });

    const service = new UserWalletSeedMoveService(
      userWalletRepository,
      userWalletSeedMoveRepository,
      fundingWalletRepository,
      fundingWalletRegistry,
      balancesService,
      authzHttpService,
      deploymentHttpService,
      rpcMessageService,
      txManagerService,
      managedSignerService,
      managedUserWalletService,
      deploymentAllowanceService,
      mockConfigService<BillingConfigService>({ TX_SIGNER_REQUEST_TIMEOUT_MS: input.signerTimeoutMs ?? SIGNER_TIMEOUT_MS, DERIVATION_SEED_VERSION: "v3" }),
      mockConfigService<CoreConfigService>({ NETWORK }),
      createLogger
    );

    return {
      service,
      wallet: { id: walletRow.id, address: fromAddress },
      granter,
      toAddress,
      calls,
      currentMove: () => move,
      currentWallet: () => walletRow,
      userWalletRepository,
      userWalletSeedMoveRepository,
      fundingWalletRepository,
      balancesService,
      authzHttpService,
      deploymentHttpService,
      rpcMessageService,
      txManagerService,
      managedSignerService,
      managedUserWalletService,
      deploymentAllowanceService,
      logger
    };
  }
});
