import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Agent, MessagePayload, WorkspaceEvent } from "../../api/types";
import { HumanMessage, type BlockContext } from "./blocks";

const mocks = vi.hoisted(() => ({ steerDelivery: vi.fn(), cancelDelivery: vi.fn(), reportError: vi.fn() }));
vi.mock("../../api/client", () => ({
  api: { steerDelivery: mocks.steerDelivery, cancelDelivery: mocks.cancelDelivery },
}));
vi.mock("../../store/workspace", () => ({
  reportError: mocks.reportError,
  useWorkspace: (selector: (state: { partials: Record<string, never> }) => unknown) => selector({ partials: {} }),
}));

const message: WorkspaceEvent<MessagePayload> = {
  id: 4, seq: 4, channel_id: "channel", kind: "message", ts: "2026-12-08T00:00:00Z",
  author_id: "local", author_kind: "human", run_id: null, chain_id: 1, hop: 0,
  payload: { text: "Also check the tests", mentions: [] },
};
const ctx: BlockContext = {
  channelId: "channel", isDm: false, cwd: "",
  agents: {
    a1: { agent_id: "a1", handle: "coder" } as Agent,
    a2: { agent_id: "a2", handle: "reviewer" } as Agent,
  },
  memberIds: new Set(), handles: new Set(), displayName: "You", runs: {}, onReply: vi.fn(),
};

function renderQueued(queuedFor: string[], steerableFor: string[]) {
  return render(<HumanMessage ctx={ctx} block={{ type: "human", key: "msg:4", event: message,
    text: message.payload.text, edited: false, deleted: false, attachments: [], queuedFor, steerableFor,
    awaitingRoute: false, cont: false }} />);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.steerDelivery.mockResolvedValue({});
});
afterEach(cleanup);

describe("steering a queued message", () => {
  it("offers Steer only for recipients whose running turn can take it", () => {
    renderQueued(["a1"], []);
    expect(screen.queryByRole("button", { name: /steer/i })).toBeNull();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
  });

  it("steers into the named recipient's turn", async () => {
    renderQueued(["a1"], ["a1"]);
    fireEvent.click(screen.getByRole("button", { name: "Steer" }));
    await waitFor(() => expect(mocks.steerDelivery).toHaveBeenCalledWith("channel", 4, "a1"));
    expect(mocks.reportError).not.toHaveBeenCalled();
  });

  it("names the recipient when the message is queued for several agents", async () => {
    mocks.steerDelivery.mockRejectedValue(new Error("run ended"));
    renderQueued(["a1", "a2"], ["a2"]);
    fireEvent.click(screen.getByRole("button", { name: "Steer reviewer" }));
    await waitFor(() => expect(mocks.reportError).toHaveBeenCalled());
    expect(mocks.steerDelivery).toHaveBeenCalledWith("channel", 4, "a2");
  });
});
