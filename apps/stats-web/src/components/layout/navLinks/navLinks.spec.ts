import { describe, expect, it } from "bun:test";

import { isActiveNavLink, NAV_LINKS } from "./navLinks";

describe(isActiveNavLink.name, () => {
  it.each([
    ["/", "Dashboard"],
    ["/graph/daily-usd-spent", "Graphs"],
    ["/provider-graph/active-providers", "Graphs"],
    ["/bme", "BME"],
    ["/bme-graph/vault-akt", "BME"],
    ["/solana-migration", "Solana migration"],
    ["/solana-migration-graph/akt-migrated", "Solana migration"],
    ["/frozen-wallets", "Graphs"],
    ["/frozen-wallets-graph/akt-frozen", "Graphs"]
  ])("marks only %s's link as active", (pathname, title) => {
    expect(activeTitlesFor(pathname)).toEqual([title]);
  });

  it.each(["/blocks", "/blocks/31284786", "/transactions/ABC", "/validators/akashvaloper1abc", "/addresses/akash1abc", "/graphs", "/bmex", "/maintenance"])(
    "marks no link as active on %s",
    pathname => {
      expect(activeTitlesFor(pathname)).toEqual([]);
    }
  );

  it("keeps the frozen wallets page out of the main navigation", () => {
    expect(NAV_LINKS.map(link => link.title)).toEqual(["Dashboard", "Graphs", "BME", "Solana migration"]);
  });

  function activeTitlesFor(pathname: string) {
    return NAV_LINKS.filter(link => isActiveNavLink(link, pathname)).map(link => link.title);
  }
});
