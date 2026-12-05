import type { PropsWithChildren } from "react";
import { describe, expect, it } from "bun:test";
import { createStore, Provider as JotaiStoreProvider } from "jotai";

import type { HeldActivityEvents } from "./useHeldActivityEvents";
import { useHoldActivityEvents, useTakeHeldActivityEvents } from "./useHeldActivityEvents";

import { act, renderHook } from "@testing-library/react";

describe("useHeldActivityEvents", () => {
  const LEASE_EVENTS: HeldActivityEvents = {
    succeeded: [
      { event: "create_lease", properties: { category: "deployments", dseq: "1234" } },
      { event: "send_manifest", properties: { category: "deployments", dseq: "1234" } }
    ],
    failed: [{ event: "deploy_failed", properties: { category: "deployments", dseq: "1234", stage: "background_lease" } }]
  };

  it("hands out the events held for each way an activity can end", () => {
    const { hold, take } = setup();

    act(() => hold("activity-1", LEASE_EVENTS));

    expect(take("activity-1")).toEqual(LEASE_EVENTS);
  });

  it("hands the events out only once", () => {
    const { hold, take } = setup();
    act(() => hold("activity-1", LEASE_EVENTS));

    take("activity-1");

    expect(take("activity-1")).toEqual({});
  });

  it("keeps the events of other activities when one is handed out", () => {
    const { hold, take } = setup();
    const otherEvents: HeldActivityEvents = { succeeded: [{ event: "create_lease", properties: { dseq: "5678" } }] };
    act(() => {
      hold("activity-1", LEASE_EVENTS);
      hold("activity-2", otherEvents);
    });

    take("activity-1");

    expect(take("activity-2")).toEqual(otherEvents);
  });

  it("hands out nothing for an activity nothing was held for", () => {
    const { take } = setup();

    expect(take("activity-1")).toEqual({});
  });

  function setup() {
    const store = createStore();
    const { result } = renderHook(() => ({ hold: useHoldActivityEvents(), take: useTakeHeldActivityEvents() }), {
      wrapper: ({ children }: PropsWithChildren) => <JotaiStoreProvider store={store}>{children}</JotaiStoreProvider>
    });

    return { hold: result.current.hold, take: result.current.take };
  }
});
