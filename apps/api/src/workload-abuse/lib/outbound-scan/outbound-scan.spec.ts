import { describe, expect, it } from "vitest";

import type { ProbeEvidenceNetShape } from "@src/workload-abuse/model-schemas";
import { findOutboundScan, type OutboundScanRow } from "./outbound-scan";

const PARAMS = { ports: [22, 3389], minHosts: 3 };

describe(findOutboundScan.name, () => {
  it("finds a service dialling a watched port on as many hosts as required", () => {
    const rows = [createRow({ connections: createConnections(22, ["198.51.100.1", "198.51.100.2", "198.51.100.3"]) })];

    expect(findOutboundScan(rows, PARAMS)).toEqual({ service: "web", provider: "akash1provider", port: 22, hosts: 3 });
  });

  it("finds nothing one host short of the minimum", () => {
    const rows = [createRow({ connections: createConnections(22, ["198.51.100.1", "198.51.100.2"]) })];

    expect(findOutboundScan(rows, PARAMS)).toBeNull();
  });

  it("counts a host once however many sockets and states it has open to the port", () => {
    const connections = [
      ...createConnections(22, ["198.51.100.1", "198.51.100.2"]),
      ...createConnections(22, ["198.51.100.1", "198.51.100.2"], "established"),
      { localPort: 40_999, remoteIp: "198.51.100.1", remotePort: 22, count: 4, state: "connecting" as const }
    ];

    expect(findOutboundScan([createRow({ connections })], PARAMS)).toBeNull();
  });

  it("counts ports apart, so hosts spread across two watched ports do not add up", () => {
    const connections = [...createConnections(22, ["198.51.100.1", "198.51.100.2"]), ...createConnections(3389, ["198.51.100.3", "198.51.100.4"])];

    expect(findOutboundScan([createRow({ connections })], PARAMS)).toBeNull();
  });

  it("ignores ports outside the watched list", () => {
    const rows = [createRow({ connections: createConnections(443, ["198.51.100.1", "198.51.100.2", "198.51.100.3"]) })];

    expect(findOutboundScan(rows, PARAMS)).toBeNull();
  });

  it("ignores clients connected to a port the workload listens on", () => {
    const inbound = ["198.51.100.1", "198.51.100.2", "198.51.100.3"].map(remoteIp => ({
      localPort: 22,
      remoteIp,
      remotePort: 22,
      count: 1,
      state: "established" as const
    }));

    expect(findOutboundScan([createRow({ listenPorts: [22], connections: inbound })], PARAMS)).toBeNull();
  });

  it("skips a row the shell collected no network section for", () => {
    const rows = [{ service: "web", provider: "akash1provider", netShape: null }];

    expect(findOutboundScan(rows, PARAMS)).toBeNull();
  });

  it("reports the widest scan across services and ports", () => {
    const web = createRow({ service: "web", connections: createConnections(22, ["198.51.100.1", "198.51.100.2", "198.51.100.3"]) });
    const worker = createRow({
      service: "worker",
      connections: [...createConnections(22, ["203.0.113.1"]), ...createConnections(3389, ["203.0.113.1", "203.0.113.2", "203.0.113.3", "203.0.113.4"])]
    });
    const widest = { service: "worker", provider: "akash1provider", port: 3389, hosts: 4 };

    expect(findOutboundScan([web, worker], PARAMS)).toEqual(widest);
    expect(findOutboundScan([worker, web], PARAMS)).toEqual(widest);
  });

  function createRow(input: { service?: string; listenPorts?: number[]; connections: ProbeEvidenceNetShape["connections"] }): OutboundScanRow {
    return { service: input.service ?? "web", provider: "akash1provider", netShape: { listenPorts: input.listenPorts ?? [], connections: input.connections } };
  }

  function createConnections(
    remotePort: number,
    remoteIps: string[],
    state: "connecting" | "established" = "connecting"
  ): ProbeEvidenceNetShape["connections"] {
    return remoteIps.map((remoteIp, index) => ({ localPort: 40_000 + index, remoteIp, remotePort, count: 1, state }));
  }
});
