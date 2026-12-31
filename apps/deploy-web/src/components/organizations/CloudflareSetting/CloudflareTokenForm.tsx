"use client";
import type { FC, FormEvent } from "react";
import { useEffect, useId, useRef, useState } from "react";
import { extractApiErrorMessage } from "@akashnetwork/openapi-sdk";
import { Button, Input, LoadingButton, Snackbar } from "@akashnetwork/ui/components";
import { ExternalLink } from "lucide-react";
import { useSnackbar } from "notistack";

import { useConnectCloudflareMutation } from "@src/queries/useCloudflareConnectionQueries";
import { isCloudflareToken, NEW_CLOUDFLARE_TOKEN_URL } from "./cloudflareTokenUrl";

export const DEPENDENCIES = { useConnectCloudflareMutation, useSnackbar };

type Props = {
  onClose: () => void;
  dependencies?: typeof DEPENDENCIES;
};

export const CloudflareTokenForm: FC<Props> = ({ onClose, dependencies: d = DEPENDENCIES }) => {
  const { mutate: connect, isPending } = d.useConnectCloudflareMutation();
  const { enqueueSnackbar } = d.useSnackbar();
  const [token, setToken] = useState("");
  const [refusal, setRefusal] = useState<string>();
  const createTokenLink = useRef<HTMLAnchorElement>(null);
  const inputId = useId();
  const refusalId = useId();

  useEffect(function takeFocusFromTheButtonThatOpenedTheForm() {
    createTokenLink.current?.focus();
  }, []);

  const typeToken = (value: string) => {
    setToken(value);
    setRefusal(undefined);
  };

  const submitToken = (event: FormEvent) => {
    event.preventDefault();
    const cleanToken = token.trim();
    if (!isCloudflareToken(cleanToken)) return setRefusal("This doesn't look like a Cloudflare API token.");

    connect(
      { data: { token: cleanToken } },
      {
        onSuccess: () => {
          enqueueSnackbar(<Snackbar title="Cloudflare connected" iconVariant="success" />, { variant: "success", autoHideDuration: 3000 });
          onClose();
        },
        onError: error => setRefusal(extractApiErrorMessage(error) ?? "Couldn't connect Cloudflare. Try again in a moment.")
      }
    );
  };

  return (
    <form onSubmit={submitToken} className="space-y-4 border-t px-[18px] py-4">
      <div className="space-y-2.5">
        <p className="text-[13px] leading-normal text-muted-foreground">
          Create a token on Cloudflare. Under Zone Resources, include only the domains your deployments use.
        </p>
        <Button asChild variant="outline" size="md" className="gap-1.5">
          <a ref={createTokenLink} href={NEW_CLOUDFLARE_TOKEN_URL} target="_blank" rel="noopener noreferrer">
            Create token
            <ExternalLink className="h-3.5 w-3.5" aria-hidden />
          </a>
        </Button>
      </div>
      <div className="space-y-1.5">
        <label htmlFor={inputId} className="text-sm font-medium">
          API token
        </label>
        <Input
          id={inputId}
          type="password"
          value={token}
          onChange={event => typeToken(event.target.value)}
          autoComplete="new-password"
          spellCheck={false}
          disabled={isPending}
          aria-invalid={!!refusal}
          aria-describedby={refusal ? refusalId : undefined}
          inputClassName="h-9 amp-mask"
        />
        <p id={refusalId} aria-live="polite" className="min-h-5 text-[13px] text-destructive">
          {refusal}
        </p>
      </div>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="md" disabled={isPending} onClick={onClose}>
          Cancel
        </Button>
        <LoadingButton type="submit" size="md" loading={isPending} disabled={!token.trim() || isPending}>
          Connect
        </LoadingButton>
      </div>
    </form>
  );
};
