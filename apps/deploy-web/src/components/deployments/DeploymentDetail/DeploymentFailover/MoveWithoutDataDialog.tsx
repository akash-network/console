"use client";
import type { FC } from "react";
import { extractApiErrorMessage } from "@akashnetwork/openapi-sdk";
import {
  Button,
  DialogV2,
  DialogV2Content,
  DialogV2Description,
  DialogV2Footer,
  DialogV2Header,
  DialogV2Title,
  LoadingButton,
  Snackbar
} from "@akashnetwork/ui/components";
import { useSnackbar } from "notistack";

import { useMoveWithoutDataMutation } from "@src/queries/useDeploymentFailoverQueries";

export const DEPENDENCIES = { useMoveWithoutDataMutation, useSnackbar };

type Props = {
  dseq: string;
  onClose: () => void;
  dependencies?: typeof DEPENDENCIES;
};

export const MoveWithoutDataDialog: FC<Props> = ({ dseq, onClose, dependencies: d = DEPENDENCIES }) => {
  const { mutate: moveWithoutData, isPending } = d.useMoveWithoutDataMutation(dseq);
  const { enqueueSnackbar } = d.useSnackbar();

  const move = () =>
    moveWithoutData(
      { dseq, data: { acceptsDataLoss: true } },
      {
        onError: error =>
          enqueueSnackbar(
            <Snackbar title="Couldn't move the deployment" subTitle={extractApiErrorMessage(error) ?? "Try again in a moment."} iconVariant="error" />,
            { variant: "error" }
          ),
        onSettled: onClose
      }
    );

  return (
    <DialogV2 open onOpenChange={isOpen => (!isOpen && !isPending ? onClose() : undefined)}>
      <DialogV2Content className="max-w-[440px]" hideCloseButton={isPending}>
        <DialogV2Header>
          <DialogV2Title>Move without the data?</DialogV2Title>
          <DialogV2Description>
            Everything this deployment stored is lost for good, even if the provider comes back. It starts empty on another provider.
          </DialogV2Description>
        </DialogV2Header>

        <DialogV2Footer className="flex items-center justify-end gap-2">
          <Button type="button" variant="ghost" disabled={isPending} onClick={onClose}>
            Cancel
          </Button>
          <LoadingButton type="button" variant="destructive" loading={isPending} onClick={move}>
            Move without data
          </LoadingButton>
        </DialogV2Footer>
      </DialogV2Content>
    </DialogV2>
  );
};
