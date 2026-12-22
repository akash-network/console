import { faker } from "@faker-js/faker";
import nock from "nock";
import { container } from "tsyringe";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { CHAIN_DB } from "@src/chain";
import { JOB_NAME } from "@src/core";
import { DeploymentConfigService } from "@src/deployment/services/deployment-config/deployment-config.service";
import { NOTIFICATIONS_CONFIG } from "@src/notifications/providers/notifications-config.provider";
import { PromotionalNotificationService } from "@src/notifications/services/promotional-notification/promotional-notification.service";
import { YearRecapSendRepository } from "@src/year-recap/repositories/year-recap-send/year-recap-send.repository";
import { SendYearRecapHandler } from "./send-year-recap.handler";
import { SendYearRecap, sendYearRecapKeyFor } from "./send-year-recap.job";

import { createAkashAddress } from "@test/seeders";
import { seedRecapYear } from "@test/seeders/db/recap-year.seeder";
import { seedUserWithWallet } from "@test/seeders/db/user-with-wallet.seeder";
import { deleteCompletedJobs, expectJobCompleted, findJobRows, useJobWorkers } from "@test/services/job-queue-harness";

const NOTIFICATION_PATH = "/internal/v1/jobs/notification";
const JOB = SendYearRecap[JOB_NAME];
const UNSUBSCRIBE_SECRET = faker.string.alphanumeric(32);

const jobWorkers = useJobWorkers(() => [container.resolve(SendYearRecapHandler)]);

type SentNotification = {
  userId: string | undefined;
  body: { notificationId: string; recipient: string; payload: { summary: string; html: string }; unsubscribe?: { url: string } };
};

