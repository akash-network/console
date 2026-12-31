import { describeFailure } from "@/lib/messageSummary/messageSummary";
import type { ExplorerTransactionDetail } from "@/services/explorer-api/explorer-api.service";

export function TransactionFailure({ transaction: { code, codespace, error } }: { transaction: ExplorerTransactionDetail }) {
  return (
    <div role="note" aria-label="Why it failed" className="flex flex-col gap-1.5 rounded-lg border border-akash/40 bg-card px-5 py-4 text-sm sm:px-6">
      <p className="font-medium text-akash">This transaction failed, so none of its messages took effect.</p>
      <p className="break-words">{describeFailure(error) ?? "The chain gave no reason."}</p>
      <p className="font-mono text-xs text-faint">
        Error code {code}
        {codespace && `, from ${codespace}`}
      </p>
    </div>
  );
}
