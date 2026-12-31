import { SectionNav } from "@/components/SectionNav";
import { UrlService } from "@/lib/urlUtils";

export function ValidatorsHeader({ current }: { current: "list" | "concentration" }) {
  return (
    <>
      <h1 className="text-2xl font-semibold leading-tight tracking-[-0.025em]">Validators</h1>
      <SectionNav
        label="Validators"
        current={current}
        sections={[
          { section: "list", label: "All validators", href: UrlService.validators() },
          { section: "concentration", label: "Concentration", href: UrlService.validatorConcentration() }
        ]}
      />
    </>
  );
}
