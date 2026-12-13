import type { ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import Link from "next/link";

import { UrlService } from "@src/utils/urlUtils";

type Crumb = { label: string; href?: string };

type Props = { title: string; root?: Crumb; crumbs?: Crumb[]; meta?: ReactNode; actions?: ReactNode };

const DEPLOYMENTS: Crumb = { label: "Deployments", href: UrlService.deploymentList() };

/** The bar every Git deployment page opens with: where the page sits under Deployments, its title and its actions. */
export function AppsPageHeader({ title, root = DEPLOYMENTS, crumbs = [], meta, actions }: Props) {
  const trail: Crumb[] = [root, ...crumbs];

  return (
    <div className="border-b border-border bg-background py-3">
      <div className="container flex flex-wrap items-end gap-3 px-4 sm:px-6">
        <div className="mr-auto flex min-w-0 flex-col gap-1">
          <nav aria-label="Breadcrumb">
            <ol className="flex items-center gap-1.5 text-[13px] font-medium text-muted-foreground">
              {trail.map(crumb => (
                <li key={crumb.label} className="flex items-center gap-1.5">
                  {crumb.href ? (
                    <Link href={crumb.href} className="transition-colors hover:text-foreground">
                      {crumb.label}
                    </Link>
                  ) : (
                    <span>{crumb.label}</span>
                  )}
                  <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                </li>
              ))}
              <li aria-current="page" className="truncate text-foreground">
                {title}
              </li>
            </ol>
          </nav>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h1 className="truncate text-xl font-bold leading-7 tracking-[-0.02em]">{title}</h1>
            {meta}
          </div>
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
    </div>
  );
}
