"use client";
import { useEffect, useRef, useState } from "react";
import { extractApiErrorMessage } from "@akashnetwork/openapi-sdk";
import { buttonVariants, Spinner } from "@akashnetwork/ui/components";
import Link from "next/link";
import { useRouter } from "next/router";
import { NextSeo } from "next-seo";

import Layout from "@src/components/layout/Layout";
import { useActiveOrganization } from "@src/context/OrganizationProvider/OrganizationProvider";
import { forgetCloudflareReturn, keepCloudflareReturnOutOfAddress, readCloudflareReturn } from "@src/lib/cloudflare-return/cloudflareReturn";
import { useCompleteCloudflareAuthorizationMutation } from "@src/queries/useCloudflareConnectionQueries";
import { UrlService } from "@src/utils/urlUtils";

export const DEPENDENCIES = { Layout, NextSeo, useRouter, useActiveOrganization, useCompleteCloudflareAuthorizationMutation };

type Props = {
  dependencies?: typeof DEPENDENCIES;
};

/** Where Cloudflare sends the browser back after its owner authorized Console or declined. */
export function CloudflareCallbackPage({ dependencies: d = DEPENDENCIES }: Props) {
  const router = d.useRouter();
  const { activeOrganization, isError: hasNoOrganizations, switchOrganization } = d.useActiveOrganization();
  const { mutate: completeAuthorization, error } = d.useCompleteCloudflareAuthorizationMutation();
  const [refusal, setRefusal] = useState<string>();
  const hasFinished = useRef(false);
  const settingsUrl = activeOrganization?.type === "team" ? UrlService.organizationSettings() : UrlService.userSettings();

  useEffect(
    function takeWhatCloudflareSentOutOfAddressAndRouter() {
      keepCloudflareReturnOutOfAddress();
      if (router.query.code || router.query.state) router.replace(router.pathname, undefined, { shallow: true });
    },
    [router]
  );

  useEffect(
    function finishOnceInTheOrganizationThatStarted() {
      if (!activeOrganization || hasFinished.current) return;

      const returned = readCloudflareReturn();
      const startedIn = returned?.state?.split(".")[0];
      const isElsewhere = !!startedIn && startedIn !== activeOrganization.id;
      if (isElsewhere && switchOrganization(startedIn, { destination: router.pathname })) return;

      hasFinished.current = true;
      forgetCloudflareReturn();

      if (!returned) {
        router.replace(settingsUrl);
      } else if (returned.isDeclined) {
        setRefusal("Console wasn't given access on Cloudflare, so nothing has changed.");
      } else if (!returned.code || !returned.state) {
        setRefusal("Cloudflare didn't send what Console needs. Start connecting again.");
      } else if (isElsewhere) {
        setRefusal("This was started in an organization you don't belong to.");
      } else {
        completeAuthorization({ data: { code: returned.code, state: returned.state } }, { onSuccess: () => router.replace(settingsUrl) });
      }
    },
    [activeOrganization, switchOrganization, completeAuthorization, router, settingsUrl]
  );

  const hasFailed = !!error || hasNoOrganizations;
  const failure = refusal ?? (hasFailed ? extractApiErrorMessage(error) ?? "Something went wrong. Start connecting again in a moment." : undefined);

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
