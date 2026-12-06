import { sql } from "drizzle-orm";
import { bigint, integer, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid, varchar } from "drizzle-orm/pg-core";

import { MAX_SEED_VERSION_LENGTH } from "@src/billing/lib/seed-version/seed-version";

/** `revoking` until the grants of the address being left are known to be gone, `revoked` until the wallet is on its new address and the credit is sent, `crediting` while a credit may already be on chain, `failed` when a person has to finish the move. */
export const userWalletSeedMoveStatusEnum = pgEnum("user_wallet_seed_move_status", ["revoking", "revoked", "crediting", "completed", "failed"]);

export type UserWalletSeedMoveStatus = (typeof userWalletSeedMoveStatusEnum.enumValues)[number];

/** One row per address a user wallet left for one made from another seed, written before anything is revoked so the balance being moved survives a crash. */
export const UserWalletSeedMoves = pgTable(
  "user_wallet_seed_moves",
  {
    id: uuid("id")
      .primaryKey()
      .notNull()
      .default(sql`uuid_generate_v4()`),
    userWalletId: integer("user_wallet_id").notNull(),
    network: varchar("network", { length: 32 }).notNull(),
    /** The funding wallet whose grants are taken off the old address and given to the new one. */
    granterAddress: varchar("granter_address", { length: 128 }).notNull(),
    fromAddress: varchar("from_address", { length: 128 }).notNull(),
    fromSeedVersion: varchar("from_seed_version", { length: MAX_SEED_VERSION_LENGTH }).notNull(),
    toAddress: varchar("to_address", { length: 128 }).notNull(),
    toSeedVersion: varchar("to_seed_version", { length: MAX_SEED_VERSION_LENGTH }).notNull(),
    status: userWalletSeedMoveStatusEnum("status").notNull(),
    /** The deployment allowance read on the old address, in the grant's smallest unit. */
    readLimit: bigint("read_limit", { mode: "number" }).notNull(),
    /** What lands on the old address's grant after this height and before its revoke is what the read missed. */
    readHeight: bigint("read_height", { mode: "number" }).notNull(),
    /** The fee allowance left on the old address, in uakt, granted again as it was so a trial keeps the expiry it had. */
    feeLimit: bigint("fee_limit", { mode: "number" }).notNull(),
    feeExpiresAt: timestamp("fee_expires_at", { withTimezone: true }),
    revokeSentAt: timestamp("revoke_sent_at", { withTimezone: true }),
    revokeTxHash: varchar("revoke_tx_hash", { length: 64 }),
    failure: text("failure"),
    claimedUntil: timestamp("claimed_until", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull()
  },
  table => ({
    oneMovePerAddressLeft: uniqueIndex("user_wallet_seed_moves_user_wallet_from_address_unique").on(table.userWalletId, table.network, table.fromAddress)
  })
);
