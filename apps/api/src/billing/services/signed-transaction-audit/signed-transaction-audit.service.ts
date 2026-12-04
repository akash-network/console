import { inject, singleton } from "tsyringe";

import { SignedTransactionAuditCursorRepository } from "@src/billing/repositories/signed-transaction-audit-cursor/signed-transaction-audit-cursor.repository";
import { UserWalletRepository } from "@src/billing/repositories/user-wallet/user-wallet.repository";
import { ExternalSignerHttpSdkService } from "@src/billing/services/external-signer-http-sdk/external-signer-http-sdk.service";
import { type CreateLogger, LOGGER_FACTORY } from "@src/core";
import { CoreConfigService } from "@src/core/services/core-config/core-config.service";
import { type SignedChainTransaction, TransactionSignerRepository } from "@src/transaction/repositories/transaction-signer/transaction-signer.repository";

/** Bounds one run, so an audit that fell behind catches up over several runs instead of reading days of the chain at once. */
export const MAX_BLOCKS_PER_AUDIT = 2_000;

/** About two weeks of blocks, kept well inside the 30 days the signer remembers what it signed. */
export const MAX_BLOCKS_BEHIND = 200_000;

const ADDRESSES_PER_LOOKUP = 1_000;

const HASHES_PER_SIGNER_REQUEST = 500;

export type ManagedWalletKind = "funding" | "user";

export type TransactionNotSignedBySigner = { hash: string; height: number; signer: string; wallet: ManagedWalletKind };

export type SignedTransactionAudit = {
  network: string;
  /** `restarted` means nothing was compared and the next run starts from the chain's current height. */
  outcome: "audited" | "restarted" | "nothing_to_audit";
  reason?: "first_run" | "too_far_behind" | "signer_keeps_no_record" | "nothing_indexed" | "up_to_date";
  afterHeight?: number;
  upToHeight?: number;
  managedTransactions: number;
  notSignedBySigner: TransactionNotSignedBySigner[];
};

/** Compares what managed wallets did on chain with what the signer recorded signing, since a key used outside the signer leaves no other trace. */
@singleton()
export class SignedTransactionAuditService {
  readonly #logger: ReturnType<CreateLogger>;

  constructor(
    private readonly transactionSignerRepository: TransactionSignerRepository,
    private readonly cursorRepository: SignedTransactionAuditCursorRepository,
    private readonly userWalletRepository: UserWalletRepository,
    private readonly externalSignerHttpSdkService: ExternalSignerHttpSdkService,
    private readonly coreConfigService: CoreConfigService,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.#logger = createLogger({ context: SignedTransactionAuditService.name });
  }

  async audit(): Promise<SignedTransactionAudit> {
    const network = this.coreConfigService.get("NETWORK");
    const latestHeight = await this.transactionSignerRepository.findLatestIndexedHeight();

    if (latestHeight === undefined) return this.#report({ network, outcome: "nothing_to_audit", reason: "nothing_indexed" });

    const afterHeight = await this.cursorRepository.findHeight(network);

    if (afterHeight === undefined) return await this.#restartAt(latestHeight, { network, reason: "first_run" });
    if (latestHeight - afterHeight > MAX_BLOCKS_BEHIND) return await this.#restartAt(latestHeight, { network, reason: "too_far_behind" });
    if (latestHeight <= afterHeight) return this.#report({ network, outcome: "nothing_to_audit", reason: "up_to_date" });

    const upToHeight = Math.min(latestHeight, afterHeight + MAX_BLOCKS_PER_AUDIT);
    const managed = await this.#keepManaged(await this.transactionSignerRepository.findSignedBetween({ afterHeight, upToHeight }));
    const unrecorded = await this.#findUnrecorded(managed.map(transaction => transaction.hash));

    if (!unrecorded) return await this.#restartAt(latestHeight, { network, reason: "signer_keeps_no_record" });

    const notSignedBySigner = managed.filter(transaction => unrecorded.has(transaction.hash));

    for (const transaction of notSignedBySigner) {
      this.#logger.error({ event: "TRANSACTION_NOT_SIGNED_BY_SIGNER", network, ...transaction });
    }

    await this.cursorRepository.saveHeight(network, upToHeight);

    return this.#report({ network, outcome: "audited", afterHeight, upToHeight, managedTransactions: managed.length, notSignedBySigner });
  }

  /** Nothing before a restart is ever compared, because the signer has no record to compare it with. */
  async #restartAt(height: number, restart: Pick<SignedTransactionAudit, "network" | "reason">): Promise<SignedTransactionAudit> {
    await this.cursorRepository.saveHeight(restart.network, height);

    return this.#report({ ...restart, outcome: "restarted", upToHeight: height });
  }

  #report(audit: Omit<SignedTransactionAudit, "managedTransactions" | "notSignedBySigner"> & Partial<SignedTransactionAudit>): SignedTransactionAudit {
    const report = { managedTransactions: 0, notSignedBySigner: [], ...audit };
    this.#logger.info({ event: "SIGNED_TRANSACTIONS_AUDITED", ...report, notSignedBySigner: report.notSignedBySigner.length });

    return report;
  }

  async #keepManaged(transactions: SignedChainTransaction[]): Promise<TransactionNotSignedBySigner[]> {
    if (transactions.length === 0) return [];

    const fundingWallets = new Set(await this.externalSignerHttpSdkService.getFundingWalletAddresses());
    const otherSigners = [...new Set(transactions.map(transaction => transaction.signer))].filter(signer => !fundingWallets.has(signer));
    const userWallets = new Set<string>();

    for (const addresses of chunksOf(otherSigners, ADDRESSES_PER_LOOKUP)) {
      for (const wallet of await this.userWalletRepository.findByAddresses(addresses)) {
        if (wallet.address) userWallets.add(wallet.address);
      }
    }

    const managedByHash = new Map<string, TransactionNotSignedBySigner>();

    for (const { hash, height, signer } of transactions) {
      const wallet = fundingWallets.has(signer) ? "funding" : userWallets.has(signer) ? "user" : undefined;
      if (wallet) managedByHash.set(hash.toUpperCase(), { hash: hash.toUpperCase(), height, signer, wallet });
    }

    return [...managedByHash.values()];
  }

  async #findUnrecorded(hashes: string[]): Promise<Set<string> | undefined> {
    const unrecorded = new Set<string>();

    for (const chunk of chunksOf(hashes, HASHES_PER_SIGNER_REQUEST)) {
      const answer = await this.externalSignerHttpSdkService.findUnrecordedTransactions(chunk);

      if (!answer) return undefined;

      answer.forEach(hash => unrecorded.add(hash));
    }

    return unrecorded;
  }
}

function chunksOf<T>(items: T[], size: number): T[][] {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, index) => items.slice(index * size, (index + 1) * size));
}
