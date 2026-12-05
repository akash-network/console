import "@src/app/providers/jobs.provider";

import { faker } from "@faker-js/faker";
import { afterEach, describe, expect, it, vi } from "bun:test";
import { addDays, subDays } from "date-fns";
import nock from "nock";
import { container } from "tsyringe";

import { TrialStarted } from "@src/billing/events/trial-started";
import { BillingConfigService } from "@src/billing/services/billing-config/billing-config.service";
import { JOB_NAME } from "@src/core";
import { DOMAIN_EVENT_NAME } from "@src/core/services/domain-events/domain-events.service";
import { NOTIFICATIONS_CONFIG } from "@src/notifications/providers/notifications-config.provider";
import { NotificationHandler, NotificationJob } from "@src/notifications/services/notification-handler/notification.handler";
import {
  ReviewTrialSignup,
  ReviewTrialSignupHandler,
  reviewTrialSignupKeyFor
} from "@src/workload-abuse/services/review-trial-signup/review-trial-signup.handler";
import { WorkloadAbuseConfigService } from "@src/workload-abuse/services/workload-abuse-config/workload-abuse-config.service";
import { TrialStartedHandler } from "./trial-started.handler";

import { seedUser, seedUserWithWallet } from "@test/seeders/db/user-with-wallet.seeder";
import { expectJobCompleted, findJobRows, useJobWorkers } from "@test/services/job-queue-harness";

const NOTIFICATION_PATH = "/internal/v1/jobs/notification";
const SIGNED_UP_DAYS_BEFORE_TRIAL = 40;
const REVIEW_WINDOW_MINUTES = 45;

const jobWorkers = useJobWorkers(() => [
  container.resolve(TrialStartedHandler),
  container.resolve(NotificationHandler),
  container.resolve(ReviewTrialSignupHandler)
]);

describe(TrialStartedHandler.name, () => {
  afterEach(() => {
    vi.restoreAllMocks();
    nock.cleanAll();
  });

  it("schedules the whole trial email sequence off the day the trial started, not the day the user signed up", async () => {
    const { userId, trialEndsAt, expirationDays, handle, findNotificationJobs } = await setup();

    await handle();

    const scheduled = await findNotificationJobs(userId);
    expect(scheduled).toEqual([
      { singleton_key: `notification.beforeTrialEnds.${userId}.${expirationDays - 7}`, startAfter: subDays(trialEndsAt, 7) },
      { singleton_key: `notification.beforeTrialEnds.${userId}.${expirationDays - 1}`, startAfter: subDays(trialEndsAt, 1) },
      { singleton_key: `notification.trialEnded.${userId}`, startAfter: trialEndsAt },
      { singleton_key: `notification.afterTrialEnds.${userId}.${expirationDays + 7}`, startAfter: addDays(trialEndsAt, 7) }
    ]);
  });

  it("queues the new trial for review when its device was used by another recent account", async () => {
    const fingerprint = faker.string.hexadecimal({ length: 64 });
    await seedUser({ lastFingerprint: fingerprint, lastActiveAt: new Date() });
    const { userId, handle } = await setup({ lastFingerprint: fingerprint });

    await handle();

    const reviewJobs = await findJobRows(ReviewTrialSignup[JOB_NAME], { data: { userId } });
    expect(reviewJobs.map(row => row.singleton_key)).toEqual([reviewTrialSignupKeyFor(fingerprint)]);
  });

  it("queues no review for a trial on a device no other account used", async () => {
    const { userId, handle } = await setup({ lastFingerprint: faker.string.hexadecimal({ length: 64 }) });

    await handle();

    expect(await findJobRows(ReviewTrialSignup[JOB_NAME], { data: { userId } })).toEqual([]);
  });

  it("sends the welcome email straight away", async () => {
    const { handle, sentNotifications } = await setup();

    await handle();

    expect(sentNotifications()).toHaveLength(1);
  });

  it("still schedules the sequence for a user with no email to welcome", async () => {
    const { userId, handle, findNotificationJobs, sentNotifications } = await setup({ email: null });

    await handle();

    expect(sentNotifications()).toHaveLength(0);
    expect(await findNotificationJobs(userId)).toHaveLength(4);
  });

  it("schedules nothing for a user who no longer exists", async () => {
    const { handle, findNotificationJobs } = await setup();
    const strangerId = faker.string.uuid();

    await handle(strangerId);

    expect(await findNotificationJobs(strangerId)).toHaveLength(0);
  });

  it("schedules nothing for a user whose wallet is gone", async () => {
    const { userId, handle, findNotificationJobs, sentNotifications } = await setup({ hasWallet: false });

    await handle();

    expect(sentNotifications()).toHaveLength(0);
    expect(await findNotificationJobs(userId)).toHaveLength(0);
  });

  async function setup(input: { email?: string | null; hasWallet?: boolean; lastFingerprint?: string } = {}) {
    const { enqueue, startWorkers } = await jobWorkers();
    const billingConfig = container.resolve(BillingConfigService);
    const expirationDays = billingConfig.get("TRIAL_ALLOWANCE_EXPIRATION_DAYS");
    const notificationsBaseUrl = container.resolve(NOTIFICATIONS_CONFIG).NOTIFICATIONS_API_BASE_URL as string;

    const workloadAbuseConfig = container.resolve(WorkloadAbuseConfigService);
    const readWorkloadAbuseConfig = workloadAbuseConfig.get.bind(workloadAbuseConfig);
    const workloadAbuseOverrides: Partial<Record<Parameters<typeof readWorkloadAbuseConfig>[0], unknown>> = {
      WORKLOAD_ABUSE_SIGNUP_REVIEW_WINDOW_MINUTES: REVIEW_WINDOW_MINUTES,
      WORKLOAD_ABUSE_SIGNUP_REVIEW_SLACK_WEBHOOK_URL: undefined
    };
    vi.spyOn(workloadAbuseConfig, "get").mockImplementation((key =>
      key in workloadAbuseOverrides ? workloadAbuseOverrides[key] : readWorkloadAbuseConfig(key)) as typeof workloadAbuseConfig.get);

    const trialStartedAt = new Date();
    const userInput = {
      email: input.email === undefined ? faker.internet.email() : input.email,
      createdAt: subDays(trialStartedAt, SIGNED_UP_DAYS_BEFORE_TRIAL),
      lastFingerprint: input.lastFingerprint ?? null
    };
    const user =
      input.hasWallet === false
        ? await seedUser(userInput)
        : (await seedUserWithWallet({ user: userInput, isTrialing: true, activatedAt: trialStartedAt })).user;

    const sent: unknown[] = [];
    nock(notificationsBaseUrl)
      .persist()
      .post(NOTIFICATION_PATH)
      .reply(function reply(this: nock.ReplyFnContext, _uri, body) {
        sent.push(body);

        return [201, {}];
      });

    async function findNotificationJobs(userId: string) {
      const rows = await findJobRows(NotificationJob[JOB_NAME], { singletonKeyLike: `%.${userId}%` });

      return rows
        .map(row => ({ singleton_key: row.singleton_key, startAfter: new Date(row.start_after) }))
        .sort((a, b) => a.startAfter.getTime() - b.startAfter.getTime());
    }

    return {
      userId: user.id,
      expirationDays,
      trialEndsAt: addDays(trialStartedAt, expirationDays),
      sentNotifications: () => sent,
      findNotificationJobs,
      handle: async (userId: string = user.id) => {
        await enqueue(new TrialStarted({ userId }));
        await startWorkers();
        await expectJobCompleted(TrialStarted[DOMAIN_EVENT_NAME], { data: { userId } });
      }
    };
  }
});
