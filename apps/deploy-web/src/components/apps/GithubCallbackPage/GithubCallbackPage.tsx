"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { extractApiErrorMessage } from "@akashnetwork/openapi-sdk";
import { buttonVariants, LoadingButton, Spinner } from "@akashnetwork/ui/components";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { NextSeo } from "next-seo";

import { recallImportProject } from "@src/components/apps/importProject/importProject";
import Layout from "@src/components/layout/Layout";
import { useConnectGithubInstallationMutation, useCreateGithubAuthorizationMutation, useCreateGithubInstallUrlMutation } from "@src/queries/useAppsQuery";
import { UrlService } from "@src/utils/urlUtils";

export const DEPENDENCIES = {
  Layout,
  useRouter,
  useConnectGithubInstallationMutation,
  useCreateGithubAuthorizationMutation,
  useCreateGithubInstallUrlMutation
};

const CONNECT_FAILURE = "Couldn't connect this GitHub account. Start connecting again from the import page.";

type ReachableInstallation = NonNullable<ReturnType<typeof useCreateGithubAuthorizationMutation>["data"]>["data"]["installations"][number];

type Props = {
  installationId?: string;
  code?: string;
  state?: string;
  redirectTo?: (url: string) => void;
  dependencies?: typeof DEPENDENCIES;
};

/** Where GitHub sends the browser back: with an installation after an install, or with only a code after an authorization. */
export function GithubCallbackPage({ installationId, code, state, redirectTo = url => window.location.assign(url), dependencies: d = DEPENDENCIES }: Props) {
  const router = d.useRouter();
  const connection = d.useConnectGithubInstallationMutation();
  const authorization = d.useCreateGithubAuthorizationMutation();
  const installUrl = d.useCreateGithubInstallUrlMutation();
  const { mutate: connect } = connection;
  const { mutate: authorize } = authorization;
  const { mutate: createInstallUrl } = installUrl;
  const hasStarted = useRef(false);
  const [importPage, setImportPage] = useState(UrlService.importApp());
  const [chosenInstallation, setChosenInstallation] = useState<string>();

  useEffect(function returnToTheProjectTheImportStartedIn() {
    setImportPage(UrlService.importApp({ projectId: recallImportProject() }));
  }, []);

  const returnToImport = useCallback(() => router.replace(UrlService.importApp({ projectId: recallImportProject() })), [router]);

  const installOnAnotherAccount = useCallback(
    () => createInstallUrl(undefined, { onSuccess: ({ data }) => redirectTo(data.url) }),
    [createInstallUrl, redirectTo]
  );

  useEffect(
    function finishConnectingOnce() {
      if (!code || !state || hasStarted.current) return;

      hasStarted.current = true;

      if (installationId) {
        connect({ data: { installationId, code, state } }, { onSuccess: returnToImport });
      } else {
        authorize(
          { data: { code, state } },
          {
            onSuccess: ({ data }) => {
              if (data.installations.length === 0) installOnAnotherAccount();
            }
          }
        );
      }
    },
    [installationId, code, state, connect, authorize, returnToImport, installOnAnotherAccount]
  );

  const connectInstallation = (choice: string) => {
    setChosenInstallation(choice);
    connect({ data: { choice } }, { onSuccess: returnToImport });
  };

  const renderContent = () => {
    if (!code || !state) return <NotConnected message="GitHub did not send what Console needs to finish connecting." importPage={importPage} />;

    if (installationId) {
      return connection.isError ? (
        <NotConnected message={extractApiErrorMessage(connection.error) ?? CONNECT_FAILURE} importPage={importPage} />
      ) : (
        <Working text="Connecting your GitHub account…" />
      );
    }

    if (authorization.isError) return <NotConnected message={extractApiErrorMessage(authorization.error) ?? CONNECT_FAILURE} importPage={importPage} />;

    const installations = authorization.data?.data.installations;

    if (!installations) return <Working text="Looking up your GitHub accounts…" />;

    if (installations.length === 0) {
      return installUrl.isError ? (
        <NotConnected message={extractApiErrorMessage(installUrl.error) ?? CONNECT_FAILURE} importPage={importPage} />
      ) : (
        <Working text="Opening GitHub…" />
      );
    }

    const failedMutation = [connection, installUrl].find(mutation => mutation.isError);

    return (
      <InstallationPicker
        installations={installations}
        connectingInstallation={connection.isError ? undefined : chosenInstallation}
        isOpeningGithub={installUrl.isPending}
        error={failedMutation && (extractApiErrorMessage(failedMutation.error) ?? CONNECT_FAILURE)}
        importPage={importPage}
        onConnect={connectInstallation}
        onInstall={installOnAnotherAccount}
      />
    );
  };

  return (
    <d.Layout background="dots">
      <NextSeo title="Connecting GitHub" />
      <div className="mx-auto mt-16 flex max-w-md flex-col items-center gap-4 rounded-xl border bg-card p-8 text-center">{renderContent()}</div>
    </d.Layout>
  );
}

function Working({ text }: { text: string }) {
  return (
    <>
      <Spinner size="medium" />
      <p className="text-sm text-muted-foreground">{text}</p>
    </>
  );
}

function BackToImport({ importPage }: { importPage: string }) {
  return (
    <Link href={importPage} className={buttonVariants({ variant: "outline", size: "sm" })}>
      Back to import
    </Link>
  );
}

function NotConnected({ message, importPage }: { message: string; importPage: string }) {
  return (
    <>
      <h1 className="text-base font-semibold">GitHub was not connected</h1>
      <p role="alert" className="text-sm text-muted-foreground">
        {message}
      </p>
      <BackToImport importPage={importPage} />
    </>
  );
}

type InstallationPickerProps = {
  installations: ReachableInstallation[];
  connectingInstallation?: string;
  isOpeningGithub: boolean;
  error?: string;
  importPage: string;
  onConnect: (choice: string) => void;
  onInstall: () => void;
};

function InstallationPicker({ installations, connectingInstallation, isOpeningGithub, error, importPage, onConnect, onInstall }: InstallationPickerProps) {
  const isConnecting = !!connectingInstallation;

  return (
    <>
      <h1 className="text-base font-semibold">Choose a GitHub account</h1>
      <p className="text-sm text-muted-foreground">
        Console&apos;s GitHub app is already installed on these accounts. Accounts where you can&apos;t see every repository aren&apos;t listed.
      </p>
      <ul className="w-full divide-y rounded-lg border text-left">
        {installations.map(installation => (
          <li key={installation.choice} className="flex items-center gap-3 px-3 py-2.5">
            <span className="mr-auto truncate text-sm font-medium">{installation.accountLogin}</span>
            {installation.connectedId ? (
              <span className="text-sm text-muted-foreground">Connected</span>
            ) : (
              <LoadingButton
                size="sm"
                variant="outline"
                loading={connectingInstallation === installation.choice}
                disabled={isConnecting || isOpeningGithub}
                aria-label={`Connect ${installation.accountLogin}`}
                onClick={() => onConnect(installation.choice)}
              >
                Connect
              </LoadingButton>
            )}
          </li>
        ))}
      </ul>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex flex-wrap justify-center gap-2">
        <LoadingButton size="sm" variant="outline" loading={isOpeningGithub} disabled={isConnecting} onClick={onInstall}>
          Install on another GitHub account
        </LoadingButton>
        <BackToImport importPage={importPage} />
      </div>
    </>
  );
}
