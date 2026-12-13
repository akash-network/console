import { redactQueryError } from "@akashnetwork/logging";
import { DiscoveryService } from "@golevelup/nestjs-discovery";
import { Injectable } from "@nestjs/common";
import { validate, ZodDto } from "nestjs-zod";
import type { Job } from "pg-boss";
import { Err, Result } from "ts-results";
import type { z } from "zod";

import { LoggerService } from "@src/common/services/logger/logger.service";
import { PG_BOSS_HANDLER } from "../../decorators/handler.decorator";
import { BrokerService, type QueueRetryOptions } from "../broker/broker.service";

export interface HandlerConfig<T> {
  key: string;
  dto: ZodDto<z.ZodType<T>>;
  retry?: QueueRetryOptions;
  handler: (message: Job<T>["data"]) => Promise<void | Result<unknown, unknown>>;
}

@Injectable()
export class PgBossHandlerService {
  static isInitialized = false;

  constructor(
    private readonly discoveryService: DiscoveryService,
    private readonly broker: BrokerService,
    private readonly loggerService: LoggerService
  ) {
    this.loggerService.setContext(PgBossHandlerService.name);
  }

  async startAllHandlers(): Promise<void> {
    if (PgBossHandlerService.isInitialized) {
      return;
    }
    PgBossHandlerService.isInitialized = true;

    const methods = await this.discoveryService.providerMethodsWithMetaAtKey<HandlerConfig<unknown>>(PG_BOSS_HANDLER);

    const handleAll = methods.map(async ({ meta, discoveredMethod }) => {
      await this.handle({
        ...meta,
        handler: discoveredMethod.handler.bind(discoveredMethod.parentClass.instance)
      });
    });

    await Promise.all(handleAll);
  }

  private async handle<T>(config: HandlerConfig<T>) {
    await this.broker.subscribe(config.key, { prefetchCount: 10, ...(config.retry && { retry: config.retry }) }, async job => {
      try {
        const msg = validate(job.data, config.dto);
        const result = await config.handler(msg);

        if (result instanceof Err) {
          result.unwrap();
        }

        this.loggerService.log({
          event: "MESSAGE_WORKER_SUCCESS",
          key: config.key
        });
      } catch (error) {
        const redactedError = redactQueryError(error);
        this.loggerService.error({
          event: "MESSAGE_WORKER_FAILURE",
          key: config.key,
          jobId: job.id,
          error: redactedError
        });
        throw redactedError;
      }
    });
  }
}
