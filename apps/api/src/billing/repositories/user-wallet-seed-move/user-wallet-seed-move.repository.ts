import { and, desc, eq, isNull, lt, ne, or, sql } from "drizzle-orm";
import { singleton } from "tsyringe";

import { type ApiPgDatabase, type ApiPgTables, InjectPg, InjectPgTable } from "@src/core/providers";
import { TxService } from "@src/core/services";

type UserWalletSeedMovesTable = ApiPgTables["UserWalletSeedMoves"];

export type UserWalletSeedMoveOutput = UserWalletSeedMovesTable["$inferSelect"];

export type UserWalletSeedMoveStatus = UserWalletSeedMoveOutput["status"];

export type ClaimedUserWalletSeedMove = UserWalletSeedMoveOutput & { claimedUntil: Date };

export type UserWalletSeedMoveInput = Pick<
  UserWalletSeedMovesTable["$inferInsert"],
  | "userWalletId"
  | "network"
  | "granterAddress"
  | "fromAddress"
  | "fromSeedVersion"
  | "toAddress"
  | "toSeedVersion"
  | "status"
  | "readLimit"
  | "readHeight"
  | "feeLimit"
  | "feeExpiresAt"
>;

export type UserWalletSeedMoveSource = Pick<UserWalletSeedMoveOutput, "userWalletId" | "network" | "fromAddress">;

export type UserWalletOnAddress = { id: UserWalletSeedMoveOutput["userWalletId"]; address: string };

export type UserWalletSeedMovePatch = Partial<Pick<UserWalletSeedMoveOutput, "status" | "revokeSentAt" | "revokeTxHash" | "failure">>;

@singleton()
export class UserWalletSeedMoveRepository {
  constructor(
    @InjectPg() private readonly pg: ApiPgDatabase,
    @InjectPgTable("UserWalletSeedMoves") private readonly table: UserWalletSeedMovesTable,
    private readonly txManager: TxService
  ) {}

  get #cursor() {
    return this.txManager.getPgTx() || this.pg;
  }

  /** The newest move of this user wallet that is not completed, a failed one included: its balance is not settled, so no other move may read that wallet until a person has looked. */
  async findUnsettledOf(userWalletId: number, network: string): Promise<UserWalletSeedMoveOutput | undefined> {
    const [move] = await this.#cursor
      .select()
      .from(this.table)
      .where(and(eq(this.table.userWalletId, userWalletId), eq(this.table.network, network), ne(this.table.status, "completed")))
      .orderBy(desc(this.table.createdAt))
      .limit(1);

    return move;
  }

  /** The addresses this user wallet had before, newest first: what it deployed and spent before each move is still recorded on them. */
  async findAddressesLeftBy(wallet: UserWalletOnAddress): Promise<string[]> {
    const moves = await this.#cursor
      .select({ address: this.table.fromAddress })
      .from(this.table)
      .where(and(eq(this.table.userWalletId, wallet.id), ne(this.table.fromAddress, wallet.address)))
      .orderBy(desc(this.table.createdAt));

    return [...new Set(moves.map(({ address }) => address))];
  }

  /** Returns the move that already exists for this user wallet and the address it leaves rather than a second one, since its saved read is the balance being moved. */
  async createUnlessStarted(input: UserWalletSeedMoveInput): Promise<UserWalletSeedMoveOutput> {
    const [created] = await this.#cursor.insert(this.table).values(input).onConflictDoNothing().returning();

    return created ?? (await this.#findBySource(input))!;
  }

  async #findBySource({ userWalletId, network, fromAddress }: UserWalletSeedMoveSource): Promise<UserWalletSeedMoveOutput | undefined> {
    const [move] = await this.#cursor
      .select()
      .from(this.table)
      .where(and(eq(this.table.userWalletId, userWalletId), eq(this.table.network, network), eq(this.table.fromAddress, fromAddress)));

    return move;
  }

  /** Changes a move only while it is still in the state the caller last saw, so two runs can never both take the same step. */
  async updateFrom(
    id: UserWalletSeedMoveOutput["id"],
    status: UserWalletSeedMoveStatus,
    patch: UserWalletSeedMovePatch
  ): Promise<UserWalletSeedMoveOutput | undefined> {
    const [move] = await this.#cursor
      .update(this.table)
      .set({ ...patch, updatedAt: sql`now()` })
      .where(and(eq(this.table.id, id), eq(this.table.status, status)))
      .returning();

    return move;
  }

  /** Gives a move to one run at a time; the claim lapses on its own, so a run that died holding it delays the next one instead of blocking it. Its end is kept to the millisecond, since that value is what a release is matched on. */
  async claim(id: UserWalletSeedMoveOutput["id"], seconds: number): Promise<ClaimedUserWalletSeedMove | undefined> {
    const [move] = await this.#cursor
      .update(this.table)
      .set({ claimedUntil: sql`date_trunc('milliseconds', now()) + make_interval(secs => ${seconds})` })
      .where(and(eq(this.table.id, id), or(isNull(this.table.claimedUntil), lt(this.table.claimedUntil, sql`now()`))))
      .returning();

    return move?.claimedUntil ? { ...move, claimedUntil: move.claimedUntil } : undefined;
  }

  /** Ends only the claim it is given, so a run that outlived its own claim cannot free the one another run took since. */
  async release(id: UserWalletSeedMoveOutput["id"], claimedUntil: Date): Promise<void> {
    await this.#cursor
      .update(this.table)
      .set({ claimedUntil: null })
      .where(and(eq(this.table.id, id), eq(this.table.claimedUntil, claimedUntil)));
  }
}
