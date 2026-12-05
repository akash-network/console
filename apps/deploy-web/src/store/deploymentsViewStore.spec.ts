import { describe, expect, it, vi } from "bun:test";
import { createStore } from "jotai";

describe("deploymentsArchiveOpenAtom", () => {
  it("opens the archive when no choice was saved", async () => {
    const { store, deploymentsArchiveOpenAtom } = await setup({});

    expect(store.get(deploymentsArchiveOpenAtom)).toBe(true);
  });

  it("reads a saved collapsed archive before anything mounts", async () => {
    const { store, deploymentsArchiveOpenAtom } = await setup({ savedOpen: false });

    expect(store.get(deploymentsArchiveOpenAtom)).toBe(false);
  });

  async function setup(input: { savedOpen?: boolean }) {
    localStorage.clear();
    if (input.savedOpen !== undefined) {
      localStorage.setItem("deploymentsArchiveOpen", JSON.stringify(input.savedOpen));
    }
    vi.resetModules();
    const { deploymentsArchiveOpenAtom } = await import("./deploymentsViewStore");

    return { store: createStore(), deploymentsArchiveOpenAtom };
  }
});
