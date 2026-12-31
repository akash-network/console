"use client";
import { usePathname } from "next/navigation";

import { EXPLORER_SECTION_LINKS, isActiveNavLink, isExplorerPath } from "./navLinks/navLinks";

import { Link } from "@/components/Link/Link";
import { useFlag } from "@/hooks/useFlag";
import { cn } from "@/lib/utils";

export function ExplorerSectionNav() {
  const pathname = usePathname();
  const isExplorerEnabled = useFlag("block_explorer");

  if (!isExplorerEnabled || !isExplorerPath(pathname)) return null;

  return (
    <nav aria-label="Explorer" className="border-t border-muted">
      <div className="mx-auto flex max-w-page gap-5 overflow-x-auto px-4 text-[13px] font-medium sm:px-6">
        {EXPLORER_SECTION_LINKS.map(link => {
          const isActive = isActiveNavLink(link, pathname);

          return (
            <Link
              key={link.href}
              href={link.href}
              aria-current={isActive ? "page" : undefined}
              className={cn(
                "whitespace-nowrap border-b-2 py-2.5 transition-colors hover:text-foreground hover:no-underline",
                isActive ? "border-akash text-foreground" : "border-transparent text-muted-foreground"
              )}
            >
              {link.title}
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
