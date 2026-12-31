"use client";
import { type FormEvent, useState } from "react";
import { extractApiErrorCode } from "@akashnetwork/openapi-sdk";
import { Button, GithubLogo, Input, LoadingButton, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, Spinner } from "@akashnetwork/ui/components";
import { Globe, Lock, Search } from "lucide-react";

import { rememberImportProject } from "@src/components/apps/importProject/importProject";
import { useCreateGithubAuthorizeUrlMutation, useGithubInstallationsQuery, useGithubRepositoriesQuery } from "@src/queries/useAppsQuery";

export const DEPENDENCIES = { useGithubInstallationsQuery, useGithubRepositoriesQuery, useCreateGithubAuthorizeUrlMutation };

const APP_IMPORT_FORBIDDEN = "app_import_forbidden";
const IMPORT_FORBIDDEN_EXPLANATION = "Importing a repository needs write access to a project in this organization. Ask an owner or admin for access.";
const CONNECTION_FAILURE = "Couldn't load your GitHub accounts. Try again in a moment.";

export type ChosenRepository = { repository: string; githubInstallationId?: string };

type Props = {
  /** The repository Console is reading right now, whose row shows the progress. */
  readingRepository?: string;
  error?: string;
  /** The project the import was started in, which the way back from GitHub returns to. */
  projectId?: string;
  onChoose: (chosen: ChosenRepository) => void;
  redirectTo?: (url: string) => void;
  dependencies?: typeof DEPENDENCIES;
};

