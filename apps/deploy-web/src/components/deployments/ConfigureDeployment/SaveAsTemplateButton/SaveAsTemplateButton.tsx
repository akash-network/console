import type { FC } from "react";
import { Button } from "@akashnetwork/ui/components";
import { BookmarkPlus } from "lucide-react";

import { useConfigureDeployTarget } from "@src/components/projects/DeployTargetGate/DeployTargetGate";
import { useFlag } from "@src/hooks/useFlag";
import { useSaveAsTemplate } from "@src/hooks/useSaveAsTemplate/useSaveAsTemplate";

export const DEPENDENCIES = { useFlag, useSaveAsTemplate, useConfigureDeployTarget };

/** Names the button for assistive tech at phone widths, where only its icon fits the toolbar. */
const SAVE_AS_TEMPLATE_LABEL = "Save as template";

type Props = {
  /** The live SDL, exactly what Deploy would submit, which the template starts from. */
  sdl: string;
  deploymentName: string;
  disabled?: boolean;
  dependencies?: typeof DEPENDENCIES;
};

/** Opens template mode on a copy of the configuration, so the deployment being configured stays as it is. */
export const SaveAsTemplateButton: FC<Props> = ({ sdl, deploymentName, disabled = false, dependencies: d = DEPENDENCIES }) => {
  const isTemplateMarketplaceEnabled = d.useFlag("template_marketplace");
  const saveAsTemplate = d.useSaveAsTemplate();
  const deployTarget = d.useConfigureDeployTarget();

  if (!isTemplateMarketplaceEnabled) return null;

  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      aria-label={SAVE_AS_TEMPLATE_LABEL}
      disabled={disabled || !sdl}
      onClick={() => saveAsTemplate({ sdl, name: deploymentName, projectId: deployTarget.project?.id ?? null })}
      className="gap-1.5"
    >
      <BookmarkPlus className="h-4 w-4" aria-hidden="true" />
      <span className="hidden sm:inline">{SAVE_AS_TEMPLATE_LABEL}</span>
    </Button>
  );
};
