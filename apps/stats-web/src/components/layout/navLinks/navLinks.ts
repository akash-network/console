import type { FeatureFlag } from "@/types/feature-flags";
import { SnapshotsUrlParam } from "@/types/snapshots";

export type NavLink = {
  title: string;
  href: string;
  activePaths: string[];
  featureFlag?: FeatureFlag;
};

const EXPLORER_NAV_LINK: NavLink = {
  title: "Explorer",
  href: "/explorer",
  activePaths: ["/explorer", "/proposals", "/blocks", "/transactions", "/validators", "/accounts", "/addresses", "/tokens", "/chains", "/network"],
  featureFlag: "block_explorer"
};

const NAV_LINKS: NavLink[] = [
  { title: "Dashboard", href: "/", activePaths: ["/"] },
  {
    title: "Graphs",
    href: `/graph/${SnapshotsUrlParam.dailyUsdSpent}`,
    activePaths: ["/graph", "/provider-graph", "/frozen-wallets", "/frozen-wallets-graph"]
  },
  { title: "BME", href: "/bme", activePaths: ["/bme", "/bme-graph"] },
  { title: "Solana migration", href: "/solana-migration", activePaths: ["/solana-migration", "/solana-migration-graph"] },
  EXPLORER_NAV_LINK
];

export const EXPLORER_SECTION_LINKS: NavLink[] = [
  { title: "Overview", href: "/explorer", activePaths: ["/explorer"] },
  { title: "Proposals", href: "/proposals", activePaths: ["/proposals"] },
  { title: "Blocks", href: "/blocks", activePaths: ["/blocks"] },
  { title: "Transactions", href: "/transactions", activePaths: ["/transactions"] },
  { title: "Validators", href: "/validators", activePaths: ["/validators"] },
  { title: "Accounts", href: "/accounts", activePaths: ["/accounts", "/addresses"] },
  { title: "Tokens", href: "/tokens", activePaths: ["/tokens"] },
  { title: "Chains", href: "/chains", activePaths: ["/chains"] },
  { title: "Network", href: "/network", activePaths: ["/network"] }
];

export function selectNavLinks(enabledFlags: Partial<Record<FeatureFlag, boolean>>) {
  return NAV_LINKS.filter(link => !link.featureFlag || enabledFlags[link.featureFlag]);
}

export function isActiveNavLink(link: NavLink, pathname: string) {
  return link.activePaths.some(path => pathname === path || (path !== "/" && pathname.startsWith(`${path}/`)));
}

export function isExplorerPath(pathname: string) {
  return isActiveNavLink(EXPLORER_NAV_LINK, pathname);
}
