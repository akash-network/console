import { QueryTypes } from "sequelize";
import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { CHAIN_DB } from "@src/chain/providers/sequelize.provider";
import { ChainConfigService } from "@src/chain/services/chain-config/chain-config.service";
import { DisposableRegistry } from "@src/core/lib/disposable-registry/disposable-registry";
import { RAW_APP_CONFIG } from "@src/core/providers/raw-app-config.provider";

describe("CHAIN_DB", () => {
  it("bounds every query of the interface that answers requests", async () => {
    const { readStatementTimeoutMs, limitMs } = setup({ interfaceName: "rest" });

    expect(await readStatementTimeoutMs()).toBe(limitMs);
  });

  it.each(["background-jobs", undefined])("leaves the queries of the %s interface unbounded", async interfaceName => {
    const { readStatementTimeoutMs } = setup({ interfaceName });

    expect(await readStatementTimeoutMs()).toBe(0);
  });

  function setup(input: { interfaceName: string | undefined }) {
    const appContainer = container.createChildContainer();
    appContainer.register(DisposableRegistry, { useValue: container.resolve(DisposableRegistry) });
    appContainer.register(RAW_APP_CONFIG, { useValue: { ...process.env, INTERFACE: input.interfaceName } });
    const chainDb = appContainer.resolve(CHAIN_DB);
    const readStatementTimeoutMs = async () => {
      const [{ setting }] = await chainDb.query<{ setting: string }>(`SELECT setting FROM pg_settings WHERE name = 'statement_timeout'`, {
        type: QueryTypes.SELECT
      });
      return Number(setting);
    };

    return { readStatementTimeoutMs, limitMs: container.resolve(ChainConfigService).get("BOUNDED_CHAIN_QUERY_TIMEOUT_MS") };
  }
});
