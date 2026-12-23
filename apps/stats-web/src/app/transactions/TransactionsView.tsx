"use client";
import { ExplorerTransactions } from "./ExplorerTransactions";
import { TransactionsTable } from "./TransactionsTable";

import { useFlag } from "@/hooks/useFlag";

export function TransactionsView() {
  if (useFlag("block_explorer")) return <ExplorerTransactions />;

  return (
    <div className="mx-auto max-w-[1100px] pt-7">
      <TransactionsTable />
    </div>
  );
}
