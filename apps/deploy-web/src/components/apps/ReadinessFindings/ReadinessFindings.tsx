"use client";
import { useId } from "react";
import { cn } from "@akashnetwork/ui/utils";
import { CircleX, Info, TriangleAlert } from "lucide-react";

import type { RepositoryPreview } from "../appBuild/appBuild";

type ReadinessFinding = RepositoryPreview["readiness"][number];

/** Optional because an API released before readiness checks answers without them. */
type Props = { findings?: ReadinessFinding[]; checkedBranch?: string };

const SEVERITY_ORDER: Record<ReadinessFinding["severity"], number> = { error: 0, warning: 1, info: 2 };

const FINDING_CLASS_NAME = "flex items-start gap-2 rounded-lg border px-3 py-2.5 text-[13px]";
const ICON_CLASS_NAME = "mt-0.5 h-4 w-4 shrink-0";

const SEVERITY_STYLES = {
  error: { Icon: CircleX, label: "Build will fail", className: "border-destructive/50 bg-destructive/10 text-destructive", iconClassName: "" },
  warning: { Icon: TriangleAlert, label: "Warning", className: "border-warning/50 bg-warning/10", iconClassName: "text-warning" },
  info: { Icon: Info, label: "Note", className: "bg-muted/40 text-muted-foreground", iconClassName: "" }
} satisfies Record<ReadinessFinding["severity"], unknown>;

/** Findings never disable Deploy, since Console reads only a few files and the user may know better. */
export function ReadinessFindings({ findings, checkedBranch }: Props) {
  const headingId = useId();

  if (!findings?.length) return null;

  const sorted = [...findings].sort((left, right) => SEVERITY_ORDER[left.severity] - SEVERITY_ORDER[right.severity]);
  const hasError = findings.some(({ severity }) => severity === "error");

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <h3 id={headingId} className="text-sm font-medium">
        Before you deploy
      </h3>
      <ul className="flex flex-col gap-2">
        {sorted.map(({ severity, message }) => {
          const { Icon, label, className, iconClassName } = SEVERITY_STYLES[severity];

          return (
            <li key={message} data-severity={severity} className={cn(FINDING_CLASS_NAME, className)}>
              <Icon className={cn(ICON_CLASS_NAME, iconClassName)} aria-label={label} role="img" />
              <span>{message}</span>
            </li>
          );
        })}
      </ul>
      {checkedBranch && <p className="text-[13px] text-muted-foreground">Console checked the {checkedBranch} branch, not the one you picked.</p>}
      {hasError && <p className="text-[13px] text-muted-foreground">Console only looked at a few files, so you can still deploy.</p>}
    </section>
  );
}