/** Two ways in: a repository a connected GitHub account shares with Console, or any public repository by its address. */
export function RepositorySource({
  readingRepository,
  error,
  projectId,
  onChoose,
  redirectTo = url => window.location.assign(url),
  dependencies: d = DEPENDENCIES
}: Props) {
  const connection = d.useGithubInstallationsQuery();
  const installations = connection.data?.installations ?? [];
  const [selectedInstallationId, setSelectedInstallationId] = useState<string>();
  const installationId = selectedInstallationId ?? installations[0]?.id;
  const repositories = d.useGithubRepositoriesQuery(installationId);
  const authorizeUrl = d.useCreateGithubAuthorizeUrlMutation();
  const [search, setSearch] = useState("");
  const [publicRepository, setPublicRepository] = useState("");
  const matching = (repositories.data ?? []).filter(repository => repository.name.toLowerCase().includes(search.trim().toLowerCase()));
  const isReading = !!readingRepository;

  const connectGithub = async () => {
    const { data } = await authorizeUrl.mutateAsync(undefined);
    rememberImportProject(projectId);
    redirectTo(data.url);
  };

  const choosePublicRepository = (event: FormEvent) => {
    event.preventDefault();
    if (publicRepository.trim()) onChoose({ repository: publicRepository.trim() });
  };

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <section aria-labelledby="github-source" className="rounded-xl border bg-card p-5">
        <div className="flex flex-wrap items-center gap-3">
          <h2 id="github-source" className="mr-auto flex items-center gap-2 text-base font-semibold">
            <GithubLogo className="h-4 w-4" aria-hidden="true" />
            Import from GitHub
          </h2>
          {installations.length > 0 && (
            <LoadingButton variant="outline" size="sm" loading={authorizeUrl.isPending} onClick={connectGithub}>
              Add GitHub account
            </LoadingButton>
          )}
        </div>

        {connection.isLoading && (
          <p className="mt-4 flex items-center gap-2 text-sm text-muted-foreground">
            <Spinner size="small" />
            Loading your GitHub accounts…
          </p>
        )}

        {connection.isError && (
          <p role="alert" className="mt-4 text-sm text-muted-foreground">
            {extractApiErrorCode(connection.error) === APP_IMPORT_FORBIDDEN ? IMPORT_FORBIDDEN_EXPLANATION : CONNECTION_FAILURE}
          </p>
        )}

        {connection.data && !connection.data.isConfigured && (
          <p className="mt-4 text-sm text-muted-foreground">
            GitHub is not connected to this Console environment yet, so only public repositories can be imported, by their address.
          </p>
        )}

        {connection.data?.isConfigured && installations.length === 0 && (
          <div className="mt-4 flex flex-col items-start gap-3">
            <p className="text-sm text-muted-foreground">
              Connect a GitHub account and pick the repositories Console may read. Console gets read-only access to those repositories and nothing else.
            </p>
            <LoadingButton loading={authorizeUrl.isPending} onClick={connectGithub}>
              <GithubLogo className="mr-2 h-4 w-4" aria-hidden="true" />
              Connect GitHub
            </LoadingButton>
            {authorizeUrl.isError && (
              <p role="alert" className="text-sm text-destructive">
                Couldn&apos;t start connecting GitHub. Try again in a moment.
              </p>
            )}
          </div>
        )}

        {installations.length > 0 && (
          <div className="mt-4 flex flex-col gap-3">
            <div className="flex flex-wrap gap-2">
              <Select value={installationId} onValueChange={setSelectedInstallationId}>
                <SelectTrigger className="w-[200px]" aria-label="GitHub account">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {installations.map(installation => (
                    <SelectItem key={installation.id} value={installation.id}>
                      {installation.accountLogin}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Input
                aria-label="Search repositories"
                placeholder="Search repositories"
                value={search}
                onChange={event => setSearch(event.target.value)}
                startIcon={<Search className="ml-2 h-4 w-4 text-muted-foreground" aria-hidden="true" />}
                className="min-w-[200px] flex-1"
              />
            </div>

            {repositories.isLoading && (
              <p className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
                <Spinner size="small" />
                Loading repositories…
              </p>
            )}
            {repositories.isError && (
              <p role="alert" className="py-4 text-sm text-muted-foreground">
                Couldn&apos;t load the repositories of this account.
              </p>
            )}
            {repositories.isSuccess && matching.length === 0 && (
              <p className="py-4 text-sm text-muted-foreground">No repository matches. Console only sees the repositories chosen on GitHub for this account.</p>
            )}
            {matching.length > 0 && (
              <ul className="divide-y rounded-lg border">
                {matching.map(repository => (
                  <li key={repository.name} className="flex items-center gap-3 px-3 py-2.5">
                    {repository.isPrivate ? (
                      <Lock className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-label="Private" />
                    ) : (
                      <Globe className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-label="Public" />
                    )}
                    <span className="mr-auto truncate text-sm font-medium">{repository.name}</span>
                    <LoadingButton
                      size="sm"
                      variant="outline"
                      loading={readingRepository === repository.name}
                      disabled={isReading}
                      aria-label={`Import ${repository.name}`}
                      onClick={() => onChoose({ repository: repository.name, githubInstallationId: installationId })}
                    >
                      Import
                    </LoadingButton>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </section>

      <section aria-labelledby="public-source" className="self-start rounded-xl border bg-card p-5">
        <h2 id="public-source" className="flex items-center gap-2 text-base font-semibold">
          <Globe className="h-4 w-4" aria-hidden="true" />
          Public repository
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Deploy any public GitHub repository by its address. Without a connected account Console is not told about pushes, so these Apps update when you
          redeploy them.
        </p>
        <form onSubmit={choosePublicRepository} className="mt-4 flex flex-col gap-3">
          <Input
            label="Repository address"
            placeholder="https://github.com/owner/repository"
            value={publicRepository}
            onChange={event => setPublicRepository(event.target.value)}
          />
          <Button type="submit" variant="outline" disabled={isReading || !publicRepository.trim()} className="self-start">
            Continue
          </Button>
        </form>
      </section>

      {error && (
        <p role="alert" className="text-sm text-destructive lg:col-span-2">
          {error}
        </p>
      )}
    </div>
  );
}
