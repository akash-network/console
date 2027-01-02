"use client";
import type { FC, FormEvent } from "react";
import { useEffect, useRef, useState } from "react";
import { extractApiErrorCode, extractApiErrorMessage } from "@akashnetwork/openapi-sdk";
import { Button, Checkbox, Input, LoadingButton, Skeleton, Snackbar } from "@akashnetwork/ui/components";
import { useSnackbar } from "notistack";

import { useChooseCloudflareDomainsMutation, useCloudflareDomainsQuery } from "@src/queries/useCloudflareConnectionQueries";
import { AuthorizeCloudflareButton } from "./AuthorizeCloudflareButton";

export const DEPENDENCIES = { useCloudflareDomainsQuery, useChooseCloudflareDomainsMutation, useSnackbar, AuthorizeCloudflareButton };

const NEEDS_RECONNECTING_ERROR_CODE = "cloudflare_needs_reconnecting";

const MAX_CHOSEN_DOMAINS = 50;
const MIN_DOMAINS_TO_SEARCH = 9;

type Props = {
  chosenDomains: string[];
  canAuthorize: boolean;
  onUseToken: () => void;
  /** Absent while no domain is chosen, when there is nothing to go back to. */
  onClose?: () => void;
  dependencies?: typeof DEPENDENCIES;
};

export const CloudflareDomainsForm: FC<Props> = ({ chosenDomains, canAuthorize, onUseToken, onClose, dependencies: d = DEPENDENCIES }) => {
  const { data: domains, error, isError, isFetching, refetch } = d.useCloudflareDomainsQuery();
  const { mutate: chooseDomains, isPending, error: savingError } = d.useChooseCloudflareDomainsMutation();
  const { enqueueSnackbar } = d.useSnackbar();
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set(chosenDomains));
  const [search, setSearch] = useState("");
  const [refusal, setRefusal] = useState<string>();

  const form = useRef<HTMLFormElement>(null);
  const hasLoaded = !!domains;
  const wasOpenedByButton = !!onClose;

  useEffect(
    function takeFocusFromTheButtonThatOpenedTheForm() {
      const isFocusLost = document.activeElement === document.body;
      if (hasLoaded && wasOpenedByButton && isFocusLost) form.current?.querySelector<HTMLElement>("input[type=search], [role=checkbox]")?.focus();
    },
    [hasLoaded, wasOpenedByButton]
  );

  const withdrawal = [error, savingError].find(cause => extractApiErrorCode(cause) === NEEDS_RECONNECTING_ERROR_CODE);

  if (withdrawal || (!domains && isError && !isFetching)) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 border-t px-[18px] py-4">
        <p role="alert" className="text-[13px] text-destructive">
          {extractApiErrorMessage(withdrawal ?? error) ?? "Couldn't load your domains."}
        </p>
        {withdrawal && canAuthorize && <d.AuthorizeCloudflareButton>Connect again</d.AuthorizeCloudflareButton>}
        {withdrawal && !canAuthorize && (
          <Button type="button" variant="outline" size="md" onClick={onUseToken}>
            Use an API token
          </Button>
        )}
        {!withdrawal && (
          <Button type="button" variant="outline" size="md" onClick={() => refetch()}>
            Try again
          </Button>
        )}
        {onClose && (
          <Button type="button" variant="ghost" size="md" onClick={onClose}>
            Cancel
          </Button>
        )}
      </div>
    );
  }

  if (!domains) {
    return (
      <div className="space-y-2 border-t px-[18px] py-4" role="status" aria-label="Loading your domains">
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-10 w-full" />
      </div>
    );
  }

  const chosen = domains.filter(domain => picked.has(domain));
  const shown = domains.filter(domain => domain.includes(search.trim().toLowerCase()));
  const hasTooMany = chosen.length > MAX_CHOSEN_DOMAINS;

  const toggleDomain = (domain: string, isPicked: boolean) => {
    setPicked(current => new Set(isPicked ? [...current, domain] : [...current].filter(other => other !== domain)));
    setRefusal(undefined);
  };

  const saveDomains = (event: FormEvent) => {
    event.preventDefault();
    chooseDomains(
      { data: { domains: chosen } },
      {
        onSuccess: () => {
          enqueueSnackbar(<Snackbar title="Domains saved" iconVariant="success" />, { variant: "success", autoHideDuration: 3000 });
          onClose?.();
        },
        onError: error => setRefusal(extractApiErrorMessage(error) ?? "Couldn't save the domains. Try again in a moment.")
      }
    );
  };

  return (
    <form ref={form} onSubmit={saveDomains} className="space-y-3 border-t px-[18px] py-4">
      {domains.length >= MIN_DOMAINS_TO_SEARCH && (
        <Input
          type="search"
          value={search}
          onChange={event => setSearch(event.target.value)}
          placeholder="Search domains"
          aria-label="Search domains"
          inputClassName="h-9"
        />
      )}
      <ul aria-label="Domains" className="max-h-72 divide-y overflow-y-auto rounded-lg border">
        {shown.map(domain => (
          <li key={domain}>
            <label className="flex cursor-pointer items-center gap-3 px-3 py-2.5 text-sm hover:bg-accent">
              <Checkbox checked={picked.has(domain)} disabled={isPending} onCheckedChange={isPicked => toggleDomain(domain, isPicked === true)} />
              <span className="min-w-0 [overflow-wrap:anywhere]">{domain}</span>
            </label>
          </li>
        ))}
        {shown.length === 0 && (
          <li className="px-3 py-2.5 text-sm text-muted-foreground">{domains.length ? "No domain matches." : "This Cloudflare account has no domains."}</li>
        )}
      </ul>
      <div className="flex flex-wrap items-center justify-end gap-2">
        <p aria-live="polite" className="mr-auto text-[13px] text-destructive">
          {hasTooMany ? `Choose up to ${MAX_CHOSEN_DOMAINS} domains.` : refusal}
        </p>
        {onClose && (
          <Button type="button" variant="ghost" size="md" disabled={isPending} onClick={onClose}>
            Cancel
          </Button>
        )}
        <LoadingButton type="submit" size="md" loading={isPending} disabled={!chosen.length || hasTooMany || isPending}>
          Save
        </LoadingButton>
      </div>
    </form>
  );
};
