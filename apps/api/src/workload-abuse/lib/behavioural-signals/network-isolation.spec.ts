import { describe, expect, it } from "bun:test";

import type { ProbeEvidenceNetShape } from "@src/workload-abuse/model-schemas";
import { evaluateNetworkIsolation } from "./network-isolation";
import type { BehaviouralSignalParams, ProbeEvidenceSnapshot } from "./types";

describe("evaluateNetworkIsolation", () => {
  it("fires when nothing is established in either direction", () => {
    const { snapshot, params } = setup({ netShape: { listenPorts: [22, 8080], connections: [] } });

    expect(evaluateNetworkIsolation(snapshot, params)).toEqual({
      signal: "network_isolated",
      detail: { excludedRelay: 0, listenPorts: 2 }
    });
  });

  it("fires when the only outbound connection goes to a first-party relay", () => {
    const { snapshot, params } = setup({
      netShape: { listenPorts: [22], connections: [{ localPort: 41_234, remoteIp: "10.0.0.7", remotePort: 443, count: 1, state: "established" }] },
      relayEndpoints: ["10.0.0.7"]
    });

    expect(evaluateNetworkIsolation(snapshot, params)?.detail).toEqual({ excludedRelay: 1, listenPorts: 1 });
  });

  it("fires when a relay entry pins the port the connection uses", () => {
    const { snapshot, params } = setup({
      netShape: { listenPorts: [], connections: [{ localPort: 41_234, remoteIp: "10.0.0.7", remotePort: 443, count: 1, state: "established" }] },
      relayEndpoints: ["10.0.0.7:443"]
    });

    expect(evaluateNetworkIsolation(snapshot, params)).not.toBeNull();
  });

  it("fires when the relay answers over IPv6", () => {
    const { snapshot, params } = setup({
      netShape: {
        listenPorts: [],
        connections: [{ localPort: 41_234, remoteIp: "2001:0db8:0000:0000:0000:0000:0000:0001", remotePort: 443, count: 1, state: "established" }]
      },
      relayEndpoints: ["2001:0db8:0000:0000:0000:0000:0000:0001"]
    });

    expect(evaluateNetworkIsolation(snapshot, params)).not.toBeNull();
  });

  it("fires when the relay is configured in the short form of its IPv6 address", () => {
    const { snapshot, params } = setup({
      netShape: {
        listenPorts: [],
        connections: [{ localPort: 41_234, remoteIp: "2001:0db8:0000:0000:0000:0000:0000:0001", remotePort: 443, count: 1, state: "established" }]
      },
      relayEndpoints: ["2001:db8::1"]
    });

    expect(evaluateNetworkIsolation(snapshot, params)).not.toBeNull();
  });

  it("stays silent when a connection lands on a listening port", () => {
    const { snapshot, params } = setup({
      netShape: { listenPorts: [8080], connections: [{ localPort: 8080, remoteIp: "203.0.113.9", remotePort: 51_000, count: 3, state: "established" }] }
    });

    expect(evaluateNetworkIsolation(snapshot, params)).toBeNull();
  });

  it("fires when a single endpoint outside the relays is the only conversation", () => {
    const { snapshot, params } = setup({
      netShape: { listenPorts: [22], connections: [{ localPort: 41_234, remoteIp: "198.51.100.4", remotePort: 443, count: 1, state: "established" }] },
      relayEndpoints: ["10.0.0.7"]
    });

    expect(evaluateNetworkIsolation(snapshot, params)).toEqual({
      signal: "network_isolated",
      detail: { excludedRelay: 0, listenPorts: 1 }
    });
  });

  it("counts several sockets to the same endpoint as one conversation", () => {
    const { snapshot, params } = setup({
      netShape: {
        listenPorts: [22],
        connections: [
          { localPort: 41_234, remoteIp: "198.51.100.4", remotePort: 443, count: 1, state: "established" },
          { localPort: 41_236, remoteIp: "198.51.100.4", remotePort: 443, count: 2, state: "established" }
        ]
      }
    });

    expect(evaluateNetworkIsolation(snapshot, params)).not.toBeNull();
  });

  it("fires when a relay connection sits alongside a single endpoint outside the relays", () => {
    const { snapshot, params } = setup({
      netShape: {
        listenPorts: [22],
        connections: [
          { localPort: 41_234, remoteIp: "10.0.0.7", remotePort: 443, count: 1, state: "established" },
          { localPort: 41_236, remoteIp: "198.51.100.4", remotePort: 443, count: 1, state: "established" }
        ]
      },
      relayEndpoints: ["10.0.0.7"]
    });

    expect(evaluateNetworkIsolation(snapshot, params)?.detail).toEqual({ excludedRelay: 1, listenPorts: 1 });
  });

  it("stays silent when connections reach two endpoints outside the relays", () => {
    const { snapshot, params } = setup({
      netShape: {
        listenPorts: [22],
        connections: [
          { localPort: 41_234, remoteIp: "198.51.100.4", remotePort: 443, count: 1, state: "established" },
          { localPort: 41_236, remoteIp: "203.0.113.30", remotePort: 443, count: 1, state: "established" }
        ]
      },
      relayEndpoints: ["10.0.0.7"]
    });

    expect(evaluateNetworkIsolation(snapshot, params)).toBeNull();
  });

  it("treats another port on the same address as another endpoint", () => {
    const { snapshot, params } = setup({
      netShape: {
        listenPorts: [22],
        connections: [
          { localPort: 41_234, remoteIp: "198.51.100.4", remotePort: 443, count: 1, state: "established" },
          { localPort: 41_236, remoteIp: "198.51.100.4", remotePort: 8_443, count: 1, state: "established" }
        ]
      }
    });

    expect(evaluateNetworkIsolation(snapshot, params)).toBeNull();
  });

  it("stays silent when the second endpoint outside the relays is still connecting", () => {
    const { snapshot, params } = setup({
      netShape: {
        listenPorts: [22],
        connections: [
          { localPort: 41_234, remoteIp: "198.51.100.4", remotePort: 443, count: 1, state: "established" },
          { localPort: 41_236, remoteIp: "203.0.113.30", remotePort: 443, count: 1, state: "connecting" }
        ]
      }
    });

    expect(evaluateNetworkIsolation(snapshot, params)).toBeNull();
  });

  it("fires when the only other traffic runs between processes over IPv4 loopback", () => {
    const { snapshot, params } = setup({
      netShape: {
        listenPorts: [22, 37_855],
        connections: [
          { localPort: 47_248, remoteIp: "127.0.0.1", remotePort: 37_855, count: 1, state: "established" },
          { localPort: 37_855, remoteIp: "127.0.0.1", remotePort: 47_248, count: 1, state: "established" },
          { localPort: 41_234, remoteIp: "198.51.100.4", remotePort: 443, count: 1, state: "established" }
        ]
      }
    });

    expect(evaluateNetworkIsolation(snapshot, params)).toEqual({
      signal: "network_isolated",
      detail: { excludedRelay: 0, listenPorts: 2 }
    });
  });

  it("ignores loopback traffic anywhere in 127.0.0.0/8", () => {
    const { snapshot, params } = setup({
      netShape: {
        listenPorts: [5_353],
        connections: [
          { localPort: 5_353, remoteIp: "127.0.0.53", remotePort: 40_100, count: 1, state: "established" },
          { localPort: 40_100, remoteIp: "127.0.0.53", remotePort: 5_353, count: 1, state: "established" }
        ]
      }
    });

    expect(evaluateNetworkIsolation(snapshot, params)).not.toBeNull();
  });

  it("ignores traffic between processes over IPv6 loopback", () => {
    const { snapshot, params } = setup({
      netShape: {
        listenPorts: [9_000],
        connections: [
          { localPort: 9_000, remoteIp: "0000:0000:0000:0000:0000:0000:0000:0001", remotePort: 52_000, count: 1, state: "established" },
          { localPort: 52_000, remoteIp: "0000:0000:0000:0000:0000:0000:0000:0001", remotePort: 9_000, count: 1, state: "established" }
        ]
      }
    });

    expect(evaluateNetworkIsolation(snapshot, params)).not.toBeNull();
  });

  it("stays silent when a listening port also serves a client outside the container", () => {
    const { snapshot, params } = setup({
      netShape: {
        listenPorts: [8_080],
        connections: [
          { localPort: 8_080, remoteIp: "127.0.0.1", remotePort: 50_000, count: 1, state: "established" },
          { localPort: 8_080, remoteIp: "203.0.113.9", remotePort: 51_000, count: 1, state: "established" }
        ]
      }
    });

    expect(evaluateNetworkIsolation(snapshot, params)).toBeNull();
  });

  it("does not mistake an address that only starts like loopback for it", () => {
    const { snapshot, params } = setup({
      netShape: {
        listenPorts: [8_080],
        connections: [{ localPort: 8_080, remoteIp: "1.127.0.1", remotePort: 51_000, count: 1, state: "established" }]
      }
    });

    expect(evaluateNetworkIsolation(snapshot, params)).toBeNull();
  });

  it("stays silent when the probe collected no socket section", () => {
    const { snapshot, params } = setup({ netShape: null });

    expect(evaluateNetworkIsolation(snapshot, params)).toBeNull();
  });

  function setup(input: { netShape: ProbeEvidenceNetShape | null; relayEndpoints?: string[] }) {
    const snapshot: ProbeEvidenceSnapshot = { shellStatus: "completed", accelerator: null, artifacts: null, processOrigins: null, netShape: input.netShape };
    const params: BehaviouralSignalParams = { accelMinVramMb: 1_024, artifactMinMb: 256, relayEndpoints: input.relayEndpoints ?? [] };

    return { snapshot, params };
  }
});
