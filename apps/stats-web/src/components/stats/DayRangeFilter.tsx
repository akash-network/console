import { useCallback, useEffect, useState } from "react";

import type { DayWindow } from "@/lib/dayWindow/dayWindow";
import { isUsableDay } from "@/lib/dayWindow/dayWindow";

export function DayRangeFilter({ firstDay, lastDay, onChange }: DayWindow & { onChange: (change: DayWindow) => void }) {
  return (
    <span className="flex items-center gap-2 text-xs text-muted-foreground">
      <DayInput label="From day" value={firstDay} max={lastDay} onChange={day => onChange({ firstDay: day })} />
      to
      <DayInput label="To day" value={lastDay} min={firstDay} onChange={day => onChange({ lastDay: day })} />
    </span>
  );
}

interface DayInputProps {
  label: string;
  value: string | undefined;
  min?: string;
  max?: string;
  onChange: (day: string | undefined) => void;
}

/** Holds on to a half-typed year, such as 0002, and passes a day on only once the API can take it. */
function DayInput({ label, value, min, max, onChange }: DayInputProps) {
  const [typed, setTyped] = useState(value ?? "");

  const showAppliedDay = useCallback(() => setTyped(value ?? ""), [value]);

  useEffect(showAppliedDay, [showAppliedDay]);

  function applyDay(day: string) {
    setTyped(day);
    if (day === "" || isUsableDay(day)) onChange(day || undefined);
  }

  return (
    <input
      type="date"
      aria-label={label}
      min={min}
      max={max}
      value={typed}
      onChange={event => applyDay(event.target.value)}
      onBlur={showAppliedDay}
      className="h-8 rounded-md border bg-card px-2.5 text-xs outline-none focus:border-akash focus:ring-[3px] focus:ring-akash/20 dark:[color-scheme:dark]"
    />
  );
}
