import { describe, expect, it } from "bun:test";

import { parseRepositoryReference, toRepositoryName } from "./repository-reference";

describe(parseRepositoryReference.name, () => {
  it.each([
    ["the short form", "akash-network/console", { owner: "akash-network", name: "console" }],
    ["the short form with a .git suffix", "akash-network/console.git", { owner: "akash-network", name: "console" }],
    ["a GitHub URL", "https://github.com/akash-network/console", { owner: "akash-network", name: "console" }],
    ["a GitHub URL with a .git suffix", "https://github.com/akash-network/console.git", { owner: "akash-network", name: "console" }],
    ["a GitHub URL with a trailing slash", "https://github.com/akash-network/console/", { owner: "akash-network", name: "console" }],
    ["a GitHub URL with a .git suffix and a trailing slash", "https://github.com/akash-network/console.git/", { owner: "akash-network", name: "console" }],
    ["surrounding whitespace", "  akash-network/console \n", { owner: "akash-network", name: "console" }],
    ["a name with dots, underscores and dashes", "owner/my_site.github-io", { owner: "owner", name: "my_site.github-io" }],
    ["a name of three dots", "owner/...", { owner: "owner", name: "..." }],
    ["a one-character owner", "a/b", { owner: "a", name: "b" }],
    ["a 39-character owner", `${"a".repeat(39)}/repo`, { owner: "a".repeat(39), name: "repo" }],
    ["a 100-character name", `owner/${"n".repeat(100)}`, { owner: "owner", name: "n".repeat(100) }]
  ])("reads %s", (_, input, expected) => {
    expect(parseRepositoryReference(input)).toEqual(expected);
  });

  it.each([
    ["a name of one dot", "owner/."],
    ["a name of two dots", "owner/.."],
    ["a GitHub URL naming one dot", "https://github.com/owner/."],
    ["a GitHub URL naming two dots", "https://github.com/owner/../"],
    ["an owner starting with a dash", "-owner/repo"],
    ["an owner of 40 characters", `${"a".repeat(40)}/repo`],
    ["a name of 101 characters", `owner/${"n".repeat(101)}`],
    ["a name with a space", "owner/my repo"],
    ["a name with a slash", "owner/repo/extra"],
    ["a missing name", "owner/"],
    ["a plain HTTP URL", "http://github.com/owner/repo"],
    ["another host", "https://gitlab.com/owner/repo"],
    ["a URL with extra path segments", "https://github.com/owner/repo/tree/main"],
    ["an empty string", ""]
  ])("refuses %s", (_, input) => {
    expect(parseRepositoryReference(input)).toBeUndefined();
  });
});

describe(toRepositoryName.name, () => {
  it("joins the owner and the name", () => {
    expect(toRepositoryName({ owner: "akash-network", name: "console" })).toBe("akash-network/console");
  });
});
