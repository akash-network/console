"use client";
import type { FC } from "react";
import Link from "next/link";

import { useDeploymentTemplate } from "@src/hooks/useDeploymentTemplate/useDeploymentTemplate";
import { UrlService } from "@src/utils/urlUtils";

export const DEPENDENCIES = { useDeploymentTemplate };

export interface DeploymentTemplateSourceProps {
  dseq: string;
  dependencies?: typeof DEPENDENCIES;
}

const TEMPLATE_LINK_CLASSES = "font-semibold text-foreground underline-offset-2 hover:underline";

export const DeploymentTemplateSource: FC<DeploymentTemplateSourceProps> = ({ dseq, dependencies: d = DEPENDENCIES }) => {
  const { template, templateVersion } = d.useDeploymentTemplate(dseq);

  if (templateVersion) {
    return (
      <p className="flex flex-wrap items-center gap-1.5 text-sm text-muted-foreground">
        <span>
          From template{" "}
          <Link href={UrlService.template(templateVersion.templateId)} className={TEMPLATE_LINK_CLASSES}>
            {templateVersion.title}
          </Link>
        </span>
        <span aria-hidden="true">·</span>
        <span>v{templateVersion.version}</span>
      </p>
    );
  }

  if (template) {
    return (
      <p className="text-sm text-muted-foreground">
        From template{" "}
        <Link href={UrlService.templateDetails(template.id)} className={TEMPLATE_LINK_CLASSES}>
          {template.name}
        </Link>
      </p>
    );
  }

  return null;
};
