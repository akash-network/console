import { Link } from "@/components/Link/Link";
import { cn } from "@/lib/utils";

interface Section<T extends string> {
  section: T;
  label: string;
  href: string;
}

/** Switches between the parts of a detail page, each of which has its own address. */
export function SectionNav<T extends string>({ label, sections, current }: { label: string; sections: Array<Section<T>>; current: T }) {
  return (
    <nav aria-label={label} className="flex gap-5 overflow-x-auto overflow-y-hidden whitespace-nowrap border-b text-[13px] font-medium">
      {sections.map(({ section, label, href }) => (
        <Link
          key={section}
          href={href}
          scroll={false}
          aria-current={section === current ? "page" : undefined}
          className={cn(
            "-mb-px border-b-2 py-2.5 transition-colors hover:text-foreground hover:no-underline",
            section === current ? "border-akash text-foreground" : "border-transparent text-muted-foreground"
          )}
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}
