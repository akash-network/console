import { SectionNav } from "@/components/SectionNav";
import { UrlService } from "@/lib/urlUtils";

export function AccountsHeader({ current }: { current: "holders" | "active" }) {
  return (
    <>
      <h1 className="text-2xl font-semibold leading-tight tracking-[-0.025em]">Accounts</h1>
      <SectionNav
        label="Accounts"
        current={current}
        sections={[
          { section: "holders", label: "Largest holders", href: UrlService.accounts() },
          { section: "active", label: "Active accounts", href: UrlService.activeAccounts() }
        ]}
      />
    </>
  );
}
