"use client";
import { useEffect, useRef, useState } from "react";
import { extractApiErrorMessage } from "@akashnetwork/openapi-sdk";
import { buttonVariants, Spinner } from "@akashnetwork/ui/components";
import Link from "next/link";
import { useRouter } from "next/router";
import { NextSeo } from "next-seo";

import Layout from "@src/components/layout/Layout";
import { useActiveOrganization } from "@src/context/OrganizationProvider/OrganizationProvider";
import { useCompleteCloudflareAuthorizationMutation } from "@src/queries/useCloudflareConnectionQueries";
import { UrlService } from "@src/utils/urlUtils";

export const DEPENDENCIES = { Layout, NextSeo, useRouter, useActiveOrganization, useCompleteCloudflareAuthorizationMutation };

type Props = {
  code?: string;
  state?: string;
  isDeclined?: boolean;
  dependencies?: typeof DEPENDENCIES;
};

/** Where Cloudflare sends the browser back after its owner authorized Console or declined. */
export function CloudflareCallbackPage({ code, state, isDeclined, dependencies: d = DEPENDENCIES }: Props) {
  const router = d.useRouter();
  const { activeOrganization, isError: hasNoOrganizations, switchOrganization } = d.useActiveOrganization();
  const { mutate: completeAuthorization, error } = d.useCompleteCloudflareAuthorizationMutation();
  const [isElsewhere, setIsElsewhere] = useState(false);
  const hasStarted = useRef(false);
  const settingsUrl = activeOrganization?.type === "team" ? UrlService.organizationSettings() : UrlService.userSettings();

  useEffect(
    function completeOnceInTheOrganizationThatStarted() {
      if (!code || !state || !activeOrganization || hasStarted.current) return;

      const [startedIn] = state.split(".");
      if (activeOrganization.id !== startedIn) {
        setIsElsewhere(!switchOrganization(startedIn, { destination: router.asPath }));
        return;
      }

      hasStarted.current = true;
      forgetWhatCloudflareSent();
      completeAuthorization({ data: { code, state } }, { onSuccess: () => router.replace(settingsUrl) });
    },
    [code, state, activeOrganization, switchOrganization, completeAuthorization, router, settingsUrl]
  );

  const failure = getFailure({ code, state, isDeclined, error, hasNoOrganizations, isElsewhere });

  return (
    <d.Layout background="dots">
      <d.NextSeo title="Connecting Cloudflare" />
      <div className="mx-auto mt-16 flex max-w-md flex-col items-center gap-4 rounded-xl border bg-card p-8 text-center">
        {failure ? (
          <>
            <h1 className="text-base font-semibold">Cloudflare wasn&apos;t connected</h1>
            <p role="alert" className="text-sm text-muted-foreground">
              {failure}
            </p>
            <Link href={settingsUrl} className={buttonVariants({ variant: "outline", size: "sm" })}>
              Back to settings
            </Link>
          </>
        ) : (
          <>
            <Spinner size="medium" />
            <p className="text-sm text-muted-foreground">Connecting Cloudflare…</p>
          </>
        )}
      </div>
    </d.Layout>
  );
}

/** Cloudflare may withdraw the access it just gave when a code comes back twice, as it would if the page were reloaded with it. */
function forgetWhatCloudflareSent() {
  window.history.replaceState(window.history.state, "", window.location.pathname);
}

type Outcome = Pick<Props, "code" | "state" | "isDeclined"> & { error: unknown; hasNoOrganizations: boolean; isElsewhere: boolean };

function getFailure({ code, state, isDeclined, error, hasNoOrganizations, isElsewhere }: Outcome): string | undefined {
  if (isDeclined) return "Console wasn't given access on Cloudflare, so nothing has changed.";
  if (!code || !state) return "Cloudflare didn't send what Console needs. Start connecting again.";
  if (isElsewhere) return "This was started in an organization you don't belong to.";
  if (error || hasNoOrganizations) return extractApiErrorMessage(error) ?? "Something went wrong. Start connecting again in a moment.";
}
