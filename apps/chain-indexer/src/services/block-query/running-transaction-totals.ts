interface CountedBlock {
  transactionCount: number;
}

/** Blocks arrive newest first, so each older block's running total is the newer one's less the newer block's own transactions. */
export function withRunningTransactionTotals<Block extends CountedBlock>(
  blocksNewestFirst: Block[],
  totalAtNewest: number
): Array<Block & { totalTransactionCount: number }> {
  let total = totalAtNewest;
  return blocksNewestFirst.map(block => {
    const listed = { ...block, totalTransactionCount: total };
    total -= block.transactionCount;
    return listed;
  });
}
