"use client";
import type { FC } from "react";
import type { ButtonProps } from "@akashnetwork/ui/components";
import { Button } from "@akashnetwork/ui/components";
import { Sparkles } from "lucide-react";

import { useAssistantPanel } from "../useAssistantPanel/useAssistantPanel";

export const DEPENDENCIES = { useAssistantPanel };

type Props = {
  dseq: string;
  question: string;
  label: string;
  variant?: ButtonProps["variant"];
  size?: ButtonProps["size"];
  sendsQuestion?: boolean;
  dependencies?: typeof DEPENDENCIES;
};

/** Opens the assistant about one deployment with the question ready to send, or sends it at once with `sendsQuestion`. */
export const AskAssistantButton: FC<Props> = ({ dseq, question, label, variant = "outline", size = "sm", sendsQuestion, dependencies: d = DEPENDENCIES }) => {
  const { open } = d.useAssistantPanel();

  return (
    <Button
      type="button"
      variant={variant}
      size={size}
      className="gap-1.5"
      onClick={() => open({ context: { dseq }, question, ...(sendsQuestion && { sendsQuestion }) })}
    >
      <Sparkles className="h-4 w-4" aria-hidden="true" />
      {label}
    </Button>
  );
};
