import { container } from "tsyringe";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { createApp } from "@src/app";
import { WalletFreezesService } from "@src/services/wallet-freezes/wallet-freezes.service";

const PATH = "/v1/wallet-freezes/owner-count";

describe("walletFreezesRouter", () => {
  it("counts the wallets transactions froze between the two blocks", async () => {
    const { app, walletFreezes } = setup();
    walletFreezes.countFrozenByTransactions.mockResolvedValue(3);

    const response = await app.request(`${PATH}?firstHeight=29880227&lastHeight=29970000`);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { count: 3 } });
    expect(walletFreezes.countFrozenByTransactions).toHaveBeenCalledWith({ firstHeight: 29880227, lastHeight: 29970000 });
  });

  it("counts a range of exactly five hundred thousand blocks and rejects one block more", async () => {
    const { app, walletFreezes } = setup();
    walletFreezes.countFrozenByTransactions.mockResolvedValue(0);

    expect((await app.request(`${PATH}?firstHeight=1&lastHeight=500000`)).status).toBe(200);
    expect((await app.request(`${PATH}?firstHeight=1&lastHeight=500001`)).status).toBe(400);
    expect((await app.request(`${PATH}?firstHeight=9223372036854775808&lastHeight=9223372036854775808`)).status).toBe(400);
    expect(walletFreezes.countFrozenByTransactions).toHaveBeenCalledTimes(1);
  });

  it("serves a range without freezes as zero", async () => {
    const { app, walletFreezes } = setup();
    walletFreezes.countFrozenByTransactions.mockResolvedValue(0);

    const response = await app.request(`${PATH}?firstHeight=5&lastHeight=5`);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { count: 0 } });
  });

  it("answers 409 while the event log does not reach the last block", async () => {
    const { app, walletFreezes } = setup();
    walletFreezes.countFrozenByTransactions.mockResolvedValue(null);

    const response = await app.request(`${PATH}?firstHeight=100&lastHeight=130`);

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual(expect.objectContaining({ message: "The event log does not reach that block yet" }));
  });

  it("rejects a missing, malformed or reversed range", async () => {
    const { app, walletFreezes } = setup();

    expect((await app.request(PATH)).status).toBe(400);
    expect((await app.request(`${PATH}?firstHeight=100`)).status).toBe(400);
    expect((await app.request(`${PATH}?lastHeight=130`)).status).toBe(400);
    expect((await app.request(`${PATH}?firstHeight=0&lastHeight=130`)).status).toBe(400);
    expect((await app.request(`${PATH}?firstHeight=100&lastHeight=0`)).status).toBe(400);
    expect((await app.request(`${PATH}?firstHeight=1.5&lastHeight=130`)).status).toBe(400);
    expect((await app.request(`${PATH}?firstHeight=100&lastHeight=abc`)).status).toBe(400);
    expect((await app.request(`${PATH}?firstHeight=131&lastHeight=130`)).status).toBe(400);
    expect(walletFreezes.countFrozenByTransactions).not.toHaveBeenCalled();
  });

  function setup() {
    const walletFreezes = mock<WalletFreezesService>();
    container.registerInstance(WalletFreezesService, walletFreezes);
    return { app: createApp("api"), walletFreezes };
  }
});
