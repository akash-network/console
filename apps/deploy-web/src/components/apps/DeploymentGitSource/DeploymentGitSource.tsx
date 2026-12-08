"use client";
import { GithubLogo } from "@akashnetwork/ui/components";

import { useDeploymentApp } from "@src/hooks/useDeploymentApp/useDeploymentApp";
import { commitTitleOf } from "../appBuild/appBuild";

export const DEPENDENCIES = { useDeploymentApp };

type Props = { dseq: string; dependencies?: typeof DEPENDENCIES };

/** Marks a deployment that Console builds from a Git repository, with the commit it last built. */
export function DeploymentGitSource({ dseq, dependencies: d = DEPENDENCIES }: Props) {
  const app = d.useDeploymentApp(dseq);

  if (!app) return null;

  return (
    <p className="mt-1 flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
      <GithubLogo className="h-3.5 w-3.5 shrink-0" aria-label="Git repository" />
      <span className="truncate">{app.repository}</span>
      {app.latestBuild && <span className="truncate text-foreground">{commitTitleOf(app.latestBuild)}</span>}
    </p>
  );
}
