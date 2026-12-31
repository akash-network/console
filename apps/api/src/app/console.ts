import { createOtelLogger } from "@akashnetwork/logging/otel";
import { createMongoAbility, type MongoAbility } from "@casl/ability";
import { z } from "@hono/zod-openapi";
import { context, trace } from "@opentelemetry/api";
import { Command } from "commander";
import { once } from "lodash";
import { Err } from "ts-results";
import { container } from "tsyringe";

import { Auth0AccountLinkerService } from "@src/auth/services/auth0-account-linker/auth0-account-linker.service";
import { MasterWalletMintController } from "@src/billing/controllers/master-wallet-mint/master-wallet-mint.controller";
import { WalletController } from "@src/billing/controllers/wallet/wallet.controller";
import { CustomerEmailBackfillService } from "@src/billing/services/customer-email-backfill/customer-email-backfill.service";
import { GpuWinBackCatchUpService } from "@src/billing/services/gpu-win-back-catch-up/gpu-win-back-catch-up.service";
import { ExecutionContextService } from "@src/core/services/execution-context/execution-context.service";
import { FrozenWalletSnapshotService } from "@src/dashboard/services/frozen-wallet-snapshot/frozen-wallet-snapshot.service";
import { TrialCreditSpendBackfillService } from "@src/dashboard/services/trial-credit-spend-backfill/trial-credit-spend-backfill.service";
import { TrialCreditSpendRollupService } from "@src/dashboard/services/trial-credit-spend-rollup/trial-credit-spend-rollup.service";
import { TopUpDeploymentsController } from "@src/deployment/controllers/deployment/top-up-deployments.controller";
import { GpuBotController } from "@src/deployment/controllers/gpu-bot/gpu-bot.controller";
import { LeaseGpuController } from "@src/deployment/controllers/lease-gpu.controller";
import { PullCredentialRotationService } from "@src/git-deployment/services/pull-credential-rotation/pull-credential-rotation.service";
import { GpuMarketPriceService } from "@src/gpu/services/gpu-market-price/gpu-market-price.service";
import { ProviderController } from "@src/provider/controllers/provider/provider.controller";
import { DataKeyRekeyController } from "@src/secret/controllers/data-key-rekey/data-key-rekey.controller";
import { DataKeyRewrapController } from "@src/secret/controllers/data-key-rewrap/data-key-rewrap.controller";
import { TeamSecretsResealController } from "@src/secret/controllers/team-secrets-reseal/team-secrets-reseal.controller";
import { WorkloadAbuseController } from "@src/workload-abuse/controllers/workload-abuse.controller";
import { writeYearRecapPreviews } from "@src/year-recap/lib/year-recap-preview-files/year-recap-preview-files";
import { YearRecapCampaignService } from "@src/year-recap/services/year-recap-send/year-recap-campaign.service";
import { APP_INITIALIZER, ON_APP_START } from "../core/providers/app-initializer";

const program = new Command();

program.name("API Console").description("CLI to run API commands").version("0.0.0");
const tracer = trace.getTracer("API Console");

program
  .command("refill-wallets")
  .description("Refill draining wallets")
  .action(async (options, command) => {
    await executeCliHandler(command.name(), async () => {
      await container.resolve(WalletController).refillWallets();
    });
  });

program
  .command("top-up-deployments")
  .description("Refill deployments with auto top up enabled")
  .option("-d, --dry-run", "Dry run the top up deployments", false)
  .action(async (options, command) => {
    await executeCliHandler(command.name(), async () => {
      await container.resolve(TopUpDeploymentsController).topUpDeployments(options);
    });
  });

program
  .command("mint-act")
  .description("Burn master wallet AKT above the fee reserve into ACT, capped per run")
  .option("-d, --dry-run", "Log what would be burned without broadcasting", false)
  .action(async (options, command) => {
    await executeCliHandler(command.name(), async () => {
      return container.resolve(MasterWalletMintController).mint(options);
    });
  });

