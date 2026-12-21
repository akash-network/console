import { describe, expect, it } from "bun:test";

import { grantRegistryAccess, type RegistryGrant } from "./registry-scope";

const APP_GRANTS: RegistryGrant[] = [
  { repository: "apps/app-1", actions: ["pull", "push"] },
  { repository: "base/heroku-24", actions: ["pull"] }
];

describe(grantRegistryAccess.name, () => {
  it("grants every requested action a grant allows on the repository", () => {
    expect(grantRegistryAccess(["repository:apps/app-1:push,pull"], APP_GRANTS)).toEqual([
      { type: "repository", name: "apps/app-1", actions: ["pull", "push"] }
    ]);
  });

  it("drops the requested actions no grant allows", () => {
    expect(grantRegistryAccess(["repository:base/heroku-24:pull,push"], APP_GRANTS)).toEqual([
      { type: "repository", name: "base/heroku-24", actions: ["pull"] }
    ]);
  });

  it("grants only the actions requested, not everything a grant allows", () => {
    expect(grantRegistryAccess(["repository:apps/app-1:pull"], APP_GRANTS)).toEqual([{ type: "repository", name: "apps/app-1", actions: ["pull"] }]);
  });

  it("grants nothing on a repository no grant names, as for a mount from another App", () => {
    expect(grantRegistryAccess(["repository:apps/app-1:push,pull", "repository:apps/app-2:pull"], APP_GRANTS)).toEqual([
      { type: "repository", name: "apps/app-1", actions: ["pull", "push"] }
    ]);
  });

  it("does not take a repository whose name only starts like a granted one for it", () => {
    expect(grantRegistryAccess(["repository:apps/app-10:pull", "repository:apps/app-1/nested:pull"], APP_GRANTS)).toEqual([]);
  });

  it("answers each scope of a request that carries several", () => {
    expect(grantRegistryAccess(["repository:apps/app-1:push,pull", "repository:base/heroku-24:pull"], APP_GRANTS)).toEqual([
      { type: "repository", name: "apps/app-1", actions: ["pull", "push"] },
      { type: "repository", name: "base/heroku-24", actions: ["pull"] }
    ]);
  });

  it("reads several scopes separated by spaces in one parameter", () => {
    expect(grantRegistryAccess(["repository:apps/app-1:push  repository:base/heroku-24:pull"], APP_GRANTS)).toEqual([
      { type: "repository", name: "apps/app-1", actions: ["push"] },
      { type: "repository", name: "base/heroku-24", actions: ["pull"] }
    ]);
  });

  it("merges the actions of a repository asked for twice", () => {
    expect(grantRegistryAccess(["repository:apps/app-1:push", "repository:apps/app-1:pull"], APP_GRANTS)).toEqual([
      { type: "repository", name: "apps/app-1", actions: ["pull", "push"] }
    ]);
  });

  it("grants every repository below a namespace grant", () => {
    const grants: RegistryGrant[] = [{ repository: "apps/*", actions: ["pull", "push"] }];

    expect(grantRegistryAccess(["repository:apps/app-1:push", "repository:apps/team/app-2:pull", "repository:appsx/app-3:pull"], grants)).toEqual([
      { type: "repository", name: "apps/app-1", actions: ["push"] },
      { type: "repository", name: "apps/team/app-2", actions: ["pull"] }
    ]);
  });

  it("does not take the namespace itself for a repository below it", () => {
    expect(grantRegistryAccess(["repository:apps:pull"], [{ repository: "apps/*", actions: ["pull"] }])).toEqual([]);
  });

  it("never grants the catalog, even to a grant covering every App", () => {
    const grants: RegistryGrant[] = [{ repository: "apps/*", actions: ["pull", "push"] }];

    expect(grantRegistryAccess(["registry:catalog:*", "registry:catalog:pull"], grants)).toEqual([]);
  });

  it("grants nothing on a resource type other than a plain repository", () => {
    expect(grantRegistryAccess(["repository(plugin):apps/app-1:pull", "repositoryx:apps/app-1:pull"], APP_GRANTS)).toEqual([]);
  });

  it("never grants delete or the wildcard action", () => {
    expect(grantRegistryAccess(["repository:apps/app-1:delete,*,pull"], APP_GRANTS)).toEqual([{ type: "repository", name: "apps/app-1", actions: ["pull"] }]);
  });

  it.each(["", "repository", "repository:apps/app-1", "repository:apps/app-1:", "pull"])("grants nothing for the malformed scope %j", scope => {
    expect(grantRegistryAccess([scope], APP_GRANTS)).toEqual([]);
  });

  it.each(["apps/../apps/app-1", "Apps/app-1", "apps/app-1/", "/apps/app-1", "apps//app-1", "apps/app-1:tag"])(
    "grants nothing for the repository name %j",
    name => {
      expect(grantRegistryAccess([`repository:${name}:pull`], [{ repository: "apps/*", actions: ["pull"] }])).toEqual([]);
    }
  );

  it("reads a repository name with every separator a registry allows", () => {
    const name = "apps/app_1.web__x--y-z";

    expect(grantRegistryAccess([`repository:${name}:pull`], [{ repository: "apps/*", actions: ["pull"] }])).toEqual([
      { type: "repository", name, actions: ["pull"] }
    ]);
  });

  it("grants a repository name of the longest length a registry allows, and nothing above it", () => {
    const longest = `apps/${"a".repeat(250)}`;

    expect(grantRegistryAccess([`repository:${longest}:pull`, `repository:${longest}b:pull`], [{ repository: "apps/*", actions: ["pull"] }])).toEqual([
      { type: "repository", name: longest, actions: ["pull"] }
    ]);
  });

  it("grants nothing when nothing is requested, as for a login", () => {
    expect(grantRegistryAccess([], APP_GRANTS)).toEqual([]);
  });
});
