"use client";
import { useEffect, useRef, useState } from "react";
import { extractApiErrorMessage } from "@akashnetwork/openapi-sdk";
import { buttonVariants, Spinner } from "@akashnetwork/ui/components";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { NextSeo } from "next-seo";

import { recallImportProject } from "@src/components/apps/importProject/importProject";
import Layout from "@src/components/layout/Layout";
import { useConnectGithubInstallationMutation } from "@src/queries/useAppsQuery";
import { UrlService } from "@src/utils/urlUtils";

export const DEPENDENCIES = { Layout, useRouter, useConnectGithubInstallationMutation };

const CONNECT_FAILURE = "Couldn't connect this GitHub account. Start connecting again from the import page.";

type Props = { installationId?: string; code?: string; state?: string; dependencies?: typeof DEPENDENCIES };

/** Where GitHub sends the browser back after the app is installed. It hands what GitHub sent to the API once, then returns to the import page. */
export function GithubCallbackPage({ installationId, code, state, dependencies: d = DEPENDENCIES }: Props) {
  const router = d.useRouter();
  const { mutate: connect, isError, error } = d.useConnectGithubInstallationMutation();
  const hasStarted = useRef(false);
  const isComplete = !!installationId && !!code && !!state;
  const [importPage, setImportPage] = useState(UrlService.importApp());

  useEffect(function returnToTheProjectTheImportStartedIn() {
    setImportPage(UrlService.importApp({ projectId: recallImportProject() }));
  }, []);

  useEffect(
    function connectOnce() {
      if (!installationId || !code || !state || hasStarted.current) return;

      hasStarted.current = true;
      connect({ data: { installationId, code, state } }, { onSuccess: () => router.replace(UrlService.importApp({ projectId: recallImportProject() })) });
    },
    [installationId, code, state, connect, router]
  );

  return (
    <d.Layout background="dots">
      <NextSeo title="Connecting GitHub" />
      <div className="mx-auto mt-16 flex max-w-md flex-col items-center gap-4 rounded-xl border bg-card p-8 text-center">
        {isComplete && !isError ? (
          <>
            <Spinner size="medium" />
            <p className="text-sm text-muted-foreground">Connecting your GitHub account…</p>
          </>
        ) : (
          <>
            <h1 className="text-base font-semibold">GitHub was not connected</h1>
            <p role="alert" className="text-sm text-muted-foreground">
              {isComplete ? extractApiErrorMessage(error) ?? CONNECT_FAILURE : "GitHub did not send what Console needs to finish connecting."}
            </p>
            <Link href={importPage} className={buttonVariants({ variant: "outline", size: "sm" })}>
              Back to import
            </Link>
          </>
        )}
      </div>
    </d.Layout>
  );
}
