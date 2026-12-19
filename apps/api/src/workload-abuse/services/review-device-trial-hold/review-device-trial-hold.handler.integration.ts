import { faker } from "@faker-js/faker";
import { afterEach, describe, expect, it, vi } from "bun:test";
import { subDays } from "date-fns";
import nock from "nock";
import { container } from "tsyringe";

import { BillingConfigService } from "@src/billing/services/billing-config/billing-config.service";
import { JOB_NAME } from "@src/core";
import type { UserOutput } from "@src/user/repositories";
import { TrialSignupHoldService } from "@src/workload-abuse/services/trial-signup-hold/trial-signup-hold.service";
import { WorkloadAbuseConfigService } from "@src/workload-abuse/services/workload-abuse-config/workload-abuse-config.service";
import { ReviewDeviceTrialHold, ReviewDeviceTrialHoldHandler, reviewDeviceTrialHoldKeyFor } from "./review-device-trial-hold.handler";

import { seedUser, seedUserWithWallet } from "@test/seeders/db/user-with-wallet.seeder";
import { expectJobCompleted, findJobRows, useJobWorkers } from "@test/services/job-queue-harness";

const SLACK_ORIGIN = "https://hooks.slack.test";
const SLACK_PATH = "/services/T000/B000/device-trial";
const CONSOLE_ADMIN_URL = "https://console-admin.example.com";

const jobWorkers = useJobWorkers(() => [container.resolve(ReviewDeviceTrialHoldHandler)]);