program
  .command("cleanup-stale-deployments")
  .description("Close deployments without leases created at least 10min ago")
  .option("-c, --concurrency <number>", "How many owners' closes run concurrently", value => z.coerce.number().optional().default(10).parse(value))
  .option("-d, --dry-run", "Log which deployments would be closed without broadcasting", false)
  .action(async (options, command) => {
    await executeCliHandler(command.name(), async () => {
      return container.resolve(TopUpDeploymentsController).cleanUpStaleDeployment(options);
    });
  });

program
  .command("notify-expiring-deployments")
  .description("Warn users whose runtime-limited deployments are about to reach their limit")
  .option("-d, --dry-run", "Log which users would be warned without sending any email", false)
  .action(async (options, command) => {
    await executeCliHandler(command.name(), async () => {
      return container.resolve(TopUpDeploymentsController).notifyExpiringDeployments(options);
    });
  });

program
  .command("notify-unreachable-deployments")
  .description("Warn users whose deployments run on a provider that has been unreachable for days")
  .option("-d, --dry-run", "Log which users would be warned without sending any email", false)
  .action(async (options, command) => {
    await executeCliHandler(command.name(), async () => {
      return container.resolve(TopUpDeploymentsController).notifyUnreachableProviderDeployments(options);
    });
  });

program
  .command("close-unreachable-deployments")
  .description("Close deployments whose every provider has been unreachable for weeks")
  .option("-d, --dry-run", "Log which deployments would be closed without broadcasting", false)
  .action(async (options, command) => {
    await executeCliHandler(command.name(), async () => {
      return container.resolve(TopUpDeploymentsController).closeUnreachableProviderDeployments(options);
    });
  });

program
  .command("probe-trial-deployments")
  .description("Schedule a workload probe for every live trial deployment that has none pending and queue stuck wipes again")
  .option("-d, --dry-run", "Log which deployments would be probed without enqueuing", false)
  .action(async (options, command) => {
    await executeCliHandler(command.name(), async () => {
      return container.resolve(WorkloadAbuseController).probeTrialDeployments(options);
    });
  });

program
  .command("detect-lease-gpus")
  .description("Schedule a bid offer record and a gpu read for every live managed gpu deployment that has none pending")
  .option("-d, --dry-run", "Log which deployments would be read without enqueuing", false)
  .action(async (options, command) => {
    await executeCliHandler(command.name(), async () => {
      return container.resolve(LeaseGpuController).detectLeaseGpus(options);
    });
  });

program
  .command("refresh-gpu-market-prices")
  .description("Recompute the market price range of every gpu model from the window's bids and leases")
  .option("-d, --dry-run", "Compute and log the ranges without replacing the stored ones", false)
  .action(async (options, command) => {
    await executeCliHandler(command.name(), async () => {
      return container.resolve(GpuMarketPriceService).refresh({ dryRun: options.dryRun });
    });
  });

program
  .command("roll-up-trial-credit-spend")
  .description("Store what wallets on a free trial paid to providers on each completed day that has no figure yet")
  .option("-d, --dry-run", "Compute and log the figures without storing them", false)
  .action(async (options, command) => {
    await executeCliHandler(command.name(), async () => {
      return container.resolve(TrialCreditSpendRollupService).rollUp({ dryRun: options.dryRun });
    });
  });

program
  .command("snapshot-frozen-wallets")
  .description("Store how many wallets are frozen through the hold module and the AKT they own, as the figures of the current day")
  .option("-d, --dry-run", "Compute and log the figures without storing them", false)
  .action(async (options, command) => {
    await executeCliHandler(command.name(), async () => {
      return container.resolve(FrozenWalletSnapshotService).takeSnapshot({ dryRun: options.dryRun });
    });
  });