describe(SendYearRecapHandler.name, () => {
  beforeAll(async () => {
    vi.stubEnv("EMAIL_UNSUBSCRIBE_SECRET", UNSUBSCRIBE_SECRET);
    await container.resolve(CHAIN_DB).authenticate();
  });

  afterAll(() => {
    vi.unstubAllEnvs();
  });

  afterEach(() => {
    nock.cleanAll();
    vi.restoreAllMocks();
  });

  it("emails a builder the recap of what their wallet did on chain, with the standing the job carries", async () => {
    const { person, address, recapYear, answerNotifications, sendRecap } = await setup({ username: "alex" });
    const deployment = await recapYear.deployment(address, recapYear.at("03-01T00:00"));
    await recapYear.deployment(address, recapYear.at("03-02T00:00"));
    await recapYear.deployment(address, recapYear.at("10-09T00:00"));
    await recapYear.lease(deployment, { createdAt: recapYear.at("03-01T00:00"), closedAt: recapYear.at("03-11T00:00"), cpuUnits: 4000 });
    await recapYear.bid(address, recapYear.at("03-01T00:00"));
    const notifications = answerNotifications();

    await sendRecap({ builders: 20845, topPercent: 12 });

    const consoleUrl = container.resolve(DeploymentConfigService).get("DEPLOY_WEB_BASE_URL");
    expect(notifications).toEqual([
      {
        userId: person.id,
        body: expect.objectContaining({
          notificationId: `yearRecap.${recapYear.year}.${person.id}`,
          recipient: person.email,
          payload: expect.objectContaining({ summary: `Your ${recapYear.year} on Akash Console` }),
          unsubscribe: expect.objectContaining({ url: expect.stringContaining("/unsubscribe?token=") })
        })
      }
    ]);
    const { html } = notifications[0].body.payload;
    expect(html).toContain("Hi alex, here&#39;s your year.");
    expect(html).toContain(">3</h1>");
    expect(html).toContain(">15%</strong> of Console builders");
    expect(html).toMatch(/>10<span[^>]*> days<\/span>/);
    expect(html).toMatch(/>240<span[^>]*> h<\/span>/);
    expect(html).toContain("Biggest deployment");
    expect(html).toContain(">4 vCPU</span>");
    expect(html).toMatch(/>20,845<\/span> builders on Akash Console/);
    const tags = `utm_source=email&amp;utm_medium=email&amp;utm_campaign=year-recap-${recapYear.year}&amp;utm_content=`;
    expect(html).toContain(`<a href="${consoleUrl}/?${tags}open-console" class="cta-link"`);
    expect(html).toContain(`<a href="${consoleUrl}/user/settings?${tags}email-preferences"`);
    expect(html).toContain('<a href="{{unsubscribeUrl}}"');
  });

  it("records the send and emails nobody twice for the same year, however long after the first send the recap is queued again", async () => {
    const { person, address, recapYear, answerNotifications, sendRecap } = await setup();
    await recapYear.deployment(address, recapYear.at("06-01T00:00"));
    const notifications = answerNotifications();
    await sendRecap();
    await deleteCompletedJobs(JOB);

    await sendRecap();

    expect(notifications).toHaveLength(1);
    await expect(container.resolve(YearRecapSendRepository).findSentAt(person.id, recapYear.year)).resolves.toBeInstanceOf(Date);
  });

  it("emails nothing to a builder whose wallet created no deployment in the year", async () => {
    const { address, recapYear, answerNotifications, sendRecap } = await setup();
    await recapYear.deployment(address, recapYear.at("12-15T00:00", -1));
    await recapYear.deployment(createAkashAddress(), recapYear.at("06-01T00:00"));
    const notifications = answerNotifications();

    await sendRecap();

    expect(notifications).toEqual([]);
  });

  it("emails nothing to a builder who opted out of product updates", async () => {
    const { person, address, recapYear, answerNotifications, sendRecap } = await setup({ productUpdatesUnsubscribedAt: new Date() });
    await recapYear.deployment(address, recapYear.at("06-01T00:00"));
    const notifications = answerNotifications();

    await sendRecap();

    expect(notifications).toEqual([]);
    await expect(container.resolve(YearRecapSendRepository).findSentAt(person.id, recapYear.year)).resolves.toBeUndefined();
  });

  it("completes without emailing when the account no longer exists", async () => {
    const { answerNotifications, sendRecap } = await setup();
    const notifications = answerNotifications();

    await sendRecap({ userId: faker.string.uuid() });

    expect(notifications).toEqual([]);
  });

  it("retries rather than send a recap nobody could unsubscribe from", async () => {
    vi.spyOn(container.resolve(PromotionalNotificationService), "send").mockResolvedValue("unsubscribe_unavailable");
    const { person, address, recapYear, answerNotifications, enqueueRecap } = await setup();
    await recapYear.deployment(address, recapYear.at("06-01T00:00"));
    const notifications = answerNotifications();

    await enqueueRecap();

    await vi.waitFor(
      async () => {
        expect(await findJobRows(JOB, { singletonKey: sendYearRecapKeyFor(recapYear.year, person.id), state: "retry" })).toHaveLength(1);
      },
      { timeout: 20_000, interval: 250 }
    );
    expect(notifications).toEqual([]);
    await expect(container.resolve(YearRecapSendRepository).findSentAt(person.id, recapYear.year)).resolves.toBeUndefined();
  });

  async function setup(input: { username?: string; productUpdatesUnsubscribedAt?: Date } = {}) {
    const { enqueue, startWorkers } = await jobWorkers();
    const notificationsBaseUrl = container.resolve(NOTIFICATIONS_CONFIG).NOTIFICATIONS_API_BASE_URL as string;
    const recapYear = seedRecapYear();
    const { user: person, address } = await seedUserWithWallet({
      user: {
        email: faker.internet.email(),
        username: input.username ?? faker.string.alphanumeric(12),
        productUpdatesUnsubscribedAt: input.productUpdatesUnsubscribedAt ?? null
      }
    });

    function answerNotifications() {
      const sent: SentNotification[] = [];
      nock(notificationsBaseUrl)
        .persist()
        .post(NOTIFICATION_PATH)
        .reply(function reply(this: nock.ReplyFnContext, _uri, body) {
          sent.push({ userId: this.req.headers["x-user-id"] as string | undefined, body: body as SentNotification["body"] });
          return [204];
        });

      return sent;
    }

    async function enqueueRecap(overrides: { userId?: string; builders?: number; topPercent?: number } = {}) {
      const userId = overrides.userId ?? person.id;
      await enqueue(new SendYearRecap({ userId, address, year: recapYear.year, builders: overrides.builders ?? 10, topPercent: overrides.topPercent ?? 80 }), {
        singletonKey: sendYearRecapKeyFor(recapYear.year, userId)
      });
      await startWorkers();

      return userId;
    }

    async function sendRecap(overrides: Parameters<typeof enqueueRecap>[0] = {}) {
      const userId = await enqueueRecap(overrides);
      await expectJobCompleted(JOB, { singletonKey: sendYearRecapKeyFor(recapYear.year, userId) });
    }

    return { person, address, recapYear, answerNotifications, enqueueRecap, sendRecap };
  }
});
