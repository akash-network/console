import { faker } from "@faker-js/faker";
import { describe, expect, it } from "bun:test";
import { subHours } from "date-fns";
import { container } from "tsyringe";

import { UserRepository } from "@src/user/repositories";
import { WorkloadAbuseDetectionRepository } from "./workload-abuse-detection.repository";

describe(WorkloadAbuseDetectionRepository.name, () => {
  describe("findRecentDetectedTargets", () => {
    it("lists each deployment with a confirmed detection inside the window once", async () => {
      const { repository, walletId, createDetection } = await setup();
      await createDetection({ dseq: "1", verdict: "hard" });
      await createDetection({ dseq: "1", verdict: "hard" });
      await createDetection({ dseq: "2", verdict: "soft" });
      await createDetection({ dseq: "3", verdict: "hard", createdAt: subHours(new Date(), 30) });

      const targets = await repository.findRecentDetectedTargets({ since: subHours(new Date(), 26) });

      expect(targets.filter(target => target.walletId === walletId)).toEqual([{ walletId, dseq: "1" }]);
    });

    it("lists a deployment confirmed by repeated behaviour alongside the rest", async () => {
      const { repository, walletId, createDetection } = await setup();
      await createDetection({ dseq: "1", verdict: "behavioural" });

      const targets = await repository.findRecentDetectedTargets({ since: subHours(new Date(), 26) });

      expect(targets.filter(target => target.walletId === walletId)).toEqual([{ walletId, dseq: "1" }]);
    });
  });

  describe("markWalletEnforced", () => {
    it("settles every confirmed detection of the wallet and leaves the rest alone", async () => {
      const { repository, walletId, createDetection } = await setup();
      const { walletId: otherWalletId, createDetection: createOtherDetection } = await setup();
      const detected = await createDetection({ dseq: "1", verdict: "hard" });
      const failed = await createDetection({ dseq: "2", verdict: "hard", action: "enforcement_failed" });
      const soft = await createDetection({ dseq: "3", verdict: "soft" });
      const other = await createOtherDetection({ dseq: "4", verdict: "hard" });

      await repository.markWalletEnforced(walletId);

      const actions = await Promise.all([detected, failed, soft, other].map(async detection => (await repository.findById(detection.id))?.action));
      expect(actions).toEqual(["enforced", "enforced", "detected", "detected"]);
      expect(otherWalletId).not.toBe(walletId);
    });

    it("settles a detection confirmed by repeated behaviour alongside the rest", async () => {
      const { repository, walletId, createDetection } = await setup();
      const behavioural = await createDetection({ dseq: "1", verdict: "behavioural", action: "enforcing" });

      await repository.markWalletEnforced(walletId);

      expect((await repository.findById(behavioural.id))?.action).toBe("enforced");
    });
  });

  describe("hasEnforcedSignatureMatchByAnotherMailbox", () => {
    it.each([
      { label: "on the domain", caughtEmail: (domain: string) => `first@${domain}` },
      { label: "on a subdomain of the domain", caughtEmail: (domain: string) => `first@eu.mail.${domain}` }
    ])("answers true for an enforced detection of another mailbox $label", async ({ caughtEmail }) => {
      const domain = uniqueDomain();
      const { repository, createDetection, createUser } = await setup({ email: caughtEmail(domain) });
      await createDetection({ dseq: "1", verdict: "hard", action: "enforced" });
      const triggering = await createUser(`second@${domain}`);

      await expect(repository.hasEnforcedSignatureMatchByAnotherMailbox(domain, triggering.id)).resolves.toBe(true);
    });

    it("answers false for a detection of the same mailbox under a plus tag", async () => {
      const domain = uniqueDomain();
      const { repository, createDetection, createUser } = await setup({ email: `miner@${domain}` });
      await createDetection({ dseq: "1", verdict: "hard", action: "enforced" });
      const triggering = await createUser(`Miner+2@${domain}`);

      await expect(repository.hasEnforcedSignatureMatchByAnotherMailbox(domain, triggering.id)).resolves.toBe(false);
    });

    it("answers false for a detection on a domain that merely contains the domain", async () => {
      const domain = uniqueDomain();
      const { repository, createDetection, createUser } = await setup({ email: `first@x${domain}` });
      await createDetection({ dseq: "1", verdict: "hard", action: "enforced" });
      const triggering = await createUser(`second@${domain}`);

      await expect(repository.hasEnforcedSignatureMatchByAnotherMailbox(domain, triggering.id)).resolves.toBe(false);
    });

    it("answers false for a detection that was not enforced", async () => {
      const domain = uniqueDomain();
      const { repository, createDetection, createUser } = await setup({ email: `first@${domain}` });
      await createDetection({ dseq: "1", verdict: "hard", action: "detected" });
      const triggering = await createUser(`second@${domain}`);

      await expect(repository.hasEnforcedSignatureMatchByAnotherMailbox(domain, triggering.id)).resolves.toBe(false);
    });
  });

  function uniqueDomain() {
    return `${faker.string.alphanumeric(16).toLowerCase()}.com`;
  }

  async function setup(input?: { email?: string }) {
    const userRepository = container.resolve(UserRepository);
    const repository = container.resolve(WorkloadAbuseDetectionRepository);
    const user = await userRepository.create({ userId: faker.string.uuid(), email: input?.email });
    const walletId = faker.number.int({ min: 1, max: 1_000_000_000 });

    async function createDetection(input: {
      dseq: string;
      verdict: "hard" | "soft" | "proxy" | "behavioural";
      action?: "detected" | "enforcing" | "enforced" | "enforcement_failed";
      createdAt?: Date;
    }) {
      return repository.create({
        userId: user.id,
        walletId,
        dseq: input.dseq,
        provider: "akash1provider",
        verdict: input.verdict,
        probeStatus: "probed",
        signals: [],
        evidenceExcerpt: "",
        action: input.action,
        createdAt: input.createdAt
      });
    }

    async function createUser(email: string) {
      return await userRepository.create({ userId: faker.string.uuid(), email });
    }

    return { repository, walletId, createDetection, createUser };
  }
});