program
  .command("backfill-frozen-wallets")
  .description(
    "Store how many wallets were frozen and the AKT they owned at the end of past days, read from a chain node that still keeps the state of those days"
  )
  .option("-f, --from <date>", "First day to store, as YYYY-MM-DD; defaults to 2026-12-09, the day mainnet froze its first wallets", value =>
    z.coerce.date().parse(value)
  )
  .option("-t, --to <date>", "Last day to store, as YYYY-MM-DD; defaults to the latest completed day", value => z.coerce.date().parse(value))
  .option("-d, --dry-run", "Compute and log the figures without storing them", false)
  .action(async (options, command) => {
    await executeCliHandler(command.name(), async () => {
      return container.resolve(FrozenWalletSnapshotService).backfill({ from: options.from, to: options.to, dryRun: options.dryRun });
    });
  });

program
  .command("backfill-trial-credit-spend")
  .description("Store what wallets on a free trial paid to providers on past days, told apart by the deposit grants the funding wallets made on chain")
  .requiredOption("-g, --granter <address...>", "Address of each funding wallet whose deposit grants put a wallet on its trial")
  .requiredOption("-f, --from <date>", "First day to store, as YYYY-MM-DD", value => z.coerce.date().parse(value))
  .option("-t, --to <date>", "Last day to store, as YYYY-MM-DD; defaults to the latest completed day", value => z.coerce.date().parse(value))
  .option("-d, --dry-run", "Compute and log the figures without storing them", false)
  .action(async (options, command) => {
    await executeCliHandler(command.name(), async () => {
      return container
        .resolve(TrialCreditSpendBackfillService)
        .backfill({ granters: options.granter, from: options.from, to: options.to, dryRun: options.dryRun });
    });
  });

program
  .command("first-purchase-bonus-win-back-catch-up")
  .description("Schedule the gpu win-back check of every person whose gpu deployment was created in the last 30 days")
  .option("-d, --dry-run", "Count the people who would be checked without scheduling their checks", false)
  .action(async (options, command) => {
    await executeCliHandler(command.name(), async () => {
      return container.resolve(GpuWinBackCatchUpService).run({ dryRun: options.dryRun, now: new Date() });
    });
  });

program
  .command("fill-missing-stripe-customer-emails")
  .description("Give every Stripe customer that has no email the address of its user, or of its team's longest-standing owner")
  .option("-d, --dry-run", "Count the customers that would get an email without writing to Stripe", false)
  .action(async (options, command) => {
    await executeCliHandler(command.name(), async () => {
      return container.resolve(CustomerEmailBackfillService).run({ dryRun: options.dryRun });
    });
  });

program
  .command("replay-behavioural-signals")
  .description("Re-score recorded workload probe evidence against the behavioural signals, writing nothing")
  .option("-s, --since <date>", "Start of the evidence window", value => z.coerce.date().parse(value))
  .option("-u, --until <date>", "End of the evidence window", value => z.coerce.date().parse(value))
  .option("-f, --fixture <path...>", "Replay a fixture file or a directory of fixture files")
  .option("-b, --bundled-fixtures", "Include the fixture corpus shipped with the repo", false)
  .option("--accel-min-vram-mb <number>", "Override the accelerator memory threshold", value => z.coerce.number().parse(value))
  .option("--artifact-min-mb <number>", "Override the artifact size threshold", value => z.coerce.number().parse(value))
  .action(async (options, command) => {
    await executeCliHandler(command.name(), async () => {
      return container.resolve(WorkloadAbuseController).replayBehaviouralSignals({
        since: options.since,
        until: options.until,
        fixturePaths: options.fixture,
        bundledFixtures: options.bundledFixtures,
        accelMinVramMb: options.accelMinVramMb,
        artifactMinMb: options.artifactMinMb
      });
    });
  });

program
  .command("record-blocked-domain-mail-servers")
  .description("Look up and store the mail servers of every blocked email domain that has none recorded")
  .action(async (_options, command) => {
    await executeCliHandler(command.name(), async () => {
      return container.resolve(WorkloadAbuseController).recordBlockedDomainMailServers();
    });
  });

