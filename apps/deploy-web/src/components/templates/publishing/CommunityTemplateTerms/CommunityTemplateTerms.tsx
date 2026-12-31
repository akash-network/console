import type { FC } from "react";
import Link from "next/link";

import { UrlService } from "@src/utils/urlUtils";

/** Bump with any change to the copy below, together with the API's COMMUNITY_TEMPLATE_TERMS_VERSION. */
export const COMMUNITY_TEMPLATE_TERMS_VERSION = "2026-12";

export const COMMUNITY_TEMPLATE_TERMS_SUMMARY =
  "anyone can deploy and fork this template, you have the right to publish it and are responsible for it, and Akash can show, promote, hide or remove it";

export const CommunityTemplateTerms: FC = () => (
  <details className="mt-1.5 text-[13px] text-muted-foreground">
    <summary className="cursor-pointer text-foreground underline underline-offset-[3px]">Read the community template terms</summary>
    <div className="mt-2 rounded-lg border border-border bg-muted/50 px-3.5 py-3">
      <ul className="flex list-disc flex-col gap-1.5 pl-4">
        <li>Anyone can find, deploy and fork a public template. A fork is its own copy, so it stays when you make yours private or delete it.</li>
        <li>
          You let Overclock Labs, which runs Akash Console, host, show, copy and promote the template, including its title, README, your publisher name and how
          many people deploy it.
        </li>
        <li>You have the right to publish everything in it, including its README and the container images it uses.</li>
        <li>You&apos;re responsible for what the template does. Akash doesn&apos;t review community templates, and people deploy them at their own risk.</li>
        <li>Akash can hide or remove a public template, for example after a report or when a new version fails the publish checks.</li>
        <li>
          Keep your own keys and passwords out of it, and don&apos;t publish anything the{" "}
          <Link href={UrlService.prohibitedUse()} target="_blank" className="text-foreground underline underline-offset-[3px]">
            Terms of Service
          </Link>{" "}
          prohibit.
        </li>
        <li>You can make it private again at any time. Deployments that are already running keep running.</li>
      </ul>
      <p className="mt-2.5 text-xs">Terms version {COMMUNITY_TEMPLATE_TERMS_VERSION}</p>
    </div>
  </details>
);
