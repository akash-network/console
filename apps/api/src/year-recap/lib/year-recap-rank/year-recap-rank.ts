/** Where a deployment count stands among everyone's, as the percentage of builders at or above it by position; ties share the best position. */
export function topPercentOf(deploymentCounts: number[], deployments: number): number {
  const position = deploymentCounts.filter(count => count > deployments).length + 1;

  return (position / deploymentCounts.length) * 100;
}
