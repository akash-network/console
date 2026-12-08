import type { DeploymentInfo } from "@akashnetwork/http-sdk";
import { faker } from "@faker-js/faker";

export const generateDeploymentBalanceResponse = ({
  funds = [{ denom: "uakt", amount: faker.number.int({ min: 0, max: 10000 }) }],
  settledAt = faker.number.int({ min: 1, max: 1000 }),
  state = "active"
}: {
  funds: { denom: string; amount: number }[];
  state: "active" | "closed";
  settledAt?: number;
}): DeploymentInfo => {
  const owner = faker.string.alphanumeric(44);
  const dseq = String(faker.number.int({ min: 1, max: 1_000_000 }));

  return {
    deployment: {
      id: { owner, dseq },
      state,
      hash: faker.string.hexadecimal({ length: 64, prefix: "" }),
      created_at: String(faker.number.int({ min: 1, max: 1_000_000 }))
    },
    groups: [],
    escrow_account: {
      id: { scope: "deployment", xid: `${owner}/${dseq}` },
      state: {
        owner,
        state: "open",
        transferred: [],
        settled_at: String(settledAt),
        funds: funds.map(({ denom, amount }) => ({ denom, amount: String(amount) })),
        deposits: []
      }
    }
  };
};
