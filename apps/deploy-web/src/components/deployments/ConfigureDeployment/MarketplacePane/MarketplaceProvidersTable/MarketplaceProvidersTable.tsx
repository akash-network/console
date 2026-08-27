import type { FC, MouseEvent } from "react";
import { useMemo, useState } from "react";
import { AuditorSelectionMode, CapabilityFlag, VerificationTier } from "@akashnetwork/chain-sdk/private-types/akash.v1";
import { Badge, Button, Skeleton, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@akashnetwork/ui/components";
import { cn } from "@akashnetwork/ui/utils";
import type { Column, Row, SortingState } from "@tanstack/react-table";
import { createColumnHelper, flexRender, getCoreRowModel, getSortedRowModel, useReactTable } from "@tanstack/react-table";
import { ArrowDown, ArrowUp, CheckIcon, ChevronsUpDown } from "lucide-react";

import { CostRate } from "@src/components/shared/CostRate";
import type { OfferedGpu, PlacementOffer } from "@src/queries/usePlacementOffers";
import type { GpuVendor } from "@src/types/gpu";
import type { ProviderVerificationExclusion, ProviderVerificationFailure } from "@src/queries/useScreenedProviders";
import { providerDisplayName } from "@src/utils/providerUtils";
import type { ProviderUptime } from "./ProviderUptimeCell/deriveProviderUptime";
import { useProvidersUptime } from "./ProviderUptimeCell/deriveProviderUptime";
import { ProviderUptimeCell } from "./ProviderUptimeCell/ProviderUptimeCell";
import { MarketplaceProviderCell } from "./MarketplaceProviderCell";

const columnHelper = createColumnHelper<PlacementOffer>();

const EMPTY_CELL = "—";

/** Fallback uptime for a provider missing from the derived map; treated as fully healthy. */
const HEALTHY_UPTIME: ProviderUptime = { percent: 1, buckets: [] };

/**
 * Fixed column widths (percent of table width) keyed by column id, applied under `table-fixed` so layout is
 * content-independent and the loading skeleton lines up exactly with the live table — nothing shifts when
 * providers arrive. Provider (`hostUri`) is intentionally absent: it absorbs whatever width is left over.
 */
const COLUMN_WIDTH_CLASS: Record<string, string | undefined> = {
  location: "w-[20%]",
  uptime: "w-[22%]",
  cost: "w-[16%]",
  status: "w-[18%]"
};

/** Clicks on these keep their own meaning (open a link, press a button, read a tooltip) instead of selecting the row. */
const ROW_CLICK_IGNORED = "a,button,[data-row-click-ignore]";

/** Region, Uptime and status give up width to the GPU column so Provider keeps its share. */
const COLUMN_WIDTH_CLASS_WITH_GPU: Record<string, string | undefined> = {
  location: "w-[15%]",
  uptime: "w-[16%]",
  gpu: "w-[15%]",
  cost: "w-[16%]",
  status: "w-[14%]"
};

interface Props {
  providers: PlacementOffer[];
  /** Marks the listed candidates as still waiting for their bids. */
  isBusy?: boolean;
  exclusions?: ProviderVerificationExclusion[];
  verificationEnabled?: boolean;
  verificationRequired?: boolean;
  isLoading?: boolean;
  isSearchActive?: boolean;
  onClearSearch?: () => void;
  selectedBidId?: string;
  /** Bids Console recommends, marked beside their provider whichever bid ends up selected. */
  recommendedBidIds?: string[];
  /** The provider of the reservation this deployment is for, marked wherever it bids. */
  reservedProviderAddress?: string;
  onSelect?: (bidId: string) => void;
  /** False disables every Select button — bids are only selectable while quoting, not while the deployment is being created, closed (cancelled), or deployed. */
  isSelectable?: boolean;
  /** Total GPUs the spec requests. Above zero, the cost column headlines an hourly rate (GPU specs); at zero it shows a monthly rate, so inexpensive CPU-only deployments don't round to `$0.00/hr`. Also drives the per-hour-per-GPU tooltip line. */
  gpuCount?: number;
  /** Whether provider names link to their detail pages. */
  showProviderLink: boolean;
  /** GPU catalog supplying display names for offered models; the raw model name is shown upper-cased until it loads. */
  gpuVendors?: GpuVendor[];
  /** Replaces the generic no-provider text when the spec asks for something specific enough to name, e.g. a CPU architecture. */
  emptyMessage?: string;
  /** Clicking a selectable row selects it, or picks it again once selected; the select button stays in the row for keyboard and assistive technology, visually hidden. */
  selectOnRowClick?: boolean;
}

export const MarketplaceProvidersTable: FC<Props> = ({
  providers,
  isBusy = false,
  exclusions = [],
  verificationEnabled = false,
  verificationRequired = false,
  isLoading,
  isSearchActive,
  onClearSearch,
  selectedBidId,
  recommendedBidIds,
  reservedProviderAddress,
  onSelect,
  isSelectable = true,
  gpuCount = 0,
  showProviderLink,
  emptyMessage,
  gpuVendors,
  selectOnRowClick = false
}) => {
  const [sorting, setSorting] = useState<SortingState>([]);

  const uptimeByOwner = useProvidersUptime(providers);
  /** The status column and the "didn't bid" split appear once real bid outcomes exist; before that the marketplace lists screened candidates as `searching`. */
  const isMerged = providers.some(provider => provider.offerState !== "searching");
  /** Cost only makes sense once bids arrive: a submitted bid is priced and a closed/expired one keeps its last price, but a screened-only candidate has none. */
  const showCost = providers.some(provider => !!provider.price);
  const showGpu = providers.some(provider => !!provider.gpus?.length);
  const columnWidthClass = showGpu ? COLUMN_WIDTH_CLASS_WITH_GPU : COLUMN_WIDTH_CLASS;
  const columns = useMemo(
    () =>
      buildColumns(uptimeByOwner, {
        selectedBidId,
        recommendedBidIds,
        reservedProviderAddress,
        onSelect,
        isSelectable,
        showCost,
        showGpu,
        showStatus: isMerged,
        gpuCount,
        showProviderLink,
        gpuVendors,
        verificationEnabled,
        selectOnRowClick
      }),
    [
      uptimeByOwner,
      selectedBidId,
      recommendedBidIds,
      reservedProviderAddress,
      onSelect,
      isSelectable,
      showCost,
      showGpu,
      isMerged,
      gpuCount,
      showProviderLink,
      gpuVendors,
      verificationEnabled,
      selectOnRowClick
    ]
  );

  const table = useReactTable({
    data: providers,
    columns,
    state: { sorting },
    onSortingChange: setSorting,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel()
  });

  if (isLoading) {
    return <ProvidersTableSkeleton />;
  }

  if (providers.length === 0) {
    if (isSearchActive) {
      return (
        <div className="flex flex-col items-start gap-2 p-4">
          <p className="text-sm text-muted-foreground">No providers match your search.</p>
          {onClearSearch && (
            <Button variant="outline" size="sm" onClick={onClearSearch}>
              Clear search
            </Button>
          )}
        </div>
      );
    }
    if (verificationRequired && exclusions.length > 0) {
      return (
        <div className="space-y-3">
          <div role="status" className="space-y-1 p-4">
            <p className="text-sm font-medium">No providers currently meet this verification policy.</p>
            <p className="text-sm text-muted-foreground">Review the exclusions below or relax the placement requirements.</p>
          </div>
          <VerificationExclusions exclusions={exclusions} />
        </div>
      );
    }
    if (verificationRequired) {
      return (
        <div role="status" className="space-y-1 p-4">
          <p className="text-sm font-medium">No providers currently meet this verification policy.</p>
          <p className="text-sm text-muted-foreground">Try a lower tier, fewer required capabilities, or different resource requirements.</p>
        </div>
      );
    }
    return <p className="p-4 text-sm text-muted-foreground">{emptyMessage ?? "No providers found."}</p>;
  }

  const sortedRows = table.getRowModel().rows;
  /**
   * Sorting applies across the whole table, but screened providers that never bid are pinned into a group at
   * the bottom: partitioning the already-sorted rows keeps the active column sort inside each group. Bidders
   * and closed/expired bids stay together up top (they did bid); only never-bid providers drop below.
   */
  const biddableRows = sortedRows.filter(row => !isPinnedBelow(row.original.offerState));
  const noBidRows = sortedRows.filter(row => isPinnedBelow(row.original.offerState));
  const columnCount = table.getVisibleFlatColumns().length;
  const rowSelectionOf = (offer: PlacementOffer) =>
    selectOnRowClick && isSelectable && offer.offerState === "submitted" && offer.bidId ? () => onSelect?.(offer.bidId!) : undefined;

  return (
    <div
      aria-busy={isBusy || undefined}
      className="overflow-hidden rounded-lg border border-zinc-300 bg-card shadow-sm transition-opacity aria-busy:opacity-60 dark:border-zinc-700"
    >
      <Table className="min-w-[46rem] table-fixed md:min-w-0">
        <TableHeader>
          {table.getHeaderGroups().map(headerGroup => (
            <TableRow key={headerGroup.id} className="bg-muted/40 hover:bg-muted/40">
              {headerGroup.headers.map(header => (
                <TableHead key={header.id} className={cn("h-10 pl-4 pr-2", columnWidthClass[header.column.id])}>
                  {header.isPlaceholder ? null : flexRender(header.column.columnDef.header, header.getContext())}
                </TableHead>
              ))}
            </TableRow>
          ))}
        </TableHeader>
        <TableBody>
          {biddableRows.map(row => (
            <OfferRow key={row.id} row={row} onSelect={rowSelectionOf(row.original)} />
          ))}
          {noBidRows.length > 0 && biddableRows.length > 0 && (
            <TableRow key="didnt-bid-divider" className="hover:bg-transparent">
              <TableCell colSpan={columnCount} className="h-8 bg-muted/30 py-1 pl-4 font-mono text-xs uppercase tracking-wide text-muted-foreground">
                didn&apos;t bid
              </TableCell>
            </TableRow>
          )}
          {noBidRows.map(row => (
            <OfferRow key={row.id} row={row} />
          ))}
        </TableBody>
      </Table>
      {verificationEnabled && exclusions.length > 0 && <VerificationExclusions exclusions={exclusions} />}
    </div>
  );
};

/** A couple of placeholder rows to signal the list is loading; the pane scrolls, so this needn't match the real provider count. */
const SKELETON_ROW_COUNT = 6;

/** Columns shown during the initial load, before any bid adds Cost/Status. `id` keys into COLUMN_WIDTH_CLASS so the skeleton shares column widths with the live table; `barWidth` sizes the grey bar inside each cell. */
const SKELETON_COLUMNS = [
  { id: "hostUri", header: "Provider", barWidth: "w-40" },
  { id: "location", header: "Region", barWidth: "w-20" },
  { id: "uptime", header: "Uptime (7D)", barWidth: "w-24" }
];

/** Loading placeholder mirroring the real table shell — same container, header labels and row height — so the pane doesn't shift when providers arrive. */
function ProvidersTableSkeleton() {
  return (
    <div className="overflow-hidden rounded-lg border border-zinc-300 bg-card shadow-sm dark:border-zinc-700">
      <Table className="min-w-[46rem] table-fixed md:min-w-0">
        <TableHeader>
          <TableRow className="bg-muted/40 hover:bg-muted/40">
            {SKELETON_COLUMNS.map(column => (
              <TableHead key={column.id} className={cn("h-10 pl-4 pr-2", COLUMN_WIDTH_CLASS[column.id])}>
                <span className="whitespace-nowrap font-mono text-sm font-normal uppercase text-muted-foreground">{column.header}</span>
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {Array.from({ length: SKELETON_ROW_COUNT }, (_, rowIndex) => (
            <TableRow key={rowIndex} className="h-16 hover:bg-transparent">
              {SKELETON_COLUMNS.map(column => (
                <TableCell key={column.id} className="py-2 pl-4 pr-2">
                  <Skeleton className={cn("h-4", column.barWidth)} />
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

/** Only never-bid providers are pinned into the bottom group; a closed/expired bid stays up with the bidders (it did bid) — just muted and unselectable. */
function isPinnedBelow(state: PlacementOffer["offerState"]): boolean {
  return state === "unavailable";
}

/** Neither a closed/expired bid nor a never-bid provider can be picked, so both read muted with a status badge in place of a Select button. */
function isNonSelectable(state: PlacementOffer["offerState"]): boolean {
  return state === "closed" || state === "unavailable";
}

/** One marketplace row. Selectable rows read normally; closed/expired and never-bid rows are muted (which also greys their price). Cell content (price vs "—", Select vs status badge) comes from the column defs. Two-line Provider and Cost cells set the taller row height. */
function OfferRow({ row, onSelect }: { row: Row<PlacementOffer>; onSelect?: () => void }) {
  const isDisabled = isNonSelectable(row.original.offerState);

  function selectFromRow(event: MouseEvent<HTMLTableRowElement>) {
    if ((event.target as HTMLElement).closest(ROW_CLICK_IGNORED)) return;
    onSelect?.();
  }

  return (
    <TableRow
      onClick={onSelect ? selectFromRow : undefined}
      className={cn(
        "h-16",
        isDisabled && "text-muted-foreground hover:bg-transparent",
        onSelect && "cursor-pointer focus-within:ring-2 focus-within:ring-inset focus-within:ring-ring"
      )}
    >
      {row.getVisibleCells().map(cell => (
        <TableCell key={cell.id} className={cn("py-2 pl-4 pr-2 text-sm", !isDisabled && "font-medium text-foreground")}>
          {flexRender(cell.column.columnDef.cell, cell.getContext())}
        </TableCell>
      ))}
    </TableRow>
  );
}

/** Design-system column header: an uppercase mono label that toggles sort on click. */
function SortableHeader({ column, title }: { column: Column<PlacementOffer, unknown>; title: string }) {
  const sorted = column.getIsSorted();
  return (
    <button
      type="button"
      onClick={() => column.toggleSorting(sorted === "asc")}
      className="group flex items-center gap-1 whitespace-nowrap font-mono text-sm font-normal uppercase text-muted-foreground"
    >
      {title}
      {sorted === "asc" ? (
        <ArrowUp className="h-3.5 w-3.5" />
      ) : sorted === "desc" ? (
        <ArrowDown className="h-3.5 w-3.5" />
      ) : (
        <ChevronsUpDown className="h-3.5 w-3.5 opacity-0 transition-opacity group-hover:opacity-50" />
      )}
    </button>
  );
}

/** Builds the columns, closing over the per-provider uptime derived once in the component. Every column is an accessor so it sorts; the trailing status column is display-only. */
function buildColumns(
  uptimeByOwner: Map<string, ProviderUptime>,
  selection: {
    selectedBidId?: string;
    recommendedBidIds?: string[];
    reservedProviderAddress?: string;
    onSelect?: (bidId: string) => void;
    isSelectable: boolean;
    showCost: boolean;
    showGpu: boolean;
    showStatus: boolean;
    gpuCount: number;
    showProviderLink: boolean;
    gpuVendors?: GpuVendor[];
    selectOnRowClick: boolean;
    verificationEnabled: boolean;
  }
) {
  return [
    columnHelper.accessor(providerDisplayName, {
      id: "hostUri",
      header: ({ column }) => <SortableHeader column={column} title="Provider" />,
      cell: info => {
        const isSelected = selection.selectOnRowClick && !!info.row.original.bidId && info.row.original.bidId === selection.selectedBidId;
        const isRecommended = !!info.row.original.bidId && !!selection.recommendedBidIds?.includes(info.row.original.bidId);
        return (
          <div className="flex min-w-0 items-center gap-2">
            {isSelected && <CheckIcon role="img" aria-label="Selected provider" className="h-4 w-4 shrink-0 text-green-600" />}
            <MarketplaceProviderCell
              offer={info.row.original}
              showProviderLink={selection.showProviderLink}
              verificationEnabled={selection.verificationEnabled}
            />
            {isRecommended && (
              <Badge variant="secondary" className="shrink-0">
                Recommended
              </Badge>
            )}
            {!!selection.reservedProviderAddress && info.row.original.owner === selection.reservedProviderAddress && (
              <Badge variant="outline" className="shrink-0">
                In your reservation
              </Badge>
            )}
          </div>
        );
      }
    }),
    columnHelper.accessor("location", {
      header: ({ column }) => <SortableHeader column={column} title="Region" />,
      cell: info => info.getValue() ?? EMPTY_CELL
    }),
    columnHelper.accessor(provider => (uptimeByOwner.get(provider.owner) ?? HEALTHY_UPTIME).percent, {
      id: "uptime",
      header: ({ column }) => <SortableHeader column={column} title="Uptime (7D)" />,
      cell: info => <ProviderUptimeCell uptime={uptimeByOwner.get(info.row.original.owner) ?? HEALTHY_UPTIME} />
    }),
    ...(selection.showGpu
      ? [
          columnHelper.accessor(provider => formatOfferedGpus(provider.gpus ?? [], selection.gpuVendors), {
            id: "gpu",
            header: ({ column }) => <SortableHeader column={column} title="GPU" />,
            cell: info => {
              const label = info.getValue();
              if (!label) return <span className="text-muted-foreground">{EMPTY_CELL}</span>;
              return (
                <span className="block truncate" title={label}>
                  {label}
                </span>
              );
            }
          })
        ]
      : []),
    ...(selection.showCost
      ? [
          columnHelper.accessor(provider => (provider.price ? Number(provider.price.amount) : 0), {
            id: "cost",
            header: ({ column }) => <SortableHeader column={column} title="Cost" />,
            cell: ({ row }) => {
              const { price } = row.original;
              if (!price) return <span className="text-muted-foreground">{EMPTY_CELL}</span>;
              return <CostRate perBlockUDenom={price.amount} denom={price.denom} gpuCount={selection.gpuCount} />;
            }
          })
        ]
      : []),
    ...(selection.showStatus
      ? [
          columnHelper.display({
            id: "status",
            header: () => null,
            cell: ({ row }) => {
              const offer = row.original;
              if (offer.offerState === "closed") return <Badge variant="secondary">Expired</Badge>;
              if (offer.offerState === "unavailable") return <Badge variant="outline">No bid</Badge>;
              if (offer.offerState !== "submitted" || !offer.bidId) return null;
              const isSelected = offer.bidId === selection.selectedBidId;
              const selectButton = (
                <Button
                  type="button"
                  size="sm"
                  variant={isSelected ? "default" : "outline"}
                  disabled={(isSelected && !selection.selectOnRowClick) || !selection.isSelectable}
                  aria-label={isSelected ? `Selected ${providerDisplayName(offer)}` : `Select ${providerDisplayName(offer)}`}
                  onClick={() => selection.onSelect?.(offer.bidId!)}
                >
                  {isSelected ? "Selected" : "Select"}
                </Button>
              );
              return selection.selectOnRowClick ? <span className="sr-only">{selectButton}</span> : selectButton;
            }
          })
        ]
      : [])
  ];
}

function formatOfferedGpus(gpus: OfferedGpu[], gpuVendors: GpuVendor[] | undefined): string {
  return gpus.map(gpu => findGpuDisplayName(gpu, gpuVendors) ?? gpu.model.toUpperCase()).join(", ");
}

function findGpuDisplayName(gpu: OfferedGpu, gpuVendors: GpuVendor[] | undefined): string | undefined {
  const vendor = gpuVendors?.find(candidate => candidate.name === gpu.vendor);
  return vendor?.models.find(model => model.name === gpu.model)?.displayName;
}

function VerificationExclusions({ exclusions }: { exclusions: ProviderVerificationExclusion[] }) {
  return (
    <section aria-label="Providers excluded by verification policy" className="border-t border-zinc-300 pt-3 dark:border-zinc-700">
      <h3 className="font-mono text-xs font-medium uppercase text-muted-foreground">Excluded by verification policy ({exclusions.length})</h3>
      <div className="mt-2 divide-y divide-zinc-200 border-y border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
        {exclusions.map(exclusion => (
          <div key={exclusion.owner} className="py-2 text-sm">
            <p>
              <span className="font-medium">{exclusion.owner}</span>
              <span className="text-muted-foreground">: {formatVerificationFailure(exclusion.firstFailure)}</span>
            </p>
            {exclusion.failures.length > 1 && (
              <details className="mt-1 text-xs text-muted-foreground">
                <summary className="cursor-pointer">View all {exclusion.failures.length} reasons</summary>
                <ul className="mt-1 space-y-1 pl-4">
                  {exclusion.failures.map((failure, index) => (
                    <li key={`${failure.code}-${index}`}>{formatVerificationFailure(failure)}</li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}

function formatVerificationFailure(failure: ProviderVerificationFailure): string {
  switch (failure.code) {
    case "snapshot_not_posted":
      return "No provider-signed inventory snapshot is posted";
    case "snapshot_suspended":
      return "Provider-signed inventory snapshot is suspended";
    case "snapshot_stale":
      return "Provider-signed inventory snapshot is stale";
    case "insufficient_tier":
      return `Auditor-attested tier is ${formatTier(failure.actual)}; ${formatTier(failure.required)} is required`;
    case "missing_capability":
      return `Missing auditor-attested capability: ${formatCapability(failure.capability)}`;
    case "insufficient_auditor_count":
      return `${failure.actual} qualifying auditors; ${failure.required} required`;
    case "required_auditor_not_found":
      return `${formatAuditorMode(failure.mode)} named-auditor policy is not satisfied`;
  }
}

function formatTier(tier: number): string {
  switch (tier) {
    case VerificationTier.verification_tier_identified:
      return "L1";
    case VerificationTier.verification_tier_verified:
      return "L2";
    case VerificationTier.verification_tier_established:
      return "L3";
    case VerificationTier.verification_tier_trusted:
      return "L4";
    default:
      return "L0";
  }
}

function formatCapability(capability: number): string {
  switch (capability) {
    case CapabilityFlag.capability_tee_hardware_attestation:
      return "TEE hardware attestation";
    case CapabilityFlag.capability_confidential_computing:
      return "Confidential computing";
    case CapabilityFlag.capability_persistent_storage:
      return "Persistent storage";
    case CapabilityFlag.capability_bare_metal:
      return "Bare metal";
    default:
      return "Unknown capability";
  }
}

function formatAuditorMode(mode: number): string {
  return mode === AuditorSelectionMode.auditor_selection_mode_all ? "All" : "Any";
}
