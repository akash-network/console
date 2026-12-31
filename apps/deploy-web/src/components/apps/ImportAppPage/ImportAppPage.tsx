"use client";
import { useRef, useState } from "react";
import { extractApiErrorMessage, isApiError } from "@akashnetwork/openapi-sdk";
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

const READ_FAILURE = "Couldn't read this repository right now. Try again in a moment.";
const DEPLOY_FAILURE = "Couldn't start the deployment. Try again in a moment.";
const INTERNAL_SERVER_ERROR = 500;

type Props = { dependencies?: typeof DEPENDENCIES };

type Chosen = ChosenRepository & { preview: RepositoryPreview; rootDirectory: string };

/** Two steps: pick a repository, then confirm what Console worked out about it. The first deploy starts from the second. */
export function ImportAppPage({ dependencies: d = DEPENDENCIES }: Props) {
  const router = d.useRouter();
  const projectId = d.useSearchParams()?.get("projectId") ?? undefined;
  const previewRepository = d.usePreviewAppRepositoryMutation();
  const detectInDirectory = d.usePreviewAppRepositoryMutation();
  const createApp = d.useCreateAppMutation();
  const [reading, setReading] = useState<string>();
  const [chosen, setChosen] = useState<Chosen>();
  const [detecting, setDetecting] = useState(false);
  const [detectionError, setDetectionError] = useState<string>();
  const latestDetection = useRef(0);

  const readRepository = async (source: ChosenRepository) => {
    setReading(source.repository);
    try {
      const { data: preview } = await previewRepository.mutateAsync({ data: source });
      setChosen({ ...source, preview, rootDirectory: "" });
    } finally {
      setReading(undefined);
    }
  };

  const detectIn = async (source: Chosen, rootDirectory: string) => {
    const detection = ++latestDetection.current;
    const isLatest = () => latestDetection.current === detection;
    setDetecting(true);
    setDetectionError(undefined);
    try {
      const { data: preview } = await detectInDirectory.mutateAsync({
        data: { repository: source.repository, githubInstallationId: source.githubInstallationId, rootDirectory }
      });
      if (isLatest()) setChosen({ ...source, preview, rootDirectory });
    } catch (error) {
      if (isLatest()) setDetectionError(reasonOf(error, READ_FAILURE));
    } finally {
      if (isLatest()) setDetecting(false);
    }
  };

  const goBack = () => {
    latestDetection.current++;
    setDetecting(false);
    setDetectionError(undefined);
    setChosen(undefined);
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
            detectedRootDirectory={chosen.rootDirectory}
            isDetecting={detecting}
            detectionError={detectionError}
            isDeploying={createApp.isPending}
            error={createApp.isError ? reasonOf(createApp.error, DEPLOY_FAILURE) : undefined}
            onRootDirectoryChange={rootDirectory => detectIn(chosen, rootDirectory)}
            onDeploy={configuration => startDeploy(chosen, configuration)}
            onBack={goBack}
          />
        ) : (
          <d.RepositorySource
            projectId={projectId}
            readingRepository={reading}
            error={previewRepository.isError ? reasonOf(previewRepository.error, READ_FAILURE) : undefined}
            onChoose={startReading}
          />
        )}
      </div>
    </d.Layout>
  );
}

/** An internal error's message tells the user nothing, so only a refusal the API explains is shown as is. */
function reasonOf(error: unknown, fallback: string): string {
  const isInternalError = isApiError(error) && error.status === INTERNAL_SERVER_ERROR;

  return (!isInternalError && extractApiErrorMessage(error)) || fallback;
}
