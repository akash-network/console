import { describe, expect, it } from "vitest";

import { envSchema } from "@src/config/env.config";

describe("envSchema", () => {
  it("parses a minimal environment with defaults", () => {
    const config = setup();

    expect(config.INDEXER_ROLE).toBe("sync");
    expect(config.PORT).toBe(3092);
    expect(config.SYNC_START_HEIGHT).toBeUndefined();
  });

  it("snapshots the network info every ten minutes by default", () => {
    expect(setup().NETWORK_INFO_INTERVAL_MS).toBe(600_000);
  });

  it("reconciles the gov proposals every ten minutes by default", () => {
    expect(setup().GOV_PROPOSALS_INTERVAL_MS).toBe(600_000);
  });

  it("copies the running tallies of open votes every minute by default", () => {
    expect(setup().LIVE_TALLY_INTERVAL_MS).toBe(60_000);
  });

  it("keeps the signatures of the latest ten thousand heights and prunes older ones every ten minutes by default", () => {
    const config = setup();

    expect(config.VALIDATOR_SIGNATURE_WINDOW_BLOCKS).toBe(10_000);
    expect(config.VALIDATOR_SIGNATURE_PRUNE_INTERVAL_MS).toBe(600_000);
  });

  it("recognizes console-api's pricing bot by default, also when the variable is blank, and takes another address when set", () => {
    const consoleApiPricingBot = "akash1pas6v0905jgyznpvnjhg7tsthuyqek60gkz7uf";

    expect([
      setup().PRICING_BOT_ADDRESS,
      setup({ PRICING_BOT_ADDRESS: " " }).PRICING_BOT_ADDRESS,
      setup({ PRICING_BOT_ADDRESS: "akash1other" }).PRICING_BOT_ADDRESS
    ]).toEqual([consoleApiPricingBot, consoleApiPricingBot, "akash1other"]);
  });

  it("bounds the api role's statements under console-api's request timeouts by default", () => {
    const config = setup();

    expect(config.API_STATEMENT_TIMEOUT_MS).toBe(9_000);
    expect(config.API_SLOW_STATEMENT_TIMEOUT_MS).toBe(29_000);
  });

  it("rejects a non-positive VALIDATOR_SIGNATURE_WINDOW_BLOCKS", () => {
    expect(() => setup({ VALIDATOR_SIGNATURE_WINDOW_BLOCKS: "0" })).toThrow();
  });

  it("treats an empty SYNC_START_HEIGHT as absent", () => {
    const config = setup({ SYNC_START_HEIGHT: "" });

    expect(config.SYNC_START_HEIGHT).toBeUndefined();
  });

  it("coerces a numeric SYNC_START_HEIGHT string", () => {
    const config = setup({ SYNC_START_HEIGHT: "12345" });

    expect(config.SYNC_START_HEIGHT).toBe(12345);
  });

  it("falls back to the default writer timeouts when they are blank", () => {
    const config = setup({ WRITER_STATEMENT_TIMEOUT_MS: "", WRITER_LOCK_TIMEOUT_MS: " ", WRITER_IDLE_IN_TRANSACTION_TIMEOUT_MS: "" });

    expect([config.WRITER_STATEMENT_TIMEOUT_MS, config.WRITER_LOCK_TIMEOUT_MS, config.WRITER_IDLE_IN_TRANSACTION_TIMEOUT_MS]).toEqual([
      600_000, 120_000, 300_000
    ]);
  });

  it("turns a writer timeout off only for an explicit 0", () => {
    const config = setup({ WRITER_STATEMENT_TIMEOUT_MS: "0", WRITER_LOCK_TIMEOUT_MS: "0", WRITER_IDLE_IN_TRANSACTION_TIMEOUT_MS: "0" });

    expect([config.WRITER_STATEMENT_TIMEOUT_MS, config.WRITER_LOCK_TIMEOUT_MS, config.WRITER_IDLE_IN_TRANSACTION_TIMEOUT_MS]).toEqual([0, 0, 0]);
  });

  it("rejects a PORT above 65535", () => {
    expect(() => setup({ PORT: "65536" })).toThrow();
  });

  it("rejects a fractional PORT", () => {
    expect(() => setup({ PORT: "3092.5" })).toThrow();
  });

  describe("when INDEXER_ROLE is backfill", () => {
    it("requires both backfill heights", () => {
      expect(() => setup({ INDEXER_ROLE: "backfill" })).toThrow(/BACKFILL_FROM_HEIGHT[\s\S]*BACKFILL_TO_HEIGHT/);
    });

    it("rejects a range where from is above to", () => {
      expect(() => setup({ INDEXER_ROLE: "backfill", BACKFILL_FROM_HEIGHT: "100", BACKFILL_TO_HEIGHT: "50" })).toThrow(
        "BACKFILL_FROM_HEIGHT must be <= BACKFILL_TO_HEIGHT"
      );
    });

    it("parses a valid range with concurrency and batch size defaults", () => {
      const config = setup({ INDEXER_ROLE: "backfill", BACKFILL_FROM_HEIGHT: "100", BACKFILL_TO_HEIGHT: "200" });

      expect(config.BACKFILL_FROM_HEIGHT).toBe(100);
      expect(config.BACKFILL_TO_HEIGHT).toBe(200);
      expect(config.BACKFILL_CONCURRENCY).toBe(10);
      expect(config.BACKFILL_BATCH_SIZE).toBe(200);
    });

    it("defaults BACKFILL_REPLAY to false and treats an empty value as absent", () => {
      const config = setup({ INDEXER_ROLE: "backfill", BACKFILL_FROM_HEIGHT: "100", BACKFILL_TO_HEIGHT: "200", BACKFILL_REPLAY: "" });

      expect(config.BACKFILL_REPLAY).toBe(false);
    });

    it("parses BACKFILL_REPLAY=true as a boolean", () => {
      const config = setup({ INDEXER_ROLE: "backfill", BACKFILL_FROM_HEIGHT: "100", BACKFILL_TO_HEIGHT: "200", BACKFILL_REPLAY: "true" });

      expect(config.BACKFILL_REPLAY).toBe(true);
    });

    it("rejects a non-boolean BACKFILL_REPLAY", () => {
      expect(() => setup({ INDEXER_ROLE: "backfill", BACKFILL_FROM_HEIGHT: "100", BACKFILL_TO_HEIGHT: "200", BACKFILL_REPLAY: "yes" })).toThrow();
    });

    it("defaults BACKFILL_DEFER_INDEXES and BACKFILL_ARCHIVE_ONLY to false", () => {
      const config = setup({ INDEXER_ROLE: "backfill", BACKFILL_FROM_HEIGHT: "100", BACKFILL_TO_HEIGHT: "200" });

      expect(config.BACKFILL_DEFER_INDEXES).toBe(false);
      expect(config.BACKFILL_ARCHIVE_ONLY).toBe(false);
    });

    it("requires an archive bucket for an archive-only run", () => {
      expect(() => setup({ INDEXER_ROLE: "backfill", BACKFILL_FROM_HEIGHT: "100", BACKFILL_TO_HEIGHT: "200", BACKFILL_ARCHIVE_ONLY: "true" })).toThrow(
        "ARCHIVE_BUCKET is required when BACKFILL_ARCHIVE_ONLY is true"
      );
    });

    it("lets a module replay omit BACKFILL_TO_HEIGHT", () => {
      const config = setup({ INDEXER_ROLE: "backfill", BACKFILL_FROM_HEIGHT: "1", BACKFILL_MODULE: "provider", BACKFILL_RESET_MODULE: "true" });

      expect(config.BACKFILL_MODULE).toBe("provider");
      expect(config.BACKFILL_RESET_MODULE).toBe(true);
      expect(config.BACKFILL_TO_HEIGHT).toBeUndefined();
    });

    it("still requires BACKFILL_FROM_HEIGHT for a module replay", () => {
      expect(() => setup({ INDEXER_ROLE: "backfill", BACKFILL_MODULE: "provider" })).toThrow(/BACKFILL_FROM_HEIGHT/);
    });

    it("rejects an unknown module", () => {
      expect(() => setup({ INDEXER_ROLE: "backfill", BACKFILL_FROM_HEIGHT: "1", BACKFILL_MODULE: "distribution" })).toThrow();
    });

    it.each(["sink", "staking", "signatures"])("accepts the %s module", module => {
      expect(setup({ INDEXER_ROLE: "backfill", BACKFILL_FROM_HEIGHT: "1", BACKFILL_MODULE: module }).BACKFILL_MODULE).toBe(module);
    });

    it("rejects a module reset without a module", () => {
      expect(() => setup({ INDEXER_ROLE: "backfill", BACKFILL_FROM_HEIGHT: "1", BACKFILL_TO_HEIGHT: "2", BACKFILL_RESET_MODULE: "true" })).toThrow(
        "BACKFILL_RESET_MODULE requires BACKFILL_MODULE"
      );
    });

    it.each(["balance", "staking"])("requires GENESIS_IMPORT to reset the %s module", module => {
      expect(() => setup({ INDEXER_ROLE: "backfill", BACKFILL_FROM_HEIGHT: "1", BACKFILL_MODULE: module, BACKFILL_RESET_MODULE: "true" })).toThrow(
        `GENESIS_IMPORT must be true to reset the ${module} module`
      );
    });

    it("needs no genesis import to reset a module without seed rows", () => {
      const config = setup({ INDEXER_ROLE: "backfill", BACKFILL_FROM_HEIGHT: "1", BACKFILL_MODULE: "gov", BACKFILL_RESET_MODULE: "true" });

      expect(config.BACKFILL_RESET_MODULE).toBe(true);
    });

    it("lets a balance reset run with the genesis import on", () => {
      const config = setup({
        INDEXER_ROLE: "backfill",
        BACKFILL_FROM_HEIGHT: "1",
        BACKFILL_MODULE: "balance",
        BACKFILL_RESET_MODULE: "true",
        GENESIS_IMPORT: "true"
      });

      expect(config.GENESIS_IMPORT).toBe(true);
    });

    it("rejects a module replay combined with an archive-only run", () => {
      expect(() =>
        setup({ INDEXER_ROLE: "backfill", BACKFILL_FROM_HEIGHT: "1", BACKFILL_MODULE: "gov", BACKFILL_ARCHIVE_ONLY: "true", ARCHIVE_BUCKET: "raw-blocks" })
      ).toThrow("BACKFILL_MODULE cannot be combined with BACKFILL_ARCHIVE_ONLY");
    });

    it("parses an archive-only run with a bucket", () => {
      const config = setup({
        INDEXER_ROLE: "backfill",
        BACKFILL_FROM_HEIGHT: "100",
        BACKFILL_TO_HEIGHT: "200",
        BACKFILL_ARCHIVE_ONLY: "true",
        ARCHIVE_BUCKET: "raw-blocks"
      });

      expect(config.BACKFILL_ARCHIVE_ONLY).toBe(true);
    });
  });

  it("treats an empty ARCHIVE_BUCKET as absent", () => {
    const config = setup({ ARCHIVE_BUCKET: "" });

    expect(config.ARCHIVE_BUCKET).toBeUndefined();
  });

  it("parses ARCHIVE_BUCKET when set", () => {
    const config = setup({ ARCHIVE_BUCKET: "raw-blocks" });

    expect(config.ARCHIVE_BUCKET).toBe("raw-blocks");
  });

  it("treats an empty ARCHIVE_STORAGE_API_ENDPOINT as absent", () => {
    const config = setup({ ARCHIVE_STORAGE_API_ENDPOINT: "" });

    expect(config.ARCHIVE_STORAGE_API_ENDPOINT).toBeUndefined();
  });

  it("rejects a malformed ARCHIVE_STORAGE_API_ENDPOINT", () => {
    expect(() => setup({ ARCHIVE_STORAGE_API_ENDPOINT: "not a url" })).toThrow();
  });

  it("does not require backfill heights for other roles", () => {
    const config = setup({ INDEXER_ROLE: "api", BACKFILL_FROM_HEIGHT: "", BACKFILL_TO_HEIGHT: "" });

    expect(config.BACKFILL_FROM_HEIGHT).toBeUndefined();
    expect(config.BACKFILL_TO_HEIGHT).toBeUndefined();
  });

  it("treats an empty GENESIS_FILE as absent", () => {
    const config = setup({ GENESIS_FILE: "" });

    expect(config.GENESIS_FILE).toBeUndefined();
  });

  it("parses GENESIS_FILE when set", () => {
    const config = setup({ GENESIS_FILE: "/tmp/genesis.json" });

    expect(config.GENESIS_FILE).toBe("/tmp/genesis.json");
  });

  it("treats an empty RECONCILE_SAMPLE_SIZE as absent", () => {
    const config = setup({ RECONCILE_SAMPLE_SIZE: "" });

    expect(config.RECONCILE_SAMPLE_SIZE).toBeUndefined();
  });

  it("coerces a numeric RECONCILE_SAMPLE_SIZE string", () => {
    const config = setup({ RECONCILE_SAMPLE_SIZE: "250" });

    expect(config.RECONCILE_SAMPLE_SIZE).toBe(250);
  });

  it("rejects a non-positive RECONCILE_SAMPLE_SIZE", () => {
    expect(() => setup({ RECONCILE_SAMPLE_SIZE: "0" })).toThrow();
  });

  it("rejects a fractional RECONCILE_SAMPLE_SIZE", () => {
    expect(() => setup({ RECONCILE_SAMPLE_SIZE: "10.5" })).toThrow();
  });

  describe("PRICE_COINGECKO_ID", () => {
    it("prices AKT when unset", () => {
      expect(setup().PRICE_COINGECKO_ID).toBe("akash-network");
    });

    it.each(["", " ", "\t"])("disables the price job when set to %j", value => {
      expect(setup({ PRICE_COINGECKO_ID: value }).PRICE_COINGECKO_ID).toBeNull();
    });

    it("keeps a configured coin id", () => {
      expect(setup({ PRICE_COINGECKO_ID: "bitcoin" }).PRICE_COINGECKO_ID).toBe("bitcoin");
    });
  });

  describe("parity", () => {
    it("runs every check but providers when PARITY_CHECKS is empty", () => {
      expect(setup({ PARITY_CHECKS: "" }).PARITY_CHECKS).toEqual(["daily-counts", "active-sets", "balances", "http"]);
    });

    it("runs the providers check when PARITY_CHECKS names it", () => {
      expect(setup({ PARITY_CHECKS: "providers" }).PARITY_CHECKS).toEqual(["providers"]);
    });

    it("defaults the providers check's grace and tolerances and leaves uptime unset", () => {
      const config = setup();

      expect(config).toMatchObject({
        PARITY_PROVIDER_GRACE_MINUTES: 180,
        PARITY_PROVIDER_ONLINE_MAX_DIFF: 3,
        PARITY_PROVIDER_ONLINE_MAX_DIFF_RATIO: 0.05,
        PARITY_PROVIDER_CAPACITY_TOLERANCE: 0.05,
        PARITY_PROVIDER_NETWORK_TOLERANCE: 0.05
      });
      expect(config.PARITY_PROVIDER_INVENTORY_BASE_URL).toBeUndefined();
      expect(config.PARITY_PROVIDER_UPTIME_TOLERANCE).toBeUndefined();
    });

    it("treats empty providers check settings as absent", () => {
      const config = setup({ PARITY_PROVIDER_INVENTORY_BASE_URL: "", PARITY_PROVIDER_GRACE_MINUTES: "", PARITY_PROVIDER_UPTIME_TOLERANCE: "" });

      expect(config.PARITY_PROVIDER_INVENTORY_BASE_URL).toBeUndefined();
      expect(config.PARITY_PROVIDER_GRACE_MINUTES).toBe(180);
      expect(config.PARITY_PROVIDER_UPTIME_TOLERANCE).toBeUndefined();
    });

    it("treats whitespace-only providers check settings as absent so every knob keeps its default", () => {
      const config = setup({
        PARITY_PROVIDER_INVENTORY_BASE_URL: " ",
        PARITY_PROVIDER_GRACE_MINUTES: " ",
        PARITY_PROVIDER_ONLINE_MAX_DIFF: "\t",
        PARITY_PROVIDER_ONLINE_MAX_DIFF_RATIO: "  ",
        PARITY_PROVIDER_CAPACITY_TOLERANCE: " ",
        PARITY_PROVIDER_NETWORK_TOLERANCE: " ",
        PARITY_PROVIDER_UPTIME_TOLERANCE: " "
      });

      expect(config).toMatchObject({
        PARITY_PROVIDER_GRACE_MINUTES: 180,
        PARITY_PROVIDER_ONLINE_MAX_DIFF: 3,
        PARITY_PROVIDER_ONLINE_MAX_DIFF_RATIO: 0.05,
        PARITY_PROVIDER_CAPACITY_TOLERANCE: 0.05,
        PARITY_PROVIDER_NETWORK_TOLERANCE: 0.05
      });
      expect(config.PARITY_PROVIDER_INVENTORY_BASE_URL).toBeUndefined();
      expect(config.PARITY_PROVIDER_UPTIME_TOLERANCE).toBeUndefined();
    });

    it("keeps a numeric setting surrounded by whitespace", () => {
      expect(setup({ PARITY_PROVIDER_GRACE_MINUTES: " 60 " }).PARITY_PROVIDER_GRACE_MINUTES).toBe(60);
    });

    it("parses the providers check settings", () => {
      const config = setup({
        PARITY_PROVIDER_INVENTORY_BASE_URL: "http://provider-inventory.test:3000",
        PARITY_PROVIDER_GRACE_MINUTES: "60",
        PARITY_PROVIDER_ONLINE_MAX_DIFF: "5",
        PARITY_PROVIDER_ONLINE_MAX_DIFF_RATIO: "0.1",
        PARITY_PROVIDER_CAPACITY_TOLERANCE: "0.02",
        PARITY_PROVIDER_NETWORK_TOLERANCE: "0.03",
        PARITY_PROVIDER_UPTIME_TOLERANCE: "0.15"
      });

      expect(config).toMatchObject({
        PARITY_PROVIDER_INVENTORY_BASE_URL: "http://provider-inventory.test:3000",
        PARITY_PROVIDER_GRACE_MINUTES: 60,
        PARITY_PROVIDER_ONLINE_MAX_DIFF: 5,
        PARITY_PROVIDER_ONLINE_MAX_DIFF_RATIO: 0.1,
        PARITY_PROVIDER_CAPACITY_TOLERANCE: 0.02,
        PARITY_PROVIDER_NETWORK_TOLERANCE: 0.03,
        PARITY_PROVIDER_UPTIME_TOLERANCE: 0.15
      });
    });

    it.each([
      ["PARITY_PROVIDER_INVENTORY_BASE_URL", "not a url"],
      ["PARITY_PROVIDER_GRACE_MINUTES", "-1"],
      ["PARITY_PROVIDER_GRACE_MINUTES", "1441"],
      ["PARITY_PROVIDER_GRACE_MINUTES", "1.5"],
      ["PARITY_PROVIDER_ONLINE_MAX_DIFF", "-1"],
      ["PARITY_PROVIDER_ONLINE_MAX_DIFF", "0.5"],
      ["PARITY_PROVIDER_ONLINE_MAX_DIFF_RATIO", "1.1"],
      ["PARITY_PROVIDER_ONLINE_MAX_DIFF_RATIO", "-0.1"],
      ["PARITY_PROVIDER_CAPACITY_TOLERANCE", "1.1"],
      ["PARITY_PROVIDER_CAPACITY_TOLERANCE", "-0.1"],
      ["PARITY_PROVIDER_NETWORK_TOLERANCE", "1.1"],
      ["PARITY_PROVIDER_NETWORK_TOLERANCE", "-0.1"],
      ["PARITY_PROVIDER_UPTIME_TOLERANCE", "1.1"],
      ["PARITY_PROVIDER_UPTIME_TOLERANCE", "-0.1"]
    ])("rejects %s=%s", (name, value) => {
      expect(() => setup({ [name]: value })).toThrow();
    });

    it("accepts the bounds of the providers check settings", () => {
      const config = setup({
        PARITY_PROVIDER_GRACE_MINUTES: "1440",
        PARITY_PROVIDER_ONLINE_MAX_DIFF: "0",
        PARITY_PROVIDER_ONLINE_MAX_DIFF_RATIO: "1",
        PARITY_PROVIDER_CAPACITY_TOLERANCE: "0",
        PARITY_PROVIDER_NETWORK_TOLERANCE: "1",
        PARITY_PROVIDER_UPTIME_TOLERANCE: "0"
      });

      expect(config.PARITY_PROVIDER_GRACE_MINUTES).toBe(1440);
      expect(config.PARITY_PROVIDER_UPTIME_TOLERANCE).toBe(0);
    });
  });

  function setup(overrides?: Record<string, string>) {
    return envSchema.parse({ POSTGRES_DB_URI: "postgres://unit:unit@localhost:5432/unit", ...overrides });
  }
});
