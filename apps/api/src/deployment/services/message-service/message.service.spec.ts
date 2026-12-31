import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { ChainIndexerDelegationService } from "@src/chain-indexer/services/delegation/chain-indexer-delegation.service";
import type { ChainIndexerDeploymentMessagesService } from "@src/chain-indexer/services/deployment-messages/chain-indexer-deployment-messages.service";
import type { DeploymentRepository } from "@src/deployment/repositories/deployment/deployment.repository";
import type { MessageRepository } from "@src/deployment/repositories/message/message.repository";
import { MessageService } from "./message.service";

type FoundDeployment = NonNullable<Awaited<ReturnType<DeploymentRepository["findByOwnerAndDseq"]>>>;

const LEGACY_MESSAGES = [{ txHash: "AB12", date: new Date("2026-09-25T21:44:19.314Z"), type: "/akash.deployment.v1beta4.MsgCreateDeployment" }];
const DELEGATED_MESSAGES = [{ txHash: "CD34", date: new Date("2026-09-25T21:50:00.000Z"), type: "/akash.deployment.v1beta4.MsgCloseDeployment" }];

describe(MessageService.name, () => {
  it("reads the legacy database while deployment messages are not delegated", async () => {
    const { service, deploymentRepository, messageRepository, chainIndexerDeploymentMessages } = setup({ delegated: false });

    expect(await service.getDeploymentRelatedMessages("akash1owner", "42")).toBe(LEGACY_MESSAGES);
    expect(deploymentRepository.findByOwnerAndDseq).toHaveBeenCalledWith("akash1owner", "42");
    expect(messageRepository.getDeploymentRelatedMessages).toHaveBeenCalledWith("deployment-id");
    expect(chainIndexerDeploymentMessages.getDeploymentRelatedMessages).not.toHaveBeenCalled();
  });

  it("returns null for a deployment the legacy database does not have", async () => {
    const { service, messageRepository } = setup({ delegated: false, deploymentExists: false });

    expect(await service.getDeploymentRelatedMessages("akash1owner", "42")).toBeNull();
    expect(messageRepository.getDeploymentRelatedMessages).not.toHaveBeenCalled();
  });

  it("serves from chain-indexer once deployment messages are delegated, including a deployment it does not have", async () => {
    const { service, deploymentRepository, chainIndexerDelegation, chainIndexerDeploymentMessages } = setup({ delegated: true });
    chainIndexerDeploymentMessages.getDeploymentRelatedMessages.mockImplementation(async (_owner, dseq) => (dseq === "42" ? DELEGATED_MESSAGES : null));

    expect(await service.getDeploymentRelatedMessages("akash1owner", "42")).toBe(DELEGATED_MESSAGES);
    expect(await service.getDeploymentRelatedMessages("akash1owner", "43")).toBeNull();
    expect(chainIndexerDelegation.isEnabled).toHaveBeenCalledWith("deploymentMessages");
    expect(chainIndexerDeploymentMessages.getDeploymentRelatedMessages).toHaveBeenCalledWith("akash1owner", "42");
    expect(deploymentRepository.findByOwnerAndDseq).not.toHaveBeenCalled();
  });

  it("falls back to the legacy database when chain-indexer fails", async () => {
    const { service, messageRepository } = setup({ delegated: true, chainIndexerFails: true });

    expect(await service.getDeploymentRelatedMessages("akash1owner", "42")).toBe(LEGACY_MESSAGES);
    expect(messageRepository.getDeploymentRelatedMessages).toHaveBeenCalledWith("deployment-id");
  });

  it("passes chain-indexer's failure on when the chain database has no legacy table to fall back on", async () => {
    const { service, messageRepository, deploymentRepository } = setup({ delegated: true, chainIndexerFails: true, chainIndexerOnly: true });

    await expect(service.getDeploymentRelatedMessages("akash1owner", "42")).rejects.toThrow("chain-indexer is down");
    expect(deploymentRepository.findByOwnerAndDseq).not.toHaveBeenCalled();
    expect(messageRepository.getDeploymentRelatedMessages).not.toHaveBeenCalled();
  });

  function setup(input: { delegated: boolean; deploymentExists?: boolean; chainIndexerFails?: boolean; chainIndexerOnly?: boolean }) {
    const deploymentRepository = mock<DeploymentRepository>();
    deploymentRepository.findByOwnerAndDseq.mockResolvedValue(input.deploymentExists === false ? null : mock<FoundDeployment>({ id: "deployment-id" }));
    const messageRepository = mock<MessageRepository>();
    messageRepository.getDeploymentRelatedMessages.mockResolvedValue(LEGACY_MESSAGES);

    const chainIndexerDelegation = mock<ChainIndexerDelegationService>();
    chainIndexerDelegation.isEnabled.mockReturnValue(input.delegated);
    chainIndexerDelegation.isChainIndexerOnly.calledWith("deploymentMessages").mockReturnValue(input.chainIndexerOnly ?? false);
    const chainIndexerDeploymentMessages = mock<ChainIndexerDeploymentMessagesService>();
    if (input.chainIndexerFails) {
      chainIndexerDeploymentMessages.getDeploymentRelatedMessages.mockRejectedValue(new Error("chain-indexer is down"));
    } else {
      chainIndexerDeploymentMessages.getDeploymentRelatedMessages.mockResolvedValue(DELEGATED_MESSAGES);
    }

    const service = new MessageService(deploymentRepository, messageRepository, chainIndexerDelegation, chainIndexerDeploymentMessages);
    return { service, deploymentRepository, messageRepository, chainIndexerDelegation, chainIndexerDeploymentMessages };
  }
});
