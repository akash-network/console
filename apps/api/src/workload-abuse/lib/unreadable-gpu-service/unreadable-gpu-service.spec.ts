import { describe, expect, it } from "bun:test";

import { findUnreadableGpuServiceStreak, type UnreadableGpuServiceRow } from "./unreadable-gpu-service";

describe(findUnreadableGpuServiceStreak.name, () => {
  it("confirms a service the shell could not open on the minimum number of probes in a row", () => {
    const rows = setup([
      { minute: 5, status: "shell_unavailable" },
      { minute: 20, status: "shell_unavailable" }
    ]);

    expect(findUnreadableGpuServiceStreak(rows, ["llmt"], 2)).toEqual({ service: "llmt", provider: "akash1provider", probes: 2 });
  });

  it("does not confirm a streak shorter than the minimum", () => {
    const rows = setup([{ minute: 5, status: "shell_unavailable" }]);

    expect(findUnreadableGpuServiceStreak(rows, ["llmt"], 2)).toBeNull();
  });

  it("counts only the probes since the shell last read the service", () => {
    const rows = setup([
      { minute: 5, status: "shell_unavailable" },
      { minute: 20, status: "completed" },
      { minute: 60, status: "shell_unavailable" }
    ]);

    expect(findUnreadableGpuServiceStreak(rows, ["llmt"], 2)).toBeNull();
    expect(findUnreadableGpuServiceStreak(rows, ["llmt"], 1)).toEqual({ service: "llmt", provider: "akash1provider", probes: 1 });
  });

  it("reads the rows newest first whatever order they arrive in", () => {
    const rows = setup([
      { minute: 60, status: "shell_unavailable" },
      { minute: 5, status: "completed" },
      { minute: 20, status: "shell_unavailable" }
    ]);

    expect(findUnreadableGpuServiceStreak(rows, ["llmt"], 2)).toEqual({ service: "llmt", provider: "akash1provider", probes: 2 });
  });

  it("ignores rows of services that are not unreadable now", () => {
    const rows = setup([
      { minute: 5, status: "shell_unavailable", service: "chat" },
      { minute: 20, status: "shell_unavailable", service: "chat" }
    ]);

    expect(findUnreadableGpuServiceStreak(rows, ["llmt"], 2)).toBeNull();
  });

  it("counts the rows one probe wrote together as a single probe", () => {
    const rows = setup([
      { minute: 20, status: "shell_unavailable" },
      { minute: 20, status: "shell_unavailable" }
    ]);

    expect(findUnreadableGpuServiceStreak(rows, ["llmt"], 2)).toBeNull();
    expect(findUnreadableGpuServiceStreak(rows, ["llmt"], 1)).toEqual({ service: "llmt", provider: "akash1provider", probes: 1 });
  });

  it.each([
    ["unreadable row first", ["shell_unavailable", "completed"]],
    ["readable row first", ["completed", "shell_unavailable"]]
  ])("breaks the streak at a probe that read the service on any of its leases, %s", (_order, statuses) => {
    const rows = setup([
      { minute: 5, status: "shell_unavailable" },
      { minute: 20, status: statuses[0] },
      { minute: 20, status: statuses[1] },
      { minute: 60, status: "shell_unavailable" }
    ]);

    expect(findUnreadableGpuServiceStreak(rows, ["llmt"], 2)).toBeNull();
    expect(findUnreadableGpuServiceStreak(rows, ["llmt"], 1)).toEqual({ service: "llmt", provider: "akash1provider", probes: 1 });
  });

  it("counts the reruns of one attempt that pg-boss retried within minutes as a single probe", () => {
    const rows = setup([
      { minute: 5, status: "shell_unavailable" },
      { minute: 6, status: "shell_unavailable" },
      { minute: 14, status: "shell_unavailable" }
    ]);

    expect(findUnreadableGpuServiceStreak(rows, ["llmt"], 2)).toBeNull();
  });

  it("counts probes ten minutes apart as separate probes", () => {
    const rows = setup([
      { minute: 5, status: "shell_unavailable" },
      { minute: 6, status: "shell_unavailable" },
      { minute: 15, status: "shell_unavailable" }
    ]);

    expect(findUnreadableGpuServiceStreak(rows, ["llmt"], 3)).toBeNull();
    expect(findUnreadableGpuServiceStreak(rows, ["llmt"], 2)).toEqual({ service: "llmt", provider: "akash1provider", probes: 2 });
  });

  it("counts each provider of a service separately and keeps the longest streak", () => {
    const rows = setup([
      { minute: 20, status: "shell_unavailable" },
      { minute: 60, status: "shell_unavailable" },
      { minute: 5, status: "shell_unavailable", provider: "akash1old" },
      { minute: 61, status: "shell_unavailable", provider: "akash1old" },
      { minute: 62, status: "completed", provider: "akash1old" },
      { minute: 63, status: "shell_unavailable", provider: "akash1other" }
    ]);

    expect(findUnreadableGpuServiceStreak(rows, ["llmt"], 2)).toEqual({ service: "llmt", provider: "akash1provider", probes: 2 });
  });

  it("keeps the first of two equally long streaks", () => {
    const rows = setup([
      { minute: 5, status: "shell_unavailable", provider: "akash1first" },
      { minute: 6, status: "shell_unavailable", provider: "akash1second" }
    ]);

    expect(findUnreadableGpuServiceStreak(rows, ["llmt"], 1)).toEqual({ service: "llmt", provider: "akash1first", probes: 1 });
  });

  it("confirms nothing without rows", () => {
    expect(findUnreadableGpuServiceStreak([], ["llmt"], 1)).toBeNull();
  });

  function setup(rows: Array<{ minute: number; status: string; service?: string; provider?: string }>): UnreadableGpuServiceRow[] {
    const start = new Date("2026-11-29T02:38:00Z").getTime();

    return rows.map(row => ({
      service: row.service ?? "llmt",
      provider: row.provider ?? "akash1provider",
      createdAt: new Date(start + row.minute * 60_000),
      shellStatus: row.status
    }));
  }
});
