"use client";
import { TransactionEventsPanel } from "./TransactionEventsPanel";
import { TransactionFactsPanel } from "./TransactionFactsPanel";
import { TransactionFailure } from "./TransactionFailure";
import { TransactionMessagesPanel } from "./TransactionMessagesPanel";

import { Eyebrow, LoadError } from "@/components/stats/Panel";
import { formatHash } from "@/lib/statsFormat/statsFormat";
import { useExplorerTransaction } from "@/queries";

export function ExplorerTransactionView({ hash }: { hash: string }) {
  const { data: transaction, isError, refetch } = useExplorerTransaction(hash);

  return (
    <div className="flex flex-col gap-4 pt-7">
      <header className="flex flex-col gap-3">
        <Eyebrow>Transaction</Eyebrow>
        <h1 className="text-2xl font-semibold leading-tight tracking-[-0.025em]">Transaction {formatHash(hash.toUpperCase())}</h1>
      </header>

      {transaction === undefined && isError && <LoadError subject="this transaction" onRetry={() => refetch()} />}
      {transaction === undefined && !isError && <div aria-busy aria-label="Loading the transaction" className="h-80 animate-pulse rounded-lg bg-nested" />}
      {transaction === null && (
        <p className="py-8 text-center text-sm text-muted-foreground">
          This transaction is not indexed. If it was just sent, it shows up here by itself after a few seconds.
        </p>
      )}
      {transaction && (
        <>
          {transaction.code !== 0 && <TransactionFailure transaction={transaction} />}
          <TransactionMessagesPanel transaction={transaction} />
          <TransactionFactsPanel transaction={transaction} />
          <TransactionEventsPanel events={transaction.events} />
        </>
      )}
    </div>
  );
}
