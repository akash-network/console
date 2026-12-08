"use client";
import { useState } from "react";
import { extractApiErrorMessage } from "@akashnetwork/openapi-sdk";
import { useRouter, useSearchParams } from "next/navigation";
import { NextSeo } from "next-seo";

import Layout from "@src/components/layout/Layout";
import { useCreateAppMutation, usePreviewAppRepositoryMutation } from "@src/queries/useAppsQuery";
import { UrlService } from "@src/utils/urlUtils";
import type { RepositoryPreview } from "../appBuild/appBuild";
import { AppsPageHeader } from "../AppsPageHeader/AppsPageHeader";
import { type AppConfiguration, ConfigureApp } from "../ConfigureApp/ConfigureApp";
import { type ChosenRepository, RepositorySource } from "../RepositorySource/RepositorySource";

export const DEPENDENCIES = { Layout, RepositorySource, ConfigureApp, useRouter, useSearchParams, usePreviewAppRepositoryMutation, useCreateAppMutation };

const READ_FAILURE = "Couldn't read this repository. Check the address and try again.";
const DEPLOY_FAILURE = "Couldn't start the deployment. Try again in a moment.";

type Props = { dependencies?: typeof DEPENDENCIES };

type Chosen = ChosenRepository & { preview: RepositoryPreview };

/** Two steps: pick a repository, then confirm what Console worked out about it. The first deploy starts from the second. */
export function ImportAppPage({ dependencies: d = DEPENDENCIES }: Props) {
  const router = d.useRouter();
  const projectId = d.useSearchParams()?.get("projectId") ?? undefined;
  const previewRepository = d.usePreviewAppRepositoryMutation();
  const createApp = d.useCreateAppMutation();
  const [reading, setReading] = useState<string>();
  const [chosen, setChosen] = useState<Chosen>();

  const readRepository = async (source: ChosenRepository) => {
    setReading(source.repository);
    try {
      const { data: preview } = await previewRepository.mutateAsync({ data: source });
      setChosen({ ...source, preview });
    } finally {
      setReading(undefined);
    }
  };

  const startReading = (source: ChosenRepository) => {
    readRepository(source).catch(() => undefined);
  };

  const deploy = async (source: Chosen, configuration: AppConfiguration) => {
    const { data: app } = await createApp.mutateAsync({
      data: { ...configuration, projectId, repository: source.preview.repository, githubInstallationId: source.githubInstallationId }
    });
    router.push(app.latestBuild ? UrlService.appDeployment(app.id, app.latestBuild.id) : UrlService.app(app.id));
  };

  const startDeploy = (source: Chosen, configuration: AppConfiguration) => {
    deploy(source, configuration).catch(() => undefined);
  };

  return (
    <d.Layout background="dots" disableContainer>
      <NextSeo title="Deploy a Git repository" />
      <AppsPageHeader title="Deploy a Git repository" root={{ label: "New deployment", href: UrlService.newDeployment({ projectId }) }} />

      <div className="container p-4 pb-8 sm:p-6">
        {chosen ? (
          <d.ConfigureApp
            preview={chosen.preview}
            isDeploying={createApp.isPending}
            error={createApp.isError ? extractApiErrorMessage(createApp.error) ?? DEPLOY_FAILURE : undefined}
            onDeploy={configuration => startDeploy(chosen, configuration)}
            onBack={() => setChosen(undefined)}
          />
        ) : (
          <d.RepositorySource
            projectId={projectId}
            readingRepository={reading}
            error={previewRepository.isError ? extractApiErrorMessage(previewRepository.error) ?? READ_FAILURE : undefined}
            onChoose={startReading}
          />
        )}
      </div>
    </d.Layout>
  );
}
