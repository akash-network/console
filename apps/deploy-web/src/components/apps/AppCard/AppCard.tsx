import { GithubLogo } from "@akashnetwork/ui/components";
import { ExternalLink, Folder, GitBranch, GitCommitHorizontal } from "lucide-react";
import Link from "next/link";

import { formatRelativeTime } from "@src/utils/relativeTime";
import { UrlService } from "@src/utils/urlUtils";
import type { App } from "../appBuild/appBuild";
import { commitTitleOf } from "../appBuild/appBuild";
import { AppBuildStatus } from "../AppBuildStatus/AppBuildStatus";

type Props = { app: App };

/** The whole card opens the App; the address is a link of its own so it can be opened without leaving the list. */
export function AppCard({ app }: Props) {
  const build = app.latestBuild;

  return (
    <article className="relative flex flex-col gap-4 rounded-xl border bg-card p-5 transition-colors hover:border-foreground/30">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="truncate text-base font-semibold">
            <Link href={UrlService.app(app.id)} className="after:absolute after:inset-0">
              {app.name}
            </Link>
          </h2>
          {app.productionUrl ? (
            <a
              href={app.productionUrl}
              target="_blank"
              rel="noreferrer"
              className="relative z-10 mt-0.5 inline-flex max-w-full items-center gap-1 truncate text-[13px] text-muted-foreground hover:text-foreground"
            >
              <span className="truncate">{app.productionUrl.replace(/^https?:\/\//, "")}</span>
              <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
            </a>
          ) : (
            <p className="mt-0.5 text-[13px] text-muted-foreground">No address yet</p>
          )}
        </div>
        {build && <AppBuildStatus status={build.status} />}
      </div>

      <div className="flex flex-col gap-1.5 text-[13px] text-muted-foreground">
        <p className="flex items-center gap-1.5">
          <GithubLogo className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="truncate">{app.repository}</span>
          {app.rootDirectory && (
            <>
              <Folder className="ml-1 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate font-mono">{app.rootDirectory}</span>
            </>
          )}
        </p>
        {build && (
          <p className="flex items-center gap-1.5">
            <GitCommitHorizontal className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate text-foreground">{commitTitleOf(build)}</span>
          </p>
        )}
        <p className="flex items-center gap-1.5">
          <GitBranch className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="truncate">{app.productionBranch}</span>
          {build && <span className="ml-auto whitespace-nowrap">{formatRelativeTime(build.createdAt)}</span>}
        </p>
      </div>
    </article>
  );
}