program
  .command("cleanup-provider-deployments")
  .description("Close trial deployments for a provider")
  .option("-c, --concurrency <number>", "How many wallets are processed concurrently", value => z.coerce.number().optional().default(10).parse(value))
  .option("-d, --dry-run", "Dry run the trial provider cleanup", false)
  .option("-p, --provider <string>", "Provider address", value => z.string().parse(value))
  .action(async (options, command) => {
    await executeCliHandler(command.name(), async () => {
      await container.resolve(ProviderController).cleanupProviderDeployments(options);
    });
  });

program
  .command("gpu-pricing-bot")
  .description("Create deployments for every gpu models to get up to date pricing information")
  .action(async (options, command) => {
    await executeCliHandler(command.name(), async () => {
      await container.resolve(GpuBotController).createGpuBids();
    });
  });

program
  .command("rewrap-data-keys")
  .description("Re-wrap every user's data key onto a KMS key version, so the versions it leaves behind can be disabled")
  .requiredOption(
    "-t, --target-version <string>",
    "KMS key version to move every data key onto, which must be the one this console is configured to wrap under",
    value => z.string().min(1).parse(value)
  )
  .option("-b, --batch-size <number>", "How many data keys are re-wrapped per transaction", value => z.coerce.number().int().positive().parse(value))
  .option("-d, --dry-run", "Report the census and what would be re-wrapped without writing anything", false)
  .action(async (options, command) => {
    await executeCliHandler(command.name(), async () => {
      return container.resolve(DataKeyRewrapController).rewrapDataKeys(options);
    });
  });

program
  .command("rekey-user-data-key")
  .description("Give one user a new data encryption key and re-seal their stored secrets under it, which is what contains a leaked data key")
  .requiredOption("-u, --user-id <uuid>", "The user to re-key", value => z.guid().parse(value))
  .option("-b, --batch-size <number>", "How many of the user's deployments are read per page", value => z.coerce.number().int().positive().parse(value))
  .option("-d, --dry-run", "Open and count what would be re-sealed, without retiring the key or writing anything", false)
  .action(async (options, command) => {
    await executeCliHandler(command.name(), async () => {
      return container.resolve(DataKeyRekeyController).rekeyUser(options);
    });
  });

program
  .command("reseal-team-deployment-secrets")
  .description("Move the hidden variables members sealed for their teams onto each team's own data key")
  .option("-b, --batch-size <number>", "How many team deployments are read per page", value => z.coerce.number().int().positive().parse(value))
  .option("-d, --dry-run", "Open and count what would be re-sealed, without writing anything", false)
  .action(async (options, command) => {
    await executeCliHandler(command.name(), async () => {
      return container.resolve(TeamSecretsResealController).resealTeamDeployments(options);
    });
  });

program
  .command("rotate-git-app-pull-credentials")
  .description(
    "Write a pull credential of its own into every running Git deployment App and revoke the ones it replaces, so the shared registry credential can be removed"
  )
  .option("-d, --dry-run", "Count the Apps a real run would try to give a new credential, without changing anything", false)
  .action(async (options, command) => {
    await executeCliHandler(command.name(), async () => {
      return container.resolve(PullCredentialRotationService).rotateAll({ dryRun: options.dryRun });
    });
  });

program
  .command("link-auth0-accounts")
  .description("Interactively link a secondary Auth0 account into a primary one (Auth0 only, no DB writes)")
  .action(async (options, command) => {
    await executeCliHandler(command.name(), async () => {
      await container.resolve(Auth0AccountLinkerService).linkAccountsInteractively();
    });
  });

const logger = createOtelLogger({ context: "CLI" });

const yearRecapYear = (value: string) => z.coerce.number().int().min(2020).parse(value);
const yearRecapTop = (value: string) => z.coerce.number().int().positive().parse(value);

