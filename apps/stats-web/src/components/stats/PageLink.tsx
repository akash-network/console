import type { ReactNode } from "react";

import { Link } from "@/components/Link/Link";

/** A step to the next or previous page of a list, or to a neighbouring block. */
export function PageLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link
      href={href}
      className="rounded-md border bg-nested px-3 py-2 text-xs font-medium leading-none text-muted-foreground hover:text-foreground hover:no-underline"
    >
      {children}
    </Link>
  );
}
