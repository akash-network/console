"use client";
import { useMutation } from "@tanstack/react-query";

import type { ActivityFilters } from "@/lib/addressActivity/addressActivity";
import { collectActivity, toActivityCsv, toActivityQuery } from "@/lib/addressActivity/addressActivity";
import { formatNumber } from "@/lib/statsFormat/statsFormat";
import { useTokenUnits } from "@/queries";
import { createExplorerApi } from "@/services/explorer-api/explorer-api.service";

const ROWS_PER_REQUEST = 1000;

export function ExportButton({ address, filters }: { address: string; filters: ActivityFilters }) {
  const units = useTokenUnits();
  const {
    mutate: downloadCsv,
    data: result,
    isPending,
    isError
  } = useMutation({
    mutationFn: async () => {
      const api = createExplorerApi();
      const query = toActivityQuery(filters);
      const { changes, isCut } = await collectActivity(
        async before => (await api.listAddressBalanceHistory({ address, ...query, before, limit: ROWS_PER_REQUEST })).data
      );
      saveFile(`${address}-activity.csv`, toActivityCsv(changes, units));
      return { count: changes.length, isCut };
    }
  });

  return (
    <div className="flex flex-wrap items-center gap-3">
      <span role="status" className="text-xs text-muted-foreground">
        {isError && "The download failed. Please try again."}
        {result && !result.isCut && `The file holds every row that matches: ${formatNumber(result.count)}.`}
        {result?.isCut && `The file stops at ${formatNumber(result.count)} rows. Narrow the dates to get the rest.`}
      </span>
      <button
        type="button"
        disabled={isPending}
        onClick={() => downloadCsv()}
        className="rounded-md border px-3 py-2 text-xs font-medium hover:border-border-strong hover:bg-nested disabled:opacity-60"
      >
        {isPending ? "Preparing…" : "Download CSV"}
      </button>
    </div>
  );
}

function saveFile(name: string, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type: "text/csv" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}