program
  .command("year-recap-preview")
  .description("Write the year recap email of each builder as an HTML file, with an index.html, without queuing or sending anything")
  .requiredOption("-y, --year <year>", "The year to recap, January through November", yearRecapYear)
  .requiredOption("-o, --out <dir>", "Directory the HTML files are written to")
  .option("-e, --email <email...>", "Only the accounts with these emails")
  .option("-t, --top <number>", "Only this many of the most active builders", yearRecapTop)
  .action(async (options, command) => {
    await executeCliHandler(command.name(), async () => {
      const previews = await container.resolve(YearRecapCampaignService).preview({ year: options.year, emails: options.email, top: options.top });
      await writeYearRecapPreviews(options.out, previews);
      logger.info({ event: "YEAR_RECAP_PREVIEWS_WRITTEN", year: options.year, previews: previews.length, out: options.out });
    });
  });

program
  .command("year-recap-send")
  .description("Queue the year recap email of each builder; the API's job worker builds and sends them, once per person and year")
  .requiredOption("-y, --year <year>", "The year to recap, January through November", yearRecapYear)
  .option("-e, --email <email...>", "Only the accounts with these emails")
  .option("-t, --top <number>", "Only this many of the most active builders", yearRecapTop)
  .option("-d, --dry-run", "Count who would be queued without queuing anything", false)
  .action(async (options, command) => {
    await executeCliHandler(command.name(), async () => {
      return container.resolve(YearRecapCampaignService).send({ year: options.year, emails: options.email, top: options.top, dryRun: options.dryRun });
    });
  });

async function executeCliHandler(name: string, handler: () => Promise<unknown>, options?: { type?: "action" | "daemon" }) {
  await context.with(trace.setSpan(context.active(), tracer.startSpan(name)), async () => {
    logger.info({ event: "COMMAND_START", name });

    try {
      const { migratePG } = await import("../core/providers/postgres.provider.ts");
      await Promise.all([migratePG(), ...container.resolveAll(APP_INITIALIZER).map(initializer => initializer[ON_APP_START]())]);

      const executionContextService = container.resolve(ExecutionContextService);
      const result = await executionContextService.runWithContext(async () => {
        executionContextService.set("CURRENT_USER", {
          id: "cli-user",
          bio: null,
          email: null,
          emailVerified: false,
          stripeCustomerId: null,
          subscribedToNewsletter: false,
          createdAt: new Date(),
          lastActiveAt: new Date(),
          lastIp: null,
          lastUserAgent: null,
          lastFingerprint: null,
          lastBrowserId: null,
          youtubeUsername: null,
          twitterUsername: null,
          githubUsername: null,
          onboardingSkippedAt: null,
          fairUsePolicyAcceptedAt: null,
          productUpdatesUnsubscribedAt: null,
          getStartedDismissedAt: null,
          agentSetupCopiedAt: null,
          githubStarPromptedAt: null,
          whatsNewSeenReleaseIds: [],
          timezone: null,
          timezonePickedAt: null,
          lastUsedOrganizationId: null,
          accountStatus: "active",
          teamOrganizationLimit: null,
          projectsPerOrganizationLimit: null,
          trialUnavailableAt: null,
          userId: "system:cli-user",
          username: "___cli_user___",
          trial: false
        });
        executionContextService.set("ABILITY", createMongoAbility<MongoAbility>());
        return await handler();
      });

      if (result && result instanceof Err) {
        logger.error({ event: "COMMAND_ERROR", name, result: result.val });
        process.exitCode = 1;
      } else {
        logger.info({ event: "COMMAND_END", name });
      }
    } catch (error) {
      logger.error({ event: "COMMAND_ERROR", name, error });
      process.exitCode = 1;
    } finally {
      if (options?.type !== "daemon") {
        await shutdown();
      }
    }
  });
}

const SHUTDOWN_TIMEOUT_MS = 30_000;

const shutdown = once(async () => {
  const forceExit = setTimeout(() => {
    logger.warn({ event: "SHUTDOWN_TIMEOUT", message: "Forcing exit after timeout" });
    process.exit(process.exitCode ?? 1);
  }, SHUTDOWN_TIMEOUT_MS);
  forceExit.unref();

  await container.dispose();
});
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
program.parse();
