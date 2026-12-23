export const BLOCKS_PER_PAGE = 25;

/** Reads a block height as people type or link it, thousands separators included. */
export function parseBlockHeight(text: string | undefined) {
  const digits = text?.trim().replace(/(?<=\d),(?=\d{3})/g, "") ?? "";
  const height = Number(digits);

  return /^\d+$/.test(digits) && height > 0 && Number.isSafeInteger(height) ? height : undefined;
}

/** A page is named by the height its blocks are below; the newest page has no such height, so it keeps following the chain. */
export function newerPageBefore(before: number, latestHeight: number | undefined) {
  const newerBefore = before + BLOCKS_PER_PAGE;

  return latestHeight !== undefined && newerBefore > latestHeight ? undefined : newerBefore;
}

/** Undefined on the last page, which ends at the first block the indexer has. */
export function olderPageBefore(blocks: { height: number }[]) {
  const oldest = blocks[BLOCKS_PER_PAGE - 1]?.height;

  return oldest !== undefined && oldest > 1 ? oldest : undefined;
}
