"use client";
import type { FC } from "react";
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

import { useDisconnectCloudflareMutation } from "@src/queries/useCloudflareConnectionQueries";
import type { CloudflareConnection } from "@src/types/cloudflare-connection";
import { CLOUDFLARE_TOKENS_URL } from "./cloudflareTokenUrl";

export const DEPENDENCIES = { useDisconnectCloudflareMutation, useSnackbar };

type Props = {
  method: CloudflareConnection["method"];
  onClose: () => void;
  dependencies?: typeof DEPENDENCIES;
};

export const DisconnectCloudflareDialog: FC<Props> = ({ method, onClose, dependencies: d = DEPENDENCIES }) => {
  const { mutate: disconnect, isPending } = d.useDisconnectCloudflareMutation();
  const { enqueueSnackbar } = d.useSnackbar();

  const confirmDisconnect = () =>
    disconnect(undefined, {
      onSuccess: () => enqueueSnackbar(<Snackbar title="Cloudflare disconnected" iconVariant="success" />, { variant: "success", autoHideDuration: 3000 }),
      onError: () =>
        enqueueSnackbar(<Snackbar title="Couldn't disconnect Cloudflare" subTitle="Try again in a moment." iconVariant="error" />, { variant: "error" }),
      onSettled: onClose
    });

  return (
    <DialogV2 open onOpenChange={isOpen => (!isOpen && !isPending ? onClose() : undefined)}>
      <DialogV2Content className="max-w-[440px]" hideCloseButton={isPending}>
        <DialogV2Header>
          <DialogV2Title>Disconnect Cloudflare?</DialogV2Title>
          <DialogV2Description>
            {method === "authorization" ? (
              "Console deletes its access to your Cloudflare account and stops updating your domains."
            ) : (
              <>
                Console deletes its copy of the token and stops updating your domains. The token keeps working until you also{" "}
                <a href={CLOUDFLARE_TOKENS_URL} target="_blank" rel="noopener noreferrer" className="font-medium text-foreground underline underline-offset-2">
                  delete it on Cloudflare
                </a>
                .
              </>
            )}
          </DialogV2Description>
        </DialogV2Header>

        <DialogV2Footer className="flex items-center justify-end gap-2">
          <Button type="button" variant="ghost" disabled={isPending} onClick={onClose}>
            Cancel
          </Button>
          <LoadingButton type="button" variant="destructive" loading={isPending} onClick={confirmDisconnect}>
            Disconnect
          </LoadingButton>
        </DialogV2Footer>
      </DialogV2Content>
    </DialogV2>
  );
};
