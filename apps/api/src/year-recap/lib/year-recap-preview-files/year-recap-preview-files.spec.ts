import { mkdtemp, readdir, readFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { describe, expect, it } from "vitest";

import { writeYearRecapPreviews } from "./year-recap-preview-files";

describe(writeYearRecapPreviews.name, () => {
  it("writes each recap under its user id and an index linking them in order", async () => {
    const dir = join(await mkdtemp(join(tmpdir(), "year-recap-")), "nested");

    await writeYearRecapPreviews(dir, [
      { userId: "busy", email: "busy@example.com", deployments: 18432, html: "<p>busy</p>" },
      { userId: "quiet", email: null, deployments: 1, html: "<p>quiet</p>" }
    ]);

    expect((await readdir(dir)).sort()).toEqual(["busy.html", "index.html", "quiet.html"]);
    await expect(readFile(join(dir, "busy.html"), "utf8")).resolves.toBe("<p>busy</p>");
    await expect(readFile(join(dir, "index.html"), "utf8")).resolves.toBe(
      '<!DOCTYPE html><meta charset="UTF-8"><title>Year recap previews</title><ol>' +
        '<li><a href="busy.html">busy@example.com</a> · 18,432 deployments</li>' +
        '<li><a href="quiet.html">quiet</a> · 1 deployments</li></ol>'
    );
  });

  it("escapes an email that holds markup", async () => {
    const dir = await mkdtemp(join(tmpdir(), "year-recap-"));

    await writeYearRecapPreviews(dir, [{ userId: "x", email: "<b>@example.com", deployments: 2, html: "" }]);

    await expect(readFile(join(dir, "index.html"), "utf8")).resolves.toContain(">&lt;b&gt;@example.com</a>");
  });
});
