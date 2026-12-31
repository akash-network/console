import { SectionNav } from "@/components/SectionNav";
import { UrlService } from "@/lib/urlUtils";

export function TransactionsHeader({ current }: { current: "list" | "trends" }) {
  return (
    <>
      <h1 className="text-2xl font-semibold leading-tight tracking-[-0.025em]">Transactions</h1>
      <SectionNav
        label="Transactions"
        current={current}
        sections={[
          { section: "list", label: "All transactions", href: UrlService.transactions() },
          { section: "trends", label: "Trends", href: UrlService.transactionTrends() }
        ]}
      />
    </>
  );
}
