import { Spinner } from "@akashnetwork/ui/components";
import { cn } from "@akashnetwork/ui/utils";

import type { AppBuildStatus as Status } from "../appBuild/appBuild";
import { statusViewOf } from "../appBuild/appBuild";

const DOT_CLASSES = {
  success: "bg-green-500",
  danger: "bg-red-500",
  muted: "bg-muted-foreground/50"
};

type Props = { status: Status; className?: string };

/** A dot for a settled build and a spinner for one still moving, so a row reads at a glance without its label. */
export function AppBuildStatus({ status, className }: Props) {
  const { label, tone } = statusViewOf(status);

  return (
    <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap text-[13px] font-medium", className)} data-status={status}>
      {tone === "progress" ? <Spinner size="xSmall" /> : <span aria-hidden="true" className={cn("h-2 w-2 rounded-full", DOT_CLASSES[tone])} />}
      {label}
    </span>
  );
}
