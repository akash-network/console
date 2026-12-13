export function parseBalance(raw: string | null): number {
  const normalized = (raw ?? "").replace(/[^\d.-]/g, "");
  const value = Number.parseFloat(normalized);

  if (!Number.isFinite(value)) {
    throw new Error(`Unable to parse balance from "${raw}"`);
  }

  return value;
}
