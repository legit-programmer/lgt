import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { FinishedWorkItem } from "../../api/types";
import { useWorkspace } from "../../store/workspace";
import { useUi, viewFromHash, viewToHash } from "../../store/ui";
import { FinishedWorkScreen } from "./FinishedWorkScreen";

const mocks = vi.hoisted(() => ({ review: vi.fn() }));
vi.mock("../../api/client", () => ({ api: { reviewFinishedWork: mocks.review }, ApiError: Error }));
vi.mock("../../components/TopBar", () => ({ TopBarSlot: () => null }));

const completed: FinishedWorkItem = {
  run_id: "run-one", channel_id: "channel-one", channel_name: "fixture", channel_kind: "channel",
  agent_id: "alpha", agent_handle: "alpha", status: "completed", ended_at: "2026-12-14T12:00:00Z",
  anchor_seq: 42, has_reply: true,
};
const failed: FinishedWorkItem = {
  ...completed, run_id: "run-two", channel_id: "dm-one", channel_kind: "dm",
  channel_name: "Beta", agent_id: "beta", agent_handle: "beta", status: "failed", anchor_seq: 19, has_reply: false,
};

beforeEach(() => {
  useUi.setState({ view: { kind: "finished-work" } });
  useWorkspace.setState({ finishedWork: null });
  mocks.review.mockResolvedValue({ enabled: true, items: [failed] });
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

it("renders the workspace snapshot, jumps to the exact result and waits for review confirmation", async () => {
  useWorkspace.getState().applyFrame({ type: "finished_work", enabled: true, items: [completed, failed] });
  render(<FinishedWorkScreen />);
  const rows = screen.getAllByRole("listitem");
  expect(rows).toHaveLength(2);
  expect(within(rows[0]).getByText("#fixture")).toBeTruthy();
  expect(within(rows[0]).getByText("Completed")).toBeTruthy();
  expect(within(rows[1]).getByText("DM · Beta")).toBeTruthy();
  expect(within(rows[1]).getByText("Failed")).toBeTruthy();
  fireEvent.click(within(rows[0]).getByRole("button", { name: "Open reply" }));
  expect(useUi.getState().view).toEqual({ kind: "channel", channelId: "channel-one", anchorSeq: 42 });
  fireEvent.click(within(rows[1]).getByRole("button", { name: "Open failure" }));
  expect(useUi.getState().view).toEqual({ kind: "channel", channelId: "dm-one", anchorSeq: 19 });
  fireEvent.click(within(rows[0]).getByRole("button", { name: "Mark reviewed" }));
  await waitFor(() => expect(mocks.review).toHaveBeenCalledWith("run-one"));
  expect(screen.getAllByRole("listitem")).toHaveLength(2);
  // Reconnect and live snapshots replace, rather than append to, the list.
  act(() => {
    useWorkspace.getState().applyFrame({ type: "finished_work", enabled: true, items: [failed] });
    useWorkspace.getState().applyFrame({ type: "finished_work", enabled: true, items: [failed] });
  });
  expect(screen.getAllByRole("listitem")).toHaveLength(1);
  act(() => useWorkspace.getState().applyFrame({ type: "finished_work", enabled: true, items: [] }));
  expect(screen.getByText("You're all caught up.")).toBeTruthy();
});

it("does not show a list while disabled and links to the workspace setting", () => {
  useWorkspace.getState().applyFrame({ type: "finished_work", enabled: false, items: [] });
  render(<FinishedWorkScreen />);
  expect(screen.queryByRole("list")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Open settings" }));
  expect(useUi.getState().view).toEqual({ kind: "settings", section: "finished-work" });
  expect(viewFromHash(viewToHash({ kind: "finished-work" }))).toEqual({ kind: "finished-work" });
});
