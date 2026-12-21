/** Builders with the same count share the best position among them. */
export function rankAmong(deploymentCounts: number[]): (deployments: number) => number {
  const descending = [...deploymentCounts].sort((a, b) => b - a);

  return deployments => ((countAbove(descending, deployments) + 1) / descending.length) * 100;
}

function countAbove(descending: number[], deployments: number): number {
  let low = 0;
  let high = descending.length;

  while (low < high) {
    const middle = (low + high) >>> 1;
    if (descending[middle] > deployments) low = middle + 1;
    else high = middle;
  }

  return low;
}
