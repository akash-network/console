import { faker } from "@faker-js/faker";
import nock from "nock";
import { container } from "tsyringe";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import { BillingConfigService } from "@src/billing/services/billing-config/billing-config.service";
import { JOB_NAME } from "@src/core";
import { ExecutionContextService } from "@src/core/services/execution-context/execution-context.service";
import type { AppContext } from "@src/core/types/app-context";
import { AccountStatusEventRepository } from "@src/user/repositories/account-status-event/account-status-event.repository";
import { UserRepository } from "@src/user/repositories/user/user.repository";
import { AccountStatusChangedHandler } from "@src/user/services/account-status-changed/account-status-changed.handler";
import { AccountStatusChanged, accountStatusChangedKeyFor } from "@src/user/services/account-status-changed/account-status-changed.job";
import { SanctionedRegionScreeningService } from "@src/user/services/sanctioned-region-screening/sanctioned-region-screening.service";
import { UserConfigService } from "@src/user/services/user-config/user-config.service";
import { AlertSanctionedRegionAccessHandler } from "./sanctioned-region-alert.handler";
import { AlertSanctionedRegionAccess, alertSanctionedRegionAccessKeyFor } from "./sanctioned-region-alert.job";

import { seedUser } from "@test/seeders/db/user-with-wallet.seeder";
import { expectJobCompleted, findJobRows, useJobWorkers } from "@test/services/job-queue-harness";

const SLACK_ORIGIN = "https://hooks.slack.test";
const SLACK_PATH = "/services/T000/B000/sanctions";
const CONSOLE_ADMIN_URL = "https://console-admin.example.com";
const IRANIAN_IP = "5.160.0.1";

const jobWorkers = useJobWorkers(() => [container.resolve(AlertSanctionedRegionAccessHandler), container.resolve(AccountStatusChangedHandler)]);

