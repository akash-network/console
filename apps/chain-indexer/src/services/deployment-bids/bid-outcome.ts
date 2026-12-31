import type { BidOutcome, DeploymentBid } from "@src/http-schemas/deployment-bids.schema";

/** A bid closes along with its lease, so once both have closed only the lease row tells the winning bid from the losing ones. */
export function toBidOutcome(state: DeploymentBid["state"], leased: boolean): BidOutcome {
  if (leased || state === "active") {
    return "won";
  }
  return state === "open" ? "open" : "lost";
}
