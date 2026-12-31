import "@src/app/providers/jobs.provider";

import { faker } from "@faker-js/faker";
import { container } from "tsyringe";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ActivateTrial } from "@src/billing/events/activate-trial";
import { FollowUpTrialActivation } from "@src/billing/events/follow-up-trial-activation";
import { ActivateTrialHandler } from "@src/billing/services/activate-trial/activate-trial.handler";
import { TrialActivationJobService } from "@src/billing/services/trial-activation-job/trial-activation-job.service";
import { JOB_NAME } from "@src/core";
import { FollowUpTrialActivationHandler } from "./follow-up-trial-activation.handler";

import { seedUser, seedUserWithWallet } from "@test/seeders/db/user-with-wallet.seeder";
import { deleteQueuedJobs, expectJobCompleted, findJobRows, useJobWorkers } from "@test/services/job-queue-harness";

const jobWorkers = useJobWorkers(() => [container.resolve(FollowUpTrialActivationHandler), container.resolve(ActivateTrialHandler)]);

describe(FollowUpTrialActivationHandler.name, () => {
  afterEach(async () => {
    vi.restoreAllMocks();
    await deleteQueuedJobs(FollowUpTrialActivation[JOB_NAME]);
  });

  it("follows a requested activation up a minute later", async () => {
    const { user, requestActivation, findFollowUps } = await setup();

    await requestActivation(user.id);
    await requestActivation(user.id);

    const [followUp, ...others] = await findFollowUps(user.id);
    expect(others).toEqual([]);
    expect(followUp).toMatchObject({ state: "created", data: { userId: user.id, attempt: 1 } });
    expect(Date.parse(followUp.start_after) - Date.parse((followUp.data as { requestedAt: string }).requestedAt)).toBeGreaterThan(50_000);
  });

  it("asks for another attempt and follows up again while the trial is still not activated", async () => {
    const { user, runFollowUp, findFollowUps, findActivations } = await setup();

    await runFollowUp(user.id);

    expect(await findActivations(user.id)).toEqual([expect.objectContaining({ retry_limit: 0 })]);
    expect(await findFollowUps(user.id, "created")).toEqual([expect.objectContaining({ data: expect.objectContaining({ attempt: 2 }) })]);
  });

  it("asks for nothing once the trial is activated", async () => {
    const { runFollowUp, findFollowUps, findActivations } = await setup();
    const { user } = await seedUserWithWallet({ isTrialing: true, activatedAt: new Date() });

    await runFollowUp(user.id);

    expect(await findActivations(user.id)).toEqual([]);
    expect(await findFollowUps(user.id, "created")).toEqual([]);
  });

  it("asks for nothing once the trial was refused", async () => {
    const { runFollowUp, findFollowUps, findActivations } = await setup();
    const user = await seedUser({ userId: faker.string.uuid(), emailVerified: true, trialUnavailableAt: new Date() });

    await runFollowUp(user.id);

    expect(await findActivations(user.id)).toEqual([]);
    expect(await findFollowUps(user.id, "created")).toEqual([]);
  });

  async function setup() {
    const { enqueue, startWorkers } = await jobWorkers();
    const user = await seedUser({ userId: faker.string.uuid(), emailVerified: true });
    vi.spyOn(container.resolve(ActivateTrialHandler), "handle").mockResolvedValue();

    return {
      user,
      requestActivation: (userId: string) => container.resolve(TrialActivationJobService).schedule(userId),
      runFollowUp: async (userId: string) => {
        await enqueue(new FollowUpTrialActivation({ userId, requestedAt: new Date(Date.now() - 60_000).toISOString(), attempt: 1 }), {
          singletonKey: `${FollowUpTrialActivation.name}.${userId}`
        });
        await startWorkers();
        await expectJobCompleted(FollowUpTrialActivation[JOB_NAME], { data: { userId, attempt: "1" } });
      },
      findFollowUps: (userId: string, state?: string) => findJobRows(FollowUpTrialActivation[JOB_NAME], { data: { userId }, state }),
      findActivations: (userId: string) => findJobRows(ActivateTrial[JOB_NAME], { data: { userId } })
    };
  }
});
