import { describe, expect, it } from "bun:test";

import { parseRootDirectory } from "./root-directory";

describe(parseRootDirectory.name, () => {
  it.each([
    { input: "apps/web", rootDirectory: "apps/web" },
    { input: "apps", rootDirectory: "apps" },
    { input: "  apps/web  ", rootDirectory: "apps/web" },
    { input: "./apps/web", rootDirectory: "apps/web" },
    { input: "apps/web/", rootDirectory: "apps/web" },
    { input: "apps//web", rootDirectory: "apps/web" },
    { input: "apps/./web/.", rootDirectory: "apps/web" },
    { input: "apps/my web", rootDirectory: "apps/my web" },
    { input: "apps/.config", rootDirectory: "apps/.config" },
    { input: "apps/web..old", rootDirectory: "apps/web..old" },
    { input: "apps/...", rootDirectory: "apps/..." },
    { input: "apps/-web", rootDirectory: "apps/-web" },
    { input: "apps/$(reboot)", rootDirectory: "apps/$(reboot)" },
    { input: "apps/'web\"", rootDirectory: "apps/'web\"" },
    { input: "apps/wéb", rootDirectory: "apps/wéb" },
    { input: "apps/\ud83d\ude80", rootDirectory: "apps/\ud83d\ude80" }
  ])("normalizes $input to $rootDirectory", ({ input, rootDirectory }) => {
    expect(parseRootDirectory(input)).toEqual({ ok: true, rootDirectory });
  });

  it.each(["", "   ", ".", "./", "./.", ".//./"])("reads %j as the repository root", input => {
    expect(parseRootDirectory(input)).toEqual({ ok: true, rootDirectory: null });
  });

  it.each(["..", "../web", "apps/../../web", "apps/..", "./..", "apps/web/..", "apps//..//web"])("refuses %j, which climbs out with ..", input => {
    expect(parseRootDirectory(input)).toEqual({ ok: false, reason: "The root directory cannot leave the repository with .." });
  });

  it.each(["/", "/apps/web", "  /apps/web", "//apps/web", "/etc/passwd"])("refuses the absolute path %j", input => {
    expect(parseRootDirectory(input)).toEqual({ ok: false, reason: "Enter the root directory relative to the repository, like apps/web" });
  });

  it.each(["apps\\web", "..\\web", "C:\\web", "\\\\server\\share"])("refuses %j, which holds a backslash", input => {
    expect(parseRootDirectory(input)).toEqual({ ok: false, reason: "Separate the folders of the root directory with /, not \\" });
  });

  it.each([
    { name: "a null byte", input: "apps/web\u0000/../.." },
    { name: "a line break", input: "apps/web\nrm -rf /" },
    { name: "a carriage return", input: "apps/\rweb" },
    { name: "a tab", input: "apps/\tweb" },
    { name: "a trailing line break", input: "apps/web\n" },
    { name: "an escape", input: "apps/\u001b[31mweb" },
    { name: "a delete", input: "apps/web\u007f" },
    { name: "a C1 control", input: "apps/\u0085web" },
    { name: "a right-to-left override", input: "apps/\u202eweb" },
    { name: "a zero-width space", input: "apps/\u200bweb" },
    { name: "a lone high surrogate", input: "apps/\ud800" },
    { name: "a lone low surrogate", input: "apps/\udc00web" }
  ])("refuses a path holding $name", ({ input }) => {
    expect(parseRootDirectory(input)).toEqual({ ok: false, reason: "The root directory cannot hold control or invalid characters" });
  });
});
