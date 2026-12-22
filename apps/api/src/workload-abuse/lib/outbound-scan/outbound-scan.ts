import type { ProbeEvidenceNetShape } from "@src/workload-abuse/model-schemas";

export type OutboundScanRow = {
  service: string;
  provider: string;
  netShape: ProbeEvidenceNetShape | null;
};

export type OutboundScanParams = { ports: number[]; minHosts: number };

export type OutboundScan = { service: string; provider: string; port: number; hosts: number };

/** A connection seen in the probe is proof on its own, so unlike the absence signals this reads cut-short shells too. */
export function findOutboundScan(rows: OutboundScanRow[], params: OutboundScanParams): OutboundScan | null {
  const widest = rows
    .flatMap(row => measureRow(row, params.ports))
    .reduce<OutboundScan | null>((best, scan) => (scan.hosts > (best?.hosts ?? 0) ? scan : best), null);

  return widest && widest.hosts >= params.minHosts ? widest : null;
}

function measureRow(row: OutboundScanRow, ports: number[]): OutboundScan[] {
  if (!row.netShape) return [];

  const listenPorts = new Set(row.netShape.listenPorts);
  const hostsByPort = new Map<number, Set<string>>();

  for (const connection of row.netShape.connections) {
    if (listenPorts.has(connection.localPort) || !ports.includes(connection.remotePort)) continue;

    const hosts = hostsByPort.get(connection.remotePort) ?? new Set<string>();
    hosts.add(connection.remoteIp);
    hostsByPort.set(connection.remotePort, hosts);
  }

  return [...hostsByPort].map(([port, hosts]) => ({ service: row.service, provider: row.provider, port, hosts: hosts.size }));
}
