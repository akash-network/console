import type { RouteStatus } from "@/lib/chainRoutes/chainRoutes";
import { ROUTE_STATUS_LABELS, ROUTE_STATUS_REASONS } from "@/lib/chainRoutes/chainRoutes";
import { cn } from "@/lib/utils";

const DOT_COLORS: Partial<Record<RouteStatus, string>> = {
  working: "bg-emerald-500",
  failing: "bg-akash",
  idle: "bg-amber-500",
  expired: "bg-akash",
  frozen: "bg-akash"
};

export function RouteStatusLabel({ status }: { status: RouteStatus }) {
  return (
    <span title={ROUTE_STATUS_REASONS[status]} className="inline-flex items-center gap-1.5 whitespace-nowrap text-xs">
      <span className={cn("h-1.5 w-1.5 rounded-full", DOT_COLORS[status] ?? "bg-muted-foreground")} aria-hidden />
      {ROUTE_STATUS_LABELS[status]}
    </span>
  );
}
