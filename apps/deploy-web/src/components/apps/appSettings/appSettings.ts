export type ComputeSize = { id: string; label: string; summary: string; cpu: number; memory: string; storage: string };

export const COMPUTE_SIZES: readonly ComputeSize[] = [
  { id: "small", label: "Small", summary: "0.5 CPU, 512 MB memory", cpu: 0.5, memory: "512Mi", storage: "1Gi" },
  { id: "medium", label: "Medium", summary: "1 CPU, 1 GB memory", cpu: 1, memory: "1Gi", storage: "2Gi" },
  { id: "large", label: "Large", summary: "2 CPU, 4 GB memory", cpu: 2, memory: "4Gi", storage: "4Gi" }
];

export const DEFAULT_PORT = 8080;

const VARIABLE_LINE = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/;
const QUOTED = /^(["'])(.*)\1$/;

export type ParsedVariables = { env: Record<string, string>; unreadableLines: string[] };

/** Reads variables pasted in `.env` format, and reports the lines it could not read instead of dropping them silently. */
export function parseVariables(text: string): ParsedVariables {
  const env: Record<string, string> = {};
  const unreadableLines: string[] = [];

  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;

    const match = VARIABLE_LINE.exec(line);
    if (!match) {
      unreadableLines.push(line);
      continue;
    }

    env[match[1]] = match[2].replace(QUOTED, "$2");
  }

  return { env, unreadableLines };
}

export function isValidPort(port: number): boolean {
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}
