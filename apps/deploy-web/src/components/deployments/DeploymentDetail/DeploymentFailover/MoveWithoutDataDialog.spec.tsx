import { ApiError } from "@akashnetwork/openapi-sdk";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { DEPENDENCIES } from "./MoveWithoutDataDialog";
import { MoveWithoutDataDialog } from "./MoveWithoutDataDialog";

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

describe(MoveWithoutDataDialog.name, () => {
  it("says the data is lost for good", () => {
    setup({});

    expect(screen.getByRole("dialog", { name: "Move without the data?" })).toHaveAccessibleDescription(/lost for good/);
  });

  it("moves the deployment once confirmed and closes", async () => {
    const { user, move, onClose } = setup({});
    move.mockImplementation((input, options) => options?.onSettled?.(undefined, null, input, undefined));

    await user.click(screen.getByRole("button", { name: "Move without data" }));

    expect(move).toHaveBeenCalledWith({ dseq: "123", data: { acceptsDataLoss: true } }, expect.anything());
    expect(onClose).toHaveBeenCalled();
  });

  it("gives the api's reason when the move is refused", async () => {
    const { user, move, enqueueSnackbar } = setup({});
    move.mockImplementation((input, options) => options?.onError?.(new ApiError(409, { message: "No other provider" }, "POST"), input, undefined));

    await user.click(screen.getByRole("button", { name: "Move without data" }));

    expect(enqueueSnackbar).toHaveBeenCalledWith(
      expect.objectContaining({ props: expect.objectContaining({ title: "Couldn't move the deployment", subTitle: "No other provider" }) }),
      { variant: "error" }
    );
  });

  it("moves nothing on Cancel", async () => {
    const { user, move, onClose } = setup({});

    await user.click(screen.getByRole("button", { name: "Cancel" }));

    expect(onClose).toHaveBeenCalled();
    expect(move).not.toHaveBeenCalled();
  });

  it("stays open on Escape while the move is starting", async () => {
    const { user, onClose } = setup({ isPending: true });

    await user.keyboard("{Escape}");

    expect(onClose).not.toHaveBeenCalled();
  });

  function setup(input: { isPending?: boolean }) {
    const move = vi.fn<ReturnType<typeof DEPENDENCIES.useMoveWithoutDataMutation>["mutate"]>();
    const enqueueSnackbar = vi.fn();
    const onClose = vi.fn();
    const dependencies: typeof DEPENDENCIES = {
      useMoveWithoutDataMutation: () => mock<ReturnType<typeof DEPENDENCIES.useMoveWithoutDataMutation>>({ mutate: move, isPending: input.isPending ?? false }),
      useSnackbar: () => mock<ReturnType<typeof DEPENDENCIES.useSnackbar>>({ enqueueSnackbar })
    };
    render(<MoveWithoutDataDialog dseq="123" onClose={onClose} dependencies={dependencies} />);

    return { user: userEvent.setup(), move, enqueueSnackbar, onClose };
  }
});