describe(AlertSanctionedRegionAccessHandler.name, () => {
  afterEach(() => {
    vi.restoreAllMocks();
    nock.cleanAll();
  });

  it("suspends an account signing in from a sanctioned country, records why, queues its fan-out and alerts once", async () => {
    const { signIn, startWorkers, slackPostsAbout, findUser, findEvents } = await setup({ mode: "enforce" });
    const user = await seedUser({ userId: faker.string.uuid(), email: faker.internet.email().toLowerCase() });

    const screened = await signIn(user, { countryCode: "IR" });

    expect(screened.accountStatus).toBe("suspended");
    expect((await findUser(user.id))?.accountStatus).toBe("suspended");
    const [event] = await findEvents(user.id);
    expect(event).toMatchObject({
      action: "suspend",
      actorEmail: "system",
      actorName: "Console",
      userReason: "Your account is under review.",
      internalNote: `Suspended automatically at sign-in from sanctioned region IR (IP ${IRANIAN_IP}). Hold refunds until cleared.`,
      options: {
        closeDeployments: true,
        sanctionedRegionAccess: { ip: IRANIAN_IP, countryCode: "IR", regionCode: null, matchedCode: "IR", checkpoint: "sign_in" }
      }
    });
    expect(await findJobRows(AccountStatusChanged[JOB_NAME], { singletonKey: accountStatusChangedKeyFor(event.id) })).toHaveLength(1);

    await signIn(user, { countryCode: "IR" });
    await startWorkers();
    await expectJobCompleted(AlertSanctionedRegionAccess[JOB_NAME], { singletonKey: alertSanctionedRegionAccessKeyFor(user.id) });

    expect(await findEvents(user.id)).toHaveLength(1);
    const slackPosts = slackPostsAbout(user.id);
    expect(slackPosts).toHaveLength(1);
    expect(slackPosts[0].text.split("\n").slice(0, 4)).toEqual([
      ":rotating_light: *Account suspended: access from a sanctioned region*",
      `${user.email} · <${CONSOLE_ADMIN_URL}/users/${user.id}|Admin>`,
      `User ID: ${user.id}`,
      `IP: ${IRANIAN_IP} · Location: IR (matched IR)`
    ]);
  });

  it("matches a sanctioned subdivision from the visitor's region", async () => {
    const { signIn, findUser } = await setup({ mode: "enforce" });
    const user = await seedUser({ userId: faker.string.uuid(), email: faker.internet.email().toLowerCase() });

    await signIn(user, { countryCode: "UA", regionCode: "14" });

    expect((await findUser(user.id))?.accountStatus).toBe("suspended");
  });

  it("leaves an account active in report mode and alerts at most once a day", async () => {
    const { signIn, startWorkers, slackPostsAbout, findUser, findEvents } = await setup({ mode: "report" });
    const user = await seedUser({ userId: faker.string.uuid(), email: faker.internet.email().toLowerCase() });

    await signIn(user, { countryCode: "CU" });
    await signIn(user, { countryCode: "CU" });

    expect(await findJobRows(AlertSanctionedRegionAccess[JOB_NAME], { singletonKey: alertSanctionedRegionAccessKeyFor(user.id) })).toHaveLength(1);
    await startWorkers();
    await expectJobCompleted(AlertSanctionedRegionAccess[JOB_NAME], { singletonKey: alertSanctionedRegionAccessKeyFor(user.id) });

    expect((await findUser(user.id))?.accountStatus).toBe("active");
    expect(await findEvents(user.id)).toEqual([]);
    expect(slackPostsAbout(user.id).map(post => post.text.split("\n")[0])).toEqual([
      ":warning: *Access from a sanctioned region (report mode, no action taken)*"
    ]);
  });

  it("leaves an account signing in from elsewhere alone", async () => {
    const { signIn, findUser } = await setup({ mode: "enforce" });
    const user = await seedUser({ userId: faker.string.uuid(), email: faker.internet.email().toLowerCase() });

    await signIn(user, { countryCode: "UA", regionCode: "30" });

    expect((await findUser(user.id))?.accountStatus).toBe("active");
    expect(await findJobRows(AlertSanctionedRegionAccess[JOB_NAME], { singletonKey: alertSanctionedRegionAccessKeyFor(user.id) })).toEqual([]);
  });

  it("completes without posting while no webhook is configured", async () => {
    const { signIn, startWorkers, slackPostsAbout } = await setup({ mode: "enforce", webhookUrl: undefined });
    const user = await seedUser({ userId: faker.string.uuid(), email: faker.internet.email().toLowerCase() });

    await signIn(user, { countryCode: "KP" });
    await startWorkers();
    await expectJobCompleted(AlertSanctionedRegionAccess[JOB_NAME], { singletonKey: alertSanctionedRegionAccessKeyFor(user.id) });

    expect(slackPostsAbout(user.id)).toEqual([]);
  });

  it("names the account by id when it was deleted before the alert ran", async () => {
    const { enqueue, startWorkers, slackPostsAbout } = await setup({ mode: "enforce" });
    const deletedUserId = faker.string.uuid();

    await enqueue(
      new AlertSanctionedRegionAccess({
        userId: deletedUserId,
        access: { ip: IRANIAN_IP, countryCode: "IR", regionCode: null, matchedCode: "IR", checkpoint: "checkout" },
        outcome: "suspended",
        detectedAt: new Date().toISOString()
      }),
      { singletonKey: alertSanctionedRegionAccessKeyFor(deletedUserId) }
    );
    await startWorkers();
    await expectJobCompleted(AlertSanctionedRegionAccess[JOB_NAME], { singletonKey: alertSanctionedRegionAccessKeyFor(deletedUserId) });

    expect(slackPostsAbout(deletedUserId)[0].text.split("\n")[1]).toBe(`${deletedUserId} · <${CONSOLE_ADMIN_URL}/users/${deletedUserId}|Admin>`);
  });

  async function setup(input: { mode: "report" | "enforce"; webhookUrl?: string }) {
    const { enqueue, startWorkers } = await jobWorkers();
    vi.spyOn(container.resolve(AccountStatusChangedHandler), "handle").mockResolvedValue();

    const userConfig = container.resolve(UserConfigService);
    const readUserConfig = userConfig.get.bind(userConfig);
    const userOverrides: Partial<Record<Parameters<typeof readUserConfig>[0], unknown>> = {
      SANCTIONED_REGION_SCREENING_MODE: input.mode,
      SANCTIONED_REGION_SLACK_WEBHOOK_URL: "webhookUrl" in input ? input.webhookUrl : `${SLACK_ORIGIN}${SLACK_PATH}`
    };
    vi.spyOn(userConfig, "get").mockImplementation((key => (key in userOverrides ? userOverrides[key] : readUserConfig(key))) as typeof userConfig.get);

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

    const executionContextService = container.resolve(ExecutionContextService);
    const screeningService = container.resolve(SanctionedRegionScreeningService);
    const signIn = async (user: Awaited<ReturnType<typeof seedUser>>, location: { countryCode: string; regionCode?: string }) =>
      await executionContextService.runWithContext(async () => {
        executionContextService.set(
          "HTTP_CONTEXT",
          mock<AppContext>({
            var: { clientInfo: { ip: IRANIAN_IP, userAgent: undefined, fingerprint: undefined, location: { regionCode: undefined, ...location } } }
          })
        );
        const current = await container.resolve(UserRepository).findById(user.id);

        return await screeningService.screen(current!, "sign_in");
      });

    return {
      enqueue,
      startWorkers,
      slackPostsAbout: (userId: string) => slackPosts.filter(post => post.text.includes(`User ID: ${userId}`)),
      signIn,
      findUser: (id: string) => container.resolve(UserRepository).findById(id),
      findEvents: async (userId: string) => (await container.resolve(AccountStatusEventRepository).find({ userId })) ?? []
    };
  }
});
