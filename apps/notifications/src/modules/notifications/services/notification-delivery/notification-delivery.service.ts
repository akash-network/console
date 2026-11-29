import { Injectable } from "@nestjs/common";
import { subHours, subSeconds } from "date-fns";

import { LoggerService } from "@src/common/services/logger/logger.service";
import { type NotificationDeliveryClaim, NotificationDeliveryRepository } from "../../repositories/notification-delivery/notification-delivery.repository";

/** Must outlast every retry of one email, the queue's 90 minutes included, and stay under the gap between two emails that reuse a notification id. */
const DELIVERY_DEDUPE_HOURS = 24;

/** Must outlast SendGrid's slowest answer to a single delivery, so a claim is only taken over once its holder is gone. */
const ABANDONED_CLAIM_SECONDS = 120;

export type NotificationDeliveryOutcome = "delivered" | "already_delivered" | "in_flight";

@Injectable()
export class NotificationDeliveryService {
  constructor(
    private readonly notificationDeliveryRepository: NotificationDeliveryRepository,
    private readonly loggerService: LoggerService
  ) {
    this.loggerService.setContext(NotificationDeliveryService.name);
  }

  /** Delivers a notification that carries an id once per channel; one without an id has nothing to be recognised by and is always delivered. */
  async deliverOnce(
    { notificationChannelId, notificationId }: { notificationChannelId: string; notificationId?: string },
    deliver: () => Promise<void>
  ): Promise<NotificationDeliveryOutcome> {
    if (!notificationId) {
      await deliver();
      return "delivered";
    }

    await this.notificationDeliveryRepository.deleteClaimedBefore(subHours(new Date(), DELIVERY_DEDUPE_HOURS));
    const claim = { notificationChannelId, notificationId, claimedAt: new Date() };
    const isClaimed = await this.notificationDeliveryRepository.claim(claim, {
      expiredBefore: subHours(claim.claimedAt, DELIVERY_DEDUPE_HOURS),
      abandonedBefore: subSeconds(claim.claimedAt, ABANDONED_CLAIM_SECONDS)
    });

    if (!isClaimed) {
      return (await this.notificationDeliveryRepository.isSent(claim)) ? "already_delivered" : "in_flight";
    }

    await this.#deliverOrRelease(claim, deliver);
    await this.#markSent(claim);

    return "delivered";
  }

  async #deliverOrRelease(claim: NotificationDeliveryClaim, deliver: () => Promise<void>): Promise<void> {
    try {
      await deliver();
    } catch (error) {
      await this.#release(claim);
      throw error;
    }
  }

  /** Best-effort, because failing the job after the email went out would have its retry send the email again. */
  async #markSent(claim: NotificationDeliveryClaim): Promise<void> {
    try {
      await this.notificationDeliveryRepository.markSent(claim, new Date());
    } catch (error) {
      this.loggerService.warn({
        event: "NOTIFICATION_DELIVERY_MARK_SENT_FAILED",
        notificationChannelId: claim.notificationChannelId,
        notificationId: claim.notificationId,
        error
      });
    }
  }

  /** Best-effort, because the delivery's own failure is what the caller must see; a claim left behind is taken over once abandoned. */
  async #release(claim: NotificationDeliveryClaim): Promise<void> {
    try {
      await this.notificationDeliveryRepository.release(claim);
    } catch (error) {
      this.loggerService.warn({
        event: "NOTIFICATION_DELIVERY_RELEASE_FAILED",
        notificationChannelId: claim.notificationChannelId,
        notificationId: claim.notificationId,
        error
      });
    }
  }
}
