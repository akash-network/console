import { mkdir, writeFile } from "fs/promises";
import escapeHtml from "lodash/escape";
import { join } from "path";

import type { YearRecapPreview } from "@src/year-recap/services/year-recap-send/year-recap-campaign.service";

/** One file per recap, named by user id, plus an index.html that links them in send order. */
export async function writeYearRecapPreviews(dir: string, previews: YearRecapPreview[]): Promise<void> {
  await mkdir(dir, { recursive: true });

  for (const { userId, html } of previews) {
    await writeFile(join(dir, `${userId}.html`), html);
  }

  const rows = previews.map(
    ({ userId, email, deployments }) =>
      `<li><a href="${escapeHtml(userId)}.html">${escapeHtml(email ?? userId)}</a> · ${deployments.toLocaleString("en-US")} deployments</li>`
  );

  await writeFile(join(dir, "index.html"), `<!DOCTYPE html><meta charset="UTF-8"><title>Year recap previews</title><ol>${rows.join("")}</ol>`);
}
