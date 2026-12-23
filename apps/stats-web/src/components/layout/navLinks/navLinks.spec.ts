import { describe, expect, it } from "vitest";

import { EXPLORER_SECTION_LINKS, isActiveNavLink, isExplorerPath, selectNavLinks } from "./navLinks";

const EXPLORER_PATHS = [
  "/explorer",
  "/proposals",
  "/blocks",
  "/blocks/31284786",
  "/transactions/ABC",
  "/validators/akashvaloper1abc",
  "/accounts/active",
  "/tokens/ibc/AB",
  "/addresses/akash1abc"
];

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
    ["/frozen-wallets-graph/akt-frozen", "Graphs"],
    ...EXPLORER_PATHS.map(path => [path, "Explorer"])
  ])("marks only %s's link as active", (pathname, title) => {
    expect(activeTitlesFor(pathname)).toEqual([title]);
  });

  it.each(["/graphs", "/bmex", "/maintenance", "/explorers"])("marks no link as active on %s", pathname => {
    expect(activeTitlesFor(pathname)).toEqual([]);
  });

  it.each([
    ["/explorer", "Overview"],
    ["/proposals", "Proposals"],
    ["/blocks/31284786", "Blocks"],
    ["/transactions", "Transactions"],
    ["/validators/akashvaloper1abc", "Validators"],
    ["/accounts/active", "Accounts"],
    ["/addresses/akash1abc", "Accounts"],
    ["/tokens", "Tokens"],
    ["/tokens/ibc/AB", "Tokens"],
    ["/chains/9", "Chains"],
    ["/network", "Network"]
  ])("marks only the explorer section of %s as active", (pathname, title) => {
    expect(EXPLORER_SECTION_LINKS.filter(link => isActiveNavLink(link, pathname)).map(link => link.title)).toEqual([title]);
  });

  function activeTitlesFor(pathname: string) {
    return selectNavLinks({ block_explorer: true })
      .filter(link => isActiveNavLink(link, pathname))
      .map(link => link.title);
  }
});

describe(selectNavLinks.name, () => {
  it("hides the explorer while its flag is off", () => {
    expect(selectNavLinks({ block_explorer: false }).map(link => link.title)).toEqual(["Dashboard", "Graphs", "BME", "Solana migration"]);
  });

  it("adds the explorer once its flag is on", () => {
    expect(selectNavLinks({ block_explorer: true }).map(link => link.title)).toEqual(["Dashboard", "Graphs", "BME", "Solana migration", "Explorer"]);
  });
});

describe(isExplorerPath.name, () => {
  it.each(EXPLORER_PATHS)("counts %s as part of the explorer", pathname => {
    expect(isExplorerPath(pathname)).toBe(true);
  });

  it.each(["/", "/bme", "/graph/daily-usd-spent"])("leaves %s out of the explorer", pathname => {
    expect(isExplorerPath(pathname)).toBe(false);
  });
});
