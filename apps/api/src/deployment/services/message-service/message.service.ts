import { createOtelLogger } from "@akashnetwork/logging/otel";
import { singleton } from "tsyringe";

import { ChainIndexerDelegationService } from "@src/chain-indexer/services/delegation/chain-indexer-delegation.service";
import { ChainIndexerDeploymentMessagesService } from "@src/chain-indexer/services/deployment-messages/chain-indexer-deployment-messages.service";
import { DeploymentRepository } from "@src/deployment/repositories/deployment/deployment.repository";
import { MessageRepository } from "@src/deployment/repositories/message/message.repository";

const logger = createOtelLogger({ context: "MessageService" });

/** On the legacy chain database a chain-indexer outage falls back to the legacy repository instead of a 500; under `CHAIN_DB_SOURCE=chain-indexer` it fails. */
@singleton()
export class MessageService {
  constructor(
    private readonly deploymentRepository: DeploymentRepository,
    private readonly messageRepository: MessageRepository,
    private readonly chainIndexerDelegation: ChainIndexerDelegationService,
    private readonly chainIndexerDeploymentMessages: ChainIndexerDeploymentMessagesService
  ) {}

  async getDeploymentRelatedMessages(owner: string, dseq: string) {
    if (this.chainIndexerDelegation.isEnabled("deploymentMessages")) {
      try {
        return await this.chainIndexerDeploymentMessages.getDeploymentRelatedMessages(owner, dseq);
      } catch (error) {
        logger.error({ event: "CHAIN_INDEXER_DELEGATION_FAILED", endpoint: "deploymentMessages", owner, dseq, error });
        if (this.chainIndexerDelegation.isChainIndexerOnly("deploymentMessages")) throw error;
      }
    }

    const deployment = await this.deploymentRepository.findByOwnerAndDseq(owner, dseq);
    if (!deployment) {
      return null;
    }

    return await this.messageRepository.getDeploymentRelatedMessages(deployment.id);
  }
}
