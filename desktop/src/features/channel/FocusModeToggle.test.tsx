import * as Tooltip from "@radix-ui/react-tooltip";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Channel } from "../../api/types";
import { CheckpointModeButton } from "./CheckpointModeButton";
import { FocusModeToggle } from "./FocusModeToggle";

const mocks = vi.hoisted(() => ({ setFocusMode: vi.fn(), setCheckpointMode: vi.fn(), reportError: vi.fn() }));
vi.mock("../../api/client", () => ({ api: { setCheckpointMode: mocks.setCheckpointMode, setFocusMode: mocks.setFocusMode } }));
vi.mock("../../store/workspace", () => ({ reportError: mocks.reportError }));
afterEach(() => { cleanup(); vi.resetAllMocks(); });

describe("focus mode", () => {
  it.each(["channel", "dm"] as const)("waits for server state when switching a %s", async (kind) => {
    const channel = { channel_id: "c", focus_mode: false, kind } as Channel;
    mocks.setFocusMode.mockResolvedValue({ ...channel, focus_mode: true });
    const view = render(<Tooltip.Provider><FocusModeToggle channel={channel} /></Tooltip.Provider>);
    const button = screen.getByRole("button", { name: "Focus mode" });
    expect(button.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(button);
    await waitFor(() => expect(mocks.setFocusMode).toHaveBeenCalledWith("c", true));
    expect(button.getAttribute("aria-pressed")).toBe("false");
    view.rerender(<Tooltip.Provider><FocusModeToggle channel={{ ...channel, focus_mode: true }} /></Tooltip.Provider>);
    expect(button.getAttribute("aria-pressed")).toBe("true");
    await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
    fireEvent.click(button);
    await waitFor(() => expect(mocks.setFocusMode).toHaveBeenLastCalledWith("c", false));
  });

  it("keeps the saved mode after a failed change and reports the error", async () => {
    const error = new Error("Connection lost");
    mocks.setFocusMode.mockRejectedValue(error);
    render(<Tooltip.Provider><FocusModeToggle channel={{ channel_id: "c", focus_mode: true } as Channel} /></Tooltip.Provider>);
    const button = screen.getByRole("button", { name: "Focus mode" });
    fireEvent.click(button);
    await waitFor(() => expect(mocks.reportError).toHaveBeenCalledWith(error));
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(button.hasAttribute("disabled")).toBe(false);
  });
});

it("saves a checkpoint choice for the current channel and displays the server selection", async () => {
  const channel = { channel_id: "c", checkpoint_mode: "deferred" } as Channel;
  const view = render(<CheckpointModeButton channel={channel} />);
  fireEvent.click(screen.getByRole("button", { name: "Checkpoint mode" }));
  const automatic = screen.getByRole("radio", { name: /Automatic summaries/ }) as HTMLInputElement;
  fireEvent.click(automatic);
  await waitFor(() => expect(mocks.setCheckpointMode).toHaveBeenCalledWith("c", "cli"));
  expect(automatic.checked).toBe(false);
  view.rerender(<CheckpointModeButton channel={{ ...channel, checkpoint_mode: "cli" }} />);
  expect(automatic.checked).toBe(true);
});
