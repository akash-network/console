import { useState } from "react";

import { MessageFieldList } from "./MessageFieldList";

import { Panel, PanelTitle } from "@/components/stats/Panel";
import { ShowMoreButton } from "@/components/stats/ShowMoreButton";
import { toEventFields } from "@/lib/messageFields/messageFields";
import type { ExplorerTransactionDetail } from "@/services/explorer-api/explorer-api.service";

const EVENTS_PER_STEP = 20;

export function TransactionEventsPanel({ events }: { events: ExplorerTransactionDetail["events"] }) {
  const [eventCount, setEventCount] = useState(0);

  if (events.length === 0) return null;

  return (
    <Panel label="Events" className="flex flex-col gap-3 px-5 py-5 sm:px-6">
      <div className="flex items-baseline justify-between gap-4">
        <PanelTitle>
          Events <span className="font-normal text-faint">{events.length}</span>
        </PanelTitle>
        <button
          type="button"
          aria-expanded={eventCount > 0}
          onClick={() => setEventCount(eventCount > 0 ? 0 : EVENTS_PER_STEP)}
          className="text-xs text-muted-foreground hover:text-foreground"
        >
          {eventCount > 0 ? "Hide" : "Show"}
        </button>
      </div>
      <p className="text-sm text-muted-foreground">What the chain recorded while it ran this transaction.</p>
      {eventCount > 0 && (
        <ul className="flex flex-col divide-y divide-muted">
          {events.slice(0, eventCount).map(event => (
            <li key={event.index} className="flex flex-col gap-2 py-3">
              <h3 className="font-mono text-xs font-medium">{event.type}</h3>
              <MessageFieldList fields={toEventFields(event)} />
            </li>
          ))}
        </ul>
      )}
      {eventCount > 0 && events.length > eventCount && <ShowMoreButton subject="events" onClick={() => setEventCount(eventCount + EVENTS_PER_STEP)} />}
    </Panel>
  );
}
