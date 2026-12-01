"use client";
import type { FC } from "react";
import { useState } from "react";
import { Textarea } from "@akashnetwork/ui/components";
import { usePathname } from "next/navigation";

import { MAX_FEEDBACK_MESSAGE_LENGTH } from "@src/components/feedback/DeploymentOutcomeCard/DeploymentOutcomeCard";
import { FeedbackConsentNote } from "@src/components/feedback/FeedbackConsentNote/FeedbackConsentNote";
import { useCreateFeedbackMutation } from "@src/queries/useFeedbackQueries";
import { ActionCardChrome } from "../ActionCardChrome/ActionCardChrome";
import type { ActionCardProps } from "../actionCardTypes";

export const DEPENDENCIES = { useCreateFeedbackMutation, usePathname, ActionCardChrome };

export const RequestFeatureCard: FC<ActionCardProps<"request_feature"> & { dependencies?: typeof DEPENDENCIES }> = ({
  action,
  decision,
  dependencies: d = DEPENDENCIES
}) => {
  const { mutateAsync: createFeedback } = d.useCreateFeedbackMutation();
  const page = d.usePathname() ?? undefined;
  const [request, setRequest] = useState(action.request);
  const trimmedRequest = request.trim();
  const isEditable = decision.status === "pending" || decision.status === "failed";

  return (
    <d.ActionCardChrome
      title="Send a feature request"
      tier={action.tier}
      decision={decision}
      confirmLabel="Send request"
      successMessage="Request sent. Thanks, the team reads every one."
      isConfirmDisabled={trimmedRequest.length === 0}
      onConfirm={async () => {
        await createFeedback({ data: { kind: "general", category: "feature_request", message: trimmedRequest, page } });
      }}
    >
      <Textarea
        label="Request"
        rows={3}
        maxLength={MAX_FEEDBACK_MESSAGE_LENGTH}
        value={request}
        disabled={!isEditable}
        onChange={event => setRequest(event.target.value)}
      />
      <FeedbackConsentNote sentWith="the page you're on, without this conversation" />
    </d.ActionCardChrome>
  );
};
