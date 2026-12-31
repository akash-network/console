"use client";
import type { FC, ReactNode } from "react";
import { extractApiErrorMessage } from "@akashnetwork/openapi-sdk";
import { LoadingButton, Snackbar } from "@akashnetwork/ui/components";
import { useSnackbar } from "notistack";

import { useStartCloudflareAuthorizationMutation } from "@src/queries/useCloudflareConnectionQueries";

export const DEPENDENCIES = { useStartCloudflareAuthorizationMutation, useSnackbar };

type Props = {
  children: ReactNode;
  redirectTo?: (url: string) => void;
  dependencies?: typeof DEPENDENCIES;
};

/** Leaves for Cloudflare, which sends the browser back to the callback page. */
export const AuthorizeCloudflareButton: FC<Props> = ({ children, redirectTo = url => window.location.assign(url), dependencies: d = DEPENDENCIES }) => {
  const { mutate: startAuthorization, isPending } = d.useStartCloudflareAuthorizationMutation();
  const { enqueueSnackbar } = d.useSnackbar();

  const openCloudflare = () =>
    startAuthorization(undefined, {
      onSuccess: ({ data }) => redirectTo(data.url),
      onError: error =>
        enqueueSnackbar(
          <Snackbar title="Couldn't open Cloudflare" subTitle={extractApiErrorMessage(error) ?? "Try again in a moment."} iconVariant="error" />,
          { variant: "error" }
        )
    });

  return (
    <LoadingButton type="button" variant="outline" size="md" loading={isPending} disabled={isPending} onClick={openCloudflare}>
      {children}
    </LoadingButton>
  );
};
