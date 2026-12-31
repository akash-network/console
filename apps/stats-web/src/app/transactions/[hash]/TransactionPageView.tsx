"use client";
import { ConsoleApiTransaction } from "./ConsoleApiTransaction";
import { ExplorerTransactionView } from "./ExplorerTransactionView";

import { useFlag } from "@/hooks/useFlag";
import type { TransactionDetail } from "@/types";

export function TransactionPageView({ hash, transaction }: { hash: string; transaction: TransactionDetail | null }) {
  return useFlag("block_explorer") ? <ExplorerTransactionView hash={hash} /> : <ConsoleApiTransaction transaction={transaction} />;
}
