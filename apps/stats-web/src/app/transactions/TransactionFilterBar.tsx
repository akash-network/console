import { useRouter } from "next/navigation";

import { DayRangeFilter } from "@/components/stats/DayRangeFilter";
import { FilterSelect } from "@/components/stats/FilterSelect";
import { SegmentedTabs } from "@/components/stats/Toggles";
import { toMessageOptions } from "@/lib/messageTypes/messageTypes";
import type { TransactionFilters, TransactionResult } from "@/lib/transactionFilters/transactionFilters";
import { UrlService } from "@/lib/urlUtils";
import { useMessageTypes } from "@/queries";

/** Keeps the filters in the address of the page, so that a link carries them; a changed filter starts again at the latest transactions. */
export function TransactionFilterBar({ filters }: { filters: TransactionFilters }) {
  const router = useRouter();
  const { data: messageTypes = [] } = useMessageTypes();
  const applyFilter = (change: TransactionFilters) => router.push(UrlService.transactions({ ...filters, ...change, before: undefined }), { scroll: false });

  return (
    <div role="search" aria-label="Filter transactions" className="flex flex-wrap items-center gap-2.5">
      <SegmentedTabs<TransactionResult | "all">
        label="Result"
        options={[
          { value: "all", label: "All" },
          { value: "success", label: "Success" },
          { value: "failed", label: "Failed" }
        ]}
        value={filters.result ?? "all"}
        onChange={result => applyFilter({ result: result === "all" ? undefined : result })}
      />
      <FilterSelect
        label="Type of transaction"
        options={[{ value: "", label: "All types" }, ...toMessageOptions(messageTypes, filters.type)]}
        value={filters.type ?? ""}
        onChange={type => applyFilter({ type: type || undefined })}
      />
      <DayRangeFilter firstDay={filters.firstDay} lastDay={filters.lastDay} onChange={applyFilter} />
    </div>
  );
}