describe(ReviewDeviceTrialHoldHandler.name, () => {
  afterEach(() => {
    vi.restoreAllMocks();
    nock.cleanAll();
  });

  it("holds a sign-up on a device whose earlier trial account has long been idle and posts that account for review once", async () => {
    const { signUp, seedTrialAccount, isHeld, startWorkers, slackPosts } = await setup();
    const earlier = await seedTrialAccount({ trialGrantedAt: subDays(new Date(), 5), lastActiveAt: subDays(new Date(), 5) });
    const signup = await signUp();

    expect(await isHeld(signup)).toBe(true);
    expect(await isHeld(signup)).toBe(true);
    expect(await findJobRows(ReviewDeviceTrialHold[JOB_NAME], { singletonKey: reviewDeviceTrialHoldKeyFor(signup.id) })).toHaveLength(1);

    await startWorkers();
    await expectJobCompleted(ReviewDeviceTrialHold[JOB_NAME], { singletonKey: reviewDeviceTrialHoldKeyFor(signup.id) });

    expect(slackPosts).toEqual([
      {
        text: [
          ":no_entry: *Trial held for a device that already got a trial*",
          `${signup.email} · <${CONSOLE_ADMIN_URL}/users/${signup.id}|Admin>`,
          "Accounts on this device that got a trial in the last 30 d (1):",
          `• ${earlier.email} · <${CONSOLE_ADMIN_URL}/users/${earlier.id}|Admin>`
        ].join("\n")
      }
    ]);
  });

  it("posts a review for every further sign-up the device makes", async () => {
    const { signUp, seedTrialAccount, isHeld, startWorkers, slackPosts } = await setup();
    await seedTrialAccount({ trialGrantedAt: subDays(new Date(), 5) });
    const second = await signUp();
    const third = await signUp();

    expect(await isHeld(second)).toBe(true);
    expect(await isHeld(third)).toBe(true);

    await startWorkers();
    await expectJobCompleted(ReviewDeviceTrialHold[JOB_NAME], { singletonKey: reviewDeviceTrialHoldKeyFor(second.id) });
    await expectJobCompleted(ReviewDeviceTrialHold[JOB_NAME], { singletonKey: reviewDeviceTrialHoldKeyFor(third.id) });

    expect(slackPosts.map(post => post.text.split("\n")[1]).sort()).toEqual(
      [second, third].map(account => `${account.email} · <${CONSOLE_ADMIN_URL}/users/${account.id}|Admin>`).sort()
    );
  });

  it("grants the trial once the device's earlier trial has left the window", async () => {
    const { signUp, seedTrialAccount, isHeld } = await setup();
    await seedTrialAccount({ trialGrantedAt: subDays(new Date(), 31) });
    const signup = await signUp();

    expect(await isHeld(signup)).toBe(false);
    expect(await findJobRows(ReviewDeviceTrialHold[JOB_NAME], { singletonKey: reviewDeviceTrialHoldKeyFor(signup.id) })).toEqual([]);
  });

  it("grants the trial on a device whose other account never got one", async () => {
    const { signUp, isHeld } = await setup();
    await signUp();
    const signup = await signUp();

    expect(await isHeld(signup)).toBe(false);
  });

  it("grants the trial and queues nothing in report mode", async () => {
    const { signUp, seedTrialAccount, isHeld } = await setup({ mode: "report" });
    await seedTrialAccount({ trialGrantedAt: subDays(new Date(), 5) });
    const signup = await signUp();

    expect(await isHeld(signup)).toBe(false);
    expect(await findJobRows(ReviewDeviceTrialHold[JOB_NAME], { singletonKey: reviewDeviceTrialHoldKeyFor(signup.id) })).toEqual([]);
  });

  it("completes without posting when the account was deleted before its review ran", async () => {
    const { enqueue, startWorkers, slackPosts } = await setup();
    const deletedUserId = faker.string.uuid();

    await enqueue(new ReviewDeviceTrialHold({ userId: deletedUserId, windowDays: 30 }), { singletonKey: reviewDeviceTrialHoldKeyFor(deletedUserId) });
    await startWorkers();
    await expectJobCompleted(ReviewDeviceTrialHold[JOB_NAME], { singletonKey: reviewDeviceTrialHoldKeyFor(deletedUserId) });

    expect(slackPosts).toEqual([]);
  });

  it("completes without posting when the device's earlier trial account is gone by the time its review runs", async () => {
    const { signUp, enqueue, startWorkers, slackPosts } = await setup();
    const signup = await signUp();

    await enqueue(new ReviewDeviceTrialHold({ userId: signup.id, windowDays: 30 }), { singletonKey: reviewDeviceTrialHoldKeyFor(signup.id) });
    await startWorkers();
    await expectJobCompleted(ReviewDeviceTrialHold[JOB_NAME], { singletonKey: reviewDeviceTrialHoldKeyFor(signup.id) });

    expect(slackPosts).toEqual([]);
  });

  it("completes without posting while no review webhook is configured", async () => {
    const { signUp, seedTrialAccount, isHeld, startWorkers, slackPosts } = await setup({ webhookUrl: undefined });
    await seedTrialAccount({ trialGrantedAt: subDays(new Date(), 5) });
    const signup = await signUp();

    expect(await isHeld(signup)).toBe(true);
    await startWorkers();
    await expectJobCompleted(ReviewDeviceTrialHold[JOB_NAME], { singletonKey: reviewDeviceTrialHoldKeyFor(signup.id) });

    expect(slackPosts).toEqual([]);
  });

  async function setup(input: { mode?: "report" | "enforce"; webhookUrl?: string } = {}) {
    const { enqueue, startWorkers } = await jobWorkers();
    const fingerprint = faker.string.hexadecimal({ length: 64 });

    const workloadAbuseConfig = container.resolve(WorkloadAbuseConfigService);
    const readWorkloadAbuseConfig = workloadAbuseConfig.get.bind(workloadAbuseConfig);
    const workloadAbuseOverrides: Partial<Record<Parameters<typeof readWorkloadAbuseConfig>[0], unknown>> = {
      WORKLOAD_ABUSE_SIGNUP_HOLD_MODE: "off",
      WORKLOAD_ABUSE_GENERATED_EMAIL_TAG_HOLD_MODE: "off",
      WORKLOAD_ABUSE_REFUSED_SIGNUP_HOLD_MODE: "off",
      WORKLOAD_ABUSE_EMAIL_DOMAIN_HOLD_MODE: "off",
      WORKLOAD_ABUSE_SHARED_MAIL_PROVIDER_HOLD_MODE: "off",
      WORKLOAD_ABUSE_NEW_EMAIL_DOMAIN_HOLD_MODE: "off",
      WORKLOAD_ABUSE_DEVICE_TRIAL_HOLD_MODE: input.mode ?? "enforce",
      WORKLOAD_ABUSE_DEVICE_TRIAL_HOLD_WINDOW_DAYS: 30,
      WORKLOAD_ABUSE_SIGNUP_REVIEW_SLACK_WEBHOOK_URL: "webhookUrl" in input ? input.webhookUrl : `${SLACK_ORIGIN}${SLACK_PATH}`
    };
    vi.spyOn(workloadAbuseConfig, "get").mockImplementation((key =>
      key in workloadAbuseOverrides ? workloadAbuseOverrides[key] : readWorkloadAbuseConfig(key)) as typeof workloadAbuseConfig.get);

    const billingConfig = container.resolve(BillingConfigService);
    const readBillingConfig = billingConfig.get.bind(billingConfig);
    vi.spyOn(billingConfig, "get").mockImplementation((key =>
      key === "CONSOLE_ADMIN_URL" ? CONSOLE_ADMIN_URL : readBillingConfig(key)) as typeof billingConfig.get);

    const slackPosts: { text: string }[] = [];
    nock(SLACK_ORIGIN)
      .post(SLACK_PATH, body => {
        slackPosts.push(body);
        return true;
      })
      .reply(200, "ok")
      .persist();

    const holdService = container.resolve(TrialSignupHoldService);
    const newAccount = () => ({ userId: faker.string.uuid(), email: faker.internet.email().toLowerCase(), lastFingerprint: fingerprint });

    return {
      enqueue,
      startWorkers,
      slackPosts,
      signUp: () => seedUser({ ...newAccount(), lastActiveAt: new Date() }),
      seedTrialAccount: async ({ trialGrantedAt, lastActiveAt = trialGrantedAt }: { trialGrantedAt: Date; lastActiveAt?: Date }) =>
        (await seedUserWithWallet({ user: { ...newAccount(), lastActiveAt }, isTrialing: true, activatedAt: trialGrantedAt })).user,
      isHeld: (user: UserOutput) => holdService.isHeld(user)
    };
  }
});
