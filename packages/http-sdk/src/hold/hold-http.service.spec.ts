import { mock } from "@akashnetwork/dev-config/test/mock";
import { describe, expect, it } from "bun:test";

import type { HttpClient } from "../utils/httpClient";
import { HoldHttpService } from "./hold-http.service";

describe(HoldHttpService.name, () => {
  describe("getFrozenWallets", () => {
    it("returns the frozen wallets of every page", async () => {
      const { service, httpClient } = setup();
      httpClient.get
        .mockResolvedValueOnce({ data: { wallets: ["akash1first", "akash1second"], pagination: { next_key: "next/page=", total: "3" } } })
        .mockResolvedValueOnce({ data: { wallets: ["akash1third"], pagination: { next_key: null, total: "3" } } });

      const wallets = await service.getFrozenWallets();

      expect(wallets).toEqual(["akash1first", "akash1second", "akash1third"]);
      expect(httpClient.get).toHaveBeenNthCalledWith(1, "/akash/hold/v1/pending_wallets?pagination.limit=1000&pagination.count_total=true");
      expect(httpClient.get).toHaveBeenNthCalledWith(
        2,
        "/akash/hold/v1/pending_wallets?pagination.limit=1000&pagination.count_total=true&pagination.key=next%2Fpage%3D"
      );
    });

    it("returns no wallets when none is frozen", async () => {
      const { service, httpClient } = setup();
      httpClient.get.mockResolvedValue({ data: { wallets: [], pagination: { next_key: null, total: "0" } } });

      expect(await service.getFrozenWallets()).toEqual([]);
    });

    it("asks every page for the wallets frozen at a past height", async () => {
      const { service, httpClient } = setup();
      httpClient.get
        .mockResolvedValueOnce({ data: { wallets: ["akash1first"], pagination: { next_key: "next", total: "2" } } })
        .mockResolvedValueOnce({ data: { wallets: ["akash1second"], pagination: { next_key: null, total: "2" } } });

      const wallets = await service.getFrozenWallets({ height: 29767417 });

      expect(wallets).toEqual(["akash1first", "akash1second"]);
      expect(httpClient.get).toHaveBeenNthCalledWith(1, "/akash/hold/v1/pending_wallets?pagination.limit=1000&pagination.count_total=true", {
        headers: { "x-cosmos-block-height": "29767417" }
      });
      expect(httpClient.get).toHaveBeenNthCalledWith(
        2,
        "/akash/hold/v1/pending_wallets?pagination.limit=1000&pagination.count_total=true&pagination.key=next",
        {
          headers: { "x-cosmos-block-height": "29767417" }
        }
      );
    });
  });

  describe("getHeldBalances", () => {
    it("returns the held balances of every page", async () => {
      const { service, httpClient } = setup();
      const firstBalance = { address: "akash1first", coins: [{ denom: "uakt", amount: "274128922" }] };
      const secondBalance = { address: "akash1second", coins: [{ denom: "uakt", amount: "7090" }] };
      httpClient.get
        .mockResolvedValueOnce({ data: { balances: [firstBalance], pagination: { next_key: "next", total: "2" } } })
        .mockResolvedValueOnce({ data: { balances: [secondBalance], pagination: { next_key: null, total: "2" } } });

      const balances = await service.getHeldBalances();

      expect(balances).toEqual([firstBalance, secondBalance]);
      expect(httpClient.get).toHaveBeenNthCalledWith(1, "/akash/hold/v1/balances?pagination.limit=1000&pagination.count_total=true");
      expect(httpClient.get).toHaveBeenNthCalledWith(2, "/akash/hold/v1/balances?pagination.limit=1000&pagination.count_total=true&pagination.key=next");
    });

    it("asks for the balances held at a past height", async () => {
      const { service, httpClient } = setup();
      const balance = { address: "akash1first", coins: [{ denom: "uakt", amount: "274000000" }] };
      httpClient.get.mockResolvedValue({ data: { balances: [balance], pagination: { next_key: null, total: "1" } } });

      const balances = await service.getHeldBalances({ height: 29767417 });

      expect(balances).toEqual([balance]);
      expect(httpClient.get).toHaveBeenCalledExactlyOnceWith("/akash/hold/v1/balances?pagination.limit=1000&pagination.count_total=true", {
        headers: { "x-cosmos-block-height": "29767417" }
      });
    });
  });

  function setup() {
    const httpClient = mock<HttpClient>();
    const service = new HoldHttpService(httpClient);

    return { service, httpClient };
  }
});
