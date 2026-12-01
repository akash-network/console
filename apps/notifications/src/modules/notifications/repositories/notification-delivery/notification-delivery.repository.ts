import { InjectDrizzle } from "@knaadh/nestjs-drizzle-pg";
import { Injectable } from "@nestjs/common";
import { and, eq, isNotNull, isNull, lt, or } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";

import { DRIZZLE_PROVIDER_TOKEN } from "@src/infrastructure/db/config/db.config";
import * as schema from "../../model-schemas";

const { NotificationDelivery } = schema;

export type NotificationDeliveryKey = Pick<typeof NotificationDelivery.$inferSelect, "notificationChannelId" | "notificationId">;

export type NotificationDeliveryClaim = NotificationDeliveryKey & { claimedAt: Date };

export type ClaimableBefore = {
  /** A delivery claimed before this no longer stands, whether or not it was sent. */
  expiredBefore: Date;
  /** An unsent delivery claimed before this was abandoned by whoever claimed it. */
  abandonedBefore: Date;
};

@Injectable()
export class NotificationDeliveryRepository {
  constructor(@InjectDrizzle(DRIZZLE_PROVIDER_TOKEN) private readonly db: NodePgDatabase<typeof schema>) {}

  /** A single statement, so of two attempts racing for one delivery only one can come out holding it. */
  async claim(
    { notificationChannelId, notificationId, claimedAt }: NotificationDeliveryClaim,
    { expiredBefore, abandonedBefore }: ClaimableBefore
  ): Promise<boolean> {
    const claimed = await this.db
      .insert(NotificationDelivery)
      .values({ notificationChannelId, notificationId, claimedAt })
      .onConflictDoUpdate({
        target: [NotificationDelivery.notificationChannelId, NotificationDelivery.notificationId],
        set: { claimedAt, sentAt: null },
        setWhere: or(
          lt(NotificationDelivery.claimedAt, expiredBefore),
          and(isNull(NotificationDelivery.sentAt), lt(NotificationDelivery.claimedAt, abandonedBefore))
        )
      })
      .returning({ notificationId: NotificationDelivery.notificationId });

    return claimed.length > 0;
  }

  async isSent(key: NotificationDeliveryKey): Promise<boolean> {
    const [sent] = await this.db
      .select({ notificationId: NotificationDelivery.notificationId })
      .from(NotificationDelivery)
      .where(and(this.#matching(key), isNotNull(NotificationDelivery.sentAt)))
      .limit(1);

    return !!sent;
  }

  async markSent(claim: NotificationDeliveryClaim, sentAt: Date): Promise<void> {
    await this.db.update(NotificationDelivery).set({ sentAt }).where(this.#heldBy(claim));
  }

  async release(claim: NotificationDeliveryClaim): Promise<void> {
    await this.db.delete(NotificationDelivery).where(this.#heldBy(claim));
  }

  async deleteClaimedBefore(cutoff: Date): Promise<void> {
    await this.db.delete(NotificationDelivery).where(lt(NotificationDelivery.claimedAt, cutoff));
  }

  /** Matches on the claim's own time, so an attempt whose claim was taken over cannot settle or release the newer one. */
  #heldBy({ claimedAt, ...key }: NotificationDeliveryClaim) {
    return and(this.#matching(key), eq(NotificationDelivery.claimedAt, claimedAt));
  }

  #matching({ notificationChannelId, notificationId }: NotificationDeliveryKey) {
    return and(eq(NotificationDelivery.notificationChannelId, notificationChannelId), eq(NotificationDelivery.notificationId, notificationId));
  }
}
