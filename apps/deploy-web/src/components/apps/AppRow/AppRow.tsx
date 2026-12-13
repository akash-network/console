"use client";
import { GithubLogo, TableCell, TableRow } from "@akashnetwork/ui/components";
import { ExternalLink } from "lucide-react";
import Link from "next/link";

import { UrlService } from "@src/utils/urlUtils";
import type { App } from "../appBuild/appBuild";
import { commitTitleOf } from "../appBuild/appBuild";
import { AppBuildStatus } from "../AppBuildStatus/AppBuildStatus";

type Props = { app: App };

/** A Git deployment in the deployments table before it has a deployment of its own: still building, or with nothing running. */
export function AppRow({ app }: Props) {
  const build = app.latestBuild;

  return (
    <TableRow>
      <TableCell>{build ? <AppBuildStatus status={build.status} /> : <span className="text-sm text-muted-foreground">Not deployed</span>}</TableCell>
      <TableCell>
        <Link href={UrlService.app(app.id)} className="block truncate font-semibold hover:underline">
          {app.name}
        </Link>
        <p className="mt-1 flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          <GithubLogo className="h-3.5 w-3.5 shrink-0" aria-label="Git repository" />
          <span className="truncate">{app.repository}</span>
          {build && <span className="truncate text-foreground">{commitTitleOf(build)}</span>}
        </p>
      </TableCell>
      <TableCell>
        {app.productionUrl ? (
          <a
            href={app.productionUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex max-w-full items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
          >
            <span className="truncate">{app.productionUrl.replace(/^https?:\/\//, "")}</span>
            <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
          </a>
        ) : (
          <span className="text-sm text-muted-foreground">No address yet</span>
        )}
      </TableCell>
      <TableCell className="text-sm text-muted-foreground">
        {app.cpu} CPU · {app.memory}
      </TableCell>
      <TableCell />
    </TableRow>
  );
}
